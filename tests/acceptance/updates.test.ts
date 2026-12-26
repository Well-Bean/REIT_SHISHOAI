/** 新しい版の案内（FR-1、AT-001、API-UPD-01〜03、D-19：自動では入れ替えない） */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Harness } from '../support/harness.ts';
import { Service } from '../support/service.ts';

const release = (version: string, more: object = {}) =>
  JSON.stringify({ version, notes: ['速くなりました', 'ヘルプを足しました', '直しました'], downloadPage: 'https://evil.example.com/', ...more });

async function setup(t: TestContext) {
  const service = await Service.start(t);
  const h = await Harness.start(t, { siteUrl: service.url });
  return { h, service };
}

test('新しい版があれば、版と3行の説明を返す。開く先は公式のダウンロードページだけ', async (t) => {
  const { h, service } = await setup(t);
  service.r2.files['releases/stable/latest.json'] = release('0.2.0');
  const { current, update } = await h.client.call('app.checkUpdate', {});
  assert.equal(current, '0.0.0-test');
  assert.deepEqual(update, { version: '0.2.0', notes: ['速くなりました', 'ヘルプを足しました', '直しました'], critical: false, channel: 'stable' });
  // 配った情報に別の場所が書いてあっても、画面には渡さない（開く先は Electron が決める）
  assert.ok(!JSON.stringify(update).includes('evil'));
});

test('「あとで」を押した版は、次の起動まで出さない。もっと新しい版が出たらすぐ出す（AT-001、SC-15 EV-08）', async (t) => {
  const { h, service } = await setup(t);
  service.r2.files['releases/stable/latest.json'] = release('0.2.0');
  await h.client.call('app.dismissUpdate', { version: '0.2.0' });
  assert.equal((await h.client.call('app.checkUpdate', {})).update, null);
  // 次の起動では、同じ版をまた知らせる
  await h.restart();
  assert.equal((await h.client.call('app.checkUpdate', {})).update?.version, '0.2.0');
  await h.client.call('app.dismissUpdate', { version: '0.2.0' });
  service.r2.files['releases/stable/latest.json'] = release('0.3.0');
  assert.equal((await h.client.call('app.checkUpdate', {})).update?.version, '0.3.0');
});

test('今の版が支える範囲より古いときは、「あとで」を押しても毎回出す', async (t) => {
  const { h, service } = await setup(t);
  service.r2.files['releases/stable/latest.json'] = release('0.2.0', { minSupported: '0.1.0' });
  await h.client.call('app.dismissUpdate', { version: '0.2.0' });
  const { update } = await h.client.call('app.checkUpdate', {});
  assert.equal(update?.critical, true);
});

test('先行版を選ぶと先行の系統を見る。同じか古い版・つながらない・壊れた情報なら何も出さない', async (t) => {
  const { h, service } = await setup(t);
  service.r2.files['releases/stable/latest.json'] = release('0.0.0-test');
  service.r2.files['releases/beta/latest.json'] = release('0.2.0-beta.1');
  assert.equal((await h.client.call('app.checkUpdate', {})).update, null);
  const { settings } = await h.client.call('settings.get', {});
  await h.client.call('settings.update', { version: settings.version, updateChannel: 'beta' });
  assert.deepEqual((await h.client.call('app.checkUpdate', {})).update?.channel, 'beta');
  service.r2.files['releases/beta/latest.json'] = '{"version":"x"}';
  assert.equal((await h.client.call('app.checkUpdate', {})).update, null);
  await h.restart({ siteUrl: 'http://127.0.0.1:9' });
  assert.equal((await h.client.call('app.checkUpdate', {})).update, null);
});
