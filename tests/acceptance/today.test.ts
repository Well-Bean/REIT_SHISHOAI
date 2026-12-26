/** 今日の段取りの集約（FR-44、AT-041・043 のうち PC の中の分） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadTodayCard } from '#contracts/dto';
import { Harness } from '../support/harness.ts';

const DAY = 24 * 60 * 60 * 1000;

test('何も無ければ0枚。片づいた数も0', async (t) => {
  const h = await Harness.start(t);
  const plan = await h.client.call('today.get', {});
  assert.deepEqual(plan.cards, []);
  assert.equal(plan.done, 0);
});

test('許可待ちが手前、次に終わって未確認の会話。開いたら消える', async (t) => {
  const h = await Harness.start(t);
  const finished = await h.newThread();
  await h.client.call('thread.send', { threadId: finished.id, text: 'やあ' });
  await h.status(finished.id, 'completed');
  const waiting = await h.addThread(finished.projectId);
  await h.client.call('thread.send', { threadId: waiting.id, text: '書いて a.txt 1' });
  await h.approval(waiting.id);

  const plan = await h.client.call('today.get', {});
  assert.deepEqual(plan.cards.map((c) => [c.kind, 'threadId' in c ? c.threadId : null]), [['approval', waiting.id], ['finished', finished.id]]);
  assert.equal((plan.cards[0] as ThreadTodayCard).projectName, '試験');
  assert.ok((plan.cards[1] as ThreadTodayCard).title.length > 0);

  await h.client.call('thread.open', { threadId: finished.id });
  assert.deepEqual((await h.client.call('today.get', {})).cards.map((c) => c.kind), ['approval']);
});

test('前の日までに頼んだ会話は「前回の続き」。手を付けていない会話は出さない', async (t) => {
  let now = Date.now();
  const h = await Harness.start(t, { now: () => now });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  await h.client.call('thread.open', { threadId: thread.id });
  // 手を付けていない会話は出さない
  await h.addThread(thread.projectId);
  assert.deepEqual((await h.client.call('today.get', {})).cards, []);

  now += DAY;
  const plan = await h.client.call('today.get', {});
  assert.deepEqual(plan.cards.map((c) => [c.kind, 'threadId' in c ? c.threadId : null]), [['resume', thread.id]]);
});

test('選んだカードと片づいたことを記録し、その日の片づいた数を返す（題名は残さない）', async (t) => {
  let now = Date.now();
  const h = await Harness.start(t, { now: () => now });
  const { logId } = await h.client.call('today.record', { cards: ['approval', 'finished'], selectedKind: 'finished', selectedOrder: 1 });
  await h.client.call('today.record', { logId, completed: true });
  assert.equal((await h.client.call('today.get', {})).done, 1);
  await assert.rejects(h.client.call('today.record', { cards: ['nothing' as 'approval'] }), /ERR-/);
  now += DAY;
  assert.equal((await h.client.call('today.get', {})).done, 0);
});
