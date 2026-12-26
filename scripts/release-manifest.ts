/**
 * 配布物の SHA-512 を数え、ダウンロードページと版の案内が読む latest.json と SHA512SUMS.txt を作る（D-19、FR-1）。
 * 使い方：node scripts/release-manifest.ts <配布物のフォルダ> --channel stable --note "変更点" [--note …] [--min 0.1.0]
 * 出力：<フォルダ>/latest.json、<フォルダ>/SHA512SUMS.txt
 */
import { createHash } from 'node:crypto';
import { createReadStream, globSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import type { FieldIssue } from '../packages/contracts/src/schema.ts';
import { CHANNELS, ENDPOINTS, releaseInfo, type DownloadTarget, type ReleaseInfo } from '../packages/contracts/src/service.ts';

/** 配布物の名前から、どの OS・CPU 向けかを決める（electron-builder.yml の artifactName と揃える） */
export function targetOf(name: string): DownloadTarget | null {
  if (/^SHISHOAI-[\d.]+(-[\w.]+)?-arm64\.dmg$/.test(name)) return 'mac-arm64';
  if (/^SHISHOAI-[\d.]+(-[\w.]+)?-x64\.dmg$/.test(name)) return 'mac-x64';
  if (/^SHISHOAI-Setup-[\d.]+(-[\w.]+)?\.exe$/.test(name)) return 'windows-x64';
  return null;
}

export async function sha512(file: string): Promise<string> {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function buildManifest(dir: string, options: { version: string; channel: string; notes: string[]; minSupported?: string }) {
  const files: Partial<Record<DownloadTarget, { name: string; sha512: string }>> = {};
  const lines: string[] = [];
  for (const path of globSync(join(dir, '*').replaceAll('\\', '/')).sort()) {
    const name = basename(path);
    const target = targetOf(name);
    if (!target) continue;
    if (!name.includes(options.version)) throw new Error(`版が package.json と違います: ${name}`);
    const sum = await sha512(path);
    files[target] = { name, sha512: sum };
    lines.push(`${sum}  ${name}`);
  }
  if (lines.length === 0) throw new Error(`${dir} に配布物がありません`);
  const page = options.channel === 'beta' ? `${ENDPOINTS.site}/?channel=beta` : `${ENDPOINTS.site}/`;
  const issues: FieldIssue[] = [];
  const info: ReleaseInfo = releaseInfo.parse(
    { version: options.version, notes: options.notes, downloadPage: page, ...(options.minSupported ? { minSupported: options.minSupported } : {}), files },
    '',
    issues,
  );
  // アプリとサービスが読めない形は出さない（変更点は3つまで・1つ80字まで）
  if (issues.length > 0) throw new Error(`latest.json の形が違います: ${issues.map((i) => `${i.field} ${i.code}`).join('、')}`);
  return { info, sums: `${lines.join('\n')}\n` };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { channel: { type: 'string', default: 'stable' }, note: { type: 'string', multiple: true, default: [] }, min: { type: 'string' } },
  });
  const dir = positionals[0] ?? 'release';
  if (!(CHANNELS as readonly string[]).includes(values.channel)) throw new Error(`系統は ${CHANNELS.join('・')} のどれかです`);
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const { info, sums } = await buildManifest(dir, { version, channel: values.channel, notes: values.note, ...(values.min ? { minSupported: values.min } : {}) });
  writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(info, null, 2)}\n`);
  writeFileSync(join(dir, 'SHA512SUMS.txt'), sums);
  console.log(sums.trimEnd());
}
