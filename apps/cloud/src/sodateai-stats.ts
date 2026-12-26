/**
 * SODATEAI の段階別の人数（SODATEAI API-ADM-21、約束9）を読む。運営ダッシュボードの KPI-9・15（D-56⑦）と、サービス別の人数（FR-23、D-70⑦）で使う。
 * Cloudflare Access のサービス用の通行証を見出しで渡す。転送には従わず、5秒で打ち切る。読めなくてもダッシュボードは止めない
 */
import type { Deps, Env } from './app.ts';

/** SODATEAI の段階別の人数（API-ADM-21）。月ごと。人数は5人未満が null */
const SODATEAI_ORIGIN = 'https://sodateai.reit-platform.com';
const FUNNEL_PATH = '/admin/api/v1/stats/funnel';
/** 期間が長くても SODATEAI に聞くのは終わりの月から数えてこの月数まで */
const FUNNEL_MONTHS = 6;
function sodateaiOrigin(env: Env): string | null {
  const origin = env.SODATEAI_ORIGIN ?? SODATEAI_ORIGIN;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin ? origin : null;
  } catch {
    return null;
  }
}
/** from〜to にかかる月（古い順、終わりから FUNNEL_MONTHS まで） */
export function monthsOf(from: string, to: string): string[] {
  const months: string[] = [];
  let [y, m] = to.slice(0, 7).split('-').map(Number) as [number, number];
  const first = from.slice(0, 7);
  while (months.length < FUNNEL_MONTHS) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    if (month < first) break;
    months.unshift(month);
    m -= 1;
    if (m === 0) [y, m] = [y - 1, 12];
  }
  return months;
}
/** 登録から有料までの4段階（API-ADM-21 の名前） */
export const FUNNEL_STAGES = ['registered', 'trialStarted', 'trialCompleted', 'paid'] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];
/** 流入元1つの、その月の人数。null は5人未満 */
export type ChannelFunnel = { channel: string } & Record<FunnelStage, number | null>;
export interface SodateaiFunnel {
  /** 流入元ごとの人数。まだその月の集計が無ければ 'none'、形が違って読めなければ null */
  channels: ChannelFunnel[] | 'none' | null;
  desktopSenders: number | null;
  linkValue: { yes: number | null; partly: number | null; no: number | null };
}
const count = (v: unknown): number | null | undefined => (v === null ? null : typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);

/** 流入元ごとの人数。1つでも形が違えば、間違った数を出さないように全部を使わない */
function readChannels(body: { channels?: unknown; aggregatedThrough?: unknown }): SodateaiFunnel['channels'] {
  if (!Array.isArray(body.channels) || body.channels.length === 0 || body.channels.length > 20) return null;
  // 集計がまだ無い月は、数がすべて 0 で返る。0人と取り違えない
  if (body.aggregatedThrough === null) return 'none';
  const rows: ChannelFunnel[] = [];
  for (const raw of body.channels as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const row = raw as Record<string, unknown>;
    if (typeof row['channel'] !== 'string' || !/^[a-z][a-z0-9-]{0,29}$/.test(row['channel'])) return null;
    const stages = FUNNEL_STAGES.map((stage) => [stage, count(row[stage])] as const);
    if (stages.some(([, n]) => n === undefined)) return null;
    rows.push({ channel: row['channel'], ...(Object.fromEntries(stages) as Record<FunnelStage, number | null>) });
  }
  return rows;
}

/** 読めなければ null（ダッシュボードは止めない）。転送には従わず（通行証を別の場所へ渡さない）、5秒で打ち切る */
async function sodateaiFunnel(env: Env, deps: Deps, month: string): Promise<SodateaiFunnel | 'unset' | null> {
  if (!env.SODATEAI_STATS_CLIENT_ID || !env.SODATEAI_STATS_CLIENT_SECRET) return 'unset';
  const origin = sodateaiOrigin(env);
  if (!origin) return null;
  try {
    const response = await deps.fetch(`${origin}${FUNNEL_PATH}?${new URLSearchParams({ month })}`, {
      headers: { 'cf-access-client-id': env.SODATEAI_STATS_CLIENT_ID, 'cf-access-client-secret': env.SODATEAI_STATS_CLIENT_SECRET, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (response.type === 'opaqueredirect' || response.status !== 200) return null;
    const body = (await response.json()) as { desktopSenders?: unknown; linkValue?: Record<string, unknown>; channels?: unknown; aggregatedThrough?: unknown };
    const senders = count(body.desktopSenders);
    const yes = count(body.linkValue?.['yes']);
    const partly = count(body.linkValue?.['partly']);
    const no = count(body.linkValue?.['no']);
    if (senders === undefined || yes === undefined || partly === undefined || no === undefined) return null;
    return { channels: readChannels(body), desktopSenders: senders, linkValue: { yes, partly, no } };
  } catch {
    return null;
  }
}

export interface SodateaiMonths {
  senders: [string, number | null][];
  linkValue: SodateaiFunnel['linkValue'];
  /** 月ごとの、流入元別の人数。月をまたいで足さない */
  channels: [string, SodateaiFunnel['channels']][];
}
/** 期間にかかる月をまとめて読む。答えは足し、どれかの月が5人未満（null）なら null。どれかの月が読めなければ全体を null */
export async function sodateaiMonths(env: Env, deps: Deps, months: string[]): Promise<SodateaiMonths | 'unset' | null> {
  const results = await Promise.all(months.map((m) => sodateaiFunnel(env, deps, m)));
  if (results.includes('unset')) return 'unset';
  if (results.some((r) => r === null)) return null;
  const rows = results as SodateaiFunnel[];
  const add = (key: 'yes' | 'partly' | 'no') => rows.reduce<number | null>((sum, r) => (sum === null || r.linkValue[key] === null ? null : sum + r.linkValue[key]!), 0);
  return { channels: rows.map((r, i) => [months[i]!, r.channels]), senders: rows.map((r, i) => [months[i]!, r.desktopSenders]), linkValue: { yes: add('yes'), partly: add('partly'), no: add('no') } };
}
