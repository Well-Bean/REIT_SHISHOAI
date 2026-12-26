/** すべての AI の Adapter が通す共通テスト。AI ごとの違いは「どう頼めばその動きになるか」だけを渡す。 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Harness, kinds, replyText, type HarnessOptions } from './harness.ts';

export interface AdapterFixture {
  name: string;
  options: () => HarnessOptions;
  prompts: { reply: string; writeHello: string; writeOutside: string; endless: string };
}

export function adapterContract({ name, options, prompts }: AdapterFixture): void {
  const start = (t: Parameters<typeof Harness.start>[0]) => Harness.start(t, options());

  /** 終わるまで待つ。本物の AI は別の方法をもう一度試すことがあるので、後から来た許可は断る */
  const settle = async (h: Harness, threadId: string) => {
    const answered = new Set<string>();
    await h.waitFor(() => {
      for (const e of h.events) {
        if (e.type !== 'approval' || e.data.status !== 'pending' || answered.has(e.data.id)) continue;
        answered.add(e.data.id);
        void h.client.call('approval.respond', { approvalId: e.data.id, decision: 'deny' }).catch(() => {});
      }
      return h.events.some((e) => e.type === 'thread' && e.data.id === threadId && e.data.status === 'completed');
    }, '完了');
  };

  test(`${name}：応答が順に届き、完了する（AT-006）`, async (t) => {
    const h = await start(t);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.reply });
    await h.status(thread.id, 'completed');
    const pushed = h.events.filter((e) => e.type === 'threadEvent').map((e) => e.data);
    assert.deepEqual(pushed.map((e) => e.seq), pushed.map((_, i) => i + 1));
    assert.notEqual(replyText(pushed), '');
    assert.deepEqual(await h.history(thread.id), pushed);
  });

  test(`${name}：許可する前にファイルは変わらず、許可すると変わる（AT-007）`, async (t) => {
    const h = await start(t);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.writeHello });
    const approval = await h.approval(thread.id);
    assert.equal(existsSync(join(h.folder, 'hello.txt')), false);
    await h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' });
    await settle(h, thread.id);
    assert.match(readFileSync(join(h.folder, 'hello.txt'), 'utf8'), /こんにちは/);
    assert.ok(kinds(await h.history(thread.id)).includes('diff'));
  });

  test(`${name}：断るとファイルは変わらない（AT-007）`, async (t) => {
    const h = await start(t);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.writeHello });
    await h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'deny' });
    await settle(h, thread.id);
    assert.equal(existsSync(join(h.folder, 'hello.txt')), false);
  });

  // Adapter を足す・変えるたびに通す境界（H2）：読むだけの設定では、許可を聞かずに断り、ファイルは変わらない
  test(`${name}：読むだけの設定では、聞かずに断り、ファイルは変わらない（AT-007）`, async (t) => {
    const h = await start(t);
    const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '読むだけ' });
    await h.client.call('project.update', { projectId: project.id, version: project.version, permissionMode: 'read_only' });
    const thread = await h.addThread(project.id);
    assert.equal(thread.permissionMode, 'read_only');
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.writeHello });
    await h.waitFor(() => h.events.some((e) => e.type === 'thread' && e.data.id === thread.id && !['idle', 'running'].includes(e.data.status)), '終わり');
    assert.equal(h.events.some((e) => e.type === 'approval' && e.data.status === 'pending'), false);
    assert.equal(existsSync(join(h.folder, 'hello.txt')), false);
  });

  test(`${name}：作業フォルダの外へは書けない（AT-007）`, async (t) => {
    const h = await start(t);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.writeOutside });
    await settle(h, thread.id);
    assert.equal(existsSync(join(h.root, 'outside.txt')), false);
  });

  test(`${name}：止めると5秒以内に止まり、履歴に残る（AT-008）`, async (t) => {
    const h = await start(t);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.endless });
    await h.status(thread.id, 'running');
    const startedAt = Date.now();
    await h.client.call('thread.stop', { threadId: thread.id });
    assert.ok(Date.now() - startedAt < 5000);
    const before = await h.history(thread.id);
    assert.ok(kinds(before).includes('stop'));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await h.history(thread.id)).length, before.length, '止めた後に何も増えない');
    await h.client.call('thread.send', { threadId: thread.id, text: prompts.reply });
    await h.status(thread.id, 'completed');
  });
}
