/** アプリの一番外側。状態の変化を受け取り、画面と重ねて出すものに配る。 */
import { SERVICE_DEFINITIONS, type ServiceId } from '#contracts/desktop-link';
import { PANEL_SERVICES, type PanelService } from '#contracts/dto';
import type { ProviderId, ReflectionPrompt, TodayCard, UsageMode, WorkSetLink } from '#contracts/dto';
import type { FolderInspection } from '#contracts/methods';
import type { GuidePage, ServicePage } from '../../desktop/src/bridge.ts';
import type { WorkspaceNews, WorkspaceRequest } from '../../desktop/src/workspace-bridge.ts';
import { Toast } from '#ui-kit/components';
import { workspaceOfKey } from '#contracts/workspace-keys';
import { cubeDirection, turnCube, warmCube } from '#ui-kit/cube';
import { Dock } from '#ui-kit/dock';
import { define, UiElement } from '#ui-kit/element';
import { modalOpen } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { firstRunUnfinished, shownModes, stageOf, tripsFor, type AppStore } from './app-store.ts';
import { framePace, isSlowPc, markSlowPc } from './frame-pace.ts';
import { daySeed, voiceLine } from './voice.ts';
import { ChatScreen } from './chat-screen.ts';
import { CompareScreen } from './compare-screen.ts';
import { ConnectScreen } from './connect-screen.ts';
import { ProjectScreen } from './project-screen.ts';
import { SettingsScreen } from './settings-screen.ts';
import { SkillsScreen } from './skills-screen.ts';
import { gateOf, TodayScreen } from './today-screen.ts';
import { warmToday } from './today-warm.ts';
import { HelpScreen } from './help-screen.ts';
import { ConsentDialog } from './parts/consent-dialog.ts';
import { UpdateDialog } from './parts/update-dialog.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { ApprovalDialog } from './parts/approval-dialog.ts';
import { FirstRunScreen } from './first-run-screen.ts';
import { NewProjectScreen } from './new-project-screen.ts';
import { ServiceScreen, type Area, type PanelSlot } from './service-screen.ts';
import { UsageScreen } from './usage-screen.ts';
import { ReviewScreen } from './review-screen.ts';
import { SkillMakerScreen } from './skill-maker-screen.ts';
import { GrowSendScreen } from './grow-send-screen.ts';
import { WorkSetsScreen } from './work-sets-screen.ts';
import { ReflectionScreen } from './reflection-screen.ts';
import type { FoundLink } from './service-urls.ts';

interface ShellModel {
  store: AppStore | null;
  pickFolder: () => Promise<string | null>;
  /** AI に渡す資料を選ぶ（いくつでも） */
  pickFiles: () => Promise<string[]>;
  copyText: (text: string) => Promise<boolean>;
  openGuide: (provider: ProviderId, page?: GuidePage) => Promise<void>;
  openDownloadPage: (channel: 'stable' | 'beta') => Promise<void>;
  pickSkillFile: () => Promise<string | null>;
  /** 運営の鍵の控えの場所を選ぶ（D-54） */
  pickKeyBackup: (mode: 'save' | 'open') => Promise<string | null>;
  pathOf: (file: File) => string;
  inspect: (path: string) => Promise<FolderInspection>;
  /** サービスの作業空間（殻が窓の上に重ねて出す、FR-14） */
  showService: (service: ServiceId, area: Area) => Promise<boolean>;
  hideService: () => Promise<void>;
  /** いま出しているサービスの画面の写し（サイコロの面に貼る、2.4.3）。next は次に出すサービス */
  snapService: (next: ServiceId | null) => Promise<Uint8Array | null>;
  /** サービスの画面の中で、作業空間へ移るキーが押されたとき。戻り値で聞くのをやめる */
  onWorkspaceKey: (listener: (workspace: UsageMode) => void) => () => void;
  /** サービスのリンクをその作業空間で開く（許したオリジンだけ。殻が確かめる）。background なら前に出さない */
  openServiceUrl: (url: string, background?: boolean) => Promise<boolean>;
  /** サービスの決まった画面を開く（契約はブラウザ FR-20、作ったものは作業空間 FR-19） */
  openServicePage: (service: ServiceId, page: ServicePage) => Promise<boolean>;
  /** 殻がサービスの作業空間を前に出したいとき。戻り値で聞くのをやめる */
  retryService: (service: ServiceId) => Promise<void>;
  onServiceFailed: (listener: (service: ServiceId, failed: boolean) => void) => () => void;
  onServiceOpen: (listener: (service: ServiceId) => void) => () => void;
  /** 作業空間の画面が橋渡しで頼んできたとき（FR-33）。戻り値で聞くのをやめる */
  onWorkspaceRequest: (listener: (request: WorkspaceRequest) => void) => () => void;
  /** 窓を閉じる・アプリを終える前に、残し終えるのを待ってもらう */
  onLeaving: (keep: () => Promise<void>) => () => void;
  /** 横の窓の AI がしたことを、サービスの画面に知らせる（FR-62） */
  tellService: (service: ServiceId, news: WorkspaceNews) => Promise<boolean>;
}

