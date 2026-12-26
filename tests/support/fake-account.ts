/**
 * RE:IT アカウント（認証サービス）の偽物。OpenID Connect の案内・認可（ブラウザの代わりにすぐ戻す）・鍵・取り消しだけを持つ。
 * 認可コード＋PKCE（S256）、更新用の鍵の作り直し、対象（resource）ごとの使う鍵を、本物と同じ決まりで確かめる。
 * 本物（REIT_SODATEAI の services/account）に合わせた決まり（D-58、REITAccount D-10）：
 * - ログインは shishoai-desktop。対象はログインのときに resource で並べたものだけ取り直せる（ほかは invalid_target）
 * - 確認コードはサービスの AI の登録名（<サービス>-ai）で、範囲（サービスごとに登録したもの。ほかは外す）・種類・端末名（1〜60字）を名のる。
 *   種類 shishoai は read・write だけ。出した鍵は接続（cid）と範囲を持つ
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { ACCOUNT } from '#contracts/desktop-link';

/** 本物の RE:IT アカウントの決まり（services/account の connect.ts） */
const AI_CLIENTS = ['sodateai-ai', 'tsugimo-ai'];
const AI_KINDS = ['claude-code', 'codex', 'other', 'shishoai'];
/** サービスごとに登録した AI の範囲（本物は FR-23・D-11。登録の無い範囲は断らずに外す） */
const AI_SCOPES: Record<string, string[]> = {
  'sodateai-ai': ['read', 'write', 'job', 'assess'],
  'tsugimo-ai': ['read', 'write', 'job', 'approve', 'agent', 'customers:read', 'customers:write'],
};

/** 確認コードで出した接続 */
export interface DeviceGrant {
  cid: string;
  clientId: string;
  aiKind: string;
  scopes: string[];
  deviceName: string;
}

const rand = () => randomBytes(12).toString('base64url');
const jwt = (claims: Record<string, unknown>) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  let text = '';
  for await (const chunk of req) text += chunk;
  return new URLSearchParams(text);
}

export class FakeAccount {
  readonly #server: Server;
  origin = '';
  /** 次の認可で本人が「やめる」を押した */
  deny = false;
  /** 次の認可で state を差し替える（よそからの戻りのまね） */
  tamperState = false;
  /** ID トークンの nonce を差し替える */
  tamperNonce = false;
  /** 案内に、よそのオリジンの端点を書く */
  foreignEndpoint = false;
  /** これが決まるまで鍵の端点は答えない */
  tokenDelay: Promise<void> | null = null;
  /** 鍵の端点を止める（5xx） */
  down = false;
  readonly codes = new Map<string, { challenge: string; redirectUri: string; nonce: string; source: string | null; resources: string[] }>();
  /** 有効な更新用の鍵と、ログインで許した対象 */
  readonly refreshTokens = new Map<string, string[]>();
  /** 発行した使う鍵と、その対象 */
  /** 使う鍵と、その宛先（RFC 8707 の resource。複数なら全部） */
  readonly accessTokens = new Map<string, string[]>();
  readonly revoked: string[] = [];
  readonly sources: (string | null)[] = [];
  /** 確認コード（RFC 8628）。利用者コード → 状態 */
  readonly devices = new Map<string, { deviceCode: string; grant: DeviceGrant; status: 'pending' | 'approved' | 'denied' }>();
  /** 確認コードで出した更新用の鍵（AI に渡す鍵と本体の接続）と、その接続 */
  readonly aiKeys = new Map<string, DeviceGrant>();
  /** 確認コードで出した使う鍵と、その接続 */
  readonly deviceAccess = new Map<string, DeviceGrant>();
  /** 本体の接続（種類 shishoai）の確認コードは、本人がすぐ「つなぐ」を押したことにする */
  autoApproveLinks = true;
  /** 確認コードで受けた名のり（端末名・種類・範囲を確かめる） */
  readonly deviceRequests: { clientId: string; scope: string; aiKind: string; deviceName: string }[] = [];
  /** ログインの認可で並べた対象 */
  readonly loginResources: string[][] = [];
  /** 確認コードを出さない（つながらないのまね） */
  deviceDown = false;
  /** 連携の同意（RE:IT アカウントが正、D-56⑤）。links/status が返す */
  links: { pair: string; on: boolean; usable: boolean }[] = [{ pair: 'sodateai-tsugimo', on: false, usable: true }];
  /** この対象（resource）の鍵は出さない（invalid_target） */
  readonly refuseResources = new Set<string>();
  /** links の口がいつも 401 を返す（範囲が足りないなど） */
  linksAlwaysUnauthorized = false;
  /** links の口への要求（方法と、RE:IT アカウントあての鍵だったか） */
  readonly linkCalls: { method: string; authorized: boolean }[] = [];
  /** 鍵の端点を呼んだ回数（種類別） */
  readonly calls = { authorization_code: 0, refresh_token: 0, device_refresh: 0 };

