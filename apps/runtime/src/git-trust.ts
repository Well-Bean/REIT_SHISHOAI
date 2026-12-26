/**
 * 開いたフォルダの Git の置き場を信頼してよいか（SR-6、D-43・D-44）。
 * Git は、リポジトリの中の設定（.git/config）とフックに書かれたプログラムを、status や diff のような読むだけの操作でも動かす。
 * 人からもらったフォルダ（zip など）に細工した .git が入っていると、開いて状態を見ただけで、作者のプログラムが動く。
 *
 * 決まり（D-44）：開いたフォルダかその上に Git の置き場らしいもの（.git か HEAD）があれば、中身にかかわらず、
 * そのフォルダで最初に1度だけ本人に聞く。信頼するまで、そのフォルダでは Git も AI もターミナルも動かさない。
 * 置き場があるかどうかは、中身を読まずに名前だけで決める（findMarkers）。Git 本体の読み方を写す必要が無いので、写しそこねが
 * 「聞かずに動く」にならない。
 *
 * 中身の調べ（inspectGit）は、聞くときの判断の材料（プログラムを動かす指定の数と名前）と、信頼した後に指定が変わったら
 * 聞き直すための鍵にだけ使う。見落としがあっても、聞かずに動くことにはならない。
 * 調べるときも、置き場に書かれた別の場所（ネットワークの共有など）は開きに行かない。
 */
import { createHash } from 'node:crypto';
import { type Dirent, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AppError } from '#contracts/errors';
import { isInside } from './paths.ts';

/** Git が .git のファイルを読む上限と同じ（これを超えると Git も使わない） */
const POINTER_MAX = 1024 * 1024;
/** これより大きい設定・フックは、中身を確かめられないものとして扱う */
const CONFIG_MAX = 1024 * 1024;
const HOOK_MAX = 256 * 1024;
const HOOKS_MAX = 50;
/** 索引（index）の上限。超えたら確かめられない */
const INDEX_MAX = 64 * 1024 * 1024;
/** 索引に登録された下のリポジトリの数。超えたら確かめられない */
const LINKS_MAX = 1000;
/** 1つの置き場で読み込む設定（include）の数 */
const INCLUDES_MAX = 20;
/** 画面に出す項目の名前の長さ */
const LABEL_MAX = 60;
/** 設定から読み込む設定（include）をたどる深さ */
const INCLUDE_DEPTH = 3;
/** 下のリポジトリをたどる深さと数 */
const NESTED_DEPTH = 5;
const REPOS_MAX = 100;
/** .git/modules の下を歩くフォルダの数 */
const MODULES_WALK_MAX = 2000;
/** 画面に出す項目の数 */
const SHOWN = 8;

/**
 * 害のないことが分かっている項目（節.項目。小節は名前に入れない）。ここに無いものは、プログラムを動かす・通信先や読むファイルを変える・
 * 守りを弱めるおそれがあるとみなす。節ごとには許さない（Git の新しい版で項目が増えても、自動では通さない）。
 * 足すときは、git-config の資料で、プログラムもファイルも送り先も指さないことを確かめる。
 */
const SAFE_KEYS = new Set([
  'core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.ignorecase', 'core.precomposeunicode', 'core.symlinks',
  'core.autocrlf', 'core.eol', 'core.safecrlf', 'core.longpaths', 'core.quotepath', 'core.untrackedcache', 'core.preloadindex', 'core.fscache',
  'core.abbrev', 'core.compression', 'core.bigfilethreshold', 'core.protectntfs', 'core.protecthfs', 'core.trustctime', 'core.checkstat', 'core.commentchar',
  'remote.url', 'remote.fetch', 'remote.pushurl', 'remote.push', 'remote.tagopt', 'remote.mirror', 'remote.prune', 'remote.prunetags', 'remote.skipdefaultupdate',
  'remote.pushdefault',
  'branch.remote', 'branch.pushremote', 'branch.merge', 'branch.rebase', 'branch.description', 'branch.vscode-merge-base', 'branch.gh-merge-base',
  'user.name', 'user.email', 'user.signingkey', 'user.useconfigonly',
  'submodule.url', 'submodule.active', 'submodule.update', 'submodule.branch',
  'extensions.worktreeconfig', 'extensions.objectformat', 'extensions.refstorage',
  'init.defaultbranch', 'pull.rebase', 'pull.ff', 'push.default', 'push.autosetupremote', 'push.followtags', 'fetch.prune', 'fetch.prunetags',
  'merge.ff', 'merge.conflictstyle', 'merge.renames', 'merge.renamelimit', 'merge.log', 'merge.stat',
  'rebase.autostash', 'rebase.autosquash', 'rebase.updaterefs',
  'diff.renames', 'diff.renamelimit', 'diff.algorithm', 'diff.colormoved',
  'commit.gpgsign', 'tag.gpgsign', 'color.ui', 'gc.auto', 'gc.autodetach', 'lfs.repositoryformatversion', 'lfs.url', 'lfs.access', 'lfs.locksverify',
]);
/**
 * 送り先として受け付ける書き方は、ネットワークの先だけ。「ext::」のようなプログラムを動かす送り方も、手元のフォルダも入らない
 * （手元のフォルダへ送ると、Git は送り先の置き場のフックを動かす。そこは調べていない）
 */
const SAFE_URL = /^(https?:\/\/|ssh:\/\/|git:\/\/|[\w.-]+@[\w.-]+:(?!:))\S*$/;
/** 送り先の名前（remote の小節の名前）。URL やパスをじかに書いたものは入らない */
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const TRUE = /^(true|yes|on|1)$/i;
/** 画面で先に出す、プログラムを動かす種類 */
const FIRST = /^(core\.(fsmonitor|hookspath|sshcommand)|filter\.|diff\.external|hooks|include|\.git|下の)/;
const RUNS_PROGRAM = /^(filter\.|diff\.(external|textconv|command)|merge\.driver|core\.(fsmonitor|sshcommand|pager|editor|hookspath|gitproxy|askpass|alternaterefscommand)|hooks|alias\.|credential\.|gc\.|gpg\.|sequence\.|uploadpack\.|receive\.|pager\.|include)/;

export interface GitFinding {
  /** 信頼を覚える鍵。Git の置き場と、害がないと確かめられなかった項目の値・フックの中身から作る */
  fingerprint: string;
  /** 害がないと確かめられなかった項目の名前（値は入れない）。プログラムを動かす種類が先 */
  items: string[];
}

export interface GitConfigEntry {
  /** 節.項目（小節は入れない）。小文字 */
  name: string;
  /** 節.小節.項目。小節は書かれたとおり */
  full: string;
  value: string;
}

/**
 * 設定の文を、Git 本体（config.c の git_parse_source）と同じ決まりで項目の並びにする。
 * Git が読めない文は null。1バイト1文字（latin1）で渡すこと。
 */
