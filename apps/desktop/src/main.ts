/** Electron の殻。窓を出し、AI Runtime を動かすだけにする。 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, session, shell, type IpcMainInvokeEvent } from 'electron';
import { ENTRIES, type Entry, type ProviderId } from '#contracts/dto';
import { APP_ORIGIN } from '#contracts/methods';
import { ACCOUNT, SERVICE_IDS, ServiceRegistry, type ServiceId } from '#contracts/desktop-link';
import { sightOf } from '#contracts/panel-sight';
import { RequestGate } from '#contracts/request-gate';
import { ENDPOINTS } from '#contracts/service';
import { registerAppScheme, serveApp } from './app-protocol.ts';
import { readEntryMark } from './entry-mark.ts';
import { readOpenPhase2, readOpenServices } from '#runtime/open-services';
import { CHANNEL, COPY_MAX, NOTICE_MAX, type GuidePage } from './bridge.ts';
import { RuntimeHost } from './runtime-host.ts';
import { checkBounds, ServiceViews } from './service-views.ts';
import { draftChangeOf, isRequestId, newsOf, topicOf, WORKSPACE_CHANNEL, type WorkspaceRequest } from './workspace-bridge.ts';

/** 開いてよい公式のページ。画面から URL は受け取らない */
const GUIDES: Record<ProviderId, Record<GuidePage, string>> = {
  claude_code: { install: 'https://code.claude.com/docs/ja/setup', plans: 'https://claude.com/pricing' },
  codex: { install: 'https://learn.chatgpt.com/docs/codex/cli', plans: 'https://chatgpt.com/pricing/' },
};

const dist = join(import.meta.dirname, '..');
let runtime: RuntimeHost | null = null;
let window: BrowserWindow | null = null;
/** SODATEAI・TSUGIMO の作業空間の画面（Phase 1b の間だけ作る） */
let services: ServiceViews | null = null;
/** 作業空間からの依頼を、同じものは1回・続けては受けない（FR-33） */
const requestGate = new RequestGate();
/** 「AI とつなぐ」を開く頼みも、続けては受けない（画面を何度も切り替えさせない） */
const linkGate = new RequestGate(5_000, 30, 0);
/** 閉じる前に書きかけを残させるのを待つ長さ。画面が固まっていても、閉じられるようにする */
const KEEP_TIMEOUT_MS = 1500;
/** 画面が書きかけを残し終えた */
let kept: () => void = () => {};
/** 終える用意の途中（書きかけを残し、Runtime を止める）。もう一度終了を押されても、途中では終えない */
let leaving: Promise<void> | null = null;
let left = false;
/** 窓ができる前に届いたログインの戻り（約束1） */
let pendingCallback: string | null = null;

registerAppScheme();
app.setName('SHISHOAI');
app.setAppUserModelId('com.reit-platform.shishoai');
// 開発と試験のときだけ、保存先や AI を別にできる
const testEnv = app.isPackaged ? {} : process.env;
app.setPath('userData', testEnv['SHISHOAI_DATA_DIR'] ?? join(app.getPath('appData'), 'SHISHOAI'));
/** SHISHOAI サービスの場所。試験のときは手元の代わりに向ける */
const apiUrl = testEnv['SHISHOAI_API_URL'] ?? ENDPOINTS.api;
const siteUrl = testEnv['SHISHOAI_SITE_URL'] ?? ENDPOINTS.site;
/** RE:IT アカウントの場所（Phase 1b、D-28）。試験のときは偽の認証サービスに向ける */
const accountUrl = testEnv['SHISHOAI_ACCOUNT_URL'] ?? ACCOUNT.origin;
/**
 * Phase 1b（SODATEAI・TSUGIMO の作業空間、D-51）を開けるサービス（D-53）。0.1.0 は閉じたまま配り、運営が開ける。
 * 運営が /operator.json で開けたサービスを、AI Runtime が写しに残す。殻は起動のときにそれを読み、変わったら次の起動から効かせる。
 * 開発と試験のときだけ、SHISHOAI_OPEN_SERVICES=sodateai（カンマ区切り）で選ぶか、SHISHOAI_PHASE_1B=1 ですべて開ける
 */
