/**
 * 週のふりかえり（FR-47、AT-045、API-REV-01・02、SC-17）と、Phase 2 の開け閉め（D-56、AT-072・AT-075）。
 * 数字はその週の会話の記録と一致し、文章のまとめは本人が押したときだけ AI に頼む。AI だけで終わった会話は「自分で手を入れたもの」に出さない（AIR-9）。
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { WeeklyReviewTodayCard } from '#contracts/dto';
import { weekStartOf } from '#runtime/weekly';
import { git } from '../support/git.ts';
import { Harness, type HarnessOptions } from '../support/harness.ts';
import { ScriptAdapter } from '../support/script-adapter.ts';

const DAY = 24 * 60 * 60 * 1000;
const date = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** 会話の記録が付く「今週」の月曜 */
const thisWeek = () => date(weekStartOf(Date.now()));
/** 今週を「先週」と見る時計（今日の段取りのカードを試す） */
const nextWeekClock = () => Date.now() + 7 * DAY;

async function done(h: Harness, threadId: string, text: string): Promise<void> {
  await h.client.call('thread.send', { threadId, text });
  await h.status(threadId, 'completed');
}

async function withGit(t: TestContext, options: HarnessOptions = {}) {
  const h = await Harness.start(t, { openPhase2: true, ...options });
  git(h.folder, 'init', '-b', 'main');
  git(h.folder, 'config', 'user.name', 't');
  git(h.folder, 'config', 'user.email', 't@example.com');
  writeFileSync(join(h.folder, 'a.txt'), '1\n');
  git(h.folder, 'add', '.');
  git(h.folder, 'commit', '-m', 'first');
  const thread = await h.newThread();
  await h.trustFolder(thread.projectId);
  return { h, thread };
}

test('Phase 2 を開けていなければ、週のふりかえりは呼べず、今日の段取りにも出ない（AT-072）', async (t) => {
  const h = await Harness.start(t, { now: nextWeekClock });
  const thread = await h.newThread();
  await done(h, thread.id, 'やあ');
  await assert.rejects(h.client.call('review.get', {}), { code: 'ERR-005' });
  await assert.rejects(h.client.call('review.summarize', { weekStart: thisWeek(), version: 1 }), { code: 'ERR-005' });
  assert.ok((await h.client.call('today.get', {})).cards.every((c) => c.kind !== 'weekly_review'));
  // 消すことは閉じていてもできる
  assert.deepEqual(await h.client.call('data.delete', { target: 'reviews' }), { ok: true });
});

