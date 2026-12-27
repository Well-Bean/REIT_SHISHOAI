/**
 * SODATEAI・TSUGIMO の作業空間に、各サービスの Web 画面をそのまま出す（FR-14、3.6.1、D-51⑤）。
 * サービスごとの差は ServiceRegistry の定義だけで、ここはサービスの名前を知らない。
 * - 画面はトップレベルの WebContentsView に出し、iframe に埋め込まない
 * - サービスごとに別のセッション（Cookie・保存）にし、SHISHOAI の画面とも混ぜない
 * - Node 統合なし・sandbox・contextIsolation。preload は、定義で橋渡しを使うサービス（workspaceBridge）にだけ、
 *   決めた形の橋渡し（service-preload.ts、FR-33・SODATEAI D86）を渡す
 * - 読み込めなかった画面（つながらない・5xx）は出さずに隠し、SHISHOAI の画面が案内と「もう一度つなぐ」を出す（SC-05 PT-04、NFR-1）
 * - 移れる・開けるのは ServiceRegistry.navigation の決まりどおり。カメラ・通知などの許可はすべて断る。
 *   コピー（クリップボードへ書く）だけは、そのサービスの一番上の画面に許す（D-74）。読み取りは許さない
 */
import { session, shell, WebContentsView, type BaseWindow, type Session, type WebContents, type WebFrameMain } from 'electron';
import { SERVICE_IDS, type ServiceId, type ServiceRegistry } from '#contracts/desktop-link';
import type { UsageMode } from '#contracts/dto';
import { workspaceOfKey } from '#contracts/workspace-keys';
import { WORKSPACE_ARG, WORKSPACE_CHANNEL, type WorkspaceNews } from './workspace-bridge.ts';

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Chromium の「途中でやめた」。別の場所へ移ったときや、移動を止めたときに出る */
const ERR_ABORTED = -3;

/** 画面から受け取った大きさを確かめる（整数で、窓に収まる範囲） */
export function checkBounds(value: unknown): Bounds | null {
  if (typeof value !== 'object' || value === null) return null;
  const b = value as Record<string, unknown>;
  const ok = (n: unknown, min: number) => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= 16_384;
  if (!ok(b['x'], 0) || !ok(b['y'], 0) || !ok(b['width'], 1) || !ok(b['height'], 1)) return null;
  return { x: b['x'] as number, y: b['y'] as number, width: b['width'] as number, height: b['height'] as number };
}

export class ServiceViews {
  readonly #registry: ServiceRegistry;
  readonly #window: () => BaseWindow | null;
  /** 画面に、そのサービスの作業空間へ切り替えるよう頼む（もう一方のサービスへのリンク FR-16、ログインから戻ったとき） */
  readonly #onOpen: (service: ServiceId) => void;
  /** 画面を読み込めなかった（true）・読み込めた（false）を伝える */
  readonly #onFailed: (service: ServiceId, failed: boolean) => void;
  /** サービスの画面の中で、作業空間へ移るキー（⌘／Ctrl＋1〜3）が押された */
  readonly #onKey: (workspace: UsageMode) => void;
  /** 作業空間の橋渡しの preload（service-preload.cjs）の場所 */
  readonly #bridgePreload: string;
  readonly #sessions = new Map<ServiceId, Session>();
  readonly #views = new Map<ServiceId, WebContentsView>();
  #shown: ServiceId | null = null;
  /** 読み込めなかった場所。「もう一度つなぐ」はここを開き直す */
  readonly #failed = new Map<ServiceId, string>();

