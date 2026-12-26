/** 同じ要求 ID の再送に前回の結果を返す（10分保持）。中身が違えば ERR-012。 */
import { createHash } from 'node:crypto';
import { AppError } from '#contracts/errors';

const KEEP_MS = 10 * 60 * 1000;

export class IdempotencyCache {
  readonly #entries = new Map<string, { digest: string; at: number; result: Promise<unknown> }>();

  run(id: string, content: unknown, work: () => Promise<unknown>): Promise<unknown> {
    const now = Date.now();
    for (const [key, entry] of this.#entries) {
      if (now - entry.at < KEEP_MS) break;
      this.#entries.delete(key);
    }
    const digest = createHash('sha256').update(JSON.stringify(content)).digest('base64');
    const known = this.#entries.get(id);
    if (known) {
      if (known.digest !== digest) throw new AppError('ERR-012');
      return known.result;
    }
    const result = work();
    this.#entries.set(id, { digest, at: now, result });
    return result;
  }
}