export function parseGitConfig(text: string): GitConfigEntry[] | null {
  const entries: GitConfigEntry[] = [];
  let at = text.startsWith('ï»¿') ? 3 : 0;
  let eof = false;
  /** Git の get_next_char：CRLF は改行1つ。終わりは改行として1度返す */
  const next = (): string => {
    if (at >= text.length) {
      eof = true;
      return '\n';
    }
    let c = text[at++]!;
    if (c === '\r' && text[at] === '\n') {
      at++;
      c = '\n';
    }
    return c;
  };
  const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  const isAlpha = (c: string) => /^[A-Za-z]$/.test(c);
  const isKeyChar = (c: string) => /^[A-Za-z0-9-]$/.test(c);

  /** 「[節]」「[節 "小節"]」「[節.小節]」。読めなければ null */
  const header = (): { section: string; prefix: string } | null => {
    let name = '';
    for (;;) {
      let c = next();
      if (eof) return null;
      if (c === ']') break;
      if (isSpace(c)) {
        do {
          if (c === '\n') return null;
          c = next();
        } while (isSpace(c));
        if (c !== '"') return null;
        name += '.';
        for (;;) {
          c = next();
          if (c === '\n') return null;
          if (c === '"') break;
          if (c === '\\') {
            c = next();
            if (c === '\n') return null;
          }
          name += c;
        }
        if (next() !== ']') return null;
        break;
      }
      if (!isKeyChar(c) && c !== '.') return null;
      name += c.toLowerCase();
    }
    if (name === '') return null;
    const dot = name.indexOf('.');
    return { section: dot < 0 ? name : name.slice(0, dot), prefix: name };
  };
  /** 値。行の終わりまで読む。読めなければ null */
  const value = (): string | null => {
    let out = '';
    let quote = false;
    let comment = false;
    // 値の途中の空白はそのまま残し、後ろの空白は落とす
    let space = '';
    for (;;) {
      let c = next();
      if (c === '\n') return quote ? null : out;
      if (comment) continue;
      if (isSpace(c) && !quote) {
        if (out.length > 0) space += c;
        continue;
      }
      if (!quote && (c === ';' || c === '#')) {
        comment = true;
        continue;
      }
      out += space;
      space = '';
      if (c === '\\') {
        c = next();
        if (c === '\n') continue;
        if (c === 't') c = '\t';
        else if (c === 'b') c = '\b';
        else if (c === 'n') c = '\n';
        else if (c !== '\\' && c !== '"') return null;
        out += c;
        continue;
      }
      if (c === '"') {
        quote = !quote;
        continue;
      }
      out += c;
    }
  };

  let current: { section: string; prefix: string } | null = null;
  let comment = false;
  for (;;) {
    let c = next();
    if (c === '\n') {
      if (eof) return entries;
      comment = false;
      continue;
    }
    if (comment || isSpace(c)) continue;
    if (c === '#' || c === ';') {
      comment = true;
      continue;
    }
    if (c === '[') {
      current = header();
      if (!current) return null;
      continue;
    }
    // 節の外の項目は Git でも意味を持たないが、確かめられないので読めない扱いにする
    if (!isAlpha(c) || !current) return null;
    let key = c.toLowerCase();
    for (;;) {
      c = next();
      if (eof || !isKeyChar(c)) break;
      key += c.toLowerCase();
    }
    while (c === ' ' || c === '\t') c = next();
    let text_: string | null = 'true';
    if (c !== '\n') {
      if (c !== '=') return null;
      text_ = value();
      if (text_ === null) return null;
    }
    entries.push({ name: `${current.section}.${key}`, full: `${current.prefix}.${key}`, value: text_ });
    if (eof) return entries;
  }
}

function isSafe({ name, value }: GitConfigEntry): boolean {
  if (!SAFE_KEYS.has(name)) return false;
  if (name === 'remote.url' || name === 'remote.pushurl' || name === 'submodule.url' || name === 'lfs.url') return SAFE_URL.test(value) && !value.startsWith('-');
  // 送り先の名前の代わりに、URL やパスをじかに書ける
  if (name === 'branch.remote' || name === 'branch.pushremote' || name === 'remote.pushdefault') return value === '.' || REMOTE_NAME.test(value);
  // 「!コマンド」は、取り込むたびにそのコマンドを動かす
  if (name === 'submodule.update') return ['checkout', 'rebase', 'merge', 'none'].includes(value);
  // 偽にすると、Git が .git の別名への書き込みを防がなくなる
  if (name === 'core.protectntfs' || name === 'core.protecthfs') return TRUE.test(value);
  return true;
}

/** ネットワークの場所の書き方（Windows の共有、Mac の自動でつながる /net・/Network） */
const NETWORK = /^([\\/]{2}|\\\\\?\\UNC\\|\/(net|Network)(\/|$))/i;
const outsideMemo = new Map<string, { at: number; out: boolean }>();
/** 本人が開いたフォルダ。その場所そのもの（ネットワークの場所でも）は本人が選んだので調べ、確かめるのは下の部分だけにする（SEC-050） */
const roots: string[] = [];
function openedRoot(folder: string): void {
  const full = resolve(folder);
  if (roots.includes(full)) return;
  if (roots.length >= 50) roots.shift();
  roots.push(full);
  outsideMemo.clear();
}
/**
 * その場所を、確かめずに開いてよいか（よくなければ true：確かめられない。SEC-047・049・050・051）。
 * - 開いたフォルダの下：開いたフォルダから1部品ずつ lstat して進み、リンクは先が開いたフォルダの中のとき（鎖も）だけ通す
 * - 開いたフォルダとその上：本人の選んだ場所なので通す
 * - それ以外（置き場に書かれた別の場所）：上から1部品ずつ進み、ネットワークの場所を指す・つながるリンクがあれば止める
 */
function reachesOutside(path: string, depth = 0): boolean {
  const full = resolve(path);
  if (depth > 40) return true;
  const now = Date.now();
  const memo = outsideMemo.get(full);
  if (memo && now - memo.at < 2_000) return memo.out;
  const out = walkOutside(full, depth);
  if (outsideMemo.size > 5_000) outsideMemo.clear();
  outsideMemo.set(full, { at: now, out });
  return out;
}
function walkOutside(full: string, depth: number): boolean {
  const root = roots.filter((r) => full === r || full.startsWith(r.endsWith(sep) ? r : r + sep)).sort((a, b) => b.length - a.length)[0];
  if (root === undefined && roots.some((r) => r === full || r.startsWith(full.endsWith(sep) ? full : full + sep))) return false;
  if (root === undefined && NETWORK.test(full)) return true;
  const start = root ?? '';
  const rest = root === undefined ? full : full.slice(root.length);
  let current = start;
  for (const part of rest.split(/[\\/]/)) {
    if (part === '' && current !== '') continue;
    current = current === '' ? `${part}${sep}` : join(current, part);
    if (part === '') continue;
    let link: string | null = null;
    try {
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) break;
      if (stat.isSymbolicLink()) link = readlinkSync(current);
    } catch {
      break;
    }
    if (link === null) continue;
    if (root !== undefined) {
      // 開いたフォルダの下のリンクは、先が開いたフォルダの中を指すときだけたどる（外の本人のファイル・ネットワークへ行かない）
      if (!pointsInside(root, current) || reachesOutside(resolve(dirname(current), link), depth + 1)) return true;
    } else if (NETWORK.test(link) || reachesOutside(resolve(dirname(current), link), depth + 1)) return true;
  }
  return false;
}
/** リンクなら、その文字（鍵に入れて、指す先を変えたら聞き直す）。リンクでなければ空 */
function linkText(path: string): string {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : '';
  } catch {
    return '';
  }
}

/**
 * 置き場の中の場所の種類。リンクは 'link'（あるが、フォルダとしては調べない）。外へつながる場所・確かめられないものも 'link' として「ある」側に倒す。
 */
type Kind = 'file' | 'dir' | 'link' | 'none';
function kindOf(path: string): Kind {
  if (reachesOutside(dirname(path))) return 'link';
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return !stat ? 'none' : stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file';
  } catch {
    return 'link';
  }
}
/** あるか。確かめられないもの・外へつながる場所も「ある」（信頼を聞く前に外へつながない。SEC-047） */
function present(path: string): boolean {
  if (reachesOutside(dirname(path))) return true;
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}
/**
 * ファイルを上限までの大きさで読む。リンクは、先が外へつながらないときだけ先を読む（中身の変化も鍵に入れる。SEC-049）。
 * 無い・大きい・読めない・外へつながるは null
 */
