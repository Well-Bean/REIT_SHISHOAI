/** 変更点と「元に戻す」（AT-010・AT-034） */
import assert from 'node:assert/strict';
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { TurnContext } from '#providers/adapter';
import { diffLines } from '#providers/diff';
import { Database } from '#runtime/database';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';
import { ScriptAdapter } from '../support/script-adapter.ts';

type Script = Record<string, (folder: string, ctx: TurnContext) => unknown>;
const put = (folder: string, name: string, text: string) => writeFileSync(join(folder, name), text);
const read = (folder: string, name: string) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : null);

const THREE: Script = {
  一: (f) => put(f, 'a.txt', '1\r\n'),
  二: (f) => {
    mkdirSync(join(f, '新しい 場所'));
    put(f, '新しい 場所/b.txt', 'b');
    rmSync(join(f, 'c.txt'));
  },
  三: (f) => put(f, 'a.txt', '3\n'),
};

async function setup(t: TestContext, script: Script, managed: boolean, prepare: (folder: string) => void = () => {}) {
  const adapter = new ScriptAdapter(script);
  // Git の記録を取るので、ほかの試験と並ぶと遅い
  const h = await Harness.start(t, { adapters: () => [adapter], patience: 30_000 });
  put(h.folder, 'a.txt', '元\r\nの行\n');
  put(h.folder, 'c.txt', 'c');
  prepare(h.folder);
  if (managed) {
    git(h.folder, 'init', '-b', 'main');
    git(h.folder, 'config', 'core.autocrlf', 'true');
    git(h.folder, 'add', '.');
    git(h.folder, 'commit', '-m', 'first');
  }
  const thread = await h.newThread();
  await h.trustGit(thread);
  const ask = async (text: string) => {
    h.events.length = 0;
    await h.client.call('thread.send', { threadId: thread.id, text });
    await h.status(thread.id, 'completed');
  };
  const changes = async (turnNo?: number) =>
    (await h.client.call('changes.get', { threadId: thread.id, ...(turnNo && { turnNo }) })).files.map((f) => [f.path, f.change, f.added, f.removed]);
  const revert = (turnNo: number) => h.client.call('changes.revert', { threadId: thread.id, turnNo });
  return { h, f: h.folder, thread, ask, changes, revert, adapter };
}

for (const managed of [true, false]) {
  const where = managed ? 'Git の管理下' : 'Git の管理外';

  test(`${where}：3回の変更が実際の差と合い、1回目の前に戻せる`, async (t) => {
    const { h, f, thread, ask, changes, revert, adapter } = await setup(t, THREE, managed);
    for (const text of ['一', '二', '三']) await ask(text);
    assert.deepEqual(await changes(1), [['a.txt', 'update', 1, 2]]);
    assert.deepEqual(await changes(2), [['c.txt', 'delete', 0, 1], ['新しい 場所/b.txt', 'create', 1, 0]]);
    assert.deepEqual(await changes(), [['a.txt', 'update', 1, 2], ['c.txt', 'delete', 0, 1], ['新しい 場所/b.txt', 'create', 1, 0]]);
    if (managed) assert.equal(git(f, 'log', '--all', '--format=%s'), 'first');

    assert.deepEqual(await revert(3), { files: 1 });
    assert.equal(read(f, 'a.txt'), '1\r\n');
    assert.deepEqual(await revert(1), { files: 3 });
    assert.deepEqual([read(f, 'a.txt'), read(f, 'c.txt'), existsSync(join(f, '新しい 場所'))], ['元\r\nの行\n', 'c', false]);
    assert.deepEqual(await changes(), []);
    if (managed) assert.equal(git(f, 'diff', '--cached', '--name-only'), '');
    assert.deepEqual((await h.history(thread.id)).filter((e) => e.kind === 'git_op').map((e) => e.payload), [
      { op: 'revert', turnNo: 3, files: 1 },
      { op: 'revert', turnNo: 1, files: 3 },
    ]);
    // 戻したことを、次の依頼で AI に伝える
    await ask('一');
    assert.match(adapter.texts.at(-1)!, /戻しました[\s\S]*一$/);
    assert.deepEqual(await changes(), [['a.txt', 'update', 1, 2]]);
  });

  test(`${where}：その後に人が変えたファイルがあれば、何も戻さずに知らせる`, async (t) => {
    const { f, ask, revert, changes } = await setup(t, THREE, managed);
    await ask('一');
    put(f, 'mine.txt', '人のファイル');
    await ask('二');
    put(f, 'a.txt', '人が直した');
    await assert.rejects(revert(1), { code: 'ERR-112', params: { 件数: '1' } });
    assert.deepEqual([read(f, 'a.txt'), read(f, 'c.txt')], ['人が直した', null]);
    // 依頼の間に人が作ったファイルは、AI の変更に数えない
    assert.ok(!(await changes()).some(([path]) => path === 'mine.txt'));
    assert.deepEqual(await revert(2), { files: 2 });
    assert.equal(read(f, 'mine.txt'), '人のファイル');
  });

  test(`${where}：読ませないファイルは写さず、もとからあったものは戻すときに消さない`, async (t) => {
    const { h, f, ask, revert } = await setup(t, { 変える: (x) => put(x, '.gitignore', '') }, managed, (x) => {
      put(x, '.gitignore', 'data.bin\nbuild/\n');
      put(x, 'data.bin', '大事');
      mkdirSync(join(x, 'build'));
      put(x, 'build/out.txt', '大事');
      put(x, '.env', 'HIMITSU=1');
    });
    await ask('変える');
    await revert(1);
    assert.deepEqual(['data.bin', 'build/out.txt', '.env'].map((n) => read(f, n)), ['大事', '大事', 'HIMITSU=1']);
    for (const file of globSync(join(h.root, 'data/checkpoints/blobs/**/*'), { withFileTypes: true })) {
      if (file.isFile()) assert.ok(!readFileSync(join(file.parentPath, file.name), 'utf8').includes('HIMITSU'));
    }
  });

  test(`${where}：30日を過ぎた記録と、消した会話の記録を片づける`, async (t) => {
    const { h, f, thread, ask, changes, revert } = await setup(t, THREE, managed);
    const kept = () => (managed ? git(f, 'for-each-ref', 'refs/reit').split('\n').filter(Boolean) : globSync(join(h.root, 'data/checkpoints/*/*'))).length;
    await ask('一');
    await ask('二');
    assert.ok(kept() > 0);
    await h.shutdown();
    const db = new Database(h.dbFile);
    db.run('UPDATE checkpoints SET expires_at=1 WHERE turn_no=1');
    db.close();
    await h.boot();
    await h.waitFor(() => managed === false || kept() === 2, '片づけ');
    await h.client.call('thread.open', { threadId: thread.id });
    await assert.rejects(revert(1), { code: 'ERR-006' });
    assert.deepEqual((await changes()).length, 2);
    await h.client.call('thread.delete', { threadId: thread.id });
    await h.waitFor(() => kept() === 0, 'すべて消える');
  });
}

