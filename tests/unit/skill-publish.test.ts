/**
 * 運営が配る Skills の署名（D-54、SR-21、AT-073）。zip の作り・鍵と控え・配る前の確かめ・署名。
 */
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AppError } from '#contracts/errors';
import { SKILL_LIMITS } from '#core/skill-format';
import { MemorySecretStore } from '#runtime/secret-store';
import { readPack } from '#runtime/skill-pack';
import { createSigningKey, OPERATOR_SECRETS, packSkill, prepareSkill, restoreSigningKey, screenSkill, signSkill } from '#runtime/skill-publish';
import { readZip, writeZip } from '#runtime/zip';
import { skillMd } from '../support/zip-writer.ts';

const PASSWORD = 'correct horse battery';

function skillFolder(t: TestContext, name: string, body = '# 手順\n\n丁寧に書く。\n', extra: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, name);
  mkdirSync(join(folder, 'references'), { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), skillMd(name, `${name} を使うときの作法`, body));
  writeFileSync(join(folder, 'references', 'guide.md'), '# 参考\n');
  for (const [path, text] of Object.entries(extra)) writeFileSync(join(folder, path), text);
  return folder;
}

test('zip は同じ中身ならいつも同じバイト列で、読み戻すと同じファイルになる', () => {
  const files = [
    { path: 'b/two.md', data: Buffer.from('二') },
    { path: 'a/SKILL.md', data: Buffer.from('一') },
  ];
  const first = writeZip(files);
  assert.deepEqual(writeZip([...files].reverse()), first);
  assert.deepEqual(
    readZip(first, SKILL_LIMITS).map((e) => [e.path, e.data.toString()]),
    [
      ['a/SKILL.md', '一'],
      ['b/two.md', '二'],
    ],
  );
  assert.throws(() => writeZip([{ path: '../x', data: Buffer.from('') }]));
});

test('Skills のフォルダを、<名前>/SKILL.md の形の zip にする。取り込みと同じ読み方で1つの Skills として読める', (t) => {
  const folder = skillFolder(t, 'weekly-report');
  const packed = packSkill(folder);
  assert.equal(packed.name, 'weekly-report');
  assert.deepEqual(packSkill(folder).data, packed.data);
  const file = join(folder, '..', 'out.zip');
  writeFileSync(file, packed.data);
  const pack = readPack(file);
  assert.equal(pack.skills.length, 1);
  assert.equal(pack.skills[0]!.name, 'weekly-report');
  assert.deepEqual(pack.skills[0]!.files.map((f) => f.path).sort(), ['SKILL.md', 'references/guide.md']);
});

test('鍵の組を作ると、パスワードで包んだ控えから同じ鍵に戻せる。パスワードが違えば ERR-167', () => {
  const key = createSigningKey(PASSWORD);
  assert.match(key.backup, /-----BEGIN ENCRYPTED PRIVATE KEY-----/);
  assert.equal(key.backup.includes(key.privateKey), false);
  assert.deepEqual(restoreSigningKey(key.backup, PASSWORD), { publicKey: key.publicKey, privateKey: key.privateKey });
  assert.throws(() => restoreSigningKey(key.backup, 'wrong password!!'), (e) => AppError.from(e).code === 'ERR-167');
  assert.throws(() => restoreSigningKey('not a key', PASSWORD), (e) => AppError.from(e).code === 'ERR-167');
  assert.throws(() => createSigningKey('short'), (e) => AppError.from(e).code === 'ERR-003');
});

test('配る前の確かめ：秘密らしい文字列・実名・メール・電話番号を見つけ、場所と種類だけを返す。例の宛先は数えない', () => {
  const file = (path: string, text: string) => ({ path, data: Buffer.from(text) });
  const findings = screenSkill(
    [
      file('SKILL.md', '問い合わせは support@example.com へ。'),
      file('a.md', 'API キー: sk-abcdefghijklmnopqrstuvwxyz123456'),
      file('b.md', '山田花子さんに聞く'),
      file('c.md', '連絡先 taro@gmail.com'),
      file('d.md', '電話 03-1234-5678'),
      file('e.md', '版は 2026-12-12、手順 1-2-3'),
    ],
    ['山田花子', ' '],
  );
  assert.deepEqual(findings, [
    { path: 'a.md', kind: 'secret' },
    { path: 'b.md', kind: 'name' },
    { path: 'c.md', kind: 'email' },
    { path: 'd.md', kind: 'phone' },
  ]);
  assert.equal(JSON.stringify(findings).includes('山田'), false);
});

