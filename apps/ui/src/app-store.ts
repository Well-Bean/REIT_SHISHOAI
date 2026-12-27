/** 画面の状態を持つ唯一の場所。部品はここを直接さわらず、AppShell から入力として受け取る。 */
import { SERVICE_DEFINITIONS, type EntrySource, type ServiceId } from '#contracts/desktop-link';
import type { PanelService, ReflectionAnswer, ReflectionPrompt, ConsentStatus, SentRecord, WorkSetLink, WorkSetList, KeptSkillDraft, SkillDraft, UsageEstimate, WeeklyReview, AccountState, GrantsState, ServiceLinksState, ServiceSnapshot, Entry, UsageMode, AiConnection, Approval, CompareMode, CompareRun, FileChange, GitStatus, InstalledSkill, ModelList, Preset, Project, ProviderId, PushEvent, OperatorState, Settings, SkillOffersState, SkillPreview, SkinOption, Thread, ThreadEvent, ThreadTodayCard, TodayCard, TodayKind, TodayPlan, UpdateInfo } from '#contracts/dto';
import { todayCardKey, USAGE_MODES } from '#contracts/dto';
import { AppError, ERRORS } from '#contracts/errors';
import type { DataSummary, DataTarget, ParamsOf, ProjectListItem, ResultOf, Rules } from '#contracts/methods';
import { firstRunStage, type FirstRun, type FirstRunResult, type FirstRunStage } from '#contracts/first-run';
import { hasText, t } from '#ui-kit/messages';
import type { ConnectionState, RpcClient } from './rpc-client.ts';
import { TerminalClient } from './terminal-client.ts';
import { PanelStore, type PanelNews, type PanelView } from './panel-store.ts';
import { Attention, type AttentionDeps } from './attention.ts';
import type { ServiceLink } from './service-urls.ts';

/** 問い合わせに添えられる診断情報（API-HLP-01） */
export type Diagnostic = ResultOf<'support.diagnostics'>['items'][number];

export type Selection = { projectId: string; threadId: string | null } | null;

export type ProjectChange = Omit<ParamsOf<'project.update'>, 'projectId' | 'version'>;
/** 別の AI で続けるときに選ぶモデルと深さ。モデルの空は「AI の既定」 */
export type HandoffChoice = Pick<ParamsOf<'thread.handoff'>, 'model' | 'reasoningEffort'>;
/** 新しい会話の始め方。省くとプロジェクトの設定 */
export type ThreadStart = Omit<ParamsOf<'thread.create'>, 'projectId'>;

/** 殻から受け取る起動の情報（Phase 1b か、開いているサービス、入口の印） */
export interface Launch {
  phase1b: boolean;
  /** 運営が開けたサービス（D-53）。閉じたサービスは使い方・設定・今日に出さない */
  services: readonly ServiceId[];
  /** 開いているサービスの、作業空間で開いてよいオリジン（会話のリンク、D-70③） */
  origins: Partial<Record<ServiceId, string>>;
  /** 運営が Phase 2 を開けたか（D-56）。閉じているあいだは Phase 2 の入口をどこにも出さない */
  phase2: boolean;
  entry: Entry;
}

/** RE:IT アカウントと AI への許可（Phase 1b、FR-13・54）。Phase 1b の前は読まない */
export interface AccountView {
  state: AccountState | null;
  grants: GrantsState | null;
  /** SHISHOAI 本体とサービスの接続（D-58②）。つないでいないサービスは利用状態を読めない */
  links: ServiceLinksState | null;
  /** サービスごとの利用状態（始めたか）。読めなければ前の写し */
  services: Partial<Record<ServiceId, ServiceSnapshot | null>>;
  /** ブラウザでログイン中（MSG-I-019） */
  signingIn: boolean;
  /** ブラウザでの許可を待っている確認コード（サービスごと） */
  codes: Partial<Record<ServiceId, string>>;
  /** 最後に確かめたとき、つながらなかったサービス（MSG-E-031） */
  unreachable: Partial<Record<ServiceId, boolean>>;
}

export interface AppState {
  connection: ConnectionState;
  launch: Launch;
  account: AccountView;
  loaded: boolean;
  ais: readonly AiConnection[];
  presets: readonly Preset[];
  settings: Settings | null;
  models: Partial<Record<ProviderId, ModelList>>;
  projects: readonly ProjectListItem[];
  selection: Selection;
  events: readonly ThreadEvent[];
  /** 待っている許可だけ */
  approvals: readonly Approval[];
  /** 選んでいる会話の作業フォルダ。Git が無い・管理外なら null */
  git: GitStatus | null;
  changes: Changes;
  /** 入れた Skills（FR-56） */
  skills: readonly InstalledSkill[];
  /** 届いた Skills（FR-17・FR-57）。ログインしていなければ空 */
  skillOffers: SkillOffersState;
  /** 運営として配る（D-54）。ふつうの利用者は enabled が false */
  operator: OperatorState | null;
  /** 同梱のスキン（FR-42） */
  skins: readonly SkinOption[];
  /** 取り下げで既定に戻したスキンの名前。1度だけ知らせる（MSG-I-010） */
  withdrawnSkin: string | null;
  today: TodayView;
  compare: CompareView | null;
  /** 今の版（設定と問い合わせに出す） */
  appVersion: string;
  /** 起動時に見つけた新しい版（MSG-I-008）。閉じたら null */
  update: UpdateInfo | null;
  notice: string;
  /** 開いたフォルダの Git の設定を信頼するかを聞いている（D-43）。items は見つかった項目の名前 */
  gitTrust: { projectId: string; threadId: string | null; items: string; fingerprint: string; retry: () => Promise<unknown>; done: (ok: boolean) => void } | null;
  /** 選んでいる会話の利用量の目安（FR-34、Phase 2）。API キー方式でなければ null */
  usage: UsageEstimate | null;
  /** 送る前の文（DM-25、D-70①）。会話ごと、新しい会話はプロジェクトごと。鍵は draftKey */
  drafts: Readonly<Record<string, string>>;
  /** 前回の依頼を入れた新しい会話（D-70②）。直すところの案内と、選べる前回のファイルを出す */
  reuse: { projectId: string; files: readonly string[] } | null;
  /** 目的から始まる初回体験の記録（FR-59、D-69）。読む前は null */
  firstRun: FirstRun | null;
  /** 公式のサインインの窓を開いて、終わるのを待っている AI。使えるようになったら null */
  signinOpened: ProviderId | null;
  /** 作業空間の横で AI と話す窓（D-71）。まだ開いていなければ null */
  panel: PanelView | null;
}

/** 2つの AI で比べる（SC-16） */
export interface CompareView {
  projectId: string;
  prompt: string;
  /** 始める前・始められなかったときは null */
  run: CompareRun | null;
  /** Git の管理外でファイルを変える依頼を比べようとした（MSG-E-018） */
  notGit: boolean;
  /** 採ったあと「元に戻す」で戻した */
  reverted: boolean;
  /** 違いを言葉でまとめている途中 */
  summarizing?: boolean;
}

/** 今日の段取り（SC-15） */
export interface TodayView {
  /** null は読込中 */
  plan: TodayPlan | null;
  /** 選んだカードが片づいて戻ってきた（判子を押す） */
  stamped: boolean;
}

export interface Changes {
  /** null は会話全体 */
  turnNo: number | null;
  /** 記録のある依頼 */
  turns: readonly number[];
  /** null は読込中 */
  files: readonly FileChange[] | null;
}
/** 書きかけの鍵。会話が無ければ、そのプロジェクトの新しい会話の欄 */
export function draftKey(projectId: string, threadId: string | null): string {
  return threadId ? `t:${threadId}` : `p:${projectId}`;
}
/** 横の窓で、まだ一度も話していないうちの書きかけの鍵 */
function panelDraftKey(service: PanelService): string {
  return `w:${service}`;
}
/** 書きかけを残す先 */
type DraftPlace = { projectId: string; threadId: string | null } | { service: PanelService };
/** 1つの依頼の長さの上限（API-THR-02 と同じ） */
const DRAFT_MAX = 20_000;
/** 書きかけを残すまで待つ時間 */
const DRAFT_MS = 250;
const NO_CHANGES: Changes = { turnNo: null, turns: [], files: null };
/** 続けて届く知らせをまとめて、1度だけ読み直す */
const REFRESH_MS = 300;
/** 返事の途中 */
const ACTIVE: ReadonlySet<string> = new Set(['running', 'awaiting_approval']);
/** 会話の記録を画面に渡す間隔。1コマ分 */
const FRAME_MS = 16;
const WORK_EVENTS: ReadonlySet<string> = new Set(['diff', 'status', 'stop', 'error', 'git_op']);

