/** AI の依頼とは別に人が行った操作を、会話に記録して知らせる。 */
import type { NewEvent, Thread } from '#contracts/dto';
import type { EventBus } from './event-bus.ts';
import type { Store, ThreadPatch } from './store.ts';

export class Journal {
  readonly #store: Store;
  readonly #bus: EventBus;
  constructor(store: Store, bus: EventBus) {
    this.#store = store;
    this.#bus = bus;
  }
  append(threadId: string, entry: NewEvent, patch: ThreadPatch = {}): Thread {
    const { event, thread } = this.#store.transaction(() => ({
      event: this.#store.appendEvent(threadId, this.#store.lastTurnNo(threadId), entry),
      thread: this.#store.patchThread(threadId, patch),
    }));
    this.#bus.publish({ type: 'threadEvent', data: event });
    this.#bus.publish({ type: 'thread', data: thread });
    return thread;
  }
}
