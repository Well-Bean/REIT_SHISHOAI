/** プロジェクト・プリセット・ルール（AT-051〜053・055） */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Database } from '#runtime/database';
import { Store } from '#runtime/store';
import { Harness } from '../support/harness.ts';

const code = (expected: string) => (e: unknown) => (e as { code: string }).code === expected;

test('プリセットは5種類と空。どれも「確認してから実行」で始まる（AT-051・055）', async (t) => {
  const h = await Harness.start(t);
  const { items } = await h.client.call('presets.list', {});
  assert.deepEqual(items.map((p) => p.id), ['PS-1', 'PS-2', 'PS-3', 'PS-4', 'PS-5', 'PS-0']);
  for (const preset of items) {
    const folderPath = join(h.root, preset.id);
    mkdirSync(folderPath);
    const { project } = await h.client.call('project.create', { presetId: preset.id, folderPath, name: preset.name });
    assert.equal(project.permissionMode, 'ask');
    assert.equal(project.defaultModel, null);
    assert.equal(project.reasoningEffort, preset.reasoningEffort);
    assert.equal(project.useWorktree, preset.useWorktree);
    assert.equal(existsSync(join(folderPath, 'AGENTS.md')), preset.id !== 'PS-0');
    if (preset.rulesTemplate) assert.equal(readFileSync(join(folderPath, 'AGENTS.md'), 'utf8'), preset.rulesTemplate);
  }
});

test('既にある AGENTS.md は上書きしない（AT-052）', async (t) => {
  const h = await Harness.start(t);
  writeFileSync(join(h.folder, 'AGENTS.md'), '前からのルール');
  await h.client.call('project.create', { presetId: 'PS-1', folderPath: h.folder, name: 'a' });
  assert.equal(readFileSync(join(h.folder, 'AGENTS.md'), 'utf8'), '前からのルール');
});

test('設定を変えられる。古い版からの変更と、使われているフォルダは断る', async (t) => {
  const h = await Harness.start(t);
  const other = join(h.root, 'other');
  mkdirSync(other);
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  await h.client.call('project.create', { presetId: 'PS-0', folderPath: other, name: 'b' });
  const base = { projectId: project.id, version: project.version };
  const { project: next } = await h.client.call('project.update', { ...base, name: '新しい名前', defaultModel: 'model-b', reasoningEffort: 'high', ignorePatterns: ['*.key'] });
  assert.deepEqual([next.name, next.defaultModel, next.reasoningEffort, next.ignorePatterns, next.version], ['新しい名前', 'model-b', 'high', ['*.key'], 2]);
  await assert.rejects(h.client.call('project.update', { ...base, name: 'x' }), code('ERR-007'));
  await assert.rejects(h.client.call('project.update', { ...base, version: 2, folderPath: other }), code('ERR-118'));
  const { project: cleared } = await h.client.call('project.update', { ...base, version: 2, defaultModel: '' });
  assert.equal(cleared.defaultModel, null);
});

test('消しても、フォルダとルールは残る。進行中の会話があれば消さない（AT-051）', async (t) => {
  const h = await Harness.start(t);
  const { project } = await h.client.call('project.create', { presetId: 'PS-2', folderPath: h.folder, name: 'a' });
  const thread = await h.addThread(project.id);
  await h.client.call('thread.send', { threadId: thread.id, text: '長い処理' });
  const target = { projectId: project.id, version: project.version };
  await assert.rejects(h.client.call('project.delete', target), code('ERR-008'));
  await assert.rejects(h.client.call('thread.delete', { threadId: thread.id }), code('ERR-008'));
  await h.client.call('thread.stop', { threadId: thread.id });
  await h.client.call('project.delete', target);
  assert.ok(existsSync(join(h.folder, 'AGENTS.md')));
  assert.equal((await h.client.call('project.list', {})).items.length, 0);
  await assert.rejects(h.client.call('thread.open', { threadId: thread.id }), code('ERR-006'));
});

test('ルールを保存する。外で変わっていたら断り、改行の形は変えない（AT-052）', async (t) => {
  const h = await Harness.start(t);
  const file = join(h.folder, 'AGENTS.md');
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  const projectId = project.id;
  const empty = await h.client.call('rules.read', { projectId });
  assert.deepEqual(empty, { body: '', etag: '', claudeLinked: true });
  const { etag } = await h.client.call('rules.save', { projectId, body: '1行目\n', etag: '' });
  assert.equal(readFileSync(file, 'utf8'), '1行目\n');
  writeFileSync(file, '外で\r\n変えた\r\n');
  await assert.rejects(h.client.call('rules.save', { projectId, body: 'x', etag }), code('ERR-119'));
  const now = await h.client.call('rules.read', { projectId });
  assert.equal(now.body, '外で\n変えた\n');
  await h.client.call('rules.save', { projectId, body: '外で\n直した\n', etag: now.etag });
  assert.equal(readFileSync(file, 'utf8'), '外で\r\n直した\r\n');
});

