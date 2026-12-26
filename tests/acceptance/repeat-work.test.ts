/**
 * 二度目の仕事を前回から始める（D-70、FR-60）の Runtime の分。
 * AT-096 送る前の文、AT-097 前回の依頼、AT-100 自分で直した、AT-101 この仕事は終わり。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { weekStartOf } from '#runtime/weekly';
import { Harness } from '../support/harness.ts';

const DAY = 24 * 60 * 60 * 1000;
const date = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const thisWeek = () => date(weekStartOf(Date.now()));

async function ask(h: Harness, threadId: string, text: string): Promise<void> {
  await h.client.call('thread.send', { threadId, text });
  await h.status(threadId, 'completed');
}
/** 許可を1つ求める依頼（ファイルを書く）を、許して終わらせる */
async function write(h: Harness, threadId: string, text: string): Promise<void> {
  const send = h.client.call('thread.send', { threadId, text });
  await h.client.call('approval.respond', { approvalId: (await h.approval(threadId)).id, decision: 'approve' });
  await send;
  await h.status(threadId, 'completed');
}
const drafts = async (h: Harness) => (await h.client.call('draft.list', {})).items;

test('AT-096 送る前の文は会話ごとに分かれ、再起動しても残る。空にすると無くなる', async (t) => {
  const h = await Harness.start(t);
  const a = await h.newThread();
  const folder = join(h.root, 'B社');
  mkdirSync(folder);
  const b = await h.newThread(folder);
  await h.client.call('draft.save', { projectId: a.projectId, threadId: a.id, text: 'A社の続き' });
  await h.client.call('draft.save', { projectId: a.projectId, text: 'A社の新しい依頼' });
  await h.client.call('draft.save', { projectId: b.projectId, text: 'B社' });
  await h.client.call('draft.save', { projectId: b.projectId, text: 'B社の案内\n二行目' });

  await h.restart();
  const key = (d: { projectId: string; threadId: string | null; text: string }) => [d.projectId, d.threadId, d.text].join('|');
  assert.deepEqual(
    (await drafts(h)).map(key).sort(),
    [`${a.projectId}|${a.id}|A社の続き`, `${a.projectId}||A社の新しい依頼`, `${b.projectId}||B社の案内\n二行目`].sort(),
  );
  await h.client.call('draft.save', { projectId: b.projectId, text: '' });
  assert.ok((await drafts(h)).every((d) => d.projectId === a.projectId));
  // ほかのプロジェクトの会話には書けない
  await assert.rejects(h.client.call('draft.save', { projectId: b.projectId, threadId: a.id, text: 'まぎれ込み' }), { code: 'ERR-006' });
  assert.ok((await drafts(h)).every((d) => d.text !== 'まぎれ込み'));
});

test('AT-096 会話・プロジェクトを消すと書きかけも消え、「会話を消す」のあとは記録のファイルにも残らない。ログに出ない', async (t) => {
  const h = await Harness.start(t);
  const a = await h.newThread();
  const again = await h.addThread(a.projectId);
  const secret = '山田商店様への値引きのお願い';
  await h.client.call('draft.save', { projectId: a.projectId, threadId: a.id, text: secret });
  await h.client.call('draft.save', { projectId: a.projectId, threadId: again.id, text: secret });
  await h.client.call('draft.save', { projectId: a.projectId, text: secret });
  await h.client.call('thread.delete', { threadId: a.id });
  assert.deepEqual((await drafts(h)).map((d) => d.threadId).sort(), [again.id, null].sort());
  await h.client.call('data.delete', { target: 'threads' });
  assert.deepEqual(await drafts(h), []);
  assert.ok(!h.logs.join('\n').includes(secret));
  await h.restart({}, (file) => {
    for (const path of [file, `${file}-wal`]) if (existsSync(path)) assert.ok(!readFileSync(path).includes(Buffer.from(secret)), `${path} に残っている`);
  });

  await h.client.call('draft.save', { projectId: a.projectId, text: secret });
  const project = (await h.client.call('project.list', {})).items.find((p) => p.id === a.projectId)!;
  await h.client.call('project.delete', { projectId: project.id, version: project.version });
  assert.deepEqual(await drafts(h), []);
});

test('AT-096 会話が1つも無くても、「会話を消す」で書きかけが消える', async (t) => {
  const h = await Harness.start(t);
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '試験' });
  await h.client.call('draft.save', { projectId: project.id, text: '書きかけ' });
  assert.ok((await h.client.call('data.summary', {})).threads.bytes > 0, '設定から消せるように、大きさに入れる');
  await h.client.call('data.delete', { target: 'threads' });
  assert.deepEqual(await drafts(h), []);
});

test('AT-097 前回の依頼は、最初の依頼の文と作ったファイルの名前だけを返す。会話も依頼も増えない', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  const first = '書いて 案内.md 12月のお知らせ';
  await write(h, thread.id, first);
  await ask(h, thread.id, 'もっと短く');
  const before = await h.history(thread.id);
  const found = await h.client.call('thread.reuse', { threadId: thread.id });
  assert.deepEqual(found, { text: first, files: ['案内.md'] });
  assert.deepEqual(await h.history(thread.id), before, '元の会話は変わらない');
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 1);

  // まだ何も頼んでいない会話には、使い直す依頼が無い
  const empty = await h.addThread(thread.projectId);
  await assert.rejects(h.client.call('thread.reuse', { threadId: empty.id }), { code: 'ERR-008' });
});

