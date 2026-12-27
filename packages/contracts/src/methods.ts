/**
 * アプリ内 API の唯一の定義。ここに1つ足すと、型・入力検証・呼出元の許可・重複の判定がそろう。
 * 画面（RpcClient）と Runtime（Router）の両方がこの表だけを見る。
 */
import { CHANNELS, DIAGNOSTIC_KEYS, EMAIL, SKILL_RELEASE, type DiagnosticKey, type SkillUploaded } from './service.ts';
import {
  type ConsentStatus,
  type ReflectionPrompt,
  REFLECTION_CHOICES,
  REFLECTION_QUESTIONS,
  type SentRecord,
  AUTH_METHODS,
  CHARACTERS,
  VOICE_LEVELS,
  EFFORT_CHOICES,
  PERMISSION_MODES,
  COMPARE_MODES,
  PRESET_IDS,
  SERVICE_PRESET_ID,
  PROVIDERS,
  PANEL_SERVICES,
  PANEL_TALKS,
  PANEL_TOPICS,
  type PanelInfo,
  TODAY_KINDS,
  ENTRIES,
  USAGE_MODES,
  type AiConnection,
  type FileChange,
  type GitStatus,
  type InstalledSkill,
  type SkillPreview,
  type SkillOffersState,
  type OperatorState,
  type ModelList,
  type Preset,
  type Project,
  type Settings,
  type SkinOption,
  type CompareRun,
  type Draft,
  type PanelDraft,
  type WeeklyReview,
  type KeptSkillDraft,
  type WorkSet,
  type WorkSetLink,
  type WorkSetList,
  type SkillDraft,
  type UsageEstimate,
  type AccountState,
  type GrantsState,
  type ServiceLinksState,
  type ServiceSnapshot,
  type Thread,
  type ThreadEvent,
  type TodayPlan,
  type UpdateInfo,
} from './dto.ts';
import { FIRST_RUN_KINDS, FIRST_RUN_LIMITS, type FirstRun, type FirstRunResult } from './first-run.ts';
import { ENTRY_SOURCES, SERVICE_IDS, SKILL_AUDIENCES, SKILL_PACKAGE_ID, type ServiceId } from './desktop-link.ts';
import { PANEL_SIGHT } from './panel-sight.ts';
import { s, type Infer, type Schema } from './schema.ts';

/** 運営のプリセット（PS-0〜5）か、道具の組から入れたひな形（SV-…、D-63②） */
const PRESET_ID = new RegExp(`^(${PRESET_IDS.join('|')})$|${SERVICE_PRESET_ID.source}`);

export type Caller = 'app' | 'bridge' | 'mobile';

export interface MethodDef<P, R> {
  readonly params: Schema<P>;
  readonly callers: readonly Caller[];
  /** 書込を伴う：同じ要求 ID の再送に前回の結果を返す */
  readonly write: boolean;
  /** 何度も呼ぶもの。うまくいったときはログに残さない */
  readonly quiet?: boolean;
  /** 型だけに使う */
  readonly result?: R;
}

function read<R>() {
  return <P>(params: Schema<P>): MethodDef<P, R> => ({ params, callers: ['app'], write: false });
}
function write<R>() {
  return <P>(params: Schema<P>): MethodDef<P, R> => ({ params, callers: ['app'], write: true });
}

/** ターミナルの操作。入力を控えないよう、重複の判定も通さない */
function live<R>() {
  return <P>(params: Schema<P>): MethodDef<P, R> => ({ params, callers: ['app'], write: false, quiet: true });
}

export interface FolderInspection {
  writable: boolean;
  git: boolean;
  agentsMd: boolean;
  claudeMd: boolean;
  /** このフォルダをもう使っているプロジェクト。開けるように ID も返す（SC-18 PT-05） */
  usedBy: { id: string; name: string } | null;
}
export interface Rules {
  body: string;
  /** ファイルの中身の印。無ければ空 */
  etag: string;
  /** Claude Code にもルールが届く（CLAUDE.md が無いか、@AGENTS.md の1行がある） */
  claudeLinked: boolean;
}
export type ProjectListItem = Project & { threads: Thread[] };

/** 設定の「データ」で消せるもの（F-SET-07）。週のふりかえり（reviews）は Phase 2（D-56） */
export const DATA_TARGETS = ['threads', 'today', 'reviews', 'worksets', 'settings'] as const;
export type DataTarget = (typeof DATA_TARGETS)[number];
/** 件数と、PC の中で使っている大きさ（バイト）。設定は件数・大きさを持たない */
export type DataSummary = Record<Exclude<DataTarget, 'settings'>, { count: number; bytes: number }>;

