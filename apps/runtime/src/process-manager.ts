/** 子プロセスの唯一の入口。起動・終了・異常終了の扱いをそろえ、アプリの終了時に全部を止める。 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { join } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ChildHandle, Input, LaunchSpec, ProcessLauncher, RunResult } from '#providers/process';

const WINDOWS = process.platform === 'win32';
const SYSTEM32 = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
const CMD = join(SYSTEM32, 'cmd.exe');

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

export class ProcessManager implements ProcessLauncher {
  readonly #running = new Set<Handle>();

  start(spec: LaunchSpec): Handle {
    const { file, args, verbatim, env } = commandFor(spec);
    const child = spawn(file, args, {
      cwd: spec.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      // Mac では、まとめて止められるように1つの組にする
      detached: !WINDOWS,
    });
    const handle = new Handle(child);
    this.#running.add(handle);
    void handle.exited.then(() => this.#running.delete(handle));
    return handle;
  }

  async run(spec: LaunchSpec, timeoutMs: number, input: Input = ''): Promise<RunResult> {
    const handle = this.start(spec);
    const out: Buffer[] = [];
    handle.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    const fed = pipeline(Readable.from(typeof input === 'string' ? [input] : input), handle.stdin).then(() => true, () => typeof input === 'string');
    const timer = setTimeout(() => void handle.kill(), timeoutMs);
    const code = await handle.closed;
    clearTimeout(timer);
    if (code === null || !(await fed)) throw new Error('process did not finish');
    const bytes = Buffer.concat(out);
    return {
      code,
      bytes,
      get stdout() {
        return bytes.toString('utf8');
      },
      stderr: handle.errorTail,
    };
  }

  /** 既定のアプリで開く。asText なら、実行されないように文章のエディタで開く。 */
  openFile(file: string, asText: boolean): void {
    const [program, args] = WINDOWS
      ? asText ? [join(SYSTEM32, 'notepad.exe'), [file]] : [join(SYSTEM32, '..', 'explorer.exe'), [file]]
      : ['/usr/bin/open', asText ? ['-t', file] : [file]];
    const child = spawn(program, args, { stdio: 'ignore', windowsHide: false, detached: true });
    child.on('error', () => {});
    child.unref();
  }

  /** フォルダの画面で開く。Mac では名前が .app などでも中身を動かさないように、Finder を名指しする */
  openFolder(folder: string): void {
    const [program, args] = WINDOWS ? [join(SYSTEM32, '..', 'explorer.exe'), [folder]] : ['/usr/bin/open', ['-a', 'Finder', folder]];
    const child = spawn(program, args, { stdio: 'ignore', windowsHide: false, detached: true });
    child.on('error', () => {});
    child.unref();
  }

  /** 利用者が自分で打つためのターミナルを開く（公式のログイン）。入出力は読まない。 */
  openTerminal(spec: LaunchSpec): void {
    const [file, args] = terminalCommand(spec, process.platform);
    const child = spawn(file, args, { env: spec.env, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: false });
    child.on('error', () => {});
    child.unref();
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#running].map((h) => h.kill()));
  }
}

const STDERR_TAIL = 4000;

class Handle implements ChildHandle {
  readonly #child: Child;
  #killed = false;
  readonly exited: Promise<number | null>;
  /** 出力を全部読み終わるまで待つ */
  readonly closed: Promise<number | null>;
  /** エラー出力の最後だけ。会話やパスが入りうるので、ログには書かない */
  errorTail = '';

