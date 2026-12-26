/** SQLite の唯一の入口（DBP-1・9・13）。node:sqlite を差し替えるときは、このファイルだけを直す。 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.ts';

export type Row = Record<string, unknown>;

export class Database {
  readonly #db: DatabaseSync;
  readonly #file: string;
  readonly #statements = new Map<string, StatementSync>();
  #depth = 0;

  constructor(file: string) {
    this.#file = file;
    const existed = file !== ':memory:' && existsSync(file);
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000; PRAGMA secure_delete=ON;');
    this.#migrate(existed ? file : null);
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.#prepare(sql).all(...args) as T[];
  }
  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.#prepare(sql).get(...args) as T | undefined;
  }
  run(sql: string, ...args: SQLInputValue[]): number {
    return Number(this.#prepare(sql).run(...args).changes);
  }

  /** 途中で失敗したら全部を戻す。入れ子は外側にまとめる。 */
  transaction<T>(work: () => T): T {
    if (this.#depth > 0) return work();
    this.#db.exec('BEGIN IMMEDIATE');
    this.#depth++;
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#depth--;
    }
  }

  /**
   * 「全部消す」のあとに、消した中身がファイルの中に残らないようにする。消した行の跡・書き込みの記録・版を上げる前の写しを片づける。
   * 写しは前の版に戻すためのものだが、消した会話を含むので、消すと決めた人のところには残さない
   */
  scrub(): void {
    // 写しは先に消す。空き容量が足りずに VACUUM できなくても、写しは残さない
    if (this.#file !== ':memory:') rmSync(`${this.#file}.bak`, { force: true });
    this.#db.exec('VACUUM');
    this.settle();
  }
  /** 書き込みの記録（-wal）に残る、消した中身を片づける。1つの会話を消したときはこれだけ（本体の跡は secure_delete が消す） */
  settle(): void {
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  close(): void {
    this.#statements.clear();
    this.#db.close();
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.#db.prepare(sql)));
    return statement;
  }

  #migrate(existingFile: string | null): void {
    const current = (this.#db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (current > MIGRATIONS.length) throw new Error('database is newer than this app');
    if (current === MIGRATIONS.length) return;
    if (existingFile) {
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      copyFileSync(existingFile, `${existingFile}.bak`);
    }
    for (let i = current; i < MIGRATIONS.length; i++) {
      this.transaction(() => this.#db.exec(`${MIGRATIONS[i]}; PRAGMA user_version=${i + 1};`));
    }
  }
}
