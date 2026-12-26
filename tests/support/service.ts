/**
 * SHISHOAI サービス（Workers）を、手元の Node.js でそのまま動かす試験の部品。
 * D1 は node:sqlite、R2 は覚えておくだけの入れ物で代わりをする。運営の画面の認証（Cloudflare Access）は試験の鍵で署名する。
 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { handle, type Deps, type Env, type R2Bucket, type RateLimiter } from '#cloud/app';
import type { D1Database, D1PreparedStatement } from '#cloud/d1';

class Statement implements D1PreparedStatement {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly values: SQLInputValue[];
  constructor(db: DatabaseSync, sql: string, values: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    return new Statement(this.db, this.sql, values as SQLInputValue[]);
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.values) as T | undefined) ?? null;
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }
  async run(): Promise<{ meta: { changes: number } }> {
    return { meta: { changes: Number(this.db.prepare(this.sql).run(...this.values).changes) } };
  }
}

export function memoryD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync('apps/cloud/migrations').sort()) db.exec(readFileSync(`apps/cloud/migrations/${file}`, 'utf8'));
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function memoryR2(files: Record<string, string | Uint8Array> = {}): R2Bucket & { files: Record<string, string | Uint8Array> } {
  return {
    files,
    async get(key) {
      const value = files[key];
      if (value === undefined) return null;
      const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
      return { body: new Blob([bytes]).stream(), text: async () => bytes.toString('utf8'), size: bytes.length };
    },
    async put(key, value) {
      files[key] = Uint8Array.from(value);
    },
  };
}

export interface Mail {
  from: string;
  to: string[];
  reply_to: string;
  subject: string;
  text: string;
}

/** 運営者の画面（Access を通ったときに付く署名）を作る鍵 */
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
export function accessToken(email: string, aud = 'test-aud', exp = Math.floor(Date.now() / 1000) + 600, more: { iss?: string; nbf?: number } = {}): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = `${part({ alg: 'RS256', kid: 'test', typ: 'JWT' })}.${part({ email, aud: [aud], exp, iss: 'https://test.cloudflareaccess.com', ...more })}`;
  return `${head}.${sign('sha256', Buffer.from(head), keys.privateKey).toString('base64url')}`;
}

/** サービス用の通行証（Access の service token）を通ったときに付く署名。email は無く common_name に ID が入る */
export function serviceAccessToken(commonName: string, aud = 'test-aud'): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = `${part({ alg: 'RS256', kid: 'test', typ: 'JWT' })}.${part({ type: 'app', common_name: commonName, sub: '', aud: [aud], exp: Math.floor(Date.now() / 1000) + 600, iss: 'https://test.cloudflareaccess.com' })}`;
  return `${head}.${sign('sha256', Buffer.from(head), keys.privateKey).toString('base64url')}`;
}

