/** 本人の PC の AI を探し、使えるかと直し方を決める（FR-2〜4）。資格情報のファイルは読まず、公式の状態表示だけを使う（SR-1）。 */
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AiConnection, AiFix, AuthMethod, ProviderId, VersionStatus } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import type { ProviderAdapter, ProviderRegistry } from '#providers/adapter';
import type { CliSpec, Launch } from '#providers/cli';
import type { Env, LaunchSpec, ProcessLauncher } from '#providers/process';
import { compareVersions, parseVersion, withPath, type Locate } from './cli-locator.ts';
import type { EventBus } from './event-bus.ts';
import type { CheckKey } from './key-check.ts';
import type { Manifest } from './manifest.ts';
import type { Models } from './models.ts';
import type { SecretStore } from './secret-store.ts';
import type { AiConnectionRow, Store } from './store.ts';

const CLI_TIMEOUT_MS = 8000;
const SIGNIN_LIMIT_MS = 5 * 60 * 1000; // SC-01 PT-07
/** 公式の入れ方は回線しだいで数分かかる。そのあいだ見つかるまで探し直す */
const INSTALL_LIMIT_MS = 15 * 60 * 1000;

export interface AiConnectionsDeps {
  store: Store;
  bus: EventBus;
  log: Logger;
  providers: ProviderRegistry;
  processes: ProcessLauncher;
  manifest: Manifest;
  models: Models;
  secrets: SecretStore;
  locate: Locate;
  checkKey: CheckKey;
  openTerminal: (spec: LaunchSpec) => void;
  env: Env;
  /** 運営がサインイン方式を止めた AI（AT-004） */
  /** 運営が止めたサインイン方式（取り直すと変わる） */
  disabledSignin: () => readonly ProviderId[];
  signinPollMs: number;
  /** 入れ方の1行を、見える窓で動かす起動の中身にする（OS ごと） */
  installer: (installer: CliSpec['installer'], env: Env) => LaunchSpec;
  /** 画面に見せる、この PC での公式の1行 */
  installerLine: (installer: CliSpec['installer']) => string;
}

type CliAdapter = ProviderAdapter & { readonly cli: CliSpec };
const hasCli = (adapter: ProviderAdapter): adapter is CliAdapter => adapter.cli !== null;

export class AiConnections {
  readonly #deps: AiConnectionsDeps;
  readonly #signins = new Map<ProviderId, AbortController>();
  readonly #installs = new Map<ProviderId, AbortController>();
  readonly #closing = new AbortController();
  /** 確かめは1つずつ順に進める */
  #queue: Promise<unknown> = Promise.resolve();
  #doctor: Promise<AiConnection[]> | null = null;

  constructor(deps: AiConnectionsDeps) {
    this.#deps = deps;
  }