/** 画面・API・DB で同じ上限（SC-18） */
export const PROJECT_NAME_MAX = 40;
export const API_KEY_LENGTH = { min: 20, max: 400 } as const;
export const RULES_MAX = 100_000;
export const PARALLEL = { min: 1, max: 8 } as const;
const projectName = s.string({ min: 1, max: PROJECT_NAME_MAX, trim: true });
/** 空は「AI の既定」。一覧に無い名前も手で入れられる（OQ-40） */
const model = s.string({ pattern: /^(\w[\w.:/@[\]-]{0,99})?$/ });
const effort = s.oneOf(EFFORT_CHOICES);
const projectId = s.ulid();
/** 週の月曜（YYYY-MM-DD） */
const weekStart = s.string({ pattern: /^\d{4}-\d{2}-\d{2}$/ });
const threadId = s.ulid();
const version = s.int({ min: 1 });
const turnNo = s.int({ min: 1 });
const provider = s.oneOf(PROVIDERS);
const path = s.string({ min: 1, max: 1024 });
/** 鍵の控えのパスワード（12文字以上。空白も文字として数える） */
const operatorPassword = s.string({ min: 12, max: 200, blank: true });
const terminalId = s.ulid();
const size = s.object({ cols: s.int({ min: 2, max: 1000 }), rows: s.int({ min: 1, max: 1000 }) });
/** 1回に打てる長さ。長い貼り付けは分けて送る */
export const TERMINAL_INPUT_MAX = 65_536;
const branch = s.string({ min: 1, max: 200, trim: true });
/** 画面で入れられるコミットのメッセージの長さ */
export const COMMIT_MESSAGE_MAX = 500;
/** Skills の名前（要件 2.4.18）。形の細かい確かめは Runtime が #core/skill-format で行う */
const skillName = s.string({ min: 1, max: 64, trim: true });

