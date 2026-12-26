/**
 * RE:IT アカウントのログイン（FR-13、API-SVC-01・02、D-28・D-51④）。
 * 既定のブラウザで認可コード＋PKCE（S256）を1回行い、戻りは 127.0.0.1 の空きポートで受ける（RFC 8252 7.3）。
 * 更新用の鍵は OS の資格情報ストアだけに置く（SR-2）。ログインの鍵は RE:IT アカウント自身と配布の置き場にだけ使い、対象（resource、RFC 8707）を絞って取る。
 * SODATEAI・TSUGIMO を呼ぶ鍵はログインの鍵ではなく、サービスごとの本体の接続（ServiceLinks、D-58②）。使う鍵はメモリにだけ置く。
 * 確認コード方式（RFC 8628）の鍵取り（本体の接続・AI に渡す鍵）もここが RE:IT アカウントとやり取りする。
 * 普段使いはこの部品を使わない（D-28⑥）。
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccountState, LinkConsent } from '#contracts/dto';
import { ACCOUNT, DEVICE_NAME_MAX, type EntrySource, type ServiceDefinition } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import { postForm, readText, request } from './http.ts';
import { Mutex } from './mutex.ts';
import type { SecretStore } from './secret-store.ts';

const REFRESH_KEY = 'refresh';
/** 連携の同意を読む口（仮置き、OQ-API-11。RE:IT アカウント側に足してもらう） */
const LINK_STATUS_PATH = '/api/links/status';
const MAX_LENGTH = 64 * 1024;
/** ブラウザでの認証を待つ時間 */
const WAIT_MS = 10 * 60 * 1000;
/** 使う鍵は、切れる少し前に取り直す */
const MARGIN_MS = 60 * 1000;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  device_authorization_endpoint?: string;
}

/** AI に渡す鍵（確認コード方式で取ったもの）。本体は AiGrants が置き場に置き、ほかへは出さない */
export interface AiKey {
  /** 鍵を取った登録名（取り直し・取り消しに使う） */
  clientId: string;
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
  tokenEndpoint: string;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  id_token?: unknown;
  expires_in?: unknown;
}

/** 確認コードで送る名のり（REITAccount FR-5、D-58②③）。aiKind は RE:IT アカウントの種類（claude-code・codex・other・shishoai） */
export interface DeviceRequest {
  scopes: readonly string[];
  aiKind: 'claude-code' | 'codex' | 'other' | 'shishoai';
  deviceName: string;
}

export interface AccountOptions {
  /** 認証サービスの場所（既定は ACCOUNT.origin）。https か、試験のときの 127.0.0.1 */
  origin?: string;
  /**
   * ログインの鍵で呼ぶ相手（RE:IT アカウント自身のほか、配布の置き場など）。ログインのときに全部を対象に入れておく
   * （RE:IT アカウントは、取り直しのときにログインで許した対象の中からしか選ばせない）
   */
  resources?: readonly string[];
  secrets: SecretStore;
  log: Logger;
  /** 状態が変わったら画面に知らせる */
  publish: (state: AccountState) => void;
  now?: () => number;
  waitMs?: number;
}

const b64url = (bytes: Buffer) => bytes.toString('base64url');

/** 端末名（PC の名前）を RE:IT アカウントが受ける形にする：制御文字を除き、1〜60字 */
export function deviceName(name: string): string {
  const clean = [...name.replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, DEVICE_NAME_MAX).join('').trim();
  return clean === '' ? 'SHISHOAI' : clean;
}

