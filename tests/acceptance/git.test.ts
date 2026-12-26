/** ブランチ・コミット・push は、人が押したときだけ（AT-036） */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { trustKey } from '#runtime/git-trust';
import { git } from '../support/git.ts';
import { Harness, type HarnessOptions } from '../support/harness.ts';

async function setup(t: TestContext, options: HarnessOptions = {}, at = '') {
  const h = await Harness.start(t, options);
  const origin = join(h.root, '送り先.git');
  git(h.root, 'init', '--bare', '-b', 'main', origin);
  git(h.folder, 'init', '-b', 'main');
  git(h.folder, 'config', 'user.name', 't');
  git(h.folder, 'config', 'user.email', 't@example.com');
  git(h.folder, 'remote', 'add', 'origin', origin);
  writeFileSync(join(h.folder, 'a.txt'), '1\n');
  git(h.folder, 'add', '.');
  git(h.folder, 'commit', '-m', 'first');
  const folder = join(h.folder, at);
  mkdirSync(folder, { recursive: true });
  const thread = await h.newThread(folder);
  const threadId = thread.id;
  // 試験の送り先は手元のフォルダ。手元の送り先は、本人が信頼してから使う（D-43）
  await h.client.call('git.trust', { projectId: thread.projectId, fingerprint: trustKey(folder)!.fingerprint });
  const status = async () => (await h.client.call('git.status', { threadId })).status;
  const ops = async () => (await h.history(threadId)).flatMap((e) => (e.kind === 'git_op' ? [e.payload] : []));
  return { h, f: h.folder, folder, origin, threadId, status, ops };
}

test('人が押すと、ブランチを作り、コミットし、示した送り先に push する', async (t) => {
  const { h, f, origin, threadId, status, ops } = await setup(t);
  writeFileSync(join(f, 'a.txt'), '2\n');
  writeFileSync(join(f, '新しい.txt'), 'x');
  writeFileSync(join(f, '.env'), 'HIMITSU=1');
  assert.deepEqual(await status(), { branch: 'main', branches: ['main'], files: 2, remote: { name: 'origin', url: origin }, unpushed: 1 });

  await h.client.call('git.branch', { threadId, name: '機能/その1', create: true });
  const { commit } = await h.client.call('git.commit', { threadId, message: '# 件名\n\n本文' });
  assert.equal(git(f, 'rev-parse', '--short', 'HEAD'), commit);
  assert.equal(git(f, 'log', '-1', '--format=%B'), '# 件名\n\n本文');
  assert.equal(git(f, 'status', '--porcelain'), '?? .env');
  assert.equal(git(origin, 'for-each-ref'), '', 'コミットだけでは送らない');

  await assert.rejects(h.client.call('git.push', { threadId, remote: 'origin', branch: 'main' }), { code: 'ERR-007' });
  await h.client.call('git.push', { threadId, remote: 'origin', branch: '機能/その1' });
  assert.equal(git(origin, '-c', 'core.quotepath=false', 'for-each-ref', '--format=%(refname)'), 'refs/heads/機能/その1');
  assert.deepEqual(await status(), { branch: '機能/その1', branches: ['main', '機能/その1'], files: 0, remote: { name: 'origin', url: origin }, unpushed: 0 });
  await h.client.call('git.branch', { threadId, name: 'main' });
  assert.deepEqual(await ops(), [
    { op: 'branch', branch: '機能/その1', create: true },
    { op: 'commit', commit, files: 2 },
    { op: 'push', remote: 'origin', branch: '機能/その1' },
    { op: 'branch', branch: 'main', create: false },
  ]);
});

test('リポジトリの一部のフォルダでは、そのフォルダの変更だけをコミットする', async (t) => {
  const { h, f, folder, threadId } = await setup(t, {}, '中 フォルダ');
  writeFileSync(join(f, 'a.txt'), '外');
  git(f, 'add', 'a.txt');
  writeFileSync(join(folder, 'b.txt'), '中');
  await h.client.call('git.commit', { threadId, message: '中だけ' });
  assert.equal(git(f, '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD'), '中 フォルダ/b.txt');
  assert.equal(git(f, 'diff', '--cached', '--name-only'), 'a.txt');
});