  constructor(child: Child) {
    this.#child = child;
    child.stdin.on('error', () => {});
    child.stderr.on('data', (chunk: Buffer) => (this.errorTail = (this.errorTail + chunk.toString('utf8')).slice(-STDERR_TAIL)));
    const ended = (event: 'exit' | 'close') =>
      new Promise<number | null>((resolve) => {
        child.once(event, (code) => resolve(this.#killed ? null : code));
        child.once('error', () => resolve(null));
      });
    this.exited = ended('exit');
    this.closed = ended('close');
  }
  get stdin(): Writable {
    return this.#child.stdin;
  }
  get stdout(): Readable {
    return this.#child.stdout;
  }
  get exitCode(): number | null {
    return this.#child.exitCode;
  }
  async kill(): Promise<void> {
    const { pid, exitCode, signalCode } = this.#child;
    if (pid === undefined || exitCode !== null || signalCode !== null) return;
    if (!this.#killed) {
      this.#killed = true;
      if (WINDOWS) {
        // 途中で親だけ先に終わっていても、最後に必ず止める
        void taskkill(pid).then(() => this.#child.kill('SIGKILL'));
      } else {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          this.#child.kill('SIGKILL');
        }
      }
    }
    await this.exited;
  }
}

/**
 * 実際に起動するコマンド。.js は Node として動かす。
 * 配布したアプリでは process.execPath が SHISHOAI 自身なので、Node として動くよう指定する（指定しないとアプリがもう1つ開く）。
 */
export function commandFor(
  { file, args, env }: LaunchSpec,
  inElectron = process.versions['electron'] !== undefined,
): { file: string; args: string[]; verbatim: boolean; env: LaunchSpec['env'] } {
  if (/\.[cm]?js$/.test(file)) {
    return { file: process.execPath, args: [file, ...args], verbatim: false, env: inElectron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env };
  }
  if (!WINDOWS || !/\.(cmd|bat)$/i.test(file)) return { file, args: [...args], verbatim: false, env };
  return { file: CMD, args: ['/d', '/s', '/c', `"${cmdLine(file, args)}"`], verbatim: true, env };
}

/** cmd.exe に渡せる1行。二重引用符の中でも効く文字は、はじめから断る。 */
function cmdLine(file: string, args: readonly string[]): string {
  return [file, ...args]
    .map((part) => {
      if (/["%\r\n\0]/.test(part)) throw new Error('unsafe argument');
      return `"${part}"`;
    })
    .join(' ');
}

/** Windows は新しい窓、Mac はターミナルで開く。 */
export function terminalCommand({ file, args }: LaunchSpec, platform: NodeJS.Platform): [string, string[]] {
  if (platform === 'win32') {
    // start に入れ子で渡すと、外側の cmd からは引用符の対がずれて見える。つなぐ・送る記号は、引用符の中でも断る
    if ([file, ...args].some((part) => /[|&<>^]/.test(part))) throw new Error('unsafe argument');
    return [CMD, ['/d', '/s', '/c', `"start "SHISHOAI" "${CMD}" /d /s /k "${cmdLine(file, args)}""`]];
  }
  const shell = [file, ...args].map((part) => `'${part.replaceAll("'", `'\\''`)}'`).join(' ');
  const script = `"${shell.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  return ['/usr/bin/osascript', ['-e', `tell application "Terminal" to do script ${script}`, '-e', 'tell application "Terminal" to activate']];
}

/**
 * 公式の入れ方の1行を、見える窓で動かすための起動の中身（FR-2 の入れ方の案内）。
 * 1行は AI の定義に書いた決まった文で、画面から受け取らない
 */
export function installerSpec(installer: { windows: string; unix: string }, platform: NodeJS.Platform, env: LaunchSpec['env']): LaunchSpec {
  if (platform === 'win32') {
    const powershell = join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // 公式の1行には | がある。cmd の窓を通しても形が崩れないよう、PowerShell が受け取れる符号（UTF-16LE の Base64）で渡す
    const encoded = Buffer.from(installer.windows, 'utf16le').toString('base64');
    return { file: powershell, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], env };
  }
  return { file: '/bin/bash', args: ['-c', installer.unix], env };
}
/** 画面に見せる、この PC で動かす公式の1行 */
export function installerLine(installer: { windows: string; unix: string }, platform: NodeJS.Platform): string {
  return platform === 'win32' ? installer.windows : installer.unix;
}

/** Windows で、子孫のプロセスごと止める。止められなくても失敗にしない */
export function taskkill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const killer = spawn(join(SYSTEM32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => resolve());
    killer.on('exit', () => resolve());
  });
}