/** 同じオリジンの https（試験のときは 127.0.0.1 の http）だけを端点として受ける */
function sameOrigin(url: unknown, origin: string): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === origin && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class Account {
  readonly #origin: string;
  readonly #resources: readonly string[];
  readonly #secrets: SecretStore;
  readonly #log: Logger;
  readonly #publish: (state: AccountState) => void;
  readonly #now: () => number;
  readonly #waitMs: number;
  readonly #refreshing = new Mutex();
  /** サービスごとの使う鍵。メモリにだけ置く */
  readonly #access = new Map<string, { token: string; expiresAt: number }>();
  #discovery: Discovery | null = null;
  #expired = false;
  /** 進行中の確認コード（AI に渡す鍵）。やめるときに止める */
  readonly #devices = new Set<() => void>();
  /** 進行中のログイン（1つだけ。始め直すと前のものはやめる） */
  #pending: { server: Server; cancel: () => void } | null = null;

  constructor(options: AccountOptions) {
    const origin = new URL(options.origin ?? ACCOUNT.origin);
    if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) throw new Error('RE:IT アカウントの場所にできない形です');
    this.#origin = origin.origin;
    this.#resources = [...new Set([origin.origin, ...(options.resources ?? [])])];
    this.#secrets = options.secrets;
    this.#log = options.log;
    this.#publish = options.publish;
    this.#now = options.now ?? Date.now;
    this.#waitMs = options.waitMs ?? WAIT_MS;
  }

  get origin(): string {
    return this.#origin;
  }

  status(): AccountState {
    if (this.#secrets.get(REFRESH_KEY) !== null) return { status: 'logged_in' };
    return { status: this.#expired ? 'expired' : 'logged_out' };
  }

  /**
   * ログインを始める。戻りを待つ口を開けてから、ブラウザで開く場所を返す。
   * 結果は publish で知らせる（API-SVC-01 は 202 で受けて event で返す）。
   */
  async begin(source: EntrySource): Promise<{ url: string; done: Promise<AccountState> }> {
    const discovery = await this.#discover();
    this.#pending?.cancel();
    const verifier = b64url(randomBytes(32));
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const callback = Promise.withResolvers<URLSearchParams>();
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== ACCOUNT.callbackPath) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('SHISHOAI に戻ってください。このページは閉じてかまいません。');
      callback.resolve(url.searchParams);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}${ACCOUNT.callbackPath}`;
    const timer = setTimeout(() => callback.reject(new AppError('ERR-122', { params: { reason: 'timeout' } })), this.#waitMs);
    const pending = { server, cancel: () => callback.reject(new AppError('ERR-122', { params: { reason: 'restarted' } })) };
    this.#pending = pending;

    const url = new URL(discovery.authorization_endpoint);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: ACCOUNT.clientId,
      redirect_uri: redirectUri,
      scope: 'openid offline_access',
      state,
      nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      // 流入元（KPI-3・12）。個人を特定する値は添えない
      reit_source: source,
    });
    // ログインの鍵で呼ぶ相手（RFC 8707）。SODATEAI・TSUGIMO は入れない（D-58①）
    for (const resource of this.#resources) query.append('resource', resource);
    url.search = query.toString();

    const done = (async (): Promise<AccountState> => {
      try {
        const params = await callback.promise;
        if (params.get('state') !== state) throw new AppError('ERR-122', { params: { reason: 'state' } });
        const error = params.get('error');
        if (error) throw new AppError('ERR-122', { params: { reason: error === 'access_denied' ? 'cancelled' : 'error' } });
        const code = params.get('code');
        if (!code) throw new AppError('ERR-122', { params: { reason: 'error' } });
        const tokens = await this.#token(discovery, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: ACCOUNT.clientId, code_verifier: verifier });
        this.#checkIdToken(tokens.id_token, discovery.issuer, nonce);
        if (typeof tokens.refresh_token !== 'string' || tokens.refresh_token === '') throw new AppError('ERR-122', { params: { reason: 'error' } });
        this.#secrets.set(REFRESH_KEY, tokens.refresh_token);
        this.#access.clear();
        this.#expired = false;
        this.#log.info('account.login', { ok: true });
        const result: AccountState = { status: 'logged_in' };
        this.#publish(result);
        return result;
      } catch (error) {
        const app = AppError.from(error);
        const code = app.code === 'ERR-121' ? 'ERR-121' : 'ERR-122';
        this.#log.info('account.login', { ok: false, code, reason: app.params?.['reason'] ?? null });
        const result: AccountState = { ...this.status(), code };
        this.#publish(result);
        return result;
      } finally {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
        if (this.#pending === pending) this.#pending = null;
      }
    })();
    return { url: url.toString(), done };
  }

  /**
   * ログインの鍵で呼ぶ相手（RE:IT アカウント自身・配布の置き場）に使う鍵。対象をそのオリジンに絞って取る。
   * SODATEAI・TSUGIMO の呼び出しには使わない（本体の接続を使う、D-58①②）。
   * 更新用の鍵が使えなくなったら、ログアウトの状態にして ERR-120。つながらなければ ERR-121。
   */
  async accessToken(service: Pick<ServiceDefinition, 'origin'>, options: { keepLogin?: boolean } = {}): Promise<string> {
    const cached = this.#access.get(service.origin);
    if (cached && cached.expiresAt - MARGIN_MS > this.#now()) return cached.token;
    // 更新用の鍵は使うたびに作り直されるので、同時に2つ取りに行かない
    return this.#refreshing.run(async () => {
      const again = this.#access.get(service.origin);
      if (again && again.expiresAt - MARGIN_MS > this.#now()) return again.token;
      const refresh = this.#secrets.get(REFRESH_KEY);
      if (refresh === null) throw new AppError('ERR-120');
      // ログインで許した対象（RE:IT アカウントと配布の置き場）の外へは取らない
      if (!this.#resources.includes(service.origin)) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
      const discovery = await this.#discover();
      let tokens: TokenResponse;
      // 対象はログインで許したものを全部付ける。本物の RE:IT アカウントは、更新用の鍵を作り直すときに対象を今回のものだけに絞るので、
      // 1つだけ付けると、次にもう一方の対象で取り直せなくなる（ERR-121 が続く。AT-078 で見つかった、H-R04）。
      // そのため使う鍵の宛先は RE:IT アカウントと配布の置き場の両方になる（どちらも SHISHOAI のための相手。SODATEAI・TSUGIMO は入れない）
      const ask = (resource: string | readonly string[]) => this.#token(discovery, { grant_type: 'refresh_token', refresh_token: refresh, client_id: ACCOUNT.clientId, resource });
      let covers: readonly string[] = this.#resources;
      try {
        try {
          tokens = await ask(this.#resources);
        } catch (error) {
          // 前の版が対象を1つに絞ってしまった更新用の鍵は、その1つでだけ取り直せる（断られても鍵は使い切られない）。一度だけ試す
          if (AppError.from(error).params?.['reason'] !== 'invalid_target' || this.#resources.length === 1) throw error;
          try {
            tokens = await ask(service.origin);
          } catch (single) {
            if (AppError.from(single).params?.['reason'] !== 'invalid_target') throw single;
            // この相手だけでも断られた。鍵がもう一方の相手に絞られている（前の版）なら、ログインし直すほかに直す道が無いので、
            // ログインが切れたことにして、ログインし直してもらう（両方の相手を許した鍵に戻る）。そうでなければ断られたまま返す
            for (const other of this.#resources.filter((r) => r !== service.origin)) {
              const probe = await ask(other).catch(() => null);
              if (probe) {
                // 確かめるために作り直された更新用の鍵は使わないので、返しておく（できなくても進める）
                if (typeof probe.refresh_token === 'string' && discovery.revocation_endpoint) {
                  await postForm(discovery.revocation_endpoint, { token: probe.refresh_token, token_type_hint: 'refresh_token', client_id: ACCOUNT.clientId }).catch(() => null);
                }
                // 取り直しの途中にログインし直していたら、新しいログインは消さない
                if (this.#secrets.get(REFRESH_KEY) === refresh) this.#lost();
                throw new AppError('ERR-120');
              }
            }
            throw single;
          }
          covers = [service.origin];
        }
      } catch (error) {
        if (AppError.from(error).code === 'ERR-120' && this.#secrets.get(REFRESH_KEY) === null) throw error;
        if (AppError.from(error).code !== 'ERR-120') throw error;
        // 読むだけの用事（連携の同意）で対象を断られても、ログインは消さない
        if (options.keepLogin) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
        if (this.#secrets.get(REFRESH_KEY) === refresh) this.#lost();
        throw error;
      }
      if (typeof tokens.access_token !== 'string' || tokens.access_token === '') throw new AppError('ERR-121');
      if (typeof tokens.refresh_token === 'string' && tokens.refresh_token !== '') this.#secrets.set(REFRESH_KEY, tokens.refresh_token);
      const seconds = typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? tokens.expires_in : 15 * 60;
      // 同じ鍵が使える相手の分も置いておく（もう一方のために取り直して鍵を回さない）
      for (const origin of covers) this.#access.set(origin, { token: tokens.access_token, expiresAt: this.#now() + seconds * 1000 });
      return tokens.access_token;
    });
  }

  /**
   * API-CNS-01。RE:IT アカウントの連携の同意を読む（FR-30、D-56⑤）。ログインしていなければ null。
   * 口は仮置き（GET /api/links/status、OQ-API-11）。鍵は RE:IT アカウントあて（resource は RE:IT アカウントのオリジン）。
   * 断られたら1回だけ取り直す。だめでも、つながらない・形が違うときも ERR-121（読むだけなのでログインは消さない）。
   * 口がまだ無い（404）も ERR-121 だが、記録には status を残す。知らない組は捨てる
   */
  async linkStatus(): Promise<LinkConsent[] | null> {
    if (this.status().status !== 'logged_in') return null;
    const self = { origin: this.#origin };
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(self, { keepLogin: true });
      let response: Response;
      try {
        response = await request(`${this.#origin}${LINK_STATUS_PATH}`, { authorization: `Bearer ${token}`, accept: 'application/json' });
      } catch {
        throw this.#unreachable('network');
      }
      if (response.status === 401) {
        await response.body?.cancel();
        this.forget(self);
        if (attempt === 0) continue;
        // 取り直した鍵も断られた：ログインは生きているので「つながらない」として出す
        throw this.#unreachable('status-401');
      }
      const text = await readText(response, MAX_LENGTH);
      if (text === null) throw this.#unreachable(`status-${response.status}`);
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        throw this.#unreachable('shape');
      }
      const items = (value as { items?: unknown })?.items;
      if (!Array.isArray(items)) throw this.#unreachable('shape');
      return items.flatMap((item): LinkConsent[] => {
        const v = item as Record<string, unknown> | null;
        if (!v || v['pair'] !== 'sodateai-tsugimo' || typeof v['on'] !== 'boolean' || typeof v['usable'] !== 'boolean') return [];
        return [{ pair: 'sodateai-tsugimo', on: v['on'], usable: v['usable'] }];
      });
    }
  }

  /** 同意・取消をする RE:IT アカウントの画面 */
  get linksPage(): string {
    return `${this.#origin}/links`;
  }

  #unreachable(reason: string): AppError {
    this.#log.info('account.call', { key: 'links', ok: false, reason });
    return new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
  }

  /** サービスがその鍵を断ったときに、メモリの鍵を捨てる（次は取り直す） */
  forget(service: Pick<ServiceDefinition, 'origin'>): void {
    this.#access.delete(service.origin);
  }

  /** API-SVC-02。更新用の鍵を取り消して消す（取り消しに失敗しても PC からは消す）。AI に渡した鍵は残す */
  async logout(): Promise<void> {
    this.#pending?.cancel();
    const refresh = this.#secrets.get(REFRESH_KEY);
    this.#secrets.delete(REFRESH_KEY);
    this.#access.clear();
    this.#expired = false;
    if (refresh !== null) {
      try {
        const discovery = await this.#discover();
        if (discovery.revocation_endpoint) await postForm(discovery.revocation_endpoint, { token: refresh, token_type_hint: 'refresh_token', client_id: ACCOUNT.clientId });
      } catch {
        this.#log.error('account.revoke.failed');
      }
    }
    this.#publish(this.status());
  }

  dispose(): void {
    this.#pending?.cancel();
    for (const cancel of this.#devices) cancel();
  }

  /**
   * 確認コード方式（RFC 8628、約束4）でそのサービスの鍵を取る。AI に渡す鍵（FR-54、SR-19）と本体の接続（D-58②）の両方に使う。
   * 登録名はそのサービスの AI の登録名で、対象は RE:IT アカウントがその登録名から決める。範囲・種類・端末名を名のる（REITAccount FR-5）。
   * 本人がブラウザで許可する場所を返し、許可されたら done が鍵を返す。断られた・期限が切れたら ERR-134、つながらなければ ERR-121。
   * SHISHOAI のログインの鍵は渡さない（別の登録名で、別の鍵を取る）
   */
  async beginDevice(service: ServiceDefinition, ask: DeviceRequest): Promise<{ url: string; userCode: string; done: Promise<AiKey> }> {
    const clientId = service.link.clientId;
    if (this.status().status !== 'logged_in') throw new AppError('ERR-120');
    const discovery = await this.#discover();
    const endpoint = discovery.device_authorization_endpoint;
    if (!endpoint) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    let started: Record<string, unknown>;
    try {
      const response = await postForm(endpoint, { client_id: clientId, scope: ask.scopes.join(' '), ai_kind: ask.aiKind, device_name: deviceName(ask.deviceName) });
      const text = response.ok ? await readText(response, MAX_LENGTH) : (await response.body?.cancel(), null);
      started = JSON.parse(text ?? 'null') as Record<string, unknown>;
    } catch {
      throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    }
    const deviceCode = started?.['device_code'];
    const userCode = started?.['user_code'];
    const link = started?.['verification_uri_complete'] ?? started?.['verification_uri'];
    // 本人に開いてもらう場所も、認証サービスのオリジンのものだけ
    if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || !sameOrigin(link, this.#origin)) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    const expiresIn = typeof started['expires_in'] === 'number' && started['expires_in'] > 0 ? started['expires_in'] : 300;
    let interval = typeof started['interval'] === 'number' && started['interval'] >= 0 ? started['interval'] : 5;
    const deadline = this.#now() + expiresIn * 1000;
    let cancelled = false;
    const cancel = () => (cancelled = true);
    this.#devices.add(cancel);
    const done = (async (): Promise<AiKey> => {
      try {
        while (!cancelled && this.#now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, interval * 1000));
          let response: Response;
          try {
            response = await postForm(discovery.token_endpoint, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: clientId });
          } catch {
            throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
          }
          let value: (TokenResponse & { error?: unknown }) | null;
          try {
            // 待っている間は 400 と error（authorization_pending など）が返る（RFC 8628 3.5）
            value = JSON.parse((await readText(response, MAX_LENGTH, true)) ?? 'null') as (TokenResponse & { error?: unknown }) | null;
          } catch {
            throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
          }
          if (response.ok) {
            if (typeof value?.refresh_token !== 'string' || value.refresh_token === '' || typeof value.access_token !== 'string') throw new AppError('ERR-134', { params: { reason: 'error' } });
            const seconds = typeof value.expires_in === 'number' && value.expires_in > 0 ? value.expires_in : 15 * 60;
            return { clientId, refreshToken: value.refresh_token, accessToken: value.access_token, expiresAt: this.#now() + seconds * 1000, tokenEndpoint: discovery.token_endpoint };
          }
          if (response.status >= 500) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
          if (value?.error === 'authorization_pending') continue;
          if (value?.error === 'slow_down') {
            interval += 5;
            continue;
          }
          throw new AppError('ERR-134', { params: { reason: value?.error === 'access_denied' ? 'cancelled' : 'error' } });
        }
        throw new AppError('ERR-134', { params: { reason: cancelled ? 'restarted' : 'timeout' } });
      } finally {
        this.#devices.delete(cancel);
      }
    })();
    return { url: link as string, userCode, done };
  }

  /**
   * 確認コードで取った鍵（本体の接続）を取り直す。使えなくなっていれば（取り消された・期限切れ）ERR-120、つながらなければ ERR-121。
   * 新しい更新用の鍵が返れば添える（RE:IT アカウントは使うたびに作り直す）
   */
  async refreshDeviceKey(clientId: string, refreshToken: string): Promise<{ accessToken: string; refreshToken: string | null; expiresAt: number }> {
    const discovery = await this.#discover();
    const tokens = await this.#token(discovery, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
    if (typeof tokens.access_token !== 'string' || tokens.access_token === '') throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    const seconds = typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? tokens.expires_in : 15 * 60;
    const next = typeof tokens.refresh_token === 'string' && tokens.refresh_token !== '' ? tokens.refresh_token : null;
    return { accessToken: tokens.access_token, refreshToken: next, expiresAt: this.#now() + seconds * 1000 };
  }

  /** 確認コードで取った鍵を取り消す（RFC 7009）。登録名は鍵を取ったもの。つながらなければ ERR-121（PC からはまだ消さない） */
  async revokeAiKey(token: string, clientId: string): Promise<void> {
    const discovery = await this.#discover();
    if (!discovery.revocation_endpoint) return;
    let response: Response;
    try {
      response = await postForm(discovery.revocation_endpoint, { token, token_type_hint: 'refresh_token', client_id: clientId });
    } catch {
      throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    }
    await response.body?.cancel();
    if (response.status >= 500) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
  }

  #lost(): void {
    this.#secrets.delete(REFRESH_KEY);
    this.#access.clear();
    this.#expired = true;
    this.#publish({ status: 'expired', code: 'ERR-120' });
  }

  /** 端点は OpenID Connect の案内から取り、すべて認証サービスと同じオリジンのものだけを使う */
  async #discover(): Promise<Discovery> {
    if (this.#discovery) return this.#discovery;
    let value: Record<string, unknown>;
    try {
      const text = await readText(await request(`${this.#origin}/.well-known/openid-configuration`, { accept: 'application/json' }), MAX_LENGTH);
      if (text === null) throw new Error('no body');
      value = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    }
    const issuer = typeof value['issuer'] === 'string' ? value['issuer'].replace(/\/$/, '') : '';
    const ok =
      issuer === this.#origin &&
      sameOrigin(value['authorization_endpoint'], this.#origin) &&
      sameOrigin(value['token_endpoint'], this.#origin) &&
      (value['revocation_endpoint'] === undefined || sameOrigin(value['revocation_endpoint'], this.#origin)) &&
      (value['device_authorization_endpoint'] === undefined || sameOrigin(value['device_authorization_endpoint'], this.#origin));
    if (!ok) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    this.#discovery = {
      issuer,
      authorization_endpoint: value['authorization_endpoint'] as string,
      token_endpoint: value['token_endpoint'] as string,
      ...(typeof value['revocation_endpoint'] === 'string' && { revocation_endpoint: value['revocation_endpoint'] }),
      ...(typeof value['device_authorization_endpoint'] === 'string' && { device_authorization_endpoint: value['device_authorization_endpoint'] }),
    };
    return this.#discovery;
  }

  /** 鍵の端点を呼ぶ。400・401（invalid_grant など）は ERR-120、5xx・つながらないは ERR-121 */
  async #token(discovery: Discovery, form: Record<string, string | readonly string[]>): Promise<TokenResponse> {
    let response: Response;
    try {
      response = await postForm(discovery.token_endpoint, form);
    } catch {
      throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    }
    if (response.status === 400 || response.status === 401) {
      let error: unknown = null;
      try {
        error = (JSON.parse((await readText(response, MAX_LENGTH, true)) ?? 'null') as { error?: unknown } | null)?.error ?? null;
      } catch {
        error = null;
      }
      // 対象・範囲を断られただけ（前の版で取ったログインに新しい対象が無いなど）は、鍵が使えなくなったのではない。ログインは消さない
      if (form['grant_type'] === 'refresh_token' && (error === 'invalid_target' || error === 'invalid_scope')) {
        throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント', reason: String(error) } });
      }
      throw new AppError(form['grant_type'] === 'refresh_token' ? 'ERR-120' : 'ERR-122', { params: { reason: 'error' } });
    }
    const text = await readText(response, MAX_LENGTH);
    if (text === null) throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null) throw new Error('shape');
      return value as TokenResponse;
    } catch {
      throw new AppError('ERR-121', { params: { service: 'RE:IT アカウント' } });
    }
  }

  /**
   * ID トークンの中身を確かめる（発行者・宛先・nonce・期限）。鍵は TLS で直接受け取るので、署名の確かめは省く（OpenID Connect Core 3.1.3.7 の 6）。
   */
  #checkIdToken(idToken: unknown, issuer: string, nonce: string): void {
    const claims = typeof idToken === 'string' ? decodeJwtPayload(idToken) : null;
    const aud = claims?.['aud'];
    const audOk = aud === ACCOUNT.clientId || (Array.isArray(aud) && aud.includes(ACCOUNT.clientId));
    const exp = claims?.['exp'];
    const ok =
      claims !== null &&
      typeof claims['iss'] === 'string' &&
      claims['iss'].replace(/\/$/, '') === issuer &&
      audOk &&
      claims['nonce'] === nonce &&
      typeof exp === 'number' &&
      exp * 1000 > this.#now();
    if (!ok) throw new AppError('ERR-122', { params: { reason: 'error' } });
  }
}
