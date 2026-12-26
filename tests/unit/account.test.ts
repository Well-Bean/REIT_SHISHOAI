/** RE:IT アカウントのログイン（FR-13、API-SVC-01・02、SR-3、D-51④）。偽の認証サービスで試す */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AccountState } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { ServiceRegistry } from '#contracts/desktop-link';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';

async function setup(t: TestContext, options: { waitMs?: number; now?: () => number } = {}) {
  const fake = await FakeAccount.start(t);
  const secrets = new MemorySecretStore();
  const states: AccountState[] = [];
  const lines: string[] = [];
  const account = new Account({ origin: fake.origin, resources: [DIST.origin], secrets, log: new Logger((line) => lines.push(line)), publish: (s) => states.push(s), ...options });
  t.after(() => account.dispose());
  return { fake, secrets, states, lines, account };
}

const services = new ServiceRegistry();
/** ログインの鍵で呼ぶ配布の置き場（D-57） */
const DIST = { origin: 'https://api.reit-platform.com' };

test('ログイン：ブラウザで認証して戻ると、更新用の鍵だけを資格情報ストアに置く（AT-014）', async (t) => {
  const { fake, secrets, states, lines, account } = await setup(t);
  assert.deepEqual(account.status(), { status: 'logged_out' });
  const { url, done } = await account.begin('desktop-tsugimo');
  const parsed = new URL(url);
  assert.equal(parsed.origin, fake.origin);
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.match(parsed.searchParams.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal(await fake.browse(url), 200);
  assert.deepEqual(await done, { status: 'logged_in' });
  assert.deepEqual(states, [{ status: 'logged_in' }]);
  assert.deepEqual(account.status(), { status: 'logged_in' });
  assert.ok(fake.refreshTokens.has(secrets.get('refresh')!));
  assert.deepEqual(fake.sources, ['desktop-tsugimo'], '流入元を添える（KPI-12）');
  // ログインの鍵で呼ぶ相手は RE:IT アカウント自身と配布の置き場だけ。SODATEAI・TSUGIMO は入れない（D-58①）
  assert.deepEqual(fake.loginResources, [[fake.origin, DIST.origin]]);
  // 戻りを待つ口はすぐ閉じる
  await assert.rejects(fetch(parsed.searchParams.get('redirect_uri')!));
  // ログに鍵を書かない
  assert.equal(lines.some((l) => l.includes(secrets.get('refresh')!)), false);
});

test('ログインの鍵は、ログインで許した対象（RE:IT アカウントと配布の置き場）だけで取り、更新用の鍵は使うたびに作り直す（SR-3）。SODATEAI あては取れない（D-58①）', async (t) => {
  const { fake, secrets, account } = await setup(t);
  const { url, done } = await account.begin('shishoai');
  await fake.browse(url);
  await done;
  const self = { origin: fake.origin };
  const first = secrets.get('refresh');
  const [a, b] = await Promise.all([account.accessToken(self), account.accessToken(self)]);
  assert.equal(a, b, '同時に頼んでも1回だけ取りに行く');
  assert.equal(fake.calls.refresh_token, 1);
  assert.notEqual(secrets.get('refresh'), first);
  // 本物の RE:IT アカウントは作り直した更新用の鍵の対象を今回求めたものに絞るので、毎回ログインで許した対象を全部求める（H-R04、AT-078）。
  // 同じ鍵が配布の置き場にも使えるので、取り直さない（鍵を回さない）
  assert.deepEqual(fake.accessTokens.get(a), [fake.origin, DIST.origin]);
  assert.equal(await account.accessToken(DIST), a);
  assert.equal(fake.calls.refresh_token, 1);
  // ログインで並べていない相手（SODATEAI）は本物と同じく断られる。読むだけの用事ならログインは消さない
  await assert.rejects(account.accessToken(services.get('sodateai'), { keepLogin: true }), (e) => e instanceof AppError && e.code === 'ERR-121');
  assert.deepEqual(account.status(), { status: 'logged_in' });
});

test('H-R04：配布の置き場とRE:IT アカウントの鍵を交互に取り直しても、ログインは切れない（本物の RE:IT アカウントは更新用の鍵の対象を絞る）', async (t) => {
  let now = Date.now();
  const { fake, account } = await setup(t, { now: () => now });
  const { url, done } = await account.begin('shishoai');
  await fake.browse(url);
  await done;
  const self = { origin: fake.origin };
  for (let i = 0; i < 3; i++) {
    await account.accessToken(DIST);
    now += 16 * 60 * 1000;
    await account.accessToken(self);
    now += 16 * 60 * 1000;
  }
  assert.deepEqual(account.status(), { status: 'logged_in' });
  assert.equal(fake.calls.refresh_token, 6);
});

test('H-R04：前の版が対象を1つに絞った更新用の鍵でも、その1つで取り直せればログインは切れない', async (t) => {
  const { fake, secrets, account } = await setup(t);
  const { url, done } = await account.begin('shishoai');
  await fake.browse(url);
  await done;
  // 前の版が配布の置き場だけで取り直したあとの鍵
  const narrowed = 'narrowed-refresh';
  fake.refreshTokens.set(narrowed, [DIST.origin]);
  secrets.set('refresh', narrowed);
  const token = await account.accessToken(DIST);
  assert.deepEqual(fake.accessTokens.get(token), [DIST.origin]);
  assert.deepEqual(account.status(), { status: 'logged_in' });
  // 鍵は配布の置き場に絞られたままなので、RE:IT アカウントの分は取り直せない。黙って「つながらない」を続けず、ログインし直してもらう
  await assert.rejects(account.accessToken({ origin: fake.origin }, { keepLogin: true }), (e) => e instanceof AppError && e.code === 'ERR-120');
  assert.notDeepEqual(account.status(), { status: 'logged_in' });
  // 確かめるために作り直された更新用の鍵は返してある
  assert.equal(fake.revoked.length >= 1, true);
});

test('更新用の鍵が使えなくなったら「切れた」にして ERR-120。つながらなければ ERR-121 でログインは残す', async (t) => {
  const { fake, secrets, states, account } = await setup(t);
  const { url, done } = await account.begin('shishoai');
  await fake.browse(url);
  await done;
  fake.down = true;
  await assert.rejects(account.accessToken(DIST), (e) => e instanceof AppError && e.code === 'ERR-121');
  assert.deepEqual(account.status(), { status: 'logged_in' });
  fake.down = false;
  fake.refreshTokens.clear();
  await assert.rejects(account.accessToken(DIST), (e) => e instanceof AppError && e.code === 'ERR-120');
  assert.equal(secrets.get('refresh'), null);
  assert.deepEqual(account.status(), { status: 'expired' });
  assert.deepEqual(states.at(-1), { status: 'expired', code: 'ERR-120' });
  await assert.rejects(account.accessToken(DIST), (e) => e instanceof AppError && e.code === 'ERR-120');
});

test('ログアウト：更新用の鍵を取り消して消す。取り消せなくても PC からは消す（API-SVC-02）', async (t) => {
  const { fake, secrets, states, account } = await setup(t);
  const { url, done } = await account.begin('shishoai');
  await fake.browse(url);
  await done;
  const refresh = secrets.get('refresh')!;
  await account.logout();
  assert.deepEqual(fake.revoked, [refresh]);
  assert.equal(secrets.get('refresh'), null);
  assert.deepEqual(states.at(-1), { status: 'logged_out' });
  await assert.rejects(account.accessToken(DIST), (e) => e instanceof AppError && e.code === 'ERR-120');
});

test('ブラウザでやめた・よそからの戻り・nonce の違い・時間切れは ERR-122 で、何も置かない（TC-API-SVC-01-09）', async (t) => {
  for (const tamper of ['deny', 'tamperState', 'tamperNonce'] as const) {
    const { fake, secrets, account } = await setup(t);
    fake[tamper] = true;
    const { url, done } = await account.begin('shishoai');
    await fake.browse(url);
    assert.deepEqual(await done, { status: 'logged_out', code: 'ERR-122' }, tamper);
    assert.equal(secrets.get('refresh'), null);
  }
  const { secrets, account } = await setup(t, { waitMs: 50 });
  const { done } = await account.begin('shishoai');
  assert.deepEqual(await done, { status: 'logged_out', code: 'ERR-122' });
  assert.equal(secrets.get('refresh'), null);
});

test('戻りの口は決めた道だけを受け、始め直すと前のログインはやめる', async (t) => {
  const { fake, account } = await setup(t);
  const first = await account.begin('shishoai');
  const redirect = new URL(first.url).searchParams.get('redirect_uri')!;
  assert.equal((await fetch(redirect.replace('/callback', '/other'))).status, 404);
  const second = await account.begin('shishoai');
  assert.deepEqual(await first.done, { status: 'logged_out', code: 'ERR-122' });
  await fake.browse(second.url);
  assert.deepEqual(await second.done, { status: 'logged_in' });
});

test('認証サービスの案内によその端点があれば使わない（ERR-121）。場所は https か 127.0.0.1 だけ', async (t) => {
  const { fake, account } = await setup(t);
  fake.foreignEndpoint = true;
  await assert.rejects(account.begin('shishoai'), (e) => e instanceof AppError && e.code === 'ERR-121');
  const log = new Logger(() => {});
  for (const bad of ['http://account.example', 'ftp://127.0.0.1']) {
    assert.throws(() => new Account({ origin: bad, secrets: new MemorySecretStore(), log, publish: () => {} }), bad);
  }
});
