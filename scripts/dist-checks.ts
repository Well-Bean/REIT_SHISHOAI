/**
 * 配布物の点検（build.ts と check-dist.ts が使う共通の部品）。
 * - AT-057：AI の本体・AI の会社のパッケージを入れない
 * - AT-063・D-34：外したキャラの文言と、もとになる方の実名を入れない（実名の一覧はリポジトリの外に置く）
 * - AT-032・SR-12：製品名・アプリの ID に他社の名称を使わない
 * - SR-2：秘密らしい文字（鍵）を入れない
 */
import { existsSync, readFileSync } from 'node:fs';

export interface Problem {
  file: string;
  why: string;
}

const REMOVED_CHARACTER = /壁打ち|ショウ君|しょう君/;
export const SECRET = [
  /\bsk-(ant-)?[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const OTHER_COMPANIES = /claude|anthropic|openai|codex|chatgpt|\bt3\b/i;
const AI_PACKAGES = /(^|\/)node_modules\/(@anthropic-ai|@openai|openai|[^/]*claude[^/]*|[^/]*codex[^/]*)(\/|$)/i;
const AI_BINARY = /(^|\/)(claude|codex)(\.exe)?$/i;

/** 実名の一覧（1行1つ）。リポジトリに入れず、環境変数の値かファイルで渡す */
export function forbiddenNames(): string[] | null {
  const inline = process.env['SHISHOAI_FORBIDDEN_NAMES'];
  const file = process.env['SHISHOAI_FORBIDDEN_NAMES_FILE'];
  const text = inline ?? (file && existsSync(file) ? readFileSync(file, 'utf8') : null);
  if (text === null || text === undefined) return null;
  const names = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length >= 2);
  return names.length > 0 ? names : null;
}

/**
 * 照らし合わせる実名。一覧を渡していなければ空を返し、照合を飛ばしたことを知らせる（D-61。鍵・AI の本体などの点検は続ける）。
 * 渡したつもりの一覧が読めないとき（場所の打ち間違い・空のファイル）は、黙って飛ばさずに止める。
 */
export function namesToCheck(): string[] {
  const names = forbiddenNames();
  if (names) return names;
  // Actions の Secret が無いときは、空の文字で渡ってくる
  if (process.env['SHISHOAI_FORBIDDEN_NAMES']?.trim() || process.env['SHISHOAI_FORBIDDEN_NAMES_FILE']) {
    throw new Error('渡された実名の一覧を読めません。SHISHOAI_FORBIDDEN_NAMES か SHISHOAI_FORBIDDEN_NAMES_FILE を確かめてください');
  }
  console.warn('注意：実名の一覧が無いので、実名の照合は飛ばします（D-61）');
  return [];
}

/** 文字のファイルの中身を点検する */
export function checkText(file: string, text: string, names: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  if (REMOVED_CHARACTER.test(text)) problems.push({ file, why: '外したキャラの言葉が入っています（AT-063）' });
  // 実名そのものは出さない（ログに残さない）
  if (names.some((name) => text.includes(name))) problems.push({ file, why: '一覧にある実名が入っています（AT-063）' });
  for (const pattern of SECRET) if (pattern.test(text)) problems.push({ file, why: '秘密らしい文字が入っています' });
  return problems;
}

/** 配布物に入るファイルの名前を点検する */
export function checkPath(file: string, size: number): Problem[] {
  const path = file.replaceAll('\\', '/');
  const problems: Problem[] = [];
  if (AI_PACKAGES.test(path)) problems.push({ file, why: 'AI の会社のパッケージは入れません（AT-057）' });
  if (AI_BINARY.test(path)) problems.push({ file, why: 'AI の本体は入れません（AT-057）' });
  // 本体は100MBを超えるので、大きさでも見つける（Electron 自身は別に数える）
  if (size > 20_000_000) problems.push({ file, why: '大きすぎるファイルです（AT-057）' });
  return problems;
}

/** 製品名・アプリの ID・実行ファイルの名前（AT-032） */
export function checkProductName(kind: string, value: string): Problem[] {
  return OTHER_COMPANIES.test(value) ? [{ file: kind, why: `他社の名称が入っています：${value}（AT-032）` }] : [];
}

/**
 * Electron の起動時の口（fuse）の並び。本体の中の印のあとに、版・数・各口（'0' 閉・'1' 開）が続く。
 * 閉じていてほしい口と、開いていてほしい口を確かめる（SR-7、electron-builder.yml の electronFuses）。
 */
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const FUSES: { index: number; name: string; want: '0' | '1' }[] = [
  { index: 2, name: 'NODE_OPTIONS を読む', want: '0' },
  { index: 3, name: '--inspect を受け付ける', want: '0' },
  { index: 4, name: 'asar の改ざんを確かめる', want: '1' },
  { index: 5, name: 'asar の外のアプリを読まない', want: '1' },
  { index: 7, name: 'file:// に余分な権限を与える', want: '0' },
];
export function checkFuses(file: string, binary: Buffer): Problem[] {
  const at = binary.indexOf(FUSE_SENTINEL);
  if (at < 0) return [{ file, why: 'Electron の起動時の口の設定が見つかりません' }];
  const start = at + FUSE_SENTINEL.length;
  const count = binary[start + 1] ?? 0;
  const wires = binary.subarray(start + 2, start + 2 + count).toString('latin1');
  return FUSES.filter((fuse) => wires[fuse.index] !== fuse.want).map((fuse) => ({
    file,
    why: `Electron の口「${fuse.name}」が${fuse.want === '0' ? '開いています' : '閉じています'}`,
  }));
}

export function report(problems: readonly Problem[]): void {
  if (problems.length === 0) return;
  throw new Error(`配布物の点検を通りません:\n${problems.map((p) => `- ${p.file}：${p.why}`).join('\n')}`);
}