/** RE:IT アカウントの代わり：置き場を宛先にした鍵（RFC 8707 の resource で絞ったもの） */
const accountKeys = generateKeyPairSync('ed25519');
const accountJwk = { ...accountKeys.publicKey.export({ format: 'jwk' }), kid: 'account-test', alg: 'EdDSA', use: 'sig' };
export const ACCOUNT_ISSUER = 'https://account.test';
const DIST_SECRET = 'test-only-dist-secret';
export function accountToken(sub: string, more: Record<string, unknown> = {}, aud = 'https://api.reit-platform.com'): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: 'EdDSA', kid: 'account-test', typ: 'at+jwt' })}.${part({ iss: ACCOUNT_ISSUER, aud, sub, iat: now, exp: now + 600, ...more })}`;
  return `${head}.${sign(null, Buffer.from(head), accountKeys.privateKey).toString('base64url')}`;
}

/** Workers の Rate Limiting の代わり。同じ鍵を max 回まで通す（時間では戻らない） */
export function memoryLimiter(max: number): RateLimiter {
  const seen = new Map<string, number>();
  return {
    async limit({ key }) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return { success: seen.get(key)! <= max };
    },
  };
}

export class Service {
  readonly db = memoryD1();
  readonly r2 = memoryR2();
  readonly mails: Mail[] = [];
  /** Access の前で受ける、サービス用の通行証（ID → 秘密）。合えば署名を付けて通す（Access と同じ） */
  readonly serviceTokens = new Map<string, string>();
  /** 次のメール送信を失敗させる回数 */
  failMails = 0;
  /** RE:IT アカウントと各サービスの代わり（D-57）：本人（sub）ごとに、使っているサービスと有料かどうか。'down' は答えない */
  readonly plans = new Map<string, Partial<Record<'sodateai' | 'tsugimo', boolean | 'down'>>>();
  /** SODATEAI の段階別の人数（API-ADM-21）の答え。'down' は 503。受けた要求の見出しは funnelCalls に残す */
  funnel: Record<string, unknown> | 'down' | 'redirect' = { month: '', desktopSenders: 7, linkValue: { yes: 6, partly: 2, no: 2 } };
  readonly funnelCalls: { url: string; id: string | null; secret: string | null }[] = [];
  /** 各サービスの「有料かどうか」の口が呼ばれた回数 */
  planCalls = 0;
  now = Date.now();
  url = '';
  readonly env: Env;
  #server: Server | null = null;

  constructor() {
    this.env = {
      DB: this.db,
      FILES: this.r2,
      ACCESS_AUD: 'test-aud',
      ACCESS_CERTS_URL: 'https://test.cloudflareaccess.com/cdn-cgi/access/certs',
      ADMIN_EMAILS: 'admin@example.com',
      RESEND_API_KEY: 'test-key',
      MAIL_FROM: 'noreply@example.com',
      INQUIRY_TO: 'support@example.com',
      INQUIRY_LIMITER: memoryLimiter(1000),
      INQUIRY_SECRET: "test-only-inquiry-secret",
      ACCOUNT_ISSUER,
      ACCOUNT_JWKS_URL: `${ACCOUNT_ISSUER}/.well-known/jwks.json`,
      DIST_CLIENT_SECRET: DIST_SECRET,
    };
  }

  readonly deps: Deps = {
    now: () => this.now,
    fetch: async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === this.env.ACCESS_CERTS_URL) return Response.json({ keys: [jwk] });
      if (url === this.env.ACCOUNT_JWKS_URL) return Response.json({ keys: [accountJwk] });
      if (url === `${ACCOUNT_ISSUER}/api/links/token`) return this.#planKey(init);
      const plan = /^https:\/\/(sodateai|tsugimo)\.reit-platform\.com\/api\/v1\/integrations\/shishoai\/plan-status$/.exec(url);
      if (plan) return this.#planStatus(plan[1] as 'sodateai' | 'tsugimo', init);
      if (url.startsWith('https://sodateai.reit-platform.com/admin/api/v1/stats/funnel?')) {
        const headers = new Headers(init?.headers);
        this.funnelCalls.push({ url, id: headers.get('cf-access-client-id'), secret: headers.get('cf-access-client-secret') });
        if (init?.redirect !== 'manual') return new Response('redirect must not be followed', { status: 500 });
        if (headers.get('cf-access-client-id') !== 'stats-id' || headers.get('cf-access-client-secret') !== 'stats-secret') return new Response(null, { status: 403 });
        if (this.funnel === 'down') return new Response('down', { status: 503 });
        if (this.funnel === 'redirect') return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/steal' } });
        return Response.json(this.funnel);
      }
      if (url === 'https://api.resend.com/emails') {
        if (this.failMails > 0) {
          this.failMails--;
          return new Response('down', { status: 503 });
        }
        this.mails.push(JSON.parse(String(init?.body)) as Mail);
        return Response.json({ id: randomUUID() });
      }
      return new Response('not found', { status: 404 });
    },
  };

  /** RE:IT アカウントの窓口の代わり（REITAccount D-8）：置き場の秘密と本人の鍵を見て、使っているサービスあての鍵を出す */
  #planKey(init?: RequestInit): Response {
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Basic ${btoa(`shishoai-dist:${DIST_SECRET}`)}`) return Response.json({ error: 'invalid_client' }, { status: 401 });
    const form = new URLSearchParams(String(init?.body));
    if (form.get('scope') !== 'plan.read' || form.get('subject_token_type') !== 'urn:ietf:params:oauth:token-type:access_token') return Response.json({ error: 'invalid_request' }, { status: 400 });
    const sub = (JSON.parse(Buffer.from(String(form.get('subject_token')).split('.')[1] ?? '', 'base64url').toString() || '{}') as { sub?: string }).sub ?? '';
    const service = form.get('audience') as 'sodateai' | 'tsugimo';
    if (this.plans.get(sub)?.[service] === undefined) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: `plan.${service}.${sub}`, token_type: 'Bearer', expires_in: 300, scope: 'plan.read' });
  }

  /** 各サービスの「有料かどうか」の口の代わり（SODATEAI API-SHS-01） */
  #planStatus(service: 'sodateai' | 'tsugimo', init?: RequestInit): Response {
    this.planCalls++;
    const [kind, to, sub] = (new Headers(init?.headers).get('authorization') ?? '').replace(/^Bearer /, '').split('.');
    if (kind !== 'plan' || to !== service || !sub) return new Response(null, { status: 401 });
    const paid = this.plans.get(sub)?.[service];
    if (paid === 'down') return new Response('down', { status: 503 });
    return Response.json({ paid: paid === true });
  }

  call(path: string, init: RequestInit = {}): Promise<Response> {
    return handle(new Request(`https://api.reit-platform.com${path}`, init), this.env, this.deps);
  }

  /** PC の Runtime からつなぐための口 */
  static async start(t: TestContext): Promise<Service> {
    const service = new Service();
    service.#server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
      const id = headers.get('cf-access-client-id');
      if (id !== null) {
        // Access の代わり：通行証が合わなければ Workers まで届かない
        if (service.serviceTokens.get(id) !== headers.get('cf-access-client-secret')) {
          res.writeHead(403).end();
          return;
        }
        headers.delete('cf-access-client-id');
        headers.delete('cf-access-client-secret');
        headers.set('cf-access-jwt-assertion', serviceAccessToken(id));
      }
      const response = await handle(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body }), service.env, service.deps);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise<void>((resolve) => service.#server!.listen(0, '127.0.0.1', resolve));
    const address = service.#server.address();
    service.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    t.after(() => new Promise<void>((resolve) => service.#server!.close(() => resolve())));
    return service;
  }

  rows<T = Record<string, unknown>>(sql: string): T[] {
    return this.db.raw.prepare(sql).all().map((row) => ({ ...row })) as T[];
  }
}
