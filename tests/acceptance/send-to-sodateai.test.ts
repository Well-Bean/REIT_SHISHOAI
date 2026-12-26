/**
 * SODATEAI に残す（FR-29・FR-48、AT-046、API-REV-03、約束10。仮置き OQ-50）と、Phase 2 の開け閉め（D-56、AT-072）。
 * 送るのは本人が選んで「送る」を押したものだけで、AI だけで終わった依頼は候補に出ない。
 * 送った中身にファイルの本文・作業フォルダの中身・顧客の個人情報が無い（前・後・理由と、決まった項目だけ）。
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { weekStartOf } from '#runtime/weekly';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';
import { linkByRpc } from '../support/links.ts';

const date = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const thisWeek = () => date(weekStartOf(Date.now()));
const SECRET_BODY = '顧客の田中さんへの見積もり本文';

async function start(t: TestContext, options: { phase2?: boolean; open?: ServiceId[]; login?: boolean } = {}) {
  const auth = await FakeAccount.start(t);
  const partner: FakePartner = await FakePartner.start(t, 'sodateai', { accepts: (token) => auth.appKey(token, 'sodateai') });
  const h = await Harness.start(t, {
    openPhase2: options.phase2 ?? true,
    accountUrl: auth.origin,
    accountSecrets: new MemorySecretStore(),
    serviceOrigins: { sodateai: partner.origin },
    openServices: options.open ?? ['sodateai'],
  });
  if (options.login ?? true) {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
    // SHISHOAI 本体とサービスをつなぐ（D-58②。偽の認証サービスはすぐ許可する）
    await linkByRpc(h.client, ...(options.open ?? ['sodateai']));
  }
  return { h, partner };
}

/** 本人が「自分で直した」と選んだ会話と、AI が書いただけで終わった会話を1つずつ作る。コミットしただけでは入らない（D-70⑤） */
async function edits(h: Harness) {
  git(h.folder, 'init', '-b', 'main');
  git(h.folder, 'config', 'user.name', 't');
  git(h.folder, 'config', 'user.email', 't@example.com');
  writeFileSync(join(h.folder, 'a.txt'), '1\n');
  git(h.folder, 'add', '.');
  git(h.folder, 'commit', '-m', 'first');
  const own = await h.newThread();
  await h.trustFolder(own.projectId);
  const write = async (threadId: string, text: string) => {
    const send = h.client.call('thread.send', { threadId, text });
    await h.client.call('approval.respond', { approvalId: (await h.approval(threadId)).id, decision: 'approve' });
    await send;
    await h.status(threadId, 'completed');
  };
  await write(own.id, `書いて 見積もり.txt ${SECRET_BODY}`);
  await h.client.call('git.commit', { threadId: own.id, message: '直した' });
  const aiOnly = await h.addThread(own.projectId);
  await write(aiOnly.id, `書いて b.txt ${SECRET_BODY}`);
  assert.deepEqual((await h.client.call('review.get', { weekStart: thisWeek() })).review.ownEdits, [], 'コミットしただけの会話は、選ぶまで入らない');
  const { review } = await h.client.call('review.markOwn', { weekStart: thisWeek(), threadId: own.id, own: true });
  return { own, aiOnly, review };
}

const text = { before: 'AI は値引きの理由を書いていなかった', after: '値引きの理由を一文足した', reason: '相手が社内で説明しやすくするため' };

test('Phase 2 か SODATEAI が閉じていれば送れない（AT-072、D-56）', async (t) => {
  const closed = await start(t, { phase2: false, login: false });
  await assert.rejects(closed.h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: '01JABCDEFGHJKMNPQRSTVWXYZ0', ...text }), { code: 'ERR-005' });

  const noService = await start(t, { open: [] });
  const { own } = await edits(noService.h);
  await assert.rejects(noService.h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text }), { code: 'ERR-005' });
  assert.deepEqual(noService.partner.state.experiences, []);
});

test('ログインしていなければ ERR-120。入力は画面に残る（SC-08 PT-04）', async (t) => {
  const { h, partner } = await start(t, { login: false });
  const { own } = await edits(h);
  await assert.rejects(h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text }), { code: 'ERR-120' });
  assert.deepEqual(partner.state.experiences, []);
});

