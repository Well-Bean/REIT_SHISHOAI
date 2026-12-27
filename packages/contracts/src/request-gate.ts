/**
 * 同じ依頼を何度も渡さない・短い間に続けて渡さない・1時間に渡す数を限る（画面の連打やおかしな画面から、会話を次々に作らせない）。
 * 受け付けた依頼はアプリが動いている間ずっと覚える（覚える数は上限まで、古いものから忘れる）。受け付けたら true
 */
export class RequestGate {
  readonly #seen = new Set<string>();
  readonly #recent: number[] = [];
  readonly #gapMs: number;
  readonly #perHour: number;
  readonly #remember: number;

  constructor(gapMs = 2_000, perHour = 10, remember = 1_000) {
    this.#gapMs = gapMs;
    this.#perHour = perHour;
    this.#remember = remember;
  }

  admit(key: string, now: number): boolean {
    while (this.#recent.length > 0 && now - this.#recent[0]! >= HOUR_MS) this.#recent.shift();
    const last = this.#recent.at(-1) ?? Number.NEGATIVE_INFINITY;
    if (this.#seen.has(key) || now - last < this.#gapMs || this.#recent.length >= this.#perHour) return false;
    this.#seen.add(key);
    if (this.#seen.size > this.#remember) this.#seen.delete(this.#seen.values().next().value!);
    this.#recent.push(now);
    return true;
  }
}

const HOUR_MS = 60 * 60_000;