/** 米ドルの目安。分からなければ「—」 */
export function usd(value: number | null): string {
  if (value === null) return '—';
  return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function errorText(error: unknown, params: Record<string, string> = {}): string {
  const failure = AppError.from(error);
  const id = ERRORS[failure.code].messageId;
  // 理由（英字の目印）は、文言ファイルの訳に置き換えて {理由} に入れる。知らない目印・理由なしでも、失敗の知らせそのものは必ず出す
  const reason = failure.params?.['reason'];
  const why: Record<string, string> =
    reason && hasText(`reason.${reason}`) ? { 理由: t(`reason.${reason}`) } : params['理由'] || failure.params?.['理由'] ? {} : { 理由: t('reason.ai_unknown') };
  if (!id) return t('error.other');
  const text = t(id, { 'AI 名': 'AI', サービス名: failure.params?.['service'] ?? t('error.service'), ...params, ...failure.params, ...why });
  // 裏側の問題は、ログと突き合わせられるように問い合わせ番号を添える（MSG-E-007）
  return id === 'MSG-E-007' && failure.requestId ? `${text}${t('error.requestId', { requestId: failure.requestId })}` : text;
}

/** はじめる（SC-01、D-69）のどの段にいるか。終わった・飛ばした・まだ読めていないなら null */
export function stageOf(state: Pick<AppState, 'firstRun' | 'projects'>): FirstRunStage | null {
  const { firstRun } = state;
  const thread = firstRun?.threadId ? state.projects.flatMap((p) => p.threads).find((x) => x.id === firstRun.threadId) : undefined;
  return firstRunStage(firstRun, thread?.status ?? null);
}

/**
 * はじめるの途中で、こちらから続きに誘ってよいか。もうプロジェクトがある人には、何も書いていないうちは誘わない
 * （前からの利用者が「やりたいことから始める」を開いて閉じただけで、起動の画面を変えない。AT-092）
 */
export function firstRunUnfinished(state: Pick<AppState, 'firstRun' | 'projects'>): boolean {
  const stage = stageOf(state);
  return stage !== null && !(stage === 'purpose' && state.projects.length > 0 && !state.firstRun!.goal.trim());
}

/** 「あとで」で閉じた、書きかけのやりたいことがあるか */
export function firstRunKept(state: Pick<AppState, 'firstRun'>): boolean {
  return state.firstRun?.step === 'skipped' && state.firstRun.goal.trim() !== '';
}

/** 会話のリンクを開けるサービス：開いていて、本人が出しているものだけ（FR-16、D-70③） */
export function linkServices(state: Pick<AppState, 'launch' | 'settings'>): ServiceLink[] {
  return shownModes(state).flatMap((mode) => {
    const origin = mode === 'shishoai' ? undefined : state.launch.origins[mode];
    return mode !== 'shishoai' && origin ? [{ service: mode, name: SERVICE_DEFINITIONS[mode].name, origin }] : [];
  });
}

export type AiStep =
  | { kind: 'checking' }
  | { kind: 'start'; usable: readonly AiConnection[] }
  | { kind: 'choose' }
  | { kind: 'fix'; provider: ProviderId; fix: NonNullable<AiConnection['fix']> }
  | { kind: 'none' };
/**
 * AI の接続で、次にすることを1つ決める（D-69④、H-02）。使える AI が1つでもあれば「始める」で、もう1つの AI の導入・更新・サインインは任意。
 * どれも使えないときだけ、近いもの（入っている AI）から直す
 */
export function nextAiStep(ais: readonly AiConnection[]): AiStep {
  const usable = ais.filter((a) => a.usable);
  if (usable.length > 0) return { kind: 'start', usable };
  if (ais.some((a) => !a.checkedAt)) return { kind: 'checking' };
  const broken = ais.filter((a) => a.fix);
  const near = broken.find((a) => a.fix!.action !== 'install') ?? (broken.length === 1 ? broken[0] : undefined);
  // どれも入っていないときは、並び順で決めずに、契約に合うほうを本人が選ぶ
  if (!near && broken.length > 1) return { kind: 'choose' };
  return near?.fix ? { kind: 'fix', provider: near.provider, fix: near.fix } : { kind: 'none' };
}

/** 選べる使い方：普段使いと、開いているサービス（D-53）。USAGE_MODES の順 */
export function availableModes(launch: Launch): readonly UsageMode[] {
  return USAGE_MODES.filter((mode) => mode === 'shishoai' || (launch.services as readonly string[]).includes(mode));
}

/** 出す使い方（FR-40・41）。Phase 1b の前は普段使いだけ。閉じたサービスは選んであっても出さない */
export function shownModes(state: Pick<AppState, 'launch' | 'settings'>): readonly UsageMode[] {
  if (!state.launch.phase1b || !state.settings) return ['shishoai'];
  const available = availableModes(state.launch);
  const modes = state.settings.usage.modes.filter((mode) => available.includes(mode));
  return modes.length > 0 ? modes : ['shishoai'];
}

/**
 * ログインしていない人が、作業空間を使えるまでにブラウザで確かめる回数（SH-06、D-69⑦）。
 * RE:IT アカウントのログイン1回 ＋ その作業空間のサービスの「つなぐ」（まだなら）＋ 作業空間の画面のログイン1回。
 * 選んでいないサービスはつながないので数えない。設定から始めるときはログインの1回だけ
 */
export function tripsFor(state: Pick<AppState, 'account'>, workspace?: ServiceId): number {
  if (!workspace) return 1;
  return state.account.links?.linked.includes(workspace) ? 2 : 3;
}

/**
 * Phase 2 の機能を出すか（D-56）。運営が開けていて、その機能が使うサービスがすべて開いているときだけ。
 * needs を省いた機能（週のふりかえり・利用量の目安・Skills をつくる）は、サービスが閉じていても出す
 */
export function phase2Shown(launch: Pick<Launch, 'phase2' | 'services'>, needs: readonly ServiceId[] = []): boolean {
  return launch.phase2 && needs.every((id) => launch.services.includes(id));
}

export class AppStore {
  readonly #listeners = new Set<() => void>();
  #rpc!: RpcClient;
  terminals!: TerminalClient;
  #refreshing: ReturnType<typeof setTimeout> | undefined;
  /** 今日の段取りで選んだカード。戻ったときに片づいたかを見る */
  #pick: { kind: TodayKind; key: string; logId: string } | null = null;
  /** 上限の80%を知らせた AI（起動ごとに1回） */
  readonly #usageWarned = new Set<ProviderId>();
  #todayActive = false;
  #reading = false;
  /** 届いて、まだ画面に渡していない会話の記録 */
  #incoming: ThreadEvent[] = [];
  #incomingTimer: ReturnType<typeof setTimeout> | undefined;
  #updateChecked = false;
  /** 「新しい Skills が届きました」を知らせ終えたもの（同じものを何度も知らせない） */
  readonly #announcedOffers = new Set<string>();
  #todayTimer: ReturnType<typeof setTimeout> | undefined;
  /** 本人の目が離れているときの OS の通知（F-APV-04）。殻が無い試験では使わない */
  #attention: Attention | null = null;
  #state: AppState = {
    connection: 'connecting', launch: { phase1b: false, services: [], origins: {}, phase2: false, entry: 'unknown' }, account: { state: null, grants: null, links: null, services: {}, signingIn: false, codes: {}, unreachable: {} }, loaded: false, ais: [], presets: [], settings: null, models: {}, projects: [], selection: null, events: [], approvals: [], git: null, changes: NO_CHANGES, skills: [], skillOffers: { offers: [], checkedAt: null }, operator: null, skins: [], withdrawnSkin: null, today: { plan: null, stamped: false }, compare: null, appVersion: '', update: null, notice: '', gitTrust: null, usage: null, drafts: {}, reuse: null, firstRun: null, signinOpened: null, panel: null,
  };

  readonly panel = new PanelStore({ rpc: () => this.#rpc, set: (panel) => this.#setPanel(panel), follow: () => this.#follow(), busy: () => !!this.#state.panel?.sending || ACTIVE.has(this.thread(this.panel.threadId)?.status ?? 'idle'), typing: () => this.panelDraft.trim() !== '' });
  #onNews: (news: PanelNews) => void = () => {};
  /** 横の窓の AI がしたことを、右の画面に伝える先（殻の tellService） */
  usePanelNews(tell: (news: PanelNews) => void): void {
    this.#onNews = tell;
  }
  /** 窓から送る。会話が無ければ始める。送れたら書きかけを消し、送れなければ残す */
  sendPanel(text: string): Promise<void> {
    return this.panel.sending(text, () => this.#sendPanel(text));
  }
  /** 押すだけの答えを送る（D-76③）。書きかけの文はそのまま残す */
  answerPanel(text: string): Promise<void> {
    return this.panel.sending(text, async () => {
      const threadId = await this.panel.thread();
      await this.panel.beforeSend();
      await this.#rpc.call('thread.send', { threadId, text });
    });
  }
  async #sendPanel(text: string): Promise<void> {
    const kept = this.panelDraft;
    const threadId = await this.panel.thread();
    const projectId = this.#state.panel!.info!.projectId!;
    if (kept.trim() === text.trim() && !this.draft(projectId, threadId)) this.writeDraft(projectId, threadId, text);
    await this.panel.beforeSend();
    await this.#rpc.call('thread.send', { threadId, text });
    // 送っている間に書き足した文は残す
    if (this.draft(projectId, threadId) === text) this.clearDraft(projectId, threadId);
    this.clearDraft(projectId, null);
  }
  /** 一度も話していないうちは、しまうプロジェクトがまだ無いので、サービスごとの欄に持つ */
  get panelDraft(): string {
    const { service, info } = this.#state.panel ?? {};
    if (info?.projectId) return this.draft(info.projectId, info.threadId);
    return (service && this.#state.drafts[panelDraftKey(service)]) || '';
  }
  writePanelDraft(text: string): void {
    const { service, info } = this.#state.panel ?? {};
    if (info?.projectId) this.writeDraft(info.projectId, info.threadId, text);
    else if (service) this.#keep(panelDraftKey(service), { service }, text);
  }
  #setPanel(panel: PanelView): void {
    const before = this.#state.panel;
    this.#set({ panel });
    // 送った文が会話に載ったら、応答を待たずに欄を空ける（待つ間に閉じると、送った文が書きかけとして残るため）。送れなかったときは載らない
    const sent = !panel.sending && panel.events.length > (before?.events.length ?? 0) ? before?.sending : null;
    if (sent && this.panelDraft === sent.text) this.writePanelDraft('');
    // 話し始めてプロジェクトができたら、それまでの書きかけを窓の会話の欄に移す
    const { service, info } = panel;
    const waiting = this.#state.drafts[panelDraftKey(service)];
    if (!waiting || !info?.projectId) return;
    this.addDraft(info.projectId, info.threadId, waiting);
    if (this.draft(info.projectId, info.threadId).includes(waiting)) this.#keep(panelDraftKey(service), { service }, '');
  }
  /** 窓を見ている間に届いた返事は、読んだことにする */
  #readPanel(thread: Thread): void {
    if (thread.unread && thread.id === this.panel.threadId && this.#state.panel?.info?.isOpen && this.#panelShown) void this.#rpc.call('thread.open', { threadId: thread.id, limit: 1 }).catch(() => {});
  }
  #panelShown = false;
  setPanelShown(shown: boolean): void {
    this.#panelShown = shown;
    const thread = shown && this.thread(this.panel.threadId);
    if (thread) this.#readPanel(thread);
  }

  get state(): AppState {
    return this.#state;
  }
  /** OS の通知を使う。notify と watching は殻（preload）のもの */
  watchAttention({ notify, watching }: Pick<AttentionDeps, 'notify' | 'watching'>): void {
    this.#attention = new Attention({
      notify,
      toast: (text) => this.notify(text),
      watching,
      aiName: (provider) => this.aiName(provider),
    });
  }
  attach(rpc: RpcClient): void {
    this.#rpc = rpc;
    this.terminals = new TerminalClient(rpc);
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #set(patch: Partial<AppState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  thread(id: string | null | undefined): Thread | undefined {
    return this.#state.projects.flatMap((p) => p.threads).find((x) => x.id === id);
  }
  aiName(provider?: string): string {
    return this.#state.ais.find((a) => a.provider === provider)?.label ?? 'AI';
  }

  /** 殻から受け取った起動の情報。つなぐたびに受け取る */
  setLaunch(launch: Launch): void {
    const same = launch.phase1b === this.#state.launch.phase1b && launch.phase2 === this.#state.launch.phase2 && launch.entry === this.#state.launch.entry && launch.services.join() === this.#state.launch.services.join();
    if (!same) this.#set({ launch });
  }

  setConnection(connection: ConnectionState): void {
    this.#set({ connection });
    if (connection !== 'ready') this.terminals.lost();
    if (connection === 'ready') void this.run(() => this.#reload());
  }

  /** つないだとき・つなぎ直したときに、抜けた分を読む。 */
  async #reload(): Promise<void> {
    this.#set({ approvals: [] });
    this.#attention?.reset();
    await this.#follow();
    const { items: ais } = await this.#rpc.call('ai.status', {});
    // すぐ入れる。この後に届く「ai」の知らせを取りこぼさないため
    this.#set({ ais });
    const { items: presets } = await this.#rpc.call('presets.list', {});
    let { settings } = await this.#rpc.call('settings.get', {});
    // 入口の印で初回の使い方を決める（2.4.10）。決まっていれば何もしない
    if (this.#state.launch.phase1b) {
      // 閉じたサービスの入口なら、分からないときと同じく選んでもらう（SC-14、D-53）
      const { entry } = this.#state.launch;
      ({ settings } = await this.#rpc.call('usage.init', { entry: (availableModes(this.#state.launch) as readonly string[]).includes(entry) ? entry : 'unknown' }));
      this.#setAccount({ state: await this.#rpc.call('account.status', {}), grants: await this.#rpc.call('account.grants', {}), links: await this.#rpc.call('service.links', {}) });
      this.#offersChanged(await this.#rpc.call('skills.offers', {}));
    }
    const { items: skills } = await this.#rpc.call('skills.list', {});
    const { items: skins, withdrawn } = await this.#rpc.call('skins.list', {});
    const operator = await this.#rpc.call('operator.state', {});
    this.#set({ presets, settings, skills, skins, withdrawnSkin: withdrawn, operator });
    for (const { provider } of ais) void this.#loadModels(provider);
    const projects: ProjectListItem[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: ProjectListItem[]; nextCursor: string | null } = await this.#rpc.call('project.list', cursor ? { cursor } : {});
      projects.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    const { run: firstRun } = await this.#rpc.call('firstRun.get', {});
    const { items: kept, panels } = await this.#rpc.call('draft.list', {});
    // まだ残せていない書きかけは、手元のほうが新しい
    const drafts = Object.fromEntries([...kept.map((d) => [draftKey(d.projectId, d.threadId), d.text]), ...panels.map((d) => [panelDraftKey(d.service), d.text])]) as Record<string, string>;
    for (const key of this.#unsaved.keys()) drafts[key] = this.#state.drafts[key] ?? '';
    this.#set({ projects, firstRun, drafts, loaded: true });
    void this.keepDrafts();
    if (!this.#updateChecked) {
      this.#updateChecked = true;
      void this.#checkUpdate();
    }
    // つながり直したときも、今日の段取りを開いていれば読み直す
    if (this.#todayActive) void this.run(() => this.loadToday());
    void this.panel.reload().catch(() => {});
    const first = projects[0];
    if (!this.#state.selection && first) await this.select(first.id, first.threads[0]?.id ?? null);
    else this.refreshWork();
  }

  /** 起動時に1度だけ。つながらなくても何も出さない */
  async #checkUpdate(): Promise<void> {
    const result = await this.#rpc.call('app.checkUpdate', {}).catch(() => null);
    if (result) this.#set({ appVersion: result.current, update: result.update });
  }
  /** 「あとで」。この起動の間は出さず、次の起動でまた出す（急ぎの版は覚えない） */
  async laterUpdate(): Promise<void> {
    const update = this.#state.update;
    this.#set({ update: null });
    if (update && !update.critical) await this.#rpc.call('app.dismissUpdate', { version: update.version });
  }
  closeUpdate(): void {
    this.#set({ update: null });
  }
  async #loadModels(provider: ProviderId): Promise<void> {
    const list = await this.#rpc.call('models.list', { provider }).catch(() => null);
    if (list) this.#set({ models: { ...this.#state.models, [provider]: list } });
  }
  /** 知っていれば入れ替え、無ければ足す */
  #putProject(project: Project): void {
    const { projects } = this.#state;
    const known = projects.some((p) => p.id === project.id);
    this.#set({ projects: known ? projects.map((p) => (p.id === project.id ? { ...p, ...project } : p)) : [...projects, { ...project, threads: [] }] });
  }
  #remove(projectId: string, threadId: string | null): void {
    const { projects, selection, approvals } = this.#state;
    const gone = projects.find((p) => p.id === projectId)?.threads.filter((x) => !threadId || x.id === threadId).map((x) => x.id) ?? [];
    const rest = threadId
      ? projects.map((p) => (p.id === projectId ? { ...p, threads: p.threads.filter((x) => x.id !== threadId) } : p))
      : projects.filter((p) => p.id !== projectId);
    // 消した会話・プロジェクトの書きかけは、残し直さない
    const dropped = new Set([...gone.map((id) => draftKey(projectId, id)), ...(threadId ? [] : [draftKey(projectId, null)])]);
    for (const key of dropped) this.#unsaved.delete(key);
    const drafts = Object.fromEntries(Object.entries(this.#state.drafts).filter(([key]) => !dropped.has(key)));
    this.#set({ projects: rest, drafts, approvals: approvals.filter((a) => !gone.includes(a.threadId)) });
    // 初回の作業の会話・プロジェクトを消したら、書いた依頼から始め直せるように読み直す
    const run = this.#state.firstRun;
    if (run?.step === 'started' && (run.projectId === projectId || gone.includes(run.threadId ?? ''))) void this.run(() => this.loadFirstRun());
    if (selection?.projectId !== projectId || (threadId && selection.threadId !== threadId)) return;
    const next = threadId ? rest.find((p) => p.id === projectId) : rest[0];
    if (next) void this.run(() => this.select(next.id, next.threads[0]?.id ?? null));
    else this.#set({ selection: null, events: [], git: null, changes: NO_CHANGES });
  }

  /** 届いた会話の記録を、まとめて画面に渡す。1件ずつ渡すと、長い会話を開くたびに件数だけ描き直してしまう */
  #takeIncoming(): void {
    const incoming = this.#incoming;
    this.#dropIncoming();
    const { selection, events } = this.#state;
    let last = events.at(-1)?.seq ?? 0;
    const fresh: ThreadEvent[] = [];
    for (const data of incoming) {
      // 会話を切り替えた直後に届く前の会話の分と、重なりを捨てる
      if (data.threadId !== selection?.threadId || data.seq <= last) continue;
      last = data.seq;
      fresh.push(data);
    }
    if (fresh.length === 0) return;
    this.#set({ events: [...events, ...fresh] });
    if (fresh.some((e) => WORK_EVENTS.has(e.kind))) this.refreshWork();
  }
  #dropIncoming(): void {
    clearTimeout(this.#incomingTimer);
    this.#incomingTimer = undefined;
    this.#incoming = [];
  }

  #follow(): Promise<unknown> {
    this.#takeIncoming();
    const threadId = this.#state.selection?.threadId;
    const beside = this.panel.threadId;
    const last = this.#state.events.at(-1)?.seq ?? 0;
    // 番号は会話ごとなので、小さいほうから届けてもらい、重なりは受け取る側が捨てる
    const lastSeq = !beside ? last : !threadId ? this.panel.lastSeq : Math.min(last, this.panel.lastSeq);
    return this.#rpc.call('events.subscribe', { threadIds: [...new Set([threadId, beside].filter((id) => typeof id === 'string'))], lastSeq });
  }

  receive(event: PushEvent): void {
    const { selection, approvals, projects } = this.#state;
    if (event.type === 'threadEvent') {
      this.panel.receive(event.data);
      this.#incoming.push(event.data);
      this.#incomingTimer ??= setTimeout(() => this.#takeIncoming(), FRAME_MS);
    } else if (event.type === 'approval') {
      this.#attention?.approval(event.data);
      this.#todayChanged();
      const rest = approvals.filter((a) => a.id !== event.data.id);
      this.#set({ approvals: event.data.status === 'pending' ? [...rest, event.data] : rest });
    } else if (event.type === 'ai') {
      this.#set({ ais: this.#state.ais.map((a) => (a.provider === event.data.provider ? event.data : a)), ...(event.data.usable && event.data.provider === this.#state.signinOpened && { signinOpened: null }) });
      void this.panel.reload().catch(() => {});
    } else if (event.type === 'models') {
      void this.#loadModels(event.data.provider);
    } else if (event.type === 'project') {
      this.#putProject(event.data);
    } else if (event.type === 'removed') {
      this.#remove(event.data.projectId, event.data.threadId);
      void this.panel.reload().catch(() => {});
    } else if (event.type === 'terminal' || event.type === 'terminalExit') {
      this.terminals.receive(event);
    } else if (event.type === 'account') {
      const wasSigningIn = this.#state.account.signingIn;
      const justSignedIn = wasSigningIn && event.data.status === 'logged_in';
      this.#setAccount({ state: event.data, signingIn: false });
      void this.panel.reload().catch(() => {});
      // ログインが切れた・外れたら、作業空間へ続ける予定も捨てる（次のログインで別の行き先に飛ばない）。
      // ログインの途中に届いた知らせ（前の試みの取り消し）では捨てない
      if (event.data.status !== 'logged_in' && !wasSigningIn) this.#continueTo = this.#linkAfterLogin = null;
      if (event.data.status === 'logged_in') void this.run(() => this.loadServices());
      // 作業空間から始めたログインなら、そのままブラウザでそのサービスとつなぐ画面を出す（D-58②。本人は「つなぐ」を1回押す）
      if (justSignedIn) void this.run(() => this.#linkChosen());
      return;
    } else if (event.type === 'serviceLinks') {
      const before = new Set(this.#state.account.links?.linked);
      this.#setAccount({ links: event.data });
      void this.panel.reload().catch(() => {});
      // 新しくつながった・切れたサービスがあれば、利用状態を読み直す
      const changed = event.data.linked.length !== before.size || event.data.linked.some((s) => !before.has(s));
      if (changed && this.#state.account.state?.status === 'logged_in') void this.run(() => this.loadServices());
      // 作業空間から始めた人は、つながったらそのままその作業空間の画面のログインへ（計画 C の第1段）
      const next = this.#continueTo;
      if (next && !before.has(next) && event.data.linked.includes(next)) {
        this.#continueTo = null;
        this.#openWorkspace(next);
      } else if (next && event.data.failed.some((f) => f.service === next)) {
        // つなぐのに失敗した（取り消した・時間切れ）。続ける予定は捨て、失敗はそのサービスの帯に出る
        this.#continueTo = null;
      }
      return;
    } else if (event.type === 'skillOffers') {
      this.#offersChanged(event.data);
      return;
    } else if (event.type === 'grants') {
      const codes = Object.fromEntries(Object.entries(this.#state.account.codes).filter(([service]) => event.data.pending.includes(service as ServiceId)));
      const before = new Set(this.#state.account.grants?.items.map((g) => g.service));
      this.#setAccount({ grants: event.data, codes });
      // 新しくつながったサービスを知らせる（MSG-I-030）
      for (const grant of event.data.items.filter((g) => !before.has(g.service))) {
        this.notify(t('MSG-I-030', { 'AI 名': grant.providers.map((p) => this.aiName(p)).join('・'), サービス名: SERVICE_DEFINITIONS[grant.service].name }));
      }
      return;
    } else if (event.type === 'panelScreen' || event.type === 'panelDraft') {
      if (event.type === 'panelScreen') this.panel.moved();
      this.#onNews(event);
      return;
    } else {
      const { data } = event;
      this.#attention?.thread(this.thread(data.id), data);
      this.#todayChanged();
      if (data.compareRunId && data.compareRunId === this.#state.compare?.run?.id) this.#compareChanged();
      this.#set({
        projects: projects.map((p) => {
          if (p.id !== data.projectId) return p;
          const known = p.threads.some((x) => x.id === data.id);
          return { ...p, threads: known ? p.threads.map((x) => (x.id === data.id ? data : x)) : [data, ...p.threads] };
        }),
      });
      this.#readPanel(data);
      if (data.id === this.panel.threadId && !ACTIVE.has(data.status)) void this.run(() => this.panel.idle());
      if (data.id === selection?.threadId) void this.run(() => this.#readSelected());
    }
  }

  /** 同じ依頼を2つの AI に頼む。Git の管理外なら、読むだけで比べる道を出す */
  async startCompare(prompt: string, mode: CompareMode = 'write'): Promise<void> {
    const projectId = this.#state.selection?.projectId ?? this.#state.compare?.projectId;
    if (!projectId) return;
    this.#set({ compare: { projectId, prompt, run: null, notGit: false, reverted: false } });
    try {
      const { compare } = await this.#rpc.call('compare.start', { projectId, prompt, mode });
      await this.#rpc.call('events.subscribe', { threadIds: [...compare.sides.map((s) => s.threadId), ...(this.panel.threadId ? [this.panel.threadId] : [])] });
      this.#set({ compare: { ...this.#state.compare!, run: compare } });
      // 頼めたら書きかけを消す。比べられなかったときは、戻ったときのために残す（D-70①）
      if (this.draft(projectId, null) === prompt) this.clearDraft(projectId, null);
      // 速い AI は、ここまでの間に終わっていることがある。その知らせは run を覚える前に届いて捨てられるので、一度読み直す
      this.#compareChanged();
    } catch (error) {
      if (AppError.from(error).code !== 'ERR-108') throw error;
      this.#set({ compare: { ...this.#state.compare!, notGit: true } });
    }
  }
  async adoptCompare(threadId: string): Promise<void> {
    const run = this.#state.compare?.run;
    if (!run) return;
    const { compare } = await this.#rpc.call('compare.adopt', { compareId: run.id, version: run.version, threadId });
    this.#set({ compare: { ...this.#state.compare!, run: compare, reverted: false } });
  }
  /** 選んだ AI に「両方の良いところを合わせて」と続けて頼む（EV-05） */
  async mergeCompare(threadId: string): Promise<void> {
    const run = this.#state.compare?.run;
    if (!run) return;
    const { compare } = await this.#rpc.call('compare.merge', { compareId: run.id, threadId });
    this.#set({ compare: { ...this.#state.compare!, run: compare, reverted: false } });
  }
  /** 押したときだけ AI にまとめを頼む（EV-06）。待ちきれなくても、Runtime は続けるので後で読み直す */
  async summarizeCompare(): Promise<void> {
    const run = this.#state.compare?.run;
    if (!run || this.#state.compare?.summarizing) return;
    this.#set({ compare: { ...this.#state.compare!, summarizing: true } });
    try {
      const { summary } = await this.#rpc.call('compare.summarize', { compareId: run.id });
      const now = this.#state.compare;
      if (now?.run?.id === run.id) this.#set({ compare: { ...now, run: { ...now.run, summary } } });
    } finally {
      const now = this.#state.compare;
      if (now) this.#set({ compare: { ...now, summarizing: false } });
      this.#compareChanged();
    }
  }
  async revertCompare(): Promise<void> {
    const run = this.#state.compare?.run;
    if (!run) return;
    const { compare } = await this.#rpc.call('compare.revert', { compareId: run.id, version: run.version });
    this.#set({ compare: { ...this.#state.compare!, run: compare, reverted: true } });
  }
  #compareTimer: ReturnType<typeof setTimeout> | undefined;
  #compareChanged(): void {
    clearTimeout(this.#compareTimer);
    this.#compareTimer = setTimeout(() => void this.run(() => this.#loadCompare()), REFRESH_MS);
  }
  async #loadCompare(): Promise<void> {
    const run = this.#state.compare?.run;
    if (!run || run.status === 'adopted' || run.status === 'reverted') return;
    const { compare } = await this.#rpc.call('compare.get', { compareId: run.id });
    if (this.#state.compare?.run?.id === compare.id) this.#set({ compare: { ...this.#state.compare, run: compare } });
  }

  /** 今日の段取りを開いている間だけ、会話の変化で読み直す */
  setTodayActive(active: boolean): void {
    this.#todayActive = active;
    if (!active) clearTimeout(this.#todayTimer);
    else if (this.#state.loaded) void this.run(() => this.loadToday());
  }
  #todayChanged(): void {
    if (!this.#todayActive) return;
    clearTimeout(this.#todayTimer);
    this.#todayTimer = setTimeout(() => void this.run(() => this.loadToday()), REFRESH_MS);
  }
  async loadToday(): Promise<void> {
    // 出しているサービスの今日も集める（Phase 1b、約束3）
    const services = shownModes(this.#state).filter((mode): mode is ServiceId => mode !== 'shishoai');
    let plan = await this.#rpc.call('today.get', { services });
    const pick = this.#pick;
    let { stamped } = this.#state.today;
    if (pick && !plan.cards.some((c) => todayCardKey(c) === pick.key)) {
      this.#pick = null;
      await this.#rpc.call('today.record', { logId: pick.logId, completed: true });
      plan = await this.#rpc.call('today.get', { services });
      stamped = true;
    }
    this.#set({ today: { plan, stamped } });
  }
  /** カードを押したことを残す（種類と順番だけ、SR-17） */
  async recordToday(card: TodayCard, order: number): Promise<string> {
    const cards = this.#state.today.plan?.cards.map((c) => c.kind) ?? [];
    return (await this.#rpc.call('today.record', { cards: cards.slice(0, 10), selectedKind: card.kind, selectedOrder: Math.min(order, 9) })).logId;
  }
  /** 会話のカードを押した：選んだことを残して、その会話を開く。片づいたら印を押す */
  async pickToday(card: ThreadTodayCard, order: number): Promise<void> {
    const logId = await this.recordToday(card, order);
    this.#pick = { kind: card.kind, key: todayCardKey(card), logId };
    this.#set({ today: { ...this.#state.today, stamped: false } });
    await this.select(card.projectId, card.threadId);
  }

  async select(projectId: string, threadId: string | null): Promise<void> {
    const now = this.#state.selection;
    if (now?.projectId === projectId && now.threadId === threadId) return;
    this.#dropIncoming();
    this.#set({ selection: { projectId, threadId }, events: [], git: null, changes: NO_CHANGES });
    await this.#follow();
    this.refreshWork();
    await this.#readSelected();
  }
  /** ファイルや Git が変わったかもしれないときに呼ぶ。 */
  refreshWork(): void {
    clearTimeout(this.#refreshing);
    this.#refreshing = setTimeout(() => void Promise.all([this.#loadGit(), this.#loadChanges(), this.#loadUsage()]), REFRESH_MS);
  }
  /** 読んでいる間に会話を替えていたら、結果を捨てる */
  async #loadGit(): Promise<void> {
    const threadId = this.#state.selection?.threadId;
    if (!threadId || this.#state.connection !== 'ready') return;
    const { status } = await this.#rpc.call('git.status', { threadId }).catch(() => ({ status: null }));
    if (this.#state.selection?.threadId === threadId) this.#set({ git: status });
  }
  /** 利用量の目安（API-AI-07）。Phase 2 を開けていて、API キー方式のときだけ。上限の80%を超えたら、その AI について起動ごとに1回知らせる（AT-027） */
  async #loadUsage(): Promise<void> {
    const threadId = this.#state.selection?.threadId;
    if (!threadId || !this.#state.launch.phase2 || this.#state.connection !== 'ready') return this.#set({ usage: null });
    const found = await this.#rpc.call('usage.estimate', { threadId }).then((r) => r.estimate).catch(() => null);
    if (this.#state.selection?.threadId !== threadId) return;
    const usage = found?.apiKey ? found : null;
    this.#set({ usage });
    if (usage?.nearLimit && !this.#usageWarned.has(usage.provider)) {
      this.#usageWarned.add(usage.provider);
      this.notify(t('usage.near', { 'AI 名': this.aiName(usage.provider), 合計: usd(usage.month), 上限: usd(usage.limitUsd) }));
    }
  }
  /** 月の上限（米ドル）。null で外す */
  async setUsageLimit(provider: ProviderId, limitUsd: number | null): Promise<void> {
    await this.#rpc.call('usage.setLimit', { provider, ...(limitUsd !== null && { limitUsd }) });
    this.#usageWarned.delete(provider);
    // 上限は AI の一覧に入っているので読み直す
    this.#set({ ais: (await this.#rpc.call('ai.status', {})).items });
    await this.#loadUsage();
  }
  async #loadChanges(): Promise<void> {
    const threadId = this.#state.selection?.threadId;
    const { turnNo, turns } = this.#state.changes;
    if (!threadId || !this.thread(threadId)?.pane.changes || this.#state.connection !== 'ready') return;
    const found = await this.#rpc.call('changes.get', { threadId, ...(turnNo !== null && { turnNo }) }).catch(() => ({ files: [], turns }));
    if (this.#state.selection?.threadId === threadId && this.#state.changes.turnNo === turnNo) this.#set({ changes: { turnNo, ...found } });
  }
  async showChanges(turnNo: number | null): Promise<void> {
    this.#set({ changes: { ...this.#state.changes, turnNo, files: null } });
    await this.#loadChanges();
  }
  async setPane(threadId: string, change: Partial<Thread['pane']>): Promise<void> {
    await this.#rpc.call('thread.setPane', { threadId, ...change });
    if (change.changes) await this.#loadChanges();
  }
  async revert(threadId: string, turnNo: number): Promise<void> {
    const { files } = await this.#rpc.call('changes.revert', { threadId, turnNo });
    this.notify(files ? t('MSG-I-011', { 件数: files }) : t('changes.none'));
  }
  async openFile(threadId: string, path: string): Promise<void> {
    await this.#rpc.call('file.openInEditor', { threadId, path });
  }
  async switchBranch(threadId: string, name: string, create: boolean): Promise<void> {
    await this.#rpc.call('git.branch', { threadId, name, create });
  }
  /** 案が作れなくても、本人が書けばよいので知らせない */
  async suggestMessage(threadId: string): Promise<string> {
    return (await this.#rpc.call('git.suggestMessage', { threadId }).catch(() => ({ message: '' }))).message;
  }
  async commit(threadId: string, message: string): Promise<void> {
    const { commit } = await this.#rpc.call('git.commit', { threadId, message });
    this.notify(t('MSG-I-013', { 短いハッシュ: commit }));
  }
  async push(threadId: string, remote: string, branch: string): Promise<void> {
    await this.#rpc.call('git.push', { threadId, remote, branch });
    this.notify(t('git.pushed', { 送り先: remote, ブランチ: branch }));
  }
  /** 会話の画面を見せているか。ほかの画面を出している間は、選んでいる会話も「見た」ことにしない */
  setReading(reading: boolean): void {
    if (this.#reading === reading) return;
    this.#reading = reading;
    void this.run(() => this.#readSelected());
  }
  async #readSelected(): Promise<void> {
    const thread = this.thread(this.#state.selection?.threadId);
    if (this.#reading && thread?.unread) await this.#rpc.call('thread.open', { threadId: thread.id, limit: 1 });
  }

  async createProject(presetId: Preset['id'], folderPath: string, name: string): Promise<void> {
    const { project } = await this.#rpc.call('project.create', { presetId, folderPath, name });
    this.#putProject(project);
    await this.loadFirstRun();
    await this.select(project.id, null);
  }
  /** 新しい会話の入力欄に入れておく。送るのは本人（2.4.17、D-69②） */
  suggest(text: string): void {
    const { selection } = this.#state;
    if (selection) this.addDraft(selection.projectId, null, text);
  }

  // ── 送る前の文（DM-25、D-70①）
  /** まだ残せていない書きかけの、残す先 */
  readonly #unsaved = new Map<string, DraftPlace>();
  #draftTimer: ReturnType<typeof setTimeout> | undefined;
  #draftSaving: Promise<void> = Promise.resolve();
  draft(projectId: string, threadId: string | null): string {
    return this.#state.drafts[draftKey(projectId, threadId)] ?? '';
  }
  writeDraft(projectId: string, threadId: string | null, text: string): void {
    this.#keep(draftKey(projectId, threadId), { projectId, threadId }, text);
  }
  #keep(key: string, place: DraftPlace, text: string): void {
    this.#set({ drafts: { ...this.#state.drafts, [key]: text } });
    this.#unsaved.set(key, place);
    clearTimeout(this.#draftTimer);
    this.#draftTimer = setTimeout(() => void this.keepDrafts(), DRAFT_MS);
  }
  /** 書きかけがあれば、消さずに後ろへ足す。もう入っていれば何もしない */
  addDraft(projectId: string, threadId: string | null, text: string): void {
    const now = this.draft(projectId, threadId);
    if (now.includes(text)) return;
    const next = now.trim() ? `${now.trimEnd()}\n\n${text}` : text;
    if (next.length > DRAFT_MAX) return this.notify(t('draft.tooLong'));
    this.writeDraft(projectId, threadId, next);
  }
  readonly #keepers = new Set<() => Promise<unknown>>();
  /** 閉じる前に残すものがある画面が、残し方を登録する。戻り値で登録をやめる */
  keepOnLeave(keep: () => Promise<unknown>): () => void {
    this.#keepers.add(keep);
    return () => void this.#keepers.delete(keep);
  }
  /** 窓を閉じる・アプリを終える前に、書きかけをすべて残す。先に送っていた保存も終わるまで待つ */
  async keepAll(): Promise<void> {
    await Promise.allSettled([this.keepDrafts(), ...[...this.#keepers].map((keep) => keep())]);
    await Promise.allSettled([this.#saving, this.#draftSaving]);
  }
  /** 書きかけを PC の中に残す。つながっていなければ、つながったときに残し直す */
  keepDrafts(): Promise<void> {
    clearTimeout(this.#draftTimer);
    return (this.#draftSaving = this.#draftSaving.then(async () => {
      if (this.#state.connection !== 'ready') return;
      for (const [key, place] of [...this.#unsaved]) {
        const text = this.#state.drafts[key] ?? '';
        try {
          if ('service' in place) await this.#rpc.call('panel.keepDraft', { service: place.service, text });
          else await this.#rpc.call('draft.save', { projectId: place.projectId, ...(place.threadId && { threadId: place.threadId }), text });
        } catch (error) {
          // つながらない・返事が無いときは、次に残し直す。消した会話など、残せないものはあきらめる
          if (['ERR-010', 'ERR-013'].includes(AppError.from(error).code)) continue;
        }
        if ((this.#state.drafts[key] ?? '') === text) this.#unsaved.delete(key);
      }
    }));
  }
  /** 入力欄の文を送る。送れたら書きかけを消し、送れなければ残す */
  async sendDraft(text: string, start: ThreadStart = {}): Promise<void> {
    const { selection } = this.#state;
    if (!selection) return;
    const { projectId } = selection;
    let { threadId } = selection;
    await this.send(text, start, (created) => {
      // 会話を作ったあとに送れなくても、書いた文は作った会話の欄に残る
      threadId = created;
      this.writeDraft(projectId, created, text);
      this.clearDraft(projectId, null);
    });
    // 送っている間に書き足していたら、消さない
    if (this.draft(projectId, threadId) === text) this.writeDraft(projectId, threadId, '');
  }
  clearDraft(projectId: string, threadId: string | null): void {
    this.writeDraft(projectId, threadId, '');
    if (threadId === null && this.#state.reuse?.projectId === projectId) this.#set({ reuse: null });
  }
  /**
   * 前回の依頼をもとに頼む（D-70②、FR-60）。同じプロジェクトの新しい会話の欄に、最初の依頼の文を入れるだけ。
   * 会話を作るのも AI に頼むのも、本人が直して送ったとき。前回のファイルは名前を見せ、本人が選んだものだけを添える
   */
  async reuseRequest(threadId: string): Promise<void> {
    const thread = this.thread(threadId);
    if (!thread) return;
    const { text, files } = await this.#rpc.call('thread.reuse', { threadId });
    await this.select(thread.projectId, null);
    this.addDraft(thread.projectId, null, text);
    this.#set({ reuse: { projectId: thread.projectId, files } });
  }
  /** 本人が「この仕事は終わり」にする・取り消す（D-70⑥） */
  async setClosed(threadId: string, closed: boolean): Promise<void> {
    await this.#rpc.call('thread.setClosed', { threadId, closed });
    this.#todayChanged();
    this.notify(t(closed ? 'thread.closed' : 'thread.reopened'));
  }

  async loadFirstRun(): Promise<void> {
    this.#set({ firstRun: (await this.#rpc.call('firstRun.get', {})).run });
  }
  /** 書きかけを続けて残すので、前の保存が終わってから次を送る（版がずれない） */
  #saving: Promise<unknown> = Promise.resolve();
  saveFirstRun(change: Omit<ParamsOf<'firstRun.save'>, 'version'>): Promise<void> {
    return this.#firstRunCall(async (version) => (await this.#rpc.call('firstRun.save', { version, ...change })).run);
  }
  finishFirstRun(): Promise<void> {
    return this.#firstRunCall(async (version) => (await this.#rpc.call('firstRun.finish', { version })).run);
  }
  skipFirstRun(): Promise<void> {
    return this.#firstRunCall(async (version) => (await this.#rpc.call('firstRun.skip', { version })).run);
  }
  restartFirstRun(): Promise<void> {
    return this.#firstRunCall(async (version) => (await this.#rpc.call('firstRun.restart', { version })).run);
  }
  #firstRunCall(call: (version: number) => Promise<FirstRun>): Promise<void> {
    const work = this.#saving.then(async () => {
      const { firstRun } = this.#state;
      if (!firstRun) return;
      try {
        this.#set({ firstRun: await call(firstRun.version) });
      } catch (error) {
        await this.loadFirstRun().catch(() => {});
        throw error;
      }
    });
    this.#saving = work.catch(() => {});
    return work;
  }
  /** 「この内容で始める」。用意（フォルダ・プロジェクト・会話）は1度だけで、依頼は動いていないときだけ送る */
  async startFirstRun(request: string): Promise<void> {
    await this.#saving;
    const { firstRun } = this.#state;
    if (!firstRun) return;
    const { run, project, thread } = await this.#rpc.call('firstRun.start', { version: firstRun.version, request }).catch(async (error: unknown) => {
      // 途中まで進んでいることがある。次に押したときに版が合うように読み直す
      await this.loadFirstRun().catch(() => {});
      throw error;
    });
    this.#putProject(project);
    this.#set({ firstRun: run });
    await this.select(project.id, thread.id);
    if (thread.status !== 'running' && thread.status !== 'awaiting_approval') await this.#rpc.call('thread.send', { threadId: thread.id, text: request });
  }
  /** はじめの作業で、できたもの */
  async firstRunResult(): Promise<FirstRunResult> {
    return (await this.#rpc.call('firstRun.result', {})).result;
  }
  async readText(threadId: string, path: string): Promise<string> {
    return (await this.#rpc.call('file.text', { threadId, path })).text;
  }
  async openFolder(threadId: string): Promise<void> {
    await this.#rpc.call('folder.open', { threadId });
  }
  async previewFile(threadId: string, path: string): Promise<void> {
    await this.#rpc.call('file.preview', { threadId, path });
  }
  async updateProject({ id, version }: Project, change: ProjectChange): Promise<void> {
    this.#putProject((await this.#rpc.call('project.update', { projectId: id, version, ...change })).project);
  }
  async deleteProject({ id, version }: Project, removeWorktrees: boolean): Promise<void> {
    await this.#rpc.call('project.delete', { projectId: id, version, removeWorktrees });
  }
  readRules(projectId: string): Promise<Rules> {
    return this.#rpc.call('rules.read', { projectId });
  }
  async saveRules(projectId: string, body: string, etag: string): Promise<string> {
    const saved = await this.#rpc.call('rules.save', { projectId, body, etag });
    this.notify(t('MSG-I-014'));
    return saved.etag;
  }
  async linkClaudeMd(projectId: string): Promise<void> {
    await this.#rpc.call('rules.linkClaudeMd', { projectId });
  }
  async setModel(threadId: string, choice: Omit<ParamsOf<'thread.setModel'>, 'threadId'>): Promise<void> {
    await this.#rpc.call('thread.setModel', { threadId, ...choice });
  }
  /**
   * 会話の続きを別の AI に頼む（D-75）。要点を引き継いだ新しい会話を作り、そこへ送る。
   * 会話を作ったあとに送れなくても、書いた文は新しい会話の欄に残る
   */
  async sendToOtherAi(text: string, threadId: string, provider: ProviderId, choice: HandoffChoice): Promise<void> {
    const from = this.thread(threadId);
    if (!from) return;
    const { projectId } = from;
    const next = await this.handoff(threadId, provider, choice);
    this.writeDraft(projectId, next, text);
    if (this.draft(projectId, threadId) === text) this.clearDraft(projectId, threadId);
    await this.sendDraft(text);
  }
  /** 要点を引き継いだ新しい会話を作って開く。新しい会話の ID を返す */
  async handoff(threadId: string, provider: ProviderId, choice: HandoffChoice = {}): Promise<string> {
    const { thread } = await this.#rpc.call('thread.handoff', { threadId, provider, ...choice });
    // はじめの作業の会話なら、案内も新しい会話について行く
    if (this.#state.firstRun?.threadId === threadId) await this.loadFirstRun();
    await this.select(thread.projectId, thread.id);
    return thread.id;
  }
  /** 調べられないときは、作業ツリーを消す選択肢を出さない */
  inspectThread(threadId: string): Promise<{ worktree: boolean; uncommitted: number }> {
    return this.#rpc.call('thread.inspect', { threadId }).catch(() => ({ worktree: false, uncommitted: 0 }));
  }
  async deleteThread(threadId: string, removeWorktree: boolean): Promise<void> {
    await this.#rpc.call('thread.delete', { threadId, removeWorktree });
  }
  async updateSettings(change: Omit<ParamsOf<'settings.update'>, 'version'>): Promise<void> {
    const { version } = this.#state.settings!;
    this.#set({ settings: (await this.#rpc.call('settings.update', { version, ...change })).settings });
  }
  /** 設定の「データ」（F-SET-07） */
  /** API-REV-01。open は SC-17 を開いたとき（今日の段取りから先週のふりかえりを外す） */
  async weeklyReview(weekStart?: string, open = false): Promise<WeeklyReview> {
    const { review } = await this.#rpc.call('review.get', { ...(weekStart && { weekStart }), ...(open && { open }) });
    if (open) this.#todayChanged();
    return review;
  }
  /** API-REV-05。本人が「自分で直した」と選ぶ・取り消す（D-70⑤） */
  async markOwnEdit(weekStart: string, threadId: string, own: boolean): Promise<WeeklyReview> {
    return (await this.#rpc.call('review.markOwn', { weekStart, threadId, own })).review;
  }
  /** API-REV-02。本人が押したときだけ */
  async summarizeWeek(weekStart: string, version: number): Promise<string> {
    return (await this.#rpc.call('review.summarize', { weekStart, version })).summary;
  }
  /** API-REV-03。本人が押したときだけ SODATEAI に送る。失敗はそのまま投げる（画面が入力を残して出す） */
  async sendToGrow(params: ParamsOf<'review.sendToGrow'>): Promise<string> {
    return (await this.#rpc.call('review.sendToGrow', params)).sentAt;
  }
  /** 振り返りの問い（FR-31、SC-11）。出さないときは null */
  async reflection(): Promise<ReflectionPrompt | null> {
    return (await this.#rpc.call('reflection.get', {})).prompt;
  }
  /** 選んだ答えだけを SODATEAI に送る（約束11）。失敗はそのまま投げる（画面が選んだものを残して出す） */
  async answerReflection(month: string, answers: ReflectionAnswer[]): Promise<void> {
    await this.#rpc.call('reflection.answer', { month, answers });
    this.notify(t('reflection.sent'));
  }
  async skipReflection(month: string): Promise<void> {
    await this.#rpc.call('reflection.skip', { month });
  }
  /** API-CNS-01。連携の同意の状態（正は RE:IT アカウント、FR-30） */
  consentStatus(): Promise<ConsentStatus> {
    return this.#rpc.call('consent.status', {});
  }
  /** API-CNS-02。SODATEAI に送った記録 */
  async sentRecords(): Promise<SentRecord[]> {
    return (await this.#rpc.call('consent.history', {})).items;
  }
  /** 同意・取消は RE:IT アカウントの画面で（既定のブラウザ。殻が RE:IT アカウントのオリジンか確かめる） */
  async openLinksPage(url: string): Promise<boolean> {
    const opened = await this.#openAccount(url);
    if (opened) this.notify(t('links.opened'));
    return opened;
  }
  /** API-WST-01〜04（SC-07、Phase 2） */
  workSets(): Promise<WorkSetList> {
    return this.#rpc.call('workset.list', {});
  }
  async saveWorkSet(params: ParamsOf<'workset.save'>): Promise<void> {
    await this.#rpc.call('workset.save', params);
  }
  async deleteWorkSet(workSetId: string, version: number): Promise<void> {
    await this.#rpc.call('workset.delete', { workSetId, version });
  }
  /** 新しい会話を選び、よく使う指示を入力欄に入れる。関連の画面は呼んだ側が開く */
  async openWorkSet(workSetId: string): Promise<{ links: WorkSetLink[] }> {
    const { thread, instructions, links } = await this.#rpc.call('workset.open', { workSetId });
    await this.select(thread.projectId, thread.id);
    if (instructions) this.addDraft(thread.projectId, thread.id, instructions);
    return { links };
  }
  async dataSummary(): Promise<DataSummary> {
    return this.#rpc.call('data.summary', {});
  }
  /** 会話は「removed」の知らせで一覧から外れる。設定は読み直す */
  async deleteData(target: DataTarget): Promise<void> {
    await this.#rpc.call('data.delete', { target });
    if (target === 'settings') {
      this.#set({ settings: (await this.#rpc.call('settings.get', {})).settings });
      await this.panel.reload();
    }
    if (target === 'today') this.#todayChanged();
    if (target === 'threads') {
      this.#unsaved.clear();
      this.#set({ drafts: {}, reuse: null });
      await this.loadFirstRun();
    }
    this.notify(t('device.data.deleted'));
  }
  async diagnostics(): Promise<Diagnostic[]> {
    return (await this.#rpc.call('support.diagnostics', {})).items;
  }
  /** 失敗はそのまま投げる（画面が入力を残して MSG-E-029 を出す） */
  async sendInquiry(body: string, email: string, diagnostics: readonly Diagnostic['key'][]): Promise<void> {
    await this.#rpc.call('support.send', { body, email, diagnostics: [...diagnostics] });
    this.notify(t('MSG-I-022'));
  }
  #setAccount(patch: Partial<AccountView>): void {
    this.#set({ account: { ...this.#state.account, ...patch } });
  }
  /** 認証サービスの画面を既定のブラウザで開く（殻の openAccountPage） */
  #openAccount: (url: string) => Promise<boolean> = async () => false;
  useAccountPage(open: (url: string) => Promise<boolean>): void {
    this.#openAccount = open;
  }
  /** 「つなぐ」が済んだら作業空間を出し直すサービス（作業空間から始めたときだけ、計画 C の第1段） */
  #continueTo: ServiceId | null = null;
  /** ログインのあとにつなぐだけのサービス（画面は今のまま）。作業空間へは移らない */
  #linkAfterLogin: ServiceId | null = null;
  #openWorkspace: (service: ServiceId) => void = () => {};
  useWorkspaceOpener(open: (service: ServiceId) => void): void {
    this.#openWorkspace = open;
  }
  /**
   * RE:IT アカウントでログインする（FR-13）。流入元は入口の印（約束8）。
   * continueTo：作業空間から始めたら、ログイン → つなぐ → その作業空間の画面のログイン と止まらずに進める。
   * stay：そのサービスを使う画面（SODATEAI に残す など）から始めたら、つなぐところまで進めて、今の画面に残る
   */
  async login(continueTo?: ServiceId, stay = false): Promise<void> {
    this.#continueTo = stay ? null : (continueTo ?? null);
    this.#linkAfterLogin = continueTo ?? null;
    // 入口は最初の起動で残したもの。アプリを新しい版に入れ替えて印が消えても変わらない（D-70④）
    const kept = this.#state.settings?.usage.entry ?? 'unknown';
    const entry = kept === 'unknown' ? this.#state.launch.entry : kept;
    const source: EntrySource = entry === 'sodateai' ? 'desktop-sodateai' : entry === 'tsugimo' ? 'desktop-tsugimo' : 'shishoai';
    const { url } = await this.#rpc.call('account.login', { source });
    this.#setAccount({ signingIn: true });
    if (!(await this.#openAccount(url))) {
      this.#continueTo = this.#linkAfterLogin = null;
      this.#setAccount({ signingIn: false });
    }
  }
  async logout(): Promise<void> {
    this.#continueTo = this.#linkAfterLogin = null;
    this.#servicesLoad++;
    await this.#rpc.call('account.logout', {});
    this.#setAccount({ state: await this.#rpc.call('account.status', {}), services: {} });
  }
  #servicesLoad = 0;
  /** サービスごとの利用状態を読む。つながらなければ前の写し。続けて呼ばれたら、最後に読み始めたものだけを出す（古い状態で上書きしない） */
  async loadServices(): Promise<void> {
    const load = ++this.#servicesLoad;
    const services: AccountView['services'] = {};
    const unreachable: AccountView['unreachable'] = {};
    for (const service of this.#state.launch.services) {
      services[service] = await this.#rpc
        .call('service.status', { service })
        .then((r) => r.status)
        .catch(async (error: unknown) => {
          // つながらない・形が違うときだけ「つながりません」。ログイン・接続が切れたときはサービスの帯がログイン・つなぎ直しを案内する
          const code = AppError.from(error).code;
          if (code !== 'ERR-120' && code !== 'ERR-136') unreachable[service] = true;
          return (await this.#rpc.call('service.cached', { service })).status;
        });
    }
    if (load === this.#servicesLoad) this.#setAccount({ services, unreachable });
  }
  /** 本人が選んだ（そのサービスの画面から始めた）サービスだけをつなぐ（D-69⑦）。設定からのログインでは、どのサービスの「つなぐ」も始めない（本人が押す） */
  async #linkChosen(): Promise<void> {
    const next = this.#linkAfterLogin;
    this.#linkAfterLogin = null;
    if (!next) return;
    const go = this.#continueTo === next;
    const { linked } = await this.#rpc.call('service.links', {});
    // Runtime の最新の状態でもうつながっていれば、つなぐの知らせを待たずにその画面のログインへ
    if (linked.includes(next)) {
      this.#continueTo = null;
      if (go) this.#openWorkspace(next);
      // つなげなくても、失敗はそのサービスの帯と設定に出る
    } else await this.linkService(next, go).catch(() => {});
  }
  /** SHISHOAI 本体とサービスをつなぐ（D-58②）。ブラウザで「つなぐ」の画面を開く */
  async linkService(service: ServiceId, continueThere = false): Promise<void> {
    // もうつながっていれば、待たずにその作業空間の画面のログインへ進む
    if (continueThere && this.#state.account.links?.linked.includes(service)) {
      this.#continueTo = null;
      this.#openWorkspace(service);
      return;
    }
    if (continueThere) this.#continueTo = service;
    try {
      const { url } = await this.#rpc.call('service.link', { service });
      if (url) {
        if (!(await this.#openAccount(url)) && this.#continueTo === service) this.#continueTo = null;
      } else if (this.#continueTo === service) {
        this.#continueTo = null;
        this.#openWorkspace(service);
      }
    } catch (error) {
      // つなげなかったら、続ける予定を捨てる（後で別のことでつながったときに勝手に開かない）
      if (this.#continueTo === service) this.#continueTo = null;
      throw error;
    }
  }
  /** AI とサービスをつなぐ（FR-54）。サービスごとに許可の画面をブラウザで開く */
  async grantAi(services: readonly ServiceId[]): Promise<void> {
    const { pending } = await this.#rpc.call('account.grantAi', { services: [...services] });
    this.#setAccount({ codes: { ...this.#state.account.codes, ...Object.fromEntries(pending.map((p) => [p.service, p.userCode])) } });
    for (const { url } of pending) await this.#openAccount(url);
  }
  async revokeAi(service: ServiceId): Promise<void> {
    await this.#rpc.call('account.revokeAi', { service });
  }
  /** 出す使い方を変える（SC-14） */
  async setUsage(modes: readonly UsageMode[]): Promise<void> {
    const { version } = this.#state.settings!.usage;
    this.#set({ settings: (await this.#rpc.call('usage.set', { version, modes: [...modes] })).settings });
  }
  /** 計測の同意（FR-25）。初回の確認と設定の両方から */
  async setConsent(consent: boolean): Promise<void> {
    this.#set({ settings: (await this.#rpc.call('telemetry.setConsent', { consent })).settings });
  }
  /** 運営に送った匿名の記録を消してもらう（MSG-C-015 の確認のあと） */
  async requestTelemetryDelete(): Promise<void> {
    await this.#rpc.call('telemetry.requestDelete', {});
    this.notify(t('MSG-I-031'));
  }
  async setSkin(skinId: string): Promise<void> {
    const { version } = this.#state.settings!;
    this.#set({ settings: (await this.#rpc.call('skin.set', { version, skinId })).settings });
  }
  /** 「新しい」の印と取り下げの知らせを消す。画面の印は、次に開くまで残す */
  async markSkinsSeen(): Promise<void> {
    await this.#rpc.call('skins.seen', {});
    this.#set({ withdrawnSkin: null });
  }
  async checkAis(): Promise<void> {
    const { items: ais } = await this.#rpc.call('ai.doctor', {});
    const { signinOpened } = this.#state;
    this.#set({ ais, signinOpened: ais.some((a) => a.provider === signinOpened && a.usable) ? null : signinOpened });
  }
  /** 公式の入れ方を見える窓で動かす。入ると ai の知らせで画面が替わる */
  async installAi(provider: ProviderId): Promise<void> {
    await this.#rpc.call('ai.install', { provider });
  }
  async signIn(provider: ProviderId): Promise<void> {
    await this.#rpc.call('ai.signIn', { provider });
    this.#set({ signinOpened: provider });
    this.notify(t('ai.signinOpened'));
  }
  async setApiKey(provider: ProviderId, apiKey: string): Promise<void> {
    await this.#rpc.call('ai.setApiKey', { provider, apiKey });
  }
  /** 利用枠の上限のとき、登録済みの API キー方式に切り替える（SC-03 EV-20） */
  async useApiKey(provider: ProviderId): Promise<void> {
    const { connection } = await this.#rpc.call('ai.setMethod', { provider, authMethod: 'api_key' });
    this.#set({ ais: this.#state.ais.map((a) => (a.provider === provider ? connection : a)) });
  }
  async releaseAi(provider: ProviderId): Promise<void> {
    await this.#rpc.call('ai.setMethod', { provider, authMethod: 'none' });
  }
  /** start は、新しい会話を始めるときだけ使う。created は会話を作ったとき（まだ送っていない）に呼ぶ */
  async send(text: string, start: ThreadStart = {}, created?: (threadId: string) => void): Promise<void> {
    const { selection } = this.#state;
    if (!selection) return;
    let { threadId } = selection;
    if (!threadId) {
      const { thread } = await this.#rpc.call('thread.create', { projectId: selection.projectId, ...start });
      threadId = thread.id;
      created?.(thread.id);
      const wanted = this.#state.projects.find((p) => p.id === thread.projectId)?.defaultProvider;
      if (wanted && wanted !== thread.provider && !this.#state.ais.some((a) => a.provider === wanted && a.usable)) {
        this.notify(t('MSG-E-035', { 'AI 名': t(`provider.${wanted}`), 'つながっている AI': this.aiName(thread.provider) }));
      } else if (start.worktree && !thread.branch) this.notify(t('worktree.notGit'));
      await this.select(selection.projectId, threadId);
    }
    await this.#rpc.call('thread.send', { threadId, text });
  }
  /**
   * 作業空間の画面から届いた依頼を PC の AI に渡す（FR-33、AT-026。SODATEAI 要件 v2.18 D86 (3)）。
   * 今のプロジェクト（無ければ一覧の先頭）に新しい会話を作り、依頼の ID を添えて「サービスの Skills で取りに行く」ように頼む。
   * 会話の権限はプロジェクトの設定のままだが、「任せる」は確認してから実行に下げる（依頼の中身は Web から来るため。読むだけはそのまま）。
   * AI からそのサービスを使う許可（FR-54）が無いときと、プロジェクトが無いときは、会話を作らずに理由を返す
   */
  async takeServiceRequest(service: ServiceId, requestId: string): Promise<'started' | 'grant' | 'project'> {
    const name = SERVICE_DEFINITIONS[service].name;
    if (!this.#state.account.grants?.items.some((g) => g.service === service)) {
      this.notify(t('workspace.needGrant', { サービス名: name }));
      return 'grant';
    }
    const projectId = this.#state.selection?.projectId ?? this.#state.projects[0]?.id;
    if (!projectId) {
      this.notify(t('workspace.needProject'));
      return 'project';
    }
    const { thread } = await this.#rpc.call('thread.create', { projectId, fromService: true });
    await this.#rpc.call('thread.send', { threadId: thread.id, text: t('workspace.aiPrompt', { サービス名: name, 依頼の番号: requestId }) });
    this.notify(t('workspace.aiStarted', { サービス名: name, 'AI 名': this.aiName(thread.provider) }));
    return 'started';
  }
  async stop(threadId: string): Promise<void> {
    await this.#rpc.call('thread.stop', { threadId });
  }
  async respond(approvalId: string, decision: 'approve' | 'deny', rememberInThread: boolean): Promise<void> {
    await this.#rpc.call('approval.respond', { approvalId, decision, rememberInThread });
  }

  /** 失敗を知らせに出す共通の入口。成功したら true */
  /** 入れる前の確認（どこにも書かない） */
  async inspectSkills(path: string): Promise<SkillPreview> {
    return (await this.#rpc.call('skills.inspect', { path })).preview;
  }
  async installSkills(params: ParamsOf<'skills.install'>): Promise<void> {
    this.#set({ skills: (await this.#rpc.call('skills.install', params)).items });
  }
  /** つく～る（FR-58、SC-20）。書きかけ（DM-23） */
  async skillDraft(): Promise<KeptSkillDraft | null> {
    return (await this.#rpc.call('skills.getDraft', {})).kept;
  }
  /** 3つの問いから下書きを作る。本人が押したときだけ AI に頼む */
  async makeSkillDraft(params: ParamsOf<'skills.draft'>): Promise<SkillDraft> {
    return (await this.#rpc.call('skills.draft', params)).draft;
  }
  async keepSkillDraft(text: string): Promise<SkillDraft> {
    return (await this.#rpc.call('skills.keepDraft', { text })).draft;
  }
  async trySkillDraft(text: string, prompt: string): Promise<string> {
    return (await this.#rpc.call('skills.tryDraft', { text, prompt })).answer;
  }
  async saveSkillDraft(params: ParamsOf<'skills.saveDraft'>): Promise<void> {
    this.#set({ skills: (await this.#rpc.call('skills.saveDraft', params)).items });
  }
  async discardSkillDraft(): Promise<void> {
    await this.#rpc.call('skills.discardDraft', {});
  }
  /** 届いた Skills を1つ入れる・更新する（FR-57） */
  async receiveSkill(id: string): Promise<void> {
    const { items, offers } = await this.#rpc.call('skills.receive', { id });
    // ひな形（D-63②）を入れたら、新しいプロジェクトの目的の一覧も読み直す
    const { items: presets } = await this.#rpc.call('presets.list', {});
    this.#set({ skills: items, presets });
    this.#offersChanged(offers);
  }
  #offersChanged(state: SkillOffersState): void {
    this.#set({ skillOffers: state });
    // 新しく届いたものだけを1度知らせる（更新は Skills の画面の次の1手で示す）
    const fresh = state.offers.filter((o) => o.kind === 'new' && !this.#announcedOffers.has(`${o.id}@${o.release}`));
    for (const offer of fresh) this.#announcedOffers.add(`${offer.id}@${offer.release}`);
    if (fresh.length > 0) this.notify(t('skills.offers.arrived', { 件数: fresh.length }));
  }
  /** 運営として配る（D-54）。鍵の組を作り、控えを書き出す */
  async createOperatorKey(password: string, backupPath: string): Promise<void> {
    this.#set({ operator: (await this.#rpc.call('operator.createKey', { password, backupPath })).state });
  }
  async restoreOperatorKey(password: string, backupPath: string): Promise<void> {
    this.#set({ operator: (await this.#rpc.call('operator.restoreKey', { password, backupPath })).state });
  }
  async setOperatorAccess(clientId: string, clientSecret: string): Promise<void> {
    this.#set({ operator: (await this.#rpc.call('operator.setAccess', { clientId, clientSecret })).state });
  }
  async setOperatorNames(names: string[]): Promise<void> {
    this.#set({ operator: (await this.#rpc.call('operator.setNames', { names })).state });
  }
  async publishSkill(params: ParamsOf<'operator.publish'>): Promise<ResultOf<'operator.publish'>['published']> {
    const { published, state } = await this.#rpc.call('operator.publish', params);
    this.#set({ operator: state });
    return published;
  }
  async removeSkill(name: string): Promise<void> {
    this.#set({ skills: (await this.#rpc.call('skills.remove', { name })).items });
  }
  async run(work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      const failure = AppError.from(error);
      const projectId = this.#state.selection?.projectId;
      // Git の設定を信頼していないフォルダ。知らせるだけでなく、信頼するかを聞く
      if (failure.code === 'ERR-133' && projectId) {
        // 答えが出るまで、止めた操作は「途中」のままにする（入れた文を消さない・二度押しさせない）
        this.#state.gitTrust?.done(false);
        return new Promise<boolean>((done) => this.#set({ gitTrust: { projectId, threadId: this.#state.selection?.threadId ?? null, items: failure.params?.['項目'] ?? '', fingerprint: failure.params?.['鍵'] ?? '', retry: work, done } }));
      }
      this.notify(errorText(error));
      return false;
    }
  }
  /** 「信頼する」。覚えてから、止めていた操作をやり直す */
  async trustGit(): Promise<void> {
    const ask = this.#state.gitTrust;
    if (!ask) return;
    try {
      await this.#rpc.call('git.trust', { projectId: ask.projectId, ...(ask.threadId && { threadId: ask.threadId }), fingerprint: ask.fingerprint });
    } catch (error) {
      this.closeGitTrust();
      this.notify(errorText(error));
      return;
    }
    this.#set({ gitTrust: null });
    this.refreshWork();
    ask.done(await this.run(ask.retry));
  }
  /** 「信頼しない」。止めた操作は、しなかったことにする */
  closeGitTrust(): void {
    this.#state.gitTrust?.done(false);
    this.#set({ gitTrust: null });
  }
  notify(notice: string): void {
    this.#set({ notice });
  }
}
