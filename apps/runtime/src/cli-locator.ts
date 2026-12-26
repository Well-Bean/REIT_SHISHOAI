/** PATH と既定の場所から AI の本体を探す（FR-2）。Mac のアプリには利用者の PATH が届かないので、よくある場所も見る。 */
import { globSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { CliSpec } from '#providers/cli';
import type { Env } from '#providers/process';

export type Locate = (bin: string, spec: CliSpec) => string | null;

const WINDOWS = process.platform === 'win32';
const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** 開発ツールの無い Mac の /usr/bin/git は、動かすと導入の窓が出るだけなので使わない。 */
export function findGit(env: Env): string | null {
  const file = findProgram(env, 'git');
  const real = ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'];
  return file === '/usr/bin/git' && process.platform === 'darwin' && !process.env['DEVELOPER_DIR'] ? (real.find(isFile) ?? null) : file;
}

/**
 * AI の公式の入れ方が置く場所。AI の本体は PATH より先にここを見る。npm などで入れた古い本体が PATH に残っていても、
 * 「更新する」で入れた新しい本体を使えるようにする（FR-2）
 */
function officialDirs(env: Env): string[] {
  const home = homedir();
  const local = join(home, '.local', 'bin');
  // Codex の install.ps1 の置き場。入れた直後は SHISHOAI の PATH に入っていない
  return WINDOWS ? [local, join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin')] : [local];
}

function usualDirs(env: Env): string[] {
  const home = homedir();
  if (WINDOWS) {
    return [
      ...officialDirs(env),
      join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), 'npm'),
    ];
  }
  return [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    ...globSync(join(home, '.nvm', 'versions', 'node', '*', 'bin')).reverse(),
  ];
}

function pathKey(env: Env): string {
  return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
}

/** 相対パスの PATH は、作業フォルダの偽物を拾うので使わない。 */
function searchDirs(env: Env): string[] {
  const listed = (env[pathKey(env)] ?? '').split(delimiter).filter(isAbsolute);
  return [...new Set([...listed, ...usualDirs(env)])];
}

const EXTENSIONS = WINDOWS ? ['.exe', '.cmd'] : [''];

/** AI 以外のプログラム（Git など）を探す */
export function findProgram(env: Env, name: string): string | null {
  return searchDirs(env).map((dir) => join(dir, name + (WINDOWS ? '.exe' : ''))).find(isFile) ?? null;
}

/** only を渡すと、その場所だけを見る（開発と試験用） */
export function createLocate(env: Env, only?: string): Locate {
  return (bin, spec) => {
    for (const dir of only ? [only] : new Set([...officialDirs(env), ...searchDirs(env)])) {
      for (const ext of EXTENSIONS) {
        const file = join(dir, bin + ext);
        if (!isFile(file)) continue;
        const body = spec.resolve ? spec.resolve(file, isFile) : file;
        if (body) return body;
      }
    }
    return null;
  };
}

/** npm で入れた本体は node を PATH から探すので、見つけた場所を足して渡す。 */
export function withPath(env: Env, dir: string): Env {
  return { ...env, [pathKey(env)]: [...new Set([...searchDirs(env), dir])].join(delimiter) };
}

export function parseVersion(text: string): string | null {
  return /\d+\.\d+\.\d+/.exec(text)?.[0] ?? null;
}
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}
