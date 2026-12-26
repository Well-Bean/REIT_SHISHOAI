/** 2つの AI で比べる（FR-45、AT-044・AT-050 のうち PC の中の分） */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CompareRun, ProviderId } from '#contracts/dto';
import type { TurnContext } from '#providers/adapter';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';
import { ScriptAdapter } from '../support/script-adapter.ts';

type Script = Record<string, (folder: string, ctx: TurnContext) => unknown>;
const put = (folder: string, name: string, text: string) => writeFileSync(join(folder, name), text);
const read = (folder: string, name: string) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : null);

class SecondAdapter extends ScriptAdapter {
  override readonly provider: ProviderId = 'claude_code';
  override readonly label: string = '台本の AI 2';
}

async function setup(t: TestContext, codex: Script, claude: Script | null, managed = true) {
  const h = await Harness.start(t, {
    adapters: () => [new ScriptAdapter(codex), ...(claude ? [new SecondAdapter(claude)] : [])],
    // 作業ツリーを2つ作るので、ほかの試験と並ぶと遅い
    patience: 30_000,
  });
  put(h.folder, 'a.txt', '元\n');
  if (managed) {
    git(h.folder, 'init', '-b', 'main');
    // 改行の変換は利用者の Git の設定に従う。ここでは中身をそのまま比べるため切る
    git(h.folder, 'config', 'core.autocrlf', 'false');
    git(h.folder, 'add', '.');
    git(h.folder, 'commit', '-m', 'first');
  }
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '試験' });
  await h.trustFolder(project.id);
  const ready = async (id: string): Promise<CompareRun> => {
    const limit = Date.now() + 30_000;
    for (;;) {
      const { compare } = await h.client.call('compare.get', { compareId: id });
      if (compare.status === 'ready') return compare;
      if (Date.now() > limit) throw new Error('時間切れ：両方が終わる');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const start = async (prompt: string, mode?: 'write' | 'read_only') => {
    const { compare } = await h.client.call('compare.start', { projectId: project.id, prompt, ...(mode && { mode }) });
    for (const side of compare.sides) await h.client.call('events.subscribe', { threadIds: [side.threadId] });
    return compare;
  };
  return { h, f: h.folder, project, start, ready };
}

const TWO: [Script, Script] = [
  { 直す: (f) => put(f, 'a.txt', '一\n二\n') },
  {
    直す: (f) => {
      put(f, 'a.txt', '甲\n');
      put(f, 'b.txt', '乙\n');
    },
  },
];

test('同じ依頼を別々の作業ツリーで2つの AI に頼み、数字と違いを並べる。手元のフォルダは変わらない', async (t) => {
  const { h, f, project, start, ready } = await setup(t, ...TWO);
  const started = await start('直す');
  assert.deepEqual(started.sides.map((s) => s.provider), ['codex', 'claude_code']);
  const threads = await Promise.all(started.sides.map((s) => h.client.call('thread.open', { threadId: s.threadId })));
  assert.equal(new Set(threads.map((x) => x.thread.workPath)).size, 2);
  assert.ok(threads.every((x) => x.thread.workPath !== project.folderPath && x.thread.branch));

  const run = await ready(started.id);
  assert.equal(read(f, 'a.txt'), '元\n');
  assert.deepEqual(run.sides.map((s) => [s.files, s.added, s.removed]), [[1, 2, 1], [2, 2, 1]]);
  assert.deepEqual(run.differences.map((d) => [d.path, d.sides.map((s) => s && [s.change, s.added, s.removed])]), [
    ['a.txt', [['update', 2, 1], ['update', 1, 1]]],
    ['b.txt', [null, ['create', 1, 0]]],
  ]);
  assert.equal(run.more, 0);
});

test('採ると手元に入り、もう一方と作業ツリーは片づく。元に戻せて、後から人が変えていたら戻さない', async (t) => {
  const { h, f, project, start, ready } = await setup(t, ...TWO);
  const run = await ready((await start('直す')).id);
  const [codex, claude] = run.sides;
  const trees = await Promise.all(run.sides.map(async (s) => (await h.client.call('thread.open', { threadId: s.threadId })).thread.workPath));

  await assert.rejects(h.client.call('compare.adopt', { compareId: run.id, version: run.version + 1, threadId: claude!.threadId }), /ERR-007/);
  const { compare: adopted } = await h.client.call('compare.adopt', { compareId: run.id, version: run.version, threadId: claude!.threadId });
  assert.equal(adopted.status, 'adopted');
  assert.equal(adopted.adoptedThreadId, claude!.threadId);
  assert.equal(read(f, 'a.txt'), '甲\n');
  assert.equal(read(f, 'b.txt'), '乙\n');
  assert.ok(trees.every((tree) => !existsSync(tree)));
  // 採った会話は手元のフォルダで続けられ、もう一方は消える
  assert.equal((await h.client.call('thread.open', { threadId: claude!.threadId })).thread.workPath, project.folderPath);
  await assert.rejects(h.client.call('thread.open', { threadId: codex!.threadId }), /ERR-006/);
  await assert.rejects(h.client.call('compare.adopt', { compareId: run.id, version: adopted.version, threadId: claude!.threadId }), /ERR-008/);

  put(f, 'b.txt', '人が変えた\n');
  await assert.rejects(h.client.call('compare.revert', { compareId: run.id, version: adopted.version }), (e: Error & { params?: Record<string, string> }) => /ERR-112/.test(e.message));
  assert.equal(read(f, 'a.txt'), '甲\n');
  put(f, 'b.txt', '乙\n');
  const { compare: reverted } = await h.client.call('compare.revert', { compareId: run.id, version: adopted.version });
  assert.equal(reverted.status, 'reverted');
  assert.equal(read(f, 'a.txt'), '元\n');
  assert.equal(read(f, 'b.txt'), null);
});

test('片方が許可を待っていても、終わった方を採れる。待っていた方は聞かずに止める', async (t) => {
  const { h, f, start } = await setup(t, { 直す: (folder, ctx) => ctx.requestApproval({ kind: 'command', detail: { cwd: folder, command: 'npm test' } }) }, TWO[1]);
  const run = await start('直す');
  const [codex, claude] = run.sides;
  await h.approval(codex!.threadId);
  await h.status(claude!.threadId, 'completed');
  await assert.rejects(h.client.call('compare.adopt', { compareId: run.id, version: run.version, threadId: codex!.threadId }), /ERR-008/);
  const { compare } = await h.client.call('compare.adopt', { compareId: run.id, version: run.version, threadId: claude!.threadId });
  assert.equal(compare.status, 'adopted');
  assert.equal(read(f, 'b.txt'), '乙\n');
  assert.deepEqual((await h.client.call('thread.open', { threadId: claude!.threadId })).thread.status, 'completed');
});

test('Git の管理外では、ファイルを変える依頼は比べず、読むだけの依頼なら同じフォルダで比べる', async (t) => {
  const { h, f, project, start, ready } = await setup(t, { 読む: () => {} }, { 読む: () => {} }, false);
  await assert.rejects(start('直す'), /ERR-108/);
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 0);
  const run = await ready((await start('読む', 'read_only')).id);
  assert.equal(run.mode, 'read_only');
  for (const side of run.sides) {
    const { thread } = await h.client.call('thread.open', { threadId: side.threadId });
    assert.equal(thread.workPath, project.folderPath);
    assert.equal(thread.permissionMode, 'read_only');
  }
  const { compare } = await h.client.call('compare.adopt', { compareId: run.id, version: run.version, threadId: run.sides[0]!.threadId });
  assert.equal(compare.status, 'adopted');
  await assert.rejects(h.client.call('compare.revert', { compareId: run.id, version: compare.version }), /ERR-008/);
  assert.equal((await h.client.call('project.list', {})).items.find((p) => p.id === project.id)!.threads.length, 1);
});

