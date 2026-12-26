/** 作業フォルダの「いまの中身」の一覧を作る。変更点と「元に戻す」は、この一覧どうしを比べる。 */
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, join, matchesGlob } from 'node:path';
import type { Git } from './git.ts';

export interface Entry {
  /** 中身のハッシュ。Git の blob と同じ */
  id: string;
  exec: boolean;
}
/** null は、中身を記録しないもの（読ませないファイル・大きすぎるもの・リンクなど）。フォルダなら、その中も同じ */
export type Snapshot = Map<string, Entry | null>;
export interface Change {
  path: string;
  before: Entry | null;
  after: Entry | null;
}
export type Method = 'git_ref' | 'copy';

const WINDOWS = process.platform === 'win32';
const MAX_FILE = 50_000_000;
const MAX_FILES: Record<Method, number> = { git_ref: 100_000, copy: 20_000 };
const SKIP = new Set(['.git', 'node_modules']);

export const blobId = (data: Uint8Array): string => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
export const sameEntry = (a: Entry | null | undefined, b: Entry | null | undefined): boolean => a?.id === b?.id && a?.exec === b?.exec;

export class Scanner {
  readonly #git: Git;
  /** 変わっていないファイルを読み直さないための控え */
  readonly #seen = new Map<string, { stamp: string; id: string }>();

  constructor(git: Git) {
    this.#git = git;
  }

  async methodFor(folder: string): Promise<Method> {
    // 起動に時間がかかるので、まとめて聞く
    const ask = (...args: string[]) => this.#git.run(folder, args);
    const [about, ignored] = await Promise.all([ask('rev-parse', '--is-inside-work-tree', '--show-object-format'), ask('check-ignore', '-q', '.')]);
    return about?.code === 0 && /^true\s+sha1\s*$/.test(about.stdout) && ignored?.code === 1 ? 'git_ref' : 'copy';
  }

  async scan(folder: string, ignorePatterns: readonly string[], method: Method): Promise<Snapshot> {
    const { files, unknown } = method === 'git_ref' ? await this.#listGit(folder) : await walk(folder);
    if (files.length > MAX_FILES[method]) throw new Error('too many files');
    const found: Snapshot = new Map(unknown.map((path) => [path, null]));
    const ignored = matcher(ignorePatterns);
    await eachLimit(files, 16, async (path) => {
      const entry = await this.#entry(folder, path, ignored);
      if (entry !== undefined) found.set(path, entry);
    });
    return found;
  }

  /** 決まったファイルだけを調べる。無いものは入らない */
  async look(folder: string, ignorePatterns: readonly string[], paths: Iterable<string>): Promise<Snapshot> {
    const found: Snapshot = new Map();
    const ignored = matcher(ignorePatterns);
    await eachLimit([...paths], 16, async (path) => {
      const entry = await this.#entry(folder, path, ignored);
      // 大文字と小文字だけが違う名前は、別のファイルとして扱う
      if (entry !== undefined && (entry === null || (await sameName(join(folder, path))))) found.set(path, entry);
    });
    return found;
  }

  async contents(folder: string, paths: readonly string[]): Promise<Map<string, Buffer>> {
    const found = new Map<string, Buffer>();
    await eachLimit(paths, 16, async (path) => {
      const data = await readFile(join(folder, path)).catch(() => null);
      if (data) found.set(path, data);
    });
    return found;
  }

  async #listGit(folder: string): Promise<{ files: string[]; unknown: string[] }> {
    const list = async (...args: string[]) => (await this.#git.must(folder, ['ls-files', '-z', ...args])).split('\0').filter(Boolean);
    const [listed, hidden] = await Promise.all([list('-c', '-o', '--exclude-standard'), list('-o', '-i', '--exclude-standard', '--directory')]);
    const all = [...new Set(listed)];
    const trim = (path: string) => path.replace(/\/$/, '');
    return { files: all.filter((p) => !p.endsWith('/')), unknown: [...hidden, ...all.filter((p) => p.endsWith('/'))].map(trim).filter(Boolean) };
  }

  async #entry(folder: string, path: string, ignored: (path: string) => boolean): Promise<Entry | null | undefined> {
    const file = join(folder, path);
    let info: Stats;
    try {
      info = await lstat(file);
    } catch (error) {
      return isMissing(error) ? undefined : null;
    }
    if (!info.isFile() || info.size > MAX_FILE || isOnlineOnly(info) || path.includes('\n') || ignored(path)) return null;
    const exec = !WINDOWS && (info.mode & 0o100) !== 0;
    const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
    const seen = this.#seen.get(file);
    if (seen?.stamp === stamp) return { id: seen.id, exec };
    try {
      const id = blobId(await readFile(file));
      this.#seen.set(file, { stamp, id });
      return { id, exec };
    } catch (error) {
      return isMissing(error) ? undefined : null;
    }
  }
}

export function compare(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = [];
  for (const [path, entry] of before) {
    if (!entry) continue;
    const now = lookup(after, path);
    if (now !== null && !sameEntry(entry, now)) changes.push({ path, before: entry, after: now ?? null });
  }
  for (const [path, entry] of after) if (entry && lookup(before, path) === undefined) changes.push({ path, before: null, after: entry });
  return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** undefined は「無い」、null は「分からない」 */
function lookup(snapshot: Snapshot, path: string): Entry | null | undefined {
  const entry = snapshot.get(path);
  if (entry !== undefined) return entry;
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) if (snapshot.get(path.slice(0, end)) === null) return null;
  return undefined;
}

async function walk(root: string): Promise<{ files: string[]; unknown: string[] }> {
  const files: string[] = [];
  const unknown: string[] = [];
  const folders = [''];
  for (let at = folders.pop(); at !== undefined && files.length <= MAX_FILES.copy; at = folders.pop()) {
    const items = await readdir(join(root, at), { withFileTypes: true }).catch(() => null);
    if (!items) {
      if (at === '') throw new Error('folder is not readable');
      unknown.push(at.slice(0, -1));
      continue;
    }
    for (const item of items) {
      const path = at + item.name;
      if (SKIP.has(item.name)) unknown.push(path);
      else if (item.isDirectory()) folders.push(`${path}/`);
      else files.push(path);
    }
  }
  return { files, unknown };
}

/** OneDrive などで、中身がまだ PC に無いもの。読むとダウンロードが始まる */
const isOnlineOnly = (info: Stats): boolean => info.size > 4096 && info.blocks === 0 && Date.now() - info.mtimeMs > 60_000;
const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

async function sameName(file: string): Promise<boolean> {
  const real = await realpath(file).catch(() => file);
  return basename(real).normalize() === basename(file).normalize();
}

/** 「*.pem」のような書き方を、パス全体とフォルダ・ファイルの名前のどちらにも当てる。 */
export function matcher(patterns: readonly string[]): (path: string) => boolean {
  const tests = patterns.map((raw) => {
    const pattern = raw.replaceAll('\\', '/').replace(/^\.?\/|\/$/g, '').toLowerCase();
    if (/[[\]{}!]/.test(pattern)) return (text: string) => matchesGlob(text, pattern);
    const source = pattern.replace(/[.+^$()|]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => (m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : m === '*' ? '[^/]*' : '[^/]'));
    const re = new RegExp(`^${source}$`);
    return (text: string) => re.test(text);
  });
  return (path) => {
    const parts = path.toLowerCase().split('/');
    return tests.some((hit) => parts.some((part, i) => hit(part) || hit(parts.slice(0, i + 1).join('/'))));
  };
}

export async function eachLimit<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}