test('失敗した理由を、分かる言葉で知らせる', async (t) => {
  const { h, f, origin, threadId } = await setup(t);
  const fails = (work: Promise<unknown>, reason: RegExp) =>
    assert.rejects(work, (e: { code: string; params: Record<string, string> }) => e.code === 'ERR-109' && reason.test(e.params['理由']!));
  await fails(h.client.call('git.commit', { threadId, message: 'x' }), /変更がありません/);
  await fails(h.client.call('git.branch', { threadId, name: 'main', create: true }), /同じ名前/);
  for (const name of ['--orphan', 'a..b', '無い']) await fails(h.client.call('git.branch', { threadId, name }), /ブランチ/);
  git(f, 'switch', '-c', 'other');
  writeFileSync(join(f, 'a.txt'), 'other');
  git(f, 'commit', '-am', 'other');
  writeFileSync(join(f, 'a.txt'), '書きかけ');
  await fails(h.client.call('git.branch', { threadId, name: 'main' }), /コミットしていない変更/);
  // 本人のフックが断ったら、その言葉を出す
  writeFileSync(join(f, '.git/hooks/pre-commit'), '#!/bin/sh\necho "だめです" >&2\nexit 1\n', { mode: 0o755 });
  // フックを足したフォルダは、本人が信頼するまで Git を動かさない（D-43）
  await assert.rejects(h.client.call('git.commit', { threadId, message: 'x' }), { code: 'ERR-133' });
  await h.client.call('git.trust', { projectId: (await h.client.call('thread.open', { threadId })).thread.projectId, fingerprint: trustKey(f)!.fingerprint });
  await fails(h.client.call('git.commit', { threadId, message: 'x' }), /だめです/);
  // 送り先が先に進んでいる
  git(f, 'push', 'origin', 'other');
  git(f, 'reset', '--hard', 'main');
  git(f, '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', '別');
  await fails(h.client.call('git.push', { threadId, remote: 'origin', branch: 'other' }), /先に取り込/);
  git(f, 'remote', 'set-url', 'origin', 'https://user:himitsu@example.invalid/x.git');
  // 信頼した項目（手元の送り先）が変わったので、聞き直される
  await h.client.call('git.trust', { projectId: (await h.client.call('thread.open', { threadId })).thread.projectId, fingerprint: trustKey(f)!.fingerprint });
  const { status } = await h.client.call('git.status', { threadId });
  assert.equal(status!.remote!.url, 'https://example.invalid/x.git');
  assert.ok(origin);
});

test('AI が動いている間は、ブランチの切替とコミットを断る', async (t) => {
  const { h, threadId } = await setup(t);
  await h.client.call('thread.send', { threadId, text: '長い処理' });
  await assert.rejects(h.client.call('git.branch', { threadId, name: 'x', create: true }), { code: 'ERR-008' });
  await assert.rejects(h.client.call('git.commit', { threadId, message: 'x' }), { code: 'ERR-008' });
  await h.client.call('thread.stop', { threadId });
});

test('コミットのメッセージ案を AI が作る。会話には何も足さない', async (t) => {
  const { h, f, threadId } = await setup(t);
  writeFileSync(join(f, 'a.txt'), '2\n');
  const before = (await h.history(threadId)).length;
  assert.deepEqual(await h.client.call('git.suggestMessage', { threadId }), { message: 'テスト用のメッセージ' });
  assert.equal((await h.history(threadId)).length, before);
});

test('「任せる」でも、AI の push と、.git の中・AI の設定・ルールの変更は必ず人に聞く', async (t) => {
  const { h, threadId } = await setup(t);
  const { items } = await h.client.call('project.list', {});
  const { project } = await h.client.call('project.update', { projectId: items[0]!.id, version: items[0]!.version, permissionMode: 'auto' });
  const thread = await h.addThread(project.id);
  for (const text of ['実行 git push origin main', '書いて .git/hooks/pre-commit x', '実行 git config core.hooksPath x', '書いて .claude/settings.json x', '書いて .mcp.json x', '書いて AGENTS.md x']) {
    h.events.length = 0;
    await h.client.call('thread.send', { threadId: thread.id, text });
    const approval = await h.approval(thread.id);
    assert.equal(approval.risk, 'dangerous', text);
    await h.client.call('approval.respond', { approvalId: approval.id, decision: 'deny' });
    await h.status(thread.id, 'completed');
  }
  assert.ok(threadId);
});

test('Git の管理外のフォルダや、Git の無い PC では、Git の操作を出さない', async (t) => {
  const plain = await Harness.start(t);
  const a = await plain.newThread();
  assert.deepEqual(await plain.client.call('git.status', { threadId: a.id }), { status: null });
  const { h, threadId } = await setup(t, { gitFile: null });
  assert.deepEqual(await h.client.call('git.status', { threadId }), { status: null });
  await assert.rejects(h.client.call('git.commit', { threadId, message: 'x' }), { code: 'ERR-109' });
});