test('片方の AI がつながっていなければ、何も作らずに理由を返す', async (t) => {
  const { h, start } = await setup(t, TWO[0], null);
  await assert.rejects(start('直す'), /ERR-132|ERR-103/);
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 0);
  assert.equal(git(h.folder, 'worktree', 'list').split('\n').length, 1);
});

test('合わせて続ける：選んだ方を手元に入れ、もう一方の答えと変更を添えて、選んだ AI に続けて頼む', async (t) => {
  const asked: string[] = [];
  const { h, f, project, start, ready } = await setup(
    t,
    {
      ...TWO[0],
      合わせてください: (folder, ctx) => {
        asked.push(ctx.text);
        put(folder, 'c.txt', '合わせた\n');
      },
    },
    { ...TWO[1], 直す: (folder, ctx) => {
      TWO[1].直す!(folder, ctx);
      ctx.emit({ kind: 'assistant_message', payload: { itemId: 'a1', delta: 'b.txt も足しました' } });
    } },
  );
  const run = await ready((await start('直す')).id);
  const [codex, claude] = run.sides;
  await assert.rejects(h.client.call('compare.merge', { compareId: run.id, threadId: '01JE0000000000000000000000' }), /ERR-008/);
  const merged = await h.client.call('compare.merge', { compareId: run.id, threadId: codex!.threadId });
  assert.equal(merged.turnNo, 2);
  assert.equal(merged.compare.status, 'adopted');
  assert.equal(merged.compare.adoptedThreadId, codex!.threadId);
  for (const limit = Date.now() + 30_000; ; await new Promise((r) => setTimeout(r, 20))) {
    if ((await h.client.call('thread.open', { threadId: codex!.threadId })).thread.status === 'completed') break;
    if (Date.now() > limit) throw new Error('時間切れ：合わせる依頼が終わる');
  }
  assert.equal(read(f, 'a.txt'), '一\n二\n');
  assert.equal(read(f, 'c.txt'), '合わせた\n');
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /b\.txt も足しました/);
  assert.match(asked[0]!, /\+乙/);
  await assert.rejects(h.client.call('thread.open', { threadId: claude!.threadId }), /ERR-006/);
  assert.equal((await h.client.call('project.list', {})).items.find((p) => p.id === project.id)!.threads.length, 1);
  // 合わせた後でも、採った分は元に戻せる
  await assert.rejects(h.client.call('compare.merge', { compareId: run.id, threadId: codex!.threadId }), /ERR-008/);
});

