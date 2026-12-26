/** 配布の道具（FR-1、D-19、AT-032・057・063）：asar の読み取り、配布物の点検、SHA-512 と latest.json */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readAsar, writeAsar } from '../../scripts/asar.ts';
import { checkPath, checkProductName, checkText, namesToCheck } from '../../scripts/dist-checks.ts';
import { buildManifest, targetOf } from '../../scripts/release-manifest.ts';

test('asar を作って読み直すと、同じ名前と中身が出る', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shishoai-asar-'));
  try {
    const file = join(dir, 'app.asar');
    writeFileSync(file, writeAsar({ 'package.json': '{"name":"x"}', 'dist/ui/main.js': 'console.log("ふだん")' }));
    const files = readAsar(file);
    assert.deepEqual(files.map((f) => f.path).sort(), ['dist/ui/main.js', 'package.json']);
    assert.equal(files.find((f) => f.path === 'dist/ui/main.js')!.read().toString(), 'console.log("ふだん")');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('外したキャラの言葉・一覧の実名・鍵らしい文字を見つける。実名そのものは知らせに出さない', () => {
  const names = ['架空太郎'];
  assert.deepEqual(checkText('a.js', 'ふつうの文', names), []);
  assert.equal(checkText('a.js', '壁打ちの相手', names).length, 1);
  const found = checkText('a.js', 'こんにちは架空太郎さん', names);
  assert.equal(found.length, 1);
  assert.ok(!found[0]!.why.includes('架空太郎'));
  assert.equal(checkText('a.js', `key=sk-ant-${'a'.repeat(30)}`, names).length, 1);
  assert.equal(checkText('a.js', '-----BEGIN PRIVATE KEY-----', names).length, 1);
});

test('実名の一覧は、渡したときだけ照合する。渡したつもりで読めない一覧は止める（AT-063、D-61）', (t) => {
  const keys = ['SHISHOAI_FORBIDDEN_NAMES', 'SHISHOAI_FORBIDDEN_NAMES_FILE'] as const;
  const before = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, i) => (before[i] === undefined ? delete process.env[key] : (process.env[key] = before[i]))));
  const warn = t.mock.method(console, 'warn', () => {});
  const set = (inline?: string, file?: string) => [inline, file].forEach((value, i) => (value === undefined ? delete process.env[keys[i]!] : (process.env[keys[i]!] = value)));

  set();
  assert.deepEqual(namesToCheck(), []);
  set(''); // Actions の Secret が無いとき
  assert.deepEqual(namesToCheck(), []);
  assert.equal(warn.mock.callCount(), 2);
  // 実名の照合を飛ばしても、鍵の点検は続く
  assert.equal(checkText('a.js', `key=sk-ant-${'a'.repeat(30)}`, namesToCheck()).length, 1);
  set('架空太郎\n架空花子\n');
  assert.deepEqual(namesToCheck(), ['架空太郎', '架空花子']);
  set(undefined, join(tmpdir(), 'shishoai-no-such-file.txt'));
  assert.throws(() => namesToCheck(), /読めません/);
});

test('AI の会社のパッケージ・本体・大きすぎるファイルを入れない（AT-057）', () => {
  assert.equal(checkPath('node_modules/@anthropic-ai/claude-agent-sdk/cli.js', 10).length, 1);
  assert.equal(checkPath(String.raw`node_modules\@openai\codex\bin\codex.exe`, 10).length >= 1, true);
  assert.equal(checkPath('bin/claude', 10).length, 1);
  assert.equal(checkPath('dist/runtime/main.js', 30_000_000).length, 1);
  assert.deepEqual(checkPath('node_modules/node-pty/prebuilds/win32-x64/pty.node', 300_000), []);
});

test('製品名・ID に他社の名称を使わない（AT-032）', () => {
  assert.deepEqual(checkProductName('productName', 'SHISHOAI'), []);
  assert.deepEqual(checkProductName('appId', 'com.reit-platform.shishoai'), []);
  for (const bad of ['Claude Desk', 'codex-helper', 'OpenAI Studio', 'T3 Chat']) assert.equal(checkProductName('productName', bad).length, 1, bad);
});

test('配布物の名前から OS・CPU を決め、SHA-512 と latest.json を作る。版の違うファイルや長すぎる変更点は止める', async () => {
  assert.equal(targetOf('SHISHOAI-1.2.0-arm64.dmg'), 'mac-arm64');
  assert.equal(targetOf('SHISHOAI-1.2.0-beta.1-x64.dmg'), 'mac-x64');
  assert.equal(targetOf('SHISHOAI-Setup-1.2.0.exe'), 'windows-x64');
  assert.equal(targetOf('SHISHOAI-Setup-1.2.0.exe.blockmap'), null);

  const dir = mkdtempSync(join(tmpdir(), 'shishoai-release-'));
  try {
    writeFileSync(join(dir, 'SHISHOAI-1.2.0-arm64.dmg'), 'mac');
    writeFileSync(join(dir, 'SHISHOAI-Setup-1.2.0.exe'), 'win');
    writeFileSync(join(dir, 'builder-debug.yml'), 'x');
    const { info, sums } = await buildManifest(dir, { version: '1.2.0', channel: 'beta', notes: ['速くなりました'] });
    const hash = createHash('sha512').update('win').digest('hex');
    assert.deepEqual(info.files?.['windows-x64'], { name: 'SHISHOAI-Setup-1.2.0.exe', sha512: hash });
    assert.equal(info.files?.['mac-x64'], undefined);
    assert.match(info.downloadPage, /\?channel=beta$/);
    assert.ok(sums.split('\n').includes(`${hash}  SHISHOAI-Setup-1.2.0.exe`));

    await assert.rejects(buildManifest(dir, { version: '1.3.0', channel: 'stable', notes: [] }), /版が package.json と違います/);
    await assert.rejects(buildManifest(dir, { version: '1.2.0', channel: 'stable', notes: ['あ'.repeat(81)] }), /latest.json の形が違います/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Electron の起動時の口：閉じるべき口が開いていれば知らせる', async () => {
  const { checkFuses } = await import('../../scripts/dist-checks.ts');
  const wire = (fuses: string) => Buffer.concat([Buffer.from('xxxxdL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'), Buffer.from([1, fuses.length]), Buffer.from(fuses), Buffer.from('yyyy')]);
  assert.deepEqual(checkFuses('app', wire('11001100')), []);
  const open = checkFuses('app', wire('11011100'));
  assert.equal(open.length, 1);
  assert.match(open[0]!.why, /--inspect/);
  assert.equal(checkFuses('app', Buffer.from('no fuses')).length, 1);
});
