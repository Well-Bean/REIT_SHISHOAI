/** AI Runtime の組み立て。Electron に依存しないので、テストからもそのまま動かせる。 */
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { Logger, type LogSink } from '#core/logger';
import { ProviderRegistry, type ProviderAdapter } from '#providers/adapter';
import type { ProviderId } from '#contracts/dto';
import type { Env, LaunchSpec } from '#providers/process';
import { Account, deviceName } from './account.ts';
import { ServiceClient } from './service-client.ts';
import { WorkSets } from './work-sets.ts';
import { Reflections } from './reflections.ts';
import { AiGrants } from './ai-grants.ts';
import { ServiceLinks } from './service-links.ts';
import { ServiceRegistry, skillsDistOrigin, type ServiceId } from '#contracts/desktop-link';
import { AiConnections } from './ai-connections.ts';
import { Checkpoints } from './checkpoints.ts';
import { createLocate, findGit, type Locate } from './cli-locator.ts';
import { Database } from './database.ts';
import { EventBus } from './event-bus.ts';
import { GitTrust } from './git-trust.ts';
import { Git } from './git.ts';
import { GitWork } from './git-work.ts';
import { createHandlers } from './handlers.ts';
import { Journal } from './journal.ts';
import { checkKey, type CheckKey } from './key-check.ts';
import { Manifest } from './manifest.ts';
import { Models } from './models.ts';
import { Orchestrator } from './orchestrator.ts';
import { Panels } from './panels.ts';
import { ToolPort } from './tool-port.ts';
import { installerLine, installerSpec, type ProcessManager } from './process-manager.ts';
import { KeyringSecretStore, type SecretStore } from './secret-store.ts';
import { RuntimeServer } from './server.ts';
import { SkinCatalog } from './skin-catalog.ts';
import { Skills } from './skills.ts';
import { OperatorSkills } from './operator-skills.ts';
import { SkillOffers } from './skill-offers.ts';
import { Store } from './store.ts';
import { Terminals } from './terminals.ts';
import { Today } from './today.ts';
import { Telemetry } from './telemetry.ts';
import { readOpenGates, writeOpenGates } from './open-services.ts';
import { OperatorConfig } from './operator.ts';
import { Updates } from './updates.ts';
import { Support } from './support.ts';
import { WeeklyReviews } from './weekly.ts';
import { Usage } from './usage.ts';
import { SkillMaker } from './skill-maker.ts';
import { Compare } from './compare.ts';
import { FirstRuns } from './first-runs.ts';
import { PreviewFiles } from './preview.ts';
import { WorkTools, type OpenFile } from './work-tools.ts';
import { Workspace } from './workspace.ts';

const HOUR_MS = 60 * 60 * 1000;

