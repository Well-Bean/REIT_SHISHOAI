import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppError } from '#contracts/errors';
import { Harness, kinds } from '../support/harness.ts';

test('AT-009 再起動しても会話を開いて続きを頼める', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '1回目' });
  await h.status(thread.id, 'completed');
  const before = await h.history(thread.id);

  await h.restart();
  const { items } = await h.client.call('project.list', {});
  assert.equal(items[0]?.threads[0]?.title, '1回目');
  assert.deepEqual(await h.history(thread.id), before);
  const { turnNo } = await h.client.call('thread.send', { threadId: thread.id, text: '2回目' });
  assert.equal(turnNo, 2);
  await h.status(thread.id, 'completed');
});

test('許可待ちのまま終了すると「止めた」になり、古い許可は使えない', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '書いて a.txt あ' });
  const approval = await h.approval(thread.id);
  await h.restart();
  await assert.rejects(
    h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' }),
    (e) => e instanceof AppError && e.code === 'ERR-107',
  );
  const events = await h.history(thread.id);
  assert.ok(kinds(events).includes('stop'));
  assert.equal(existsSync(join(h.folder, 'a.txt')), false);
});