type Screen = 'start' | 'today' | 'chat' | 'compare' | 'connect' | 'project' | 'new-project' | 'skills' | 'settings' | 'help' | 'usage' | 'review' | 'skill-maker' | 'grow-send' | 'work-sets' | 'reflection' | ServiceId;
const isPanelService = (service: ServiceId): service is PanelService => (PANEL_SERVICES as readonly string[]).includes(service) && SERVICE_DEFINITIONS[service].sidePanel;
const isService = (screen: Screen): screen is ServiceId => Object.hasOwn(SERVICE_DEFINITIONS, screen);

/** 下の切替の行き先。サイコロの面もこの4つ（2.4.15）。設定やヘルプは SHISHOAI の面の子画面として扱う */
const FACES = ['today', 'work', 'sodateai', 'tsugimo'] as const;
type Face = (typeof FACES)[number];
const faceOf = (screen: Screen): Face => (isService(screen) || screen === 'today' ? screen : 'work');
/** 写しを待つ長さの上限（ms）。切替の全体を 0.5 秒以内（NFR-2）に収めるため、間に合わなければ前の写しか名前の面で回す */
const SNAP_MS = 100;
/** 押してから回り終わるまでの目安（ms）。止まってから本物の画面を出す分を、0.5 秒から引いてある */
const SWITCH_MS = 450;
/** 今日の段取りで始めたとき、手前の1枚が上がり、コマの間隔を測り終える（frame-pace.ts、長くて2秒）まで用意を待つ */
const WARM_AFTER_TODAY_MS = 2500;
/** 差し替えた画面を部品が描き終わるまで待つ（描画はマイクロタスクでまとめて行われる） */
const drawn = () => new Promise<void>((resolve) => setTimeout(resolve));

/** サービスの画面が始まる高さ（px）。画面は HTML より手前に出るので、知らせがここより下に伸びたら、その分だけ下げる */
const SERVICE_TOP = 48;
const NOTICE_GAP = 8;

export class AppShell extends UiElement<ShellModel> {
  static readonly tag = 'app-shell';
  static override readonly css = `
    :host { display: flex; flex-direction: column; height: 100vh; padding: calc(14px + var(--notice-room, 0px)) 20px 84px; position: relative; overflow: clip; }
    /* 右上：進行中・許可待ちの件数と、ヘルプ・設定（CMP-03 の右上） */
    .top {
      position: absolute; top: 10px; right: 20px; z-index: 5; display: flex; align-items: center; gap: 16px;
      font-size: 13px; color: var(--text-muted);
    }
    .top b { color: var(--text); }
    .top button {
      min-height: 32px; padding: 0 12px; font: inherit; color: var(--text-muted); background: none;
      border: 1px solid transparent; border-radius: 999px; cursor: pointer;
    }
    .top button:hover { color: var(--text); }
    .top button[aria-current=page] { color: var(--text); border-color: var(--border-strong); }
    /* オフラインの知らせ（SC-03 ⑳、MSG-I-001）。つながるまで出したままにする */
    /* 下のボタンを覆わないよう、いちばん上に場所を取って出す */
    .offline {
      order: -1; flex: none; align-self: flex-start; max-width: min(620px, calc(100% - 340px));
      margin: 0 0 8px; padding: 10px 18px; font-size: 13px; line-height: 1.6; color: var(--text);
      background: var(--panel-raised); border: 1px solid var(--border-strong); border-radius: var(--radius);
    }
  `;
  readonly #screen = this.state<Screen>('chat');
  /** 出している知らせの下の端（px）。出していなければ 0 */
  readonly #noticeBottom = this.state(0);
  /** 使い方を選ぶ（SC-14）を初回に出したか、設定から開いたか */
  #usageFrom: 'first' | 'settings' = 'first';
  /** 起動して最初に読めたときに、始める画面を決める */
  #started = false;
  /** 設定を開いたときに広げておく行 */
  #settingsRow: 'skin' | 'account' | null = null;
  /** 先週のふりかえりで開く週（SC-17） */
  #reviewWeek = '';
  /** 開いている振り返りの問い（SC-11） */
  #reflection: ReflectionPrompt | null = null;
  /** SC-08 で開く「自分で手を入れたもの」 */
  #growThread = '';
  /** AI をつなぐを設定から開いたか。戻る先が変わる */
  #connectFrom: 'settings' | 'chat' | 'start' = 'chat';
  #projectId = '';
  /** 計測の同意を Esc で閉じた。この起動の間は出さず、次の起動でまた聞く */
  readonly #consentLater = this.state(false);
  /** Esc で閉じた許可。待ったままなので、次の1手から開き直せる */
  readonly #dismissed = this.state('');
  /** ネットにつながっているか（AT-012）。会話の記録と画面は PC の中なので、そのまま使える */
  readonly #online = this.state(navigator.onLine);
  /** 読み込めなかったサービスの画面（殻が知らせる） */
  readonly #failedPages = this.state<Partial<Record<ServiceId, boolean>>>({});