test('文字の形が違うファイルは、壊さないように開かない', async (t) => {
  const h = await Harness.start(t);
  writeFileSync(join(h.folder, 'AGENTS.md'), Buffer.from([0x83, 0x8b, 0x81, 0x5b, 0x83, 0x8b]));
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  await assert.rejects(h.client.call('rules.read', { projectId: project.id }), code('ERR-126'));
});

test('秘密らしい文字列があると保存しない（AT-053）', async (t) => {
  const h = await Harness.start(t);
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  const save = (body: string) => h.client.call('rules.save', { projectId: project.id, body, etag: '' });
  for (const body of ['sk-ant-' + 'a1'.repeat(20), 'パスワード：hunter2024', 'API_KEY=abc123def456', 'ghp_' + 'a1'.repeat(18), '-----BEGIN RSA PRIVATE KEY-----']) {
    await assert.rejects(save(body), code('ERR-110'), body);
  }
  assert.equal(existsSync(join(h.folder, 'AGENTS.md')), false);
  await save('パスワードや API キーは書かない。API_KEY=process.env.API_KEY の形で読む。\n');
});

test('CLAUDE.md には、頼んだときだけ1行を足す（AT-053）', async (t) => {
  const h = await Harness.start(t);
  const file = join(h.folder, 'CLAUDE.md');
  writeFileSync(file, '# 元の決まり');
  const { project } = await h.client.call('project.create', { presetId: 'PS-1', folderPath: h.folder, name: 'a' });
  const projectId = project.id;
  assert.equal((await h.client.call('rules.read', { projectId })).claudeLinked, false);
  assert.equal(readFileSync(file, 'utf8'), '# 元の決まり');
  await h.client.call('rules.linkClaudeMd', { projectId });
  await h.client.call('rules.linkClaudeMd', { projectId });
  assert.equal(readFileSync(file, 'utf8'), '# 元の決まり\n@AGENTS.md\n');
  assert.equal((await h.client.call('rules.read', { projectId })).claudeLinked, true);
});

test('作業空間の画面から頼まれた会話（FR-33）は、プロジェクトが「任せる」でも確認してから実行で始まる', async (t) => {
  const h = await Harness.start(t);
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  await h.client.call('project.update', { projectId: project.id, version: project.version, permissionMode: 'auto' });
  const { thread: fromService } = await h.client.call('thread.create', { projectId: project.id, fromService: true });
  const { thread: plain } = await h.client.call('thread.create', { projectId: project.id });
  assert.equal(fromService.permissionMode, 'ask');
  assert.equal(plain.permissionMode, 'auto');
});

test('SODATEAI の道具の組から入れたひな形は、運営のプリセットの下に出て、作ったプロジェクトは「確認してから実行」で始まる（AT-080、D-63②、SR-18）', async (t) => {
  const h = await Harness.start(t);
  const db = new Database(h.dbFile);
  const id = new Store(db).saveServicePreset({
    name: 'lecture-docs', service: 'sodateai', toolSet: '資料づくり', release: '2', contentHash: 'a'.repeat(128),
    preset: { name: '講座の資料づくり', purpose: '講座のスライドを作る', provider: 'codex', reasoningEffort: 'high', useWorktree: false, rulesTemplate: '# ルール\n', example: '目次から構成を出して' },
  });
  db.close();
  const { items } = await h.client.call('presets.list', {});
  assert.deepEqual(items.map((p) => p.id), ['PS-1', 'PS-2', 'PS-3', 'PS-4', 'PS-5', 'PS-0', id]);
  assert.deepEqual(items.at(-1)!.source, { service: 'sodateai', toolSet: '資料づくり' });
  const { project } = await h.client.call('project.create', { presetId: id, folderPath: h.folder, name: 'a' });
  assert.equal(project.permissionMode, 'ask');
  assert.equal(project.defaultProvider, 'codex');
  assert.equal(project.reasoningEffort, 'high');
  assert.equal(project.presetId, id);
  assert.equal(readFileSync(join(h.folder, 'AGENTS.md'), 'utf8'), '# ルール\n');
  // 知らない ID は作らない
  await assert.rejects(h.client.call('project.create', { presetId: 'SV-01J00000000000000000000000', folderPath: join(h.root, 'x'), name: 'b' }), code('ERR-006'));
});