const OPEN_SERVICES: readonly ServiceId[] = (() => {
  const chosen = testEnv['SHISHOAI_OPEN_SERVICES'];
  if (chosen !== undefined) return SERVICE_IDS.filter((id) => chosen.split(',').includes(id));
  if (testEnv['SHISHOAI_PHASE_1B'] === '1') return [...SERVICE_IDS];
  return readOpenServices(app.getPath('userData'));
})();
const PHASE_1B = OPEN_SERVICES.length > 0;
/**
 * Phase 2（週のふりかえり・作業セットなど）を開けているか（D-56）。先行公開の版は閉じたまま配り、運営が /operator.json の openPhase2 で開ける。
 * 開発と試験のときだけ、SHISHOAI_PHASE_2=1 で開ける。開けても、使うサービスが閉じている機能は出さない
 */
const PHASE_2: boolean = testEnv['SHISHOAI_PHASE_2'] !== undefined ? testEnv['SHISHOAI_PHASE_2'] === '1' : readOpenPhase2(app.getPath('userData'));
/** サービスの場所（約束5・6）。試験のときは偽のサービスに向ける */
const serviceOrigins: Partial<Record<ServiceId, string>> = {};
for (const id of SERVICE_IDS) {
  const origin = testEnv[`SHISHOAI_${id.toUpperCase()}_URL`];
  if (origin) serviceOrigins[id] = origin;
}
const registry = new ServiceRegistry(serviceOrigins, OPEN_SERVICES);
/**
 * 入口の印（2.4.10、OQ-24）。開発と試験のときは SHISHOAI_ENTRY で渡す。
 * Windows の配布物では、インストーラが残した印を読む（D-70④）。Mac と、分からないときは unknown で、画面が SC-14 を出す
 */
const entry: Entry = (ENTRIES as readonly string[]).includes(testEnv['SHISHOAI_ENTRY'] ?? '') ? (testEnv['SHISHOAI_ENTRY'] as Entry) : app.isPackaged && process.platform === 'win32' ? readEntryMark(process.resourcesPath) : 'unknown';

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
    // Windows・Linux はログインの戻り（shishoai://）が2つ目の起動の引数で届く
    const callback = argv.find((arg) => arg.startsWith('shishoai://'));
    if (PHASE_1B && callback) receiveCallback(callback);
  });
  if (PHASE_1B) {
    // 配布物でだけ OS に戻り先を登録する（開発中の Electron を登録しない）
    if (app.isPackaged) app.setAsDefaultProtocolClient('shishoai');
    // Mac はログインの戻りがこの知らせで届く
    app.on('open-url', (event, url) => {
      event.preventDefault();
      receiveCallback(url);
    });
    const callback = process.argv.find((arg) => arg.startsWith('shishoai://'));
    if (callback) pendingCallback = callback;
  }
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    // サービスの画面の移動と新しい窓は ServiceViews が約束どおりに決める（D-51⑤⑥）
    if (services?.serviceOf(contents)) return;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (left || (!runtime && !leaving)) return;
    event.preventDefault();
    leaving ??= leave().finally(() => {
      left = true;
      app.quit();
    });
  });
  void app.whenReady().then(start);
}

/** 書きかけを残すのは Runtime なので、画面が残し終えてから止める（D-70①） */
async function leave(): Promise<void> {
  await keepWriting();
  const closing = runtime;
  runtime = null;
  await closing?.stop();
}
/** 画面に書きかけを残させ、終わるのを待つ */
async function keepWriting(): Promise<void> {
  const contents = window?.webContents;
  if (!contents || contents.isDestroyed() || contents.isCrashed()) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, KEEP_TIMEOUT_MS);
    kept = () => {
      clearTimeout(timer);
      resolve();
    };
    contents.send(CHANNEL.leaving);
  });
}

/** 移した先のドライブが無いなど、ドキュメントの場所が取れない PC でも起動は止めない（Runtime がホームの下を使う） */
function documentsFolder(): string | undefined {
  try {
    return app.getPath('documents');
  } catch {
    return undefined;
  }
}

