/**
 * 運営ダッシュボードの Phase 2 の KPI（AT-025・AT-076、FR-32、KPI-7・9・15、D-56⑦）。
 * KPI-15 は計測に同意した端末の数だけで出し、送った中身は使わない。KPI-9 は SODATEAI の振り返りの答えの人数（約束9）から出す。
 * KPI-7 は SODATEAI が測るので、ここでは数字を出さない。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ulid } from '#core/ulid';
import { accessToken, Service } from '../support/service.ts';

const DAY = 24 * 60 * 60 * 1000;
const jst = (ms: number) => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
type Item = { id: string; value: number | null; numerator: number; denominator: number; target: number; note?: string };

function setup() {
  const s = new Service();
  const send = (id: string, events: { date: string; feature: string }[]) =>
    s.call('/v1/telemetry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ anonDeviceId: id, appVersion: '0.2.0', os: 'windows', events: events.map((e) => ({ success: true, count: 1, ...e })) }),
    });
  const kpis = async (range = '30d') => {
    const response = await s.call(`/v1/admin/kpi?range=${range}`, { headers: { 'cf-access-jwt-assertion': accessToken('admin@example.com') } });
    assert.equal(response.status, 200);
    return Object.fromEntries(((await response.json()) as { items: Item[] }).items.map((k) => [k.id, k])) as Record<string, Item>;
  };
  return { s, send, kpis };
}

test('AT-076 KPI-15：SODATEAI にログインしてふりかえりを開いた端末のうち、送った端末の割合が目標と並んで出る', async () => {
  const { s, send, kpis } = setup();
  const day = jst(s.now - DAY);
  const devices = Array.from({ length: 6 }, () => ulid());
  for (const [i, id] of devices.entries()) {
    const res = await send(id, [{ date: day, feature: 'review.open' }, ...(i < 3 ? [{ date: day, feature: 'review.sent' }] : [])]);
    assert.equal(res.ok, true);
  }
  // 開かずに送ったことになっている端末は分母にも分子にも入れない
  await send(ulid(), [{ date: day, feature: 'review.sent' }]);
  const k = (await kpis())['KPI-15']!;
  assert.deepEqual([k.numerator, k.denominator, k.value, k.target], [3, 6, 0.5, 0.3]);
  // 通行証が無ければ SODATEAI の数字は読まずに、そう書く
  assert.match(k.note ?? '', /未設定/);
  assert.deepEqual(s.funnelCalls, []);
});

test('AT-025 KPI-9 は SODATEAI の振り返りの答えから出し、KPI-7 は SODATEAI の運営画面を案内する', async () => {
  const { s, kpis } = setup();
  s.env.SODATEAI_STATS_CLIENT_ID = 'stats-id';
  s.env.SODATEAI_STATS_CLIENT_SECRET = 'stats-secret';
  const today = jst(s.now);
  const month = today.slice(0, 7);
  const thisMonth = `${month}-01..${today}`;
  const items = await kpis(thisMonth);
  assert.deepEqual([items['KPI-9']!.numerator, items['KPI-9']!.denominator, items['KPI-9']!.value, items['KPI-9']!.target], [6, 10, 0.6, 0.6]);
  assert.match(items['KPI-15']!.note ?? '', new RegExp(`受け取った人数（月ごと）：${month} 7`));
  assert.equal(items['KPI-7']!.value, null);
  assert.match(items['KPI-7']!.note ?? '', /SODATEAI/);
  // 月は日本時間。通行証は Access の見出しで渡す
  assert.equal(s.funnelCalls.length, 1);
  assert.match(s.funnelCalls[0]!.url, new RegExp(`month=${month}$`));

  // どれかが5人未満なら出さない
  s.funnel = { desktopSenders: null, linkValue: { yes: 6, partly: null, no: 0 } };
  const few = await kpis(thisMonth);
  assert.equal(few['KPI-9']!.value, null);
  assert.match(few['KPI-9']!.note ?? '', /5人未満/);
  assert.match(few['KPI-15']!.note ?? '', /5人未満/);

  // SODATEAI が止まっていても、ダッシュボードは出る
  s.funnel = 'down';
  const down = await kpis(thisMonth);
  assert.equal(down['KPI-9']!.value, null);
  assert.match(down['KPI-9']!.note ?? '', /読めませんでした/);
  // 形が違う答えは使わない
  s.funnel = { desktopSenders: 'x', linkValue: { yes: 1 } };
  assert.match((await kpis(thisMonth))['KPI-9']!.note ?? '', /読めませんでした/);
  // 転送には従わない（通行証を別の場所へ渡さない）
  s.funnel = 'redirect';
  assert.match((await kpis(thisMonth))['KPI-9']!.note ?? '', /読めませんでした/);

  // 期間が月をまたぐときは月ごとに聞いて答えを足す。期間の月を名札にする
  s.funnel = { desktopSenders: 7, linkValue: { yes: 6, partly: 2, no: 2 } };
  s.funnelCalls.length = 0;
  const two = await kpis('2026-10-20..2026-11-10');
  assert.deepEqual(s.funnelCalls.map((c) => new URL(c.url).searchParams.get('month')), ['2026-10', '2026-11']);
  assert.deepEqual([two['KPI-9']!.numerator, two['KPI-9']!.denominator, two['KPI-9']!.value], [12, 20, 0.6]);
  assert.match(two['KPI-9']!.note ?? '', /2026-10〜2026-11/);
  assert.match(two['KPI-15']!.note ?? '', /2026-10 7・2026-11 7/);
  // 長い期間でも聞くのは終わりから6か月まで
  s.funnelCalls.length = 0;
  await kpis('2025-01-01..2026-11-30');
  assert.deepEqual(s.funnelCalls.map((c) => new URL(c.url).searchParams.get('month')), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);

  // 画面にも出る
  s.funnel = { desktopSenders: 7, linkValue: { yes: 6, partly: 2, no: 2 } };
  const html = await (await s.call('/admin', { headers: { 'cf-access-jwt-assertion': accessToken('admin@example.com') } })).text();
  assert.match(html, /KPI-15/);
  assert.match(html, /KPI-9/);
  assert.match(html, /目標 30%/);
});

test('AT-102 サービス別の人数：SODATEAI は流入元ごと・月ごとに出し、5人未満は数を出さない。TSUGIMO は「まだ読めません」（FR-23、D-70⑦）', async () => {
  const s = new Service();
  const today = jst(s.now);
  const month = today.slice(0, 7);
  const admin = async (path: string) => s.call(path, { headers: { 'cf-access-jwt-assertion': accessToken('admin@example.com') } });
  const services = async () => ((await (await admin(`/v1/admin/kpi?range=${month}-01..${today}`)).json()) as { services: { service: string; state: string; months: { month: string; channels: unknown }[] }[] }).services;
  const section = async () => /<h2>サービス別の人数<\/h2>[\s\S]*?<h2>ダウンロード/.exec(await (await admin('/admin?range=7d')).text())![0];

  // 通行証が無ければ 0 と書かない
  assert.deepEqual((await services()).map((x) => [x.service, x.state]), [['SODATEAI', 'unset'], ['TSUGIMO', 'none']]);
  assert.match(await section(), /通行証が未設定[\s\S]*まだ読めません/);
  assert.doesNotMatch(await section(), /<td>0<\/td>/);

  s.env.SODATEAI_STATS_CLIENT_ID = 'stats-id';
  s.env.SODATEAI_STATS_CLIENT_SECRET = 'stats-secret';
  const base = { desktopSenders: 7, linkValue: { yes: 6, partly: 2, no: 2 }, aggregatedThrough: today };
  s.funnel = {
    ...base,
    channels: [
      { channel: 'shishoai', registered: 31, trialStarted: 22, trialCompleted: null, paid: 0 },
      { channel: 'web', registered: 40, trialStarted: 18, trialCompleted: 9, paid: null },
    ],
  };
  const calls = s.funnelCalls.length;
  const [sodateai] = await services();
  assert.equal(s.funnelCalls.length - calls, 1, '同じ月を2度聞かない');
  assert.deepEqual(sodateai, { service: 'SODATEAI', state: 'ok', months: [{ month, channels: s.funnel['channels'] }] });
  const html = await section();
  assert.match(html, /SHISHOAI から<\/td><td>31<\/td><td>22<\/td><td>5人未満<\/td><td>0<\/td>/);
  assert.match(html, /Web から<\/td><td>40<\/td><td>18<\/td><td>9<\/td><td>5人未満<\/td>/);
  assert.doesNotMatch(html, /71|合計/, '流入元やサービスを足した数を出さない');
  assert.match(html, /TSUGIMO[\s\S]*まだ読めません/);

  // その月の集計がまだ無いときは、0 で返ってきても 0 人とは書かない
  s.funnel = { ...base, aggregatedThrough: null, channels: [{ channel: 'web', registered: 0, trialStarted: 0, trialCompleted: 0, paid: 0 }] };
  assert.match(await section(), /まだ集計がありません/);
  assert.doesNotMatch(await section(), /<td>0<\/td>/);

  // 形が違うもの・差し込みは使わない。ほかの指標は止めない
  for (const channels of [undefined, 'x', [], [{ channel: '<b>x</b>', registered: 1, trialStarted: 1, trialCompleted: 1, paid: 1 }], [{ channel: 'web', registered: -1, trialStarted: 1, trialCompleted: 1, paid: 1 }], [null]]) {
    s.funnel = { ...base, channels };
    assert.match(await section(), /読めませんでした/);
    assert.doesNotMatch(await section(), /<b>x/);
  }
  const items = ((await (await admin(`/v1/admin/kpi?range=${month}-01..${today}`)).json()) as { items: Item[] }).items;
  assert.equal(items.find((k) => k.id === 'KPI-9')!.value, 0.6);
  s.funnel = 'down';
  assert.match(await section(), /数字を読めませんでした/);
});
