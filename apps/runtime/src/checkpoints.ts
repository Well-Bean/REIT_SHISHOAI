/** 変更点と「元に戻す」（FR-11・FR-37）。依頼の前と後のフォルダを比べるので、AI がコマンドで変えたファイルも分かる。 */
import { chmodSync, mkdirSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FileChange } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import { ulid } from '#core/ulid';
import { diffLines } from '#providers/diff';
import type { Git } from './git.ts';
import { Mutex } from './mutex.ts';
import { isInside } from './paths.ts';
import { compare, sameEntry, Scanner, type Change, type Entry, type Method, type Snapshot } from './snapshot.ts';
import { CopiedSnapshots, GitSnapshots, type SnapshotStores } from './snapshot-store.ts';
import type { Checkpoint, Store } from './store.ts';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** 画面に出す中身の合計。超えた分は、ファイルの名前だけを出す */
const SHOW_BYTES = 5_000_000;

export class Checkpoints {
  readonly #store: Store;
  readonly #log: Logger;
  readonly #scanner: Scanner;
  readonly #git: GitSnapshots;
  readonly #copies: CopiedSnapshots;
  readonly #stores: SnapshotStores;
  /** 写しを残す仕事と片づけを、重ねない */
  readonly #mutex = new Mutex();
  /** 進行中の依頼の「前」。読み直さないための控え */
  readonly #before = new Map<string, Snapshot>();
  #ready: Promise<void> = Promise.resolve();

  constructor(deps: { store: Store; log: Logger; git: Git; home: string }) {
    this.#store = deps.store;
    this.#log = deps.log;
    this.#scanner = new Scanner(deps.git);
    this.#git = new GitSnapshots(deps.git, deps.home);
    this.#copies = new CopiedSnapshots(deps.home);
    this.#stores = { git_ref: this.#git, copy: this.#copies };
  }

  /** 起動したとき：期限の切れた記録を片づけ、途中で落ちた依頼の「後」を取る。 */
  start(): void {
    const cleaned = this.cleanUp();
    this.#ready = (async () => {
      for (const open of this.#store.listOpenCheckpoints()) await this.finish(open);
      await cleaned;
    })().catch(() => this.#log.error('checkpoint.recover.failed'));
  }
  async cleanUp(): Promise<void> {
    const expired = this.#store.takeExpiredCheckpoints(Date.now());
    if (expired.length > 0) await this.#drop(expired);
  }
  /** 会話を消す前に呼び、消した後に、戻り値で中身も片づける。 */
  collect(threadIds: readonly string[], folder: string): () => Promise<void> {
    const all = threadIds.flatMap((id) => this.#store.listCheckpoints(id));
    return () => (all.length > 0 ? this.#drop(all, folder) : Promise.resolve());
  }

  /** 依頼の前の記録。取れないときは null を返し、依頼は続ける。 */
  async begin(threadId: string, turnNo: number): Promise<Checkpoint | null> {
    await this.#ready;
    const folderPath = this.#store.getThread(threadId).workPath;
    try {
      return await retry(async () => {
        const method = await this.#scanner.methodFor(folderPath);
        const snapshot = await this.#scan(threadId, folderPath, method);
        return this.#mutex.run(async () => {
          const id = ulid();
          const ref = await this.#stores[method].keep(folderPath, snapshot, `${id}/before`);
          const checkpoint = { id, threadId, turnNo, folderPath, method, ref, afterRef: null, changes: null };
          this.#store.addCheckpoint(checkpoint, Date.now() + KEEP_MS);
          this.#before.set(ref, snapshot);
          return { ...checkpoint, createdAt: Date.now() };
        });
      });
    } catch (error) {
      this.#log.error('checkpoint.begin.failed', { threadId, name: (error as Error).name });
      return null;
    }
  }
  async finish({ id, threadId, folderPath, method, ref }: Checkpoint): Promise<void> {
    try {
      await retry(async () => {
        const changes = await this.#since(threadId, folderPath, method, ref);
        const after: Snapshot = new Map(changes.flatMap((c) => (c.after ? [[c.path, c.after] as const] : [])));
        await this.#mutex.run(async () => this.#store.finishCheckpoint(id, await this.#stores[method].keep(folderPath, after, `${id}/after`), changes));
      });
    } catch (error) {
      this.#log.error('checkpoint.finish.failed', { threadId, name: (error as Error).name });
    } finally {
      this.#before.delete(ref);
    }
  }

