/**
 * 運営者の画面の認証（SR-10）。Cloudflare Access が付ける署名（RS256 の JWT）を、Access の公開鍵で確かめる。
 * Access を通らずに Workers を直接呼んでも、署名が無ければ断る。
 */
import { AppError } from '#contracts/errors';
import type { Deps, Env } from './app.ts';

interface Jwk extends JsonWebKey {
  kid?: string;
}
const HOUR_MS = 60 * 60 * 1000;
const SKEW_MS = 60 * 1000;
const cache = new Map<string, { at: number; keys: Jwk[] }>();

function decode(part: string): unknown {
  const text = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0))));
}
function bytes(part: string): Uint8Array<ArrayBuffer> {
  const text = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

async function keys(env: Env, deps: Deps, fresh: boolean): Promise<Jwk[]> {
  const hit = cache.get(env.ACCESS_CERTS_URL);
  if (hit && !fresh && deps.now() - hit.at < HOUR_MS) return hit.keys;
  const response = await deps.fetch(env.ACCESS_CERTS_URL, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new AppError('ERR-004');
  const body = (await response.json()) as { keys?: Jwk[] };
  const list = Array.isArray(body.keys) ? body.keys : [];
  cache.set(env.ACCESS_CERTS_URL, { at: deps.now(), keys: list });
  return list;
}

/**
 * 運営者のメールを返す。署名が無い・違う・期限切れは ERR-004、運営者でなければ ERR-005。
 * service なら、運営の PC の SHISHOAI が使うサービス用の通行証（Access の service token）も受ける（D-54）。
 * そのときは「service:<通行証の ID>」を返す。通行証は ADMIN_SERVICE_TOKENS に載せたものだけ。
 */
export async function verifyAccess(request: Request, env: Env, deps: Deps, options: { service?: boolean } = {}): Promise<string> {
  const token = request.headers.get('cf-access-jwt-assertion') ?? '';
  const parts = token.split('.');
  if (parts.length !== 3) throw new AppError('ERR-004');
  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; exp?: number; nbf?: number; iss?: string; email?: string; common_name?: string };
  try {
    header = decode(parts[0]!) as typeof header;
    payload = decode(parts[1]!) as typeof payload;
  } catch {
    throw new AppError('ERR-004');
  }
  if (header.alg !== 'RS256') throw new AppError('ERR-004');
  let key = (await keys(env, deps, false)).find((k) => k.kid === header.kid);
  // 鍵は入れ替わるので、知らない kid なら1回だけ取り直す
  key ??= (await keys(env, deps, true)).find((k) => k.kid === header.kid);
  if (!key) throw new AppError('ERR-004');
  const imported = await crypto.subtle.importKey('jwk', { kty: key.kty, n: key.n, e: key.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  let valid = false;
  try {
    valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', imported, bytes(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    valid = false;
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const now = deps.now();
  if (!valid || !audiences.includes(env.ACCESS_AUD) || typeof payload.exp !== 'number' || payload.exp * 1000 <= now) throw new AppError('ERR-004');
  // 発行元は、鍵を取りに行く運営のチームと同じでなければならない。まだ始まっていない署名も断る（時計のずれは1分まで）
  if (payload.iss !== new URL(env.ACCESS_CERTS_URL).origin) throw new AppError('ERR-004');
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf * 1000 > now + SKEW_MS)) throw new AppError('ERR-004');
  if (options.service && !payload.email && typeof payload.common_name === 'string' && payload.common_name !== '') {
    const tokens = (env.ADMIN_SERVICE_TOKENS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!tokens.includes(payload.common_name)) throw new AppError('ERR-005');
    return `service:${payload.common_name}`;
  }
  const admins = (env.ADMIN_EMAILS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const email = (payload.email ?? '').toLowerCase();
  if (!admins.includes(email)) throw new AppError('ERR-005');
  return email;
}
