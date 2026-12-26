/**
 * 作った配布物（release/ の下）を点検する。配布の前に必ず通す（docs/production.md）。
 * - asar の中身と外に出した部品を全部見る（AT-057・AT-063・SR-2）
 * - 製品名・アプリの ID・作ったファイルの名前（AT-032）
 * - 実名は、一覧を渡したときだけ照合する（AT-063、D-61）
 * 使い方：node scripts/check-dist.ts [release フォルダ]
 */
import { globSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { readAsar } from './asar.ts';
import { checkFuses, checkPath, checkProductName, checkText, namesToCheck, report, type Problem } from './dist-checks.ts';

const root = process.argv[2] ?? 'release';
const names = namesToCheck();
const problems: Problem[] = [];
const TEXT = /\.(js|cjs|mjs|html|css|json|md|txt)$/;

// 製品名・ID（electron-builder.yml と package.json）
const config = readFileSync('electron-builder.yml', 'utf8');
for (const key of ['appId', 'productName']) {
  const value = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(config)?.[1]?.trim() ?? '';
  problems.push(...checkProductName(`electron-builder.yml ${key}`, value));
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { name: string; productName: string };
problems.push(...checkProductName('package.json name', pkg.name), ...checkProductName('package.json productName', pkg.productName));

const archives = globSync(join(root, '**/app.asar').replaceAll('\\', '/'));
if (archives.length === 0) throw new Error(`${root} に app.asar がありません。先に electron-builder を動かしてください`);
let count = 0;
for (const archive of archives) {
  for (const file of readAsar(archive)) {
    count++;
    const where = `${relative(root, archive)}:${file.path}`;
    problems.push(...checkPath(where, file.size));
    // 自分のコードと文言だけ中身を見る（他のライブラリの中の例文で誤って止めない）
    if (!file.unpacked && !file.path.startsWith('node_modules/') && TEXT.test(file.path)) {
      problems.push(...checkText(where, file.read().toString('utf8'), names));
    }
  }
}
// asar の外（app.asar.unpacked・Electron 自身）と、作った配布物の名前
for (const file of globSync(join(root, '**/*').replaceAll('\\', '/'))) {
  const info = statSync(file);
  if (!info.isFile()) continue;
  const rel = relative(root, file).replaceAll('\\', '/');
  if (rel.includes('app.asar.unpacked/')) problems.push(...checkPath(rel, info.size));
  if (/^[^/]+\.(dmg|exe|zip)$/.test(rel)) problems.push(...checkProductName(rel, rel));
}
// 鍵の保管（OS の資格情報ストア）の部品が、その OS・CPU 向けに入っているか（SR-2）
const KEYRING: Record<string, RegExp> = {
  'win-unpacked': /keyring\.win32-x64-msvc\.node$/,
  'mac-arm64': /keyring\.darwin-(arm64|universal)\.node$/,
  mac: /keyring\.darwin-(x64|universal)\.node$/,
};
for (const archive of archives) {
  const folder = relative(root, archive).replaceAll(sep, '/').split('/')[0]!;
  const want = KEYRING[folder];
  if (!want) continue;
  const unpacked = globSync(`${archive}.unpacked/**/*.node`.replaceAll(sep, '/'));
  if (!unpacked.some((file) => want.test(file.replaceAll(sep, '/')))) problems.push({ file: folder, why: 'この OS・CPU 向けの鍵の保管の部品がありません' });
}
// Electron の起動時の口（Windows は exe、Mac は Electron Framework の中）
const binaries = [
  ...globSync(join(root, 'win-unpacked', 'SHISHOAI.exe').replaceAll(sep, '/')),
  ...globSync(join(root, '*', 'SHISHOAI.app', 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework').replaceAll(sep, '/')),
];
if (binaries.length === 0) problems.push({ file: root, why: 'アプリの本体が見つかりません' });
for (const binary of binaries) problems.push(...checkFuses(relative(root, binary), readFileSync(binary)));
report(problems);
console.log(`配布物の点検を通りました（asar ${archives.length} 個、${count} ファイル、実名の照合 ${names.length > 0 ? `${names.length} 件` : 'なし'}）`);