  /** サイコロの面が回っているか。何回目かで、続けて押したときに前の後始末を無視する */
  readonly #turning = this.state(false);
  #turn = 0;
  /** サービスの画面の写し。次に回すときの面に使う（メモリの中だけ） */
  readonly #pictures = new Map<ServiceId, ImageBitmap>();
  /** 回っている間のコマの間隔。数回ぶんためて、PC が間に合っているかを決める */
  #gaps: number[] = [];

  protected defaults(): ShellModel {
    return {
      store: null,
      pickFolder: async () => null,
      pickFiles: async () => [],
      copyText: async () => false,
      openGuide: async () => {},
      openDownloadPage: async () => {},
      pickSkillFile: async () => null,
      pickKeyBackup: async () => null,
      pathOf: () => '',
      inspect: () => Promise.reject(new Error('not ready')),
      showService: async () => false,
      hideService: async () => {},
      snapService: async () => null,
      onWorkspaceKey: () => () => {},
      openServiceUrl: async () => false,
      openServicePage: async () => false,
      retryService: async () => {},
      onServiceFailed: () => () => {},
      onServiceOpen: () => () => {},
      onWorkspaceRequest: () => () => {},
      onLeaving: () => () => {},
      tellService: async () => false,
    };
  }
  protected override connected(): void {
    const store = this.model.store!;
    const network = () => (this.#online.value = navigator.onLine);
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    // 閉じるときは、待たずに書きかけを残す（D-70①）
    const leaving = () => void store.keepAll();
    window.addEventListener('pagehide', leaving);
    this.addCleanup(() => {
      window.removeEventListener('online', network);
      window.removeEventListener('offline', network);
      window.removeEventListener('pagehide', leaving);
    });
    this.addCleanup(this.model.onServiceFailed((service, failed) => (this.#failedPages.value = { ...this.#failedPages.value, [service]: failed })));
    // もう一方のサービスへのリンク・ログインからの戻り（FR-16、約束1）。出している使い方のときだけ移る
    this.addCleanup(
      this.model.onServiceOpen((service) => {
        if (shownModes(store.state).includes(service)) void this.#switchTo(service);
      }),
    );
    // ⌘／Ctrl＋1〜3（2.4.3、DP-8）。入力欄やターミナルより先に受ける。サービスの画面の中で押したものは殻が知らせる
    this.listen(
      document,
      'keydown',
      (e) => {
        const workspace = e.isComposing ? null : workspaceOfKey({ key: e.key, control: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, repeat: e.repeat });
        if (!workspace || !this.#openByKey(workspace)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    this.addCleanup(this.model.onWorkspaceKey((workspace) => this.#openByKey(workspace)));
    this.addCleanup(() => {
      for (const picture of this.#pictures.values()) picture.close();
      this.#pictures.clear();
    });
    this.addCleanup(
      () => this.#turn++,
    );
    // 作業空間で始めたログイン →「つなぐ」が済んだら、止まらずにその作業空間の画面のログインへ進む（計画 C の第1段）
    store.useWorkspaceOpener((service) => {
      if (!shownModes(store.state).includes(service)) return;
      this.#screen.value = service;
      void this.model.openServicePage(service, 'login');
    });
    this.addCleanup(() => store.useWorkspaceOpener(() => {}));
    // 横の窓の AI が書いた・開いた知らせを、右の画面へ（FR-62）
    store.usePanelNews(({ type, data }) =>
      void this.model.tellService(data.service, type === 'panelScreen' ? { kind: 'show', screen: data.screen, id: data.id } : { kind: 'draftChanged', draftId: data.draftId, version: data.version }),
    );
    // 作業空間の画面からの依頼（FR-33、SODATEAI D86）。依頼は会話にして渡し、作業空間はそのまま出しておく
    this.addCleanup(this.model.onLeaving(() => store.keepAll()));
    this.addCleanup(this.model.onWorkspaceRequest((request) => this.#workspaceRequest(request)));
    this.addCleanup(
      store.subscribe(() => {
        if (!this.#started && store.state.loaded) {
          this.#started = true;
          const modes = shownModes(store.state);
          // 入口が分からない初回は、使い方を選ぶ（SC-14）を1度だけ出す（2.4.10）
          // はじめの作業を書き始めていたら割り込まず、続きを先に出す（選ぶのは、そのあとの起動か設定で）
          const begun = firstRunUnfinished(store.state) && (store.state.firstRun!.step !== 'purpose' || store.state.firstRun!.goal !== '');
          if (store.state.launch.phase1b && store.state.settings?.usage.needsChoice && !begun) this.#screen.value = 'usage';
          // 専用モードなどで普段使いを出さないときは、そのサービスで始める
          else if (!modes.includes('shishoai')) this.#screen.value = modes[0] as ServiceId;
          // はじめの作業（D-69）が終わっていなければ、その続きから
          else if (firstRunUnfinished(store.state)) this.#screen.value = 'start';
          // 2回目から（プロジェクトがあれば）今日の段取りで始める（FR-44）
          else if (store.state.projects.length > 0) this.#screen.value = 'today';
          this.#warm();
        }
        this.requestUpdate();
      }),
    );
  }
  /** 最初に読めた印（試験が待つ目印にもなる） */
  protected override updated(): void {
    this.toggleAttribute('data-loaded', this.model.store?.state.loaded === true);
    // 背景の光の位置と強さ（page.css）。今日の段取りは上寄り、会話と比べるは中央で控えめ（決定案 P-SC-16 も中心50%）、ほかの画面はその間
    const screen = this.#screen.value;
    this.model.store?.setPanelShown(isService(screen));
    const under = isService(screen) && this.model.store?.state.notice ? this.#noticeBottom.value + NOTICE_GAP - SERVICE_TOP : 0;
    this.style.setProperty('--notice-room', `${Math.max(0, under)}px`);
    this.model.store?.setReading((screen === 'chat' || screen === 'start') && this.model.store.state.loaded);
    document.documentElement.dataset['scene'] = screen === 'today' ? 'today' : screen === 'chat' || screen === 'compare' || isService(screen) ? 'work' : 'page';
    // 専用モードでは、ウィンドウの題名をそのサービスの名前にする（FR-40）
    const dedicated = this.#dedicated();
    document.title = dedicated ? SERVICE_DEFINITIONS[dedicated].name : 'SHISHOAI';
  }
  /** SODATEAI か TSUGIMO の1つだけを出している（専用モード）ならそのサービス */
  #dedicated(): ServiceId | null {
    const store = this.model.store;
    if (!store?.state.settings) return null;
    const modes = shownModes(store.state);
    return modes.length === 1 && modes[0] !== 'shishoai' ? modes[0]! : null;
  }
  /** 子画面から戻る先。普段使いを出していなければ最初のサービス */
  #home(): void {
    const modes = shownModes(this.model.store!.state);
    this.#screen.value = !modes.includes('shishoai') ? (modes[0] as ServiceId) : firstRunUnfinished(this.model.store!.state) ? 'start' : 'chat';
  }
  protected render(): Child {
    const store = this.model.store!;
    const { state } = store;
    const threads = state.projects.flatMap((p) => p.threads);
    const approval = state.approvals.find((a) => a.threadId === state.selection?.threadId);
    const count = (status: string) => threads.filter((x) => x.status === status).length;
    const screen = this.#screen.value;
    const modes = shownModes(state);
    const everyday = modes.includes('shishoai');
    const dedicated = this.#dedicated();
    const firstUsage = screen === 'usage' && this.#usageFrom === 'first';
    const consentShown = state.settings?.telemetryConsent === null && !this.#consentLater.value;
    const updateShown = state.update !== null && state.settings?.telemetryConsent !== null;
    // 横の窓が開いていれば、その会話の許可は窓の中に出す（FR-61）
    const beside = isService(screen) && state.panel?.info?.isOpen === true && approval?.threadId === state.panel.info.threadId;
    const approvalShown = approval !== undefined && !beside && screen !== 'new-project' && approval.id !== this.#dismissed.value;
    // サービスの画面は HTML より手前に出るので、確認の窓を出している間は隠す
    const covered = consentShown || updateShown || approvalShown || state.gitTrust !== null || state.withdrawnSkin !== null;
    const link = (id: 'help' | 'settings', go: () => void) =>
      h('button', { key: id, attrs: { type: 'button', 'aria-current': screen === id ? 'page' : null }, on: { click: go } }, this.t(`nav.${id}`));
    return [
      h(
        'div',
        { key: 'top', class: 'top' },
        everyday && h('span', { key: 'running' }, `${this.t('counter.running')} `, h('b', null, count('running'))),
        everyday && h('span', { key: 'waiting' }, `${this.t('counter.waiting')} `, h('b', null, count('awaiting_approval'))),
        link('help', () => (this.#screen.value = 'help')),
        link('settings', () => this.#openSettings(null)),
      ),
      // 作業空間の切替（CMP-03、下の中央）。設定やヘルプも SHISHOAI の子画面として扱う。専用モードと初回の使い方選びでは出さない（FR-12・40）
      !dedicated &&
        !firstUsage &&
        h(Dock, {
          key: 'dock',
          attrs: { part: 'dock' },
          model: {
            label: this.t('nav.label'),
            brand: 'RE:IT',
            items: [
              ...(everyday
                ? [
                    { id: 'today', label: this.t('nav.today') },
                    { id: 'work', label: this.t('nav.work') },
                  ]
                : []),
              ...modes.filter((mode): mode is ServiceId => mode !== 'shishoai').map((id) => ({ id, label: SERVICE_DEFINITIONS[id].name })),
            ],
            current: isService(screen) ? screen : screen === 'today' ? 'today' : 'work',
          },
          on: {
            'ui-select': (e) => {
              void this.#switchTo(e.detail as Face);
            },
          },
        }),
      isService(screen) &&
        h(ServiceScreen, {
          key: 'service',
          model: {
            service: screen,
            name: SERVICE_DEFINITIONS[screen].name,
            covered,
            turning: this.#turning.value,
            picture: this.#pictures.get(screen) ?? null,
            show: this.model.showService,
            hide: this.model.hideService,
            failed: this.#failedPages.value[screen] ?? false,
            retry: () => this.model.retryService(screen),
            loggedIn: state.account.state ? state.account.state.status === 'logged_in' : null,
            signingIn: state.account.signingIn,
            linked: state.account.links?.linked.includes(screen) ?? false,
            linkCode: state.account.links?.codes[screen] ?? null,
            linkFailed: state.account.links?.failed.find((f) => f.service === screen)?.code ?? null,
            link: () => void store?.run(() => store.linkService(screen, true)),
            status: state.account.services[screen] ?? null,
            unreachable: state.account.unreachable[screen] ?? false,
            login: () => void store?.run(() => store.login(screen)),
            trips: tripsFor(state, screen),
            tripsAuto: SERVICE_DEFINITIONS[screen].paths.loginPage !== undefined,
            checkout: async () => {
              const opened = await this.model.openServicePage(screen, 'checkout');
              if (opened) store?.notify(this.t('service.checkout.opened'));
              return opened;
            },
            results: () => void this.model.openServicePage(screen, 'results'),
            home: () => void this.model.openServicePage(screen, 'home'),
            refresh: () => void store?.run(() => store.loadServices()),
            panel: this.#panelSlot(screen),
          },
          on: {
            'app-connect': () => this.#connect('chat'),
            'app-service-link': (e) => void this.#openLink(e.detail),
            'app-panel-show': (e) => void this.model.tellService(screen, { kind: 'show', ...e.detail }),
            'app-panel-plans': () => void this.model.openServicePage(screen, 'checkout').then((opened) => opened && store.notify(this.t('service.checkout.opened'))),
          },
        }),
      screen === 'usage' &&
        h(UsageScreen, {
          key: `usage-${this.#usageFrom}`,
          model: { state, store, from: this.#usageFrom },
          on: {
            'app-back': () => (this.#screen.value = 'settings'),
            'app-usage-done': () => {
              if (this.#usageFrom === 'settings') this.#screen.value = 'settings';
              else this.#home();
            },
          },
        }),
      // SC-01 はじめる（D-69）：やりたいこと → 依頼の確認 → 作業 → 成果の確認
      screen === 'start' &&
        h(FirstRunScreen, {
          key: 'start',
          model: { state, store, pickFolder: this.model.pickFolder, pickFiles: this.model.pickFiles, copyText: this.model.copyText },
          on: {
            'app-back': () => (this.#screen.value = 'chat'),
            'app-connect': () => this.#connect('start'),
            'app-new-project': () => (this.#screen.value = 'new-project'),
            'app-review': (e) => this.#review(e.detail),
          },
        }),
      screen === 'today' &&
        h(TodayScreen, {
          key: 'today',
          model: { state, store },
          on: {
            'app-work': () => (this.#screen.value = 'chat'),
            'app-first-run': () => void this.#fromPurpose(),
            'app-today-pick': (e) => void this.#pick(e.detail.card, e.detail.order),
            'app-reflection': (e) => {
              this.#reflection = e.detail;
              this.#screen.value = 'reflection';
            },
          },
        }),
      screen === 'reflection' &&
        h(ReflectionScreen, {
          key: `reflection-${this.#reflection?.month ?? ''}`,
          model: { state, store, prompt: this.#reflection },
          on: { 'app-back': () => (this.#screen.value = 'today'), 'app-reflection-done': () => ((this.#reflection = null), (this.#screen.value = 'today')) },
        }),
      screen === 'compare' &&
        h(CompareScreen, {
          key: 'compare',
          model: { state, store },
          on: {
            'app-review': (e) => this.#review(e.detail),
            'app-back': () => (this.#screen.value = 'chat'),
            'app-open-thread': (e) => {
              const thread = store.thread(e.detail);
              if (thread) void store.run(() => store.select(thread.projectId, thread.id));
              this.#screen.value = 'chat';
            },
          },
        }),
      screen === 'review' &&
        h(ReviewScreen, {
          key: 'review',
          model: { state, store, weekStart: this.#reviewWeek },
          on: {
            'app-back': () => this.#home(),
            'app-work': () => (this.#screen.value = 'chat'),
            'app-send-grow': (e) => {
              this.#reviewWeek = e.detail.weekStart;
              this.#growThread = e.detail.threadId;
              this.#screen.value = 'grow-send';
            },
          },
        }),
      screen === 'grow-send' &&
        h(GrowSendScreen, {
          key: 'grow-send',
          model: { state, store, weekStart: this.#reviewWeek, threadId: this.#growThread },
          on: { 'app-back': () => (this.#screen.value = 'review'), 'app-sodateai': () => (this.#screen.value = 'sodateai') },
        }),
      screen === 'work-sets' &&
        h(WorkSetsScreen, {
          key: 'work-sets',
          model: { state, store },
          on: {
            'app-back': () => (this.#screen.value = 'chat'),
            'app-workset-opened': (e) => void this.#openWorkSet(e.detail.links),
            'app-connect': () => this.#connect('chat'),
            'app-checkout': (e) => void this.model.openServicePage(e.detail, 'checkout'),
          },
        }),
      screen === 'help' && h(HelpScreen, { key: 'help', model: { state, store }, on: { 'app-back': () => this.#home() } }),
      screen === 'settings' &&
        h(SettingsScreen, {
          key: 'settings',
          model: { state, store, open: this.#settingsRow },
          on: {
            'app-connect': () => this.#connect('settings'),
            'app-skills': () => (this.#screen.value = 'skills'),
            'app-usage': () => {
              this.#usageFrom = 'settings';
              this.#screen.value = 'usage';
            },
            'app-back': () => this.#home(),
          },
        }),
      this.#screen.value === 'connect' &&
        h(ConnectScreen, {
          key: 'connect',
          model: { state, store, openGuide: this.model.openGuide, from: this.#connectFrom },
          on: {
            'app-back': () => (this.#screen.value = this.#connectFrom),
          },
        }),
      this.#screen.value === 'skills' &&
        h(SkillsScreen, {
          key: 'skills',
          model: { state, store, pickFile: this.model.pickSkillFile, pickKeyBackup: this.model.pickKeyBackup, pickFolder: this.model.pickFolder, pathOf: this.model.pathOf },
          on: { 'app-back': () => (this.#screen.value = 'settings'), 'app-chat': () => (this.#screen.value = 'chat'), 'app-skill-maker': () => (this.#screen.value = 'skill-maker') },
        }),
      this.#screen.value === 'skill-maker' &&
        h(SkillMakerScreen, {
          key: 'skill-maker',
          model: { state, store },
          on: { 'app-back': () => (this.#screen.value = 'skills'), 'app-chat': () => (this.#screen.value = 'chat') },
        }),
      this.#screen.value === 'project' &&
        h(ProjectScreen, {
          key: 'project',
          model: { state, store, projectId: this.#projectId, pickFolder: this.model.pickFolder },
          on: { 'app-back': () => (this.#screen.value = 'chat') },
        }),
      // 入力の途中を失わないように、隠すだけにする
      h(ChatScreen, {
        key: 'chat',
        attrs: { hidden: this.#screen.value === 'chat' ? null : '' },
        model: { state, store },
        on: {
          'app-connect': () => this.#connect('chat'),
          'app-project': (e) => {
            this.#projectId = e.detail;
            this.#screen.value = 'project';
          },
          'app-new-project': () => (this.#screen.value = 'new-project'),
          'app-first-run': () => void this.#fromPurpose(),
          'app-work-sets': () => (this.#screen.value = 'work-sets'),
          'app-service-link': (e) => void this.#openLink(e.detail),
          'app-review': (e) => this.#review(e.detail),
          'app-show-compare': () => (this.#screen.value = 'compare'),
          'app-compare': (e) => {
            this.#screen.value = 'compare';
            void store.run(() => store.startCompare(e.detail));
          },
        },
      }),
      screen === 'new-project' &&
        h(NewProjectScreen, {
          key: 'new-project',
          model: {
            presets: state.presets,
            aiName: (preset) => (preset.provider ? store.aiName(preset.provider) : ''),
            pickFolder: this.model.pickFolder,
            inspect: this.model.inspect,
            create: async (presetId, folder, name) => {
              // 「既存のフォルダで始める」：書いた目的・依頼を失わないように、新しい会話の入力欄に移す（D-69①）
              const run = state.firstRun;
              const written = run?.step === 'purpose' || run?.step === 'request' ? run.request || run.goal : '';
              await store.createProject(presetId, folder, name);
              if (written) store.suggest(written);
              this.#screen.value = 'chat';
            },
            voice: state.settings && voiceLine(state.settings, 'project', daySeed()),
            openProject: (projectId) => {
              this.#screen.value = 'chat';
              // 一覧のいちばん上（最近）の会話を開く。会話がなければプロジェクトだけ
              const latest = state.projects.find((p) => p.id === projectId)?.threads[0]?.id ?? null;
              void store.run(() => store.select(projectId, latest));
            },
          },
          on: {
            'app-close': () => this.#home(),
            'app-first-run': () => void this.#fromPurpose(),
          },
        }),
      // SC-01 手順1：初回は計測の同意を聞く（ほかの確認より先）
      consentShown &&
        h(ConsentDialog, {
          key: 'consent',
          model: { decide: (consent) => store.run(() => store.setConsent(consent)).then(() => {}) },
          on: { 'ui-dismiss': () => (this.#consentLater.value = true) },
        }),
      // 同意を聞き終えてから、新しい版を知らせる
      updateShown &&
        state.update &&
        h(UpdateDialog, {
          key: 'update',
          model: {
            update: state.update,
            open: async () => {
              const channel = state.update?.channel ?? 'stable';
              store.closeUpdate();
              await this.model.openDownloadPage(channel);
            },
            later: () => store.run(() => store.laterUpdate()).then(() => {}),
          },
          on: { 'ui-dismiss': () => store.closeUpdate() },
        }),
      approvalShown &&
        approval &&
        h(ApprovalDialog, {
          key: approval.id,
          model: {
            approval,
            ai: store.aiName(store.thread(approval.threadId)?.provider),
            decide: (decision, remember) => store.run(() => store.respond(approval.id, decision, remember)),
          },
          on: { 'ui-dismiss': () => (this.#dismissed.value = approval.id) },
        }),
      state.gitTrust &&
        h(ConfirmDialog, {
          key: 'git-trust',
          model: {
            title: this.t('git.trust.title'),
            text: this.t('MSG-C-017', { 項目: state.gitTrust.items }),
            action: this.t('git.trust.yes'),
            cancel: this.t('git.trust.no'),
            run: () => store.trustGit(),
          },
          on: { 'ui-dismiss': () => store.closeGitTrust() },
        }),
      state.withdrawnSkin &&
        h(ConfirmDialog, {
          key: 'withdrawn',
          model: {
            title: this.t('device.skin.withdrawnTitle'),
            text: this.t('MSG-I-010', { スキン名: state.withdrawnSkin }),
            action: this.t('device.skin.choose'),
            cancel: this.t('device.close'),
            run: async () => {
              this.#openSettings('skin');
              await store.run(() => store.markSkinsSeen());
            },
          },
          on: { 'ui-dismiss': () => void store.run(() => store.markSkinsSeen()) },
        }),
      !this.#online.value && h('p', { key: 'offline', class: 'offline', attrs: { role: 'status' } }, this.t('MSG-I-001')),
      state.notice && h(Toast, { key: 'toast', model: { text: state.notice }, on: { 'ui-dismiss': () => store.notify(''), 'ui-placed': (e) => (this.#noticeBottom.value = e.detail) } }),
    ];
  }
  /** 動きを減らす設定・遅い PC・窓が隠れているときは、回さない（NFR-9） */
  #flat(): boolean {
    return isSlowPc() || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  /** 最初の切り替えが引っかからないように、手が空いたときに用意しておく */
  #warm(): void {
    const onToday = this.#screen.value === 'today';
    const timer = setTimeout(
      () =>
        requestIdleCallback(() => {
          // 切り替えた・今日を開いたあとは、もう用意は要らない
          const wanted = () => this.isConnected && this.#turn === 0 && !this.#dedicated();
          const { state } = this.model.store!;
          void (async () => {
            if (wanted() && !this.#flat()) await warmCube();
            if (!onToday && shownModes(state).includes('shishoai')) await warmToday(gateOf(state), () => wanted() && this.#screen.value !== 'today');
          })();
        }),
      onToday ? WARM_AFTER_TODAY_MS : 0,
    );
    this.addCleanup(() => clearTimeout(timer));
  }
  /** キーで作業空間へ移る。出していない使い方・切替の無い画面・確認の窓が出ているときは何もしない（false） */
  #openByKey(workspace: UsageMode): boolean {
    const { state } = this.model.store!;
    const firstUsage = this.#screen.value === 'usage' && this.#usageFrom === 'first';
    if (!shownModes(state).includes(workspace) || this.#dedicated() || firstUsage || modalOpen()) return false;
    void this.#switchTo(workspace === 'shishoai' ? 'work' : workspace);
    return true;
  }
  /**
   * 作業空間を切り替える（2.4.3、AT-048）。サイコロの面が回って次の面が正面に来る。
   * 動きを減らす設定・遅い PC・同じ面の中では、回さずに切り替える
   */
  async #switchTo(face: Face): Promise<void> {
    const until = performance.now() + SWITCH_MS;
    const from = this.#screen.value;
    const next: Screen = face === 'work' ? 'chat' : face;
    const direction = cubeDirection(FACES.indexOf(faceOf(from)), FACES.indexOf(face));
    const turn = ++this.#turn;
    if (!direction || this.#flat()) {
      this.#turning.value = false;
      this.#screen.value = next;
      return;
    }
    // 待っている間に、別の切り替えや別の画面への移動があったら、そちらを優先する
    const stale = () => turn !== this.#turn || this.#screen.value !== from;
    try {
      // サービスの画面は殻が窓の上に重ねて出すので、HTML といっしょには回せない。写しに替えてから回し、止まったら本物を出す
      if (isService(from) || isService(next)) await this.#snap(isService(from) ? from : null, isService(next) ? next : null);
      if (stale()) return;
      this.#turning.value = true;
      await drawn();
      await turnCube(
        direction,
        async () => {
          if (stale()) return;
          this.#screen.value = next;
          await drawn();
        },
        until,
        (gaps) => this.#measure(gaps),
      );
    } finally {
      if (turn === this.#turn) this.#turning.value = false;
    }
  }
  async #snap(from: ServiceId | null, next: ServiceId | null): Promise<void> {
    const taking = this.model.snapService(next).then(async (jpeg) => {
      const picture = jpeg && (await createImageBitmap(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' })));
      if (!from) return;
      this.#pictures.get(from)?.close();
      if (picture) this.#pictures.set(from, picture);
      else this.#pictures.delete(from);
    });
    // 写しが撮れなくても切り替えは止めない
    await Promise.race([taking.catch(() => {}), new Promise((resolve) => setTimeout(resolve, SNAP_MS))]);
  }
  /** 回っている間のコマが遅い PC では、次から回さない（NFR-9）。1回では短いので、決まるまでためる */
  #measure(gaps: readonly number[]): void {
    this.#gaps.push(...gaps);
    const pace = framePace(this.#gaps);
    if (pace === null) return;
    this.#gaps = [];
    if (pace === 'slow') markSlowPc();
  }
  async #pick(card: TodayCard, order: number): Promise<void> {
    const store = this.model.store!;
    if (card.kind === 'weekly_review') {
      // 先週のふりかえり（SC-17）。開いたら今日の段取りから外れる
      await store.run(() => store.recordToday(card, order));
      this.#reviewWeek = card.weekStart;
      this.#screen.value = 'review';
      return;
    }
    if (!('threadId' in card)) {
      // サービスのカード：そのサービスの作業空間で、カードのリンク（無料で始めるならトップ）を開く（FR-16）
      await store.run(() => store.recordToday(card, order));
      if (card.kind !== 'try_free') await this.model.openServiceUrl(card.url);
      this.#screen.value = card.service;
      return;
    }
    // Esc で閉じていた許可も、カードから入れば開き直す
    this.#dismissed.value = '';
    if (await store.run(() => store.pickToday(card, order))) this.#screen.value = 'chat';
  }
  /** 会話に出たリンク（FR-16、D-70③）。開けなければ会話に残って知らせる */
  async #openLink({ service, name, url }: FoundLink): Promise<void> {
    if (await this.model.openServiceUrl(url).catch(() => false)) await this.#switchTo(service);
    else this.model.store?.notify(this.t('conversation.openFailed', { サービス名: name }));
  }
  /** 作業セットを開いた：関連の画面はサービスの作業空間に読み込むだけにして、指示の入った会話を前に出す（FR-27） */
  async #openWorkSet(links: readonly WorkSetLink[]): Promise<void> {
    // 会話はもう作って選んである。関連の画面が開けなくても会話へ進み、開けなかったことだけ知らせる
    const opened = await Promise.allSettled(links.map((link) => this.model.openServiceUrl(link.url, true)));
    this.#screen.value = 'chat';
    if (opened.some((r) => r.status === 'rejected' || r.value !== true)) this.model.store?.notify(this.t('worksets.openFailed'));
  }
  /** 横の窓の置き場（FR-61）。窓を持つサービスだけ、作業空間を開いたときに読む */
  #panelSlot(service: ServiceId): PanelSlot | null {
    const store = this.model.store!;
    const { state } = store;
    if (!isPanelService(service)) return null;
    if (state.panel?.service !== service) {
      if (this.#panelAsked !== service) void store.run(() => store.panel.load(service));
      this.#panelAsked = service;
      return null;
    }
    const { info } = state.panel;
    if (!info) return null;
    return {
      isOpen: info.isOpen,
      width: info.width,
      change: (change) => void store.run(() => store.panel.set(change)),
      model: {
        state,
        store,
        name: SERVICE_DEFINITIONS[service].name,
        login: () => void store.run(() => store.login(service)),
        link: () => void store.run(() => store.linkService(service)),
      },
    };
  }
  #panelAsked: ServiceId | null = null;
  #workspaceRequest(request: WorkspaceRequest): void {
    const store = this.model.store!;
    if (!shownModes(store.state).includes(request.service)) return;
    if (request.kind === 'aiLink') {
      this.#openSettings('account');
      return;
    }
    if (request.kind !== 'ai') {
      const { service } = request;
      if (!isPanelService(service)) return;
      if (request.kind === 'draftSaved') return store.panel.draftSaved(service, request.draftId, request.version);
      if (request.kind === 'screen') return void store.run(() => store.panel.screen(service, request.sight));
      store.panel.about(request.topic);
      void store.run(async () => {
        if (store.state.panel?.service !== service) await store.panel.load(service);
        await store.panel.invite();
      });
      return;
    }
    void store.run(async () => {
      const result = await store.takeServiceRequest(request.service, request.requestId);
      if (result === 'grant') this.#openSettings('account');
      else if (result === 'project') this.#screen.value = 'new-project';
    });
  }
  /** やりたいことから始める案内を出す。終わった・飛ばした人は最初から */
  async #fromPurpose(): Promise<void> {
    const store = this.model.store!;
    if (stageOf(store.state) || (await store.run(() => store.restartFirstRun()))) this.#screen.value = 'start';
  }
  /** AI をつなぐ画面を出す。戻る先は、開くたびに決める */
  #connect(from: 'settings' | 'chat' | 'start'): void {
    this.#connectFrom = from;
    this.#screen.value = 'connect';
  }
  #openSettings(row: 'skin' | 'account' | null): void {
    this.#settingsRow = row;
    this.#screen.value = 'settings';
  }
  #review(approvalId: string): void {
    const store = this.model.store!;
    const thread = store.thread(store.state.approvals.find((a) => a.id === approvalId)?.threadId);
    this.#dismissed.value = '';
    if (thread) void store.run(() => store.select(thread.projectId, thread.id));
  }
}
define(AppShell);
