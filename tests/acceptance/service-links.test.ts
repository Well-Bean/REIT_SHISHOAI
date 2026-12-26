/**
 * D-58②：ログインが切れたら本体の接続も取り消す（次にログインする人に前の人の接続を使わせない）。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { Harness } from '../support/harness.ts';
import { linkByRpc } from '../support/links.ts';

test('ログインが切れると、本体の接続を取り消して消す。ログアウトでも同じ', async (t) => {
  const auth = await FakeAccount.start(t);
  const sodateai: FakePartner = await FakePartner.start(t, 'sodateai', { started: true, accepts: (token) => auth.appKey(token, 'sodateai') });
  let offset = 0;
  const h = await Harness.start(t, { now: () => Date.now() + offset, accountUrl: auth.origin, accountSecrets: new MemorySecretStore(), serviceOrigins: { sodateai: sodateai.origin }, openServices: ['sodateai'],
    // 配布の置き場を確かめる（ログインの鍵を使う）ために公開鍵だけ入れる。置き場は 127.0.0.1:9（つながらない）
    skillsUrl: 'http://127.0.0.1:9', skillsPublicKey: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64') });
  const login = async () => {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
    await linkByRpc(h.client, 'sodateai');
  };
  const linked = async () => (await h.client.call('service.links', {})).linked;

  await login();
  assert.equal((await h.client.call('service.status', { service: 'sodateai' })).status?.started, true);
  // ログインの鍵が使えなくなる（RE:IT アカウントで切れた）→ 配布の置き場の確かめで切れたと分かる
  auth.refreshTokens.clear();
  // 覚えている使う鍵の期限を過ぎたことにする
  offset = 20 * 60 * 1000;
  await h.client.call('skills.offers', { refresh: true }).catch(() => {});
  for (let i = 0; i < 100 && (await h.client.call('account.status', {})).status !== 'expired'; i++) await delay(20);
  assert.equal((await h.client.call('account.status', {})).status, 'expired');
  for (let i = 0; i < 100 && (await linked()).length > 0; i++) await delay(20);
  assert.deepEqual(await linked(), []);
  assert.equal([...auth.aiKeys.values()].some((g) => g.aiKind === 'shishoai'), false, 'RE:IT アカウントでも取り消す');

  offset = 0;
  await login();
  await h.client.call('account.logout', {});
  assert.deepEqual(await linked(), []);
  assert.equal(auth.aiKeys.size, 0);
});