test('違いを言葉でまとめる：押したときだけ、本人の既定の AI に読むだけで頼み、4行までにして残す', async (t) => {
  const told: { text: string; mode: string; path: string }[] = [];
  const { h, project, start, ready } = await setup(
    t,
    {
      ...TWO[0],
      まとめてください: async (folder, ctx) => {
        told.push({ text: ctx.text, mode: ctx.permissionMode, path: folder });
        assert.equal(await ctx.requestApproval({ kind: 'command', detail: { cwd: folder, command: 'ls' } }), 'deny');
        ctx.emit({ kind: 'assistant_message', payload: { itemId: 's1', delta: '一つ目\n二つ目\n\n三つ目\n四つ目\n五つ目' } });
      },
    },
    TWO[1],
  );
  const run = await ready((await start('直す')).id);
  assert.equal(run.summary, null);
  const { summary } = await h.client.call('compare.summarize', { compareId: run.id });
  assert.equal(summary, '一つ目\n二つ目\n三つ目\n四つ目');
  assert.equal(told.length, 1);
  assert.equal(told[0]!.mode, 'read_only');
  assert.equal(told[0]!.path, project.folderPath);
  assert.match(told[0]!.text, /b\.txt/);
  assert.equal((await h.client.call('compare.get', { compareId: run.id })).compare.summary, summary);
  // 会話は増えない。許可を求める画面も出さない
  assert.equal((await h.client.call('project.list', {})).items.find((p) => p.id === project.id)!.threads.length, 2);
  assert.equal(h.events.filter((e) => e.type === 'approval').length, 0);
});
