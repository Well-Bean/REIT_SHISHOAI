/** 本物の Runtime を一時フォルダで動かす、受入テストの共通部品。 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { WebSocket as NodeWebSocket } from 'ws';
import type { Approval, EventKind, PushEvent, Thread, ThreadEvent, ThreadStatus } from '#contracts/dto';
import { APP_ORIGIN } from '#contracts/methods';
import type { ProviderAdapter } from '#providers/adapter';
import { FakeAdapter } from '#providers/fake';
import { trustKey } from '#runtime/git-trust';
import { ProcessManager } from '#runtime/process-manager';
import { MemorySecretStore } from '#runtime/secret-store';
import { startRuntime, type RunningRuntime, type RuntimeOptions } from '#runtime/runtime';
import { RpcClient } from '../../apps/ui/src/rpc-client.ts';
import type { FakeCli } from './fake-cli.ts';

export interface HarnessOptions extends Partial<Pick<RuntimeOptions, 'manifestUrl' | 'refreshMs' | 'secrets' | 'checkKey' | 'openTerminal' | 'platform' | 'openFile' | 'gitFile' | 'disabledSignin' | 'env' | 'home' | 'skins' | 'now' | 'apiUrl' | 'siteUrl' | 'telemetryMs' | 'operator' | 'operatorSecrets' | 'skillsAdminUrl' | 'skillsPublicKey' | 'openPhase2' | 'accountUrl' | 'serviceOrigins' | 'openServices' | 'accountSecrets' | 'linkSecrets' | 'skillsUrl' | 'aiKeySecrets'>> {
  adapters?: (processes: ProcessManager) => ProviderAdapter[];
  cli?: FakeCli;
  /** 待つ時間。本物の AI で試すときに伸ばす */
  patience?: number;
}

export class Harness {
  // GitHub の Windows では一時フォルダが短い名前（RUNNER~1）で返る。アプリが返す本当の名前と比べられるようにそろえる
  readonly root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shishoai-test-')));
  readonly folder = join(this.root, '作業 フォルダ');
  readonly logs: string[] = [];
  readonly secret = randomBytes(32).toString('base64url');
  readonly events: PushEvent[] = [];
  runtime!: RunningRuntime;
  client!: RpcClient;
  #options: HarnessOptions;
  readonly linkSecrets = new MemorySecretStore();

  private constructor(options: HarnessOptions) {
    this.#options = options;
    mkdirSync(this.folder);
  }

  static async start(t: TestContext, options: HarnessOptions = {}): Promise<Harness> {
    const h = new Harness(options);
    await h.boot();
    t.after(async () => {
      await h.shutdown();
      rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    return h;
  }

  get dbFile(): string {
    return join(this.root, 'data', 'shishoai.db');
  }

  async boot(): Promise<void> {
    const { adapters, cli, patience: _, ...rest } = this.#options;
    const processes = new ProcessManager();
    this.runtime = await startRuntime({
      ...rest,
      // 本体とサービスの接続の鍵は、起動し直しても同じ入れ物に（OS の資格情報ストアには触らない）
      linkSecrets: rest.linkSecrets ?? this.linkSecrets,
      // AI の鍵の更新用の鍵も、OS の資格情報ストアには触らない
      aiKeySecrets: rest.aiKeySecrets ?? new MemorySecretStore(),
      ...(cli && { env: cli.env, locate: cli.locate }),
      processes,
      signinPollMs: 50,
      // 本物の ~/.claude・~/.agents には触らない
      home: rest.home ?? join(this.root, 'home'),
      dbFile: this.dbFile,
      secret: this.secret,
      version: '0.0.0-test',
      adapters: adapters?.(processes) ?? [new FakeAdapter()],
      logSink: (line) => this.logs.push(line),
    });
    this.client = new RpcClient({
      connect: async () => ({ socket: this.socket({ origin: APP_ORIGIN }) as unknown as WebSocket, secret: this.secret }),
      onEvent: (e) => this.events.push(e),
    });
    await this.client.connect();
    await this.client.call('events.subscribe', {});
    await this.client.call('ai.doctor', {});
  }
  async shutdown(): Promise<void> {
    this.client.close();
    await this.runtime.close();
  }
  /** 同じ DB で開き直す。options は、アプリの更新で変わったものだけ。closed は、閉じているあいだに DB のファイルへすること */
  async restart(options: Partial<HarnessOptions> = {}, closed?: (dbFile: string) => void): Promise<void> {
    await this.shutdown();
    closed?.(this.dbFile);
    this.#options = { ...this.#options, ...options };
    this.events.length = 0;
    await this.boot();
  }

  flushTelemetry(): Promise<void> {
    return this.runtime.flushTelemetry();
  }
  socket(options: { origin?: string; headers?: Record<string, string> } = {}): NodeWebSocket {
    return new NodeWebSocket(`ws://127.0.0.1:${this.runtime.port}`, options);
  }

  async newThread(folder = this.folder): Promise<Thread> {
    const { project } = await this.client.call('project.create', { presetId: 'PS-0', folderPath: folder, name: '試験' });
    return this.addThread(project.id);
  }
  /** 本人が「信頼する」を押したことにする（Git の置き場があるフォルダは、最初に聞かれる。D-44） */
  async trustGit(thread: Thread): Promise<void> {
    const key = trustKey(thread.workPath);
    if (key) await this.client.call('git.trust', { projectId: thread.projectId, threadId: thread.id, fingerprint: key.fingerprint });
  }
  /** プロジェクトのフォルダについて、本人が「信頼する」を押したことにする */
  async trustFolder(projectId: string, folder = this.folder): Promise<void> {
    const key = trustKey(folder);
    if (key) await this.client.call('git.trust', { projectId, fingerprint: key.fingerprint });
  }
  async addThread(projectId: string): Promise<Thread> {
    const { thread } = await this.client.call('thread.create', { projectId });
    await this.client.call('events.subscribe', { threadIds: [thread.id] });
    return thread;
  }

  async waitFor<T>(find: () => T | undefined | false, what: string, ms = this.#options.patience ?? 5000): Promise<T> {
    const limit = Date.now() + ms;
    for (;;) {
      const value = find();
      if (value) return value;
      if (Date.now() > limit) throw new Error(`時間切れ：${what}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  status(threadId: string, status: ThreadStatus): Promise<unknown> {
    return this.waitFor(() => {
      const last = this.events.findLast((e) => e.type === 'thread' && e.data.id === threadId);
      return last?.type === 'thread' && last.data.status === status;
    }, `状態が ${status} になる`);
  }
  approval(threadId: string): Promise<Approval> {
    return this.waitFor(() => {
      const last = this.events.findLast((e) => e.type === 'approval' && e.data.threadId === threadId);
      return last?.type === 'approval' && last.data.status === 'pending' ? last.data : undefined;
    }, '許可の要求');
  }
  async history(threadId: string): Promise<ThreadEvent[]> {
    return (await this.client.call('thread.open', { threadId, limit: 500 })).events;
  }
}

export const kinds = (events: ThreadEvent[]): EventKind[] => events.map((e) => e.kind);

export function replyText(events: ThreadEvent[]): string {
  return events.map((e) => (e.kind === 'assistant_message' ? e.payload.delta : '')).join('');
}