  async changes(threadId: string, turnNo?: number): Promise<FileChange[]> {
    const steps = await this.#steps(threadId);
    if (turnNo !== undefined) {
      const step = steps.find((s) => s.turnNo === turnNo);
      if (!step) throw new AppError('ERR-006');
      return this.#describe(threadId, steps, step.changes);
    }
    const first = new Map<string, Entry | null>();
    // 残っている最初の依頼より前の「元に戻す」は、比べるもとが無い
    for (const step of steps.slice(Math.max(0, steps.findIndex((s) => s.turnNo > 0)))) for (const c of step.changes) if (!first.has(c.path)) first.set(c.path, c.before);
    const now = await this.#look(threadId, first.keys());
    const changed = [...first].flatMap(([path, before]) => {
      const after = now.get(path);
      return after === null || sameEntry(before, after) ? [] : [{ path, before, after: after ?? null }];
    });
    return this.#describe(threadId, steps, changed);
  }

  /** 記録のある依頼。30日を過ぎたものは無い */
  turns(threadId: string): number[] {
    const { workPath } = this.#store.getThread(threadId);
    return this.#store.listCheckpoints(threadId).flatMap((c) => (c.turnNo > 0 && c.folderPath === workPath ? [c.turnNo] : []));
  }

  /** turnNo の依頼の前まで戻す。1つでも戻せないなら、何も変えない。 */
  async revert(threadId: string, turnNo: number): Promise<number> {
    const { workPath } = this.#store.getThread(threadId);
    const steps = await this.#steps(threadId);
    const from = steps.findIndex((s) => s.turnNo === turnNo);
    if (from < 0) throw new AppError('ERR-006');
    const target = new Map<string, Entry | null>();
    const last = new Map<string, Entry | null>();
    for (const step of steps.slice(from)) {
      for (const c of step.changes) {
        if (!target.has(c.path)) target.set(c.path, c.before);
        last.set(c.path, c.after);
      }
    }
    const now = await this.#look(threadId, target.keys());
    const todo: Change[] = [];
    let conflicts = 0;
    for (const [path, after] of target) {
      const current = now.get(path);
      if (current !== null && sameEntry(current, after)) continue;
      if (current === null || !sameEntry(current, last.get(path)) || !isInside(workPath, path)) conflicts++;
      else todo.push({ path, before: current ?? null, after });
    }
    if (conflicts > 0) throw new AppError('ERR-112', { params: { 件数: String(conflicts) } });
    if (todo.length > 0) await this.#restore(threadId, workPath, steps, todo, steps[from]!.createdAt);
    return todo.length;
  }