function start(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  serveApp(join(dist, 'ui'));
  runtime = new RuntimeHost({
    entry: join(dist, 'runtime', 'main.js'),
    dbFile: join(app.getPath('userData'), 'shishoai.db'),
    version: app.getVersion(),
    fakeAis: Number(testEnv['SHISHOAI_FAKE_AI'] ?? 0),
    cliDir: testEnv['SHISHOAI_CLI_DIR'],
    home: testEnv['SHISHOAI_HOME'],
    secretService: testEnv['SHISHOAI_SECRET_SERVICE'],
    // 初回の作業フォルダを作る既定の場所（D-69③）。試験は本物のドキュメントに触らない
    documents: testEnv['SHISHOAI_DOCUMENTS'] ?? documentsFolder(),
    apiUrl,
    siteUrl,
    accountUrl,
    serviceOrigins,
    openServices: [...OPEN_SERVICES],
    openPhase2: PHASE_2,
    // 試験のときだけ、時計を日単位で進める（配布物では testEnv が空）
    nowOffsetMs: Number(testEnv['SHISHOAI_NOW_OFFSET_DAYS'] ?? 0) * 24 * 60 * 60 * 1000,
    // Skills の配布の置き場と署名の公開鍵（開発と試験のときだけ。偽の置き場、OQ-44）
    skillsUrl: testEnv['SHISHOAI_SKILLS_URL'],
    skillsPublicKey: testEnv['SHISHOAI_SKILLS_PUBLIC_KEY'],
    skillsAdminUrl: testEnv['SHISHOAI_SKILLS_ADMIN_URL'],
    // 運営の機能（D-54）。配布したアプリでも、運営が SHISHOAI_OPERATOR=1 で起動したときは出す。
    // 出すだけで、配れるのは運営の鍵と Access の通行証がある PC だけ（置き場が公開鍵と通行証で確かめる）
    operator: process.env['SHISHOAI_OPERATOR'] === '1',
  });
  handle(CHANNEL.connection, async () => {
    const endpoint = await runtime?.connection();
    return endpoint ? { ...endpoint, phase1b: PHASE_1B, services: [...OPEN_SERVICES], origins: Object.fromEntries(OPEN_SERVICES.map((id) => [id, registry.get(id).origin])), phase2: PHASE_2, entry } : null;
  });
  handle(CHANNEL.pickFolder, async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  // 初回に AI へ渡す資料（D-69②）。選んだ場所を返すだけで、写しを作るのは始めるときの Runtime
  handle(CHANNEL.pickFiles, async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'] });
    return result.canceled ? [] : result.filePaths;
  });
  // 本人が「写す」を押した成果の文を、クリップボードに入れる（読むことはしない）
  handle(CHANNEL.copyText, (text) => {
    if (typeof text !== 'string' || text === '' || text.length > COPY_MAX) return false;
    clipboard.writeText(text);
    return true;
  });
  handle(CHANNEL.pickSkillFile, async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters: [{ name: 'Skills（zip）', extensions: ['zip'] }] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle(CHANNEL.pickKeyBackup, async (mode) => {
    const filters = [{ name: '鍵の控え（pem）', extensions: ['pem'] }];
    if (mode === 'open') {
      const result = await dialog.showOpenDialog(window!, { properties: ['openFile'], filters });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }
    if (mode !== 'save') return null;
    const result = await dialog.showSaveDialog(window!, { defaultPath: 'shishoai-skills-key.pem', filters, properties: ['createDirectory', 'showOverwriteConfirmation'] });
    // 上書きはしない（Runtime も同じ名前があれば断る）
    return result.canceled || !result.filePath || existsSync(result.filePath) ? null : result.filePath;
  });
  handle(CHANNEL.openGuide, async (arg) => {
    const { provider, page = 'install' } = (arg ?? {}) as { provider?: unknown; page?: unknown };
    if (typeof provider !== 'string' || !Object.hasOwn(GUIDES, provider) || (page !== 'install' && page !== 'plans')) return;
    await shell.openExternal(GUIDES[provider as ProviderId][page]);
  });
  // 新しい版のダウンロードページ（D-19）。開く場所は画面から受け取らず、ここで決める
  handle(CHANNEL.openDownloadPage, async (channel) => {
    await shell.openExternal(channel === 'beta' ? `${siteUrl}/?channel=beta` : `${siteUrl}/`);
  });
  // RE:IT アカウントのログイン（API-SVC-01）。認証サービスのオリジンの場所だけを開く
  handle(CHANNEL.openAccountPage, async (url) => {
    if (typeof url !== 'string' || url.length > 4000) return false;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.origin !== new URL(accountUrl).origin || parsed.username || parsed.password) return false;
    await shell.openExternal(parsed.toString());
    return true;
  });
  // OS の通知（F-APV-04）。画面からは文だけを受け取り、長さを確かめる。押すと窓を前に出す
  handle(CHANNEL.notify, (arg) => {
    const { title, body } = (arg ?? {}) as { title?: unknown; body?: unknown };
    if (typeof title !== 'string' || typeof body !== 'string' || title.length > NOTICE_MAX.title || body.length > NOTICE_MAX.body) return false;
    if (!Notification.isSupported()) return false;
    const notice = new Notification({ title, body });
    notice.on('click', () => {
      if (window?.isMinimized()) window.restore();
      window?.show();
      window?.focus();
    });
    notice.show();
    return true;
  });
  handle(CHANNEL.left, () => kept());
  handle(CHANNEL.watching, () => !!window && window.isVisible() && !window.isMinimized() && window.isFocused());
  // サービスの作業空間（FR-14、D-51⑤）。どのサービスかと場所だけを受け取り、開く場所は殻が決める
  handle(CHANNEL.showService, (arg) => {
    const { service, bounds } = (arg ?? {}) as { service?: unknown; bounds?: unknown };
    const box = checkBounds(bounds);
    if (!services || typeof service !== 'string' || !isOpen(service) || !box) return false;
    services.show(service as ServiceId, box);
    return true;
  });
  // サービスの画面がキーを受けていたら、SHISHOAI の画面に返す（隠れた画面に打ち込ませない）
  handle(CHANNEL.hideService, () => {
    if (services?.hide()) window?.webContents.focus();
  });
  // サイコロの面に貼る写し（2.4.3）。次に出すサービスの名前だけを受け取る
  handle(CHANNEL.snapService, (next) => services?.snap(typeof next === 'string' && isOpen(next) ? next : null) ?? null);
  handle(CHANNEL.retryService, async (service) => {
    if (typeof service === 'string' && isOpen(service)) await services?.retry(service as ServiceId);
  });
  handle(CHANNEL.openServiceUrl, (arg) => {
    const { url, background } = (arg ?? {}) as { url?: unknown; background?: unknown };
    return typeof url === 'string' && url.length <= 2000 && services ? services.open(url, background === true) : false;
  });
  // サービスの決まった画面（FR-19・20）。画面からは名前だけを受け取り、場所は定義から作る
  handle(CHANNEL.openServicePage, async (arg) => {
    const { service, page } = (arg ?? {}) as { service?: unknown; page?: unknown };
    if (!services || typeof service !== 'string' || !isOpen(service)) return false;
    if (page === 'checkout') {
      await shell.openExternal(registry.endpoint(service as ServiceId, 'checkout'));
      return true;
    }
    if (page === 'login') return registry.hasPath(service as ServiceId, 'loginPage') ? services.open(registry.endpoint(service as ServiceId, 'loginPage')) : false;
    if (page === 'home') return services.open(`${registry.get(service as ServiceId).origin}/`);
    return page === 'results' ? services.open(registry.endpoint(service as ServiceId, 'results')) : false;
  });
  // 作業空間の橋渡し（FR-33、SODATEAI D86 (1)）。受けるのは、橋渡しを渡したサービスの画面からの、決めたもの（WORKSPACE_CHANNEL）だけ
  handleService(WORKSPACE_CHANNEL.requestAi, (service, requestId) => {
    if (!isRequestId(requestId) || !requestGate.admit(`${service}:${requestId}`, Date.now())) return false;
    return tellWorkspace({ kind: 'ai', service, requestId });
  });
  handleService(WORKSPACE_CHANNEL.openAiLink, (service) => linkGate.admit(String(Date.now()), Date.now()) && tellWorkspace({ kind: 'aiLink', service }));
  handleService(WORKSPACE_CHANNEL.openAiPanel, (service, raw) => {
    const topic = topicOf(raw);
    const told = topic !== null && registry.get(service).sidePanel && tellWorkspace({ kind: 'aiPanel', service, topic });
    // 本人が押したので、キーの行き先も右の画面から窓へ移す（すぐ書ける・送れるように）
    if (told) window?.webContents.focus();
    return told;
  });
  // 窓を離れた拍子に残した分も受ける（AI は動かさず、印だけ付く）
  handleService(
    WORKSPACE_CHANNEL.draftSaved,
    (service, raw) => {
      const change = draftChangeOf(raw);
      return change !== null && registry.get(service).sidePanel && tellWorkspace({ kind: 'draftSaved', service, ...change });
    },
    false,
  );
  // 見えているものの知らせは、窓を離れた拍子の分も受ける。AI を始める合図（cue）は、本人がその画面を見ているときだけ通す（SEC-061）
  handleService(
    WORKSPACE_CHANNEL.screen,
    (service, raw, watched) => {
      const sight = sightOf(raw, watched);
      return sight !== null && registry.get(service).sidePanel && tellWorkspace({ kind: 'screen', service, sight });
    },
    false,
  );
  handle(CHANNEL.tellService, (raw: unknown) => {
    const { service, news } = (raw ?? {}) as { service?: unknown; news?: unknown };
    const id = SERVICE_IDS.find((known) => known === service);
    const known = newsOf(news);
    return id !== undefined && known !== null && isOpen(id) && (services?.tell(id, known) ?? false);
  });
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  openWindow();
}

