import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ErrorCode } from '#contracts/errors';
import { FakeAdapter } from '#providers/fake';
import { Harness } from '../support/harness.ts';
import { makeZip, skillMd } from '../support/zip-writer.ts';

const code = (expected: ErrorCode, reason?: string) => (error: { code?: string; params?: Record<string, string> }) =>
  error.code === expected && (reason === undefined || error.params?.['reason'] === reason);

/** Claude Code と Codex の代わりを2つ並べ、置き場を一時フォルダのホームにする */
function startWithHome(t: TestContext): Promise<Harness> {
  return Harness.start(t, { adapters: () => [new FakeAdapter('claude_code', 'Claude Code'), new FakeAdapter('codex', 'Codex')] });
}
const homeOf = (h: Harness) => join(h.root, 'home');
const placeOf = (h: Harness, provider: string, name: string) => join(homeOf(h), `.fake-${provider}`, 'skills', name);
const both = ['claude_code', 'codex'] as const;

function file(h: Harness, name: string, data: Buffer | string): string {
  const path = join(h.root, name);
  writeFileSync(path, data);
  return path;
}

test('AT-064 zip を選んで入れると、両方の AI の置き場に同じ中身が入り、更新・外すができる', async (t) => {
  const h = await startWithHome(t);
  const zip = file(h, 'coach.zip', makeZip([{ path: 'sales-coach/SKILL.md', data: skillMd('sales-coach') }, { path: 'sales-coach/references/a.md', data: '資料' }]));

  const { preview } = await h.client.call('skills.inspect', { path: zip });
  assert.deepEqual(preview.targets.map((x) => x.provider), [...both]);
  const [skill] = preview.skills;
  assert.equal(skill!.name, 'sales-coach');
  assert.equal(skill!.needsName, false);
  assert.equal(skill!.fileCount, 2);
  assert.deepEqual(skill!.conflicts.map((c) => c.state), ['none', 'none']);
  assert.ok(!existsSync(placeOf(h, 'codex', 'sales-coach')), '見るだけでは書かない');

  const { items } = await h.client.call('skills.install', { path: zip, items: [{ key: skill!.key, name: 'sales-coach' }], providers: [...both] });
  assert.deepEqual(items.map((i) => [i.name, i.providers]), [['sales-coach', [...both]]]);
  for (const provider of both) {
    assert.equal(readFileSync(join(placeOf(h, provider, 'sales-coach'), 'references', 'a.md'), 'utf8'), '資料');
  }

  // 新しい版で更新する
  const v2 = file(h, 'coach-v2.zip', makeZip([{ path: 'SKILL.md', data: skillMd('sales-coach', '新しい説明') }]));
  const again = await h.client.call('skills.inspect', { path: v2 });
  assert.deepEqual(again.preview.skills[0]!.conflicts.map((c) => c.state), ['ours', 'ours']);
  await h.client.call('skills.install', { path: v2, items: [{ key: '.', name: 'sales-coach' }], providers: [...both] });
  assert.match(readFileSync(join(placeOf(h, 'codex', 'sales-coach'), 'SKILL.md'), 'utf8'), /新しい説明/);
  assert.ok(!existsSync(join(placeOf(h, 'codex', 'sales-coach'), 'references')), '前の版のファイルは残さない');

  // 再起動しても記録が残る
  await h.restart();
  assert.equal((await h.client.call('skills.list', {})).items.length, 1);

  const removed = await h.client.call('skills.remove', { name: 'sales-coach' });
  assert.deepEqual(removed.items, []);
  for (const provider of both) assert.ok(!existsSync(placeOf(h, provider, 'sales-coach')));
});

