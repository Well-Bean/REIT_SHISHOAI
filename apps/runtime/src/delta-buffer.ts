/** 細切れの応答をまとめ、保存する行数を減らす。画面まで0.2秒以内（NFR-2）に収まる間隔にする。 */
import type { AdapterEvent } from '#providers/adapter';

const FLUSH_MS = 80;

export class DeltaBuffer {
  readonly #write: (event: AdapterEvent) => void;
  readonly #onError: (error: unknown) => void;
  #held: AdapterEvent | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(write: (event: AdapterEvent) => void, onError: (error: unknown) => void) {
    this.#write = write;
    this.#onError = onError;
  }

  push(event: AdapterEvent): void {
    if (event.kind !== 'assistant_message' && event.kind !== 'thinking') {
      this.flush();
      this.#write(event);
      return;
    }
    const held = this.#held;
    if (held && held.kind === event.kind && held.payload.itemId === event.payload.itemId) {
      held.payload.delta += event.payload.delta;
      return;
    }
    this.flush();
    this.#held = { kind: event.kind, payload: { ...event.payload } };
    this.#timer = setTimeout(() => {
      try {
        this.flush();
      } catch (error) {
        this.#onError(error);
      }
    }, FLUSH_MS);
  }

  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const held = this.#held;
    this.#held = null;
    if (held) this.#write(held);
  }
}
