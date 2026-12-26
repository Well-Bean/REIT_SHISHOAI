/**
 * PC のアプリと SHISHOAI サービス（Cloudflare Workers）の間の約束。両方がこの1つを見る。
 * 送る中身を決めるのはここだけ：会話・ファイル名・フォルダ名を入れる場所を作らない（SR-8、AT-021）。
 */
import { SERVICE_IDS, SKILL_AUDIENCES, SKILL_PACKAGE_ID } from './desktop-link.ts';
import { s, type Infer } from './schema.ts';

/** 公開場所（reit-platform.com の下。OQ-API-03・D-50）。開発と試験のときだけ環境変数で替える */
export const ENDPOINTS = {
  /** アプリ・サービス用の API */
  api: 'https://api.reit-platform.com/v1',
  /** ダウンロードページ・版の情報・モデル一覧ファイル・運営の設定（静的） */
  site: 'https://shishoai.reit-platform.com',
} as const;

export const CHANNELS = ['stable', 'beta'] as const;
export type Channel = (typeof CHANNELS)[number];

export const DOWNLOAD_TARGETS = ['mac-arm64', 'mac-x64', 'windows-x64'] as const;
export type DownloadTarget = (typeof DOWNLOAD_TARGETS)[number];

/**
 * 計測で送る機能の名前。KPI-2・13・14（D-29）に要るものだけ。足すときは要件定義書の KPI から決める。
 * - onboarding.start：初めて起動して同意した（KPI-2 の分母）
 * - onboarding.first_chat：最初の会話の答えが届いた。success は初回起動から15分以内か（KPI-2 の分子）
 * - chat.turn：会話の依頼を送った（KPI-13）
 * - app.launch：起動した（KPI-14 の分母）
 * - today.pick：今日の段取りのカードから仕事を始めた（KPI-14 の分子）
 * - character.<コード>：起動したときに選んでいた応答のキャラ（F-TEL-01、KPI-13 をキャラ別に見る）
 */
export const TELEMETRY_FEATURES = [
  'onboarding.start',
  'onboarding.first_chat',
  'chat.turn',
  'app.launch',
  'today.pick',
  'character.shisho',
  'character.plain',
  // KPI-15（Phase 2、AT-076）：SODATEAI にログインして週のふりかえりを開いた・SODATEAI に送った。中身は数えない
  'review.open',
  'review.sent',
] as const;
export type TelemetryFeature = (typeof TELEMETRY_FEATURES)[number];
export const TELEMETRY_OS = ['mac', 'windows'] as const;

const DAY = /^\d{4}-\d\d-\d\d$/;
/** 返事を受け取るメール（MSG-E-002 で形を確かめる） */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.]{1,20})?$/;

/** API-TEL-01 の本文 */
export const telemetryBody = s.object({
  anonDeviceId: s.ulid(),
  appVersion: s.string({ min: 1, max: 20, pattern: VERSION }),
  os: s.oneOf(TELEMETRY_OS),
  events: s.array(
    s.object({
      date: s.string({ pattern: DAY }),
      feature: s.oneOf(TELEMETRY_FEATURES),
      success: s.bool(),
      count: s.int({ min: 1, max: 10_000 }),
    }),
    { max: 200 },
  ),
});
export type TelemetryBody = Infer<typeof telemetryBody>;
export type TelemetryEvent = TelemetryBody['events'][number];

/** 問い合わせに添える診断情報の種類。会話の中身は選べない（SC-12 ⑧） */
export const DIAGNOSTIC_KEYS = ['app', 'os', 'ai', 'errors'] as const;
export type DiagnosticKey = (typeof DIAGNOSTIC_KEYS)[number];

/** API-HLP-02 の本文 */
export const inquiryBody = s.object({
  body: s.string({ min: 1, max: 4000 }),
  email: s.string({ min: 3, max: 254, trim: true, pattern: EMAIL }),
  diagnostics: s.optional(
    s.array(s.object({ key: s.oneOf(DIAGNOSTIC_KEYS), label: s.string({ min: 1, max: 40 }), value: s.string({ max: 2000, blank: true }) }), { max: 20 }),
  ),
});
export type InquiryBody = Infer<typeof inquiryBody>;

