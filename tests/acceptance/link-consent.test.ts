/**
 * 連携の同意（FR-30、AT-024 の同意の分、API-CNS-01・02、D-56⑤）。
 * 同意の正は RE:IT アカウント。SHISHOAI は状態を読んで見せるだけで、同意を記録・送信しない。
 * 送った記録の一覧は、PC の週のふりかえりの送った印から読む。
 */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';
import { Harness } from '../support/harness.ts';

async function start(t: TestContext, options: { phase2?: boolean; login?: boolean } = {}) {
  const auth = await FakeAccount.start(t);
  const h = await Harness.start(t, {
    openPhase2: options.phase2 ?? true,
    accountUrl: auth.origin,
    accountSecrets: new MemorySecretStore(),
    serviceOrigins: { sodateai: 'http://127.0.0.1:9', tsugimo: 'http://127.0.0.1:9' },
    openServices: ['sodateai', 'tsugimo'],
  });
  if (options.login ?? true) {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
  }
  return { h, auth };
}

test('Phase 2 を開けていなければ使えない（AT-072）', async (t) => {
  const { h } = await start(t, { phase2: false, login: false });
  await assert.rejects(h.client.call('consent.status', {}), { code: 'ERR-005' });
  await assert.rejects(h.client.call('consent.history', {}), { code: 'ERR-005' });
});

test('ログインしていなければ状態は空で、RE:IT アカウントの画面だけ示す', async (t) => {
  const { h, auth } = await start(t, { login: false });
  assert.deepEqual(await h.client.call('consent.status', {}), { loggedIn: false, links: [], manageUrl: `${auth.origin}/links` });
  assert.deepEqual(auth.linkCalls, []);
});

test('AT-024 同意の状態は RE:IT アカウントから読み、SHISHOAI は同意を書かない', async (t) => {
  const { h, auth } = await start(t);
  assert.deepEqual(await h.client.call('consent.status', {}), {
    loggedIn: true,
    links: [{ pair: 'sodateai-tsugimo', on: false, usable: true }],
    manageUrl: `${auth.origin}/links`,
  });
  // 本人が RE:IT アカウントの画面で許すと、次に読んだときに変わる
  auth.links = [{ pair: 'sodateai-tsugimo', on: true, usable: true }, { pair: 'unknown-pair', on: true, usable: true }];
  const after = await h.client.call('consent.status', {});
  assert.deepEqual(after.links, [{ pair: 'sodateai-tsugimo', on: true, usable: true }], '知らない組は捨てる');
  // 読むだけ。RE:IT アカウントあての鍵で GET だけを送る
  assert.ok(auth.linkCalls.length >= 2);
  assert.ok(auth.linkCalls.every((c) => c.method === 'GET' && c.authorized));
});

test('RE:IT アカウントにつながらない・形が違えば ERR-121。鍵が断られたら取り直す', async (t) => {
  const { h, auth } = await start(t);
  auth.links = 'broken' as unknown as typeof auth.links;
  await assert.rejects(h.client.call('consent.status', {}), { code: 'ERR-121' });
  auth.links = [];
  // 覚えている鍵が無効になった：1回取り直して読める
  auth.accessTokens.clear();
  assert.deepEqual((await h.client.call('consent.status', {})).links, []);
});

test('送った記録の一覧は、週のふりかえりの送った印から読む（API-CNS-02）', async (t) => {
  const { h } = await start(t, { login: false });
  assert.deepEqual(await h.client.call('consent.history', {}), { items: [] });
  await assert.rejects(h.client.call('consent.history', { limit: 0 }), (e: { code?: string }) => e.code === 'ERR-002' || e.code === 'ERR-003');
});

test('読むだけの用事なので、RE:IT アカウントに断られてもログインは消さない（ERR-121）', async (t) => {
  const { h, auth } = await start(t);
  // 対象を断られる（覚えている鍵は配布の置き場の分と同じなので、無効にして取り直させる）。
  // どの相手も断られるときは、ログインは残して ERR-121。もう一方の相手に絞られた鍵（前の版）はログインし直してもらう（account.test.ts）
  auth.accessTokens.clear();
  for (const resource of auth.loginResources.flat()) auth.refuseResources.add(resource);
  await assert.rejects(h.client.call('consent.status', {}), { code: 'ERR-121' });
  assert.equal((await h.client.call('account.status', {})).status, 'logged_in');
});

// 上と会話を分ける：断るのを途中でやめると、裏で動いている Skills の確かめが「もう一方の相手に絞られた鍵」と見分けられず、ログインし直しになる
test('取り直した鍵も断られるときも、ログインは消さない（ERR-121）', async (t) => {
  const { h, auth } = await start(t);
  auth.linksAlwaysUnauthorized = true;
  await assert.rejects(h.client.call('consent.status', {}), { code: 'ERR-121' });
  assert.equal((await h.client.call('account.status', {})).status, 'logged_in');
});