/** 開いているサービスの名前か（画面から受け取った文字を確かめる、D-53） */
function isOpen(service: string): service is ServiceId {
  return (OPEN_SERVICES as readonly string[]).includes(service);
}

/** 自分の画面の一番上の枠からの呼び出しだけを受ける。 */
function handle(channel: string, run: (arg: unknown) => unknown): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
    const frame = event.senderFrame;
    if (!frame || frame !== window?.webContents.mainFrame || !frame.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('forbidden');
    return run(arg);
  });
}

/**
 * 作業空間の画面（サービスの Web）からの呼び出しを受ける。橋渡しを渡したサービスの画面の一番上の枠で、
 * そのサービスのオリジンを出しているときだけ受け、どのサービスかは殻が決める（画面の言うサービス名は使わない）。
 * run の watched は、本人がその画面を見ているか（前に出ていて、窓がフォーカスされている）
 */
function handleService(channel: string, run: (service: ServiceId, arg: unknown, watched: boolean) => boolean, watched = true): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
    const service = services?.bridgeOf(event.senderFrame, watched) ?? null;
    if (!service || !isOpen(service)) throw new Error('forbidden');
    return run(service, arg, services?.bridgeOf(event.senderFrame) === service);
  });
}

/** SHISHOAI の窓の画面に、作業空間からの依頼を知らせる。窓が無ければ受けない */
function tellWorkspace(request: WorkspaceRequest): boolean {
  if (!window || window.webContents.isDestroyed()) return false;
  window.webContents.send(CHANNEL.workspaceRequest, request);
  return true;
}

