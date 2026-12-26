/** Electron の utilityProcess として動く入口。秘密は引数や環境変数ではなくメッセージで受け取る。 */
import { dirname, join } from 'node:path';
import type { ServiceId } from '#contracts/desktop-link';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { FakeAdapter } from '#providers/fake';
import { createLocate } from './cli-locator.ts';
import { LogFiles } from './log-files.ts';
import { ProcessManager } from './process-manager.ts';
import { startRuntime, type RunningRuntime } from './runtime.ts';

/** ログを PC に残す日数（API 設計方針「ログ」） */
const LOG_DAYS = 7;

export type ToRuntime =
  | { type: 'start'; dbFile: string; secret: string; version: string; fakeAis: number; cliDir?: string; home?: string; secretService?: string; documents?: string; apiUrl: string; siteUrl: string; accountUrl: string; serviceOrigins?: Partial<Record<ServiceId, string>>; openServices?: ServiceId[]; openPhase2?: boolean; nowOffsetMs?: number; skillsUrl?: string; skillsPublicKey?: string; skillsAdminUrl?: string; operator?: boolean }
  | { type: 'stop' };
export type FromRuntime = { type: 'ready'; port: number } | { type: 'failed' } | { type: 'stopped' };

interface ParentPort {
  on(event: 'message', listener: (event: { data: ToRuntime }) => void): void;
  postMessage(message: FromRuntime): void;
}
const parent = (process as unknown as { parentPort: ParentPort }).parentPort;

let runtime: RunningRuntime | null = null;

parent.on('message', async ({ data }) => {
  if (data.type === 'stop') {
    await runtime?.close().catch(() => {});
    parent.postMessage({ type: 'stopped' });
    return;
  }
  try {
    const processes = new ProcessManager();
    const logs = new LogFiles(join(dirname(data.dbFile), 'logs'), { keepDays: LOG_DAYS });
    runtime = await startRuntime({
      dbFile: data.dbFile,
      secret: data.secret,
      version: data.version,
      adapters: data.fakeAis ? [new FakeAdapter(), new FakeAdapter('claude_code', 'テスト用の AI 2')].slice(0, data.fakeAis) : [new ClaudeAdapter(processes), new CodexAdapter(processes)],
      processes,
      locate: createLocate(process.env, data.cliDir),
      ...(data.home && { home: data.home }),
      ...(data.secretService && { secretService: data.secretService }),
      ...(data.documents && { documents: data.documents }),
      apiUrl: data.apiUrl,
      siteUrl: data.siteUrl,
      accountUrl: data.accountUrl,
      ...(data.serviceOrigins && { serviceOrigins: data.serviceOrigins }),
      openServices: data.openServices ?? [],
      openPhase2: data.openPhase2 ?? false,
      // 試験のときだけ、時計を進める（週のふりかえりを試す）
      ...(data.nowOffsetMs && { now: () => Date.now() + data.nowOffsetMs! }),
      ...(data.skillsUrl && { skillsUrl: data.skillsUrl }),
      ...(data.skillsPublicKey && { skillsPublicKey: data.skillsPublicKey }),
      ...(data.skillsAdminUrl && { skillsAdminUrl: data.skillsAdminUrl }),
      operator: data.operator ?? false,
      logSink: (line) => {
        console.log(line);
        logs.write(line);
      },
    });
    parent.postMessage({ type: 'ready', port: runtime.port });
  } catch (error) {
    console.error('runtime.start.failed', error);
    parent.postMessage({ type: 'failed' });
  }
});
