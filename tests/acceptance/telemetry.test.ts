/** 計測の同意と匿名の計測（FR-25、AT-021・062、JOB-06、API-SET-03・API-TEL-02） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TELEMETRY_FEATURES } from '#contracts/service';
import { Harness } from '../support/harness.ts';
import { Service } from '../support/service.ts';

const MINUTE = 60 * 1000;

async function setup(t: import('node:test').TestContext, extra: { now?: () => number } = {}) {
  const service = await Service.start(t);
  const h = await Harness.start(t, { apiUrl: `${service.url}/v1`, siteUrl: service.url, telemetryMs: 60_000, ...extra });
  return { h, service };
}

test('初めは聞いていない（null）。どちらかを押すまで何も記録せず、何も送らない（AT-021・062）', async (t) => {
  const { h, service } = await setup(t);
  assert.equal((await h.client.call('settings.get', {})).settings.telemetryConsent, null);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  await h.flushTelemetry();
  assert.deepEqual(service.rows('SELECT * FROM telemetry_events'), []);
});

test('協力しないを選ぶと、そのあとも何も送らない', async (t) => {
  const { h, service } = await setup(t);
  await h.client.call('telemetry.setConsent', { consent: false });
  assert.equal((await h.client.call('settings.get', {})).settings.telemetryConsent, false);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  await h.flushTelemetry();
  await h.restart();
  await h.flushTelemetry();
  assert.deepEqual(service.rows('SELECT * FROM telemetry_events'), []);
});

test('協力すると、決めた機能の名前と数だけが送られ、会話・ファイル名・フォルダ名は入らない（AT-021）', async (t) => {
  const { h, service } = await setup(t);
  await h.client.call('telemetry.setConsent', { consent: true });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '書いて 顧客名簿.txt 秘密のお願い' });
  const approval = await h.approval(thread.id);
  await h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' });
  await h.status(thread.id, 'completed');
  const plan = await h.client.call('today.get', {});
  const log = await h.client.call('today.record', { cards: plan.cards.map((c) => c.kind) });
  await h.client.call('today.record', { logId: log.logId, selectedKind: 'approval', selectedOrder: 0 });
  await h.flushTelemetry();

  const rows = service.rows<{ anon_device_id: string; feature: string; success: number; count: number; app_version: string; os: string }>(
    'SELECT anon_device_id, feature, success, count, app_version, os FROM telemetry_events ORDER BY feature',
  );
  const features = Object.fromEntries(rows.map((r) => [r.feature, r.count]));
  for (const name of ['chat.turn', 'onboarding.start', 'today.pick']) assert.ok(features[name], name);
  for (const name of Object.keys(features)) assert.ok((TELEMETRY_FEATURES as readonly string[]).includes(name), name);
  assert.equal(rows[0]!.app_version, '0.0.0-test');
  assert.ok(['mac', 'windows'].includes(rows[0]!.os));
  // 送った中身に、会話・ファイル名・フォルダ名が無い
  const all = JSON.stringify(service.rows('SELECT * FROM telemetry_events'));
  for (const word of ['秘密', '顧客名簿', '作業 フォルダ', h.folder, '試験']) assert.ok(!all.includes(word), word);

  // 送った分は PC から消え、もう一度送っても重ならない
  await h.flushTelemetry();
  assert.equal(service.rows('SELECT * FROM telemetry_events').length, rows.length);
});

test('最初の会話の答えが15分以内に届いたかを、1回だけ記録する（KPI-2）', async (t) => {
  let now = Date.now();
  const { h, service } = await setup(t, { now: () => now });
  await h.client.call('telemetry.setConsent', { consent: true });
  now += 16 * MINUTE;
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  await h.client.call('thread.send', { threadId: thread.id, text: 'もう一度' });
  await h.waitFor(() => h.events.filter((e) => e.type === 'thread' && e.data.status === 'completed').length >= 2, '2回目');
  await h.flushTelemetry();
  assert.deepEqual(service.rows("SELECT success, count FROM telemetry_events WHERE feature = 'onboarding.first_chat'"), [{ success: 0, count: 1 }]);
});

test('起動した回を数える。今日の段取りから始めたのは1回の起動で1回まで（KPI-14）', async (t) => {
  const { h, service } = await setup(t);
  await h.client.call('telemetry.setConsent', { consent: true });
  await h.restart();
  const log = await h.client.call('today.record', { cards: [] });
  await h.client.call('today.record', { logId: log.logId, selectedKind: 'resume', selectedOrder: 0 });
  const again = await h.client.call('today.record', { cards: [] });
  await h.client.call('today.record', { logId: again.logId, selectedKind: 'resume', selectedOrder: 0 });
  await h.flushTelemetry();
  const counts = Object.fromEntries(service.rows<{ feature: string; n: number }>('SELECT feature, SUM(count) AS n FROM telemetry_events GROUP BY feature').map((r) => [r.feature, r.n]));
  assert.equal(counts['app.launch'], 1);
  // キャラ別に KPI-13 を見るため、起動ごとに選んでいるキャラを数える（F-TEL-01。文言は送らない）
  assert.equal(counts['character.shisho'], 1);
  assert.equal(counts['today.pick'], 1);
});

test('記録を消す依頼：運営から消え、匿名端末 ID が新しくなる。つながらなければ ERR-121（MSG-C-015・MSG-I-031）', async (t) => {
  const { h, service } = await setup(t);
  await h.client.call('telemetry.setConsent', { consent: true });
  await h.flushTelemetry();
  const [before] = service.rows<{ anon_device_id: string }>('SELECT anon_device_id FROM telemetry_events');
  assert.ok(before);
  await h.client.call('telemetry.requestDelete', {});
  assert.deepEqual(service.rows('SELECT * FROM telemetry_events'), []);
  await h.restart();
  await h.flushTelemetry();
  const [after] = service.rows<{ anon_device_id: string }>('SELECT anon_device_id FROM telemetry_events');
  assert.ok(after && after.anon_device_id !== before.anon_device_id);

  await h.restart({ apiUrl: 'http://127.0.0.1:9/v1' });
  await assert.rejects(h.client.call('telemetry.requestDelete', {}), (e: { code?: string }) => e.code === 'ERR-121');
});

test('協力をやめると、たまっていた分は送らずに捨て、送った分は消す依頼を出す（AT-062）', async (t) => {
  const { h, service } = await setup(t);
  await h.client.call('telemetry.setConsent', { consent: true });
  await h.flushTelemetry();
  assert.ok(service.rows('SELECT * FROM telemetry_events').length > 0);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.client.call('telemetry.setConsent', { consent: false });
  await h.flushTelemetry();
  assert.deepEqual(service.rows('SELECT * FROM telemetry_events'), []);
});

test('同意の値は真偽だけ', async (t) => {
  const { h } = await setup(t);
  await assert.rejects(h.client.call('telemetry.setConsent', { consent: 'yes' as unknown as boolean }), (e: { code?: string }) => e.code === 'ERR-002');
});