test('署名まで：鍵が無ければ ERR-166。確かめで見つかれば署名せず ERR-168（実名は出さない）。通れば公開鍵で確かめられる署名が付く', (t) => {
  const secrets = new MemorySecretStore();
  const clean = skillFolder(t, 'clean-skill');
  assert.throws(() => prepareSkill({ path: clean, audience: 'all', release: '1' }, secrets), (e) => AppError.from(e).code === 'ERR-166');

  const key = createSigningKey(PASSWORD);
  secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
  secrets.set(OPERATOR_SECRETS.names, '山田花子\n');
  const named = skillFolder(t, 'named-skill', '山田花子の口ぐせ\n');
  assert.throws(
    () => prepareSkill({ path: named, audience: 'all', release: '1' }, secrets),
    (e) => {
      const error = AppError.from(e);
      return error.code === 'ERR-168' && error.params?.['場所'] === 'SKILL.md（name）' && !JSON.stringify(error).includes('山田');
    },
  );

  const { body, packed } = prepareSkill({ path: clean, audience: 'sodateai', release: '2026.12.12' }, secrets);
  assert.equal(body.audience, 'sodateai');
  const data = Buffer.from(body.data, 'base64');
  assert.deepEqual(data, packed.data);
  const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
  assert.equal(verify(null, data, publicKey, Buffer.from(body.signature, 'base64')), true);
  assert.deepEqual(signSkill(data, key), { sha512: body.sha512, signature: body.signature });
});

test('SODATEAI の作業環境の zip は、バイト列を変えずに署名して配る。道具の組の印が要り、プログラム・形の違うものは止める（D-63、SODATEAI D92）', (t) => {
  const secrets = new MemorySecretStore();
  const key = createSigningKey(PASSWORD);
  secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
  const root = mkdtempSync(join(tmpdir(), 'shishoai-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file: string, entries: { path: string; data: string }[]) => {
    const path = join(root, file);
    writeFileSync(path, writeZip(entries.map((e) => ({ path: e.path, data: Buffer.from(e.data) }))));
    return path;
  };
  const agent = put('doc-reviewer-1.0.0.zip', [{ path: 'SKILL.md', data: skillMd('doc-reviewer', '資料を見直す') }, { path: 'references/a.md', data: 'x' }]);
  const preset = put('lecture-docs-1.2.0.zip', [{ path: 'preset.json', data: JSON.stringify({ name: '講座', purpose: '資料', provider: null, reasoningEffort: 'medium', useWorktree: false, rulesTemplate: '# r', example: null }) }]);
  const input = (path: string) => ({ path, audience: 'sodateai' as const, release: '1', toolSetPackage: 'PKG1', environment: true });
  for (const path of [agent, preset]) {
    const { body, packed } = prepareSkill(input(path), secrets);
    assert.deepEqual(Buffer.from(body.data, 'base64'), readFileSync(path), 'バイト列はそのまま（SODATEAI のチェックサムと合う）');
    assert.equal(body.toolSetPackage, 'PKG1');
    assert.equal(packed.name, path === agent ? 'doc-reviewer' : 'lecture-docs');
  }
  const bad = (path: string, code: string) => assert.throws(() => prepareSkill(input(path), secrets), (e) => AppError.from(e).code === code);
  bad(put('tool-1.0.0.zip', [{ path: 'SKILL.md', data: skillMd('tool', 'x') }, { path: 'run.ps1', data: 'x' }]), 'ERR-161');
  bad(put('other-1.0.0.zip', [{ path: 'SKILL.md', data: skillMd('doc-reviewer', 'x') }]), 'ERR-160');
  bad(put('odd-1.0.0.zip', [{ path: 'preset.json', data: '{"name":"x","permissionMode":"auto"}' }]), 'ERR-161');
  bad(put('both-1.0.0.zip', [{ path: 'SKILL.md', data: skillMd('both', 'x') }, { path: 'preset.json', data: '{}' }]), 'ERR-161');
  bad(put('noversion.zip', [{ path: 'SKILL.md', data: skillMd('noversion', 'x') }]), 'ERR-161');
  assert.throws(() => prepareSkill({ ...input(agent), toolSetPackage: null }, secrets), (e) => AppError.from(e).code === 'ERR-002');
});
