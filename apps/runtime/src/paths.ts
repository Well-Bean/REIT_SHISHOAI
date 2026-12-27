/** パスの共通処理。「作業フォルダの中か」の判定はここだけで行う（SR-6）。 */
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AppError } from '#contracts/errors';

/** まだ無いファイルも、存在する親までリンクをたどって本当の場所にする。 */
function realTarget(path: string): string {
  const rest: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(realTarget(root), realTarget(resolve(root, target)));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * 作業フォルダから見た、本当の場所（リンクをたどった先）の区切りの並び。フォルダの外なら null。
 * 「守る場所か」の判定に使う：リンク越しの別名で、守る場所に書かせない（SR-6）。
 */
export function realSegments(root: string, target: string): string[] | null {
  const rel = relative(realTarget(root), realTarget(resolve(root, target)));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(/[\\/]+/).filter(Boolean);
}

/** 絶対パスで、あって、書き込めるフォルダの正式なパスを返す。だめなら ERR-117。 */
export function requireWritableFolder(path: string): string {
  if (!isAbsolute(path)) throw new AppError('ERR-002', { issues: [{ field: 'path', code: 'ERR-002' }] });
  try {
    const real = realpathSync.native(path);
    if (!statSync(real).isDirectory()) throw new Error('not a directory');
    // Windows では権限の問い合わせが当てにならないので、実際に書いて確かめる
    const probe = join(real, `.shishoai-${randomUUID()}.tmp`);
    try {
      writeFileSync(probe, '', { flag: 'wx' });
    } finally {
      rmSync(probe, { force: true });
    }
    return real;
  } catch {
    throw new AppError('ERR-117');
  }
}

export function has(folder: string, name: string): boolean {
  return existsSync(join(folder, name));
}

const HOME = /(^|[\s"'=>(:,;|&])~(?=$|[\\/\s"'])|\$\{?(env:)?(HOME|USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|ProgramFiles|ProgramData|SystemRoot|WINDIR|PUBLIC|OLDPWD)\b|%(USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|ProgramFiles|ProgramData|SystemRoot|WINDIR|PUBLIC)%/i;
const HARMLESS = /^\/dev\/(null|stdout|stderr|stdin|tty)$/;
const WINDOWS = process.platform === 'win32';
// Windows では「/F」のような指定と区別するため、区切りが2つあるものだけをパスとみなす
const ABSOLUTE = WINDOWS ? /^([a-z]:([\\/]|$)|\\\\|\/[^\\/]+\/)/i : /^\//;
const CLIMBS = /(^|[\\/])\.\.([\\/]|$)/;

/** Git Bash の /c/Users は C:/Users のこと */
export const toNativePath = (path: string): string => resolve(WINDOWS ? path.replace(/^\/([a-z])\//i, '$1:/') : path);

/** ホームなどを指す、場所の決まらない言葉（~・環境変数）があるか */
export const hasHomeWord = (command: string): boolean => HOME.test(command);

/** コマンドの文に、作業フォルダの外を指す場所が書かれているか */
export const mentionsOutside = (root: string, cwd: string, command: string): boolean => hasHomeWord(command) || outsidePaths(root, cwd, command).length > 0;

/**
 * コマンドの文に書かれた、作業フォルダの外を指す場所。
 * 文だけで分かるものを拾う。スクリプトの中で何に書くかまでは分からないので、許可の画面と合わせて使う。
 */
export function outsidePaths(root: string, cwd: string, command: string): string[] {
  // 最初の言葉は動かすプログラムなので、場所を問わない（PowerShell は「& '場所'」と書く）
  const rest = command.trim().replace(/^(?:&\s*(?=["']))?("[^"]*"|'[^']*'|[^\s"';|&<>]+)/, '');
  const outside = (path: string): string | null => {
    if (HARMLESS.test(path) || !(ABSOLUTE.test(path) || CLIMBS.test(path))) return null;
    const target = resolve(cwd, WINDOWS ? path.replace(/^\/([a-z])\//i, '$1:/') : path);
    return isInside(root, target) ? null : target;
  };
  const found: string[] = [];
  const unquoted = rest.replace(/"([^"]*)"|'([^']*)'/g, (all: string, a?: string, b?: string) => {
    const text = a ?? b ?? '';
    // 空白のあるパスは、ひとまとまりで確かめる
    const onePath = ABSOLUTE.test(text) && !CLIMBS.test(text) && !/[;|&<>`$]/.test(text);
    if (!onePath) return all;
    const target = outside(text);
    if (target !== null) found.push(target);
    return ' ';
  });
  for (const word of unquoted.split(/[\s"'`;|&<>()=,{}]+/)) {
    const target = outside(word);
    if (target !== null) found.push(target);
  }
  return found;
}
