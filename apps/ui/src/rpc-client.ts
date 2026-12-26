/** AI Runtime を呼ぶ唯一の入口。型は METHODS から決まる。 */
import type { PushEvent } from '#contracts/dto';
import { AppError, type Problem } from '#contracts/errors';
import type { HelloResult, MethodName, ParamsOf, ResultOf } from '#contracts/methods';
import { ulid } from '#core/ulid';

const TIMEOUT_MS = 10_000;
/** 大きなフォルダの Git や、AI の起動を待つもの */
const SLOW_MS: Readonly<Record<string, number>> = {
  // 資料の写しに時間がかかることがある
  'firstRun.start': 130_000, 'data.delete': 130_000,
  'changes.get': 60_000, 'changes.revert': 130_000,
  'git.status': 60_000, 'git.branch': 130_000, 'git.commit': 260_000, 'git.push': 130_000, 'git.suggestMessage': 70_000,
  'thread.create': 130_000, 'thread.inspect': 130_000, 'thread.delete': 130_000, 'project.delete': 130_000, 'models.refresh': 60_000,
};
const RETRY_MS = [200, 1000, 3000];

export type ConnectionState = 'connecting' | 'ready' | 'retrying' | 'lost';

export interface RpcClientOptions {
  /** つなぐたびに聞き直す。Runtime を起こし直すと、場所と秘密が変わるため */
  connect: () => Promise<{ socket: WebSocket; secret: string }>;
  onEvent: (event: PushEvent) => void;
  onState?: (state: ConnectionState) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: AppError) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RpcClient {
  readonly #options: RpcClientOptions;
  readonly #pending = new Map<string, Pending>();
  #socket: WebSocket | null = null;
  #closed = false;

  constructor(options: RpcClientOptions) {
    this.#options = options;
  }

  async connect(): Promise<void> {
    this.#options.onState?.('connecting');
    await this.#open();
  }

  call<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    return this.#request(method, params) as Promise<ResultOf<M>>;
  }

  close(): void {
    this.#closed = true;
    this.#socket?.close();
  }

  async #open(): Promise<void> {
    const { socket, secret } = await this.#options.connect();
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new AppError('ERR-013')), { once: true });
      socket.addEventListener('close', () => reject(new AppError('ERR-013')), { once: true });
    });
    this.#socket = socket;
    socket.addEventListener('message', (e) => this.#receive(String(e.data)));
    let greeted = false;
    socket.addEventListener('close', () => {
      this.#socket = null;
      for (const p of this.#pending.values()) {
        clearTimeout(p.timer);
        p.reject(new AppError('ERR-013'));
      }
      this.#pending.clear();
      if (greeted && !this.#closed) void this.#retry();
    });
    await (this.#request('auth.hello', { secret, client: 'app' }) as Promise<HelloResult>);
    greeted = true;
    this.#options.onState?.('ready');
  }

  async #retry(): Promise<void> {
    this.#options.onState?.('retrying');
    for (const ms of RETRY_MS) {
      await new Promise((r) => setTimeout(r, ms));
      if (this.#closed) return;
      try {
        return await this.#open();
      } catch {
        // 次の回でもう一度
      }
    }
    this.#options.onState?.('lost');
  }

  #request(method: string, params: unknown): Promise<unknown> {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new AppError('ERR-013'));
    const id = ulid();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new AppError('ERR-010'));
      }, SLOW_MS[method] ?? TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  #receive(text: string): void {
    const message = JSON.parse(text) as {
      id?: string;
      method?: string;
      params?: PushEvent;
      result?: unknown;
      error?: { data: Problem };
    };
    if (message.method === 'event') return this.#options.onEvent(message.params!);
    const pending = this.#pending.get(message.id ?? '');
    if (!pending) return;
    this.#pending.delete(message.id!);
    clearTimeout(pending.timer);
    if (message.error) {
      const { code, params, errors, requestId } = message.error.data;
      pending.reject(new AppError(code, { params, issues: errors, requestId }));
    } else pending.resolve(message.result);
  }
}
