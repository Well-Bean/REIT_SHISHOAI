/**
 * 振り返りの問い（FR-31、AT-025 の SHISHOAI の分、SC-11、約束11、D-56）。
 * 月1回まで・答えなくてよい。答えは問いの ID と選んだ答えだけを SODATEAI に送る。PC には印だけを残す。
 * 連携に価値があるか（KPI-9）は SODATEAI と TSUGIMO の両方を始めた人にだけ聞く。
 */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { MemorySecretStore } from '#runtime/secret-store';
import { Database } from '#runtime/database';
import { jstMonth } from '#runtime/reflections';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { Harness } from '../support/harness.ts';
import { linkByRpc } from '../support/links.ts';

async function start(t: TestContext, options: { phase2?: boolean; open?: ServiceId[]; login?: boolean; started?: boolean; achieved?: boolean; tsugimo?: boolean } = {}) {
  const auth = await FakeAccount.start(t);
  const sodateai: FakePartner = await FakePartner.start(t, 'sodateai', {
    started: options.started ?? true,
    ...(options.achieved && { trial: { questsLeft: 0, hasResult: true } }),
    accepts: (token) => auth.appKey(token, 'sodateai'),
  });
  const tsugimo: FakePartner = await FakePartner.start(t, 'tsugimo', { started: options.tsugimo ?? false, accepts: (token) => auth.appKey(token, 'tsugimo') });
  const open = options.open ?? ['sodateai'];
  const h = await Harness.start(t, {
    openPhase2: options.phase2 ?? true,
    accountUrl: auth.origin,
    accountSecrets: new MemorySecretStore(),
    serviceOrigins: { sodateai: sodateai.origin, tsugimo: tsugimo.origin },
    openServices: open,
  });
  if (options.login ?? true) {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
    // SHISHOAI 本体とサービスをつなぐ（D-58②。偽の認証サービスはすぐ許可する）
    await linkByRpc(h.client, ...(open));
    for (const id of open) await h.client.call('service.status', { service: id });
  }
  return { h, sodateai };
}

const month = () => jstMonth(Date.now());

test('Phase 2 を開けていなければ使えない（AT-072）', async (t) => {
  const { h } = await start(t, { phase2: false, login: false });
  await assert.rejects(h.client.call('reflection.get', {}), { code: 'ERR-005' });
  await assert.rejects(h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'applied_skill', answer: 'yes' }] }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('reflection.skip', { month: month() }), { code: 'ERR-005' });
});

test('ログインしていない・SODATEAI を始めていない・開けていなければ出さない', async (t) => {
  assert.equal((await (await start(t, { login: false })).h.client.call('reflection.get', {})).prompt, null);
  assert.equal((await (await start(t, { started: false })).h.client.call('reflection.get', {})).prompt, null);
  assert.equal((await (await start(t, { open: [] , login: false })).h.client.call('reflection.get', {})).prompt, null);
});

test('AT-025 月1回まで。答えは問いの ID と選んだ答えだけを送り、その月はもう出さない', async (t) => {
  const { h, sodateai } = await start(t);
  const { prompt } = await h.client.call('reflection.get', {});
  assert.deepEqual(prompt, { month: month(), trigger: 'monthly', questions: ['applied_skill'] });

  // 出していない問い・別の月・空は受けない
  await assert.rejects(h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'link_value', answer: 'yes' }] }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('reflection.answer', { month: '2020-01', answers: [{ questionId: 'applied_skill', answer: 'yes' }] }), { code: 'ERR-006' });
  await assert.rejects(h.client.call('reflection.answer', { month: month(), answers: [] }), { code: 'ERR-001' });
  assert.deepEqual(sodateai.state.reflections ?? [], []);

  await h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'applied_skill', answer: 'partly' }] });
  const sent = sodateai.state.reflections!;
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]!).sort(), ['answeredAt', 'answers', 'eventId', 'trigger']);
  assert.deepEqual(sent[0]!['answers'], [{ questionId: 'applied_skill', answer: 'partly' }]);
  assert.equal(sent[0]!['trigger'], 'monthly');
  assert.equal(sent[0]!['eventId'], `shishoai-reflection-${month()}`);

  // 今月はもう出さない。送り直しも、答えないもできない（もう出していない＝ERR-006）
  assert.equal((await h.client.call('reflection.get', {})).prompt, null);
  await assert.rejects(h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'applied_skill', answer: 'yes' }] }), { code: 'ERR-006' });
  await assert.rejects(h.client.call('reflection.skip', { month: month() }), { code: 'ERR-006' });
});

test('答えなくてよい：今回は答えないを押すと何も送らず、その月はもう出さない', async (t) => {
  const { h, sodateai } = await start(t);
  await h.client.call('reflection.skip', { month: month() });
  assert.equal((await h.client.call('reflection.get', {})).prompt, null);
  assert.deepEqual(sodateai.state.reflections ?? [], []);
});

test('体験を終えたときは trial_completed。両方を始めた人には連携の価値（KPI-9）も聞く', async (t) => {
  const { h, sodateai } = await start(t, { achieved: true, open: ['sodateai', 'tsugimo'], tsugimo: true });
  const { prompt } = await h.client.call('reflection.get', {});
  assert.deepEqual([prompt?.trigger, prompt?.questions], ['trial_completed', ['applied_skill', 'link_value']]);
  // 同じ問いを2回は受けない
  await assert.rejects(
    h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'link_value', answer: 'yes' }, { questionId: 'link_value', answer: 'no' }] }),
    { code: 'ERR-002' },
  );
  await h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'link_value', answer: 'yes' }] });
  assert.deepEqual(sodateai.state.reflections![0]!['answers'], [{ questionId: 'link_value', answer: 'yes' }]);
});

test('体験を終えたときの問いは1回だけ。次の月からは月1回の問い', async (t) => {
  const { h } = await start(t, { achieved: true });
  // 前の月に体験の問いを出した印があるとする
  const db = new Database(h.dbFile);
  db.run("INSERT INTO reflection_marks (month, trigger, status, marked_at) VALUES ('2020-01', 'trial_completed', 'skipped', 0)");
  db.close();
  assert.equal((await h.client.call('reflection.get', {})).prompt?.trigger, 'monthly');
});

test('SODATEAI につながらなければ ERR-121。印は付けず、もう一度答えられる', async (t) => {
  const { h, sodateai } = await start(t);
  sodateai.state.failNext = 1;
  await assert.rejects(h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'applied_skill', answer: 'yes' }] }), { code: 'ERR-121' });
  assert.ok((await h.client.call('reflection.get', {})).prompt);
  await h.client.call('reflection.answer', { month: month(), answers: [{ questionId: 'applied_skill', answer: 'yes' }] });
  assert.equal(sodateai.state.reflections!.length, 1);
});
