/** 共通スキーマ（API設計書 DTO-03〜06）とコード定義（DB設計書 CD-xxx）。 */
import type { ContractState } from './desktop-link.ts';
import { PANEL_CUES } from './panel-sight.ts';
export const PROVIDERS = ['claude_code', 'codex'] as const; // CD-003
export type ProviderId = (typeof PROVIDERS)[number];

export const PERMISSION_MODES = ['read_only', 'ask', 'auto'] as const; // CD-007
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const THREAD_STATUSES = ['idle', 'running', 'awaiting_approval', 'completed', 'failed', 'stopped'] as const; // CD-008
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export type ApprovalKind = 'file_change' | 'command' | 'network'; // CD-010
export type Risk = 'normal' | 'dangerous'; // CD-011
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired'; // CD-012

export const EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const; // CD-030
export type Effort = (typeof EFFORTS)[number];
export const EFFORT_CHOICES = ['default', ...EFFORTS] as const;
export type EffortChoice = (typeof EFFORT_CHOICES)[number];

export interface Project {
  id: string;
  name: string;
  folderPath: string;
  defaultProvider: ProviderId;
  defaultModel: string | null;
  reasoningEffort: EffortChoice;
  permissionMode: PermissionMode;
  useWorktree: boolean;
  ignorePatterns: string[];
  /** 作業フォルダの外にあるスキルの道具の置き場のうち、本人が続けて使ってよいとしたもの（D-79） */
  toolPlaces: string[];
  presetId: string;
  version: number;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  provider: ProviderId;
  model: string | null;
  reasoningEffort: EffortChoice;
  permissionMode: PermissionMode;
  status: ThreadStatus;
  unread: boolean;
  workPath: string;
  branch: string | null;
  /** 開いている面 */
  pane: { changes: boolean; terminal: boolean };
  lastEventAt: string | null;
  /** 2つの AI で比べている会話なら、その比べる記録 */
  compareRunId: string | null;
  /** 本人が「この仕事は終わり」にした（D-70⑥）。もう一度頼むと外れる */
  closed: boolean;
  /** サービスの作業空間の横の窓で始めた会話なら、そのサービス（D-71）。この会話の AI にだけ、決まった道具を渡す */
  panelService: PanelService | null;
  version: number;
}

/** 横の窓を出せるサービス（TBL-027） */
export const PANEL_SERVICES = ['sodateai'] as const;
export type PanelService = (typeof PANEL_SERVICES)[number];
export const PANEL_WIDTH = { min: 360, max: 520, default: 390 } as const;
/** 窓を開いたときに右で作っていたもの。はじめの例を合わせるのに使う */
export const PANEL_TOPICS = ['alchemy', 'skill_name', 'agent_skill', 'quest_answers', 'usage_report', 'growth', 'general'] as const;
export type PanelTopic = (typeof PANEL_TOPICS)[number];
/** 右の画面で開ける場所（API-SVC-09 の open_screen） */
export const PANEL_SCREENS = ['home', 'growth', 'workshop', 'alchemy', 'quest', 'skill', 'record'] as const;
export type PanelScreen = (typeof PANEL_SCREENS)[number];
/** 右の画面に作れる下書きの種類と、それを開く画面 */
export const PANEL_DRAFTS = { alchemy: 'alchemy', quest_answers: 'quest', usage_report: 'record' } as const satisfies Record<string, PanelScreen>;
export type PanelDraftKind = keyof typeof PANEL_DRAFTS;
/** 使えないときの理由。not_linked だけは、話すことはできる */
export type PanelState = 'ok' | 'not_signed_in' | 'no_ai' | 'not_linked';
export interface ModelChoice {
  model: string | null;
  reasoningEffort: EffortChoice;
}
/** 横の窓の状態（API-PNL-01、DM-26） */
export interface PanelInfo {
  isOpen: boolean;
  width: number;
  agent: ProviderId;
  /** AI ごとに覚えた、次に始める会話のモデルと思考の深さ */
  choices: Record<ProviderId, ModelChoice>;
  threadId: string | null;
  /** 窓の会話をしまうプロジェクト。まだ一度も話していなければ null */
  projectId: string | null;
  state: PanelState;
}