function openWindow(): void {
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#0b0620',
    title: 'SHISHOAI',
    webPreferences: {
      preload: join(dist, 'desktop', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  window.once('ready-to-show', () => window?.show());
  let ready = false;
  window.on('close', (event) => {
    if (left || ready) return;
    event.preventDefault();
    // 終了の途中なら、残し終えたあとの終了がこの窓も閉じる
    if (leaving) return;
    const closing = window;
    void keepWriting().then(() => {
      ready = true;
      closing?.close();
    });
  });
  window.on('closed', () => {
    window = null;
    services = null;
  });
  void window.loadURL(`${APP_ORIGIN}/`);
  if (PHASE_1B) {
    services = new ServiceViews({
      registry,
      window: () => window,
      onOpen: (service) => window?.webContents.send(CHANNEL.serviceOpen, service),
      onFailed: (service, failed) => window?.webContents.send(CHANNEL.serviceFailed, service, failed),
      onKey: (workspace) => window?.webContents.send(CHANNEL.workspaceKey, workspace),
      bridgePreload: join(dist, 'desktop', 'service-preload.cjs'),
    });
    if (pendingCallback) receiveCallback(pendingCallback);
  }
}

/** 約束1：ブラウザでのログインから戻った。決まった形の戻り先だけを、そのサービスの画面に渡す */
function receiveCallback(url: string): void {
  if (!services) {
    pendingCallback = url;
    return;
  }
  pendingCallback = null;
  if (!services.deliverCallback(url)) return;
  if (window?.isMinimized()) window.restore();
  window?.focus();
}
