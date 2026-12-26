/** AI Runtime を別プロセスで動かし、落ちたら起こし直す。秘密は起動ごとに作り、メッセージでだけ渡す。 */
import { randomBytes } from 'node:crypto';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { FromRuntime, ToRuntime } from '#runtime/main';
import type { RuntimeEndpoint } from './bridge.ts';

const STOP_TIMEOUT_MS = 6000;
/** 何度も落ちるときは、あきらめて画面に知らせる */
const RESTART_LIMIT = 3;
const RESTART_WINDOW_MS = 60_000;

type Options = { entry: string } & Omit<ToRuntime & { type: 'start' }, 'type' | 'secret'>;

export class RuntimeHost {
  readonly #options: Options;
  readonly #restarts: number[] = [];
  #child: UtilityProcess | null = null;
  #ready = Promise.withResolvers<RuntimeEndpoint | null>();
  #stopping = false;

  constructor(options: Options) {
    this.#options = options;
    this.#launch();
  }

  /** いまの Runtime へのつなぎ方。起こし直しの途中なら待つ。動かせなければ null */
  connection(): Promise<RuntimeEndpoint | null> {
    return this.#ready.promise;
  }

  /** 進行中の会話を「止めた」と記録してから終える。 */
  async stop(): Promise<void> {
    this.#stopping = true;
    const child = this.#child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_TIMEOUT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      child.on('message', (message: FromRuntime) => {
        if (message.type === 'stopped') done();
      });
      child.on('exit', done);
      child.postMessage({ type: 'stop' } satisfies ToRuntime);
    });
    child.kill();
  }

  #launch(): void {
    const { entry, ...start } = this.#options;
    const secret = randomBytes(32).toString('base64url');
    const ready = this.#ready;
    const child = utilityProcess.fork(entry, [], { serviceName: 'SHISHOAI AI Runtime' });
    this.#child = child;
    child.on('message', (message: FromRuntime) => {
      if (message.type === 'ready') ready.resolve({ port: message.port, secret });
      else if (message.type === 'failed') ready.resolve(null);
    });
    child.on('exit', () => this.#exited());
    child.postMessage({ type: 'start', secret, ...start } satisfies ToRuntime);
  }

  #exited(): void {
    this.#child = null;
    const before = this.#ready;
    const now = Date.now();
    while (this.#restarts[0] !== undefined && now - this.#restarts[0] > RESTART_WINDOW_MS) this.#restarts.shift();
    this.#ready = Promise.withResolvers();
    // 用意の前に落ちた分を待っている画面には、次の結果を渡す
    before.resolve(this.#ready.promise);
    if (this.#stopping || this.#restarts.length >= RESTART_LIMIT) return this.#ready.resolve(null);
    this.#restarts.push(now);
    this.#launch();
  }
}