export interface RuntimeOptions {
  dbFile: string;
  secret: string;
  version: string;
  adapters: readonly ProviderAdapter[];
  processes: ProcessManager;
  logSink: LogSink;
  /** モデル一覧ファイルの公開場所。無ければ同梱の版だけを使う（公開はスライス6） */
  manifestUrl?: string;
  refreshMs?: number;
  /** 運営がサインイン方式を止めた AI */
  disabledSignin?: readonly ProviderId[];
  /** SHISHOAI サービスの API（例 https://api.reit-platform.com/v1）。無ければ計測も問い合わせも送らない */
  apiUrl?: string;
  /** 版の情報・モデル一覧・運営の設定を置く場所 */
  siteUrl?: string;
  /** RE:IT アカウントの場所（既定は ACCOUNT.origin。試験は偽の認証サービス） */
  accountUrl?: string;
  /** SODATEAI・TSUGIMO の宛先（開発と試験のときだけ。偽のサービス） */
  serviceOrigins?: Partial<Record<ServiceId, string>>;
  /** この起動で開いているサービス（D-53）。殻が決めて渡す。省くとすべて（試験） */
  openServices?: readonly ServiceId[];
  /** この起動で Phase 2 を開けているか（D-56）。殻が決めて渡す。省くと閉じている */
  openPhase2?: boolean;
  /** Skills の配布の置き場（開発と試験のときだけ。偽の置き場） */
  skillsUrl?: string;
  /** 配る Skills の署名の公開鍵（開発と試験のときだけ。既定は SKILLS_DIST.publicKey） */
  skillsPublicKey?: string;
  /** 運営の受け口（開発と試験のときだけ。既定は SKILLS_DIST.adminOrigin） */
  skillsAdminUrl?: string;
  /** 運営の機能を出す（SHISHOAI_OPERATOR=1。鍵が無くても出す。D-54） */
  operator?: boolean;
  /** 運営の鍵・通行証・実名の置き場（既定は OS の資格情報ストア） */
  operatorSecrets?: SecretStore;
  /** RE:IT アカウントの更新用の鍵の置き場（既定は OS の資格情報ストア） */
  accountSecrets?: SecretStore;
  /** AI に渡した鍵の写し（取り消しに使う）。試験のときはメモリ */
  aiKeySecrets?: SecretStore;
  /** SHISHOAI 本体とサービスの接続の更新用の鍵（D-58②）。既定は OS の資格情報ストア */
  linkSecrets?: SecretStore;
  /** 計測を送る間隔（JOB-06、既定は6時間） */
  telemetryMs?: number;
  env?: Env;
  locate?: Locate;
  secrets?: SecretStore;
  checkKey?: CheckKey;
  openTerminal?: (spec: LaunchSpec) => void;
  openFile?: OpenFile;
  /** フォルダを OS の画面で開く。試験では記録するだけ */
  openFolder?: (folder: string) => void;
  /** null なら Git の無い PC として動く */
  gitFile?: string | null;
  signinPollMs?: number;
  /** 入れ方の1行を選ぶ OS（試験用。既定はこの PC） */
  platform?: NodeJS.Platform;
  /** Skills の置き場の基準（本人のホーム）。テストでは一時フォルダにする */
  home?: string;
  /** 資格情報ストアの置き場の名前。画面の試験のときだけ変える */
  secretService?: string;
  /** 本人の「ドキュメント」の場所。初回の作業フォルダを作る既定の場所（D-69③）。省くとホームの Documents */
  documents?: string;
  /** 同梱のスキンの代わり。アプリの更新で足す・取り下げるのを試す */
  skins?: readonly unknown[];
  /** 時計。日をまたぐ動きを試す */
  now?: () => number;
}

export interface RunningRuntime {
  port: number;
  /** たまった計測を今すぐ送る（試験用・終了前） */
  flushTelemetry(): Promise<void>;
  close(): Promise<void>;
}

