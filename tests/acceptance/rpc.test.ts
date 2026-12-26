import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppError, type ErrorCode } from '#contracts/errors';
import { APP_ORIGIN } from '#contracts/methods';
import { ulid } from '#core/ulid';
import { Harness, kinds } from '../support/harness.ts';

const code = (expected: ErrorCode) => (e: unknown) => e instanceof AppError && e.code === expected;

async function raw(h: Harness) {
  const socket = h.socket({ origin: APP_ORIGIN });
  await once(socket, 'open');
  const call = async (id: string, method: string, params: unknown) => {
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    for (;;) {
      const message = JSON.parse(String((await once(socket, 'message'))[0]));
      if (message.id === id) return message;
    }
  };
  await call(ulid(), 'auth.hello', { secret: h.secret, client: 'app' });
  return { socket, call };
}

test('同じ要求 ID の再送は1回だけ実行し、中身が違えば断る（ERR-012）', async (t) => {
  const h = await Harness.start(t);
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'a' });
  const { call } = await raw(h);
  const id = ulid();
  const first = await call(id, 'thread.create', { projectId: project.id });
  const again = await call(id, 'thread.create', { projectId: project.id });
  assert.equal(again.result.thread.id, first.result.thread.id);
  assert.equal((await call(id, 'thread.create', { projectId: ulid() })).error.data.code, 'ERR-012');
  assert.equal((await h.client.call('project.list', {})).items[0]?.threads.length, 1);
});

test('入力の誤り・知らないメソッド・無い ID を分けて返す', async (t) => {
  const h = await Harness.start(t);
  const { call } = await raw(h);
  assert.equal((await call(ulid(), 'constructor', {})).error.data.code, 'ERR-005');
  const missing = await call(ulid(), 'thread.create', {});
  assert.deepEqual(missing.error.data.errors, [{ field: 'projectId', code: 'ERR-001' }]);
  await assert.rejects(h.client.call('thread.open', { threadId: ulid() }), code('ERR-006'));
  await assert.rejects(h.client.call('thread.open', { threadId: 'x' }), code('ERR-002'));
  await assert.rejects(h.client.call('folder.inspect', { path: join(h.root, 'ない') }), code('ERR-117'));
});

test('1秒に100回を超えた要求は断る（ERR-009）', async (t) => {
  const h = await Harness.start(t);
  const results = await Promise.allSettled(Array.from({ length: 150 }, () => h.client.call('ai.status', {})));
  const failed = results.filter((r) => r.status === 'rejected');
  assert.ok(failed.length > 0);
  assert.ok(failed.every((r) => code('ERR-009')(r.reason)));
});

test('1つのフォルダに作れるプロジェクトは1つ（ERR-118）', async (t) => {
  const h = await Harness.start(t);
  await h.newThread();
  const same = { presetId: 'PS-0' as const, folderPath: join(h.folder, '.'), name: 'b' };
  await assert.rejects(h.client.call('project.create', same), code('ERR-118'));
  // 選ぶ前に確かめると、使っているプロジェクトを開けるように ID と名前が返る（SC-18 PT-05）
  const [project] = (await h.client.call('project.list', {})).items;
  const { inspection } = await h.client.call('folder.inspect', { path: h.folder });
  assert.deepEqual(inspection.usedBy, { id: project!.id, name: project!.name });
  if (process.platform === 'win32') {
    await assert.rejects(h.client.call('project.create', { ...same, folderPath: h.folder.toUpperCase() }), code('ERR-118'));
  }
});

test('プロジェクトの一覧はカーソルで続きを読める', async (t) => {
  const h = await Harness.start(t);
  for (const name of ['a', 'b', 'c']) {
    mkdirSync(join(h.root, name));
    await h.client.call('project.create', { presetId: 'PS-0', folderPath: join(h.root, name), name });
  }
  const first = await h.client.call('project.list', { limit: 2 });
  const second = await h.client.call('project.list', { limit: 2, cursor: first.nextCursor! });
  assert.deepEqual([...first.items, ...second.items].map((p) => p.name), ['a', 'b', 'c']);
  assert.equal(second.nextCursor, null);
});

test('進行中の会話には重ねて送れない。許可待ちの間に止めると許可は使えなくなる', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '書いて a.txt あ' });
  const approval = await h.approval(thread.id);
  await assert.rejects(h.client.call('thread.send', { threadId: thread.id, text: '次' }), code('ERR-008'));
  await Promise.all([1, 2].map(() => h.client.call('thread.stop', { threadId: thread.id })));
  await assert.rejects(h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' }), code('ERR-107'));
  assert.equal(kinds(await h.history(thread.id)).filter((k) => k === 'stop').length, 1);
});

test('「続けて許可」は通常の変更だけに効き、危険なコマンドは毎回聞く', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  const send = (text: string) => h.client.call('thread.send', { threadId: thread.id, text });
  const approve = async () =>
    h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'approve', rememberInThread: true });
  await send('書いて a.txt あ');
  await approve();
  await h.status(thread.id, 'completed');
  await send('書いて b.txt い');
  await h.status(thread.id, 'completed');
  for (let i = 0; i < 2; i++) {
    await send('実行 rm -rf x');
    assert.equal((await h.approval(thread.id)).risk, 'dangerous');
    await approve();
    await h.status(thread.id, 'completed');
  }
});

test('同時に動かす数を超えた依頼は順番を待つ', async (t) => {
  const h = await Harness.start(t);
  await h.client.call('settings.update', { version: 1, maxParallel: 1 });
  const first = await h.newThread();
  const second = await h.client.call('thread.create', { projectId: first.projectId });
  await h.client.call('events.subscribe', { threadIds: [first.id, second.thread.id] });
  await h.client.call('thread.send', { threadId: first.id, text: '長い処理' });
  await h.client.call('thread.send', { threadId: second.thread.id, text: 'やあ' });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(kinds(await h.history(second.thread.id)), ['user_message', 'status']);
  await h.client.call('thread.stop', { threadId: first.id });
  await h.status(second.thread.id, 'completed');
});

test('AI が落ちると「失敗」になり、内部の情報を出さずに続けられる', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '落ちて' });
  await h.status(thread.id, 'failed');
  const error = (await h.history(thread.id)).find((e) => e.kind === 'error');
  assert.deepEqual(error?.payload, { code: 'ERR-106', messageId: 'MSG-E-016' });
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
});

test('プロジェクトの名前は40文字まで（SC-18 PT-08・09）', async (t) => {
  const h = await Harness.start(t);
  const create = (length: number) => h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: 'あ'.repeat(length) });
  await assert.rejects(create(41), code('ERR-003'));
  assert.equal((await create(40)).project.name.length, 40);
});