test('AT-101 「この仕事は終わり」にした会話は前回の続きに出ない。もう一度頼むと戻る。週のふりかえりは別々に数える', async (t) => {
  let days = 0;
  const h = await Harness.start(t, { openPhase2: true, now: () => Date.now() + days * DAY });
  const thread = await h.newThread();
  const other = await h.addThread(thread.projectId);
  for (const x of [thread, other]) {
    await ask(h, x.id, 'やあ');
    await h.client.call('thread.open', { threadId: x.id });
  }
  const resume = async () => (await h.client.call('today.get', {})).cards.flatMap((c) => (c.kind === 'resume' ? [c.threadId] : []));
  days = 1;
  assert.deepEqual((await resume()).sort(), [thread.id, other.id].sort());
  const { thread: closed } = await h.client.call('thread.setClosed', { threadId: thread.id, closed: true });
  assert.equal(closed.closed, true);
  assert.deepEqual(await resume(), [other.id]);
  days = 0;
  const week = async () => (await h.client.call('review.get', { weekStart: thisWeek() })).review;
  assert.deepEqual([(await week()).doneCount, (await week()).closedCount], [2, 1]);
  // 2度押しても1つ
  await h.client.call('thread.setClosed', { threadId: thread.id, closed: true });
  assert.equal((await week()).closedCount, 1);

  // もう一度頼むと、続きのある会話に戻る。終わりにしたことは、その週の数に残る
  await ask(h, thread.id, 'もう一度');
  await h.client.call('thread.open', { threadId: thread.id });
  days = 1;
  assert.deepEqual((await resume()).sort(), [thread.id, other.id].sort());
  days = 0;
  assert.equal((await week()).closedCount, 1);

  // 取り消すと、数からも外れる
  await h.client.call('thread.setClosed', { threadId: other.id, closed: true });
  assert.equal((await week()).closedCount, 2);
  await h.client.call('thread.setClosed', { threadId: other.id, closed: false });
  assert.equal((await week()).closedCount, 1);
});

test('AT-101 動いている会話は終わりにできない', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  const send = h.client.call('thread.send', { threadId: thread.id, text: '書いて a.md あ' });
  const approval = await h.approval(thread.id);
  await assert.rejects(h.client.call('thread.setClosed', { threadId: thread.id, closed: true }), { code: 'ERR-008' });
  await h.client.call('approval.respond', { approvalId: approval.id, decision: 'deny' });
  await send;
});

test('AT-100 Git の無いフォルダの会話も、本人が「自分で直した」と選んだときだけ、自分で手を入れたものになる', async (t) => {
  const h = await Harness.start(t, { openPhase2: true });
  const thread = await h.newThread();
  const chat = await h.addThread(thread.projectId);
  await write(h, thread.id, '書いて 見積もり.md 1');
  await ask(h, chat.id, 'やあ');
  const week = thisWeek();
  const get = async () => (await h.client.call('review.get', { weekStart: week })).review;
  assert.deepEqual((await get()).ownEdits, [], '選ぶまでは入らない（AIR-9）');
  assert.deepEqual((await get()).candidates.map((c) => c.threadId).sort(), [thread.id, chat.id].sort());

  const { review } = await h.client.call('review.markOwn', { weekStart: week, threadId: thread.id, own: true });
  assert.deepEqual(review.ownEdits.map((e) => [e.threadId, e.marked, e.commits, e.reverts]), [[thread.id, true, 0, 0]]);
  assert.deepEqual(review.candidates.map((c) => c.threadId), [chat.id]);
  assert.deepEqual((await get()).ownEdits.map((e) => e.threadId), [thread.id], '数え直しても残る');

  const undone = (await h.client.call('review.markOwn', { weekStart: week, threadId: thread.id, own: false })).review;
  assert.deepEqual(undone.ownEdits, []);

  // その週に AI の作業が終わっていない会話は選べない
  const idle = await h.addThread(thread.projectId);
  await assert.rejects(h.client.call('review.markOwn', { weekStart: week, threadId: idle.id, own: true }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('review.markOwn', { weekStart: date(weekStartOf(Date.now()) - 7 * DAY), threadId: thread.id, own: true }), { code: 'ERR-002' });

  // ふりかえりの記録を消すと、選んだことも消える
  await h.client.call('review.markOwn', { weekStart: week, threadId: thread.id, own: true });
  await h.client.call('data.delete', { target: 'reviews', weekStart: week });
  assert.deepEqual((await get()).ownEdits, []);
});

test('Phase 2 を開けていなければ「自分で直した」は選べない（AT-072）', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await assert.rejects(h.client.call('review.markOwn', { weekStart: thisWeek(), threadId: thread.id, own: true }), { code: 'ERR-005' });
});