  async #restore(threadId: string, folder: string, steps: readonly Step[], todo: readonly Change[], since: number): Promise<void> {
    const method = steps.at(-1)!.method;
    const store = this.#stores[method];
    const side = (pick: 'before' | 'after'): Snapshot => new Map(todo.flatMap((c) => (c[pick] ? [[c.path, c[pick]] as const] : [])));
    await this.#mutex.run(async () => {
      const id = ulid();
      const ref = await store.keep(folder, side('before'), `${id}/before`);
      const data = await this.#read(folder, steps, todo.flatMap((c) => [c.before, c.after]));
      if (todo.some((c) => [c.before, c.after].some((e) => e && !data.has(e.id)))) throw new AppError('ERR-006');
      const put = (path: string, entry: Entry | null) => {
        const file = join(folder, path);
        if (!entry) return rmSync(file, { force: true });
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, data.get(entry.id)!);
        const { mode } = statSync(file);
        if (process.platform !== 'win32') chmodSync(file, entry.exec ? mode | 0o111 : mode & ~0o111);
      };
      // 消すものを先に。同じ名前のフォルダとファイルが入れ替わっていることがある
      const order = [...todo].sort((a, b) => Number(a.after !== null) - Number(b.after !== null));
      const done: Change[] = [];
      try {
        for (const change of order) {
          done.unshift(change);
          put(change.path, change.after);
          if (!change.after) removeEmpty(folder, change.path, since);
        }
      } catch {
        for (const change of done) {
          try {
            put(change.path, change.before);
          } catch {
            this.#log.error('checkpoint.rollback.failed', { threadId });
          }
        }
        throw new AppError('ERR-117');
      }
      const afterRef = await store.keep(folder, side('after'), `${id}/after`);
      this.#store.addCheckpoint({ id, threadId, turnNo: 0, folderPath: folder, method, ref, afterRef, changes: [...todo] }, Date.now() + KEEP_MS);
    });
  }

  /** いまのフォルダで取った記録。進行中の依頼は、いまの中身と比べる */
  async #steps(threadId: string): Promise<Step[]> {
    await this.#ready;
    const { workPath } = this.#store.getThread(threadId);
    const steps: Step[] = [];
    for (const c of this.#store.listCheckpoints(threadId)) {
      if (c.folderPath === workPath) steps.push({ ...c, changes: c.changes ?? (await this.#since(threadId, workPath, c.method, c.ref)) });
    }
    return steps;
  }
  async #since(threadId: string, folder: string, method: Method, ref: string): Promise<Change[]> {
    return compare(this.#before.get(ref) ?? (await this.#stores[method].open(folder, ref)), await this.#scan(threadId, folder, method));
  }
  #scan(threadId: string, folder: string, method: Method): Promise<Snapshot> {
    return this.#scanner.scan(folder, this.#ignored(threadId), method);
  }
  #look(threadId: string, paths: Iterable<string>): Promise<Snapshot> {
    return this.#scanner.look(this.#store.getThread(threadId).workPath, this.#ignored(threadId), paths);
  }
  #ignored(threadId: string): string[] {
    return this.#store.getProject(this.#store.getThread(threadId).projectId).ignorePatterns;
  }

  async #read(folder: string, steps: readonly Step[], entries: readonly (Entry | null)[]): Promise<Map<string, Buffer>> {
    const ids = [...new Set(entries.flatMap((e) => (e ? [e.id] : [])))];
    const found = new Map<string, Buffer>();
    for (const method of new Set(steps.map((s) => s.method))) {
      for (const [id, data] of await this.#stores[method].read(folder, ids.filter((i) => !found.has(i)))) found.set(id, data);
    }
    return found;
  }

  async #describe(threadId: string, steps: readonly Step[], changes: readonly Change[]): Promise<FileChange[]> {
    const { workPath } = this.#store.getThread(threadId);
    const data = await this.#read(workPath, steps, changes.flatMap((c) => [c.before, c.after]));
    const disk = await this.#scanner.contents(workPath, changes.flatMap((c) => (c.after && !data.has(c.after.id) ? [c.path] : [])));
    let room = SHOW_BYTES;
    return changes
      .toSorted((a, b) => (a.path < b.path ? -1 : 1))
      .map((c) => {
        const before = c.before && data.get(c.before.id);
        const after = c.after && (data.get(c.after.id) ?? disk.get(c.path));
        const change = c.before ? (c.after ? 'update' : 'delete') : 'create';
        const file: FileChange = { path: c.path, change, added: 0, removed: 0, lines: [], hidden: true };
        const size = (before?.length ?? 0) + (after?.length ?? 0);
        if (before === undefined || after === undefined || size > room) return file;
        const [a, b] = [before && decode(before), after && decode(after)];
        if (a === undefined || b === undefined) return file;
        room -= size;
        const lines = diffLines(a, b);
        const count = (sign: string) => lines.reduce((n, l) => n + Number(l[0] === sign), 0);
        return { ...file, lines, added: count('+'), removed: count('-'), hidden: false };
      });
  }

  #drop(checkpoints: readonly Checkpoint[], folder?: string): Promise<void> {
    return this.#dropAll(checkpoints, folder).catch(() => this.#log.error('checkpoint.drop.failed'));
  }
  async #dropAll(checkpoints: readonly Checkpoint[], folder?: string): Promise<void> {
    const refs = Map.groupBy(checkpoints.filter((c) => c.method === 'git_ref'), (c) => c.folderPath);
    for (const [path, list] of refs) {
      const names = list.flatMap((c) => [c.ref, c.afterRef ?? `refs/reit/${c.id}/after`]);
      // 作業ツリーを消した後は、もとのプロジェクトのフォルダから消す
      const home = statSync(path, { throwIfNoEntry: false }) ? path : folder;
      if (home) await this.#git.drop(home, names);
    }
    if (checkpoints.some((c) => c.method === 'copy')) await this.#mutex.run(() => this.#copies.sweep(this.#store.listCopiedRefs()));
  }
}

type Step = Checkpoint & { changes: Change[] };

/** 依頼の後に作られた、空のフォルダだけを消す */
function removeEmpty(root: string, path: string, since: number): void {
  for (let at = dirname(path); at !== '.'; at = dirname(at)) {
    try {
      if (statSync(join(root, at)).birthtimeMs < since) return;
      rmdirSync(join(root, at));
    } catch {
      return;
    }
  }
}

/** 文章でなければ undefined */
function decode(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(data);
    } catch {
      // 次の文字の形で試す
    }
  }
  return undefined;
}

/** 読んでいる間に人がファイルを変えることがあるので、1度だけやり直す */
async function retry<T>(work: () => Promise<T>): Promise<T> {
  return work().catch(work);
}
