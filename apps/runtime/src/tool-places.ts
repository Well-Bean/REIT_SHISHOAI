/**
 * 作業フォルダの外にある、スキルの道具の置き場（D-79）。
 * 外を使うコマンドは許可の画面で聞き、本人が選べば置き場をプロジェクトごとに覚える。
 * 覚えた置き場で聞かずに進めるのは、中身を文だけで読み切れる形（道具を1つ動かす・ファイルを読む）だけ。迷う形は、すべて聞く側に倒す。
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { hasHomeWord, isInside, mentionsOutside, outsidePaths, toNativePath } from './paths.ts';

/** 鍵・パスワード・ログインの置き場。外を使うコマンドにこの名前があれば、人に聞かずに断る */
const SECRET_NAMES =
  /(^|[\\/\s"'`=:(,])(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.reit|\.reit-sodateai|\.netrc|_netrc|\.git-credentials|\.pgpass|\.npmrc|\.pypirc|\.env(\.[\w.-]+)?|\.claude\.json|\.?credentials(\.\w+)?|auth\.json|\.sandbox-secrets|id_(rsa|dsa|ecdsa|ed25519)|keychains?|login\.keychain[\w-]*|login data|cookies|local state|key4\.db|logins\.json|user data|gcloud|shishoai)(?=$|[\\/\s"'`;|&<>),])|\.(pem|pfx|p12|ppk|kdbx)(?=$|[\s"'`;|&<>),])|[\\/]microsoft[\\/](credentials|protect|vault)\b/i;

export const mentionsSecret = (command: string): boolean => SECRET_NAMES.test(command);

/** 1つの文の始まりにあるとき、ファイルを作る・変える・消すコマンド */
const WRITERS =
  /^[\s({]*(set-content|add-content|clear-content|out-file|tee-object|new-item|move-item|remove-item|rename-item|sc|ac|ni|mi|ri|rni|rm|rmdir|rd|del|erase|unlink|mv|move|ren|rename|touch|tee|mkdir|md|ln|mklink|chmod|chown|truncate|dd|sed\s+(\S+\s+)*-i\S*)(?=\s)/i;
/** 写す先が外のときだけ断る（外の道具の見本を中へ写すのは聞く） */
const COPIERS = /^[\s({]*(copy-item|copy|cpi|cp|xcopy|robocopy|rsync|install)(?=\s)/i;

/**
 * 作業フォルダの外のファイルを、コマンドで直接変えようとしているか。文だけで分かるものは、人に聞かずに断る（SR-6）。
 * 道具の中で何に書くかは分からないので、それは許可の画面で人が決める。
 */
export function writesOutside(workPath: string, cwd: string, command: string): boolean {
  // 先頭の言葉は場所として数えないので、前に1語足して確かめる
  const outside = (text: string) => mentionsOutside(workPath, cwd, `x ${text}`);
  return command.split(/[;|\n]|&&|&(?=\s*[^\s"'\d>])/).some((part) => {
    if ([...part.matchAll(/>+\s*("[^"]*"|'[^']*'|[^\s"'<>]+)/g)].some((m) => outside(m[1]!))) return true;
    if (WRITERS.test(part)) return outside(part);
    return COPIERS.test(part) && outside(tokensOf(part).at(-1) ?? '');
  });
}

/** ホームの直下の「.」で始まるフォルダのうち、道具の置き場としてまとめて覚えないもの（いろいろなアプリが混ざる） */
const SHARED_HOME = new Set(['.cache', '.config', '.local', '.codex', '.claude']);

/** パスから、覚える置き場を決める。広すぎる場所（ドライブの根・ホーム・書類・OS の中など）は null */
export function placeOf(path: string, workPath: string, home = homedir()): string | null {
  const folder = isFolder(path) ? path : dirname(path);
  const place = dotFolder(folder, home) ?? folder;
  return isTooWide(place, workPath, home) ? null : place;
}
function isTooWide(place: string, workPath: string, home: string): boolean {
  return (
    place === parse(place).root ||
    isInside(place, home) ||
    isInside(place, workPath) ||
    // 書類・デスクトップ・AppData など、ホームの直下のふつうのフォルダ
    (sameFolder(dirname(place), home) && !basename(place).startsWith('.')) ||
    (isInside(home, place) && SHARED_HOME.has(basename(place).toLowerCase())) ||
    SYSTEM.test(place) ||
    dirname(place) === parse(place).root
  );
}
const SYSTEM = /^([a-z]:[\\/]windows|\/(etc|bin|sbin|usr|system|private\/etc|proc|dev|sys)|\/library)([\\/]|$)/i;

/** ~/.agents/skills・~/.道具 のような置き場は、下のフォルダごとに聞き直さないよう、上でまとめる */
function dotFolder(folder: string, home: string): string | null {
  if (!isInside(home, folder)) return null;
  for (const skills of ['.agents', '.claude', '.codex'].map((name) => join(home, name, 'skills'))) if (isInside(skills, folder)) return skills;
  let current = folder;
  while (!sameFolder(dirname(current), home)) {
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  const name = basename(current).toLowerCase();
  return name.startsWith('.') && name !== '.agents' && !SHARED_HOME.has(name) ? current : null;
}
const sameFolder = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a);
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export interface OutsideUse {
  /** 画面に見せる、外の場所 */
  paths: string[];
  /** 「続けて使う」で覚える置き場。文から決めきれないとき・覚えても次に聞くことになるときは空 */
  places: string[];
}

/**
 * コマンドが作業フォルダの外を使うか。使わなければ null。
 * 場所で書いた外のプログラム（Blender の本体など）を動かすだけの文も、覚えられる置き場なら数える
 */
export function outsideUse(workPath: string, cwd: string, command: string, home?: string): OutsideUse | null {
  const rest = outsidePaths(workPath, cwd, command);
  const program = programPath(command);
  const outer = program !== null && !isInside(workPath, program) ? program : null;
  if (rest.length === 0 && !hasHomeWord(command) && (outer === null || placeOf(outer, workPath, home) === null)) return null;
  const paths = [...new Set(outer === null ? rest : [outer, ...rest])];
  const found = paths.map((p) => placeOf(p, workPath, home));
  const places = found.every((p) => p !== null) ? [...new Set(found)] : [];
  return { paths, places: places.length > 0 && staysIn(places, workPath, cwd, command) !== null ? places : [] };
}

/** 文字の意味が変わりうる記号（つなぎ・差し替え・変数・ワイルドカードなど）。あれば読み切れない */
// 飾りの引用符と横棒は、PowerShell がふつうの引用符・指定の記号として読む
const NOT_PLAIN = /[;|&<>`$(){}@%*?[\]#^!~\p{Cc}\p{Cf}‘’‚‛“”„–—―]/u;
const INTERPRETER = /^(python[\d.]*|pythonw|py|node)$/i;
/** 中身のはっきりしない動かし方になるので、覚えた置き場でも必ず聞く */
const SHELL = /^(powershell|pwsh|cmd|bash|sh|zsh|fish|wsl|osascript|deno|bun|ruby|perl|php|lua|wscript|cscript|mshta|rundll32)$/i;
/** 言語の本体に、スクリプトの前で渡してよい指定。文の中のプログラム（-c・-e・-m など）は通さない */
const INTERPRETER_FLAGS = new Set(['-B', '-u', '-E', '-s', '-I', '-S', '-3']);
const READERS = new Set(['get-content', 'gc', 'cat', 'type', 'get-childitem', 'gci', 'ls', 'dir', 'head', 'tail', 'test-path']);
const READ_FLAGS = new Set(['-raw', '-name', '-recurse', '-file', '-directory', '-force', '-path', '-literalpath', '-a', '-l', '-la', '-al']);
const READ_VALUES = new Set(['-encoding', '-totalcount', '-tail', '-head', '-first', '-last', '-depth', '-n']);

const strip = (command: string): string => command.trim().replace(/^&\s*(?=["'])/, '');
const tokensOf = (text: string): string[] => [...text.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
const isAbsoluteWord = (word: string): boolean => /^([a-z]:[\\/]|\/)/i.test(word);

/** 動かすプログラムが場所で書かれていれば、その場所 */
function programPath(command: string): string | null {
  const program = tokensOf(strip(command))[0];
  return program !== undefined && isAbsoluteWord(program) ? toNativePath(program) : null;
}

/**
 * コマンドが、決めた置き場の道具を1つ動かすか、置き場のファイルを読むだけなら、その種類。
 * 読み切れない形・ほかの外の場所も使う形は null（人に聞く）。
 */
export function staysIn(places: readonly string[], workPath: string, cwd: string, command: string): { kind: 'read' } | { kind: 'run'; rest: string } | null {
  if (places.length === 0) return null;
  const text = strip(command);
  if (NOT_PLAIN.test(text) || (process.platform !== 'win32' && text.includes('\\'))) return null;
  // 閉じていない引用符と、引用符の隣に文字がつながる形は、シェルごとに読み方が違う
  if (/["']|\SQ|Q\S/.test(text.replace(/[^\s"']/g, 'x').replace(/"[^"]*"|'[^']*'/g, 'Q'))) return null;
  // 「C:」のほかの「:」は、別のデータの流れ・別の置き場（Env: など）・URL
  if (/:/.test(text.replace(/(^|[\s"'=,])[a-z]:(?=[\\/])/gi, '$1'))) return null;
  const inPlace = (word: string) => isAbsoluteWord(word) && places.some((place) => isInside(place, toNativePath(word)));
  if (!outsidePaths(workPath, cwd, text).every((path) => places.some((place) => isInside(place, path)))) return null;
  const [program = '', ...args] = tokensOf(text);

  if (READERS.has(program.toLowerCase())) {
    const targets: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (READ_VALUES.has(arg.toLowerCase())) i++;
      else if (!READ_FLAGS.has(arg.toLowerCase())) targets.push(arg);
    }
    // 作業フォルダの中のファイルが混ざるものは、ふつうのコマンドとして聞く
    return targets.length > 0 && targets.every((word) => word.split(',').every(inPlace)) ? { kind: 'read' } : null;
  }

  const name = basename(program.replaceAll('\\', '/')).replace(/\.exe$/i, '');
  if (SHELL.test(name)) return null;
  if (isAbsoluteWord(program) && !inPlace(program)) return null;
  if (!INTERPRETER.test(name)) return inPlace(program) ? { kind: 'run', rest: args.join(' ') } : null;
  const at = args.findIndex((arg) => !INTERPRETER_FLAGS.has(arg));
  return at >= 0 && inPlace(args[at]!) ? { kind: 'run', rest: args.slice(at + 1).join(' ') } : null;
}
/** 覚えた置き場として正しいものだけを残す（表を手で書き換えられても、広い場所は使わない） */
export function usablePlaces(places: readonly string[], workPath: string, home = homedir()): string[] {
  return places.filter((place) => !isTooWide(resolve(place), workPath, home));
}