test('AT-065 ChatGPT から書き出した形（name が instructions）は、名前を直してから入る', async (t) => {
  const h = await startWithHome(t);
  const plugin = JSON.stringify({ name: 'gpt-0000', extensions: { 'com.openai': { interface: { displayName: 'テストのコーチ' } } } });
  const exported = '---\ndescription: Default instructions for the plugin. Use this skill whenever\n  this plugin is invoked.\nname: instructions\n---\n\n# ロール\n';
  const zip = file(h, 'Exported Coach.zip', makeZip([
    { path: 'plugin.json', data: plugin },
    { path: 'skills/instructions/SKILL.md', data: exported },
    { path: 'skills/instructions/agents/openai.yaml', data: 'interface: {}' },
  ]));
  const { preview } = await h.client.call('skills.inspect', { path: zip });
  assert.equal(preview.exported, true);
  const [skill] = preview.skills;
  assert.equal(skill!.needsName, true);
  assert.equal(skill!.displayName, 'テストのコーチ');
  assert.equal(skill!.suggestedName, 'exported-coach');

  await assert.rejects(h.client.call('skills.install', { path: zip, items: [{ key: skill!.key, name: 'Bad Name' }], providers: ['codex'] }), code('ERR-160', 'bad_name'));
  await h.client.call('skills.install', { path: zip, items: [{ key: skill!.key, name: 'my-coach' }], providers: ['codex'] });
  const md = readFileSync(join(placeOf(h, 'codex', 'my-coach'), 'SKILL.md'), 'utf8');
  assert.match(md, /^---\ndescription: Default instructions for the plugin\. Use this skill whenever\n {2}this plugin is invoked\.\nname: my-coach\n---\n/);
  assert.ok(existsSync(join(placeOf(h, 'codex', 'my-coach'), 'agents', 'openai.yaml')));
  assert.ok(!existsSync(placeOf(h, 'claude_code', 'my-coach')), '選ばなかった AI には入れない');

  // 説明が決まり文句のときは、紹介文と話しかけ方の例から作り直す（AI がいつ使うか分かるように）
  const rich = JSON.stringify({ extensions: { 'com.openai': { interface: { displayName: 'コーチ', longDescription: '営業の悩みを一緒に考えます。', defaultPrompt: ['相談に乗って！', '壁打ちして！'] } } } });
  const zip2 = file(h, 'rich.zip', makeZip([{ path: 'plugin.json', data: rich }, { path: 'skills/instructions/SKILL.md', data: exported }]));
  const second = (await h.client.call('skills.inspect', { path: zip2 })).preview.skills[0]!;
  assert.equal(second.description, '営業の悩みを一緒に考えます。 「相談に乗って！」「壁打ちして！」と頼まれたときに使う。');
  await h.client.call('skills.install', { path: zip2, items: [{ key: second.key, name: 'sales-buddy' }], providers: ['codex'] });
  const md2 = readFileSync(join(placeOf(h, 'codex', 'sales-buddy'), 'SKILL.md'), 'utf8');
  assert.match(md2, /^---\ndescription: "営業の悩みを一緒に考えます。 「相談に乗って！」「壁打ちして！」と頼まれたときに使う。"\nname: sales-buddy\n---\n\n# ロール\n$/);
});

test('AT-065 危ない zip・形の違う SKILL.md は入らず、理由が分かる（SR-20）', async (t) => {
  const h = await startWithHome(t);
  const cases: [string, Buffer, string][] = [
    ['climb.zip', makeZip([{ path: 'SKILL.md', data: skillMd('a') }, { path: '../../evil.txt', data: 'x' }]), 'unsafe'],
    ['link.zip', makeZip([{ path: 'SKILL.md', data: skillMd('a') }, { path: 'ref', data: '/etc/passwd', link: true }]), 'unsafe'],
    ['big.zip', makeZip([{ path: 'SKILL.md', data: skillMd('a') }, { path: 'big.bin', data: Buffer.alloc(6 * 1024 * 1024) }]), 'too_large'],
    ['none.zip', makeZip([{ path: 'README.md', data: 'x' }]), 'no_skill'],
    ['broken.zip', Buffer.from('これは zip ではありません。'.repeat(3)), 'broken'],
  ];
  for (const [name, data, reason] of cases) {
    await assert.rejects(h.client.call('skills.inspect', { path: file(h, name, data) }), code('ERR-161', reason), name);
  }
  assert.ok(!existsSync(join(h.root, 'evil.txt')));
  await assert.rejects(h.client.call('skills.inspect', { path: join(h.root, 'nothing.zip') }), code('ERR-161', 'not_found'));

  const noDescription = file(h, 'nodesc.zip', makeZip([{ path: 'SKILL.md', data: '---\nname: lonely\n---\n本文' }]));
  const { preview } = await h.client.call('skills.inspect', { path: noDescription });
  assert.deepEqual(preview.skills[0]!.problems, ['no_description']);
  await assert.rejects(h.client.call('skills.install', { path: noDescription, items: [{ key: '.', name: 'lonely' }], providers: ['codex'] }), code('ERR-160', 'no_description'));

  // フォルダから入れるときも、リンクは断る
  const folder = join(h.root, 'folder-skill');
  mkdirSync(folder);
  writeFileSync(join(folder, 'SKILL.md'), skillMd('folder-skill'));
  try {
    symlinkSync(join(h.root, 'nothing'), join(folder, 'link'));
  } catch {
    // 開発者モードでない Windows はリンクを作れない（ほかのリンクの試験と同じく、この部分だけ確かめない）
    t.diagnostic('この PC ではリンクを作れないので、フォルダのリンクの確かめを省いた');
    return;
  }
  await assert.rejects(h.client.call('skills.inspect', { path: folder }), code('ERR-161', 'unsafe'));
});

test('AT-065 自分が入れていない同じ名前のフォルダは、上書きも削除もしない', async (t) => {
  const h = await startWithHome(t);
  const mine = placeOf(h, 'claude_code', 'helper');
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, 'SKILL.md'), '本人が自分で置いたもの');
  const zip = file(h, 'helper.zip', makeZip([{ path: 'SKILL.md', data: skillMd('helper') }]));

  const { preview } = await h.client.call('skills.inspect', { path: zip });
  assert.deepEqual(preview.skills[0]!.conflicts, [{ provider: 'claude_code', state: 'foreign' }, { provider: 'codex', state: 'none' }]);
  await assert.rejects(h.client.call('skills.install', { path: zip, items: [{ key: '.', name: 'helper' }], providers: [...both] }), code('ERR-162'));
  assert.equal(readFileSync(join(mine, 'SKILL.md'), 'utf8'), '本人が自分で置いたもの');
  assert.ok(!existsSync(placeOf(h, 'codex', 'helper')), 'ぶつかったら、ほかの AI にも入れない');

  // 入れたあとに本人が直したものは、更新も外すもしない
  await h.client.call('skills.install', { path: zip, items: [{ key: '.', name: 'other' }], providers: ['codex'] });
  writeFileSync(join(placeOf(h, 'codex', 'other'), 'SKILL.md'), skillMd('other', '本人が直した'));
  await assert.rejects(h.client.call('skills.remove', { name: 'other' }), code('ERR-163'));
  await assert.rejects(h.client.call('skills.install', { path: zip, items: [{ key: '.', name: 'other' }], providers: ['codex'] }), code('ERR-163'));
  assert.match(readFileSync(join(placeOf(h, 'codex', 'other'), 'SKILL.md'), 'utf8'), /本人が直した/);
});