/** SHISHOAI が会話に残す、右の画面のこと（道具の名前と中身は残さない、SR-22）。種類は tool_use の name に入る */
export const PANEL_NOTE = { wrote: 'panel:wrote', blocked: 'panel:blocked', doing: 'panel:doing', asked: 'panel:asked' } as const;
/** 押すだけで答えられる問い（PANEL_NOTE.asked の summary に JSON で入る、D-76③） */
export interface PanelAsk {
  question: string;
  choices: string[];
}
/** AI のほうから話しかけるきっかけ（D-76②④）。look は右の画面が変わったとき、help は「迷ったら…」、ほかは右のボタン */
export const PANEL_TALKS = ['look', 'help', ...PANEL_CUES] as const;
export type PanelTalk = (typeof PANEL_TALKS)[number];
/** 返事ができるまでに、AI がいましていること（PANEL_NOTE.doing の summary）。道具の名前の代わりに、この言葉だけを残す */
export const PANEL_STEPS = ['think', 'read', 'find', 'write', 'open'] as const;
export type PanelStep = (typeof PANEL_STEPS)[number];
export type PanelBlock = 'growth' | 'unreachable' | 'not_linked';

/** 送る前の文（DM-25、D-70①）。threadId が null なら、そのプロジェクトの新しい会話の欄 */
export interface Draft {
  projectId: string;
  threadId: string | null;
  text: string;
}

/** 横の窓で、まだ一度も話していないうちの書きかけ。しまうプロジェクトが無いので、サービスごとに1つ持つ */
export interface PanelDraft {
  service: PanelService;
  text: string;
}

export interface FileDiff {
  path: string;
  change: 'create' | 'update' | 'delete';
  /** 先頭が「+」「-」「空白」の行。「@@」は、離れた変更の間 */
  lines: string[];
}

/** 実際のファイルを比べた変更点 */
export interface FileChange extends FileDiff {
  added: number;
  removed: number;
  /** 画像や大きすぎるファイルなど、中身を出さないもの */
  hidden: boolean;
}

export interface GitStatus {
  /** ブランチの上にいなければ null */
  branch: string | null;
  branches: string[];
  /** コミットで入るファイルの数 */
  files: number;
  /** push の送り先 */
  remote: { name: string; url: string } | null;
  /** まだ送り先に無いコミットの数 */
  unpushed: number;
}

export interface ApprovalDetail {
  cwd: string;
  files?: FileDiff[];
  command?: string;
  host?: string;
  /** AI が使おうとしている道具（MCP）の名前と、渡す中身 */
  tool?: { name: string; input: string };
  /** コマンドが使う、作業フォルダの外の場所。keep は「このプロジェクトでは続けて使う」で覚える置き場（空なら選べない、D-79） */
  outside?: { paths: string[]; keep: string[] };
}

export interface Approval {
  id: string;
  threadId: string;
  kind: ApprovalKind;
  risk: Risk;
  detail: ApprovalDetail;
  status: ApprovalStatus;
}

/** CD-009 の種類ごとの中身。AI の差は Adapter が吸収し、画面はこの形だけを見る。 */
export interface EventPayloads {
  /** auto は、本人が書いた文ではなく、AI のほうから話しかけるきっかけ（D-76⑤）。画面には出さない */
  user_message: { text: string; auto?: true };
  /** 同じ itemId の delta をつなぐと1つの応答になる */
  assistant_message: { itemId: string; delta: string };
  thinking: { itemId: string; delta: string };
  tool_use: { itemId: string; name: string; summary: string };
  diff: { files: FileDiff[] };
  approval_request: { approvalId: string; kind: ApprovalKind; risk: Risk };
  approval_decision: { approvalId?: string; kind: ApprovalKind; decision: 'approve' | 'deny'; by: 'user' | 'policy' };
  status: { status: ThreadStatus; queued?: boolean };
  error: { code: string; messageId: string | null; params?: Record<string, string> };
  stop: { reason: 'user' | 'restart' };
  /** gone は、使えなくなって既定に戻したモデルの名前 */
  model_change: { model: string | null; reasoningEffort: EffortChoice; gone?: string };
  /** 人が押して行った操作 */
  git_op:
    | { op: 'revert'; turnNo: number; files: number }
    | { op: 'branch'; branch: string; create: boolean }
    | { op: 'commit'; commit: string; files: number }
    | { op: 'push'; remote: string; branch: string };
  handoff: { fromTitle: string; fromProvider: ProviderId; summary: string };
}
export type EventKind = keyof EventPayloads;

