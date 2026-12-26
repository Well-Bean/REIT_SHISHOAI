/** 人が押して行う Git の操作（FR-39・SR-15）。資格情報は読まず、本人の Git に任せる。 */
import type { GitStatus } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Git } from './git.ts';
import { matcher } from './snapshot.ts';

const gitError = (reason: string) => new AppError('ERR-109', { params: { 理由: reason } });
/** 送り先の名前として受け付ける形。「-」で始まるものは、Git への指定として読まれる */
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const DIFF_MAX = 20_000;

export class GitWork {
  readonly #git: Git;
  constructor(git: Git) {
    this.#git = git;
  }

  /** Git が無い・管理外なら null */
  async status(folder: string, ignorePatterns: readonly string[]): Promise<GitStatus | null> {
    const inside = await this.#git.run(folder, ['rev-parse', '--is-inside-work-tree']);
    if (inside?.code !== 0 || inside.stdout.trim() !== 'true') return null;
    const ask = async (...args: string[]) => (await this.#git.run(folder, args))?.stdout.trim() ?? '';
    const [branch, branches, remotes, files] = await Promise.all([
      ask('branch', '--show-current'),
      ask('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'),
      ask('remote'),
      this.#files(folder, ignorePatterns),
    ]);
    // 送り先の名前は、決まった形のものだけを使う（「-」で始まる名前は、Git への指定として読まれる）
    const names = remotes.split(/\r?\n/).filter((name) => REMOTE_NAME.test(name));
    const own = branch && (await ask('config', '--get', `branch.${branch}.remote`));
    const name = [own, 'origin'].find((r) => r && names.includes(r)) ?? names[0];
    const [url, unpushed] = name ? await Promise.all([ask('remote', 'get-url', '--push', name), ask('rev-list', '--count', 'HEAD', '--not', `--remotes=${name}`)]) : ['', ''];
    // URL の無い送り先は、Git が名前をそのままパスとして読み、フォルダの中の別のリポジトリへ送ってしまう（SEC-034）
    const usable = name && url && url !== name;
    return {
      branch: branch || null,
      branches: branches.split(/\r?\n/).filter(Boolean),
      files: files.length,
      remote: usable ? { name, url: withoutLogin(url) } : null,
      unpushed: usable ? Number(unpushed) || 0 : 0,
    };
  }

  async switchBranch(folder: string, name: string, create: boolean): Promise<void> {
    const valid = await this.#git.run(folder, ['check-ref-format', `refs/heads/${name}`]);
    if (valid?.code !== 0 || name.startsWith('-')) throw gitError('ブランチの名前に使えない文字があります');
    await this.#git.must(folder, ['switch', '--quiet', ...(create ? ['-c'] : ['--no-guess']), name], { hooks: true });
  }

  /** 作業フォルダの中の変更だけを入れる。AI に読ませないファイルは、新しく足さない。 */
  async commit(folder: string, message: string, ignorePatterns: readonly string[]): Promise<{ commit: string; files: number }> {
    const files = await this.#files(folder, ignorePatterns);
    if (files.length === 0) throw gitError('コミットする変更がありません');
    const input = files.map((f) => `:(top,literal)${f.path}\0`).join('');
    const only = ['--pathspec-from-file=-', '--pathspec-file-nul'];
    await this.#git.must(folder, ['add', '-A', ...only], { input });
    // フォルダの外で準備してあるものは巻き込まない
    await this.#git.must(folder, ['commit', '--quiet', '--only', '--cleanup=whitespace', '-m', message, ...only], { input, hooks: true });
    return { commit: (await this.#git.must(folder, ['rev-parse', '--short', 'HEAD'])).trim(), files: files.length };
  }

  async push(folder: string, remote: string, branch: string): Promise<void> {
    if (!REMOTE_NAME.test(remote)) throw gitError('送り先の名前に使えない文字があります');
    const url = (await this.#git.run(folder, ['remote', 'get-url', '--push', remote]))?.stdout.trim() ?? '';
    if (!url || url === remote) throw gitError('送り先の URL がありません');
    await this.#git.must(folder, ['push', '--set-upstream', '--', remote, `refs/heads/${branch}:refs/heads/${branch}`], { hooks: true });
  }

  /** メッセージ案のもとにする変更。長いものは途中まで */
  async describe(folder: string, ignorePatterns: readonly string[]): Promise<string> {
    const files = await this.#files(folder, ignorePatterns);
    const ignored = matcher(ignorePatterns);
    const open = files.filter((f) => f.code !== '??' && !ignored(f.path)).slice(0, 200);
    const diff = open.length > 0 ? await this.#git.run(folder, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', '--', ...open.map((f) => `:(top,literal)${f.path}`)]) : null;
    return `${files.slice(0, 200).map((f) => `${f.code === '??' ? '新しいファイル' : f.code} ${f.path}`).join('\n')}\n\n${diff?.stdout ?? ''}`.slice(0, DIFF_MAX);
  }

  async #files(folder: string, ignorePatterns: readonly string[]): Promise<{ code: string; path: string }[]> {
    const out = await this.#git.must(folder, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all', '--', '.']);
    const ignored = matcher(ignorePatterns);
    return out
      .split('\0')
      .filter(Boolean)
      .map((line) => ({ code: line.slice(0, 2), path: line.slice(3) }))
      .filter((f) => f.code !== '??' || !ignored(f.path));
  }
}

/** 送り先に書かれた名前やパスワードを、画面に出さない */
const withoutLogin = (url: string): string => url.replace(/^([a-z][\w+.-]*:\/\/)[^/]*@/i, '$1').replace(/^(https?:[^?#]*)[?#].*$/i, '$1');