test('止めた依頼の変更も戻せて、動いている間は戻せない', async (t) => {
  const { h, f, thread, revert, changes } = await setup(t, {
    長い: async (x, ctx) => {
      put(x, 'a.txt', '途中');
      ctx.emit({ kind: 'assistant_message', payload: { itemId: 'x', delta: '書いた' } });
      await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason)));
    },
  }, false);
  await h.client.call('thread.send', { threadId: thread.id, text: '長い' });
  await h.waitFor(() => read(f, 'a.txt') === '途中', '書く');
  assert.equal((await changes()).length, 1);
  await assert.rejects(revert(1), { code: 'ERR-008' });
  await h.client.call('thread.stop', { threadId: thread.id });
  await revert(1);
  assert.equal(read(f, 'a.txt'), '元\r\nの行\n');
});

test('落ちた後に起動し直しても、その依頼の変更を戻せる', async (t) => {
  const { h, f, ask, revert } = await setup(t, THREE, false);
  await ask('一');
  await h.shutdown();
  const db = new Database(h.dbFile);
  db.run('UPDATE checkpoints SET after_ref=NULL, changes=NULL');
  db.close();
  await h.boot();
  await revert(1);
  assert.equal(read(f, 'a.txt'), '元\r\nの行\n');
});

test('1万行の差分を1秒以内に返し、離れた変更を分けて出す', async (t) => {
  const lines = Array.from({ length: 10_000 }, (_, i) => `行 ${i}`);
  const { h, thread, ask } = await setup(t, { 全部: (x) => put(x, 'big.txt', lines.map((l) => `${l}!`).join('\n')) }, false, (x) => put(x, 'big.txt', lines.join('\n')));
  await ask('全部');
  const start = performance.now();
  const { files } = await h.client.call('changes.get', { threadId: thread.id });
  assert.ok(performance.now() - start < 1000);
  assert.deepEqual([files[0]!.added, files[0]!.removed], [10_000, 10_000]);
  const after = lines.with(10, 'x').with(9_000, 'y').join('\n');
  assert.deepEqual(diffLines(lines.join('\n'), after).filter((l) => !l.startsWith(' ')), ['-行 10', '+x', '@@', '-行 9000', '+y']);
});

test('画像は中身を出さず、Shift_JIS の文章は読める形で出す', async (t) => {
  const { h, thread, ask } = await setup(t, {
    作る: (x) => {
      writeFileSync(join(x, 'p.png'), Buffer.from([0x89, 0x50, 0, 1]));
      writeFileSync(join(x, 's.csv'), Buffer.from([0x93, 0xfa, 0x96, 0x7b]));
    },
  }, false);
  await ask('作る');
  const { files } = await h.client.call('changes.get', { threadId: thread.id });
  assert.deepEqual(files.map((f) => [f.path, f.hidden, f.lines]), [['p.png', true, []], ['s.csv', false, ['+日本']]]);
});

test('ファイルを開く：作業フォルダの中だけ。プログラムは実行せず、文章として開く', async (t) => {
  const opened: [string, boolean][] = [];
  const h = await Harness.start(t, { openFile: (file, asText) => void opened.push([file, asText]) });
  const thread = await h.newThread();
  for (const name of ['a.md', 'b.bat', 'c.js']) put(h.folder, name, '');
  const open = (path: string) => h.client.call('file.openInEditor', { threadId: thread.id, path });
  for (const name of ['a.md', 'b.bat', 'c.js']) await open(name);
  assert.deepEqual(opened.map(([, asText]) => asText), [false, true, true]);
  put(h.root, 'out.txt', '');
  await assert.rejects(open('../out.txt'), { code: 'ERR-005' });
  await assert.rejects(open('none.txt'), { code: 'ERR-126' });
});
