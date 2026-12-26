/** どの部品にも足せる動き */
import type { Controller } from './element.ts';

/** 人が上へ動かしたとみなす、手を触れてからの時間 */
const HAND_MS = 800;
/** 高さが変わらなくなったとみなすコマの数 */
const SETTLE_FRAMES = 6;
const HANDS = ['wheel', 'touchmove', 'keydown'] as const;
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

/**
 * 一番下を見ている間だけ、増えた分に合わせて下へ送る。上を読んでいるときは動かさない。
 * 中身が縮んだり、見えてから高さが決まったりしても位置は上へずれるので、人が触れたときの動きだけを「上を読んでいる」とみなす。
 */
export class StickToBottom implements Controller {
  readonly #viewport: () => HTMLElement | null;
  #sticking = true;
  #lastTop = 0;
  #watched: HTMLElement | null = null;
  #handUntil = 0;
  #frame = 0;
  #framesLeft = 0;
  readonly #onHand = (e: Event): void => {
    if (e instanceof WheelEvent ? e.deltaY < 0 : e instanceof KeyboardEvent ? UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey) : true) this.#handUntil = performance.now() + HAND_MS;
  };
  /** つまみを押している間は、離すまで人の動き */
  readonly #onHold = (): void => {
    this.#handUntil = Infinity;
    addEventListener('pointerup', () => (this.#handUntil = performance.now() + HAND_MS), { once: true });
  };
  readonly #onScroll = (): void => {
    const el = this.#watched!;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) this.#sticking = true;
    else if (el.scrollTop < this.#lastTop && performance.now() < this.#handUntil) this.#sticking = false;
    this.#lastTop = el.scrollTop;
  };

  constructor(viewport: () => HTMLElement | null) {
    this.#viewport = viewport;
  }
  /** 上を読んでいても、一番下へ戻す（自分が送ったとき） */
  stick(): void {
    this.#sticking = true;
    this.hostUpdated();
  }
  hostUpdated(): void {
    const el = this.#viewport();
    if (el !== this.#watched) {
      this.hostDisconnected();
      this.#watched = el;
      el?.addEventListener('scroll', this.#onScroll, { passive: true });
      for (const type of HANDS) el?.addEventListener(type, this.#onHand, { passive: true });
      el?.addEventListener('pointerdown', this.#onHold, { passive: true });
    }
    if (!el || !this.#sticking) return;
    el.scrollTop = el.scrollHeight;
    this.#framesLeft = SETTLE_FRAMES;
    this.#frame ||= requestAnimationFrame(this.#settle);
  }
  /** 項目の高さは、見えてから何コマか遅れて決まる。落ち着くまで合わせ続ける */
  readonly #settle = (): void => {
    this.#frame = 0;
    const el = this.#watched;
    if (!el || !this.#sticking || this.#framesLeft-- <= 0) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
      el.scrollTop = el.scrollHeight;
      this.#framesLeft = SETTLE_FRAMES;
    }
    this.#frame = requestAnimationFrame(this.#settle);
  };
  hostDisconnected(): void {
    this.#watched?.removeEventListener('scroll', this.#onScroll);
    for (const type of HANDS) this.#watched?.removeEventListener(type, this.#onHand);
    this.#watched?.removeEventListener('pointerdown', this.#onHold);
    this.#watched = null;
  }
}
