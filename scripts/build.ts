/** 配布物のもとを dist に作る。 */
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { build, type BuildOptions } from 'esbuild';
import { checkSkin } from '../packages/ui-kit/src/skin.ts';
import { checkPath, checkText, forbiddenNames, report, type Problem } from './dist-checks.ts';

// AT-040：CSS・スクリプト・外部 URL・読めない色を含むスキンは出さない
for (const file of globSync('resources/skins/*.json')) {
  const problems = checkSkin(JSON.parse(readFileSync(file, 'utf8')));
  if (problems.length > 0) throw new Error(`スキンの点検を通りません: ${file} ${problems.join('、')}`);
}

rmSync('dist', { recursive: true, force: true });

const common: BuildOptions = { bundle: true, metafile: true, sourcemap: true, logLevel: 'warning', legalComments: 'none', target: 'es2024' };
const node: BuildOptions = {
  ...common,
  platform: 'node',
  format: 'esm',
  external: ['electron', '@napi-rs/keyring', 'node-pty'],
  // ws は CommonJS なので、ESM の中で require を使えるようにする
  banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
};

const results = await Promise.all([
  build({ ...node, entryPoints: ['apps/desktop/src/main.ts'], outfile: 'dist/desktop/main.js' }),
  build({ ...node, entryPoints: ['apps/runtime/src/main.ts'], outfile: 'dist/runtime/main.js' }),
  // sandbox の preload は CommonJS だけが動く
  build({ ...common, platform: 'node', format: 'cjs', external: ['electron'], entryPoints: ['apps/desktop/src/preload.ts'], outfile: 'dist/desktop/preload.cjs' }),
  // 作業空間の画面（サービスの Web）の橋渡し（FR-33）。SHISHOAI の窓の preload とは分ける
  build({ ...common, platform: 'node', format: 'cjs', external: ['electron'], entryPoints: ['apps/desktop/src/service-preload.ts'], outfile: 'dist/desktop/service-preload.cjs' }),
  build({ ...common, platform: 'browser', format: 'esm', loader: { '.css': 'text' }, entryPoints: ['apps/ui/src/main.ts'], outfile: 'dist/ui/main.js' }),
]);
// SBOM（scripts/sbom.ts）のため、束ねた中に入ったパッケージを書き残す（配布物には入れない）
const bundled = new Set<string>();
for (const result of results) {
  for (const input of Object.keys(result.metafile?.inputs ?? {})) {
    const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) bundled.add(match[1]!);
  }
}
mkdirSync('.cache', { recursive: true });
writeFileSync('.cache/bundled-packages.json', `${JSON.stringify([...bundled].sort(), null, 2)}
`);
// 束ねた部品と、asar の外に置く部品の利用条件を、配布物に入れる（MIT の表示・D-48 の Claude Agent SDK の利用条件）。
// 束ねるときに利用条件のコメントを落としている（legalComments: none）ので、ここで1つのファイルにまとめる
// 束ねたものと asar の外に置くものから、依存（OS ごとの部品を含む）をたどって集める
const shipped = new Set<string>();
const visit = (name: string): void => {
  if (shipped.has(name) || !existsSync(`node_modules/${name}/package.json`)) return;
  shipped.add(name);
  const pkg = JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(dep);
};
// 束ねたものは、コードだけが入る（依存の OS ごとの部品は入らない）。asar の外に置くものは、依存もそのまま入る
for (const name of bundled) shipped.add(name);
for (const name of ['ws', 'node-pty', '@napi-rs/keyring']) visit(name);
const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;
const notices = [...shipped].sort().map((name) => {
  const dir = `node_modules/${name}`;
  const pkg = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')) as { version: string; license?: string };
  // 部品の中に入っている、ほかの人の部品（node-pty の winpty・conpty など）の利用条件も入れる。node_modules の中は別に数える
  const files = globSync(`${dir}/**/*`, { exclude: (path) => /node_modules/.test(relative(dir, String(path))) }).filter((file) => LICENSE_FILE.test(basename(file)) && statSync(file).isFile());
  const text = files.length > 0 ? files.map((file) => `### ${relative(dir, file).replaceAll('\\', '/')}\n\n${readFileSync(file, 'utf8').trim().replace(/^#/gm, '####')}`).join('\n\n') : `（利用条件のファイルがありません。package.json の表示：${pkg.license ?? '不明'}）`;
  return `## ${name} ${pkg.version}\n\n${pkg.license ?? ''}\n\n${text}\n`;
});
writeFileSync('dist/THIRD_PARTY_NOTICES.md', `# 同梱している部品の利用条件\n\nSHISHOAI の配布物に入っている、ほかの人が作った部品と、その利用条件です。\n\n${notices.join('\n')}`);
cpSync('apps/ui/index.html', 'dist/ui/index.html');
cpSync('apps/ui/page.css', 'dist/ui/page.css');

// AT-057・AT-063・SR-2：配布物の点検（実名の一覧があれば照合する。配布の前は check-dist.ts が一覧を必須にする）
const names = forbiddenNames() ?? [];
const problems: Problem[] = [];
for (const file of globSync('dist/**/*')) {
  const info = statSync(file);
  if (!info.isFile()) continue;
  problems.push(...checkPath(file, info.size));
  if (/\.(js|cjs|html|css|json)$/.test(file)) problems.push(...checkText(file, readFileSync(file, 'utf8'), names));
}
report(problems);
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> };
const aiPackages = Object.keys(dependencies).filter((name) => /claude|codex|anthropic|openai/.test(name));
if (aiPackages.length > 0) throw new Error(`本体を連れてくるので、devDependencies に置いてください: ${aiPackages.join('、')}`);