export type NewEvent = { [K in EventKind]: { kind: K; payload: EventPayloads[K] } }[EventKind];
export type ThreadEvent = NewEvent & { threadId: string; seq: number; turnNo: number; createdAt: string };

export const AUTH_METHODS = ['signin', 'api_key', 'none'] as const; // CD-004
export type AuthMethod = (typeof AUTH_METHODS)[number];
export type VersionStatus = 'ok' | 'old' | 'unsupported' | 'not_found'; // CD-005
export type LoginStatus = 'logged_in' | 'logged_out' | 'expired' | 'unknown'; // CD-006

/** DTO-07 ＋ 画面が判断しなくて済むように、使えるかと直し方を添える */
export interface AiConnection {
  provider: ProviderId;
  label: string;
  authMethod: AuthMethod;
  cliPath: string | null;
  cliVersion: string | null;
  versionStatus: VersionStatus;
  loginStatus: LoginStatus;
  planLabel: string | null;
  apiKeyLast4: string | null;
  /** 利用量の目安の月の上限（米ドル、FR-34）。無ければ null */
  usageLimitUsd: number | null;
  /** まだ確かめていなければ null */
  checkedAt: string | null;
  modelCount: number | null;
  /** 運営がサインイン方式を止めている（中止基準1） */
  signinDisabled: boolean;
  usable: boolean;
  /** 直し方は1つだけ出す */
  fix: AiFix | null;
  /** この PC で動かす公式の入れ方の1行（画面に見せる）。本体の無い AI は null */
  installCommand: string | null;
  /** 「入れる」を押して、見つかるのを待っているところ */
  installing: boolean;
}
export interface AiFix {
  messageId: string;
  params: Record<string, string>;
  action: 'install' | 'update' | 'signin' | 'api_key';
}

/** DTO-08 */
export interface ModelOption {
  provider: ProviderId;
  modelId: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  efforts: Effort[];
  isNew: boolean;
}
export interface ModelList {
  items: ModelOption[];
  /** AI から取った日時。1度も取れていなければ null */
  fetchedAt: string | null;
  /** 最後の取り直しに失敗し、前の一覧を出している */
  stale: boolean;
}

