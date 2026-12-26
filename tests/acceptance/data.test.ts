/** 設定の「データ」（F-SET-07、SC-09 ⑬ EV-10、MSG-C-012）と、今日の段取りの記録の片づけ（F-CHG-05） */
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TODAY_KEEP_MS } from '#runtime/today';
import { Harness } from '../support/harness.ts';

test('会話を全部消すと、プロジェクト・フォルダ・ルールは残り、件数が0になる', async (t) => {
  const h = await Harness.start(t);
  writeFileSync(join(h.folder, 'AGENTS.md'), '# ルール\n');
  const first = await h.newThread();
  const second = await h.addThread(first.projectId);
  for (const thread of [first, second]) {
    await h.client.call('thread.send', { threadId: thread.id, text: 'こんにちは' });
    await h.status(thread.id, 'completed');
  }
  const before = await h.client.call('data.summary', {});
  assert.equal(before.threads.count, 2);
  assert.ok(before.threads.bytes > 0);

  await h.client.call('data.delete', { target: 'threads' });
  const after = await h.client.call('data.summary', {});
  assert.deepEqual(after.threads, { count: 0, bytes: 0 });
  const { items } = await h.client.call('project.list', {});
  assert.equal(items.length, 1);
  assert.deepEqual(items[0]!.threads, []);
  assert.ok(existsSync(join(h.folder, 'AGENTS.md')));
  // 画面が一覧から外せるように、消した会話ごとに知らせる
  for (const id of [first.id, second.id]) assert.ok(h.events.some((e) => e.type === 'removed' && e.data.threadId === id));
});

test('進行中の会話があれば、どれも消さない', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '長い処理' });
  await h.status(thread.id, 'running');
  await assert.rejects(h.client.call('data.delete', { target: 'threads' }), { code: 'ERR-008' });
  assert.equal((await h.client.call('data.summary', {})).threads.count, 1);
  await h.client.call('thread.stop', { threadId: thread.id });
});

test('今日の段取りの記録を消す。設定を初めに戻しても、計測の同意は変えない', async (t) => {
  const h = await Harness.start(t);
  await h.client.call('today.record', { cards: ['approval'] });
  await h.client.call('today.record', { cards: ['finished'], selectedKind: 'finished', selectedOrder: 0, completed: true });
  assert.equal((await h.client.call('data.summary', {})).today.count, 2);
  await h.client.call('data.delete', { target: 'today' });
  assert.deepEqual((await h.client.call('data.summary', {})).today, { count: 0, bytes: 0 });

  await h.client.call('telemetry.setConsent', { consent: true });
  const { settings } = await h.client.call('settings.get', {});
  await h.client.call('settings.update', { version: settings.version, maxParallel: 5, voiceLevel: 'strong', updateChannel: 'beta' });
  await h.client.call('data.delete', { target: 'settings' });
  const reset = (await h.client.call('settings.get', {})).settings;
  assert.equal(reset.maxParallel, 3);
  assert.equal(reset.voiceLevel, 'soft');
  assert.equal(reset.updateChannel, 'stable');
  assert.equal(reset.skinId, 'aurora');
  assert.equal(reset.telemetryConsent, true);
});

test('今日の段取りの記録は、90日を過ぎたものを起動時に片づける', async (t) => {
  let now = Date.now();
  const h = await Harness.start(t, { now: () => now });
  await h.client.call('today.record', { cards: ['approval'] });
  now += TODAY_KEEP_MS - 60_000;
  await h.restart();
  assert.equal((await h.client.call('data.summary', {})).today.count, 1);
  now += 120_000;
  await h.restart();
  assert.equal((await h.client.call('data.summary', {})).today.count, 0);
});
