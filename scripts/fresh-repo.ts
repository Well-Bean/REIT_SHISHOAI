/**
 * 公開用の、履歴の無いリポジトリを作る（SEC-004）。いまのリポジトリの履歴には実名が残っているため、公開するときはこれで作り直したものを載せる。
 *
 *   node scripts/fresh-repo.ts <作る場所> [もとにするコミット（既定 HEAD）]
 *
 * - もとにするコミットの、Git が管理しているファイルだけを写す（git archive）。手元だけのファイルは入らない
 * - 1つのコミットだけを作る。書いた人の名前とメールは SHISHOAI_PUBLIC_AUTHOR・SHISHOAI_PUBLIC_EMAIL（既定は公開用の名前）。本人の Git の設定の名前は使わない
 * - 実名の一覧（SHISHOAI_FORBIDDEN_NAMES か SHISHOAI_FORBIDDEN_NAMES_FILE。リポジトリには入れない）で、すべてのファイルの中身・名前とコミットを照合する。
 *   1件でもあれば、作ったものを残したまま失敗する（載せない）。一覧を渡さないときは、実名の照合だけを飛ばす（D-61）
 * - GitHub に載せる（push）のは、この後に本人が行う。このスクリプトは外へ送らない
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { namesToCheck, type Problem } from './dist-checks.ts';

const target = process.argv[2];
const from = process.argv[3] ?? 'HEAD';
if (!target) throw new Error('作る場所を渡してください：node scripts/fresh-repo.ts <作る場所> [コミット]');
const listed = namesToCheck();
/** 書き方の違い（全角・半角、大文字・小文字、空白・中黒・ハイフン）をそろえて比べる。一覧にはローマ字などの別の書き方も書いておく */
const fold = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[\s\u30fb\u00b7._\-‐－]/g, '');
const names = listed.map(fold).filter((n) => n.length >= 2);
const hit = (text: string): boolean => {
  const folded = fold(text);
  return names.some((n) => folded.includes(n));
};
const out = resolve(target);
if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`作る場所が空ではありません：${out}`);
mkdirSync(out, { recursive: true });

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} に失敗しました：${result.stderr}`);
  return result.stdout;
}

// もとにするコミットの、管理しているファイルだけを写す。export-ignore などの属性で抜けるファイルがあれば、照合の前に止める
// 属性は、もとにするコミットの中の .gitattributes で調べる（手元の作業中のファイルではなく。--source）
const attributes = spawnSync('git', ['check-attr', '-a', '--stdin', '-z', `--source=${from}`], { input: spawnSync('git', ['ls-tree', '-r', '-z', '--name-only', from]).stdout, encoding: 'utf8' });
if (attributes.status !== 0) throw new Error(`属性を調べられませんでした：${attributes.stderr}`);
if (/\0export-(ignore|subst)\0/.test(attributes.stdout ?? '')) throw new Error('export-ignore・export-subst の属性があります。写すファイルが変わるので、外してから作り直してください');
const archive = spawnSync('git', ['archive', '--format=tar', from], { cwd: process.cwd(), maxBuffer: 1024 * 1024 * 1024 });
if (archive.status !== 0) throw new Error(`git archive に失敗しました：${archive.stderr}`);
const untar = spawnSync('tar', ['-xf', '-'], { cwd: out, input: archive.stdout, maxBuffer: 1024 * 1024 * 1024 });
if (untar.status !== 0) throw new Error(`展開に失敗しました：${untar.stderr}`);

// 1つのコミットだけを作る。本人の Git の設定の名前・メールは使わない
const author = process.env['SHISHOAI_PUBLIC_AUTHOR'] ?? 'RE:IT Platform';
const email = process.env['SHISHOAI_PUBLIC_EMAIL'] ?? 'noreply@reit-platform.com';
const env = { ...process.env, GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: email };
git(out, ['init', '-q', '-b', 'main']);
git(out, ['add', '-A']);
git(out, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'SHISHOAI を公開する'], env);
// このリポジトリで開発を続けても、本人の名前でコミットが付かないように、公開用の名前をこのリポジトリの設定に入れる
git(out, ['config', 'user.name', author]);
git(out, ['config', 'user.email', email]);

// すべてのファイルの中身・名前と、コミットの中身を照合する
const problems: Problem[] = [];
const walk = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    if (dir === out && name === '.git') continue;
    const path = join(dir, name);
    const file = relative(out, path);
    if (hit(name)) problems.push({ file, why: '名前に一覧の実名が入っています' });
    if (statSync(path).isDirectory()) walk(path);
    // 照合するのは実名だけ（試験のファイルは、点検のために外したキャラの言葉や鍵らしい文字の見本を持つ）。実名そのものは出さない
    else if (hit(readFileSync(path, 'utf8')) || hit(readFileSync(path, 'latin1')) || hit(readFileSync(path).toString('utf16le'))) problems.push({ file, why: '一覧にある実名が入っています' });
  }
};
walk(out);
const log = git(out, ['log', '--format=%an%n%ae%n%cn%n%ce%n%B']);
if (hit(log)) problems.push({ file: '(コミット)', why: 'コミットに一覧の実名が入っています' });
if (git(out, ['rev-list', '--count', 'HEAD']).trim() !== '1') problems.push({ file: '(履歴)', why: 'コミットが1つではありません' });

if (problems.length > 0) {
  for (const p of problems) console.error(`NG ${p.file}：${p.why}`);
  console.error(`照合で ${problems.length} 件見つかりました。載せないでください：${out}`);
  process.exit(1);
}
console.log(`履歴の無いリポジトリを作りました（${names.length > 0 ? '照合 0 件' : '実名の照合なし'}）：${out}`);
console.log('GitHub に載せるのは本人が行います（docs/production.md の「4. 公開用のリポジトリを作る」）。');