export const PRESET_IDS = ['PS-0', 'PS-1', 'PS-2', 'PS-3', 'PS-4', 'PS-5'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
/** SODATEAI の道具の組から入れたひな形の ID（D-63②）。SV- と ULID */
export const SERVICE_PRESET_ID = /^SV-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
/** プロジェクトの目的（FR-52）。作るときの値を決めるだけで、後からは当てない */
export interface Preset {
  /** 運営のプリセットは PS-0〜5、SODATEAI の道具の組から入れたひな形は SV-… */
  id: string;
  /** 道具の組から入れたひな形なら、サービスと道具の組の名前（D-63②）。運営のプリセットは無い */
  source?: { service: 'sodateai'; toolSet: string | null };
  name: string;
  purpose: string;
  /** null なら最後に使った AI */
  provider: ProviderId | null;
  reasoningEffort: EffortChoice;
  useWorktree: boolean;
  rulesTemplate: string;
  example: string | null;
}

export const CHARACTERS = ['shisho', 'plain'] as const; // CD-031
export type CharacterId = (typeof CHARACTERS)[number];
export const VOICE_LEVELS = ['strong', 'soft', 'off'] as const; // CD-032
export type VoiceLevel = (typeof VOICE_LEVELS)[number];

/** DTO-13 のうち、使い始めたもの */
/** API-UPD-01 の新しい版。開く先は画面に渡さない（Electron が公式のダウンロードページを開く） */
export interface UpdateInfo {
  version: string;
  /** 3行まで */
  notes: string[];
  /** 今の版が支える範囲より古い。「あとで」を押しても毎回出す */
  critical: boolean;
  channel: 'stable' | 'beta';
}

export interface Settings {
  maxParallel: number;
  modelRefreshEnabled: boolean;
  skinId: string;
  /** スキンに明るさの組があれば、OS のライト／ダークに合わせる */
  followOsTheme: boolean;
  characterId: CharacterId;
  voiceLevel: VoiceLevel;
  /** 新しい版を知らせる系統（安定版・先行版） */
  updateChannel: 'stable' | 'beta';
  /** 匿名の利用計測に協力するか。null はまだ聞いていない（FR-25） */
  telemetryConsent: boolean | null;
  /** 出す使い方（usage_settings、FR-40・41）。版は device_settings とは別 */
  usage: UsageSettings;
  version: number;
}

/** 使い方（CD-019）。普段使い・SODATEAI・TSUGIMO */
export const USAGE_MODES = ['shishoai', 'sodateai', 'tsugimo'] as const;
export type UsageMode = (typeof USAGE_MODES)[number];
/** 入口（CD-020）。ダウンロードページからの印。分からなければ unknown */
export const ENTRIES = ['shishoai', 'sodateai', 'tsugimo', 'unknown'] as const;
export type Entry = (typeof ENTRIES)[number];
export interface UsageSettings {
  entry: Entry;
  /** 出す使い方。いつも1つ以上で、USAGE_MODES の順 */
  modes: UsageMode[];
  /** SODATEAI か TSUGIMO の1つだけ（切替・SHISHOAI を出さない、D-6） */
  dedicatedMode: boolean;
  /** まだ使い方が決まっていない（入口が分からない初回。SC-14 を1度だけ出す） */
  needsChoice: boolean;
  version: number;
}

export const COMPARE_MODES = ['write', 'read_only'] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];
/** running と ready は記録上は同じ。両方が終わっていれば ready として返す（TBL-005） */
export type CompareStatus = 'running' | 'ready' | 'adopted' | 'reverted' | 'cancelled';
/** 1つの AI の結果（SC-16 の数字3つ） */
export interface CompareSide {
  threadId: string;
  provider: ProviderId;
  status: ThreadStatus;
  files: number;
  added: number;
  removed: number;
}
/** 2つの AI で変え方が違うファイル。その AI が変えていなければ null */
export interface CompareDifference {
  path: string;
  sides: ({ change: FileDiff['change']; added: number; removed: number } | null)[];
}
export interface CompareRun {
  id: string;
  projectId: string;
  prompt: string;
  mode: CompareMode;
  status: CompareStatus;
  sides: CompareSide[];
  /** 多くても4つ（SC-16） */
  differences: CompareDifference[];
  /** 出しきれなかった違いの数 */
  more: number;
  adoptedThreadId: string | null;
  /** 本人が頼んだときだけ AI が作る、中身の違いのまとめ（4行まで）。まだ無ければ null */
  summary: string | null;
  version: number;
}

export const TODAY_KINDS = ['approval', 'finished', 'resume', 'work_set', 'sodateai', 'tsugimo', 'weekly_review', 'try_free'] as const; // CD-021
export type TodayKind = (typeof TODAY_KINDS)[number];