export async function startRuntime(options: RuntimeOptions): Promise<RunningRuntime> {
  const log = new Logger(options.logSink);
  const db = new Database(options.dbFile);
  const store = new Store(db);
  const bus = new EventBus();
  const providers = new ProviderRegistry(options.adapters);
  const { processes, env = process.env } = options;
  const site = options.siteUrl ?? null;
  const manifest = new Manifest(store, options.manifestUrl ?? (site && `${site}/model-manifest.json`));
  const home = dirname(options.dbFile);
  const operator = new OperatorConfig(site && `${site}/operator.json`, {
    ...(options.disabledSignin && { disabledSignin: options.disabledSignin }),
    gates: readOpenGates(home),
    // 開けるサービスと Phase 2 は次の起動から効く（殻が読む写しを残す。D-53・D-56）
    onOpenGates: (gates) => {
      try {
        writeOpenGates(home, gates);
        log.info('operator.openGates', { services: gates.services.join(','), phase2: String(gates.phase2) });
      } catch {
        log.error('operator.openGates.failed');
      }
    },
  });
  const models = new Models({ store, bus, manifest });
  const connections = new AiConnections({
    store,
    bus,
    log,
    providers,
    processes,
    manifest,
    models,
    env,
    secrets: options.secrets ?? new KeyringSecretStore('api-key', options.secretService),
    locate: options.locate ?? createLocate(env),
    checkKey: options.checkKey ?? checkKey,
    openTerminal: options.openTerminal ?? ((spec) => processes.openTerminal(spec)),
    disabledSignin: () => operator.disabledSignin,
    signinPollMs: options.signinPollMs ?? 3000,
    installer: (installer, spawnEnv) => installerSpec(installer, options.platform ?? process.platform, spawnEnv),
    installerLine: (installer) => installerLine(installer, options.platform ?? process.platform),
  });
  const launch = (provider: ProviderId) => connections.launch(provider);
  const gitTrust = new GitTrust(store);
  const git = new Git({ trust: gitTrust, processes, env: process.env, file: options.gitFile === undefined ? findGit(process.env) : options.gitFile, home: join(home, 'worktrees') });
  const journal = new Journal(store, bus);
  const checkpoints = new Checkpoints({ store, log, git, home: join(home, 'checkpoints') });
  checkpoints.start();
  const now = options.now ?? Date.now;
  const usage = new Usage({ store, now, manifest, defaultModel: (p) => store.listCatalog(p).find((r) => r.available && r.isDefault)?.id ?? null });
  let panels: Panels | undefined;
  const orchestrator = new Orchestrator({ store, bus, providers, launch, log, models, checkpoints, gitTrust, usage, prepare: async (thread, emit) => (await panels?.extras(thread, emit)) ?? null });
  orchestrator.recover();
  const terminals = new Terminals({ store, env, gitTrust, keyVariables: options.adapters.flatMap((a) => a.cli?.keyVariables ?? []) });
  const workspace = new Workspace({ store, bus, orchestrator, connections, models, git, journal, checkpoints, terminals });
  const previews = new PreviewFiles(join(home, 'previews'));
  const tools = new WorkTools({ store, journal, orchestrator, checkpoints, providers, connections, gitTrust, git: new GitWork(git), openFile: options.openFile ?? ((file, asText) => processes.openFile(file, asText)), openFolder: options.openFolder ?? ((folder) => processes.openFolder(folder)), previews });
  const firstRuns = new FirstRuns({ store, workspace, connections, checkpoints, documents: options.documents ?? join(options.home ?? homedir(), 'Documents') });
  const detected = (provider: ProviderId) => connections.list().some((c) => c.provider === provider && c.cliPath !== null);
  const skills = new Skills({ store, providers, home: options.home ?? homedir(), log, detected });
  const skins = new SkinCatalog({ store, log, skins: options.skins });
  skins.reconcile();
  const telemetry = new Telemetry({ store, bus, log, version: options.version, apiUrl: options.apiUrl ?? null, now });
  telemetry.launched();
  let offers: SkillOffers | undefined;
  let links: ServiceLinks | undefined;
  const account = new Account({ origin: options.accountUrl, resources: [skillsDistOrigin(options.skillsUrl)], secrets: options.accountSecrets ?? new KeyringSecretStore('reit-account', options.secretService), log, publish: (data) => {
    bus.publish({ type: 'account', data });
    // ログインしたら届いた Skills を確かめる。切れたら知らせを消す
    if (data.status === 'logged_in') offers?.refresh();
    else {
      offers?.clear();
      // ログインが切れたら本体の接続も取り消す（次にログインする人に前の人の接続を使わせない）
      void links?.clear();
    }
  }, now });
  const registry = new ServiceRegistry(options.serviceOrigins, options.openServices);
  // 端末名は PC の名前（RE:IT アカウントの承認画面と接続の一覧に出る、D-58②③）
  const pcName = () => deviceName(hostname());
  links = new ServiceLinks({ account, registry, secrets: options.linkSecrets ?? new KeyringSecretStore('reit-service-link', options.secretService), deviceName: pcName, log, publish: (data) => bus.publish({ type: 'serviceLinks', data }), now });
  // 前の起動でログインしないまま残った接続（落ちた・切れた）は消す
  if (account.status().status !== 'logged_in') void links.clear();
  const services = new ServiceClient({ account, links, registry, store, log, now });
  const toolPort = new ToolPort();
  const serviceLinks = links;
  panels = new Panels({ store, bus, registry, connections, models, workspace, services, loggedIn: () => account.status().status === 'logged_in', linked: (id) => serviceLinks.linked(id), port: toolPort, log, home: join(home, 'side-talk') });
  const today = new Today({ store, now, services, registry, log });
  offers = new SkillOffers({ account, services, skills, store, log, origin: skillsDistOrigin(options.skillsUrl), ...(options.skillsPublicKey !== undefined && { publicKey: options.skillsPublicKey }), publish: (data) => bus.publish({ type: 'skillOffers', data }), now });
  today.cleanUp();
  const grants = new AiGrants({ account, registry, store, secrets: options.aiKeySecrets ?? new KeyringSecretStore('reit-ai', options.secretService), home: options.home ?? homedir(), deviceName: pcName, log, publish: (data) => bus.publish({ type: 'grants', data }), now });
  const weekly = new WeeklyReviews({ store, now, connections, providers, gitTrust, services });
  weekly.cleanUp();
  const compare = new Compare({ gitTrust, store, bus, orchestrator, connections, workspace, checkpoints, git, providers });
  const workSets = new WorkSets({
    store,
    registry,
    loggedIn: () => account.status().status === 'logged_in',
    status: (id) => services.status(id),
    createThread: (projectId) => workspace.createThread({ projectId }),
    now,
  });
  const reflections = new Reflections({ store, registry, services, loggedIn: () => account.status().status === 'logged_in', now });
  const handlers = createHandlers({ previews, scrub: (all) => {
    try {
      if (all) db.scrub();
      else db.settle();
    } catch (error) {
      // 消すことは済んでいる。跡の片づけだけができなかった（空き容量が足りないなど）
      log.error('database.scrub.failed', { name: (error as Error).name });
    }
  }, firstRuns, panels, workSets, reflections, maker: new SkillMaker({ skills, connections, providers, home, now }), usage, weekly, phase2: options.openPhase2 ?? false, gitTrust, store, bus, orchestrator, connections, models, workspace, checkpoints, tools, terminals, skills, skins, today, compare, telemetry, account, services, links, grants, offers,
    operator: new OperatorSkills({
      secrets: options.operatorSecrets ?? new KeyringSecretStore('operator', options.secretService),
      store,
      log,
      ...(options.skillsAdminUrl !== undefined && { origin: skillsDistOrigin(options.skillsAdminUrl) }),
      requested: options.operator ?? false,
      ...(options.skillsPublicKey !== undefined && { appPublicKey: options.skillsPublicKey }),
    }),
    updates: new Updates({ store, siteUrl: site, version: options.version }),
    support: new Support({ store, version: options.version, apiUrl: options.apiUrl ?? null, ais: () => connections.list() }),
  });
  const server = new RuntimeServer({ secret: options.secret, version: options.version, handlers, log });
  const port = await server.listen();
  // 起動を待たせず、裏で確かめる
  const checked = connections.doctor().catch(() => log.error('ai.doctor.failed'));
  const closing = new AbortController();
  const refreshManifest = async () => {
    // 運営の停止は、モデル一覧の取り直しを止めていても効かせる（中止基準1）
    if (await operator.refresh(closing.signal)) connections.operatorChanged();
    if (!store.getSettings().modelRefreshEnabled) return;
    if (await manifest.refresh(closing.signal)) connections.manifestChanged();
  };
  void refreshManifest();
  const timer = setInterval(() => void refreshManifest(), options.refreshMs ?? HOUR_MS);
  const cleaner = setInterval(() => {
    void checkpoints.cleanUp();
    today.cleanUp();
    weekly.cleanUp();
  }, HOUR_MS);
  // 届いた Skills は起動時と1日1回（FR-57、3.1.5）
  offers.refresh();
  const offerTimer = setInterval(() => offers?.refresh(), 24 * HOUR_MS);
  const sender = setInterval(() => void telemetry.flush(closing.signal), options.telemetryMs ?? 6 * HOUR_MS);
  return {
    port,
    flushTelemetry: () => telemetry.flush(closing.signal),
    async close() {
      clearInterval(timer);
      clearInterval(cleaner);
      clearInterval(sender);
      clearInterval(offerTimer);
      offers?.close();
      telemetry.dispose();
      account.dispose();
      closing.abort();
      await server.close();
      await terminals.dispose();
      connections.dispose();
      previews.clear();
      gitTrust.close();
      await orchestrator.dispose();
      await toolPort.close();
      await processes.dispose();
      await checked;
      db.close();
    },
  };
}
