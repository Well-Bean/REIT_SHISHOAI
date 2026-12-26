/**
 * H-R04：サービスを単独で使う・両方使う・どちらも使わないときの受入試験（SHISHOAI の再レビュー）。
 * 偽の RE:IT アカウントと、提供側の実際の応答の形を返す偽のサービス（tests/fixtures の応答例と同じ項目）で、
 * 利用状態の写し（service_status）・サービスの画面の帯に使う契約の状態・今日の段取り・作業セットを開けるか（有料の判定）をまとめて確かめる。
 * 本物どうし（ローカルの SODATEAI・TSUGIMO の Worker）は tests/real/ の AT-078 と、各サービスの応答例の試験が受け持つ。
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry, type ServiceId } from '#contracts/desktop-link';
import type { Thread } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { ServiceClient } from '#runtime/service-client';
import { Store } from '#runtime/store';
import { Today } from '#runtime/today';
import { WorkSets } from '#runtime/work-sets';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { link, makeLinks } from '../support/links.ts';

async function setup(t: TestContext, options: { login?: boolean; open?: readonly ServiceId[]; linked?: readonly ServiceId[] } = {}) {
  const { login = true, open = SERVICE_IDS } = options;
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of SERVICE_IDS) partners[id] = await FakePartner.start(t, id, { started: false, accepts: (token) => auth.appKey(token, id) });
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = new Store(db);
  const log = new Logger(() => {});
  const account = new Account({ origin: auth.origin, secrets: new MemorySecretStore(), log, publish: () => {} });
  t.after(() => account.dispose());
  const registry = new ServiceRegistry(Object.fromEntries(SERVICE_IDS.map((id) => [id, partners[id].origin])), open);
  const links = makeLinks(account, registry);
  const services = new ServiceClient({ account, links, registry, store, log });
  const today = new Today({ store, now: Date.now, services, registry, log });
  const workSets = new WorkSets({
    store,
    registry,
    loggedIn: () => account.status().status === 'logged_in',
    status: (id) => services.status(id),
    createThread: async () => assert.fail('作らない') as Thread,
    now: Date.now,
  });
  if (login) {
    const { url, done } = await account.begin('shishoai');
    await auth.browse(url);
    await done;
    await link(links, ...(options.linked ?? registry.openIds()));
  }
  const contract = async (id: ServiceId) => (await services.status(id))?.contract ?? null;
  return { partners, services, today, workSets, contract, store };
}

test('H-R04：SODATEAI だけ有料・TSUGIMO だけ有料・両方有料で、有料はそのサービスだけに付き、作業セットはどれか1つの有料で開ける', async (t) => {
  for (const paid of [['sodateai'], ['tsugimo'], ['sodateai', 'tsugimo']] as const) {
    const { partners, services, workSets } = await setup(t);
    for (const id of SERVICE_IDS) {
      partners[id].state.started = true;
      partners[id].state.paid = (paid as readonly ServiceId[]).includes(id);
    }
    for (const id of SERVICE_IDS) {
      const snapshot = await services.status(id);
      const expected = (paid as readonly ServiceId[]).includes(id);
      assert.equal(snapshot?.planStatus, expected ? 'paid' : 'free', `${paid.join('+')}：${id}`);
      assert.equal(snapshot?.contract, expected ? 'paid' : 'free', `${paid.join('+')}：${id}`);
    }
    assert.equal((await workSets.access()).canOpen, true, paid.join('+'));
  }
});

test('H-R04：どちらも無料・どちらもつないでいない・ログインしていないときは、作業セットを開けず、理由を分ける', async (t) => {
  const free = await setup(t);
  for (const id of SERVICE_IDS) free.partners[id].state.started = true;
  assert.deepEqual(await free.workSets.access().then((a) => [a.canOpen, a.reason]), [false, 'no_paid']);

  const unlinked = await setup(t, { linked: [] });
  assert.equal(await unlinked.services.status('sodateai'), null);
  assert.deepEqual(await unlinked.workSets.access().then((a) => [a.canOpen, a.reason]), [false, 'no_link']);
  assert.deepEqual(unlinked.partners.sodateai.requests.filter((r) => r.path.includes('/desktop/')), []);

  const out = await setup(t, { login: false });
  assert.deepEqual(await out.workSets.access().then((a) => [a.canOpen, a.reason]), [false, 'no_login']);
  // ログインしていなければ、今日は「無料で1つ作ってみる」を1枚だけ
  assert.deepEqual((await out.today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['try_free']);
});

test('H-R04：片方だけつないだ・片方だけ開いたとき、もう一方には問い合わせず、つないだほうだけで決める', async (t) => {
  const one = await setup(t, { linked: ['tsugimo'] });
  one.partners.tsugimo.state.started = true;
  one.partners.tsugimo.state.paid = true;
  assert.equal(await one.services.status('sodateai'), null);
  assert.equal(await one.contract('tsugimo'), 'paid');
  assert.equal((await one.workSets.access()).canOpen, true);

  const closed = await setup(t, { open: ['sodateai'] });
  closed.partners.sodateai.state.started = true;
  assert.equal(await closed.services.status('tsugimo'), null);
  assert.deepEqual(closed.partners.tsugimo.requests, []);
  assert.deepEqual((await closed.today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), []);
});

test('H-R04：TSUGIMO の解約済み・停止中・支払いの確かめ中・事業者なし、SODATEAI の支払いの確かめ中を、無料の体験と取り違えず、有料にもしない', async (t) => {
  const { partners, services, contract, workSets } = await setup(t);
  const tsugimo = partners.tsugimo.state;
  const cases: [string | null, boolean, boolean, string][] = [
    ['canceled', false, true, 'canceled'],
    ['active', false, true, 'suspended'],
    ['past_due', false, true, 'payment_issue'],
    ['unpaid', false, true, 'payment_issue'],
    ['past_due', true, true, 'paid'],
    [null, false, false, 'no_tenant'],
    ['free', false, true, 'free'],
  ];
  for (const [plan, paid, started, expected] of cases) {
    Object.assign(tsugimo, { plan, paid, started });
    assert.equal(await contract('tsugimo'), expected, `${String(plan)}/${String(paid)}`);
  }
  // 契約の状態が有料でなければ、写しも有料にしない（作業セット・有料の Skills を開けない）
  Object.assign(tsugimo, { plan: 'canceled', paid: false, started: true });
  assert.equal((await services.status('tsugimo'))?.planStatus, 'expired');
  Object.assign(partners.sodateai.state, { plan: 'growth', paid: false, started: true });
  assert.equal(await contract('sodateai'), 'payment_issue');
  assert.equal((await services.status('sodateai'))?.planStatus, 'expired');
  assert.equal((await workSets.access()).canOpen, false);
});

test('H-R04：知らない値・食い違い・欠けた項目・取得の失敗は、無料とも有料とも決めない', async (t) => {
  const { partners, services, contract, workSets, store } = await setup(t);
  const sodateai = partners.sodateai.state;
  Object.assign(sodateai, { plan: 'pro', paid: true, started: true });
  assert.equal(await contract('sodateai'), 'unknown');
  assert.equal((await services.status('sodateai'))?.planStatus, 'none');
  // 食い違い：無料のプランで paid が true
  Object.assign(sodateai, { plan: 'free', paid: true });
  assert.equal(await contract('sodateai'), 'unknown');
  assert.equal((await workSets.access()).canOpen, false);
  // 取得の失敗は ERR-121。写しは前のまま（画面は「いつ確かめた状態か」を添えて出す）
  Object.assign(sodateai, { plan: 'growth', paid: true });
  assert.equal(await contract('sodateai'), 'paid');
  const before = store.getServiceStatus('sodateai');
  sodateai.failNext = 10;
  await assert.rejects(services.status('sodateai'), (e) => AppError.from(e).code === 'ERR-121');
  assert.deepEqual(services.cached('sodateai'), before);
  // 有料が読めないあいだ、もう一方が無料なら作業セットは「確かめ直す」で、無料扱いの no_paid にしない
  partners.tsugimo.state.started = true;
  assert.deepEqual(await workSets.access().then((a) => [a.canOpen, a.reason]), [false, 'unknown']);
  sodateai.failNext = 0;
  // 形が違う（有料かの項目が無い）
  sodateai.garbleNext = true;
  await assert.rejects(services.status('sodateai'), (e) => AppError.from(e).code === 'ERR-121');
});

test('H-R04：今日の段取りは、両方・片方・どちらも始めていないで出し分ける', async (t) => {
  const { partners, today, services } = await setup(t);
  // どちらも始めていない：無料で1つ作ってみる（1枚だけ）
  assert.deepEqual((await today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['try_free']);
  // TSUGIMO だけ始めた：TSUGIMO の今日と、SODATEAI を試す1枚
  Object.assign(partners.tsugimo.state, { started: true, generated: true, today: [{ title: '仕事', path: '/j' }] });
  // 画面は利用状態を読み直す（ログイン・サービスの画面・つなぎ直しのたび、loadServices）
  await services.status('tsugimo');
  assert.deepEqual((await today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['tsugimo', 'try_free']);
  // 両方始めた：TSUGIMO の今日のあとに SODATEAI の今日
  Object.assign(partners.sodateai.state, { started: true, today: [{ title: 'クエスト', path: '/q' }] });
  await services.status('sodateai');
  assert.deepEqual((await today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['tsugimo', 'sodateai']);
});