function readPlain(file: string, max: number): string | null {
  if (reachesOutside(file)) return null;
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size <= max ? readFileSync(file, 'latin1') : null;
  } catch {
    return null;
  }
}
/** フォルダの中の名前。外へつながる場所は読まない（SEC-047 の c） */
function namesIn(dir: string): string[] {
  if (reachesOutside(dir)) throw new Error('outside');
  return readdirSync(dir);
}
/**
 * base から見た rel の場所を、OS と同じ読み方で解く。Mac・Linux では「..」をリンクの先の親として解く（Node の resolve は文字の上で畳む）。
 * 文字の上で畳んだ場所と違えば null（Git と SHISHOAI が別の置き場を見ることになる。SEC-028）。Windows は Git も OS も文字の上で畳む。
 */
function osResolve(base: string, rel: string): string | null {
  const textual = resolve(base, rel);
  if (process.platform === 'win32' || !rel.split(/[\\/]/).includes('..')) return textual;
  let current = isAbsolute(rel) ? '/' : real(base);
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      current = dirname(current);
      continue;
    }
    current = join(current, part);
    try {
      // 途中のリンクは先をたどらない（信頼を聞く前に外へつながない。SEC-047）。「..」と組み合わさると読み方がずれうるので、確かめられない
      if (reachesOutside(dirname(current)) || lstatSync(current).isSymbolicLink()) return null;
    } catch {
      // まだ無い場所は、文字のまま進む
    }
  }
  return current === real(textual) || current === textual ? textual : null;
}
/** 上限までの大きさのふつうのファイルなら、1バイト1文字で読む。無い・大きい・読めない・リンクは null */
const readBytes = (file: string, max: number): string | null => readPlain(file, max);
/** 本当の場所。外へつながる場所は、たどらずに文字のまま返す（SEC-047）。手元のリンク（Mac の /tmp など）はたどる（同じ場所を同じ鍵にするため） */
const real = (path: string): string => {
  const full = resolve(path);
  if (reachesOutside(full)) return full;
  try {
    return realpathSync.native(full);
  } catch {
    return full;
  }
};
const utf8 = (bytes: string): string => Buffer.from(bytes, 'latin1').toString('utf8');

/**
 * 置き場の中に書かれたパス（バイトの並び）を文字にする。Git と OS が別の場所として読みうる書き方は null（確かめられない）：
 * 文字として正しくないバイト、NUL、Windows が落とす末尾の点・空白、「:」（ドライブの頭のほか）、短い別名（~数字）。
 */
export function decodePath(bytes: string): string | null {
  if (bytes === '' || bytes.includes('\0')) return null;
  const text = utf8(bytes);
  // ネットワークの共有・装置の書き方は、開きに行かない（信頼を聞く前に外へつながない）
  if (/^[\\/]{2}/.test(text)) return null;
  if (Buffer.from(text, 'utf8').toString('latin1') !== bytes) return null;
  const body = /^[A-Za-z]:[\\/]/.test(text) ? text.slice(2) : text;
  for (const part of body.split(/[\\/]/)) {
    if (part === '.' || part === '..') continue;
    if (/[. ]$/.test(part) || part.includes(':') || /~\d/.test(part)) return null;
  }
  return text;
}

interface Repo {
  gitDir: string;
  /** 作業フォルダの一番上。持たない形なら null */
  workRoot: string | null;
}

/**
 * dir の「.git」が指す置き場。Git の read_gitfile と同じ読み方：「gitdir: 」で始まり、落とすのは末尾の改行だけ。
 * 無ければ null、読めなければ 'unreadable'。
 */
function dotGit(dir: string): string | null | 'unreadable' {
  const path = join(dir, '.git');
  const kind = kindOf(path);
  if (kind === 'none') return null;
  if (kind === 'dir') return path;
  // .git がフォルダへのリンクなら、先が外へつながらないときだけ、先を置き場として調べる（SEC-049）
  if (kind === 'link' && !reachesOutside(path)) {
    try {
      if (statSync(path).isDirectory()) return path;
    } catch {
      return 'unreadable';
    }
  }
  const text = readBytes(path, POINTER_MAX);
  if (text === null || !text.startsWith('gitdir: ')) return 'unreadable';
  const target = decodePath(text.slice(8).replace(/[\r\n]+$/, ''));
  if (target === null) return 'unreadable';
  // 指す先に置き場が見つからないなら、読み方がずれているかもしれない。確かめられない側に倒す
  const found = osResolve(dir, target);
  return found !== null && looksLikeGitDir(found) ? found : 'unreadable';
}
/** 置き場らしいものが1つでもあるか（Git の判定より広く取る） */
const looksLikeGitDir = (dir: string): boolean => ['HEAD', 'config', 'objects', 'refs', 'commondir'].some((name) => kindOf(join(dir, name)) !== 'none');

/**
 * フォルダから一番上まで、置き場らしいものをすべて探す。Git が使うのはふつう一番近い1つだが、どれを使うかの見分け（HEAD の中身など）を
 * Git と同じにし続けるのは難しいので、途中で止めずに全部を調べる側に入れる。Git の管理外なら repos は空。
 */
export function findRepos(folder: string): { repos: Repo[]; problems: string[]; proof: string[] } {
  openedRoot(folder);
  const repos: Repo[] = [];
  const problems: string[] = [];
  // 読めない .git の場所と中身。同じ場所で中身を入れ替えたら、聞き直す（SEC-035）
  const proof: string[] = [];
  for (let dir = resolve(folder); ; ) {
    const found = dotGit(dir);
    // 使えない .git のファイル。中身を確かめられないので、信頼しない側に倒す
    if (found === 'unreadable') {
      problems.push('.git（読めません）');
      proof.push(`${dir}\0${readBytes(join(dir, '.git'), POINTER_MAX) ?? 'large'}`);
    } else if (found !== null && (found !== join(dir, '.git') || looksLikeGitDir(found))) repos.push({ gitDir: found, workRoot: dir });
    // 作業フォルダを持たない形（フォルダそのものが置き場）
    // HEAD があれば、ほかが揃っていなくても候補として調べる（findMarkers は HEAD だけで聞く。材料もそろえる。SEC-026）
    if (present(join(dir, 'HEAD'))) repos.push({ gitDir: dir, workRoot: null });
    const parent = dirname(dir);
    if (parent === dir) return { repos, problems, proof };
    dir = parent;
  }
}

/** 索引から読んだ、下のリポジトリの場所。読み直しを減らすため、索引が変わるまで覚える */
const gitlinkCache = new Map<string, { stamp: string; links: string[] | null }>();

/**
 * 索引（index）に登録された、下のリポジトリ（gitlink）の場所。Git は状態を見るとき、ここへ自分から入っていく。
 * 確かめられない形（知らない版・分けた索引・まばらな索引・壊れたもの）は null。
 */
