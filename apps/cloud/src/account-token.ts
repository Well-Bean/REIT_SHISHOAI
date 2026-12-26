/**
 * RE:IT アカウントの鍵の確かめ（配布の置き場、API-SKL-07・08、SR-3・SR-5）。
 * アプリが置き場を対象（resource、RFC 8707）に絞って取った鍵だけを受ける：発行元・宛先・期限・署名（JWKS）を確かめ、本人の sub を返す。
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
  return JSON.parse(new TextDecoder().decode(bytes(part)));
}
function bytes(part: string): Uint8Array<ArrayBuffer> {
  const text = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

async function keys(url: string, deps: Deps, fresh: boolean): Promise<Jwk[]> {
  const hit = cache.get(url);
  if (hit && !fresh && deps.now() - hit.at < HOUR_MS) return hit.keys;
  const response = await deps.fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new AppError('ERR-004');
  const body = (await response.json()) as { keys?: Jwk[] };
  const list = Array.isArray(body.keys) ? body.keys : [];
  cache.set(url, { at: deps.now(), keys: list });
  return list;
}

async function verifySignature(alg: string, key: Jwk, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    if (alg === 'EdDSA' && key.kty === 'OKP' && key.crv === 'Ed25519') {
      const imported = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: key.x }, { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify('Ed25519', imported, signature, data);
    }
    if (alg === 'RS256' && key.kty === 'RSA') {
      const imported = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: key.n, e: key.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', imported, signature, data);
    }
  } catch {
    return false;
  }
  return false;
}

/** Authorization の Bearer の中身（無ければ空） */
export function bearerOf(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

/** 本人の sub を返す。鍵が無い・違う・期限切れ・宛先が置き場でない・設定が無いときは ERR-004 */
export async function verifyAccountToken(request: Request, env: Env, deps: Deps): Promise<string> {
  if (!env.ACCOUNT_ISSUER || !env.ACCOUNT_JWKS_URL) throw new AppError('ERR-004');
  const token = bearerOf(request);
  const parts = token.split('.');
  if (parts.length !== 3) throw new AppError('ERR-004');
  let head: { alg?: string; kid?: string };
  let payload: { iss?: string; aud?: string | string[]; sub?: string; exp?: number; nbf?: number; cid?: string };
  try {
    head = decode(parts[0]!) as typeof head;
    payload = decode(parts[1]!) as typeof payload;
  } catch {
    throw new AppError('ERR-004');
  }
  const alg = head.alg ?? '';
  let key = (await keys(env.ACCOUNT_JWKS_URL, deps, false)).find((k) => k.kid === head.kid);
  // 鍵は入れ替わるので、知らない kid なら1回だけ取り直す
  key ??= (await keys(env.ACCOUNT_JWKS_URL, deps, true)).find((k) => k.kid === head.kid);
  if (!key || !(await verifySignature(alg, key, bytes(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)))) throw new AppError('ERR-004');
  const now = deps.now();
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  // 宛先は置き場のオリジン。会員の AI に渡した鍵（cid 付き）は受けない（SR-3）
  if (payload.iss !== env.ACCOUNT_ISSUER || !audiences.includes(new URL(request.url).origin) || payload.cid !== undefined) throw new AppError('ERR-004');
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) throw new AppError('ERR-004');
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf * 1000 > now + SKEW_MS)) throw new AppError('ERR-004');
  if (typeof payload.sub !== 'string' || payload.sub === '') throw new AppError('ERR-004');
  return payload.sub;
}
