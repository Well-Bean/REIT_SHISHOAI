/**
 * 配布物に入る部品の一覧（SBOM、CycloneDX 1.5）を作る。
 * npm sbom（本番の依存）に、esbuild が束ねた中に入れたパッケージ（scripts/build.ts が .cache に書き残す）を足す。
 * 使い方：npm run sbom（先に npm run build）。出力：release/sbom.cdx.json
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

interface Component {
  'bom-ref': string;
  type: string;
  name: string;
  version: string;
  purl?: string;
  licenses?: { license: { id?: string; name?: string } }[];
  properties?: { name: string; value: string }[];
}
interface Bom {
  components: Component[];
  [key: string]: unknown;
}

const npm = process.env['npm_execpath'];
if (!npm) throw new Error('npm run sbom で動かしてください');
const bom = JSON.parse(execFileSync(process.execPath, [npm, 'sbom', '--sbom-format', 'cyclonedx', '--omit', 'dev'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) as Bom;

if (!existsSync('.cache/bundled-packages.json')) throw new Error('先に npm run build を動かしてください');
const bundled = JSON.parse(readFileSync('.cache/bundled-packages.json', 'utf8')) as string[];
const known = new Set(bom.components.map((c) => c.name));
for (const name of bundled) {
  if (known.has(name)) continue;
  const pkg = JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')) as { version: string; license?: string };
  const license = pkg.license ?? 'UNKNOWN';
  const purlName = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  bom.components.push({
    'bom-ref': `${name}@${pkg.version}`,
    type: 'library',
    name,
    version: pkg.version,
    purl: `pkg:npm/${purlName}@${pkg.version}`,
    // SPDX の ID でないもの（「SEE LICENSE IN …」など）は名前として残す
    licenses: [{ license: /^[\w.+-]+$/.test(license) ? { id: license } : { name: license } }],
    properties: [{ name: 'shishoai:included', value: 'bundled' }],
  });
}
mkdirSync('release', { recursive: true });
writeFileSync('release/sbom.cdx.json', `${JSON.stringify(bom, null, 2)}\n`);
for (const c of bom.components) {
  const license = c.licenses?.map((l) => l.license.id ?? l.license.name).join(' ') ?? '?';
  console.log(`${c.name}@${c.version}  ${license}`);
}