  constructor(deps: {
    registry: ServiceRegistry;
    window: () => BaseWindow | null;
    onOpen: (service: ServiceId) => void;
    onFailed: (service: ServiceId, failed: boolean) => void;
    onKey: (workspace: UsageMode) => void;
    bridgePreload: string;
  }) {
    this.#registry = deps.registry;
    this.#window = deps.window;
    this.#onOpen = deps.onOpen;
    this.#onFailed = deps.onFailed;
    this.#onKey = deps.onKey;
    this.#bridgePreload = deps.bridgePreload;
    for (const id of SERVICE_IDS) {
      const s = session.fromPartition(`persist:service-${id}`);
      const allows = (permission: string, details: { isMainFrame: boolean; requestingUrl?: string }) =>
        permission === 'clipboard-sanitized-write' && details.isMainFrame && this.#isHome(id, details.requestingUrl ?? '');
      s.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allows(permission, details)));
      s.setPermissionCheckHandler((_contents, permission, _origin, details) => allows(permission, details));
      this.#sessions.set(id, s);
    }
  }

  /** そのサービスの画面か（app の web-contents-created で、移動を止めない相手を見分ける） */
  serviceOf(contents: WebContents): ServiceId | null {
    for (const [id, s] of this.#sessions) if (contents.session === s) return id;
    return null;
  }

  /**
   * 橋渡し（FR-33）を呼んだ枠が、橋渡しを渡したサービスの画面の一番上の枠で、そのサービスのオリジンを出していて、
   * その作業空間が前に出ていて、窓がフォーカスされているか。そうならそのサービス、違えば null
   * （サービスの中の枠〔決済の部品など〕・移った先のほかのページ・隠れている画面・本人が見ていないときは受けない）
   * watched を false にすると、前に出ているか・フォーカスは見ない（窓を離れた拍子に残した下書き・見えているものの知らせ。AI を始める合図は、見ているときだけ通す）
   */
  bridgeOf(frame: WebFrameMain | null, watched = true): ServiceId | null {
    if (!frame || (watched && !this.#window()?.isFocused())) return null;
    for (const [id, view] of this.#views) {
      if (!this.#registry.get(id).workspaceBridge || frame !== view.webContents.mainFrame) continue;
      if (watched && (this.#shown !== id || this.#failed.has(id))) return null;
      return this.#isHome(id, frame.url) ? id : null;
    }
    return null;
  }
  #isHome(id: ServiceId, url: string): boolean {
    return URL.canParse(url) && new URL(url).origin === this.#registry.get(id).origin;
  }

  /** 横の窓の AI がしたことを、そのサービスの画面に知らせる（橋渡しの版2）。別の場所を出している画面には渡さない */
  tell(id: ServiceId, news: WorkspaceNews): boolean {
    const contents = this.#views.get(id)?.webContents;
    if (!contents || contents.isDestroyed() || !this.#registry.get(id).workspaceBridge || !this.#isHome(id, contents.getURL())) return false;
    contents.send(WORKSPACE_CHANNEL.news, news);
    return true;
  }

  /** 作業空間に出す。初めてなら作ってサービスのオリジンを開く */
  show(id: ServiceId, bounds: Bounds): void {
    const window = this.#window();
    if (!window) return;
    const view = this.#views.get(id) ?? this.#create(id);
    if (this.#shown && this.#shown !== id) this.#views.get(this.#shown)?.setVisible(false);
    if (!window.contentView.children.includes(view)) window.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(!this.#failed.has(id));
    this.#shown = id;
  }

  /** 作業空間から離れたら隠す（中身と状態は残す、2.4.3）。隠した画面がキーを受けていたら true */
  hide(): boolean {
    const view = this.#shown ? this.#views.get(this.#shown) : undefined;
    const focused = view?.webContents.isFocused() ?? false;
    view?.setVisible(false);
    this.#shown = null;
    return focused;
  }

  /**
   * サイコロの面に貼る写し（2.4.3）。いま出している画面を JPEG で返す（出していない・撮れないときは null）。
   * 写しはメモリの中だけで使い、どこにも保存しない。next は次に出すサービスで、回っている間に読み込みを始めておく
   */
  async snap(next: ServiceId | null): Promise<Uint8Array | null> {
    if (next && !this.#views.has(next)) this.#create(next);
    const id = this.#shown;
    const view = id && !this.#failed.has(id) ? this.#views.get(id) : undefined;
    if (!view) return null;
    const image = await view.webContents.capturePage().catch(() => null);
    return image && !image.isEmpty() ? image.toJPEG(85) : null;
  }

  /** 読み込めなかった画面を、同じ場所でもう一度読み込む。読み終わる（またはまた失敗する）まで待つ */
  async retry(id: ServiceId): Promise<void> {
    const url = this.#failed.get(id);
    const view = this.#views.get(id);
    if (url !== undefined && view) await this.#open(view.webContents, url);
  }

  /** 約束1：ブラウザでのログインから戻った。決まった場所なら、そのサービスの画面だけに渡し、その作業空間を前に出す */
  deliverCallback(url: string): ServiceId | null {
    const target = this.#registry.callbackTarget(url);
    if (!target) return null;
    this.#load(target.service, target.url);
    return target.service;
  }

  /** 約束6：許したオリジンの URL だけを、そのサービスの作業空間で開く。ほかは開かずに false */
  open(url: string, background = false): boolean {
    const target = this.#registry.ofUrl(url);
    if (!target) return false;
    this.#load(target.id, url, background);
    return true;
  }

  /** そのサービスの画面で開き、画面に作業空間の切り替えを頼む（background なら読み込むだけ） */
  #load(id: ServiceId, url: string, background = false): void {
    const view = this.#views.get(id);
    if (view) void this.#open(view.webContents, url);
    else this.#create(id, url);
    if (!background) this.#onOpen(id);
  }

  /** 読み込みの失敗は #watch が扱うので、ここでは待つだけにする */
  async #open(contents: WebContents, url: string): Promise<void> {
    await contents.loadURL(url).catch(() => {});
  }

  /** 本体の枠を読み込めたかを見る。サービスの中の枠の失敗と、途中でやめた読み込み（ERR_ABORTED）は数えない */
  #watch(id: ServiceId, contents: WebContents): void {
    contents.on('did-fail-load', (_event, code, _text, url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) this.#settle(id, url);
    });
    contents.on('did-navigate', (_event, url, status) => this.#settle(id, status >= 500 ? url : null));
  }
  #settle(id: ServiceId, failedUrl: string | null): void {
    const before = this.#failed.has(id);
    if (failedUrl === null) this.#failed.delete(id);
    else this.#failed.set(id, failedUrl);
    const failed = failedUrl !== null;
    if (before === failed) return;
    if (this.#shown === id) this.#views.get(id)?.setVisible(!failed);
    this.#onFailed(id, failed);
  }

  /** 移動・新しい窓・リンクの扱いを1か所で決める */
  #route(id: ServiceId, url: string): boolean {
    const decision = this.#registry.navigation(id, url);
    if (decision.kind === 'stay') return true;
    if (decision.kind === 'switch') this.#load(decision.service, url);
    else if (decision.kind === 'browser') void shell.openExternal(url);
    return false;
  }

  #create(id: ServiceId, url = `${this.#registry.get(id).origin}/`): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        session: this.#sessions.get(id)!,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        ...this.#bridge(id),
      },
    });
    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      // 新しい窓は作らない。同じサービスなら今の画面で開く
      if (this.#route(id, url)) void this.#open(contents, url);
      return { action: 'deny' };
    });
    // 本体の枠の移動だけを見る（サービスの中の枠〔決済の部品など〕はサービスの決めたまま）
    contents.on('will-navigate', (event) => {
      if (!this.#route(id, event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && !this.#route(id, event.url)) event.preventDefault();
    });
    contents.on('before-input-event', (event, input) => {
      const workspace = input.type === 'keyDown' ? workspaceOfKey({ ...input, repeat: input.isAutoRepeat }) : null;
      if (!workspace) return;
      event.preventDefault();
      this.#onKey(workspace);
    });
    this.#watch(id, contents);
    view.setVisible(false);
    this.#views.set(id, view);
    void this.#open(contents, url);
    return view;
  }

  /** 橋渡しを使うサービスだけに、決めた preload とサービスの名前を渡す（FR-33、SODATEAI D86 (1)） */
  #bridge(id: ServiceId): { preload?: string; additionalArguments?: string[] } {
    if (!this.#registry.get(id).workspaceBridge) return {};
    return { preload: this.#bridgePreload, additionalArguments: [`${WORKSPACE_ARG}${id}`] };
  }
}