export const METHODS = {
  /** API-CMN-02 */
  'events.subscribe': read<{ subscriptionId: string }>()(
    s.object({ threadIds: s.optional(s.array(s.ulid(), { max: 50 })), lastSeq: s.optional(s.int({ min: 0 })) }),
  ),
  /** API-AI-02。終わると「ai」の知らせが届く */
  'ai.signIn': write<{ accepted: true }>()(s.object({ provider })),
  /** 公式の入れ方の1行を、見える窓で動かす（本人が押したときだけ）。見つかるまで探し直し、ai の知らせで返す */
  'ai.install': write<{ accepted: true }>()(s.object({ provider })),
  /** API-AI-03 */
  'ai.setApiKey': write<{ connection: AiConnection }>()(s.object({ provider, apiKey: s.string({ ...API_KEY_LENGTH, trim: true }) })),
  /** API-AI-04 */
  'ai.setMethod': write<{ connection: AiConnection }>()(s.object({ provider, authMethod: s.oneOf(AUTH_METHODS) })),
  /** API-AI-01・05。探し直して、版・ログイン・モデルを確かめる */
  'ai.doctor': write<{ items: AiConnection[] }>()(s.object({})),
  /** API-AI-06 */
  'ai.status': read<{ items: AiConnection[] }>()(s.object({})),
  /** API-PRJ-02 */
  'folder.inspect': read<{ inspection: FolderInspection }>()(s.object({ path })),
  /** API-PRJ-01 */
  'presets.list': read<{ items: Preset[] }>()(s.object({})),
  /** 目的から始まる初回体験（FR-59、D-69）。1台に1つだけの記録 */
  'firstRun.get': read<{ run: FirstRun }>()(s.object({})),
  /** 書いた目的・依頼・資料・場所を残す。AI にもフォルダにも何もしない。省いた項目はそのまま、parent の '' は既定の場所に戻す */
  'firstRun.save': write<{ run: FirstRun }>()(
    s.object({
      version,
      kind: s.optional(s.oneOf(FIRST_RUN_KINDS)),
      goal: s.optional(s.string({ max: FIRST_RUN_LIMITS.goal })),
      request: s.optional(s.string({ max: FIRST_RUN_LIMITS.request })),
      reply: s.optional(s.string({ max: FIRST_RUN_LIMITS.request })),
      materials: s.optional(s.array(path, { max: FIRST_RUN_LIMITS.materials })),
      parent: s.optional(s.string({ max: 1024 })),
      /** 目的の画面に戻る・依頼の確認へ進む */
      step: s.optional(s.oneOf(['purpose', 'request'])),
    }),
  ),
  /** 本人が「この内容で始める」を押したとき。新しいフォルダ・プロジェクト・会話を1つずつ用意する（2回押しても1つ）。依頼は続けて thread.send で送る */
  'firstRun.start': write<{ run: FirstRun; project: Project; thread: Thread }>()(s.object({ version, request: s.string({ min: 1, max: FIRST_RUN_LIMITS.request }) })),
  /** できたものを確かめる（成果の確認・止まったとき・終わりの画面） */
  'firstRun.result': read<{ result: FirstRunResult }>()(s.object({})),
  /** 成果を見て「この内容で使う」。書いた目的と依頼を消して、手順だけを残す */
  'firstRun.finish': write<{ run: FirstRun }>()(s.object({ version })),
  /** 「あとで」。始める前なら、書いた内容を残して、やりたいことの画面から続けられる。始めたあとなら案内だけを閉じ、会話は残る */
  'firstRun.skip': write<{ run: FirstRun }>()(s.object({ version })),
  /** 終わった・飛ばした案内を、本人がもう一度始める */
  'firstRun.restart': write<{ run: FirstRun }>()(s.object({ version })),
  /** Web ページの成果を、動きと通信を止めた見本としてブラウザで開く（D-69⑤） */
  /** 会話の作業フォルダの中の文章のファイルを読む（成果の確認で見せる・写す）。文章でない・長すぎるものは ERR-126 */
  'file.text': read<{ text: string }>()(s.object({ threadId, path })),
  /** 会話の作業フォルダを、OS のフォルダの画面で開く */
  'folder.open': write<{ ok: true }>()(s.object({ threadId })),
  'file.preview': write<{ ok: true }>()(s.object({ threadId, path })),
  'project.create': write<{ project: Project }>()(
    s.object({ presetId: s.string({ min: 4, max: 32, pattern: PRESET_ID }), folderPath: path, name: projectName }),
  ),
  /** API-PRJ-04 */
  'project.list': read<{ items: ProjectListItem[]; nextCursor: string | null }>()(
    s.object({ limit: s.optional(s.int({ min: 1, max: 200 })), cursor: s.optional(s.string({ max: 200 })) }),
  ),
  /** API-PRJ-05。defaultModel の空は「AI の既定」 */
  'project.update': write<{ project: Project }>()(
    s.object({
      projectId,
      version,
      name: s.optional(projectName),
      folderPath: s.optional(path),
      defaultProvider: s.optional(provider),
      defaultModel: s.optional(model),
      reasoningEffort: s.optional(effort),
      permissionMode: s.optional(s.oneOf(PERMISSION_MODES)),
      useWorktree: s.optional(s.bool()),
      ignorePatterns: s.optional(s.array(s.string({ min: 1, max: 100, trim: true, pattern: /^[^()\r\n]+$/ }), { max: 50 })),
      /** 続けて使ってよい道具の置き場。取り消す（減らす）ことだけができ、足すのは許可の画面だけ（D-79） */
      toolPlaces: s.optional(s.array(s.string({ min: 1, max: 1024 }), { max: 200 })),
    }),
  ),
  /** API-PRJ-06。フォルダとルールのファイルは残す */
  'project.delete': write<{ ok: true }>()(s.object({ projectId, version, removeWorktrees: s.optional(s.bool()) })),
  /** API-PRJ-07 */
  'rules.read': read<Rules>()(s.object({ projectId })),
  /** API-PRJ-08 */
  'rules.save': write<{ etag: string }>()(s.object({ projectId, body: s.string({ max: RULES_MAX }), etag: s.string({ max: 64 }) })),
  /** API-PRJ-09 */
  'rules.linkClaudeMd': write<{ ok: true }>()(s.object({ projectId })),
  /** API-MDL-02。取れないときも、前の一覧を返す */
  'models.refresh': write<ModelList>()(s.object({ provider })),
  /** API-MDL-03 */
  'models.list': read<ModelList>()(s.object({ provider })),
  /** API-SET-01 */
  'settings.get': read<{ settings: Settings }>()(s.object({})),
  /** API-SET-02 */
  'settings.update': write<{ settings: Settings }>()(
    s.object({
      version,
      maxParallel: s.optional(s.int(PARALLEL)),
      modelRefreshEnabled: s.optional(s.bool()),
      followOsTheme: s.optional(s.bool()),
      characterId: s.optional(s.oneOf(CHARACTERS)),
      voiceLevel: s.optional(s.oneOf(VOICE_LEVELS)),
      updateChannel: s.optional(s.oneOf(CHANNELS)),
    }),
  ),
  /**
   * API-SVC-01。RE:IT アカウントのログインを始める（Phase 1b、D-28）。返した場所を、画面が殻の openAccountPage で既定のブラウザに開く。
   * 終わると「account」の知らせが届く。source は入口の印（流入元、約束8）
   */
  'account.login': write<{ url: string }>()(s.object({ source: s.oneOf(ENTRY_SOURCES) })),
  /** API-SVC-02。ログアウト（両方の作業空間から出る）。AI に渡した鍵は残す */
  'account.logout': write<{ ok: true }>()(s.object({})),
  /** RE:IT アカウントの状態 */
  'account.status': read<AccountState>()(s.object({})),
  /**
   * API-SVC-04。AI（Codex・Claude Code）から使ってよいサービスを選び、サービスごとに確認コード方式（RFC 8628）で別の鍵を取って AI の置き場に置く。
   * 返した場所を画面が殻の openAccountPage で開き、本人がブラウザで許可する。終わると「grants」の知らせが届く。始めていないサービスは ERR-135
   */
  'account.grantAi': write<{ pending: { service: ServiceId; url: string; userCode: string }[] }>()(
    s.object({ services: s.array(s.oneOf(SERVICE_IDS), { max: SERVICE_IDS.length }), providers: s.optional(s.array(s.oneOf(PROVIDERS), { max: PROVIDERS.length })) }),
  ),
  /** API-SVC-05。サービスごとに鍵を取り消し、AI の置き場と資格情報ストアから消す。ほかのサービスの鍵は変わらない */
  'account.revokeAi': write<{ ok: true }>()(s.object({ service: s.oneOf(SERVICE_IDS) })),
  /** AI への許可の一覧（取り消したものは出さない） */
  'account.grants': read<GrantsState>()(s.object({})),
  /**
   * API-SVC-03。サービスに問い合わせて、始めたか・契約・体験の状態を取り、写しを残す。ログインしていなければ status は null。
   * つながらなければ ERR-121（cached に前の写しを添えない。画面は service.cached で取る）
   */
  'service.status': write<{ status: ServiceSnapshot | null }>()(s.object({ service: s.oneOf(SERVICE_IDS) })),
  /**
   * D-58②。SHISHOAI 本体とサービスの接続を、確認コード方式で始める。返した場所を画面が殻の openAccountPage で開き、本人がブラウザで「つなぐ」を押す。
   * 終わると「serviceLinks」の知らせが届く。もうつながっていれば url は null。ログインしていなければ ERR-120
   */
  'service.link': write<{ url: string | null; userCode: string | null }>()(s.object({ service: s.oneOf(SERVICE_IDS) })),
  /** 本体とサービスの接続の状態 */
  'service.links': read<ServiceLinksState>()(s.object({})),
  /** 前に確かめた利用状態の写し（つながらないときの表示） */
  'service.cached': read<{ status: ServiceSnapshot | null }>()(s.object({ service: s.oneOf(SERVICE_IDS) })),
  /** API-PNL-01。作業空間の横で AI と話す窓の状態（D-71）。覚えが無ければ、はじめの値（行は作らない） */
  'panel.get': read<{ panel: PanelInfo }>()(s.object({ service: s.oneOf(PANEL_SERVICES) })),
  /**
   * API-PNL-02。開け閉め・幅（360〜520 に丸める）・AI・モデル・思考の深さを変えて覚える。model は一覧にあるものか、空（AI の既定）。
   * 会話があるときに AI を変えると、要点を引き継いだ新しい会話にする。返事の途中に AI かモデルを変えると ERR-008
   */
  'panel.set': write<{ panel: PanelInfo }>()(
    s.object({
      service: s.oneOf(PANEL_SERVICES),
      isOpen: s.optional(s.bool()),
      width: s.optional(s.int({ min: 1, max: 10_000 })),
      agent: s.optional(s.oneOf(PROVIDERS)),
      model: s.optional(s.string({ max: 100 })),
      reasoningEffort: s.optional(s.oneOf(EFFORT_CHOICES)),
    }),
  ),
  /** API-PNL-03。窓の会話を始める（フォルダは聞かずにアプリのデータの中に作る） */
  'panel.start': write<{ thread: Thread }>()(s.object({ service: s.oneOf(PANEL_SERVICES), topic: s.optional(s.oneOf(PANEL_TOPICS)) })),
  /** 次に送ったとき新しい会話にする（いまの会話は一覧に残る） */
  'panel.leave': write<{ panel: PanelInfo }>()(s.object({ service: s.oneOf(PANEL_SERVICES) })),
  /** 一度も話していない窓の書きかけを残す（D-70①）。話し始めたあとは draft.save。空にすると消える */
  'panel.keepDraft': write<{ ok: true }>()(s.object({ service: s.oneOf(PANEL_SERVICES), text: s.string({ max: 20000, blank: true }) })),
  /** 右の画面で本人が下書きを直して残した（橋渡しの版2の draftSaved）。次の依頼で AI に読み直させる */
  'panel.draftSaved': write<{ ok: true }>()(s.object({ service: s.oneOf(PANEL_SERVICES), draftId: s.ulid(), version: s.int({ min: 1 }) })),
  /** 右の画面がいま出しているもの（橋渡しの版3の tellScreen、D-74）。AI は動かさず、次の依頼と read_screen で使う。残さない */
  'panel.screen': write<{ ok: true }>()(s.object({ service: s.oneOf(PANEL_SERVICES), sight: PANEL_SIGHT })),
  /** API-PNL-04。AI のほうから話しかける依頼を始める（D-76②④）。窓の会話が要る。つながっていないときは始めない */
  'panel.talk': write<{ started: boolean }>()(s.object({ service: s.oneOf(PANEL_SERVICES), talk: s.oneOf(PANEL_TALKS) })),
  /** API-UPD-01。起動時に、選んだ系統で新しい版があるかを見る */
  'app.checkUpdate': read<{ current: string; update: UpdateInfo | null }>()(s.object({})),
  /** API-SET-09。消せるデータの件数と大きさ（SC-09 ⑬、F-SET-07） */
  'data.summary': read<DataSummary>()(s.object({})),
  /** API-SET-07。会話の全件・今日の段取りの記録を消す、設定を初めに戻す（MSG-C-012 の確認のあと）。進行中の会話があれば ERR-008 */
  /** weekStart は reviews のときだけ。無ければ全件（API-SET-07） */
  'data.delete': write<{ ok: true }>()(s.object({ target: s.oneOf(DATA_TARGETS), weekStart: s.optional(weekStart) })),
  /** API-UPD-02。「あとで」を押した版（次の起動までは出さない） */
  'app.dismissUpdate': write<{ ok: true }>()(s.object({ version: s.string({ min: 1, max: 20 }) })),
  /** API-HLP-01。問い合わせに添えられる診断情報（本人が中身を見て選ぶ） */
  'support.diagnostics': read<{ items: { key: DiagnosticKey; label: string; value: string }[] }>()(s.object({})),
  /** API-HLP-02。困っていること 1〜2000 文字・返事を受け取るメール・選んだ診断情報の種類 */
  'support.send': write<{ ok: true }>()(
    s.object({
      body: s.string({ min: 1, max: 2000 }),
      email: s.string({ min: 3, max: 254, trim: true, pattern: EMAIL }),
      diagnostics: s.array(s.oneOf(DIAGNOSTIC_KEYS), { max: 4 }),
    }),
  ),
  /** API-SET-06。入口の印で初回の使い方を決める（Phase 1b）。決まったあとは何もしない。unknown なら needsChoice のまま（SC-14） */
  'usage.init': write<{ settings: Settings }>()(s.object({ entry: s.oneOf(ENTRIES) })),
  /** API-SET-05。出す使い方を足す・減らす（SC-14）。減らしてもデータとログインは消さない。0件は ERR-113 */
  'usage.set': write<{ settings: Settings }>()(s.object({ version, modes: s.array(s.oneOf(USAGE_MODES), { max: USAGE_MODES.length }) })),
  /** API-SET-03。初回の「協力する／協力しない」と、設定での切り替え（FR-25） */
  'telemetry.setConsent': write<{ settings: Settings }>()(s.object({ consent: s.bool() })),
  /** API-TEL-02。運営に送った匿名の記録を消す（MSG-C-015）。つながらなければ ERR-121 */
  'telemetry.requestDelete': write<{ ok: true }>()(s.object({})),
  /** 同梱のスキン。withdrawn は取り下げで既定に戻したスキンの名前（1度だけ知らせる、MSG-I-010） */
  'skins.list': read<{ items: SkinOption[]; withdrawn: string | null }>()(s.object({})),
  /** API-CMP-01。同じ依頼を2つの AI に、別々の作業ツリーで頼む */
  'compare.start': write<{ compare: CompareRun }>()(
    s.object({ projectId, prompt: s.string({ min: 1, max: 20000 }), mode: s.optional(s.oneOf(COMPARE_MODES)) }),
  ),
  /** API-CMP-02 */
  'compare.get': read<{ compare: CompareRun }>()(s.object({ compareId: s.ulid() })),
  /** API-CMP-03。採った方を手元に入れ、もう一方は止めて片づける */
  'compare.adopt': write<{ compare: CompareRun }>()(s.object({ compareId: s.ulid(), version, threadId: s.ulid() })),
  /** API-CMP-04 */
  'compare.revert': write<{ compare: CompareRun }>()(s.object({ compareId: s.ulid(), version })),
  /** API-CMP-05。選んだ方を手元に入れ、もう一方の答えと変更を添えて、選んだ AI に「両方の良いところを合わせて」と続けて頼む */
  'compare.merge': write<{ compare: CompareRun; turnNo: number }>()(s.object({ compareId: s.ulid(), threadId: s.ulid() })),
  /** API-CMP-06。本人が押したときだけ、本人の既定の AI に中身の違いを4行までにまとめさせる（R-13） */
  'compare.summarize': write<{ summary: string }>()(s.object({ compareId: s.ulid() })),
  /** API-AI-07。API キー方式のとき、この会話と今月の金額の目安（米ドル）。Phase 2（D-56） */
  'usage.estimate': read<{ estimate: UsageEstimate }>()(s.object({ threadId })),
  /** 月の上限（米ドル、AT-027）。省くと上限なし。設計書に無い API（architecture.md）。Phase 2（D-56） */
  'usage.setLimit': write<{ ok: true }>()(s.object({ provider: s.oneOf(PROVIDERS), limitUsd: s.optional(s.number({ min: 0.01, max: 100_000 })) })),
  /** つく～る（FR-58、SC-20）：3つの問いから、本人の AI に SKILL.md の下書きを作らせる。Phase 2（D-56） */
  'skills.draft': write<{ draft: SkillDraft }>()(
    s.object({
      task: s.string({ min: 1, max: 1000, trim: true }),
      when: s.string({ min: 1, max: 1000, trim: true }),
      rules: s.optional(s.string({ max: 1000, blank: true })),
      provider: s.optional(s.oneOf(PROVIDERS)),
    }),
  ),
  /** 直した下書きを残し、形と知らせることを返す（DM-23） */
  'skills.keepDraft': write<{ draft: SkillDraft }>()(s.object({ text: s.string({ min: 1, max: 50_000, blank: true }) })),
  /** 書きかけ（無ければ null）。SC-20 を開いたとき */
  'skills.getDraft': read<{ kept: KeptSkillDraft | null }>()(s.object({})),
  /** 書きかけを消す（本人が消す、DM-23） */
  'skills.discardDraft': write<{ ok: true }>()(s.object({})),
  /** 試す：下書きの決まりで、例の依頼に AI がどう答えるか（読むだけ） */
  'skills.tryDraft': write<{ answer: string }>()(
    s.object({ text: s.string({ min: 1, max: 50_000 }), prompt: s.string({ min: 1, max: 2000, trim: true }), provider: s.optional(s.oneOf(PROVIDERS)) }),
  ),
  /** 保存して入れる（FR-56 と同じ仕組み）。providers を省くと見つかった AI すべて。知らせることがあれば confirmWarnings が要る */
  'skills.saveDraft': write<{ items: InstalledSkill[] }>()(
    s.object({ text: s.string({ min: 1, max: 50_000 }), providers: s.optional(s.array(s.oneOf(PROVIDERS), { max: PROVIDERS.length })), confirmWarnings: s.optional(s.bool()) }),
  ),
  /** API-REV-01。週のまとめ（無ければ先週）。open は本人が SC-17 を開いたとき（開いた印を付け、今日の段取りから外す）。Phase 2（D-56） */
  'review.get': write<{ review: WeeklyReview }>()(s.object({ weekStart: s.optional(weekStart), open: s.optional(s.bool()) })),
  /** API-REV-02。本人が押したときだけ、自分の AI に短いまとめを頼む。Phase 2（D-56） */
  'review.summarize': write<{ summary: string }>()(s.object({ weekStart, version })),
  /** API-REV-05。本人が「自分で直した」と選ぶ・取り消す（D-70⑤）。その週に AI の作業が終わった会話だけ。Phase 2 */
  'review.markOwn': write<{ review: WeeklyReview }>()(s.object({ weekStart, threadId: s.ulid(), own: s.bool() })),
  /** 振り返りの問い（FR-31、SC-11）。いま出す問い。出さないときは null。Phase 2 */
  'reflection.get': read<{ prompt: ReflectionPrompt | null }>()(s.object({})),
  /** 本人が選んだ答えだけを SODATEAI に送る（約束11）。答えた問いだけ（1〜2つ） */
  'reflection.answer': write<{ ok: true }>()(
    s.object({
      month: s.string({ min: 7, max: 7 }),
      answers: s.array(s.object({ questionId: s.oneOf(REFLECTION_QUESTIONS), answer: s.oneOf(REFLECTION_CHOICES) }), { max: 2 }),
    }),
  ),
  /** 今回は答えない（その月はもう出さない） */
  'reflection.skip': write<{ ok: true }>()(s.object({ month: s.string({ min: 7, max: 7 }) })),
  /** API-CNS-01。RE:IT アカウントの連携の同意の状態を読む（FR-30、D-56⑤）。変えるのは RE:IT アカウントの画面。Phase 2 */
  'consent.status': read<ConsentStatus>()(s.object({})),
  /** API-CNS-02。SODATEAI に送った記録（週のふりかえりの送った印）。新しい週から。Phase 2 */
  'consent.history': read<{ items: SentRecord[] }>()(s.object({ limit: s.optional(s.int({ min: 1, max: 200 })) })),
  /** API-WST-01。作業セットの一覧と、開けるか（FR-28）。Phase 2（D-56） */
  'workset.list': read<WorkSetList>()(s.object({})),
  /** API-WST-02。作る（id なし）・直す（id と version）。有料契約が無ければ ERR-127 */
  'workset.save': write<{ workSet: WorkSet }>()(
    s.object({
      id: s.optional(s.ulid()),
      version: s.optional(version),
      name: s.string({ min: 1, max: 60, trim: true }),
      projectId,
      instructions: s.optional(s.string({ max: 4000, blank: true })),
      links: s.optional(s.array(s.object({ service: s.oneOf(SERVICE_IDS), url: s.string({ min: 1, max: 2000 }), title: s.string({ min: 1, max: 100, trim: true }) }), { max: 10 })),
    }),
  ),
  /** API-WST-03。プロジェクトの新しい会話を作り、よく使う指示と開く画面を返す（画面が開く） */
  'workset.open': write<{ thread: Thread; instructions: string; links: WorkSetLink[] }>()(s.object({ workSetId: s.ulid() })),
  /** API-WST-04。消す（関連先は消さない） */
  'workset.delete': write<{ ok: true }>()(s.object({ workSetId: s.ulid(), version })),
  /** API-REV-03。本人が選び、前・後・理由を確かめて SODATEAI の実践記録の候補に送る（約束10、仮置き OQ-50）。Phase 2（D-56）、SODATEAI を開けたときだけ */
  'review.sendToGrow': write<{ sentAt: string }>()(
    s.object({
      weekStart,
      threadId: s.ulid(),
      before: s.string({ min: 1, max: 500, trim: true }),
      after: s.string({ min: 1, max: 500, trim: true }),
      reason: s.string({ max: 1000, blank: true }),
    }),
  ),
  /** API-TDY-01。services は今日を集めるサービス（Phase 1b で出している使い方）。省くと PC の中の会話だけ */
  'today.get': read<TodayPlan>()(s.object({ services: s.optional(s.array(s.oneOf(SERVICE_IDS), { max: SERVICE_IDS.length })) })),
  /** API-TDY-02。出したカードの種類と選ばれたもの・片づいたことだけを残す（題名は残さない、SR-17） */
  'today.record': write<{ logId: string }>()(
    s.object({
      logId: s.optional(s.ulid()),
      cards: s.optional(s.array(s.oneOf(TODAY_KINDS), { max: 10 })),
      selectedKind: s.optional(s.oneOf(TODAY_KINDS)),
      selectedOrder: s.optional(s.int({ min: 0, max: 9 })),
      completed: s.optional(s.bool()),
    }),
  ),
  /** API-SET-04 */
  'skin.set': write<{ settings: Settings }>()(s.object({ version, skinId: s.string({ min: 1, max: 40 }) })),
  /** 「新しい」の印と取り下げの知らせを消す */
  'skins.seen': write<{ ok: true }>()(s.object({})),
  /** API-THR-01。model・reasoningEffort・worktree を省くと、プロジェクトの設定。fromService は作業空間の画面から頼まれた会話（FR-33）で、「任せる」にしない */
  'thread.create': write<{ thread: Thread }>()(
    s.object({ projectId, provider: s.optional(provider), model: s.optional(model), reasoningEffort: s.optional(effort), worktree: s.optional(s.bool()), fromService: s.optional(s.bool()) }),
  ),
  /** API-THR-05。次の依頼から効く */
  'thread.setModel': write<{ thread: Thread }>()(s.object({ threadId, model: s.optional(model), reasoningEffort: s.optional(effort) })),
  /** API-THR-06 */
  'thread.handoff': write<{ thread: Thread }>()(s.object({ threadId, provider, model: s.optional(model), reasoningEffort: s.optional(effort) })),
  /** 会話を消す前に、作業ツリーに残る変更を調べる（MSG-W-011） */
  'thread.inspect': read<{ worktree: boolean; uncommitted: number }>()(s.object({ threadId })),
  /** API-THR-07 */
  'thread.delete': write<{ ok: true }>()(s.object({ threadId, removeWorktree: s.optional(s.bool()) })),
  /** API-THR-02 */
  'thread.send': write<{ turnNo: number }>()(
    s.object({ threadId: s.ulid(), text: s.string({ min: 1, max: 20000 }) }),
  ),
  /** API-THR-09。会話の最初の依頼の文と、AI が作ったファイルの名前（D-70②）。読むだけで、会話も依頼も増えない */
  'thread.reuse': read<{ text: string; files: string[] }>()(s.object({ threadId })),
  /** API-THR-10。本人が「この仕事は終わり」にする・取り消す（D-70⑥） */
  'thread.setClosed': write<{ thread: Thread }>()(s.object({ threadId, closed: s.bool() })),
  /** API-DRF-01。送る前の文（DM-25、D-70①） */
  'draft.list': read<{ items: Draft[]; panels: PanelDraft[] }>()(s.object({})),
  /** API-DRF-02。threadId を省くと、そのプロジェクトの新しい会話の欄。空にすると消える */
  'draft.save': write<{ ok: true }>()(s.object({ projectId, threadId: s.optional(threadId), text: s.string({ max: 20000, blank: true }) })),
  /** API-THR-03 */
  'thread.stop': write<{ ok: true }>()(s.object({ threadId: s.ulid() })),
  /** API-THR-04 */
  'thread.open': write<{ thread: Thread; events: ThreadEvent[] }>()(
    s.object({
      threadId: s.ulid(),
      afterSeq: s.optional(s.int({ min: 0 })),
      limit: s.optional(s.int({ min: 1, max: 500 })),
    }),
  ),
  /** API-CHG-01。turnNo を省くと会話全体 */
  'changes.get': read<{ files: FileChange[]; turns: number[] }>()(s.object({ threadId, turnNo: s.optional(turnNo) })),
  /** API-CHG-02 */
  'file.openInEditor': write<{ ok: true }>()(s.object({ threadId, path })),
  /** API-CHG-03。turnNo の依頼の前まで戻す */
  'changes.revert': write<{ files: number }>()(s.object({ threadId, turnNo })),
  /** API-GIT-01。Git が無い・管理外なら null */
  'git.status': read<{ status: GitStatus | null }>()(s.object({ threadId })),
  /** 開いたフォルダの Git の設定とフックを、本人が信頼する（D-43）。中身が変わったら、また聞く */
  'git.trust': write<{ ok: true }>()(s.object({ projectId, threadId: s.optional(threadId), fingerprint: s.string({ pattern: /^[0-9a-f]{64}$/ }) })),
  /** API-GIT-02 */
  'git.branch': write<{ ok: true }>()(s.object({ threadId, name: branch, create: s.optional(s.bool()) })),
  /** API-GIT-03。本人の AI に、読むだけで案を作ってもらう */
  'git.suggestMessage': write<{ message: string }>()(s.object({ threadId })),
  /** API-GIT-04 */
  'git.commit': write<{ commit: string }>()(s.object({ threadId, message: s.string({ min: 1, max: 5000 }) })),
  /** API-GIT-05。画面で示した送り先とブランチを送り、変わっていたら断る */
  'git.push': write<{ ok: true }>()(s.object({ threadId, remote: s.string({ pattern: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ }), branch })),
  /** 開いている面を覚える（threads.pane_state） */
  'thread.setPane': write<{ thread: Thread }>()(s.object({ threadId, changes: s.optional(s.bool()), terminal: s.optional(s.bool()) })),
  /** API-TRM-01 */
  'terminal.open': live<{ terminalId: string }>()(s.object({ threadId, size })),
  'terminal.close': live<{ ok: true }>()(s.object({ terminalId })),
  /** API-TRM-02。出力は 'terminal' で届く */
  'terminal.write': live<{ ok: true }>()(s.object({ terminalId, data: s.string({ min: 1, max: TERMINAL_INPUT_MAX, blank: true }) })),
  'terminal.resize': live<{ ok: true }>()(s.object({ terminalId, size })),
  /** 画面に出し終えた文字数。届くまで、出力は一定の量で止まる */
  'terminal.ack': live<{ ok: true }>()(s.object({ terminalId, received: s.int({ min: 1 }) })),
  /** 入れた Skills（FR-56） */
  'skills.list': read<{ items: InstalledSkill[] }>()(s.object({})),
  /** 入れる前に、ファイル（zip・フォルダ）の中の Skills と入れる先を見る。どこにも書かない */
  'skills.inspect': read<{ preview: SkillPreview }>()(s.object({ path })),
  /** 選んだ Skills を、選んだ AI に入れる・更新する。同じ名前のほかのものがあれば何も書かない */
  'skills.install': write<{ items: InstalledSkill[] }>()(
    s.object({
      path,
      items: s.array(s.object({ key: s.string({ min: 1, max: 1024 }), name: skillName }), { max: 50 }),
      providers: s.array(provider, { max: PROVIDERS.length }),
    }),
  ),
  /** 届いた Skills（FR-17・FR-57）。refresh なら配布の置き場に確かめ直す。ログインしていなければ空 */
  'skills.offers': read<SkillOffersState>()(s.object({ refresh: s.optional(s.bool()) })),
  /** 届いた Skills を1つ入れる・更新する。署名とハッシュが合うものだけ（SR-21） */
  'skills.receive': write<{ items: InstalledSkill[]; offers: SkillOffersState }>()(s.object({ id: s.string({ min: 1, max: 64 }) })),
  /** 運営として配る（D-54、API-SKL-08〜10）。鍵の有無と公開鍵だけを返す。秘密は返さない */
  'operator.state': read<OperatorState>()(s.object({})),
  /** 鍵の組を作り、パスワードで包んだ控えを backupPath に書く（上書きしない） */
  'operator.createKey': write<{ state: OperatorState }>()(s.object({ password: operatorPassword, backupPath: path })),
  /** 控えから鍵を戻す */
  'operator.restoreKey': write<{ state: OperatorState }>()(s.object({ password: operatorPassword, backupPath: path })),
  /** Cloudflare Access のサービス用の通行証を置く */
  'operator.setAccess': write<{ state: OperatorState }>()(
    s.object({ clientId: s.string({ min: 1, max: 200, pattern: /^[\w.-]+$/ }), clientSecret: s.string({ min: 1, max: 200, trim: true }) }),
  ),
  /** 配る前の確かめで照合する実名 */
  'operator.setNames': write<{ state: OperatorState }>()(s.object({ names: s.array(s.string({ min: 1, max: 80 }), { max: 50 }) })),
  /** 入れてある Skills を、確かめ・署名して置き場へ送る */
  'operator.publish': write<{ published: SkillUploaded; state: OperatorState }>()(
    s.object({
      name: skillName,
      audience: s.oneOf(SKILL_AUDIENCES),
      release: s.string({ min: 1, max: 40, pattern: SKILL_RELEASE }),
      /** 道具の組の印（D-55） */
      toolSetPackage: s.optional(s.string({ min: 1, max: 64, pattern: SKILL_PACKAGE_ID })),
    }),
  ),
  /** 自分が入れた Skills を外す。providers を省くと全部の AI から */
  'skills.remove': write<{ items: InstalledSkill[] }>()(s.object({ name: skillName, providers: s.optional(s.array(provider, { max: PROVIDERS.length })) })),
  /** API-APV-01 */
  'approval.respond': write<{ ok: true }>()(
    s.object({
      approvalId: s.ulid(),
      decision: s.oneOf(['approve', 'deny']),
      /** ファイルの変更はこの会話で、作業フォルダの外の道具はこのプロジェクトで、続けて許す */
      rememberInThread: s.optional(s.bool()),
    }),
  ),
} as const;

export type MethodName = keyof typeof METHODS;
export type ParamsOf<M extends MethodName> = Infer<(typeof METHODS)[M]['params']>;
export type ResultOf<M extends MethodName> = NonNullable<(typeof METHODS)[M]['result']>;

export function methodsFor(caller: Caller): MethodName[] {
  return (Object.keys(METHODS) as MethodName[]).filter((m) => METHODS[m].callers.includes(caller as 'app'));
}

/** API-CMN-01。接続の最初の1通だけに使うので、表とは別に扱う。 */
export const HELLO_PARAMS = s.object({
  secret: s.string({ min: 43, max: 43 }),
  client: s.oneOf(['app', 'bridge', 'mobile']),
  origin: s.optional(s.string({ max: 200 })),
});
export interface HelloResult {
  methods: string[];
  runtimeVersion: string;
}

export const APP_ORIGIN = 'app://shishoai';
