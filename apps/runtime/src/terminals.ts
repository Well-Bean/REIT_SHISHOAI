/** 内蔵ターミナル（FR-38）。node-pty を使う唯一の場所。打てるのは開いた画面だけで、入出力は残さない。 */
import { spawn, type IPty } from 'node-pty';
import { join } from 'node:path';
import type { PushEvent } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { ulid } from '#core/ulid';
import type { Env } from '#providers/process';
import { taskkill } from './process-manager.ts';
import type { Store } from './store.ts';

export interface Size {
  cols: number;
  rows: number;
}
/** ターミナルを開いた画面。切れたら onClose が呼ばれる */
export interface TerminalOwner {
  push(event: PushEvent): void;
  onClose(task: () => void): void;
}

interface Terminal {
  pty: IPty;
  threadId: string;
  owner: TerminalOwner;
  /** まだ送っていない出力 */
  waiting: string;
  timer: NodeJS.Timeout | null;
  /** 送ったが、画面がまだ受け取っていない文字数 */
  unread: number;
  paused: boolean;
  exited: Promise<void>;
}

const WINDOWS = process.platform === 'win32';
/** 細かい出力をまとめる時間 */
const BATCH_MS = 10;
/** 画面が追いつくまで、これより先は出させない */
const UNREAD_MAX = 1_000_000;
const EXIT_MS = 3000;

export class Terminals {
  readonly #store: Store;
  readonly #env: Env;
  readonly #terminals = new Map<string, Terminal>();

  readonly #gitTrust: { require(folder: string): void } | null;
  constructor(deps: { store: Store; env: Env; keyVariables: readonly string[]; gitTrust?: { require(folder: string): void } }) {
    this.#store = deps.store;
    this.#gitTrust = deps.gitTrust ?? null;
    this.#env = shellEnv(deps.env, deps.keyVariables);
  }

  open(threadId: string, size: Size, owner: TerminalOwner): string {
    const { workPath } = this.#store.getThread(threadId);
    // シェルの表示（プロンプト）が Git を動かすことがある
    this.#gitTrust?.require(workPath);
    const [file, args] = shell(this.#env);
    let pty: IPty;
    try {
      pty = spawn(file, args, { name: 'xterm-256color', cwd: workPath, env: this.#env, ...size });
    } catch {
      // 元の文にはパスが入るので出さない
      throw new AppError('ERR-111', { params: { 理由: '作業フォルダかシェルが見つかりません' } });
    }
    const terminalId = ulid();
    const exited = Promise.withResolvers<void>();
    const terminal: Terminal = { pty, threadId, owner, waiting: '', timer: null, unread: 0, paused: false, exited: exited.promise };
    this.#terminals.set(terminalId, terminal);
    pty.onData((output) => {
      terminal.waiting += output;
      terminal.timer ??= setTimeout(() => this.#flush(terminalId, terminal), BATCH_MS);
    });
    pty.onExit(() => {
      exited.resolve();
      release(pty);
      if (!this.#terminals.delete(terminalId)) return;
      this.#flush(terminalId, terminal);
      owner.push({ type: 'terminalExit', data: { terminalId } });
    });
    owner.onClose(() => void this.#end(terminalId));
    return terminalId;
  }
  write(terminalId: string, data: string, owner: TerminalOwner): void {
    this.#get(terminalId, owner).pty.write(data);
  }
  resize(terminalId: string, { cols, rows }: Size, owner: TerminalOwner): void {
    this.#get(terminalId, owner).pty.resize(cols, rows);
  }
  ack(terminalId: string, received: number, owner: TerminalOwner): void {
    const terminal = this.#get(terminalId, owner);
    terminal.unread = Math.max(0, terminal.unread - received);
    this.#regulate(terminal);
  }
  close(terminalId: string, owner: TerminalOwner): Promise<void> {
    this.#get(terminalId, owner);
    return this.#end(terminalId);
  }
  /** 会話を消す前に呼ぶ。シェルが開いているフォルダは、Windows では消せない */
  async closeFor(threadIds: readonly string[]): Promise<void> {
    await Promise.all([...this.#terminals].filter(([, t]) => threadIds.includes(t.threadId)).map(([id]) => this.#end(id, true)));
  }
  async dispose(): Promise<void> {
    await Promise.all([...this.#terminals.keys()].map((id) => this.#end(id)));
  }

  /** ほかの接続のターミナルは、無いものとして扱う */
  #get(terminalId: string, owner: TerminalOwner): Terminal {
    const terminal = this.#terminals.get(terminalId);
    if (terminal?.owner !== owner) throw new AppError('ERR-006');
    return terminal;
  }
  #flush(terminalId: string, terminal: Terminal): void {
    if (terminal.timer) clearTimeout(terminal.timer);
    terminal.timer = null;
    const output = terminal.waiting;
    if (!output) return;
    terminal.waiting = '';
    terminal.unread += output.length;
    terminal.owner.push({ type: 'terminal', data: { terminalId, output } });
    this.#regulate(terminal);
  }
  #regulate(terminal: Terminal): void {
    const full = terminal.unread > UNREAD_MAX;
    if (full === terminal.paused) return;
    terminal.paused = full;
    if (full) terminal.pty.pause();
    else terminal.pty.resume();
  }
  async #end(terminalId: string, tell = false): Promise<void> {
    const terminal = this.#terminals.get(terminalId);
    if (!terminal) return;
    this.#terminals.delete(terminalId);
    if (terminal.timer) clearTimeout(terminal.timer);
    if (tell) terminal.owner.push({ type: 'terminalExit', data: { terminalId } });
    // 止めたままだと、終わったことが届かない
    if (terminal.paused) terminal.pty.resume();
    if (WINDOWS) return taskkill(terminal.pty.pid);
    terminal.pty.kill('SIGHUP');
    const timer = setTimeout(() => terminal.pty.kill('SIGKILL'), EXIT_MS);
    await terminal.exited;
    clearTimeout(timer);
  }
}

/**
 * Windows では、シェルが終わっても node-pty の裏の処理と conhost が残るので、ここで片づける。
 * node-pty の kill() は使わない。出力が残っていると固まり、後から無関係のプロセスを止めることもあるため（1.1.0）。
 */
function release(pty: IPty): void {
  if (!WINDOWS) return;
  const { _agent: agent } = pty as unknown as { _agent: { kill(): void; _getConsoleProcessList(): Promise<number[]> } };
  agent._getConsoleProcessList = async () => [];
  agent.kill();
}

function shell(env: Env): [file: string, args: string[]] {
  if (WINDOWS) return [join(env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo']];
  return [env['SHELL'] || '/bin/zsh', ['-l']];
}

/** AI の鍵と、このアプリのための値を渡さない（SR-1） */
function shellEnv(env: Env, keyVariables: readonly string[]): Record<string, string> {
  const hidden = (name: string) => keyVariables.includes(name.toUpperCase()) || /API_?KEY|^(ELECTRON|SHISHOAI)_|^COLORTERM$|^CLAUDE_CODE_OAUTH/i.test(name);
  const shown = Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !hidden(e[0]));
  // Mac のアプリには言語の設定が届かず、日本語が化ける
  return { ...(!WINDOWS && { LANG: 'ja_JP.UTF-8' }), ...Object.fromEntries(shown) };
}
