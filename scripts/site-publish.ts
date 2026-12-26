/**
 * トップの LP を確かめて、置き場（R2 の site/）へ載せる（D-59、手順は docs/production.md の 7-4）。Worker を出し直さずに LP を差し替えられる。
 *
 * 使い方：
 *   npm run site:publish -- <フォルダ>             LP のフォルダ（index.html と images/。非公開リポジトリ REIT_SHISHOAI_LP を取ってきたもの）を確かめて載せる
 *   npm run site:publish -- <フォルダ> --dry-run   確かめるだけで載せない
 * LP は代表の実名を含むので、このリポジトリには入れない（D-42、docs/lp.md）。
 *
 * 確かめること：目印 <!-- SHISHOAI:DOWNLOAD --> がちょうど1つ・ボタンの行き先 #download・外から読むスクリプトが無い・
 * 安全設定で止まる書き方が無い・写真の名前と大きさ・実名の一覧（SHISHOAI_FORBIDDEN_NAMES か SHISHOAI_FORBIDDEN_NAMES_FILE。渡したときだけ、D-61）に当たらない。
 * 載せる順：写真 → index.html → site.json（最後に置いた site.json が切り替えの合図。途中は今のダウンロードページが出る）。
 * 載せる先のバケットは SHISHOAI_R2_BUCKET（既定 shishoai-files）。wrangler にログインしておく（npx wrangler@4 login）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { imageType, inspectSite, scriptHashes, sha256, SITE_IMAGE_MAX, SITE_KEYS, type SiteMeta } from '../apps/cloud/src/site.ts';
import { checkText, namesToCheck } from './dist-checks.ts';

const { values, positionals } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } }, allowPositionals: true });
const folder = positionals[0];
const bucket = process.env['SHISHOAI_R2_BUCKET'] ?? 'shishoai-files';
const say = (text: string) => process.stdout.write(`${text}\n`);

function fail(problems: string[]): never {
  process.stderr.write(`LP を載せられません：\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(1);
}

if (!folder) fail(['LP のフォルダを指定してください：npm run site:publish -- "<REIT_SHISHOAI_LP のフォルダ>"']);
const htmlPath = join(folder, 'index.html');
if (!existsSync(htmlPath)) fail([`${htmlPath} がありません`]);
const html = readFileSync(htmlPath, 'utf8');
const problems = inspectSite(html);

problems.push(...checkText('index.html', html, namesToCheck()).map((p) => `${p.file}：${p.why}`));

const imageDir = join(folder, 'images');
const images = existsSync(imageDir) ? readdirSync(imageDir).filter((n) => !n.startsWith('.')) : [];
for (const name of images) {
  const size = statSync(join(imageDir, name)).size;
  if (!imageType(name)) problems.push(`images/${name}：使えない名前か種類です（英数字・点・下線・ハイフンで、png・jpg・jpeg・webp）`);
  else if (size > SITE_IMAGE_MAX) problems.push(`images/${name}：大きすぎます（${SITE_IMAGE_MAX / 1024 / 1024}MB まで）`);
}
// LP が使う写真が images/ にあるか
for (const m of html.matchAll(/["'(]\/?images\/([^"')\s?#]+)/g)) {
  if (!images.includes(m[1]!)) problems.push(`LP が使う images/${m[1]} がありません`);
}
if (problems.length > 0) fail([...new Set(problems)]);

const meta: SiteMeta = { html: await sha256(html), scripts: await scriptHashes(html) };
say(`確かめました：写真 ${images.length} 枚、スクリプト ${meta.scripts.length} 個`);
if (values['dry-run']) process.exit(0);

/** wrangler で置き場に1つ置く。Windows ではパスの空白に備えて引数を引用符で囲む */
function put(key: string, file: string, type: string): void {
  const windows = process.platform === 'win32';
  const args = ['wrangler@4', 'r2', 'object', 'put', `${bucket}/${key}`, '--file', file, '--content-type', type, '--remote'];
  const result = spawnSync(windows ? 'npx.cmd' : 'npx', windows ? args.map((a) => `"${a}"`) : args, { stdio: 'inherit', shell: windows });
  if (result.status !== 0) fail([`${key} を置けませんでした（wrangler の表示を見てください）。site.json は置いていないので、今の LP のままです`]);
}

for (const name of images) put(`${SITE_KEYS.images}${name}`, join(imageDir, name), imageType(name)!);
put(SITE_KEYS.html, htmlPath, 'text/html; charset=utf-8');
const metaFile = join(mkdtempSync(join(tmpdir(), 'shishoai-site-')), 'site.json');
writeFileSync(metaFile, JSON.stringify(meta));
put(SITE_KEYS.meta, metaFile, 'application/json');
say('LP を載せました。https://shishoai.reit-platform.com/ を開いて確かめてください（反映まで数秒かかることがあります）');
