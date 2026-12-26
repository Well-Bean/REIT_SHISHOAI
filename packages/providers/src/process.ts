/** Adapter が子プロセスを使うための約束。実物は apps/runtime/src/process-manager.ts だけ。 */
import type { Readable, Writable } from 'node:stream';

export type Env = Record<string, string | undefined>;

export interface LaunchSpec {
  /** 絶対パス */
  file: string;
  args: readonly string[];
  cwd?: string;
  env: Env;
}

/** 標準入力に渡すもの。大きいものは少しずつ渡す */
export type Input = string | AsyncIterable<Uint8Array | string>;

export interface ChildHandle {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly exitCode: number | null;
  /** 終わったら終了コード。止めたとき・起動できなかったときは null */
  readonly exited: Promise<number | null>;
  /** 子が起こしたプロセスもまとめて、すぐ止める。 */
  kill(): Promise<void>;
}

export interface RunResult {
  code: number;
  readonly stdout: string;
  /** 文字にする前の stdout */
  bytes: Buffer;
  stderr: string;
}

export interface ProcessLauncher {
  start(spec: LaunchSpec): ChildHandle;
  /** 終わるまで待つ。起動できない・時間切れは例外 */
  run(spec: LaunchSpec, timeoutMs: number, input?: Input): Promise<RunResult>;
}
