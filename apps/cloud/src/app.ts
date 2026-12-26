/**
 * SHISHOAI サービス（Cloudflare Workers）の入口。Workers の仕組みに依存しない形にして、試験から Node.js でそのまま動かす。
 * - /v1/telemetry … 計測（API-TEL-01・03）
 * - /v1/inquiries … 問い合わせ（API-HLP-02）
 * - /v1/admin/*、/admin … 運営ダッシュボード（API-ADM-01、FR-22・32）。Cloudflare Access を通った運営者だけ
 * - /releases/…、/model-manifest.json、/operator.json、/files/… … 置いたファイル（API-UPD-03・05、API-MDL-04）
 * - /download/{os} … 数えてからファイルへ送る（API-UPD-04）
 * - /v1/skills/catalog、/v1/skills/files/… … 運営が配る Skills の目録とファイル（API-SKL-07、D-54）
 * - /v1/admin/skills … 運営の PC の SHISHOAI が署名した Skills を受け取る（API-SKL-08）。/admin/skills … 配る相手と停止（SC-A2）
 * - / … LP（運営が置いた LP の中にダウンロードの部分を差し込む。無ければダウンロードページ、D-59・API-UPD-06）
 * - /download … ダウンロードページ。/images/… … LP の写真（API-UPD-07）
 */
import { AppError, type ErrorCode } from '#contracts/errors';
import type { FieldIssue, Schema } from '#contracts/schema';
import { s } from '#contracts/schema';
import { hasToolSets, SERVICE_IDS, SKILL_AUDIENCES, type ServiceId, type SkillAudience } from '#contracts/desktop-link';
import { CHANNELS, inquiryBody, KPI_TARGETS, releaseInfo, skillUpload, telemetryBody, type ReleaseInfo, type SkillUploaded } from '#contracts/service';
import { ulid } from '#core/ulid';
import { verifyAccess } from './access.ts';
import { bearerOf, verifyAccountToken } from './account-token.ts';
import { monthsOf, sodateaiMonths, type SodateaiMonths } from './sodateai-stats.ts';
import { allowedAudiences } from './plan-check.ts';
import type { D1Database } from './d1.ts';
import { sendMail } from './outbound.ts';
import { imageType, insertDownload, parseSiteMeta, sha256, SITE_KEYS, siteCsp, type SiteMeta } from './site.ts';
import { ADMIN_RANGES, ADMIN_UNITS, adminPage, downloadPage, downloadSection, markedName, skillsAdminPage, type AdminRange, type AdminUnit, type DownloadRow, type Kpi, type ServiceFunnel, type SkillRow } from './views.ts';

