/**
 * ログを PC に日ごとのファイルで残し、決めた日数より古いものを消す（API 設計方針「ログ」、SR-8）。
 * 中身は Logger が秘密を伏せた1行。書けなくてもアプリは止めない。
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const NAME = /^runtime-(\d{4}-\d{2}-\d{2})\.log$/;

export interface LogFilesOptions {
  keepDays: number;
  now?: () => number;
}

export class LogFiles {
  readonly #dir: string;
  readonly #keepDays: number;
  readonly #now: () => number;
  #day = '';

  constructor(dir: string, { keepDays, now = Date.now }: LogFilesOptions) {
    this.#dir = dir;
    this.#keepDays = keepDays;
    this.#now = now;
  }

  write(line: string): void {
    const day = dateOf(this.#now());
    try {
      if (day !== this.#day) {
        mkdirSync(this.#dir, { recursive: true });
        this.#day = day;
        this.prune();
      }
      appendFileSync(join(this.#dir, `runtime-${day}.log`), `${line}\n`);
    } catch {
      // ログが書けないことで、仕事を止めない
    }
  }

  /** 今日を入れて keepDays 日分を残し、それより前のログのファイルだけを消す */
  prune(): void {
    const oldest = dateOf(this.#now() - (this.#keepDays - 1) * 86_400_000);
    try {
      for (const name of readdirSync(this.#dir)) {
        const day = NAME.exec(name)?.[1];
        if (day && day < oldest) rmSync(join(this.#dir, name), { force: true });
      }
    } catch {
      // フォルダがまだ無い・読めない
    }
  }
}

/** PC の地域の日付（YYYY-MM-DD） */
function dateOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