export function gitlinks(indexFile: string, hashBytes: number): string[] | null {
  // リンクの索引は、先をたどらずに確かめられないものとする（SEC-047）
  if (reachesOutside(indexFile)) return null;
  const stat = statSync(indexFile, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > INDEX_MAX) return null;
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ino}:${hashBytes}`;
  const cached = gitlinkCache.get(indexFile);
  if (cached?.stamp === stamp) return cached.links;
  const links = readGitlinks(indexFile, hashBytes);
  if (gitlinkCache.size > 200) gitlinkCache.clear();
  gitlinkCache.set(indexFile, { stamp, links });
  return links;
}

/** Git が知っている付け足しの部分。知らないものがあれば、確かめられない */
const INDEX_EXTENSIONS = new Set(['TREE', 'REUC', 'UNTR', 'FSMN', 'EOIE', 'IEOT']);

/** Git 本体（read-cache.c の create_from_disk）と同じ決まりで読む。少しでも合わないものは null */
function readGitlinks(indexFile: string, hashBytes: number): string[] | null {
  let data: Buffer;
  try {
    data = readFileSync(indexFile);
  } catch {
    return null;
  }
  if (data.length < 12 + hashBytes || data.toString('latin1', 0, 4) !== 'DIRC') return null;
  const version = data.readUInt32BE(4);
  if (version < 2 || version > 4) return null;
  const count = data.readUInt32BE(8);
  const end = data.length - hashBytes;
  const links: string[] = [];
  let at = 12;
  let previous: Buffer = Buffer.alloc(0);
  for (let i = 0; i < count; i++) {
    const fixed = 40 + hashBytes + 2;
    if (at + fixed > end) return null;
    const mode = data.readUInt32BE(at + 24);
    const flags = data.readUInt16BE(at + 40 + hashBytes);
    // 名前の長さの欄。4095 は「それ以上」で、そのときだけ 0 の印まで読む
    const length = flags & 0xfff;
    let path = at + fixed;
    if (flags & 0x4000) {
      if (version < 3) return null;
      path += 2;
    }
    let kept = 0;
    if (version === 4) {
      // 前の名前の後ろを N バイト落として、続きを足す
      let c = data[path++];
      if (c === undefined) return null;
      let strip = c & 127;
      while (c & 128) {
        c = data[path++];
        if (c === undefined || strip > 0xffffff) return null;
        strip = (strip + 1) * 128 + (c & 127);
      }
      if (strip > previous.length) return null;
      kept = previous.length - strip;
    }
    const nul = data.indexOf(0, path);
    if (nul < 0 || nul >= end) return null;
    const total = kept + (nul - path);
    // 長さの欄と 0 の印の場所が合わない項目は、Git と別の読み方になる
    if (length < 0xfff ? total !== length : total < 0xfff) return null;
    const name = kept > 0 ? Buffer.concat([previous.subarray(0, kept), data.subarray(path, nul)]) : data.subarray(path, nul);
    if (name.length === 0 || Buffer.compare(previous, name) > 0) return null;
    // 版 4 のほかは、全体が 8 の倍数になるよう、1〜8 個の 0 で埋めてある
    at = version === 4 ? nul + 1 : at + ((path - at + name.length + 8) & ~7);
    previous = name;
    const type = mode & 0o170000;
    if (type === 0o160000) {
      const link = decodePath(name.toString('latin1'));
      if (link === null || links.length >= LINKS_MAX) return null;
      links.push(link);
    }
    // まばらな索引（フォルダの項目）は、中の登録を確かめられない
    else if (type !== 0o100000 && type !== 0o120000) return null;
  }
  // 付け足しの部分。分けた索引（link）・まばらな索引（sdir）・知らないものは、ここにある項目だけでは確かめられない
  while (at < end) {
    if (at + 8 > end) return null;
    const signature = data.toString('latin1', at, at + 4);
    if (!INDEX_EXTENSIONS.has(signature)) return null;
    // 区切りの表（IEOT）があると、Git は版にかかわらず、表の示す場所から読み直すことがある（SEC-030）
    if (signature === 'IEOT') return null;
    at += 8 + data.readUInt32BE(at + 4);
  }
  return at === end ? links : null;
}

/** フックの名前は、Git が決めた形のものだけをそのまま出す（作者の書いた文を画面に出さない） */
const label = (name: string): string => (name.length > LABEL_MAX ? `${name.slice(0, LABEL_MAX)}…` : name);
const hookLabel = (name: string): string => (/^[a-z][a-z0-9-]{1,40}$/.test(name) ? `hooks/${name}` : 'hooks（そのほかのファイル）');

/**
 * フォルダの Git の設定とフックを、Git を動かさずに調べる。
 * Git の管理外なら null。items が空なら、害のないことが確かめられた。
 */
export function inspectGit(folder: string): GitFinding | null {
  openedRoot(folder);
  try {
    return inspect(folder);
  } catch {
    // 調べている途中の思わぬ失敗は、確かめられないものとして画面に出す（聞くかどうかは findMarkers が決める）
    return { fingerprint: createHash('sha256').update(`error\0${folder}\0`).digest('hex'), items: ['Git の設定（確かめられません）'] };
  }
}

function inspect(folder: string): GitFinding | null {
  const { repos, problems, proof } = findRepos(folder);
  if (repos.length === 0 && problems.length === 0) return null;
  const hash = createHash('sha256');
  const items = new Set<string>(problems);
  for (const problem of proof) hash.update(`problem\0${problem}\0`);
  const visited = new Set<string>();
  // 枝ごとの項目は、同じ名前と値を1つにまとめて最後に鍵へ入れる。枝を足すたびに鍵が変わらないように（SEC-035 の 5）
  const branchParts = new Set<string>();

  const readConfig = (file: string, depth: number, what: string, seen: Set<string>, own: (entry: GitConfigEntry) => boolean): GitConfigEntry[] => {
    if (seen.has(file) || kindOf(file) === 'none') return [];
    if (seen.size >= INCLUDES_MAX) {
      items.add('include（多すぎて確かめられません）');
      hash.update(`include-many\0${file}\0`);
      return [];
    }
    seen.add(file);
    const text = readBytes(file, CONFIG_MAX);
    const entries = text === null ? null : parseGitConfig(text);
    if (!entries) {
      // 読めない設定は、中身を鍵に入れる。大きすぎるものは中身を見ない（時刻は入れない。作業のたびに聞き直さないため）
      hash.update(`unreadable\0${file}\0${text ?? 'large'}\0${linkText(file)}\0`);
      items.add(`${what}（読めません）`);
      return [];
    }
    for (const entry of entries) {
      // 覚えるのは、害がないと確かめられなかった項目とその値だけ。送り先やブランチを足しても、聞き直さない
      if (!isSafe(entry) && !own(entry)) {
        items.add(label(entry.name));
        // 枝（ブランチ）ごとの項目は、どの枝かを鍵に入れない。枝を作るたびに聞き直さないため（SEC-035）
        // 害のない一覧に無い枝の項目は、Git が使わない印（拡張機能が書く PR の番号など）。名前だけを鍵に入れ、値が枝ごとに違っても聞き直さない（SEC-035 の 5）
        if (entry.name.startsWith('branch.')) branchParts.add(SAFE_KEYS.has(entry.name) ? `branch\0${entry.name}\0${entry.value}\0` : `branch\0${entry.name}\0`);
        else hash.update(`entry\0${entry.full}\0${entry.value}\0`);
      }
      // 読み込む先の設定も、同じ目で調べる
      if (entry.name === 'include.path' || entry.name === 'includeif.path') {
        const path = decodePath(entry.value);
        // 相対の書き方は、OS と同じ読み方で解く。食い違えば確かめられない（SEC-028）
        const target = path === null || (path.startsWith('~') && !path.startsWith('~/')) ? null : path.startsWith('~/') ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : osResolve(dirname(file), path);
        if (target === null) items.add('include（確かめられません）');
        else if (depth >= INCLUDE_DEPTH) {
          // これより先は読まない。先の中身は鍵に入れて、変わったら聞き直す
          items.add('include（深すぎます）');
          hash.update(`deep\0${target}\0${readBytes(target, CONFIG_MAX) ?? 'large'}\0`);
        } else readConfig(target, depth + 1, 'include', seen, own);
      }
    }
    return entries;
  };

  const inspectRepo = (repo: Repo, depth: number, under: string | null = null): void => {
    const gitDir = real(repo.gitDir);
    if (visited.has(gitDir)) return;
    if (visited.size >= REPOS_MAX || depth > NESTED_DEPTH) {
      items.add('下のリポジトリ（多すぎて確かめられません）');
      hash.update(`many\0${gitDir}\0`);
      return;
    }
    visited.add(gitDir);
    // 分けた作業ツリーでは、設定とフックはもとの置き場にある。Git と同じく、落とすのは末尾の改行だけ
    let common = gitDir;
    if (kindOf(join(gitDir, 'commondir')) !== 'none') {
      const pointer = readBytes(join(gitDir, 'commondir'), POINTER_MAX);
      const target = pointer === null ? null : decodePath(pointer.replace(/[\r\n]+$/, ''));
      const place = target === null ? null : osResolve(gitDir, target);
      if (place === null || !looksLikeGitDir(place)) {
        items.add('commondir（読めません）');
        hash.update(`problem\0${gitDir}\0commondir\0`);
      } else common = real(place);
    }
    hash.update(`dir\0${common}\0`);
    const seen = new Set<string>();
    // Git がサブモジュールに書く「作業フォルダはここ」は、その場所を指しているときだけ害がない
    const workRoot = repo.workRoot && real(repo.workRoot);
    const own = (entry: GitConfigEntry) => {
      if (entry.name !== 'core.worktree') return false;
      const path = decodePath(entry.value);
      if (path === null) return false;
      const place = osResolve(gitDir, path);
      if (place === null) return false;
      const target = real(place);
      // まだ取り出していないサブモジュールは、上のリポジトリの作業フォルダの中を指す
      return target === workRoot || (under !== null && isInside(under, target));
    };
    const main = readConfig(join(common, 'config'), 0, 'config', seen, own);
    const worktreeEntries = [...readConfig(join(common, 'config.worktree'), 0, 'config.worktree', seen, own), ...readConfig(join(gitDir, 'config.worktree'), 0, 'config.worktree', seen, own)];

    // 古い書き方の送り先（.git/remotes・.git/branches のファイル）。送り先を手元のパスにできる（SEC-034）
    for (const old of ['remotes', 'branches']) {
      let names: string[] = [];
      try {
        names = namesIn(join(common, old)).sort();
      } catch {
        // 無い
      }
      if (names.length === 0) continue;
      items.add(`${old}（古い書き方の送り先）`);
      for (const name of names.slice(0, HOOKS_MAX)) hash.update(`${old}\0${name}\0${readBytes(join(common, old, name), CONFIG_MAX) ?? 'large'}\0`);
    }

    // フック。見本（.sample）のほかは、コミットや切り替えのときに動く
    let hooks: string[] = [];
    try {
      hooks = namesIn(join(common, 'hooks')).filter((name) => !name.endsWith('.sample')).sort();
    } catch {
      // フックの置き場が無い
    }
    if (hooks.length > HOOKS_MAX) {
      items.add('hooks（多すぎて確かめられません）');
      hash.update(`hooks\0${hooks.length}\0`);
      // 読まない分は、名前だけを鍵に入れる
      for (const name of hooks.slice(HOOKS_MAX, 5000)) hash.update(`${name}\0`);
    }
    for (const name of hooks.slice(0, HOOKS_MAX)) {
      items.add(hookLabel(name));
      const file = join(common, 'hooks', name);
      const text = readBytes(file, HOOK_MAX);
      hash.update(`hook\0${name}\0${text ?? 'large'}\0${linkText(join(common, 'hooks', name))}\0`);
      if (text === null) items.add('hooks（大きすぎて確かめられません）');
    }

    // 分けた作業ツリーの置き場（.git/worktrees の下）。Git はそこで動かされると、その中の設定とフックも使う（SEC-040）。
    // もとの置き場を指すふつうのものは、その中の設定とフックだけを調べる（作業ツリーを作るたびに聞き直さないため）
    let trees: string[] = [];
    try {
      trees = namesIn(join(common, 'worktrees')).sort();
    } catch {
      // 無い
    }
    if (trees.length > REPOS_MAX) {
      items.add('worktrees（多すぎて確かめられません）');
      hash.update(`trees-many\0${common}\0`);
    }
    for (const name of trees.slice(0, REPOS_MAX)) {
      const tree = join(common, 'worktrees', name);
      const treeKind = kindOf(tree);
      if (treeKind === 'link') {
        items.add('worktrees のリンク（確かめられません）');
        hash.update(`tree-link\0${tree}\0`);
        continue;
      }
      if (treeKind !== 'dir') continue;
      const pointer = readPlain(join(tree, 'commondir'), POINTER_MAX);
      const target = pointer === null ? null : decodePath(pointer.replace(/[\r\n]+$/, ''));
      const place = target === null ? null : osResolve(tree, target);
      if (place === null || real(place) !== common) {
        inspectRepo({ gitDir: tree, workRoot: null }, depth + 1);
        continue;
      }
      const treeSeen = new Set<string>();
      readConfig(join(tree, 'config'), 0, 'worktrees の config', treeSeen, () => false);
      readConfig(join(tree, 'config.worktree'), 0, 'worktrees の config.worktree', treeSeen, () => false);
      let treeHooks: string[] = [];
      try {
        treeHooks = namesIn(join(tree, 'hooks')).filter((n) => !n.endsWith('.sample')).sort();
      } catch {
        // 無い
      }
      for (const hook of treeHooks.slice(0, HOOKS_MAX)) {
        items.add('worktrees の hooks');
        hash.update(`tree-hook\0${name}\0${hook}\0${readBytes(join(tree, 'hooks', hook), HOOK_MAX) ?? 'large'}\0`);
      }
      if (treeHooks.length > HOOKS_MAX) items.add('worktrees の hooks（多すぎて確かめられません）');
    }

    // 取り込み済みのサブモジュールの置き場（.git/modules）。作業フォルダに無くても、Git は取り込みのときにこの中で動く。
    // 作業フォルダを持たない置き場（modules の下で見つけたもの）でも、その中の modules を歩く（2段目より下。SEC-027）
    const walkModules = (): void => {
      let walked = 0;
      const walk = (dir: string, level: number): void => {
        let names: string[] = [];
        try {
          names = namesIn(dir);
        } catch {
          return;
        }
        for (const name of names) {
          const child = join(dir, name);
          const kind = kindOf(child);
          if (kind === 'link') {
            items.add('modules のリンク（確かめられません）');
            hash.update(`modules-link\0${child}\0`);
            continue;
          }
          if (kind !== 'dir') continue;
          // 歩く数に上限（固まらないように。SEC-032 の 3）
          if (++walked > MODULES_WALK_MAX) {
            items.add('下のリポジトリ（多すぎて確かめられません）');
            hash.update(`modules-many\0${dir}\0`);
            return;
          }
          if (present(join(child, 'config')) || present(join(child, 'HEAD'))) inspectRepo({ gitDir: child, workRoot: null }, depth + 1, workRoot ?? under);
          else if (level < NESTED_DEPTH) walk(child, level + 1);
          else items.add('下のリポジトリ（多すぎて確かめられません）');
        }
      };
      walk(join(common, 'modules'), 0);
    };
    // Git が自分から入っていく下のリポジトリ（索引に登録されたもの）は、作業フォルダを持つ置き場だけ
    if (!repo.workRoot) {
      walkModules();
      return;
    }
    // 名前の長さ（ハッシュの種類）は、Git と同じく、もとの config だけで決める。1つに決まらない・ほかの設定にも書かれているときは、確かめられない（SEC-030）
    const formats = new Set(main.filter((e) => e.name === 'extensions.objectformat').map((e) => e.value.toLowerCase()));
    const elsewhere = worktreeEntries.some((e) => e.name === 'extensions.objectformat');
    const hashBytes = elsewhere ? null : formats.size === 0 || (formats.size === 1 && formats.has('sha1')) ? 20 : formats.size === 1 && formats.has('sha256') ? 32 : null;
    const links = hashBytes === null ? null : gitlinks(join(gitDir, 'index'), hashBytes);
    if (links === null) {
      items.add('index（確かめられません）');
      hash.update(`index\0${gitDir}\0`);
    }
    // 索引からたどる方を先にする。modules を先に歩くと、作業フォルダなしで「調べ済み」になり、その索引を読まなくなる（SEC-027）
    for (const link of links ?? []) {
      const dir = resolve(repo.workRoot, link);
      const nested = dotGit(dir);
      if (nested === 'unreadable') {
        items.add('.git（読めません）');
        hash.update(`problem\0${dir}\0${readBytes(join(dir, '.git'), POINTER_MAX) ?? 'large'}\0`);
      } else if (nested !== null) inspectRepo({ gitDir: nested, workRoot: dir }, depth + 1);
    }
    walkModules();
  };
  for (const repo of repos) inspectRepo(repo, 0);
  for (const part of [...branchParts].sort()) hash.update(part);

  // 画面に出せる数は限られるので、とくに危ないものを先に出す（SEC-035）
  const rank = (item: string) => (FIRST.test(item) ? 0 : RUNS_PROGRAM.test(item) || item.includes('（') ? 1 : 2);
  return { fingerprint: hash.digest('hex'), items: [...items].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1)) };
}

/**
 * Git の置き場らしいもの（.git か HEAD。種類も中身も問わない）がある、開いたフォルダとその上のフォルダ。
 * 中身は読まない。Git がどれを使うかも決めない。1つでもあれば、聞く。
 */
export function findMarkers(folder: string): string[] {
  openedRoot(folder);
  const found: string[] = [];
  const exists = (path: string) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch {
      // 確かめられないものは、あるものとして扱う
      return true;
    }
  };
  for (let dir = resolve(folder); ; ) {
    if (exists(join(dir, '.git')) || exists(join(dir, 'HEAD'))) found.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return found;
    dir = parent;
  }
}

/** 下のフォルダを探す数の上限。超えたら、確かめきれないものとして聞く */
const NESTED_DIRS_MAX = 20_000;
/** Git の物の置き場の振り分けのフォルダの上限（objects の 256 個、LFS の 65536 個を入れる） */
const FANOUT_DIRS_MAX = 70_000;
/** Windows・Mac は名前の大文字小文字と末尾の点・空白を区別しないので、そろえて比べる */
const plain = (name: string): string => name.replace(/[. ]+$/, '').toLowerCase();

export interface NestedMarkers {
  /** Git の置き場らしい名前（.git か HEAD）がある、開いたフォルダの下のフォルダ */
  found: string[];
  /** 数が多すぎて、すべては探せなかった */
  overflow: boolean;
  /** 下にあるリンク（ジャンクションを含む）。先に置き場があるかを確かめられないので、聞く側に入れる（SEC-033） */
  links?: string[];
}
/**
 * 開いたフォルダの下で、Git の置き場らしい名前（.git か HEAD）があるフォルダを、名前だけで探す（SEC-033）。
 * AI 本体は、下のフォルダで Git を動かすことがある（Codex は読むだけの Git を確認なしに動かす）ため。
 * リンクはたどらない。読めないフォルダは、置き場があるものとして扱う。
 */
export function findNestedMarkers(folder: string, listings?: Listings): NestedMarkers {
  openedRoot(folder);
  const root = resolve(folder);
  const found: string[] = [];
  const links: string[] = [];
  const queue = [root];
  let count = 0;
  let fanout = 0;
  const seen = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const dir = queue[i]!;
    const entries = list(dir, listings);
    seen.add(dir);
    if (entries === null) {
      if (dir !== root) found.push(dir);
      continue;
    }
    let marked = false;
    // Git の置き場の中（.git の下）も、名前で全部探す。Git は .git/worktrees・.git/modules の下などの、どの深さの置き場も使う（SEC-040）
    const inGit = insideGitDir(root, dir);
    for (const entry of entries) {
      const name = plain(entry.name);
      if ((name === '.git' || name === 'head') && !marked && dir !== root && !ordinaryInGit(root, dir, name, inGit)) {
        found.push(dir);
        marked = true;
      }
      if (entry.isSymbolicLink()) {
        // 指す先は開きに行かない（ネットワークの共有を指すことがある）。たどらずに、聞く側に入れる。
        // ただし、指す先が開いたフォルダの中なら、そこはこの探し方で見るので入れない（npm の .bin など。SEC-038）
        const link = join(dir, entry.name);
        if (!pointsInside(root, link)) links.push(link);
        continue;
      }
      if (!entry.isDirectory()) continue;
      // Git の物の置き場の振り分けのフォルダ（objects/xx、LFS の objects/xx/yy）は、別の上限で数える（SEC-046 の 4）。中は同じく探す
      if (inGit && isFanout(dir, name)) {
        if (++fanout > FANOUT_DIRS_MAX) return { found, overflow: true, links };
      } else if (++count > NESTED_DIRS_MAX) return { found, overflow: true, links };
      queue.push(join(dir, entry.name));
    }
  }
  // 消えたフォルダの覚えを捨てる
  if (listings) for (const dir of listings.keys()) if (!seen.has(dir)) listings.delete(dir);
  return { found, overflow: false, links };
}

/**
 * フォルダの中身の覚え。フォルダの時刻（mtime・ctime）が変わらなければ、読み直さない（SEC-036）。
 * ただし、時刻の粗いディスク（FAT・exFAT・HFS+ は 1〜2 秒）や、時刻を変えないディスクで見落とし続けないように（SEC-048）、
 * - 読んだときに、フォルダの時刻が読んだ時刻から STABLE_MS 以内なら、覚えを使わない（同じ時刻の中で後から変わりうる）
 * - 覚えは LISTING_MAX_MS で捨てて読み直す（時刻を変えないディスクでも、それより長くは見落とさない）
 */
export type Listings = Map<string, { stamp: string; entries: Dirent[]; at: number; stable: boolean }>;
const STABLE_MS = 3_000;
const LISTING_MAX_MS = 30_000;
/** これより速く全部を読めるフォルダは、覚えを使わない */
const FULL_SCAN_MS = 150;
/** 大きさを測り直す間隔 */
const REMEASURE_MS = 10 * 60_000;
/**
 * フォルダの中身。listings があれば、時刻が同じ間は覚えたものを使う。中にものを作る・消す・名前を変えると、OS がフォルダの時刻を変える。
 * 読めなければ null。
 */
function list(dir: string, listings?: Listings): Dirent[] | null {
  if (reachesOutside(dir)) return null;
  let key = '';
  let stable = false;
  const now = Date.now();
  if (listings) {
    try {
      const s = lstatSync(dir);
      key = `${s.mtimeMs}\0${s.ctimeMs}\0${s.ino}`;
      stable = now - Math.max(s.mtimeMs, s.ctimeMs) > STABLE_MS;
      const known = listings.get(dir);
      if (known?.stamp === key && known.stable && now - known.at < LISTING_MAX_MS) return known.entries;
    } catch {
      return null;
    }
  }
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (listings) listings.set(dir, { stamp: key, entries, at: now, stable });
    return entries;
  } catch {
    listings?.delete(dir);
    return null;
  }
}
/** Git の物の置き場の振り分けのフォルダか（.git/objects/xx、.git/lfs/objects/xx/yy） */
function isFanout(dir: string, name: string): boolean {
  if (!/^[0-9a-f]{2}$/.test(name)) return false;
  const parent = plain(basename(dir));
  if (parent === 'objects') return true;
  return /^[0-9a-f]{2}$/.test(parent) && plain(basename(dirname(dir))) === 'objects' && plain(basename(dirname(dirname(dir)))) === 'lfs';
}

/** dir が、開いたフォルダの下のどこかの .git の中か（その .git 自身を含む） */
function insideGitDir(root: string, dir: string): boolean {
  return relative(root, dir).split(/[\\/]/).some((part) => plain(part) === '.git');
}
/**
 * .git の中にある HEAD のうち、Git が置き場として使えないもの。置き場として数えない（SEC-040・SEC-046）。
 * Git が置き場として使うのは、HEAD のほかに commondir があるか、objects と refs の両方があるフォルダだけ。
 * 中身の書き方では決めない（Git はどの書き方の HEAD も受け付けうる）。
 * - いちばん外側の .git そのものの HEAD（その親が置き場として数わる）
 * - 作業ツリーの置き場（.git/worktrees/名前）で、commondir がもとの .git を指すもの（中の設定とフックは inspectRepo が調べる）
 * - commondir も、objects と refs の両方も無いフォルダ（logs・refs/remotes の HEAD など）。後から作られたら探し直しで見つかる
 * 名前が .git のものは、いつも数える
 */
function ordinaryInGit(root: string, dir: string, name: string, inGit: boolean): boolean {
  if (!inGit || name !== 'head') return false;
  const parent = dirname(dir);
  if (plain(basename(dir)) === '.git' && !insideGitDir(root, parent)) return true;
  // あるかどうかは、リンクの先をたどらずに確かめる（リンクは「ある」とみなし、数える側に倒す。SEC-047）
  const commondir = present(join(dir, 'commondir'));
  if (commondir && plain(basename(parent)) === 'worktrees' && plain(basename(dirname(parent))) === '.git') {
    const pointer = readPlain(join(dir, 'commondir'), POINTER_MAX);
    const target = pointer === null ? null : decodePath(pointer.replace(/[\r\n]+$/, ''));
    if (target !== null && osResolve(dir, target) === dirname(parent)) return true;
  }
  return !commondir && !(present(join(dir, 'objects')) && present(join(dir, 'refs')));
}
/** 画面に出すフォルダの名前。作者が付けられるので、見えない文字・向きを変える文字・改行を除き、かぎかっこで囲み、長さを絞る（SEC-037） */
const shownName = (name: string): string => {
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}「」]/gu, '').replace(/\s+/g, ' ');
  return `「${clean.length > 60 ? `${clean.slice(0, 60)}…` : clean}」`;
};
/** リンクの指す先（文字だけで決める。開きに行かない）が、開いたフォルダの中か */
function pointsInside(root: string, link: string): boolean {
  try {
    const text = readlinkSync(link);
    // ネットワークの場所と、途中でリンクを経由しうる書き方（..）は、外を指すものとみなす（SEC-041）
    if (/^[\\/]{2}/.test(text) || /^\\\\\?\\UNC\\/i.test(text)) return false;
    // 先頭に続く .. はそのまま計算する（npm・pnpm のふつうのリンク）。名前の後ろの ..（a/../b）は、途中でリンクを経由しうるので外とみなす（SEC-044）
    const parts = text.split(/[\\/]/).filter((part) => part !== '' && part !== '.');
    const first = parts.findIndex((part) => part !== '..');
    if (first >= 0 && parts.slice(first).includes('..')) return false;
    const rel = relative(root, resolve(dirname(link), text));
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  } catch {
    return false;
  }
}
/**
 * 置き場の設定・フック・作業ツリーの名前と大きさと時刻。フォルダそのものが置き場の形でなければ、ふつうのフォルダの config・hooks は見ない（SEC-042）。
 * 中身まで調べない置き場（31か所目より後）の鍵に使う。.git の指す先、作業ツリーのもとの置き場、config.worktree、
 * 読み込む先の設定（include。INCLUDE_DEPTH 段まで）、フックはファイルごとに見る（SEC-039）。
 */
function repoStamp(dir: string): string {
  const parts: string[] = [];
  const bare = kindOf(join(dir, 'HEAD')) !== 'none' && (kindOf(join(dir, 'objects')) === 'dir' || kindOf(join(dir, 'refs')) === 'dir');
  // .git がファイル（gitdir: …）なら、指す先の置き場を見る（SEC-039 の 1）
  const pointed = dotGit(dir);
  const own = pointed === null || pointed === 'unreadable' ? join(dir, '.git') : pointed;
  parts.push(`pointer\0${stamp(join(dir, '.git'))}`);
  // 作業ツリーの形（指す先に commondir がある）なら、もとの置き場も見る
  const commonPointer = readPlain(join(own, 'commondir'), POINTER_MAX);
  const commonTarget = commonPointer === null ? null : decodePath(commonPointer.replace(/[\r\n]+$/, ''));
  const commonDir = commonTarget === null ? null : osResolve(own, commonTarget);
  if (commonPointer !== null) parts.push(`common\0${commonPointer}\0${commonDir === null ? 'none' : ''}`);
  const seen = new Set<string>();
  const config = (file: string, depth: number): void => {
    if (seen.has(file) || seen.size > INCLUDES_MAX) return;
    seen.add(file);
    parts.push(`config\0${file}\0${stamp(file)}`);
    const text = readPlain(file, CONFIG_MAX);
    for (const entry of (text === null ? null : parseGitConfig(text)) ?? []) {
      if (entry.name !== 'include.path' && entry.name !== 'includeif.path') continue;
      const path = decodePath(entry.value);
      // 相対の書き方は、Git と同じく、その設定のファイルのある場所から OS と同じ読み方で解く（SEC-028）
      const target = path === null || path.startsWith('~') ? null : isAbsolute(path) ? path : osResolve(dirname(file), path);
      if (target === null || depth >= INCLUDE_DEPTH) parts.push(`include\0${entry.value}\0${target === null ? '?' : stamp(target)}`);
      else config(target, depth + 1);
    }
  };
  const places = [own, ...(commonDir !== null && commonDir !== own ? [commonDir] : []), ...(bare ? [dir] : [])];
  for (const gitDir of places) {
    config(join(gitDir, 'config'), 0);
    config(join(gitDir, 'config.worktree'), 0);
    for (const sub of ['hooks', 'worktrees']) {
      let names: string[] = [];
      try {
        names = namesIn(join(gitDir, sub)).sort().slice(0, 200);
      } catch {
        // 無い
      }
      // 作業ツリーの置き場は、Git を使うたびに時刻が変わるので、名前と中の設定だけを見る（SEC-045）
      for (const name of names) parts.push(sub === 'worktrees' ? `${sub}/${name}\0${stamp(join(gitDir, sub, name, 'config'))}\0${stamp(join(gitDir, sub, name, 'config.worktree'))}` : `${sub}/${name}\0${stamp(join(gitDir, sub, name))}`);
    }
  }
  return parts.join('\0');
}
/** ファイルの大きさと時刻。無ければ none */
function stamp(path: string): string {
  if (reachesOutside(path)) return 'outside';
  try {
    // リンクなら、リンクそのものと先の両方を見る（先の中身が変わっても気づく。SEC-049）
    const link = lstatSync(path);
    const s = link.isSymbolicLink() ? statSync(path) : link;
    // 変えた時刻（ctime）は、ふつうの手段では戻せない（SEC-039 の 5）
    return `${s.size}\0${s.mtimeMs}\0${s.ctimeMs}${link === s ? '' : `\0${readlinkSync(path)}\0${link.ctimeMs}`}`;
  } catch {
    return 'none';
  }
}
/** 中身まで調べる、下の置き場の数 */
const NESTED_INSPECT_MAX = 30;
/** 画面に出す場所の数 */
const PLACES_SHOWN = 5;

/** 信頼を覚える鍵と、聞く画面の材料。置き場が無ければ null */
export interface TrustKey extends GitFinding {
  /** Git の置き場がある場所（画面に出す） */
  places: string[];
}

/**
 * 信頼を覚える鍵。開いたフォルダの本当の場所、その中身の調べの鍵、下のフォルダの置き場（場所と中身の鍵）から作る。
 * 開いたフォルダ・上・下のどこにも置き場が無ければ null。
 */
export function trustKey(folder: string, nested: NestedMarkers = findNestedMarkers(folder)): TrustKey | null {
  openedRoot(folder);
  const root = resolve(folder);
  const above = findMarkers(root);
  const links = nested.links ?? [];
  if (above.length === 0 && nested.found.length === 0 && links.length === 0 && !nested.overflow) return null;
  const hash = createHash('sha256').update(`folder\0${real(root)}\0`);
  const items = new Set<string>();
  const places: string[] = [];
  for (const dir of above) places.push(dir === root ? 'このフォルダ' : `上のフォルダ（${shownName(dir)}）`);
  if (above.length > 0) {
    const finding = inspectGit(root) ?? { fingerprint: 'none', items: [] };
    hash.update(`top\0${finding.fingerprint}\0`);
    for (const item of finding.items) items.add(item);
  }
  for (const [index, dir] of nested.found.entries()) {
    const name = relative(root, dir);
    places.push(`下のフォルダ（${shownName(name)}）`);
    // 中身まで調べる数は絞る（重くならないように）。超えた分は、場所だけを鍵に入れる（SEC-036）
    // 超えた分も、設定とフックの置き場の大きさと時刻を鍵に入れ、変わったら聞き直す（SEC-039）
    const finding = index < NESTED_INSPECT_MAX ? (inspectGit(dir) ?? { fingerprint: 'none', items: [] }) : { fingerprint: `many\0${repoStamp(dir)}`, items: ['下のフォルダの Git の置き場（多すぎて中身を確かめきれません）'] };
    hash.update(`nested\0${name}\0${finding.fingerprint}\0`);
    items.add('下のフォルダの Git の置き場');
    for (const item of finding.items) items.add(item);
  }
  for (const link of links) {
    const name = relative(root, link);
    let target = '';
    try {
      target = readlinkSync(link);
    } catch {
      target = '?';
    }
    hash.update(`link\0${name}\0${target}\0`);
    places.push(`下のフォルダへのリンク（${shownName(name)}）`);
    items.add('下のフォルダへのリンク（先を確かめられません）');
  }
  if (nested.overflow) {
    places.push('下のフォルダ（多すぎて、すべては探せません）');
    hash.update('overflow\0');
  }
  const rank = (item: string) => (FIRST.test(item) ? 0 : RUNS_PROGRAM.test(item) || item.includes('（') ? 1 : 2);
  return { fingerprint: hash.digest('hex'), items: [...items].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1)), places };
}

/** 種類ごとの数。名前の並びで大事なものを「ほか N 件」に回されても、数は見えるように（SEC-019 の 2） */
function counts(items: string[]): string {
  const runs = items.filter((item) => RUNS_PROGRAM.test(item) || FIRST.test(item)).length;
  const unsure = items.filter((item) => item.includes('（')).length;
  const parts = [`プログラムを動かす種類 ${runs} 件`];
  if (unsure > 0) parts.push(`確かめられないもの ${unsure} 件`);
  return parts.join('、');
}

/** 下のフォルダを探した結果を使い回す時間。Git を動かすたびに探し直さないため */
const NESTED_CACHE_MS = 3_000;

interface TrustStore {
  isGitTrusted(fingerprint: string): boolean;
  trustGit(fingerprint: string): void;
}

export class GitTrust {
  readonly #store: TrustStore;
  readonly #nested = new Map<string, { at: number; result: NestedMarkers }>();
  /** フォルダごとの、下のフォルダの中身の覚え。探し直しを、変わった所だけにする（SEC-036） */
  readonly #listings = new Map<string, Listings>();
  /** フォルダごとの、覚えを使わずに全部を読んだときの時間（ミリ秒） */
  readonly #fullMs = new Map<string, { ms: number; at: number }>();
  constructor(store: TrustStore) {
    this.#store = store;
  }
  #key(folder: string): TrustKey | null {
    // 下を探すのは重いので、少しの間使い回す。設定の中身は毎回読む（変えた直後に動かされないため）
    const path = resolve(folder);
    const now = Date.now();
    let cached = this.#nested.get(path);
    if (!cached || now - cached.at > NESTED_CACHE_MS) {
      const listings = this.#listingsFor(path);
      const started = performance.now();
      cached = { at: now, result: findNestedMarkers(path, listings) };
      if (!listings) this.#fullMs.set(path, { ms: performance.now() - started, at: now });
      this.#nested.set(path, cached);
    }
    return trustKey(path, cached.result);
  }
  /**
   * 覚えを使うかどうか。全部を読んでも FULL_SCAN_MS より速いフォルダは、毎回全部を読む（時刻の変わらないディスクでも見落とさない。SEC-048）。
   * 大きなフォルダだけ覚えを使い、見落としうる時間は最長 LISTING_MAX_MS（D-47 で受け入れた範囲）。
   */
  #listingsFor(path: string): Listings | undefined {
    const full = this.#fullMs.get(path);
    // 大きさは10分ごとに測り直す（小さくなったフォルダを、ずっと覚えを使う側に置かない）
    if (full === undefined || full.ms < FULL_SCAN_MS || Date.now() - full.at > REMEASURE_MS) {
      this.#listings.delete(path);
      return undefined;
    }
    let listings = this.#listings.get(path);
    if (!listings) {
      if (this.#listings.size > 20) this.#listings.clear();
      listings = new Map();
      this.#listings.set(path, listings);
    }
    return listings;
  }
  /** 覚えを捨てる。AI Runtime を閉じるときに呼ぶ */
  close(): void {
    this.#listings.clear();
    this.#fullMs.clear();
  }
  /** まだ信頼していないなら、聞くための材料。Git の置き場が無い・信頼済みなら null */
  pending(folder: string): TrustKey | null {
    const key = this.#key(folder);
    return key && !this.#store.isGitTrusted(key.fingerprint) ? key : null;
  }
  /** 探した結果を使い回さずに確かめ直す。AI の作業の途中で置き場が作られていないかを見る（D-46） */
  recheck(folder: string): void {
    this.#nested.delete(resolve(folder));
    this.require(folder);
  }
  /** 信頼していなければ ERR-133。Git・AI・ターミナルを動かす前に呼ぶ */
  require(folder: string): void {
    const key = this.pending(folder);
    if (!key) return;
    const { items, fingerprint, places } = key;
    const shown = items.slice(0, SHOWN).map(label).join('、') + (items.length > SHOWN ? ` ほか${items.length - SHOWN}件` : '');
    const where = `Git の置き場がある場所：${places.slice(0, PLACES_SHOWN).join('、')}${places.length > PLACES_SHOWN ? ` ほか${places.length - PLACES_SHOWN}か所` : ''}`;
    // 0件でも「安全」とは言わない。見落としがあり得るので、判断は受け取った相手で決めてもらう（SEC-035）
    const found =
      items.length === 0
        ? '中身を見ても、安全かどうかは決められません（プログラムを動かす指定は見つかりませんでしたが、すべては確かめきれません）'
        : `プログラムを動かしたり送り先を変えたりできる指定が ${items.length} 件あります（${counts(items)}。${shown}）`;
    throw new AppError('ERR-133', { params: { 項目: `${where}。${found}`, 鍵: fingerprint } });
  }
  /**
   * 本人が「信頼する」を押した。画面に出したとき（fingerprint）と今の中身が同じときだけ覚える。
   * 違っていたら覚えず、次の操作でもう一度聞く。もう信頼済みなら true。
   */
  trust(folder: string, fingerprint: string): boolean {
    const key = this.#key(folder);
    if (!key) return false;
    if (this.#store.isGitTrusted(key.fingerprint)) return true;
    if (key.fingerprint !== fingerprint) return false;
    this.#store.trustGit(fingerprint);
    return true;
  }
  /** SHISHOAI 自身が、信頼したフォルダから作った作業ツリー。聞かずに信頼する */
  trustOwn(folder: string): void {
    this.#nested.delete(resolve(folder));
    const key = this.#key(folder);
    if (key) this.#store.trustGit(key.fingerprint);
  }
}