/** 今日の段取りの1枚（FR-44）。PC の中の会話と、SODATEAI・TSUGIMO の今日（Phase 1b） */
export type TodayCard = ThreadTodayCard | ServiceTodayCard | TryFreeTodayCard | WeeklyReviewTodayCard;
/** PC の中の会話（許可待ち・終わって未確認・前回の続き） */
export interface ThreadTodayCard {
  kind: 'approval' | 'finished' | 'resume';
  threadId: string;
  projectId: string;
  projectName: string;
  title: string;
  provider: ProviderId;
}
/** サービスの今日の1件（約束3：題名・期限・リンクだけ、OQ-31）。押すとそのサービスの作業空間でリンクを開く */
export interface ServiceTodayCard {
  kind: 'sodateai' | 'tsugimo';
  service: 'sodateai' | 'tsugimo';
  title: string;
  /** 期限（YYYY-MM-DD）。無ければ null */
  dueOn: string | null;
  url: string;
  /** 今日の分がまだ作られていない（初回体験の改善指示書 H03）。押すとサービスの今日の画面を開き、そこで作られる */
  notGenerated?: true;
  /** 今日の分を作ったかを確かめられない（H-R02：返すはずの generated が無い）。押すとサービスの今日の画面を開く */
  unconfirmed?: true;
  /** 今日の分を読めなかった（H-R02）。0 件や「今日はここまで」と取り違えないように出す。押すとサービスの画面を開く */
  unreachable?: true;
  /** 始めたが、目標をまだ決めていない（D-69⑨、H-06）。0 件・未生成と取り違えないように出す。押すとサービスの最初の画面を開く */
  noGoal?: true;
}
/** ログインしていない・始めていないサービスの「無料で1つ作ってみる」（奥に1枚だけ、2.4.12） */
export interface TryFreeTodayCard {
  kind: 'try_free';
  service: 'sodateai' | 'tsugimo';
  title: string;
}
/** 先週のふりかえり（FR-47、2.4.14）。奥に1枚だけ。Phase 2 を開けたときだけ（D-56） */
export interface WeeklyReviewTodayCard {
  kind: 'weekly_review';
  /** その週の月曜（YYYY-MM-DD、PC の日付） */
  weekStart: string;
  doneCount: number;
}
/** 同じ1枚かを見分ける名前（画面の key と、片づいたかの判定） */
export function todayCardKey(card: TodayCard): string {
  if (card.kind === 'weekly_review') return `weekly_review:${card.weekStart}`;
  return 'threadId' in card ? `${card.kind}:${card.threadId}` : card.kind === 'try_free' ? `try_free:${card.service}` : `${card.kind}:${card.url}`;
}
export interface TodayPlan {
  /** 並べた順（2.4.12 の重み）。先頭が手前の1枚 */
  cards: TodayCard[];
  /** その日に片づいた数（MSG-I-002） */
  done: number;
}

/** 運営が用意したスキン（FR-42・43）。値は点検（#ui-kit/skin の checkSkin）を通ったものだけ */
export interface SkinColorsDto {
  scheme: 'light' | 'dark';
  tokens: Record<string, string>;
}
export interface SkinOption extends SkinColorsDto {
  id: string;
  name: string;
  gate: 'arch' | 'line';
  alt?: SkinColorsDto;
  /** 更新で届いて、まだ見ていない */
  isNew: boolean;
}

/** method: 'event' の params。どの種類の知らせかを type で分ける。 */
export type PushEvent =
  | { type: 'threadEvent'; data: ThreadEvent }
  | { type: 'approval'; data: Approval }
  | { type: 'thread'; data: Thread }
  | { type: 'ai'; data: AiConnection }
  | { type: 'project'; data: Project }
  | { type: 'removed'; data: { projectId: string; threadId: string | null } }
  /** ターミナルを開いた接続だけに届く */
  | { type: 'terminal'; data: { terminalId: string; output: string } }
  | { type: 'terminalExit'; data: { terminalId: string } }
  /** モデルの選択肢が変わった */
  | { type: 'models'; data: { provider: ProviderId } }
  /** RE:IT アカウントのログインが終わった・切れた（API-SVC-01・02）。うまくいかなければ code に ERR-120／121／122 */
  | { type: 'account'; data: AccountState }
  | { type: 'grants'; data: GrantsState }
  /** SHISHOAI 本体とサービスの接続が変わった（D-58②） */
  | { type: 'serviceLinks'; data: ServiceLinksState }
  /** 横の窓の AI が、右の画面で開く場所を決めた（FR-62） */
  | { type: 'panelScreen'; data: { service: PanelService; screen: PanelScreen; id: string | null } }
  /** 横の窓の AI が、下書きを書いた。右の画面は、この版まで読み直す */
  | { type: 'panelDraft'; data: { service: PanelService; draftId: string; version: number } }
  /** 配る Skills を確かめ直した（FR-17・FR-57） */
  | { type: 'skillOffers'; data: SkillOffersState };

