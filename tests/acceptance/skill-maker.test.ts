/**
 * ししょーAIスキルつく～る（FR-58、AT-067、SC-20）と、Phase 2 の開け閉め（D-56、AT-072）。
 * 3つの問いに答えると下書きができ、形の検証を通ったものだけが保存でき、FR-56 と同じ仕組みで両方の AI に入る。
 * API キーらしい文字列があると保存の前に知らせる。
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FakeAdapter } from '#providers/fake';
import { checkDraft, extractSkillMd } from '#runtime/skill-maker';
import { Harness } from '../support/harness.ts';

const both = ['claude_code', 'codex'] as const;
const placeOf = (h: Harness, provider: string, name: string) => join(h.root, 'home', `.fake-${provider}`, 'skills', name);

function start(t: TestContext, openPhase2 = true): Promise<Harness> {
  return Harness.start(t, { openPhase2, adapters: () => [new FakeAdapter('claude_code', 'Claude Code'), new FakeAdapter('codex', 'Codex')] });
}

const good = (body = '# 手順\n\n1. 見出しを付ける\n') => `---\nname: weekly-report\ndescription: 週の報告を作る。金曜の夕方に使う。\n---\n\n${body}`;

test('Phase 2 を開けていなければ、スキルつく～るは呼べない（AT-072）', async (t) => {
  const h = await start(t, false);
  await assert.rejects(h.client.call('skills.draft', { task: '週の報告', when: '金曜' }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('skills.keepDraft', { text: good() }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('skills.getDraft', {}), { code: 'ERR-005' });
  await assert.rejects(h.client.call('skills.tryDraft', { text: good(), prompt: 'やって' }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('skills.saveDraft', { text: good(), providers: [...both] }), { code: 'ERR-005' });
});

test('AT-067 3つの問いに答えると下書きができ、通ったものだけが両方の AI に入る', async (t) => {
  const h = await start(t);
  const { draft } = await h.client.call('skills.draft', { task: '週の報告を作る', when: '金曜の夕方', rules: '敬語で書く' });
  assert.equal(draft.name, 'my-helper');
  assert.match(draft.description, /週の報告を作る/);
  assert.deepEqual(draft.problems, []);
  assert.deepEqual(draft.warnings, []);
  assert.ok(!existsSync(placeOf(h, 'codex', 'my-helper')), '下書きだけではどこにも入れない');
  // AI には空のフォルダで頼み、作業フォルダは使わない
  assert.deepEqual(readdirSync(join(h.root, 'data', 'skill-maker')), []);

  // 形が通らない下書きは保存できない
  const bad = draft.text.replace('name: my-helper', 'name: My Helper');
  assert.ok((await h.client.call('skills.keepDraft', { text: bad })).draft.problems.length > 0);
  await assert.rejects(h.client.call('skills.saveDraft', { text: bad, providers: [...both] }), { code: 'ERR-002' });
  assert.ok(!existsSync(placeOf(h, 'codex', 'My Helper')));

  // 書きかけは再起動しても残る（DM-23）
  await h.restart();
  const kept = (await h.client.call('skills.getDraft', {})).kept!;
  assert.deepEqual([kept.task, kept.when, kept.rules, kept.draft.text, kept.triedAt], ['週の報告を作る', '金曜の夕方', '敬語で書く', bad, null]);
  await h.client.call('skills.keepDraft', { text: draft.text });

  // 試す：AI がどう答えるかを見るだけ
  const { answer } = await h.client.call('skills.tryDraft', { text: draft.text, prompt: '今週の報告をお願い' });
  assert.ok(answer.length > 0);
  assert.ok(!existsSync(placeOf(h, 'codex', 'my-helper')));
  assert.ok((await h.client.call('skills.getDraft', {})).kept!.triedAt);

  // 保存すると FR-56 と同じ仕組みで両方に入り、出どころは「つくった」
  const { items } = await h.client.call('skills.saveDraft', { text: draft.text, providers: [...both] });
  assert.deepEqual(items.map((i) => [i.name, i.providers]), [['my-helper', [...both]]]);
  for (const provider of both) assert.equal(readFileSync(join(placeOf(h, provider, 'my-helper'), 'SKILL.md'), 'utf8'), draft.text);
  const listed = (await h.client.call('skills.list', {})).items;
  assert.deepEqual(listed.map((i) => [i.name, i.source]), [['my-helper', 'maker']]);
  assert.equal((await h.client.call('skills.getDraft', {})).kept, null, '保存したら書きかけは消える');

  // 外すのも FR-56 と同じ
  await h.client.call('skills.remove', { name: 'my-helper' });
  for (const provider of both) assert.ok(!existsSync(placeOf(h, provider, 'my-helper')));
});

test('AT-067 API キーらしい文字列や連絡先があると、保存の前に知らせ、確かめたときだけ保存する', async (t) => {
  const h = await start(t);
  const secret = good(`# 手順\n\n鍵は sk-${'a'.repeat(40)} を使う\n`);
  const { draft } = await h.client.call('skills.keepDraft', { text: secret });
  assert.deepEqual(draft.problems, []);
  assert.deepEqual(draft.warnings, ['secret']);
  await assert.rejects(h.client.call('skills.saveDraft', { text: secret, providers: ['codex'] }), { code: 'ERR-008' });
  assert.ok(!existsSync(placeOf(h, 'codex', 'weekly-report')));
  await h.client.call('skills.saveDraft', { text: secret, providers: ['codex'], confirmWarnings: true });
  assert.ok(existsSync(placeOf(h, 'codex', 'weekly-report')));

  // 書きかけは本人が消せる
  await h.client.call('skills.keepDraft', { text: secret });
  assert.ok((await h.client.call('skills.getDraft', {})).kept);
  await h.client.call('skills.discardDraft', {});
  assert.equal((await h.client.call('skills.getDraft', {})).kept, null);

  assert.deepEqual(checkDraft(good('連絡は taro@example.com まで\n')).warnings, ['personal']);
  assert.deepEqual(checkDraft(good('電話 090-1234-5678\n')).warnings, ['personal']);
  assert.deepEqual(checkDraft(good('パスワード: hunter2\n')).warnings, ['secret']);
  assert.deepEqual(checkDraft(good()).warnings, []);
});

test('下書きの形の確かめ：front matter が無い・大きすぎるものは通らない。AI の返事の囲みは外す', () => {
  assert.ok(checkDraft('# 見出しだけ\n').problems.length > 0);
  assert.ok(checkDraft(good('あ'.repeat(20_000))).problems.includes('too_large'));
  assert.equal(extractSkillMd('こちらです。\n```markdown\n---\nname: a\n---\n本文\n```\n以上'), '---\nname: a\n---\n本文\n');
  assert.equal(extractSkillMd('前置き\n---\nname: a\n---\n'), '---\nname: a\n---\n');
});
