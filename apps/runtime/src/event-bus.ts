import type { PushEvent } from '#contracts/dto';

/** 画面への知らせ。保存が終わったものだけを流す。 */
export class EventBus {
  readonly #listeners = new Set<(event: PushEvent) => void>();
  subscribe(listener: (event: PushEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  publish(event: PushEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}
