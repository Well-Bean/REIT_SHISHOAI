/** Git の唯一の入口。本人が押したコミットなど（hooks: true）のほかは、フックを動かさない。 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '#contracts/errors';
import type { Env, Input, ProcessLauncher, RunResult } from '#providers/process';
import { isInside } from './paths.ts';

const NO_HOOKS = ['-c', `core.hooksPath=${devNull}`];
// safe.bareRepository：フォルダそのものが Git の置き場の形をしていても、置き場として扱わない
// submodule.recurse・diff.ignoreSubmodules：下のリポジトリ（サブモジュール）の中では Git を動かさない。中の設定は git-trust.ts も調べるが、守りを重ねる。
// 設定の値は .gitmodules で打ち消せるので、status と diff には引数（--ignore-submodules=all）も付ける
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit', '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'core.longpaths=true', '-c', 'core.quotepath=false'];
const TIMEOUT_MS = 120_000;

/** よくある失敗を、次にすることが分かる言葉にする。上から順に当てる */
const REASONS: readonly [RegExp, string][] = [
  [/would be overwritten|commit your changes or stash/, 'コミットしていない変更があります。先にコミットしてください'],
  [/a branch named .* already exists/, '同じ名前のブランチがあります'],
  [/already (checked out|used by worktree)/, 'ほかの会話で使っているブランチです'],
  [/invalid reference|not a valid (branch|ref)/, 'そのブランチはありません'],
  [/non-fast-forward|fetch first|stale info/, '送り先に新しい変更があります。先に取り込んでください'],
  [/remote rejected|protected branch|pre-receive/, '送り先が受け付けませんでした。保護されたブランチかもしれません'],
  [/Authentication failed|could not read (Username|Password)|Permission denied|terminal prompts disabled|returned error: 40[13]|Host key verification/, '送り先にログインできません。ターミナルで git push を試してください'],
  [/Could not resolve host|Connection (timed out|refused)|unable to access|Could not read from remote/, '送り先につながりません'],
  [/tell me who you are|empty ident|unable to auto-detect email/, 'Git に名前とメールアドレスを設定してください'],
  [/during a (merge|cherry-pick|rebase)|unmerged|needs merge|resolve your current index/, '取り込みの途中です。先に終わらせてください'],
  [/index\.lock/, 'ほかの Git の操作が終わっていません'],
];
function reasonOf(stderr: string): string {
  const known = REASONS.find(([re]) => re.test(stderr))?.[1];
  const said = /^(?:fatal|error): (.*)$/m.exec(stderr)?.[1] ?? stderr.trim().split('\n').at(-1);
  return (known ?? (said || '理由は分かりません')).slice(0, 200);
}

export interface Worktree {
  workPath: string;
  branch: string;
}

interface GitCall {
  input?: Input;
  hooks?: boolean;
  env?: Env;
  /** 信頼を確かめるフォルダ。cwd がプロジェクトの一番上のときも、プロジェクトのフォルダで確かめる（SEC-035） */
  trustAs?: string;
}

export class Git {
  readonly #processes: ProcessLauncher;
  readonly #env: Env;
  readonly #file: string | null;
  /** 作業ツリーの置き場所。利用者のフォルダを汚さないよう、アプリの保存先に置く */
  readonly #home: string;
  /** 動いている Git と、その場所 */
  readonly #active = new Map<Promise<unknown>, string>();
  /** 消している作業ツリー。中では新しく動かさない */
  readonly #removing = new Set<string>();

  /** 信頼していない Git の設定があるフォルダでは動かさない（SR-6、D-43） */
  readonly #trust: { pending(folder: string): unknown; require(folder: string): void; trustOwn?(folder: string): void } | null;

  constructor(deps: { processes: ProcessLauncher; env: Env; file: string | null; home: string; trust?: { pending(folder: string): unknown; require(folder: string): void; trustOwn?(folder: string): void } }) {
    this.#processes = deps.processes;
    this.#env = { ...Object.fromEntries(Object.entries(deps.env).filter(([name]) => !/^GIT_(?!SSH|ASKPASS)/i.test(name))), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
    this.#file = deps.file;
    this.#home = deps.home;
    this.#trust = deps.trust ?? null;
  }

