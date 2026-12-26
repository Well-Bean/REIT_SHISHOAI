/**
 * SODATEAI・TSUGIMO を呼ぶ共通の部品（API-SVC-03、約束2・3、SR-3、D-51）。
 * 偽の認証サービスが出した鍵で、偽のサービスを両方とも同じ試験で呼ぶ。
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry, type ServiceId, type ServiceStatus } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { ServiceClient, toPlanStatus } from '#runtime/service-client';
import { Store } from '#runtime/store';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { link, makeLinks } from '../support/links.ts';

const NOW = Date.parse('2026-12-12T00:00:00Z');

async function setup(t: TestContext, login = true, open: readonly ServiceId[] = SERVICE_IDS) {
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of SERVICE_IDS) {
    // その偽のサービスあてに出された鍵だけを受ける（片方の鍵でもう片方を呼べない、SR-3）
    partners[id] = await FakePartner.start(t, id, { accepts: (token) => auth.appKey(token, id) });
  }
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = new Store(db);
  const lines: string[] = [];
  const log = new Logger((line) => lines.push(line));
  const account = new Account({ origin: auth.origin, secrets: new MemorySecretStore(), log, publish: () => {} });
  t.after(() => account.dispose());
  const registry = new ServiceRegistry(Object.fromEntries(SERVICE_IDS.map((id) => [id, partners[id].origin])), open);
  const links = makeLinks(account, registry, { log });
  const client = new ServiceClient({ account, links, registry, store, log, now: () => NOW });
  if (login) {
    const { url, done } = await account.begin('shishoai');
    await auth.browse(url);
    await done;
    await link(links, ...registry.openIds());
  }
  return { auth, partners, store, lines, account, links, client };
}

test('ログインしていなければ、どのサービスにも問い合わせず null', async (t) => {
  const { client, partners } = await setup(t, false);
  for (const id of SERVICE_IDS) {
    assert.equal(await client.status(id), null);
    assert.equal(await client.today(id), null);
    assert.deepEqual(partners[id].requests, []);
  }
});

test('閉じたサービス（D-53）には、ログインしていても問い合わせず、写しも見せない', async (t) => {
  const { client, partners, store } = await setup(t, true, ['sodateai']);
  partners.tsugimo.state.started = true;
  assert.equal(await client.status('tsugimo'), null);
  assert.equal(await client.today('tsugimo'), null);
  assert.deepEqual(partners.tsugimo.requests, []);
  // 開いていたころの写しが残っていても出さない
  store.putServiceStatus({ service: 'tsugimo', started: true, planStatus: 'paid', contract: 'paid', trial: null, checkedAt: new Date(NOW).toISOString() });
  assert.equal(client.cached('tsugimo'), null);
  // 開いているサービスはこれまでどおり
  partners.sodateai.state.started = true;
  assert.equal((await client.status('sodateai'))?.started, true);
});

for (const id of SERVICE_IDS) {
  test(`${id}：利用状態を取って写しを残し、ログアウトで消す（API-SVC-03・02、TBL-011）`, async (t) => {
    const { client, partners, store } = await setup(t);
    partners[id].state.trial = { questsLeft: 1, hasResult: false };
    partners[id].state.started = true;
    const snapshot = await client.status(id);
    assert.deepEqual(snapshot, {
      service: id,
      started: true,
      planStatus: 'free',
      contract: 'free',
      trial: { questsLeft: 1, hasResult: false },
      checkedAt: new Date(NOW).toISOString(),
    });
    assert.deepEqual(client.cached(id), snapshot);
    partners[id].state.paid = true;
    assert.equal((await client.status(id))?.planStatus, 'paid');
    assert.equal(store.getServiceStatus(id)?.planStatus, 'paid');
    // もう一方のサービスの写しは作らない
    assert.equal(client.cached(SERVICE_IDS.find((x) => x !== id)!), null);
    client.forget();
    assert.equal(client.cached(id), null);
  });

  test(`${id}：今日の要約を取り、よそへのリンクは捨てる（約束3・6）`, async (t) => {
    const { client, partners } = await setup(t);
    partners[id].state.today = [
      { title: '今日の仕事', dueOn: '2026-12-12', path: '/work/1' },
      { title: 'よそ', path: 'https://evil.example/x' },
    ];
    assert.deepEqual(await client.today(id), { count: 2, items: [{ title: '今日の仕事', dueOn: '2026-12-12', url: `${partners[id].origin}/work/1` }] });
  });

  test(`${id}：つながらない・形が違うときは ERR-121（サービス名入り）。前の写しは残る`, async (t) => {
    const { client, partners, lines } = await setup(t);
    await client.status(id);
    partners[id].state.failNext = 1;
    await assert.rejects(client.status(id), (e) => e instanceof AppError && e.code === 'ERR-121' && e.params?.['service'] === new ServiceRegistry().get(id).name);
    partners[id].state.garbleNext = true;
    await assert.rejects(client.status(id), (e) => e instanceof AppError && e.code === 'ERR-121');
    assert.notEqual(client.cached(id), null);
    // ログに鍵を書かない
    assert.equal(lines.some((l) => /Bearer\s+[A-Za-z0-9]/.test(l)), false);
  });
}

test('サービスが鍵を断ったら1回だけ取り直し、続けて断られたら ERR-121（一時のこともあるので接続は残す）', async (t) => {
  const { client, partners, auth, links } = await setup(t);
  await client.status('tsugimo');
  const before = auth.calls.device_refresh;
  // 鍵を出し直させる：今の鍵を断る
  const accepts = partners.tsugimo.state.accepts!;
  let rejectOnce = true;
  partners.tsugimo.state.accepts = (token) => {
    if (rejectOnce) {
      rejectOnce = false;
      return false;
    }
    return accepts(token);
  };
  assert.equal((await client.status('tsugimo'))?.service, 'tsugimo');
  assert.equal(auth.calls.device_refresh, before + 1);
  partners.tsugimo.state.accepts = () => false;
  await assert.rejects(client.status('tsugimo'), (e) => e instanceof AppError && e.code === 'ERR-121');
  assert.equal(links.linked('tsugimo'), true, '接続は消さない');
  assert.deepEqual(links.state().failed, []);
  // 戻れば、また呼べる
  partners.tsugimo.state.accepts = accepts;
  assert.equal((await client.status('tsugimo'))?.service, 'tsugimo');
});

test('SHISHOAI 本体の接続（D-58②）：種類 shishoai・範囲 read write・端末名で取り、ログインの鍵ではサービスを呼ばない', async (t) => {
  const { auth, account, client, partners } = await setup(t);
  const requests = auth.deviceRequests.filter((r) => r.aiKind === 'shishoai');
  assert.deepEqual(requests.map((r) => [r.clientId, r.scope, r.deviceName]), [
    ['sodateai-ai', 'read write', 'test-pc'],
    ['tsugimo-ai', 'read write', 'test-pc'],
  ]);
  partners.sodateai.state.started = true;
  assert.equal((await client.status('sodateai'))?.started, true);
  // サービスはログインの鍵（cid が無い）を受けない（AT-078）
  const loginKey = await account.accessToken({ origin: auth.origin });
  assert.equal(auth.appKey(loginKey, 'sodateai'), false);
});

test('本人がサービスの画面で接続を切ると、次の呼び出しで ERR-136（もう一度つなぐ）。つなぎ直せば呼べる', async (t) => {
  const { auth, client, links, partners } = await setup(t);
  partners.sodateai.state.started = true;
  await client.status('sodateai');
  auth.cut('sodateai');
  await assert.rejects(client.status('sodateai'), (e) => e instanceof AppError && e.code === 'ERR-136');
  assert.equal(links.linked('sodateai'), false);
  await link(links, 'sodateai');
  assert.equal((await client.status('sodateai'))?.started, true);
});

test('つないでいなければ問い合わせず null、送るものは ERR-136', async (t) => {
  const { client, links, partners } = await setup(t);
  await links.clear();
  assert.equal(await client.status('sodateai'), null);
  assert.equal(await client.today('sodateai'), null);
  assert.deepEqual(partners.sodateai.requests, []);
  await assert.rejects(client.sendReflection('sodateai', { eventId: 'e1', answeredAt: new Date(NOW).toISOString(), trigger: 'monthly', answers: [] }), (e) => AppError.from(e).code === 'ERR-136');
});

test('写しの契約の状態は、サービスの判定のまま（CD-018）。有料と言えるのは契約の状態が有料のときだけ（H-R03）', () => {
  const plan = (contract: ServiceStatus['contract'], paid = false) => toPlanStatus({ service: 'tsugimo', paid, contract });
  assert.equal(plan('paid', true), 'paid');
  assert.equal(plan('free'), 'free');
  assert.equal(plan('free_result'), 'free');
  assert.equal(plan('not_started'), 'none');
  assert.equal(plan('no_tenant'), 'none');
  for (const ended of ['canceled', 'suspended', 'payment_issue'] as const) assert.equal(plan(ended), 'expired', ended);
  // 食い違い（paid が true でも契約の状態が分からない）は有料にしない
  assert.equal(plan('unknown', true), 'none');
});
