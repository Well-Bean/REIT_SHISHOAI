/** 並行と作業ツリー（AT-033） */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Thread } from '#contracts/dto';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';

function repo(h: Harness): void {
  git(h.folder, 'init', '-b', 'main');
  writeFileSync(join(h.folder, 'a.txt'), '元');
  git(h.folder, 'add', '.');
  git(h.folder, 'commit', '-m', 'first');
}
const create = async (h: Harness, folderPath = h.folder) => {
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath, name: 'a' });
  // Git の置き場があるフォルダは、最初に聞かれる（D-44）
  await h.trustFolder(project.id, folderPath);
  return project;
};
const split = async (h: Harness, projectId: string): Promise<Thread> => (await h.client.call('thread.create', { projectId, worktree: true })).thread;
async function write(h: Harness, { id }: Thread, text: string): Promise<void> {
  await h.client.call('thread.send', { threadId: id, text: `書いて a.txt ${text}` });
  await h.client.call('approval.respond', { approvalId: (await h.approval(id)).id, decision: 'approve' });
  await h.status(id, 'completed');
}

test('2つのフォルダで3つの会話が同時に進み、終わると印が付く', async (t) => {
  const h = await Harness.start(t);
  const second = join(h.root, 'second');
  mkdirSync(second);
  const one = await create(h);
  const two = await create(h, second);
  const threads = [await h.addThread(one.id), await h.addThread(one.id), await h.addThread(two.id)];
  for (const { id } of threads) await h.client.call('thread.send', { threadId: id, text: '書いて x.txt 1' });
  // 3つとも許可待ちまで進む＝順番待ちになっていない
  const approvals = await Promise.all(threads.map(({ id }) => h.approval(id)));
  for (const a of approvals) await h.client.call('approval.respond', { approvalId: a.id, decision: 'deny' });
  for (const { id } of threads) await h.status(id, 'completed');
  const all = (await h.client.call('project.list', {})).items.flatMap((p) => p.threads);
  assert.deepEqual(all.map((x) => x.unread), [true, true, true]);
});

test('同時に動かす数を増やすと、待っていた会話が始まる', async (t) => {
  const h = await Harness.start(t);
  const { settings } = await h.client.call('settings.get', {});
  assert.equal(settings.maxParallel, 3);
  const { settings: one } = await h.client.call('settings.update', { version: settings.version, maxParallel: 1 });
  const project = await create(h);
  const a = await h.addThread(project.id);
  const b = await h.addThread(project.id);
  await h.client.call('thread.send', { threadId: a.id, text: '長い処理' });
  await h.client.call('thread.send', { threadId: b.id, text: 'やあ' });
  await h.client.call('settings.update', { version: one.version, maxParallel: 2 });
  await h.status(b.id, 'completed');
});

test('作業ツリーを分けた2つの会話の変更は混ざらない', async (t) => {
  const h = await Harness.start(t);
  repo(h);
  const project = await create(h);
  const [a, b] = [await split(h, project.id), await split(h, project.id)];
  assert.notEqual(a.workPath, b.workPath);
  assert.match(a.branch!, /^shishoai\//);
  await write(h, a, 'A');
  await write(h, b, 'B');
  const read = (folder: string) => readFileSync(join(folder, 'a.txt'), 'utf8');
  assert.deepEqual([read(a.workPath), read(b.workPath), read(h.folder)], ['A', 'B', '元']);
  assert.equal(git(h.folder, 'status', '--porcelain'), '');
});

test('まだコミットしていないルールも、分けた会話に効く', async (t) => {
  // 作業ツリーを作るので、ほかの試験と並ぶと遅い
  const h = await Harness.start(t, { patience: 30_000 });
  repo(h);
  const project = await create(h);
  const { etag } = await h.client.call('rules.save', { projectId: project.id, body: '1', etag: '' });
  const thread = await split(h, project.id);
  const rules = () => readFileSync(join(thread.workPath, 'AGENTS.md'), 'utf8');
  assert.equal(rules(), '1');
  await h.client.call('rules.save', { projectId: project.id, body: '2', etag });
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  assert.equal(rules(), '2');
});

test('Git で管理していない・まだコミットが無いフォルダでは、分けずに始める', async (t) => {
  const h = await Harness.start(t);
  const project = await create(h);
  assert.equal((await split(h, project.id)).workPath, project.folderPath);
  git(h.folder, 'init');
  await h.trustFolder(project.id);
  assert.equal((await split(h, project.id)).branch, null);
});

test('Git の様子を読んでいる最中でも、作業ツリーを消せる', async (t) => {
  const h = await Harness.start(t, { patience: 30_000 });
  repo(h);
  const project = await create(h);
  for (let i = 0; i < 4; i++) {
    const thread = await split(h, project.id);
    const reading = Array.from({ length: 4 }, () => h.client.call('git.status', { threadId: thread.id }).catch(() => null));
    await delay(60 + i * 40);
    await h.client.call('thread.delete', { threadId: thread.id, removeWorktree: true });
    assert.ok(!existsSync(thread.workPath));
    await Promise.all(reading);
  }
});

test('会話を消すとき、作業ツリーを残すか消すかを選べる。コミットした変更は消えない', async (t) => {
  const h = await Harness.start(t);
  repo(h);
  const project = await create(h);
  const [a, b, c] = [await split(h, project.id), await split(h, project.id), await split(h, project.id)];
  await write(h, a, 'A');
  assert.deepEqual(await h.client.call('thread.inspect', { threadId: a.id }), { worktree: true, uncommitted: 1 });
  await h.client.call('thread.delete', { threadId: a.id });
  assert.ok(existsSync(a.workPath));
  await write(h, b, 'B');
  git(b.workPath, 'commit', '-am', 'b');
  await h.client.call('thread.delete', { threadId: b.id, removeWorktree: true });
  await h.client.call('thread.delete', { threadId: c.id, removeWorktree: true });
  assert.deepEqual([existsSync(b.workPath), existsSync(c.workPath)], [false, false]);
  const branches = git(h.folder, 'branch', '--format=%(refname:short)').split('\n');
  assert.deepEqual([b, c].map((x) => branches.includes(x.branch!)), [true, false]);
});