  list(): AiConnection[] {
    return this.#deps.providers.list().map((a) => this.#view(a));
  }
  /** 使える AI を選ぶ。希望が使えなければ、使える最初のもの（FR-51） */
  choose(wanted: ProviderId): ProviderId {
    const usable = this.list().filter((a) => a.usable);
    const found = usable.find((a) => a.provider === wanted) ?? usable[0];
    if (!found) throw new AppError('ERR-132', { params: { 'AI 名': '使える AI ' } });
    return found.provider;
  }
  /** 起動に使う場所・環境・キー。使えない状態なら理由のエラー */
  launch(provider: ProviderId): Launch {
    const adapter = this.#deps.providers.get(provider);
    if (!adapter) throw new AppError('ERR-132', { params: { 'AI 名': provider } });
    if (!hasCli(adapter)) return { file: '', env: {}, apiKey: null };
    const view = this.#view(adapter);
    const params = { 'AI 名': view.label, ...view.fix?.params };
    if (view.versionStatus === 'not_found') throw new AppError('ERR-101', { params });
    if (view.versionStatus === 'unsupported') throw new AppError('ERR-102', { params });
    if (!view.usable) throw new AppError('ERR-103', { params });
    const apiKey = view.authMethod === 'api_key' ? this.#deps.secrets.get(provider) : null;
    if (view.authMethod === 'api_key' && !apiKey) throw new AppError('ERR-103', { params });
    return { file: view.cliPath!, env: this.#env(adapter, view.cliPath!), apiKey };
  }

  /** 進行中なら、その結果を一緒に待つ */
  doctor(): Promise<AiConnection[]> {
    return (this.#doctor ??= this.#inOrder(async () => {
      await Promise.all(this.#deps.providers.list().filter(hasCli).map((a) => this.#check(a)));
      for (const a of this.#deps.providers.list().filter(hasCli)) void this.refreshModels(a.provider);
      return this.list();
    }).finally(() => (this.#doctor = null)));
  }

  /** 使える AI から、モデルの一覧を取り直す。失敗しても前の一覧が残る */
  async refreshModels(provider: ProviderId): Promise<void> {
    const adapter = this.#deps.providers.get(provider);
    if (!adapter || !this.#view(adapter).usable) return;
    const { signal } = this.#closing;
    try {
      await this.#deps.models.refresh(adapter, this.launch(provider), signal);
    } catch (error) {
      if (!signal.aborted) this.#deps.log.error('ai.models.failed', { provider, name: (error as Error).name });
    }
    if (!signal.aborted) this.#deps.bus.publish({ type: 'ai', data: this.#view(adapter) });
  }
  /** モデル一覧ファイルが替わったので、版の範囲を見直す（AT-059） */
  /** 運営の設定が変わった：画面に出している状態を出し直す */
  operatorChanged(): void {
    for (const adapter of this.#deps.providers.list()) if (hasCli(adapter)) this.#publish(adapter);
  }
  manifestChanged(): void {
    for (const adapter of this.#deps.providers.list()) {
      const row = this.#deps.store.getAiConnection(adapter.provider);
      if (hasCli(adapter) && row?.cli_path) this.#save(adapter, { version_status: this.#rate(adapter.provider, row.cli_version) });
      this.#deps.models.changed(adapter.provider);
    }
  }

  signIn(provider: ProviderId): void {
    const adapter = this.#adapter(provider);
    const view = this.#view(adapter);
    if (view.signinDisabled) throw new AppError('ERR-008');
    if (!view.cliPath) throw new AppError('ERR-101', { params: { 'AI 名': view.label } });
    this.#signins.get(provider)?.abort();
    const waiting = new AbortController();
    this.#signins.set(provider, waiting);
    if (view.loginStatus !== 'logged_in') {
      this.#deps.openTerminal({ file: view.cliPath, args: adapter.cli.loginArgs, env: this.#env(adapter, view.cliPath) });
    }
    void this.#waitForLogin(adapter, AbortSignal.any([waiting.signal, this.#closing.signal, AbortSignal.timeout(SIGNIN_LIMIT_MS)]));
  }

  /**
   * 公式の入れ方を、本人が押したときだけ見える窓で動かす（FR-2、計画 B）。SHISHOAI は本体を同梱・改変せず、
   * 公式の1行を本人の PC で動かすだけ。終わるまで探し直し、見つかれば画面に知らせる
   */
  install(provider: ProviderId): void {
    const adapter = this.#adapter(provider);
    const view = this.#view(adapter);
    // 入っていて動く版なら、入れ直さない（古い版の更新は同じ1行で行う）
    if (view.versionStatus === 'ok') throw new AppError('ERR-008');
    const waiting = new AbortController();
    // 窓を開けなかったら（この PC の場所に使えない記号がある など）、待ちを残さず、前の待ちも止めない
    this.#deps.openTerminal(this.#deps.installer(adapter.cli.installer, this.#deps.env));
    this.#installs.get(provider)?.abort();
    this.#installs.set(provider, waiting);
    this.#publish(adapter);
    void this.#waitForInstall(adapter, view.cliVersion, view.versionStatus, waiting);
  }

  async setApiKey(provider: ProviderId, apiKey: string): Promise<AiConnection> {
    const adapter = this.#adapter(provider);
    const result = await this.#deps.checkKey(adapter.cli.keyCheck(apiKey)).catch(() => {
      throw new AppError('ERR-010');
    });
    if (result !== 'ok') {
      throw new AppError('ERR-104', { params: { 理由: result === 'refused' ? 'キーが違うか、止められています' : 'このキーには権限がありません' } });
    }
    this.#deps.secrets.set(provider, apiKey);
    this.#signins.get(provider)?.abort();
    return this.#save(adapter, { auth_method: 'api_key', api_key_ref: provider, api_key_last4: apiKey.slice(-4) });
  }

  setMethod(provider: ProviderId, method: AuthMethod): AiConnection {
    const adapter = this.#adapter(provider);
    const view = this.#view(adapter);
    if (method === 'signin' && view.signinDisabled) throw new AppError('ERR-008');
    if (method === 'api_key' && !view.apiKeyLast4) throw new AppError('ERR-008');
    this.#signins.get(provider)?.abort();
    if (method !== 'none') return this.#save(adapter, { auth_method: method });
    this.#deps.secrets.delete(provider);
    return this.#save(adapter, { auth_method: 'none', api_key_ref: null, api_key_last4: null });
  }

  dispose(): void {
    this.#closing.abort();
    this.#installs.clear();
  }

  #inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }
  #adapter(provider: ProviderId): CliAdapter {
    const adapter = this.#deps.providers.get(provider);
    if (!adapter || !hasCli(adapter)) throw new AppError('ERR-006');
    return adapter;
  }
  #env({ cli }: CliAdapter, file: string): Env {
    const env = { ...this.#deps.env };
    for (const name of Object.keys(env)) if (cli.keyVariables.includes(name.toUpperCase())) delete env[name];
    return withPath(withGitGuard(env), dirname(file));
  }

  async #check(adapter: CliAdapter): Promise<void> {
    const { cli, provider } = adapter;
    const before = this.#deps.store.getAiConnection(provider);
    const file = this.#deps.locate(cli.bin, cli);
    const patch: Partial<AiConnectionRow> = { cli_path: file, cli_version: null, version_status: 'not_found', login_status: 'unknown', plan_label: null };
    if (file) {
      const run = (args: readonly string[]) => this.#deps.processes.run({ file, args, env: this.#env(adapter, file) }, CLI_TIMEOUT_MS);
      const [version, status] = await Promise.all([
        run(['--version']).then((r) => parseVersion(r.stdout), () => null),
        run(cli.statusArgs).then((r) => cli.readStatus(r), () => ({ loginStatus: 'unknown' as const, planLabel: null })),
      ]);
      // PC が重くて答えが間に合わなかっただけなら、前に確かめた版のままにする
      patch.cli_version = version ?? (before?.cli_path === file ? before.cli_version : null);
      patch.version_status = this.#rate(provider, patch.cli_version);
      patch.login_status = status.loginStatus;
      patch.plan_label = status.planLabel;
      // 使える状態に初めてなったときだけ、そのまま使う。本人が解除したあとは勝手に戻さない
      const wasReady = before && runs(before.version_status) && before.login_status !== 'logged_out';
      const isReady = runs(patch.version_status) && status.loginStatus === 'logged_in';
      if (isReady && !wasReady && (before?.auth_method ?? 'none') === 'none') patch.auth_method = 'signin';
    }
    if (this.#closing.signal.aborted) return;
    this.#save(adapter, { ...patch, checked_at: Date.now() });
  }

  #rate(provider: ProviderId, version: string | null): VersionStatus {
    const { min, recommended } = this.#deps.manifest.of(provider).cli;
    if (!version || compareVersions(version, min) < 0) return 'unsupported';
    return compareVersions(version, recommended) < 0 ? 'old' : 'ok';
  }

  async #waitForLogin(adapter: CliAdapter, signal: AbortSignal): Promise<void> {
    try {
      for (;;) {
        await this.#inOrder(() => this.#check(adapter));
        signal.throwIfAborted();
        if (this.#view(adapter).loginStatus === 'logged_in') break;
        await delay(this.#deps.signinPollMs, undefined, { signal });
      }
      this.#save(adapter, { auth_method: 'signin' });
      await this.refreshModels(adapter.provider);
    } catch {
      // やめた・時間切れ。画面には前の状態が出たままになる
    }
  }

  /** 入る（版が変わる）まで探し直す。入ったら、サインインを待たずに画面へ知らせる */
  async #waitForInstall(adapter: CliAdapter, before: string | null, beforeStatus: AiConnection['versionStatus'], waiting: AbortController): Promise<void> {
    const signal = AbortSignal.any([waiting.signal, this.#closing.signal, AbortSignal.timeout(INSTALL_LIMIT_MS)]);
    try {
      for (;;) {
        await delay(this.#deps.signinPollMs, undefined, { signal });
        await this.#inOrder(() => this.#check(adapter));
        signal.throwIfAborted();
        const view = this.#view(adapter);
        // 版が変わったか、版は同じでも使えない状態から使える状態になったら終わり（版の読めない入れ直しでも待ち続けない）
        if (runs(view.versionStatus) && (view.cliVersion !== before || (beforeStatus !== 'ok' && view.versionStatus === 'ok'))) break;
      }
      await this.refreshModels(adapter.provider);
    } catch {
      // やめた・時間切れ。画面には最後に確かめた状態が出ている
    } finally {
      // 押し直した後の待ちは消さない
      if (this.#installs.get(adapter.provider) === waiting) {
        this.#installs.delete(adapter.provider);
        if (!this.#closing.signal.aborted) this.#publish(adapter);
      }
    }
  }

  #save(adapter: CliAdapter, patch: Partial<AiConnectionRow>): AiConnection {
    this.#deps.store.saveAiConnection(adapter.provider, patch);
    return this.#publish(adapter);
  }
  #publish(adapter: CliAdapter): AiConnection {
    const data = this.#view(adapter);
    this.#deps.bus.publish({ type: 'ai', data });
    return data;
  }

  #view(adapter: ProviderAdapter): AiConnection {
    const { provider, label } = adapter;
    // 試験用の AI（本体なし）にも、上限や方式の行があれば見せる（FR-34 の試験）
    const row = this.#deps.store.getAiConnection(provider);
    const signinDisabled = this.#deps.disabledSignin().includes(provider);
    const connected =
      row?.auth_method === 'api_key' ? row.api_key_last4 !== null : row?.auth_method === 'signin' && row.login_status === 'logged_in' && !signinDisabled;
    const view: AiConnection = {
      provider,
      label,
      authMethod: row?.auth_method ?? 'none',
      cliPath: row?.cli_path ?? null,
      cliVersion: row?.cli_version ?? null,
      versionStatus: row?.version_status ?? 'not_found',
      loginStatus: row?.login_status ?? 'unknown',
      planLabel: row?.plan_label ?? null,
      apiKeyLast4: row?.api_key_last4 ?? null,
      usageLimitUsd: row?.usage_limit_usd ?? null,
      checkedAt: row?.checked_at ? new Date(row.checked_at).toISOString() : null,
      modelCount: this.#deps.models.count(provider),
      signinDisabled,
      usable: !hasCli(adapter) || (runs(row?.version_status) && connected),
      fix: null,
      installCommand: hasCli(adapter) ? this.#deps.installerLine(adapter.cli.installer) : null,
      installing: this.#installs.has(provider),
    };
    return { ...view, fix: hasCli(adapter) && row?.checked_at ? fixFor(view, this.#deps.manifest.of(provider).cli.min) : null };
  }
}

const runs = (status: VersionStatus | undefined): boolean => status === 'ok' || status === 'old';

/** 上から順に見て、最初に当てはまった1つだけを出す。 */
function fixFor(ai: AiConnection, min: string): AiFix | null {
  const params: Record<string, string> = { 'AI 名': ai.label, 版: ai.cliVersion ?? '不明', 最低版: min };
  const fix = (messageId: string, action: AiFix['action']): AiFix => ({ messageId, action, params });
  if (ai.versionStatus === 'not_found') return fix('MSG-E-011', 'install');
  if (ai.versionStatus === 'unsupported') return fix('MSG-E-012', 'update');
  if (!ai.usable && ai.signinDisabled) return fix('ai.signinStopped', 'api_key');
  if (!ai.usable) return fix(ai.authMethod === 'none' ? 'ai.needSignin' : 'MSG-E-013', 'signin');
  return ai.versionStatus === 'old' ? fix('MSG-W-004', 'update') : null;
}

/**
 * AI 本体が動かす Git に、置き場の形をしたフォルダ（作業フォルダの中にふつうのファイルとして運べる形）を使わせない（SEC-033）。
 * 名前に KEY を含む環境変数は AI 本体が子に渡さないことがあるので、GIT_CONFIG_COUNT の形ではなく GIT_CONFIG_PARAMETERS で渡す。
 */
export function withGitGuard(env: Env): Env {
  const before = env['GIT_CONFIG_PARAMETERS']?.trim();
  // core.fsmonitor は、状態を見るだけでプログラムを動かす、いちばん直接の道。信頼したフォルダでも、なくて困るのは速さだけ
  const guard = "'safe.bareRepository=explicit' 'core.fsmonitor=false'";
  return { ...env, GIT_CONFIG_PARAMETERS: before ? `${before} ${guard}` : guard };
}