test('AT-046 本人が選んで送ったものだけが届き、中身は前・後・理由だけ。AI だけで終わった依頼は送れない', async (t) => {
  const { h, partner } = await start(t);
  const { own, aiOnly, review } = await edits(h);
  assert.deepEqual(review.ownEdits.map((e) => e.threadId), [own.id], 'AI だけで終わった会話は候補に出ない（AIR-9）');

  // 候補に無いもの・理由が空のものは送らない
  await assert.rejects(h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: aiOnly.id, ...text }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text, reason: '  ' }), { code: 'ERR-116' });
  assert.deepEqual(partner.state.experiences, [], '押すまでは何も送らない');

  // 連打しても1回だけ（SC-08 PT-07）
  const [a, b] = await Promise.all([
    h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text }),
    h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text }),
  ]);
  assert.equal(a.sentAt, b.sentAt);
  assert.equal(partner.state.experiences.length, 1);
  const [sent] = partner.state.experiences;
  assert.deepEqual(Object.keys(sent!).sort(), ['after', 'before', 'eventId', 'reason', 'sentAt']);
  assert.deepEqual([sent!['before'], sent!['after'], sent!['reason']], [text.before, text.after, text.reason]);
  assert.match(String(sent!['eventId']), /^.{1,64}$/);
  // ファイルの本文・ファイル名・フォルダ・プロジェクト名・会話の題名は送らない
  const raw = JSON.stringify(sent);
  for (const secret of [SECRET_BODY, '見積もり.txt', h.folder, '試験', own.title]) assert.ok(!raw.includes(secret), `${secret} を送っていない`);

  // 送った印は数え直しても残る
  const after = (await h.client.call('review.get', { weekStart: thisWeek() })).review;
  assert.deepEqual(after.ownEdits.map((e) => e.sentToSodateai), [true]);
  // 送った記録の一覧（FR-30、API-CNS-02）に出る
  assert.deepEqual((await h.client.call('consent.history', {})).items.map((r) => [r.weekStart, r.threadId]), [[thisWeek(), own.id]]);

  // 送り直しても SODATEAI では1件（同じ eventId）
  await h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text });
  assert.equal(partner.state.experiences.length, 1);

  // 会話を消しても「送った記録」には残る（SODATEAI にはもう届いている）
  await h.client.call('thread.delete', { threadId: own.id });
  await h.client.call('review.get', { weekStart: thisWeek() });
  assert.deepEqual((await h.client.call('consent.history', {})).items.map((r) => r.threadId), [own.id]);
});

test('SODATEAI につながらなければ ERR-121。印は付けず、自動で送り直さない（SC-08 PT-05）', async (t) => {
  const { h, partner } = await start(t);
  const { own } = await edits(h);
  partner.state.failNext = 1;
  await assert.rejects(h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text }), { code: 'ERR-121' });
  await delay(200);
  assert.deepEqual(partner.state.experiences, []);
  assert.deepEqual((await h.client.call('review.get', { weekStart: thisWeek() })).review.ownEdits.map((e) => e.sentToSodateai), [false]);
  // もう一度押せば送れる
  await h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text });
  assert.equal(partner.state.experiences.length, 1);
});

test('AT-076 KPI-15 の計測：同意した端末で、ログインしてふりかえりを開いた・送ったの回数だけを数える', async (t) => {
  const { h, partner } = await start(t);
  const { own } = await edits(h);
  await h.client.call('service.status', { service: 'sodateai' });
  // 同意の前に開いても数えず、1回だけの印も使い切らない
  await h.client.call('review.get', { weekStart: thisWeek(), open: true });
  await h.client.call('telemetry.setConsent', { consent: true });
  // SODATEAI を始めていない人は分母に入れない（送っても受け取られない）
  partner.state.started = false;
  await h.client.call('service.status', { service: 'sodateai' });
  await h.client.call('review.get', { weekStart: thisWeek(), open: true });
  partner.state.started = true;
  await h.client.call('service.status', { service: 'sodateai' });
  await h.client.call('review.get', { weekStart: thisWeek(), open: true });
  await h.client.call('review.get', { weekStart: thisWeek(), open: true });
  await h.client.call('review.sendToGrow', { weekStart: thisWeek(), threadId: own.id, ...text });
  const db = new Database(h.dbFile);
  const rows = db.all<{ feature: string; count: number }>("SELECT feature, count FROM telemetry_queue WHERE feature LIKE 'review.%' ORDER BY feature");
  db.close();
  // 開いたのは1回の起動で1回。中身は数えない
  assert.deepEqual(rows.map((r) => [r.feature, r.count]), [['review.open', 1], ['review.sent', 1]]);
});
