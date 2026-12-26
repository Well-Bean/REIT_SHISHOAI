/**
 * 配る相手の契約を、置き場が自分で確かめる（D-57、OQ-API-09、連携契約 C8）。
 * 本人がいま出した置き場あての RE:IT アカウントの鍵と引き換えに、RE:IT アカウントから各サービスあての「契約を聞くだけの鍵」（plan.read・5分）を受け取り、
 * 各サービスの「有料かどうか」の口（SODATEAI API-SHS-01、TSUGIMO も同じ形）に聞く。
 * - 答えは本人とサービスごとに5分だけ、この Worker の中で覚える（保存しない）
 * - 聞けない・答えが無い・設定が無いときは有料でないとみなす（有料向けを出さない側に倒す）。全員向けは出す
 */
import { SERVICE_DEFINITIONS, SERVICE_IDS, type ServiceId, type SkillAudience } from '#contracts/desktop-link';
import type { Deps, Env } from './app.ts';

/** RE:IT アカウントに登録した置き場のクライアント ID（REITAccount D-8） */
export const DIST_CLIENT_ID = 'shishoai-dist';
/** 各サービスの「有料かどうか」の口（連携契約 C8） */
export const PLAN_STATUS_PATH = '/api/v1/integrations/shishoai/plan-status';
const REMEMBER_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 5000;
const MAX_REMEMBERED = 10_000;
const remembered = new Map<string, { at: number; paid: boolean }>();

/** 試験のときだけ使う：覚えた答えを消す */
export function forgetPlans(): void {
  remembered.clear();
}

async function exchange(env: Env, deps: Deps, userToken: string, service: ServiceId): Promise<string | null> {
  const form = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    subject_token: userToken,
    audience: service,
    scope: 'plan.read',
  });
  const response = await deps.fetch(new URL('/api/links/token', env.ACCOUNT_ISSUER).href, {
    method: 'POST',
    headers: { authorization: `Basic ${btoa(`${DIST_CLIENT_ID}:${env.DIST_CLIENT_SECRET}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // RE:IT アカウントが止まっているときは聞けなかったことにする。断られた（invalid_grant は「本人がそのサービスを使っていない」も含む）ときは有料でない
  if (response.status === 429 || response.status >= 500) throw new Error('account unavailable');
  if (!response.ok) return null;
  const body = (await response.json()) as { access_token?: unknown };
  return typeof body.access_token === 'string' ? body.access_token : null;
}

async function ask(env: Env, deps: Deps, userToken: string, service: ServiceId): Promise<boolean> {
  const key = await exchange(env, deps, userToken, service);
  if (!key) return false;
  const response = await deps.fetch(SERVICE_DEFINITIONS[service].origin + PLAN_STATUS_PATH, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 429 || response.status >= 500) throw new Error('service unavailable');
  if (!response.ok) return false;
  const body = (await response.json()) as { paid?: unknown };
  return body.paid === true;
}

/** 本人が有料のサービス。聞けなかったものは入れない */
async function paid(env: Env, deps: Deps, sub: string, userToken: string, service: ServiceId): Promise<boolean> {
  const id = `${service}:${sub}`;
  const hit = remembered.get(id);
  if (hit && deps.now() - hit.at < REMEMBER_MS) return hit.paid;
  if (!env.ACCOUNT_ISSUER || !env.DIST_CLIENT_SECRET) return false;
  const answer = await ask(env, deps, userToken, service).catch(() => null);
  // 聞けなかったときは覚えない（次の呼び出しで聞き直す）
  if (answer === null) return false;
  if (remembered.size >= MAX_REMEMBERED) remembered.clear();
  remembered.set(id, { at: deps.now(), paid: answer });
  return answer;
}

/**
 * 出してよい相手。アプリが送った相手（asked）を上限にして、サービス向けは置き場が確かめたものだけを残す（D-57④）。
 */
export async function allowedAudiences(env: Env, deps: Deps, sub: string, userToken: string, asked: readonly string[]): Promise<SkillAudience[]> {
  const audiences: SkillAudience[] = asked.includes('all') ? ['all'] : [];
  for (const service of SERVICE_IDS) {
    if (asked.includes(service) && (await paid(env, deps, sub, userToken, service))) audiences.push(service);
  }
  return audiences;
}