export interface R2Object {
  body: ReadableStream;
  text(): Promise<string>;
  size: number;
}
export interface R2Bucket {
  get(key: string): Promise<R2Object | null>;
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
}
export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  /** Cloudflare Access のアプリの Audience（AUD） */
  ACCESS_AUD: string;
  /** https://<チーム>.cloudflareaccess.com/cdn-cgi/access/certs */
  ACCESS_CERTS_URL: string;
  /** 運営者のメール（カンマ区切り） */
  ADMIN_EMAILS?: string;
  /** Resend の送信用の鍵（wrangler secret で置く） */
  RESEND_API_KEY?: string;
  MAIL_FROM: string;
  INQUIRY_TO?: string;
  /** Workers の Rate Limiting（計測・ダウンロードの数え上げ。無ければ制限しない） */
  LIMITER?: RateLimiter;
  /** 問い合わせ専用の、より厳しい制限。無ければ問い合わせを受けない（メールの送信枠を守る） */
  INQUIRY_LIMITER?: RateLimiter;
  /** 1日（日本時間）に受ける問い合わせの上限。無ければ INQUIRY_DAILY_MAX */
  INQUIRY_DAILY_MAX?: string;
  /** 送り元の印を作る秘密の鍵（wrangler secret で置く）。無ければ問い合わせを受けない */
  INQUIRY_SECRET?: string;
  /** 運営の署名の公開鍵（Ed25519、SPKI の DER を base64。アプリの SKILLS_DIST.publicKey と同じ値）。無ければ Skills を受けない（D-54） */
  SKILLS_PUBLIC_KEY?: string;
  /** 運営の PC の SHISHOAI が使う、Access のサービス用の通行証の ID（カンマ区切り。wrangler secret で置く） */
  ADMIN_SERVICE_TOKENS?: string;
  /** RE:IT アカウントの発行元と公開鍵の場所。無ければ配る Skills の目録とファイルを出さない（API-SKL-07、OQ-API-09） */
  ACCOUNT_ISSUER?: string;
  ACCOUNT_JWKS_URL?: string;
  /** RE:IT アカウントに登録した置き場（shishoai-dist）の秘密（wrangler secret で置く）。無ければ有料向けの Skills を出さない（D-57） */
  DIST_CLIENT_SECRET?: string;
  /**
   * SODATEAI の段階別の人数（SODATEAI API-ADM-21、約束9）を読む、Cloudflare Access のサービス用の通行証（wrangler secret で置く）。
   * 無ければ KPI-9 と SODATEAI が受け取った人数を出さない
   */
  SODATEAI_STATS_CLIENT_ID?: string;
  SODATEAI_STATS_CLIENT_SECRET?: string;
  /** SODATEAI の場所。既定は本番。https だけ受ける */
  SODATEAI_ORIGIN?: string;
  /** "yes" のときだけ LP を検索に出す。先行公開のあいだは置かない（D-59⑤。一般公開 D-56 で "yes" にする） */
  SITE_INDEX?: string;
}
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface Deps {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  now(): number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** 計測を残す期間（DM-10 の13か月） */
const KEEP_DAYS = 395;
const MAX_BODY = 64 * 1024;
/** 運営が送る Skills（zip 20MB を base64 にした大きさと、目録の項目） */
const SKILL_BODY_MAX = 28 * 1024 * 1024 + 8 * 1024;
const SMALL = 5;
/** 1日に受ける問い合わせの上限の既定（先行公開の規模。運営の設定で変えられる） */
const INQUIRY_DAILY_MAX = 200;
/** 1つの送り元から1日に受ける問い合わせの数。全体の上限を1つの送り元が使い切らないように（SEC-005） */
const INQUIRY_SENDER_DAILY_MAX = 5;
const JSON_HEADERS = { 'cache-control': 'no-store' };

const HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/** 運営の Skills の画面だけは、同じ場所へのフォームを送る */
const FORM_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** 日本時間の暦日（DBP-7：運営は JST） */
export function jstDay(ms: number): string {
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function problem(error: unknown): Response {
  const app = AppError.from(error);
  const body = app.toProblem(ulid());
  return new Response(JSON.stringify(body), { status: body.status, headers: { ...HEADERS, 'content-type': 'application/problem+json; charset=utf-8' } });
}
function html(text: string, csp = PAGE_CSP, extra: Record<string, string> = {}): Response {
  return new Response(text, { headers: { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'cache-control': 'no-store', ...extra } });
}
function empty(status: number): Response {
  return new Response(null, { status, headers: HEADERS });
}
function reject(code: ErrorCode, field?: string): never {
  throw new AppError(code, field ? { issues: [{ field, code: code as FieldIssue['code'] }] } : {});
}

function parse<T>(schema: Schema<T>, value: unknown): T {
  const issues: FieldIssue[] = [];
  const result = schema.parse(value, '', issues);
  if (issues.length > 0) throw new AppError(issues.some((i) => i.code === 'ERR-001') ? 'ERR-001' : issues[0]!.code, { issues });
  return result;
}
async function readJson(request: Request, max = MAX_BODY): Promise<unknown> {
  // 大きすぎる本文は読む前に断る。長さを付けない送り方でも、上限を超えたところで読むのをやめる
  if (Number(request.headers.get('content-length') ?? 0) > max) reject('ERR-003', 'body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.byteLength;
    if (size > max) {
      await reader!.cancel();
      reject('ERR-003', 'body');
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  chunks.reduce((at, chunk) => (bytes.set(chunk, at), at + chunk.byteLength), 0);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return reject('ERR-002', 'body');
  }
}

async function limit(limiter: RateLimiter | undefined, request: Request, group: string): Promise<void> {
  if (!limiter) return;
  // IP は数えるためだけに使い、保存しない
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!(await limiter.limit({ key: `${group}:${ip}` })).success) throw new AppError('ERR-009');
}

/**
 * 問い合わせは1通ごとにメールを送るので、計測より厳しく止める（SR-10）。
 * 1つの IP からの回数（INQUIRY_LIMITER）、送り元ごとの1日の通数（送り元は、その日だけの仮の印で数える。IP は持たない）、
 * 全体の1日の通数（D1 で数える。中身は持たない）を見る。
 * 制限の設定が無い環境では受けない。
 */
async function limitInquiry(env: Env, request: Request, deps: Deps): Promise<void> {
  if (!env.INQUIRY_LIMITER || !env.INQUIRY_SECRET || !env.INQUIRY_TO) throw new AppError('ERR-129');
  await limit(env.INQUIRY_LIMITER, request, 'inquiry');
  // 送り元ごとの1日の数。送り元は、秘密の鍵と日付で作った短い印だけを持つ（IP は持たない）
  const day = jstDay(deps.now());
  const ip = senderOf(request.headers.get('cf-connecting-ip') ?? 'unknown');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.INQUIRY_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${day}\n${ip}`)));
  const sender = [...mac.subarray(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const mine = await env.DB.prepare('INSERT INTO inquiry_ip_daily (day, sender, count) VALUES (?, ?, 1) ON CONFLICT (day, sender) DO UPDATE SET count = count + 1 RETURNING count')
    .bind(day, sender)
    .first<{ count: number }>();
  if (!mine || mine.count > INQUIRY_SENDER_DAILY_MAX) throw new AppError('ERR-009');
  const max = Number(env.INQUIRY_DAILY_MAX) > 0 ? Number(env.INQUIRY_DAILY_MAX) : INQUIRY_DAILY_MAX;
  const row = await env.DB.prepare('INSERT INTO inquiry_daily (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1 RETURNING count')
    .bind(jstDay(deps.now()))
    .first<{ count: number }>();
  if (!row || row.count > max) throw new AppError('ERR-009');
}

/** 送り元のまとまり。IPv6 は1つの回線が /64 をまるごと持つので、/64 にまとめる（番号を替えて上限を逃れさせない。SEC-005） */
export function senderOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.toLowerCase().split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === '' ? [] : tail.split(':');
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

async function latest(env: Env, channel: string): Promise<ReleaseInfo | null> {
  const file = await env.FILES.get(`releases/${channel}/latest.json`);
  if (!file) return null;
  try {
    const issues: FieldIssue[] = [];
    const info = releaseInfo.parse(JSON.parse(await file.text()), '', issues);
    return issues.length === 0 ? info : null;
  } catch {
    return null;
  }
}

/** 置き場の LP。HTML の指紋が site.json と合うときだけ使う（載せている途中・道具を通さずに置いたものは出さない。D-59①④） */
async function site(env: Env): Promise<{ html: string; meta: SiteMeta } | null> {
  const [htmlFile, metaFile] = await Promise.all([env.FILES.get(SITE_KEYS.html), env.FILES.get(SITE_KEYS.meta)]);
  if (!htmlFile || !metaFile) return null;
  const meta = parseSiteMeta(await metaFile.text());
  if (!meta) return null;
  const text = await htmlFile.text();
  return (await sha256(text)) === meta.html ? { html: text, meta } : null;
}

async function serveFile(env: Env, key: string, type: string, extra: Record<string, string> = {}): Promise<Response> {
  const file = await env.FILES.get(key);
  if (!file) return empty(404);
  return new Response(file.body, { headers: { ...HEADERS, 'content-type': type, 'content-length': String(file.size), 'cache-control': 'public, max-age=300', ...extra } });
}

/** 期間（7d・30d・90d・YYYY-MM-DD..YYYY-MM-DD）を JST の暦日の組にする */
function period(range: string | null, now: number): { from: string; to: string } {
  const value = range ?? '30d';
  const days = /^(7|30|90)d$/.exec(value);
  if (days) return { from: jstDay(now - (Number(days[1]) - 1) * DAY_MS), to: jstDay(now) };
  const span = /^(\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)$/.exec(value);
  if (span && span[1]! <= span[2]!) return { from: span[1]!, to: span[2]! };
  return reject('ERR-002', 'range');
}

async function kpis(env: Env, from: string, to: string): Promise<Kpi[]> {
  const db = env.DB;
  type Pair = { d: number | null; n: number | null };
  const onboarding = await db
    .prepare(
      `SELECT COUNT(*) AS d, SUM(ok) AS n FROM (
         SELECT s.anon_device_id, EXISTS (SELECT 1 FROM telemetry_events f WHERE f.anon_device_id = s.anon_device_id AND f.feature = 'onboarding.first_chat' AND f.success = 1) AS ok
         FROM telemetry_events s WHERE s.feature = 'onboarding.start' AND s.event_date BETWEEN ?1 AND ?2 GROUP BY s.anon_device_id)`,
    )
    .bind(from, to)
    .first<Pair>();
  // 最初の会話の日から4週目（21〜27日目）にも会話したか。4週目が終わった端末だけを数える
  const retained = await db
    .prepare(
      `WITH firsts AS (SELECT anon_device_id, MIN(event_date) AS d0 FROM telemetry_events WHERE feature = 'chat.turn' GROUP BY anon_device_id)
       SELECT COUNT(*) AS d, SUM(EXISTS (SELECT 1 FROM telemetry_events e WHERE e.anon_device_id = f.anon_device_id AND e.feature = 'chat.turn'
         AND e.event_date BETWEEN date(f.d0, '+21 day') AND date(f.d0, '+27 day'))) AS n
       FROM firsts f WHERE f.d0 BETWEEN ?1 AND date(?2, '-27 day')`,
    )
    .bind(from, to)
    .first<Pair>();
  const today = await db
    .prepare(
      `SELECT SUM(CASE WHEN feature = 'app.launch' THEN count ELSE 0 END) AS d, SUM(CASE WHEN feature = 'today.pick' THEN count ELSE 0 END) AS n
       FROM telemetry_events WHERE event_date BETWEEN ?1 AND ?2`,
    )
    .bind(from, to)
    .first<Pair>();
  const make = (id: keyof typeof KPI_TARGETS, label: string, pair: Pair | null): Kpi => {
    const denominator = pair?.d ?? 0;
    const numerator = Math.min(pair?.n ?? 0, denominator);
    return { id, label, numerator, denominator, target: KPI_TARGETS[id], value: denominator >= SMALL ? Math.round((numerator / denominator) * 1000) / 1000 : null };
  };
  return [
    make('KPI-2', 'AI 接続の完了率（15分以内に最初の会話）', onboarding),
    make('KPI-13', '普段使いの定着（4週目も会話した）', retained),
    make('KPI-14', '今日の段取りから仕事を始めた割合', today),
  ];
}

/**
 * Phase 2 の KPI（AT-025・AT-076、D-56⑦）。
 * - KPI-15：計測に同意した端末で、SODATEAI にログインして週のふりかえりを開いた端末のうち、1件以上送った端末。送った中身は使わない
 * - KPI-9：SODATEAI が受け取った振り返りの答え（link_value）の「はい」の割合。どれかが5人未満なら出さない
 * - KPI-7：SODATEAI が自分の記録で測る（SODATEAI D50）。ここでは出さず、SODATEAI の運営画面を案内する
 */
async function phase2Kpis(env: Env, funnel: SodateaiMonths | 'unset' | null, from: string, to: string): Promise<Kpi[]> {
  const sent = await env.DB.prepare(
    `SELECT COUNT(*) AS d, SUM(EXISTS (SELECT 1 FROM telemetry_events e WHERE e.anon_device_id = o.anon_device_id AND e.feature = 'review.sent' AND e.event_date BETWEEN ?1 AND ?2)) AS n
     FROM (SELECT DISTINCT anon_device_id FROM telemetry_events WHERE feature = 'review.open' AND event_date BETWEEN ?1 AND ?2) o`,
  )
    .bind(from, to)
    .first<{ d: number | null; n: number | null }>();
  const months = monthsOf(from, to);
  const label = months.length === 1 ? months[0]! : `${months[0]}〜${months.at(-1)}`;
  const ratio = (n: number, d: number) => (d >= SMALL ? Math.round((n / d) * 1000) / 1000 : null);
  const d15 = sent?.d ?? 0;
  const n15 = Math.min(sent?.n ?? 0, d15);
  const unread = funnel === 'unset' ? 'SODATEAI の数字を読む通行証が未設定です' : funnel === null ? 'SODATEAI の数字を読めませんでした' : null;
  const kpi15: Kpi = {
    id: 'KPI-15',
    label: '週のふりかえりから SODATEAI へ送った割合',
    numerator: n15,
    denominator: d15,
    target: KPI_TARGETS['KPI-15'],
    value: ratio(n15, d15),
    note: unread ?? `SODATEAI が受け取った人数（月ごと）：${typeof funnel === 'object' && funnel ? funnel.senders.map(([m, n]) => `${m} ${n ?? '5人未満'}`).join('・') : ''}`,
  };
  let kpi9: Kpi = { id: 'KPI-9', label: '連携に価値があると答えた割合（SODATEAI の振り返り）', numerator: 0, denominator: 0, target: KPI_TARGETS['KPI-9'], value: null, note: unread ?? '' };
  if (typeof funnel === 'object' && funnel) {
    const { yes, partly, no } = funnel.linkValue;
    if (yes === null || partly === null || no === null) kpi9 = { ...kpi9, note: `${label}：答えが5人未満の項目があるので出しません` };
    else kpi9 = { ...kpi9, numerator: yes, denominator: yes + partly + no, value: ratio(yes, yes + partly + no), note: `${label} の答え（はい・少し・いいえ、SODATEAI は月ごとに数える）` };
  }
  const kpi7: Kpi = { id: 'KPI-7', label: '身につけたことを次の仕事で使えた割合', numerator: 0, denominator: 0, target: KPI_TARGETS['KPI-7'], value: null, note: 'SODATEAI が道具の使い直しで測ります。SODATEAI の運営画面で見てください（D-56⑦）' };
  return [kpi7, kpi9, kpi15];
}

/** 専用モードの入口（FR-40、D-70④）。SODATEAI・TSUGIMO の案内から来たときの `from`。知らない値は無いものとして扱う */
function entryService(url: URL): ServiceId | null {
  const from = url.searchParams.get('from');
  return SERVICE_IDS.find((id) => id === from) ?? null;
}

/** サービス別の人数（FR-23、D-70⑦）。サービスどうし・ダウンロード数とは足さない（同じ人が重なるので実人数にならない） */
function serviceFunnels(sodateai: SodateaiMonths | 'unset' | null): ServiceFunnel[] {
  return [
    { service: 'SODATEAI', state: sodateai === 'unset' ? 'unset' : sodateai === null ? 'unreadable' : 'ok', months: typeof sodateai === 'object' && sodateai ? sodateai.channels.map(([month, channels]) => ({ month, channels })) : [] },
    // TSUGIMO には人数を返す口がまだ無い。0人とは書かない
    { service: 'TSUGIMO', state: 'none', months: [] },
  ];
}

async function downloads(env: Env, from: string, to: string, unit: string): Promise<DownloadRow[]> {
  const units: Record<string, string> = { day: 'day', week: "strftime('%Y-W%W', day)", month: 'substr(day, 1, 7)' };
  // 「constructor」のような、もとから付いている名前を単位として受けない
  if (!Object.hasOwn(units, unit)) reject('ERR-002', 'unit');
  const key = units[unit]!;
  const { results } = await env.DB.prepare(
    `SELECT ${key} AS period, os, app_version AS version, SUM(count) AS count FROM download_daily
     WHERE day BETWEEN ?1 AND ?2 GROUP BY period, os, app_version ORDER BY period, os, app_version`,
  )
    .bind(from, to)
    .all<{ period: string; os: string; version: string; count: number }>();
  return results.map((r) => ({ ...r, count: r.count >= SMALL ? r.count : null }));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  try {
    const raw = atob(text);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } catch {
    return reject('ERR-002', 'data');
  }
}
function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 運営の署名とハッシュを、公開鍵で確かめる（SR-21）。置き場は署名しない */
async function verifySkill(env: Env, data: Uint8Array<ArrayBuffer>, sha512: string, signature: string): Promise<void> {
  if (!env.SKILLS_PUBLIC_KEY) throw new AppError('ERR-008');
  if (toHex(await crypto.subtle.digest('SHA-512', data)) !== sha512) throw new AppError('ERR-165');
  let valid = false;
  try {
    const key = await crypto.subtle.importKey('spki', fromBase64(env.SKILLS_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64(signature), data);
  } catch {
    valid = false;
  }
  if (!valid) throw new AppError('ERR-165');
}

const SKILL_COLUMNS = 'id, name, release, audience, display_name, description, sha512, signature, size, status, tool_set_package, updated_at, updated_by';
type SkillRecord = SkillRow & { display_name: string | null; description: string; sha512: string; signature: string };

/** 運営の PC から届いた Skills を確かめて載せる。同じ名前の前の版は「替わった」にする */
async function receiveSkill(request: Request, env: Env, deps: Deps, by: string): Promise<SkillUploaded> {
  const body = parse(skillUpload, await readJson(request, SKILL_BODY_MAX));
  const data = fromBase64(body.data);
  if (data.byteLength === 0 || data.byteLength > 20 * 1024 * 1024) reject('ERR-003', 'data');
  // 道具の組の印は、道具の組を持つサービス向けのときだけ（D-55。アプリもそれ以外は捨てる）
  if (body.toolSetPackage !== undefined && !hasToolSets(body.audience)) reject('ERR-002', 'toolSetPackage');
  await verifySkill(env, data, body.sha512, body.signature);
  const same = await env.DB.prepare(`SELECT ${SKILL_COLUMNS} FROM skill_catalog WHERE name = ? AND release = ?`).bind(body.name, body.release).first<SkillRecord>();
  if (same) {
    // 同じ版を送り直しただけなら、そのまま返す（中身が違えば版を上げてもらう）
    if (same.sha512 !== body.sha512 || (same.tool_set_package ?? undefined) !== body.toolSetPackage) throw new AppError('ERR-007');
    return uploaded(same);
  }
  const id = ulid();
  const now = deps.now();
  await env.FILES.put(`skills/${id}.zip`, data, { httpMetadata: { contentType: 'application/zip' } });
  await env.DB.batch([
    env.DB.prepare("UPDATE skill_catalog SET status = 'replaced', updated_at = ?, updated_by = ? WHERE name = ? AND status = 'active'").bind(now, by, body.name),
    env.DB.prepare(
      'INSERT INTO skill_catalog (id, name, release, audience, display_name, description, sha512, signature, size, status, tool_set_package, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, body.name, body.release, body.audience, body.displayName ?? null, body.description, body.sha512, body.signature, data.byteLength, 'active', body.toolSetPackage ?? null, now, now, by),
  ]);
  return uploaded({ id, name: body.name, release: body.release, audience: body.audience, tool_set_package: body.toolSetPackage ?? null });
}

function uploaded(row: Pick<SkillRow, 'id' | 'name' | 'release' | 'audience' | 'tool_set_package'>): SkillUploaded {
  return { id: row.id, name: row.name, release: row.release, audience: row.audience, ...(row.tool_set_package ? { toolSetPackage: row.tool_set_package } : {}) };
}

async function skillRows(env: Env): Promise<SkillRow[]> {
  const { results } = await env.DB.prepare(`SELECT ${SKILL_COLUMNS} FROM skill_catalog ORDER BY name, created_at DESC LIMIT 500`).all<SkillRow>();
  return results;
}

/** 管理画面のフォーム。ほかのサイトから送らせない（Origin が同じものだけ） */
function sameOrigin(request: Request): void {
  if (request.headers.get('origin') !== new URL(request.url).origin) throw new AppError('ERR-005');
}

const ROUTES: { method: string; path: RegExp; run: (m: RegExpExecArray, request: Request, env: Env, deps: Deps) => Promise<Response> }[] = [
  {
    method: 'POST',
    path: /^\/v1\/telemetry$/,
    async run(_m, request, env, deps) {
      await limit(env.LIMITER, request, 'telemetry');
      const body = parse(telemetryBody, await readJson(request));
      if (body.events.length > 0) {
        const insert = env.DB.prepare(
          'INSERT INTO telemetry_events (id, anon_device_id, event_date, feature, success, count, app_version, os, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        await env.DB.batch(body.events.map((e) => insert.bind(ulid(), body.anonDeviceId, e.date, e.feature, e.success ? 1 : 0, e.count, body.appVersion, body.os, deps.now())));
      }
      return empty(204);
    },
  },
  {
    method: 'DELETE',
    path: /^\/v1\/telemetry\/([^/]+)$/,
    async run(m, request, env) {
      await limit(env.LIMITER, request, 'telemetry');
      const id = parse(s.ulid(), m[1]);
      await env.DB.prepare('DELETE FROM telemetry_events WHERE anon_device_id = ?').bind(id).run();
      return empty(204);
    },
  },
  {
    method: 'POST',
    path: /^\/v1\/inquiries$/,
    async run(_m, request, env, deps) {
      // 形の合わないものは、通数に数える前に断る
      const body = parse(inquiryBody, await readJson(request));
      await limitInquiry(env, request, deps);
      await sendMail(env, deps, body);
      return new Response(JSON.stringify({ ok: true }), { status: 202, headers: { ...HEADERS, 'content-type': 'application/json; charset=utf-8' } });
    },
  },
  {
    method: 'GET',
    path: /^\/v1\/admin\/kpi$/,
    async run(_m, request, env, deps) {
      await verifyAccess(request, env, deps);
      const url = new URL(request.url);
      const { from, to } = period(url.searchParams.get('range'), deps.now());
      const funnel = await sodateaiMonths(env, deps, monthsOf(from, to));
      return Response.json({ from, to, items: [...(await kpis(env, from, to)), ...(await phase2Kpis(env, funnel, from, to))], services: serviceFunnels(funnel) }, { headers: { ...HEADERS, ...JSON_HEADERS } });
    },
  },
  {
    method: 'GET',
    path: /^\/v1\/admin\/downloads$/,
    async run(_m, request, env, deps) {
      await verifyAccess(request, env, deps);
      const url = new URL(request.url);
      const { from, to } = period(url.searchParams.get('range'), deps.now());
      return Response.json({ from, to, items: await downloads(env, from, to, url.searchParams.get('unit') ?? 'day') }, { headers: { ...HEADERS, ...JSON_HEADERS } });
    },
  },
  {
    method: 'GET',
    path: /^\/admin\/?$/,
    async run(_m, request, env, deps) {
      const email = await verifyAccess(request, env, deps);
      // 期間（7日・30日・90日）と、ダウンロードの単位（日・週・月）を画面のリンクで選ぶ（FR-22、SC-A1）
      const url = new URL(request.url);
      const range = url.searchParams.get('range') ?? '30d';
      const unit = url.searchParams.get('unit') ?? 'day';
      if (!ADMIN_RANGES.includes(range as AdminRange)) reject('ERR-002', 'range');
      if (!ADMIN_UNITS.includes(unit as AdminUnit)) reject('ERR-002', 'unit');
      const { from, to } = period(range, deps.now());
      const funnel = await sodateaiMonths(env, deps, monthsOf(from, to));
      return html(adminPage({ email, from, to, range: range as AdminRange, unit: unit as AdminUnit, kpis: [...(await kpis(env, from, to)), ...(await phase2Kpis(env, funnel, from, to))], services: serviceFunnels(funnel), downloads: await downloads(env, from, to, unit) }));
    },
  },
  {
    method: 'POST',
    path: /^\/v1\/admin\/skills$/,
    async run(_m, request, env, deps) {
      const by = await verifyAccess(request, env, deps, { service: true });
      return Response.json(await receiveSkill(request, env, deps, by), { status: 201, headers: { ...HEADERS, ...JSON_HEADERS } });
    },
  },
  {
    method: 'GET',
    path: /^\/v1\/skills\/catalog$/,
    async run(_m, request, env, deps) {
      // 回数は鍵を確かめる前に数える（JWKS を取りに行かせる呼び過ぎも止める。SR-10）
      await limit(env.LIMITER, request, 'skills');
      // RE:IT アカウントの鍵（置き場を宛先にしたもの）を確かめ、アプリが送った相手を上限に、
      // サービス向けは置き場が各サービスに有料かどうかを聞いて確かめたものだけを出す（D-57）
      const sub = await verifyAccountToken(request, env, deps);
      const asked = (new URL(request.url).searchParams.get('audiences') ?? 'all').split(',');
      const audiences = await allowedAudiences(env, deps, sub, bearerOf(request), asked);
      if (audiences.length === 0) return Response.json({ items: [] }, { headers: { ...HEADERS, ...JSON_HEADERS } });
      const { results } = await env.DB.prepare(
        `SELECT ${SKILL_COLUMNS} FROM skill_catalog WHERE status = 'active' AND audience IN (${audiences.map(() => '?').join(', ')}) ORDER BY name LIMIT 200`,
      )
        .bind(...audiences)
        .all<SkillRecord>();
      const items = results.map((r) => ({
        id: r.id,
        name: r.name,
        release: r.release,
        audience: r.audience,
        ...(r.display_name ? { displayName: r.display_name } : {}),
        description: r.description,
        url: `/v1/skills/files/${r.id}.zip`,
        sha512: r.sha512,
        signature: r.signature,
        ...(r.tool_set_package ? { toolSetPackage: r.tool_set_package } : {}),
      }));
      return Response.json({ items }, { headers: { ...HEADERS, ...JSON_HEADERS } });
    },
  },
  {
    method: 'GET',
    path: /^\/v1\/skills\/files\/([0-9A-Z]{26})\.zip$/,
    async run(m, request, env, deps) {
      await limit(env.LIMITER, request, 'skills');
      const sub = await verifyAccountToken(request, env, deps);
      const row = await env.DB.prepare("SELECT id, audience FROM skill_catalog WHERE id = ? AND status = 'active'").bind(m[1]).first<{ id: string; audience: SkillAudience }>();
      // 相手に当たらないものは、無いものと同じに答える（D-57④）
      if (!row || !(await allowedAudiences(env, deps, sub, bearerOf(request), [row.audience])).includes(row.audience)) return empty(404);
      return serveFile(env, `skills/${row.id}.zip`, 'application/zip', { 'cache-control': 'no-store' });
    },
  },
  {
    method: 'GET',
    path: /^\/admin\/skills\/?$/,
    async run(_m, request, env, deps) {
      const email = await verifyAccess(request, env, deps);
      return html(skillsAdminPage({ email, rows: await skillRows(env), keyReady: Boolean(env.SKILLS_PUBLIC_KEY) }), FORM_CSP);
    },
  },
  {
    method: 'POST',
    path: /^\/admin\/skills\/([0-9A-Z]{26})$/,
    async run(m, request, env, deps) {
      const email = await verifyAccess(request, env, deps);
      sameOrigin(request);
      const id = m[1]!;
      const row = await env.DB.prepare(`SELECT ${SKILL_COLUMNS} FROM skill_catalog WHERE id = ?`).bind(id).first<SkillRow>();
      if (!row) throw new AppError('ERR-006');
      if (Number(request.headers.get('content-length') ?? 0) > 1024) reject('ERR-003', 'body');
      const form = await request.formData();
      const action = String(form.get('action') ?? '');
      const now = deps.now();
      if (action === 'audience') {
        const audience = String(form.get('audience') ?? '');
        if (!(SKILL_AUDIENCES as readonly string[]).includes(audience)) reject('ERR-002', 'audience');
        // 道具の組の印のある行は、道具の組を持つサービスにしか向けられない（D-55）
        if (row.tool_set_package && !hasToolSets(audience as SkillAudience)) reject('ERR-002', 'audience');
        await env.DB.prepare('UPDATE skill_catalog SET audience = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(audience as SkillAudience, now, email, id).run();
      } else if (action === 'stop') {
        await env.DB.prepare("UPDATE skill_catalog SET status = 'stopped', updated_at = ?, updated_by = ? WHERE id = ?").bind(now, email, id).run();
      } else if (action === 'resume') {
        // 配り直すのはこの版。同じ名前でいま配っている版は「替わった」にする
        await env.DB.batch([
          env.DB.prepare("UPDATE skill_catalog SET status = 'replaced', updated_at = ?, updated_by = ? WHERE name = ? AND status = 'active' AND id <> ?").bind(now, email, row.name, id),
          env.DB.prepare("UPDATE skill_catalog SET status = 'active', updated_at = ?, updated_by = ? WHERE id = ?").bind(now, email, id),
        ]);
      } else reject('ERR-002', 'action');
      return new Response(null, { status: 303, headers: { ...HEADERS, location: '/admin/skills', 'cache-control': 'no-store' } });
    },
  },
  {
    method: 'GET',
    path: /^\/releases\/(stable|beta)\/latest\.json$/,
    run: async (m, _r, env) => serveFile(env, `releases/${m[1]}/latest.json`, 'application/json; charset=utf-8'),
  },
  { method: 'GET', path: /^\/model-manifest\.json$/, run: async (_m, _r, env) => serveFile(env, 'model-manifest.json', 'application/json; charset=utf-8') },
  { method: 'GET', path: /^\/operator\.json$/, run: async (_m, _r, env) => serveFile(env, 'operator.json', 'application/json; charset=utf-8') },
  {
    method: 'GET',
    path: /^\/files\/([\w.-]+)$/,
    run: async (m, request, env) => serveFile(env, `files/${m[1]}`, 'application/octet-stream', { 'content-disposition': `attachment; filename="${markedName(m[1]!, entryService(new URL(request.url)))}"` }),
  },
  {
    method: 'GET',
    path: /^\/download\/(mac|windows)$/,
    async run(m, request, env, deps) {
      await limit(env.LIMITER, request, 'download');
      const url = new URL(request.url);
      const os = m[1] as 'mac' | 'windows';
      const channel = url.searchParams.get('channel') ?? 'stable';
      const arch = url.searchParams.get('arch') ?? (os === 'mac' ? 'arm64' : 'x64');
      if (!(CHANNELS as readonly string[]).includes(channel)) return empty(404);
      const info = await latest(env, channel);
      const file = info?.files?.[`${os}-${arch}` as 'mac-arm64'];
      if (!info || !file) return empty(404);
      const raw = request.headers.get('cf-ipcountry') ?? '';
      const country = /^[A-Z0-9]{2}$/.test(raw) ? raw : 'XX';
      const now = deps.now();
      const from = entryService(url);
      const moved = new Response(null, { status: 302, headers: { ...HEADERS, location: `/files/${file.name}${os === 'windows' && from ? `?from=${from}` : ''}`, 'cache-control': 'no-store' } });
      // 行き先を確かめるだけの問い合わせ（HEAD）は、ダウンロードに数えない
      if (request.method === 'HEAD') return moved;
      await env.DB.prepare(
        `INSERT INTO download_daily (id, day, os, app_version, channel, country, count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT (day, os, app_version, channel, country) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`,
      )
        .bind(ulid(), jstDay(now), os, info.version, channel, country, now, now)
        .run();
      return moved;
    },
  },
  {
    method: 'GET',
    path: /^\/images\/([^/]+)$/,
    async run(m, _r, env) {
      const type = imageType(m[1]!);
      return type ? serveFile(env, `${SITE_KEYS.images}${m[1]}`, type) : empty(404);
    },
  },
  {
    method: 'GET',
    path: /^\/(download\/?)?$/,
    async run(m, request, env) {
      const url = new URL(request.url);
      const channel = url.searchParams.get('channel') === 'beta' ? 'beta' : 'stable';
      const from = entryService(url);
      const info = await latest(env, channel);
      const lp = m[1] ? null : await site(env);
      if (lp) {
        const page = insertDownload(lp.html, downloadSection(info, channel, from));
        if (page !== null) return html(page, siteCsp(lp.meta), env.SITE_INDEX === 'yes' ? {} : { 'x-robots-tag': 'noindex' });
      }
      return html(downloadPage(info, channel, from));
    },
  },
];

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    for (const route of ROUTES) {
      const match = route.path.exec(path);
      if (!match) continue;
      if (request.method !== route.method && !(route.method === 'GET' && request.method === 'HEAD')) return empty(405);
      return await route.run(match, request, env, deps);
    }
    return empty(404);
  } catch (error) {
    return problem(error);
  }
}

/** 毎日の片づけ：13か月より古い計測と、問い合わせの通数を消す */
export async function scheduled(env: Env, deps: Deps): Promise<void> {
  const before = jstDay(deps.now() - KEEP_DAYS * DAY_MS);
  await env.DB.prepare('DELETE FROM telemetry_events WHERE event_date < ?').bind(before).run();
  await env.DB.prepare('DELETE FROM inquiry_daily WHERE day < ?').bind(before).run();
  // 送り元の印は、その日のうちだけ使う
  await env.DB.prepare('DELETE FROM inquiry_ip_daily WHERE day < ?').bind(jstDay(deps.now())).run();
}