test('片づいた数とプロジェクトごとの数は、その週の会話の記録と一致する。AI だけで終わった会話は候補に出さない（AT-045）', async (t) => {
  const h = await Harness.start(t, { openPhase2: true });
  const a = await h.newThread();
  await done(h, a.id, '一つ目');
  await done(h, a.id, '二つ目');
  const b = await h.addThread(a.projectId);
  await done(h, b.id, '三つ目');
  // 失敗した依頼は「片づいた」に数えない
  await h.client.call('thread.send', { threadId: b.id, text: '落ちて' });
  await h.status(b.id, 'failed');

  const { review } = await h.client.call('review.get', { weekStart: thisWeek() });
  // 会話の記録を数え直して比べる
  let completed = 0;
  for (const id of [a.id, b.id]) completed += (await h.history(id)).filter((e) => e.kind === 'status' && e.payload.status === 'completed').length;
  assert.equal(review.doneCount, completed);
  assert.equal(review.doneCount, 3);
  assert.deepEqual(review.projects, [{ projectId: a.projectId, name: '試験', done: 3 }]);
  assert.deepEqual(review.ownEdits, []);
  assert.equal(review.summary, null);
  assert.equal(review.weekStart, thisWeek());
  assert.equal(review.weekEnd, date(weekStartOf(Date.now()) + 6 * DAY + 12 * 60 * 60 * 1000));

  // 同じなら版は進まない。増えたら進む
  assert.equal((await h.client.call('review.get', { weekStart: thisWeek() })).review.version, review.version);
  await done(h, a.id, '四つ目');
  const again = (await h.client.call('review.get', { weekStart: thisWeek() })).review;
  assert.equal(again.doneCount, 4);
  assert.equal(again.version, review.version + 1);

  // 前の週には入らない。月曜でない日・日付でないものは断る
  assert.equal((await h.client.call('review.get', { weekStart: date(weekStartOf(Date.now()) - 7 * DAY) })).review.doneCount, 0);
  await assert.rejects(h.client.call('review.get', { weekStart: date(weekStartOf(Date.now()) + DAY) }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('review.get', { weekStart: '2026-13-01' }), { code: 'ERR-002' });
});

test('本人が元に戻した会話は「自分で手を入れたもの」になる。AI の変更をコミットしただけの会話は候補にとどめる（AT-100、D-70⑤）', async (t) => {
  const { h, thread } = await withGit(t);
  // AI が書いて、本人がコミットした会話
  const send = h.client.call('thread.send', { threadId: thread.id, text: '書いて a.txt 2' });
  const approval = await h.approval(thread.id);
  await h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' });
  await send;
  await h.status(thread.id, 'completed');
  await h.client.call('git.commit', { threadId: thread.id, message: '直した' });
  // AI が書いただけで終わった会話
  const aiOnly = await h.addThread(thread.projectId);
  const send2 = h.client.call('thread.send', { threadId: aiOnly.id, text: '書いて b.txt 3' });
  await h.client.call('approval.respond', { approvalId: (await h.approval(aiOnly.id)).id, decision: 'approve' });
  await send2;
  await h.status(aiOnly.id, 'completed');

  const { review } = await h.client.call('review.get', { weekStart: thisWeek() });
  assert.equal(review.doneCount, 2);
  assert.deepEqual(review.ownEdits, []);
  assert.deepEqual(
    review.candidates.map((e) => [e.threadId, e.commits, e.reverts, e.files]).sort(),
    [[thread.id, 1, 0, 1], [aiOnly.id, 0, 0, 0]].sort(),
  );
  await h.client.call('changes.revert', { threadId: aiOnly.id, turnNo: 1 });
  const after = (await h.client.call('review.get', { weekStart: thisWeek() })).review;
  assert.deepEqual(after.ownEdits.map((e) => [e.threadId, e.reverts, e.marked, e.sentToSodateai]), [[aiOnly.id, 1, false, false]]);
  assert.deepEqual(after.candidates.map((e) => e.threadId), [thread.id]);
});

test('今日の段取りの奥に1枚。開くと外れ、数字は PC の中に残る。消せる（2.4.14、DM-16）', async (t) => {
  const h = await Harness.start(t, { openPhase2: true, now: nextWeekClock });
  // 先週に何も無ければ出さない
  assert.ok((await h.client.call('today.get', {})).cards.every((c) => c.kind !== 'weekly_review'));
  const thread = await h.newThread();
  await done(h, thread.id, 'やあ');
  await h.client.call('thread.open', { threadId: thread.id });
  const plan = await h.client.call('today.get', {});
  const card = plan.cards.at(-1) as WeeklyReviewTodayCard;
  assert.deepEqual(card, { kind: 'weekly_review', weekStart: thisWeek(), doneCount: 1 });

  const { review } = await h.client.call('review.get', { open: true });
  assert.equal(review.weekStart, thisWeek());
  assert.ok(review.openedAt);
  assert.ok((await h.client.call('today.get', {})).cards.every((c) => c.kind !== 'weekly_review'));
  assert.equal((await h.client.call('data.summary', {})).reviews.count, 1);

  // Phase 2 を閉じても残る（AT-075）
  await h.restart({ openPhase2: false });
  assert.equal((await h.client.call('data.summary', {})).reviews.count, 1);
  await h.client.call('data.delete', { target: 'reviews', weekStart: thisWeek() });
  assert.equal((await h.client.call('data.summary', {})).reviews.count, 0);
});

test('まとめは本人が押したときだけ、読むだけで AI に頼み、数字と題名だけを渡す（API-REV-02）', async (t) => {
  const told: { text: string; mode: string }[] = [];
  const script = new ScriptAdapter({
    'しないでください。': (_folder, ctx) => {
      told.push({ text: ctx.text, mode: ctx.permissionMode });
      ctx.emit({ kind: 'assistant_message', payload: { itemId: 's1', delta: '一\n二\n\n三\n四\n五' } });
    },
  });
  const h = await Harness.start(t, { openPhase2: true, adapters: () => [script] });
  const thread = await h.newThread();
  await done(h, thread.id, '見積もりの下書き');
  const { review } = await h.client.call('review.get', { weekStart: thisWeek() });
  assert.equal(told.length, 0, '開いただけでは頼まない');

  await assert.rejects(h.client.call('review.summarize', { weekStart: thisWeek(), version: review.version + 1 }), { code: 'ERR-007' });
  const { summary } = await h.client.call('review.summarize', { weekStart: thisWeek(), version: review.version });
  assert.equal(summary, '一\n二\n三\n四');
  assert.equal(told.length, 1);
  assert.equal(told[0]!.mode, 'read_only');
  assert.match(told[0]!.text, /AI の作業が終わった依頼：1 件/);
  assert.doesNotMatch(told[0]!.text, /見積もりの下書き/, '依頼の中身は渡さない');
  const after = (await h.client.call('review.get', { weekStart: thisWeek() })).review;
  assert.equal(after.summary, summary);
  assert.equal(after.version, review.version + 1);
  // もう一度押しても頼み直さない
  assert.equal((await h.client.call('review.summarize', { weekStart: thisWeek(), version: after.version })).summary, summary);
  assert.equal(told.length, 1);
  // 会話は増えない
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 1);
});
