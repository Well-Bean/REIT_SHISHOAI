/** ファイルの中身の置き場所。Git の管理下なら Git の隠し参照、そうでなければアプリの保存先に写す（FR-11）。 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ulid } from '#core/ulid';
import type { Git } from './git.ts';
import { blobId, eachLimit, type Entry, type Method, type Snapshot } from './snapshot.ts';

/** 1回に新しく写す量の上限。超えたら、その依頼の記録は作らない */
const MAX_BYTES = 2_000_000_000;

export interface SnapshotStore {
  /** 中身ごと残し、後で開くための名前を返す。name は呼ぶたびに違うもの */
  keep(folder: string, snapshot: Snapshot, name: string): Promise<string>;
  open(folder: string, ref: string): Promise<Snapshot>;
  /** 見つかったものだけを返す */
  read(folder: string, ids: readonly string[]): Promise<Map<string, Buffer>>;
}

export class GitSnapshots implements SnapshotStore {
  readonly #git: Git;
  readonly #temp: string;
  constructor(git: Git, temp: string) {
    this.#git = git;
    this.#temp = temp;
  }

  /** 本人のインデックス・ブランチ・履歴には触れない。 */
  async keep(folder: string, snapshot: Snapshot, name: string): Promise<string> {
    const files = new Map([...snapshot].flatMap(([path, entry]) => (entry ? [[entry.id, path] as const] : [])));
    const known = files.size > 0 ? await this.#git.must(folder, ['cat-file', '--batch-check'], { input: lines(files.keys()) }) : '';
    const missing = known.split('\n').flatMap((l) => (l.endsWith(' missing') ? [files.get(l.slice(0, 40))!] : []));
    if (missing.length > 0) {
      checkSize(folder, missing);
      // まとめて1つのファイルに書かれるので、1つずつ足すより速い
      await this.#git.must(folder, ['-c', 'core.fsync=none', '-c', 'core.looseCompression=1', 'fast-import', '--quiet', '--depth=0'], { input: blobs(folder, snapshot, missing) });
    }
    const tree = [...snapshot].filter(([path, entry]) => entry || !path.includes('\n')).map(([path, entry]) => `${entry ? (entry.exec ? '100755' : '100644') : '160000'} ${entry?.id ?? UNKNOWN}\t${path}\0`);
    mkdirSync(this.#temp, { recursive: true });
    const index = join(this.#temp, `${ulid()}.index`);
    try {
      const env = { GIT_INDEX_FILE: index };
      await this.#git.must(folder, ['update-index', '-z', '--index-info'], { env, input: tree.join('') });
      const id = (await this.#git.must(folder, ['write-tree'], { env })).trim();
      const ref = `refs/reit/${name}`;
      await this.#git.must(folder, ['update-ref', ref, id]);
      return ref;
    } finally {
      rmSync(index, { force: true });
    }
  }
  async open(folder: string, ref: string): Promise<Snapshot> {
    const out = await this.#git.must(folder, ['ls-tree', '-r', '-z', '--full-tree', ref]);
    return new Map(
      out.split('\0').filter(Boolean).map((line) => {
        const [mode, , id] = line.split(/[ \t]/, 3) as [string, string, string];
        return [line.slice(line.indexOf('\t') + 1), mode === '160000' ? null : { id, exec: mode === '100755' }];
      }),
    );
  }
  async read(folder: string, ids: readonly string[]): Promise<Map<string, Buffer>> {
    const found = new Map<string, Buffer>();
    const result = ids.length > 0 ? await this.#git.run(folder, ['cat-file', '--batch'], { input: lines(ids) }) : null;
    if (result?.code !== 0) return found;
    for (let at = 0; at < result.bytes.length; ) {
      const end = result.bytes.indexOf(10, at);
      const [id, type, size] = result.bytes.toString('latin1', at, end).split(' ') as [string, string, string];
      at = end + 1;
      if (type !== 'blob') continue;
      found.set(id, result.bytes.subarray(at, at + Number(size)));
      at += Number(size) + 1;
    }
    return found;
  }
  async drop(folder: string, refs: readonly string[]): Promise<void> {
    await this.#git.run(folder, ['update-ref', '--stdin'], { input: lines(refs.map((ref) => `delete ${ref}`)) });
  }
}

async function* blobs(folder: string, snapshot: Snapshot, paths: readonly string[]): AsyncGenerator<Buffer | string> {
  for (const path of paths) {
    const data = await readSame(folder, path, snapshot.get(path)!.id);
    yield `blob\ndata ${data.length}\n`;
    yield data;
    yield '\n';
  }
}
/** 一覧を作った後に変わっていたら失敗にする */
async function readSame(folder: string, path: string, id: string): Promise<Buffer> {
  const data = await readFile(join(folder, path));
  if (blobId(data) !== id) throw new Error('file changed while reading');
  return data;
}

/** 中身を記録しない場所は、サブモジュールと同じ形で名前だけを残す */
const UNKNOWN = '1'.repeat(40);
const lines = (items: Iterable<string>): string => [...items].map((item) => `${item}\n`).join('');

function checkSize(folder: string, paths: readonly string[]): void {
  let total = 0;
  for (const path of paths) if ((total += statSync(join(folder, path)).size) > MAX_BYTES) throw new Error('too much to copy');
}

export class CopiedSnapshots implements SnapshotStore {
  readonly #blobs: string;
  readonly #trees: string;
  constructor(root: string) {
    this.#blobs = join(root, 'blobs');
    this.#trees = join(root, 'trees');
  }

  async keep(folder: string, snapshot: Snapshot): Promise<string> {
    mkdirSync(this.#blobs, { recursive: true });
    mkdirSync(this.#trees, { recursive: true });
    const missing = [...snapshot].filter((item): item is [string, Entry] => item[1] !== null && !existsSync(join(this.#blobs, item[1].id)));
    checkSize(folder, missing.map(([path]) => path));
    await eachLimit(missing, 16, async ([path, { id }]) => put(join(this.#blobs, id), await readSame(folder, path, id)));
    // 同じ中身の一覧は1つにまとまる
    const body = JSON.stringify([...snapshot].sort(([a], [b]) => (a < b ? -1 : 1)));
    const ref = createHash('sha256').update(body).digest('hex');
    if (!existsSync(join(this.#trees, ref))) await put(join(this.#trees, ref), body);
    return ref;
  }
  async open(_folder: string, ref: string): Promise<Snapshot> {
    return new Map(JSON.parse(await readFile(join(this.#trees, ref), 'utf8')));
  }
  async read(_folder: string, ids: readonly string[]): Promise<Map<string, Buffer>> {
    const found = new Map<string, Buffer>();
    for (const id of ids) {
      const data = await readFile(join(this.#blobs, id)).catch(() => null);
      if (data) found.set(id, data);
    }
    return found;
  }
  /** 使っている一覧のほかを消す。 */
  async sweep(inUse: ReadonlySet<string>): Promise<void> {
    if (!existsSync(this.#trees)) return;
    const ids = new Set<string>();
    for (const name of readdirSync(this.#trees)) {
      if (!inUse.has(name)) rmSync(join(this.#trees, name), { force: true });
      else for (const [, entry] of JSON.parse(await readFile(join(this.#trees, name), 'utf8')) as [string, Entry | null][]) if (entry) ids.add(entry.id);
    }
    for (const name of readdirSync(this.#blobs)) if (!ids.has(name)) rmSync(join(this.#blobs, name), { force: true });
  }
}

/** 途中で落ちても、書きかけが本物の名前で残らないようにする */
async function put(file: string, data: Uint8Array | string): Promise<void> {
  const temp = `${file}.${ulid()}`;
  await writeFile(temp, data);
  await rename(temp, file);
}

export type SnapshotStores = Record<Method, SnapshotStore>;