/** 契約の状態（CD-018）。サービスが返したものの写しで、判定はサービス（D-27） */
export const PLAN_STATUSES = ['none', 'free', 'paid', 'expired'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** サービスの利用状態の写し（TBL-011、API-SVC-03） */
export interface ServiceSnapshot {
  service: 'sodateai' | 'tsugimo';
  started: boolean;
  planStatus: PlanStatus;
  /** 契約の状態の細目（H-R03）。帯の出し分けに使う。前の版の写しは unknown（次に確かめたときに直る） */
  contract: ContractState;
  /** 体験の状態（始め方の文言・残り・成果の有無・体験後にできること）。サービスの言葉のまま出す */
  /** 体験の状態（API-DSK-04 の trial。questsLeft は数えないとき無い。goalCreated は TSUGIMO だけ） */
  trial: { questsLeft?: number; hasResult: boolean; goalCreated?: boolean } | null;
  checkedAt: string;
}

/** AI へのサービスの許可（DM-20、FR-54）。鍵の本体は持たず末尾4文字だけ */
export interface AiGrant {
  service: 'sodateai' | 'tsugimo';
  /** 許可した AI。鍵の置き場はホームの下で、両方の AI が同じものを使う */
  providers: ProviderId[];
  keyLast4: string;
  grantedAt: string;
}
/** 許可の知らせ。pending はブラウザでの許可を待っているサービス、failed は今回出せなかったもの */
export interface GrantsState {
  items: AiGrant[];
  pending: AiGrant['service'][];
  failed: { service: AiGrant['service']; code: 'ERR-121' | 'ERR-134' }[];
}

/**
 * SHISHOAI 本体とサービスの接続（D-58②）。linked はつながっているサービス、pending はブラウザでの許可を待っているもの（codes に確認コード）、
 * failed は今回つなげなかったもの（ERR-136 は本人がサービスの画面で切った・期限が切れた）
 */
export interface ServiceLinksState {
  linked: AiGrant['service'][];
  pending: AiGrant['service'][];
  codes: Partial<Record<AiGrant['service'], string>>;
  failed: { service: AiGrant['service']; code: 'ERR-121' | 'ERR-134' | 'ERR-136' }[];
}

/** RE:IT アカウントの状態（CD-006 と同じ値）。普段使いには要らない（D-28⑥） */
export interface AccountState {
  status: Exclude<LoginStatus, 'unknown'>;
  code?: 'ERR-120' | 'ERR-121' | 'ERR-122';
}

/** Skills の入手元（DM-21）。file＝本人が選んだファイル、operator＝運営の配布（FR-57）、maker＝つく～る（FR-58）、made＝本人が SODATEAI で作った手順（D-63⑤） */
export type SkillSource = 'file' | 'operator' | 'maker' | 'made';

/** 入れた Skills（AI ごとにまとめる） */
export interface InstalledSkill {
  name: string;
  displayName: string | null;
  description: string;
  source: SkillSource;
  /** 入れた AI。どれも同じ中身 */
  providers: ProviderId[];
  updatedAt: string;
}

/** 入れる先ごとの、同じ名前のものの有無 */
export type SkillConflict = 'none' | 'ours' | 'changed' | 'foreign';

export interface SkillCandidate {
  key: string;
  name: string;
  description: string;
  displayName: string | null;
  /** そのまま入れられないので、名前を直してほしい */
  needsName: boolean;
  suggestedName: string | null;
  problems: string[];
  fileCount: number;
  /** 入れる先ごとの、同じ名前のもの（name か suggestedName で見る） */
  conflicts: { provider: ProviderId; state: SkillConflict }[];
}

export interface SkillTarget {
  provider: ProviderId;
  label: string;
  /** PC でこの AI が見つかっている（最初から印を付ける） */
  detected: boolean;
  folder: string;
}

/**
 * 届いた Skills（FR-17・FR-57、D-36）。配る相手に当たり、まだ入れていない（new）か、入れた版と違う（update）もの。
 * 契約が切れたら目録から外れ、入れた Skills はそのまま残る（AT-066）
 */
export interface SkillOffer {
  id: string;
  name: string;
  displayName: string | null;
  description: string;
  /** all＝ログインした全員、サービス名＝そのサービスの有料契約の人 */
  audience: 'all' | 'sodateai' | 'tsugimo';
  /** どのサービスの公開 Skills か。運営だけのものは null */
  service: 'sodateai' | 'tsugimo' | null;
  /** 道具の組の Skills なら、その道具の組の名前（D-55）。ほかは null */
  toolSet: string | null;
  release: string;
  kind: 'new' | 'update';
  /** 作業環境なら種類と使う権限（D-63）。入れる前に本人に示す。Skills は null */
  environment: { kind: 'agent' | 'preset'; permissions: ('read' | 'write' | 'command')[] } | null;
  /** 本人が SODATEAI で作った手順（D-63⑤）なら、その版と使う権限。入れる前に本人に示す。ほかは null */
  made: { skillVersion: number; permissions: ('read' | 'write' | 'command')[] } | null;
}

export interface SkillOffersState {
  offers: SkillOffer[];
  /** 最後に確かめた時刻。ログインしていない・まだ確かめていなければ null */
  checkedAt: string | null;
}

export interface SkillPreview {
  exported: boolean;
  skills: SkillCandidate[];
  targets: SkillTarget[];
}

/** 運営として Skills を配る（SC-09 の「運営」、D-54）。秘密は返さず、有無と公開鍵だけ */
export interface OperatorState {
  /** 運営の欄を出すか（鍵がある、または運営が出すと決めて起動した） */
  enabled: boolean;
  hasKey: boolean;
  /** 公開鍵（SPKI の DER を base64）。秘密ではない */
  publicKey: string | null;
  /** アプリに入っている公開鍵と同じか（違えば、配った Skills は利用者に届かない） */
  matchesApp: boolean;
  /** Access の通行証を置いたか */
  hasAccess: boolean;
  /** 照合する実名の件数（中身は返さない） */
  names: number;
}

/** 週のふりかえり（API-REV-01、DM-16、TBL-015）。数字は PC の中の会話の記録から数える（AT-045） */
export interface WeeklyReview {
  /** 月曜（YYYY-MM-DD） */
  weekStart: string;
  /** 日曜（YYYY-MM-DD） */
  weekEnd: string;
  /** その週に AI の作業が終わった依頼の数（本人が使えたかは分からない） */
  doneCount: number;
  /** その週に、本人が「この仕事は終わり」にした会話の数（D-70⑥） */
  closedCount: number;
  /** 作業フォルダ（プロジェクト）ごとの片づいた数。多い順 */
  projects: { projectId: string; name: string; done: number }[];
  /** 自分で手を入れたもの：本人が元に戻した会話と、「自分で直した」と選んだ会話。AI だけで終わった会話は入れない（AIR-9、D-70⑤） */
  ownEdits: OwnEdit[];
  /** AI の作業が終わった・コミットしただけの会話。本人が「自分で直した」と選ぶまで数えない */
  candidates: OwnEditCandidate[];
  /** 本人が押したときだけ自分の AI に頼んだ短いまとめ（API-REV-02） */
  summary: string | null;
  openedAt: string | null;
  version: number;
}
export interface OwnEditCandidate {
  threadId: string;
  projectName: string;
  title: string;
  /** 本人がコミットした回数・元に戻した回数 */
  commits: number;
  reverts: number;
  /** 本人がコミットしたファイルの数（合計） */
  files: number;
}
export interface OwnEdit extends OwnEditCandidate {
  /** 本人が「自分で直した」と選んだ（取り消せる） */
  marked: boolean;
  sentToSodateai: boolean;
}

/** 1回の依頼で AI が返した使用量（FR-34）。金額は AI が返したときか、モデル一覧の値段から出せたときだけ（米ドルの目安） */
export interface TurnUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  /** その AI のセッションの始めからの合計か（Claude Code は続きから頼むと前の分も足して返す）。Runtime が前回との差を取る */
  cumulative?: boolean;
}
/** 利用量の目安（API-AI-07、MSG-W-008）。API キー方式でだけ数える。請求は各社（AIR-7） */
export interface UsageEstimate {
  provider: ProviderId;
  /** API キー方式か。違えば数えず、ほかは 0・null */
  apiKey: boolean;
  /** この会話の金額の目安（米ドル）。値段が分からない依頼があれば、分かった分だけ */
  thread: number | null;
  /** 今月（PC の日付）の、この AI の金額の目安 */
  month: number | null;
  /** 本人が決めた月の上限（米ドル）。無ければ null */
  limitUsd: number | null;
  /** 上限の80%を超えた */
  nearLimit: boolean;
}

