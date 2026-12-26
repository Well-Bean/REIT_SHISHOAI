/**
 * SHISHOAI 本体とサービスの接続（D-58②）。確認コードの重なり・ログアウトとの行き違いで、前の鍵を残さない。
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';
import { link, makeLinks } from '../support/links.ts';

const ORIGINS = { sodateai: 'https://sodateai.example', tsugimo: 'https://tsugimo.example' };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function setup(t: TestContext) {
  const auth = await FakeAccount.start(t);
  const account = new Account({ origin: auth.origin, secrets: new MemorySecretStore(), log: new Logger(() => {}), publish: () => {} });
  t.after(() => account.dispose());
  const registry = new ServiceRegistry(ORIGINS, SERVICE_IDS);
  const links = makeLinks(account, registry);
  const { url, done } = await account.begin('shishoai');
  await auth.browse(url);
  await done;
  return { auth, account, links };
}

test('待っている確認コードがあれば、2つ目を始めずに同じコードを返す', async (t) => {
  const { auth, links } = await setup(t);
  auth.autoApproveLinks = false;
  const first = await links.begin('sodateai');
  const second = await links.begin('sodateai');
  assert.deepEqual(second, first);
  assert.equal(auth.deviceRequests.filter((r) => r.clientId === 'sodateai-ai').length, 1);
  assert.deepEqual(links.state().codes, { sodateai: first.userCode });
});

test('待っている間にログアウトしたら、あとで許可されても鍵を残さず取り消す', async (t) => {
  const { auth, links } = await setup(t);
  auth.autoApproveLinks = false;
  const { userCode } = await links.begin('sodateai');
  await links.clear();
  auth.decide(userCode!, true);
  for (let i = 0; i < 50 && auth.revoked.length === 0; i++) await tick(10);
  assert.equal(links.linked('sodateai'), false);
  assert.equal(auth.revoked.length, 1, '届いた鍵は取り消す');
  assert.equal([...auth.aiKeys.values()].length, 0);
  assert.deepEqual(links.state().failed, []);
});

test('鍵を取り直している間にログアウトしたら、新しい鍵を残さず取り消す', async (t) => {
  const { auth, links } = await setup(t);
  await link(links, 'sodateai');
  links.forget('sodateai');
  const gate = Promise.withResolvers<void>();
  auth.tokenDelay = gate.promise;
  const pending = links.accessToken('sodateai');
  await tick();
  const cleared = links.clear();
  auth.tokenDelay = null;
  gate.resolve();
  await assert.rejects(pending, (e) => AppError.from(e).code === 'ERR-136');
  await cleared;
  for (let i = 0; i < 50 && auth.aiKeys.size > 0; i++) await tick(10);
  assert.equal(links.linked('sodateai'), false);
  assert.equal(auth.aiKeys.size, 0, '取り直した鍵も取り消す');
});

test('取り直せない（本人が切った）ときは鍵を消して ERR-136。前の版のログインに無い対象はログインを消さない', async (t) => {
  const { auth, account, links } = await setup(t);
  await link(links, 'sodateai');
  links.forget('sodateai');
  auth.cut('sodateai');
  await assert.rejects(links.accessToken('sodateai'), (e) => AppError.from(e).code === 'ERR-136');
  assert.deepEqual(links.state().failed, [{ service: 'sodateai', code: 'ERR-136' }]);
  // ログインで並べていない対象（前の版で取ったログインの配布の置き場など）は ERR-121 で、ログインは残す
  await assert.rejects(account.accessToken({ origin: 'https://api.reit-platform.com' }), (e) => AppError.from(e).code === 'ERR-121');
  assert.deepEqual(account.status(), { status: 'logged_in' });
});