const file = s.object({ name: s.string({ min: 1, max: 120, pattern: /^[\w.-]+$/ }), sha512: s.string({ pattern: /^[0-9a-f]{128}$/ }) });

/** API-UPD-03（/releases/{channel}/latest.json）。files は配布の作業で足す（ダウンロードページと数え上げが使う） */
export const releaseInfo = s.object({
  version: s.string({ min: 5, max: 20, pattern: VERSION }),
  notes: s.array(s.string({ min: 1, max: 80 }), { max: 3 }),
  downloadPage: s.string({ min: 1, max: 200 }),
  minSupported: s.optional(s.string({ max: 20, pattern: VERSION })),
  files: s.optional(s.object({ 'mac-arm64': s.optional(file), 'mac-x64': s.optional(file), 'windows-x64': s.optional(file) })),
});
export type ReleaseInfo = Infer<typeof releaseInfo>;

/**
 * 運営の設定（/operator.json、API-UPD-05）。
 * - disabledSignin：サインイン方式を止める（中止基準1、AT-004）
 * - openServices：Phase 1b を開けるサービス（D-53）。無ければどれも閉じたまま。変わったら次の起動から効く
 * - openPhase2：Phase 2 を開ける（D-56）。無い・false は閉じたまま。変わったら次の起動から効く
 */
export const operatorConfig = s.object({
  disabledSignin: s.array(s.oneOf(['claude_code', 'codex'] as const), { max: 2 }),
  openServices: s.optional(s.array(s.oneOf(SERVICE_IDS), { max: SERVICE_IDS.length })),
  openPhase2: s.optional(s.bool()),
});
export type OperatorConfig = Infer<typeof operatorConfig>;

/** 版を比べる。a が新しければ正。後ろの「-beta.1」などは、付いているほうを古いとみなす */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = '', pre = ''] = v.split('-', 2);
    return { nums: core.split('.').map(Number), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** KPI の目標（要件定義書 1.5） */
export const KPI_TARGETS = { 'KPI-2': 0.8, 'KPI-13': 0.4, 'KPI-14': 0.6, 'KPI-7': 0.6, 'KPI-9': 0.6, 'KPI-15': 0.3 } as const;

/**
 * 運営が配る Skills を置き場に載せる（API-SKL-08、D-54）。運営の PC の SHISHOAI が、署名してから送る。
 * 置き場は公開鍵で署名とハッシュを確かめてから載せる（秘密鍵は置き場に無い）。
 */
export const SKILL_RELEASE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$/;
export const skillUpload = s.object({
  name: s.string({ min: 1, max: 64, pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }),
  release: s.string({ min: 1, max: 40, pattern: SKILL_RELEASE }),
  audience: s.oneOf(SKILL_AUDIENCES),
  displayName: s.optional(s.string({ min: 1, max: 80 })),
  description: s.string({ max: 1024, blank: true }),
  sha512: s.string({ pattern: /^[0-9a-f]{128}$/ }),
  /** zip への Ed25519 の署名（base64） */
  signature: s.string({ min: 1, max: 200 }),
  /** zip そのもの（base64） */
  data: s.string({ min: 1, max: 28 * 1024 * 1024 }),
  /** 道具の組の印（D-55）。道具の組を持つサービス向けのときだけ */
  toolSetPackage: s.optional(s.string({ min: 1, max: 64, pattern: SKILL_PACKAGE_ID })),
});
export type SkillUpload = Infer<typeof skillUpload>;
/** 載せた結果 */
export interface SkillUploaded {
  id: string;
  name: string;
  release: string;
  audience: (typeof SKILL_AUDIENCES)[number];
  toolSetPackage?: string;
}