/** つく～るの下書き（FR-58、SC-20）。problems があると保存できない。warnings は保存の前に本人が確かめる */
export type SkillDraftWarning = 'secret' | 'personal';
export interface SkillDraft {
  text: string;
  name: string;
  description: string;
  problems: (SkillProblemCode | 'too_large')[];
  warnings: SkillDraftWarning[];
}
/** 作業セットの関連の画面（TBL-010 links）。開いているサービスのオリジンの URL だけ */
export interface WorkSetLink {
  service: ServiceSnapshot['service'];
  url: string;
  title: string;
}
/** 作業セット（DTO-11、TBL-010、DM-5） */
export interface WorkSet {
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  instructions: string;
  links: WorkSetLink[];
  lastOpenedAt: string | null;
  version: number;
}
/** API-WST-01。canOpen が false なら見るだけ（FR-28）。services は関連に選べるサービス（開いているもの）。no_link は本体とサービスの接続が切れた（つなぎ直す）、unknown は契約を確かめられなかった（取り直す） */
export interface WorkSetList {
  items: WorkSet[];
  canOpen: boolean;
  reason: 'no_login' | 'no_link' | 'no_paid' | 'unknown' | null;
  services: ServiceSnapshot['service'][];
  /** 開いているサービスの画面の起点（関連の画面はここで始まるものだけ） */
  origins: Partial<Record<ServiceSnapshot['service'], string>>;
}
/** 振り返りの問い（FR-31、SC-11）。問いの ID は SODATEAI D81 と同じ */
export const REFLECTION_QUESTIONS = ['applied_skill', 'link_value'] as const;
export type ReflectionQuestion = (typeof REFLECTION_QUESTIONS)[number];
export const REFLECTION_CHOICES = ['yes', 'partly', 'no'] as const;
export interface ReflectionPrompt {
  /** 日本時間の年月（'YYYY-MM'）。月1回まで */
  month: string;
  trigger: 'trial_completed' | 'monthly';
  questions: ReflectionQuestion[];
}
export interface ReflectionAnswer {
  questionId: ReflectionQuestion;
  answer: (typeof REFLECTION_CHOICES)[number];
}
/** 連携の同意（FR-30、API-CNS-01）。正は RE:IT アカウント（D-56⑤）。SHISHOAI は読むだけ */
export interface LinkConsent {
  /** 連携の組（RE:IT アカウントの LINKS。今は SODATEAI と TSUGIMO だけ） */
  pair: 'sodateai-tsugimo';
  /** 許しているか */
  on: boolean;
  /** 両方のサービスを使っていて、許せる状態か */
  usable: boolean;
}
export interface ConsentStatus {
  loggedIn: boolean;
  /** ログインしていなければ空 */
  links: LinkConsent[];
  /** 同意・取消をする RE:IT アカウントの画面（既定のブラウザで開く） */
  manageUrl: string;
}
/** SHISHOAI から SODATEAI に送った記録（API-CNS-02）。PC の週のふりかえりの送った印から読む */
export interface SentRecord {
  weekStart: string;
  threadId: string;
  title: string;
  projectName: string;
}
/** つく～るの書きかけ（DM-23）。保存するか消すまで PC の中に残す */
export interface KeptSkillDraft {
  task: string;
  when: string;
  rules: string;
  draft: SkillDraft;
  /** 最後に試した日時（ISO 8601）。まだなら null */
  triedAt: string | null;
  updatedAt: string;
}
/** SKILL.md の形の問題（packages/core/src/skill-format.ts の SkillProblem と同じ） */
export type SkillProblemCode = 'no_frontmatter' | 'no_name' | 'bad_name' | 'no_description' | 'long_description';