  /** 最後のコミットから作る。Git が無い・管理外・まだコミットが無いときは null */
  async addWorktree(folder: string, id: string): Promise<Worktree | null> {
    const head = await this.run(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head?.code !== 0) return null;
    const prefix = (await this.must(folder, ['rev-parse', '--show-prefix'])).replace(/\r?\n$/, '');
    const name = id.toLowerCase();
    const root = join(this.#home, name);
    const branch = `shishoai/${name}`;
    mkdirSync(this.#home, { recursive: true });
    await this.must(folder, ['worktree', 'add', '-b', branch, root, 'HEAD']);
    const workPath = join(root, prefix);
    mkdirSync(workPath, { recursive: true });
    // 信頼したフォルダ（must が確かめた）から SHISHOAI が作った作業ツリーは、聞かずに使う（D-44）
    this.#trust?.trustOwn?.(root);
    this.#trust?.trustOwn?.(workPath);
    return { workPath, branch };
  }
  /** コミットしていないファイルの数。except は workPath の中の名前 */
  async uncommitted(workPath: string, except: readonly string[]): Promise<number> {
    if (!existsSync(workPath)) return 0;
    return (await this.must(workPath, ['status', '--porcelain', '--ignore-submodules=all', '--', ':/', ...except.map((name) => `:(exclude)${name}`)])).split('\n').filter(Boolean).length;
  }
  /** まだ取り込んでいないコミットがあるブランチは残る（-d）。 */
  async removeWorktree(folder: string, { workPath, branch }: Worktree): Promise<void> {
    if (existsSync(workPath)) {
      const root = (await this.must(workPath, ['rev-parse', '--show-toplevel'])).trim();
      // Windows では、中で動いている Git があるとフォルダを消せない
      this.#removing.add(workPath);
      try {
        await Promise.all([...this.#active].filter(([, cwd]) => isInside(workPath, cwd)).map(([run]) => run));
        await this.must(folder, ['worktree', 'remove', '--force', root]);
      } finally {
        this.#removing.delete(workPath);
      }
    } else await this.run(folder, ['worktree', 'prune']);
    await this.run(folder, ['branch', '-d', branch]);
  }

  /** 最後のコミット。Git が無い・管理外・まだコミットが無いときは null */
  async head(folder: string): Promise<string | null> {
    const result = await this.run(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return result?.code === 0 ? result.stdout.trim() : null;
  }
  /**
   * 作業ツリーの今の中身を、ブランチも索引も動かさずにコミットにする（比べて採るとき）。
   * except は workPath の中の、数えない名前（写しただけのルール）。
   */
  async snapshot(workPath: string, except: readonly string[]): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'shishoai-index-'));
    const env = {
      GIT_INDEX_FILE: join(dir, 'index'),
      GIT_AUTHOR_NAME: 'SHISHOAI', GIT_AUTHOR_EMAIL: 'shishoai@localhost', GIT_COMMITTER_NAME: 'SHISHOAI', GIT_COMMITTER_EMAIL: 'shishoai@localhost',
    };
    try {
      await this.must(workPath, ['read-tree', 'HEAD'], { env });
      await this.must(workPath, ['add', '-A', '--', '.', ...except.map((name) => `:(exclude)${name}`)], { env });
      const tree = (await this.must(workPath, ['write-tree'], { env })).trim();
      return (await this.must(workPath, ['commit-tree', tree, '-p', 'HEAD', '-m', 'SHISHOAI'], { env })).trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  /** コミットを消されないように、隠し参照に残す */
  async keep(folder: string, ref: string, commit: string): Promise<void> {
    await this.must(folder, ['update-ref', ref, commit]);
  }
  /** from から to への差を、作業フォルダ（索引は触らない）に当てる。reverse なら戻す。当たらなければ何も変えずに false */
  async applyDiff(folder: string, from: string, to: string, reverse = false): Promise<boolean> {
    const top = (await this.must(folder, ['rev-parse', '--show-toplevel'])).trim();
    const as = { trustAs: folder };
    const patch = await this.must(top, ['diff', '--binary', '--no-renames', '--no-ext-diff', '--no-color', '--ignore-submodules=all', '--src-prefix=a/', '--dst-prefix=b/', from, to], as);
    if (!patch) return true;
    const args = ['apply', '--binary', '--whitespace=nowarn', ...(reverse ? ['-R'] : [])];
    if ((await this.run(top, [...args, '--check', '-'], { input: patch, ...as }))?.code !== 0) return false;
    await this.must(top, [...args, '-'], { input: patch, ...as });
    return true;
  }
  /** to の中身と、作業フォルダの今の中身が違うファイルの数（from から to で変わったファイルのうち） */
  async drifted(folder: string, from: string, to: string): Promise<number> {
    const top = (await this.must(folder, ['rev-parse', '--show-toplevel'])).trim();
    const as = { trustAs: folder };
    const paths = (await this.must(top, ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', from, to], as)).split('\0').filter(Boolean);
    let count = 0;
    for (const path of paths) {
      const want = (await this.run(top, ['rev-parse', '--verify', '--quiet', `${to}:${path}`], as))?.stdout.trim() ?? '';
      const file = join(top, path);
      const now = existsSync(file) ? (await this.must(top, ['hash-object', '--', path], as)).trim() : '';
      if (want !== now) count++;
    }
    return count;
  }

  /** 失敗したら ERR-109 */
  async must(cwd: string, args: readonly string[], options: GitCall = {}): Promise<string> {
    // 信頼していない設定のフォルダでは、理由が分かるように ERR-133 で断る
    if (this.#file) this.#trust?.require(options.trustAs ?? cwd);
    const result = await this.run(cwd, args, options);
    if (result?.code === 0) return result.stdout;
    throw new AppError('ERR-109', { params: { 理由: result ? reasonOf(result.stderr) : 'Git が答えません' } });
  }
  /** Git が無い・答えない・設定を信頼していないときは null */
  async run(cwd: string, args: readonly string[], { input, env, hooks = false, trustAs }: GitCall = {}): Promise<RunResult | null> {
    if (!this.#file || [...this.#removing].some((path) => isInside(path, cwd))) return null;
    if (this.#trust?.pending(trustAs ?? cwd)) return null;
    const run = this.#processes.run({ file: this.#file, args: [...(hooks ? [] : NO_HOOKS), ...SAFE, ...args], cwd, env: { ...this.#env, ...env } }, TIMEOUT_MS, input).catch(() => null);
    this.#active.set(run, cwd);
    void run.then(() => this.#active.delete(run));
    return run;
  }
}
