/** 1行に1通の JSON-RPC（jsonrpc の項目なし）。Codex の app-server と話す。 */
import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';

export interface PeerHandlers {
  notification(method: string, params: unknown): void;
  /** 相手からの要求。投げた例外の中身は相手に渡さない */
  request(method: string, params: unknown): Promise<unknown>;
}

export class RpcError extends Error {
  override readonly name = 'RpcError';
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Message {
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

export class JsonLinePeer {
  readonly #out: Writable;
  readonly #handlers: PeerHandlers;
  readonly #pending = new Map<string | number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #nextId = 1;
  #closed = false;

  constructor(out: Writable, input: Readable, handlers: PeerHandlers) {
    this.#out = out;
    this.#handlers = handlers;
    const decoder = new StringDecoder('utf8');
    let rest = '';
    input.on('data', (chunk: Buffer) => {
      // readline は U+2028 でも区切るので使わない
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop()!;
      for (const line of lines) this.#receive(line);
    });
    input.on('close', () => this.#close());
    input.on('end', () => this.#close());
    out.on('error', () => this.#close());
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('connection closed'));
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#send({ id, method, params });
    });
  }
  notify(method: string, params?: unknown): void {
    this.#send({ method, params });
  }

  #send(message: Message): void {
    if (!this.#closed) this.#out.write(`${JSON.stringify(message)}\n`);
  }
  #close(): void {
    this.#closed = true;
    for (const p of this.#pending.values()) p.reject(new Error('connection closed'));
    this.#pending.clear();
  }
  #receive(line: string): void {
    let message: Message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method } = message;
    if (method !== undefined && id !== undefined) {
      this.#handlers.request(method, message.params).then(
        (result) => this.#send({ id, result }),
        () => this.#send({ id, error: { code: -32603, message: 'refused' } }),
      );
    } else if (method !== undefined) this.#handlers.notification(method, message.params);
    else if (id !== undefined) {
      const pending = this.#pending.get(id);
      this.#pending.delete(id);
      if (message.error) pending?.reject(new RpcError(message.error.code, message.error.message));
      else pending?.resolve(message.result);
    }
  }
}
