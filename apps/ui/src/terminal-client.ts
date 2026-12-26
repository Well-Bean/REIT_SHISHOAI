/** ターミナルの入出力を、AI Runtime とやり取りする。打った順を守り、受け取った量を返す。 */
import type { PushEvent } from '#contracts/dto';
import { TERMINAL_INPUT_MAX, type ParamsOf } from '#contracts/methods';
import type { RpcClient } from './rpc-client.ts';

export type TerminalSize = ParamsOf<'terminal.resize'>['size'];
export interface TerminalListener {
  /** 画面に出し終えたら done を呼ぶ */
  output(text: string, done: () => void): void;
  exit(): void;
}
/** これだけ受け取るごとに、まとめて知らせる */
const ACK_EVERY = 250_000;

export class TerminalSession {
  readonly #rpc: RpcClient;
  readonly #id: string;
  readonly #listener: TerminalListener;
  #typed = '';
  #sending = false;
  #received = 0;

  constructor(rpc: RpcClient, id: string, listener: TerminalListener) {
    this.#rpc = rpc;
    this.#id = id;
    this.#listener = listener;
  }
  /** 送っている間に打った分は、次にまとめて送る */
  write(data: string): void {
    this.#typed += data;
    if (!this.#sending) void this.#send();
  }
  resize(size: TerminalSize): void {
    this.#rpc.call('terminal.resize', { terminalId: this.#id, size }).catch(() => {});
  }
  close(): void {
    this.#rpc.call('terminal.close', { terminalId: this.#id }).catch(() => {});
  }
  receive(output: string): void {
    this.#listener.output(output, () => {
      this.#received += output.length;
      if (this.#received < ACK_EVERY) return;
      this.#rpc.call('terminal.ack', { terminalId: this.#id, received: this.#received }).catch(() => {});
      this.#received = 0;
    });
  }
  ended(): void {
    this.#typed = '';
    this.#listener.exit();
  }
  async #send(): Promise<void> {
    this.#sending = true;
    while (this.#typed) {
      const data = this.#typed.slice(0, TERMINAL_INPUT_MAX);
      this.#typed = this.#typed.slice(data.length);
      // 終わったターミナルへの入力は捨てる
      await this.#rpc.call('terminal.write', { terminalId: this.#id, data }).catch(() => {});
    }
    this.#sending = false;
  }
}

export class TerminalClient {
  readonly #rpc: RpcClient;
  readonly #sessions = new Map<string, TerminalSession>();
  constructor(rpc: RpcClient) {
    this.#rpc = rpc;
  }
  async open(threadId: string, size: TerminalSize, listener: TerminalListener): Promise<TerminalSession> {
    const { terminalId } = await this.#rpc.call('terminal.open', { threadId, size });
    const session = new TerminalSession(this.#rpc, terminalId, listener);
    this.#sessions.set(terminalId, session);
    return session;
  }
  receive(event: PushEvent): void {
    if (event.type === 'terminal') this.#sessions.get(event.data.terminalId)?.receive(event.data.output);
    else if (event.type === 'terminalExit') this.#end(event.data.terminalId);
  }
  /** 接続が切れると、Runtime の側でも終わる */
  lost(): void {
    for (const id of [...this.#sessions.keys()]) this.#end(id);
  }
  #end(id: string): void {
    const session = this.#sessions.get(id);
    this.#sessions.delete(id);
    session?.ended();
  }
}
