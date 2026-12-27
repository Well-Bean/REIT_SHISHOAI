/** 作業フォルダのルール（AGENTS.md）。SHISHOAI が直接書き換える利用者のファイルは、ここで扱うものだけ（FR-50）。 */
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '#contracts/errors';
import { RULES_MAX, type Rules } from '#contracts/methods';
import { isInside } from './paths.ts';

const AGENTS = 'AGENTS.md';
const CLAUDE = 'CLAUDE.md';
const LINK = /^@(\.\/)?AGENTS\.md\s*$/m;

/** パスワードや API キーらしい文字列（SR-18） */
export const SECRETS: readonly RegExp[] = [
  /\bsk-[\w-]{20,}/,
  /\b(gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AIza|whsec_|[rs]k_live_)[\w-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // 「パスワード：abc123」のように、数字の入った値が続くもの
  /(pass(word|wd)?|パスワード|暗証番号|api[ _-]?key|api ?キー|secret|token|トークン)["']?\s*[:=：＝は]\s*["']?(?=[!-~]*\d)[!-~]{6,}/i,
];

const etagOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const cannotOpen = (reason: string) => new AppError('ERR-126', { params: { 理由: reason } });

function load(folder: string): Buffer | null {
  const file = join(folder, AGENTS);
  if (!isInside(folder, file)) throw cannotOpen('作業フォルダの外を指しています');
  if (!existsSync(file)) return null;
  if (!statSync(file).isFile()) throw cannotOpen('ファイルではありません');
  return readFileSync(file);
}

export function readRules(folder: string): Rules {
  const data = load(folder);
  let body = '';
  try {
    body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data ?? new Uint8Array());
  } catch {
    // 読めない文字のまま保存すると、中身を壊してしまう
    throw cannotOpen('文字の形が UTF-8 ではありません');
  }
  if (body.length > RULES_MAX) throw cannotOpen('長すぎます');
  return { body: body.replaceAll('\r\n', '\n'), etag: data ? etagOf(data) : '', claudeLinked: claudeLinked(folder) };
}

export function saveRules(folder: string, body: string, etag: string): string {
  if (SECRETS.some((re) => re.test(body))) throw new AppError('ERR-110');
  const before = load(folder);
  if ((before ? etagOf(before) : '') !== etag) throw new AppError('ERR-119');
  const lines = body.replaceAll('\r\n', '\n');
  const data = Buffer.from(before?.includes('\r\n') ? lines.replaceAll('\n', '\r\n') : lines);
  write(() => writeFileSync(join(folder, AGENTS), data));
  return etagOf(data);
}

/** 無いときだけ、雛形で作る。 */
export function createRules(folder: string, template: string): void {
  if (!template || lstatSync(join(folder, AGENTS), { throwIfNoEntry: false })) return;
  write(() => writeFileSync(join(folder, AGENTS), template, { flag: 'wx' }));
}

/** CLAUDE.md が無ければ、Claude Code は AGENTS.md を読む */
function claudeLinked(folder: string): boolean {
  const file = join(folder, CLAUDE);
  return !statSync(file, { throwIfNoEntry: false })?.isFile() || LINK.test(readFileSync(file, 'utf8'));
}

/**
 * AI に渡すルールの文。どの AI にもフォルダの設定（フック・MCP サーバー・許可）を読み込ませないので、
 * ルールの文だけを SHISHOAI が読んで渡す（SR-6）。
 * Codex には AGENTS.md だけを渡す。Claude Code（claudeMd）には同じ順で読む：CLAUDE.md があればそれ（「@AGENTS.md」の行は AGENTS.md の中身に置き換える）、無ければ AGENTS.md。
 */
export function rulesForPrompt(folder: string, claudeMd: boolean): string | null {
  const read = (name: string): string | null => {
    const file = join(folder, name);
    // リンクは読まない（フォルダの外や、AI に読ませないファイルを指せるため）。大きすぎるものも読まない
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > RULES_MAX * 4 || !isInside(folder, file)) return null;
    return readFileSync(file, 'utf8').slice(0, RULES_MAX);
  };
  const agents = read(AGENTS);
  const claude = claudeMd ? read(CLAUDE) : null;
  const text = claude === null ? agents : claude.replace(new RegExp(LINK.source, 'gm'), () => agents ?? '');
  return text?.trim() || null;
}

export function linkClaudeMd(folder: string): void {
  const file = join(folder, CLAUDE);
  if (!isInside(folder, file)) throw cannotOpen('作業フォルダの外を指しています');
  if (claudeLinked(folder)) return;
  const text = readFileSync(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  write(() => appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : eol}@AGENTS.md${eol}`));
}

/** 作業ツリーに写したまま、変わっていないもの */
export function sameRules(from: string, to: string): string[] {
  return [AGENTS, CLAUDE].filter((name) => {
    const [a, b] = [join(from, name), join(to, name)];
    return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
  });
}

/** まだコミットしていないルールも、分けた作業ツリーで効くように写す。作業ツリーの中で後から変えたものは残す。 */
export function copyRules(from: string, to: string, always: boolean): void {
  for (const name of [AGENTS, CLAUDE]) {
    const source = lstatSync(join(from, name), { throwIfNoEntry: false });
    const target = lstatSync(join(to, name), { throwIfNoEntry: false });
    if (!source?.isFile() || (target && !target.isFile())) continue;
    if (always || !target || source.mtimeMs > target.mtimeMs) write(() => copyFileSync(join(from, name), join(to, name)));
  }
}

function write(work: () => void): void {
  try {
    work();
  } catch {
    throw new AppError('ERR-117');
  }
}