  private constructor() {
    this.#server = createServer((req, res) => void this.#handle(req, res));
  }

  static async start(t: TestContext): Promise<FakeAccount> {
    const fake = new FakeAccount();
    await new Promise<void>((resolve) => fake.#server.listen(0, '127.0.0.1', resolve));
    fake.origin = `http://127.0.0.1:${(fake.#server.address() as AddressInfo).port}`;
    t.after(() => {
      fake.#server.closeAllConnections();
      return new Promise<void>((resolve) => fake.#server.close(() => resolve()));
    });
    return fake;
  }

  /** 本人がブラウザでログインしたことにする：認可の場所を開き、戻り先（127.0.0.1）まで進む */
  async browse(url: string): Promise<number> {
    const first = await fetch(url, { redirect: 'manual' });
    const location = first.headers.get('location');
    if (!location) return first.status;
    const back = await fetch(location);
    await back.text();
    return back.status;
  }

  /**
   * サービスが SHISHOAI 本体の鍵として受けるか（D-58②）：確認コードで出した、そのサービスの登録名・接続（cid）・種類 shishoai・範囲 read の鍵。
   * ログインの鍵（cid が無い）や AI に渡した鍵は受けない
   */
  appKey(token: string, service: string): boolean {
    const grant = this.deviceAccess.get(token);
    return grant !== undefined && grant.clientId === `${service}-ai` && grant.aiKind === 'shishoai' && grant.scopes.includes('read');
  }

  /** 本人がサービスの画面で SHISHOAI の接続を切った（取り直しも使うのもできなくなる） */
  cut(service: string): void {
    for (const map of [this.aiKeys, this.deviceAccess]) {
      for (const [token, grant] of map) if (grant.clientId === `${service}-ai` && grant.aiKind === 'shishoai') map.delete(token);
    }
  }

  #issueDevice(grant: DeviceGrant): { access_token: string; refresh_token: string; expires_in: number } {
    const refresh = `ai-${rand()}`;
    const access = `at-${rand()}`;
    this.aiKeys.set(refresh, grant);
    this.deviceAccess.set(access, grant);
    return { access_token: access, refresh_token: refresh, expires_in: 900 };
  }

  /** 本人がブラウザで確認コードを許可した（断った）ことにする */
  decide(userCode: string, approve: boolean): void {
    const entry = this.devices.get(userCode);
    if (entry) entry.status = approve ? 'approved' : 'denied';
  }

  async #handle(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: this.origin,
        authorization_endpoint: `${this.origin}/authorize`,
        token_endpoint: this.foreignEndpoint ? 'https://evil.example/token' : `${this.origin}/token`,
        revocation_endpoint: `${this.origin}/revoke`,
        device_authorization_endpoint: `${this.origin}/device`,
      });
    }
    if (url.pathname.startsWith('/api/links')) {
      const header = req.headers.authorization ?? '';
      const authorized = header.startsWith('Bearer ') && (this.accessTokens.get(header.slice(7)) ?? []).includes(this.origin);
      this.linkCalls.push({ method: req.method ?? '', authorized });
      if (!authorized || this.linksAlwaysUnauthorized) return json(401, { error: 'invalid_token' });
      if (url.pathname === '/api/links/status' && req.method === 'GET') return json(200, { items: this.links });
      return json(404, { error: 'not_found' });
    }
    if (url.pathname === '/device' && req.method === 'POST') {
      if (this.deviceDown) return json(503, { error: 'unavailable' });
      const form = await body(req);
      const clientId = form.get('client_id') ?? '';
      const deviceName = (form.get('device_name') ?? '').trim();
      const aiKind = form.get('ai_kind') ?? '';
      const scope = form.get('scope') ?? '';
      this.deviceRequests.push({ clientId, scope, aiKind, deviceName });
      if (!AI_CLIENTS.includes(clientId)) return json(401, { error: 'invalid_client' });
      if ([...deviceName].length < 1 || [...deviceName].length > 60 || !AI_KINDS.includes(aiKind)) return json(400, { error: 'invalid_request' });
      const scopes = scope.split(' ').filter((v) => (AI_SCOPES[clientId] ?? []).includes(v));
      if (scopes.length === 0 || (aiKind === 'shishoai' && !scopes.every((v) => v === 'read' || v === 'write'))) return json(400, { error: 'invalid_scope' });
      const userCode = `${rand().slice(0, 4)}-${rand().slice(0, 4)}`.toUpperCase();
      const deviceCode = rand();
      const grant: DeviceGrant = { cid: `cid-${rand()}`, clientId, aiKind, scopes, deviceName };
      this.devices.set(userCode, { deviceCode, grant, status: aiKind === 'shishoai' && this.autoApproveLinks ? 'approved' : 'pending' });
      return json(200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${this.origin}/activate`,
        verification_uri_complete: `${this.origin}/activate?user_code=${encodeURIComponent(userCode)}`,
        expires_in: 300,
        interval: 0,
      });
    }
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      const redirect = new URL(q.get('redirect_uri') ?? '');
      if (q.get('client_id') !== ACCOUNT.clientId || q.get('code_challenge_method') !== 'S256' || redirect.hostname !== '127.0.0.1' || redirect.pathname !== ACCOUNT.callbackPath) return json(400, { error: 'invalid_request' });
      const resources = q.getAll('resource');
      this.loginResources.push(resources);
      this.sources.push(q.get('reit_source'));
      if (this.deny) redirect.search = new URLSearchParams({ error: 'access_denied', state: q.get('state')! }).toString();
      else {
        const code = rand();
        this.codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: redirect.toString(), nonce: q.get('nonce')!, source: q.get('reit_source'), resources });
        redirect.search = new URLSearchParams({ code, state: this.tamperState ? 'other' : q.get('state')! }).toString();
      }
      res.writeHead(302, { location: redirect.toString() });
      return void res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      // 鍵の端点を遅らせる（取り直しの途中のログアウトを試す）
      if (this.tokenDelay) await this.tokenDelay;
      if (this.down) return json(503, { error: 'unavailable' });
      const form = await body(req);
      if (form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        const entry = [...this.devices.values()].find((d) => d.deviceCode === form.get('device_code'));
        if (entry && form.get('client_id') !== entry.grant.clientId) return json(401, { error: 'invalid_client' });
        if (!entry) return json(400, { error: 'expired_token' });
        if (entry.status === 'pending') return json(400, { error: 'authorization_pending' });
        if (entry.status === 'denied') return json(400, { error: 'access_denied' });
        entry.deviceCode = `used-${rand()}`;
        return json(200, this.#issueDevice(entry.grant));
      }
      if (form.get('grant_type') === 'refresh_token' && this.aiKeys.has(form.get('refresh_token') ?? '')) {
        const old = form.get('refresh_token')!;
        const grant = this.aiKeys.get(old)!;
        if (form.get('client_id') !== grant.clientId) return json(401, { error: 'invalid_client' });
        this.calls.device_refresh++;
        this.aiKeys.delete(old);
        return json(200, this.#issueDevice(grant));
      }
      if (form.get('client_id') !== ACCOUNT.clientId) return json(401, { error: 'invalid_client' });
      if (form.get('grant_type') === 'authorization_code') {
        this.calls.authorization_code++;
        const entry = this.codes.get(form.get('code') ?? '');
        this.codes.delete(form.get('code') ?? '');
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (!entry || entry.challenge !== challenge || entry.redirectUri !== form.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
        const refresh = rand();
        this.refreshTokens.set(refresh, entry.resources);
        const now = Math.floor(Date.now() / 1000);
        return json(200, {
          access_token: rand(),
          refresh_token: refresh,
          expires_in: 900,
          id_token: jwt({ iss: this.origin, aud: ACCOUNT.clientId, sub: 'user-1', nonce: this.tamperNonce ? 'x' : entry.nonce, exp: now + 300, iat: now }),
        });
      }
      if (form.get('grant_type') === 'refresh_token') {
        this.calls.refresh_token++;
        const old = form.get('refresh_token') ?? '';
        const requested = form.getAll('resource');
        const allowed = this.refreshTokens.get(old);
        if (!allowed) return json(400, { error: 'invalid_grant' });
        // 本物と同じく、ログインで許した対象の中からしか選べない
        if (requested.some((r) => this.refuseResources.has(r) || !allowed.includes(r))) return json(400, { error: 'invalid_target' });
        this.refreshTokens.delete(old);
        const refresh = rand();
        // 本物（Better Auth の oauth-provider）と同じく、作り直した更新用の鍵の対象は今回求めたものだけに絞られる
        const resources = requested.length > 0 ? requested : allowed;
        this.refreshTokens.set(refresh, resources);
        const access = rand();
        this.accessTokens.set(access, resources);
        return json(200, { access_token: access, refresh_token: refresh, expires_in: 900 });
      }
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/revoke' && req.method === 'POST') {
      const token = (await body(req)).get('token') ?? '';
      this.revoked.push(token);
      this.refreshTokens.delete(token);
      const grant = this.aiKeys.get(token);
      this.aiKeys.delete(token);
      // 接続ごと取り消す（その接続の使う鍵も使えなくなる）
      if (grant) for (const [access, g] of this.deviceAccess) if (g.cid === grant.cid) this.deviceAccess.delete(access);
      res.writeHead(200);
      return void res.end();
    }
    res.writeHead(404);
    res.end();
  }
}
