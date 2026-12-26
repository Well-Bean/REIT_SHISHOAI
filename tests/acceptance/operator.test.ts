/**
 * 運営として配る（SC-09 の「運営」、D-54、AT-073）。運営の PC の SHISHOAI から、確かめ・署名して置き場に載せる。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FakeAdapter } from '#providers/fake';
import { MemorySecretStore } from '#runtime/secret-store';
import { createSigningKey } from '#runtime/skill-publish';
import { Harness } from '../support/harness.ts';
import { Service } from '../support/service.ts';
import { makeZip, skillMd } from '../support/zip-writer.ts';

const PASSWORD = 'correct horse battery';
const ACCESS = { id: 'operator-pc.access', secret: 'operator-secret' };
const code = (expected: string) => (error: { code?: string }) => error.code === expected;

async function setup(t: TestContext, options: { operator?: boolean; publicKey?: string } = {}) {
  const service = await Service.start(t);
  service.env.ADMIN_SERVICE_TOKENS = ACCESS.id;
  service.serviceTokens.set(ACCESS.id, ACCESS.secret);
  const secrets = new MemorySecretStore();
  const h = await Harness.start(t, {
    adapters: () => [new FakeAdapter('claude_code', 'Claude Code')],
    operator: options.operator ?? true,
    operatorSecrets: secrets,
    skillsAdminUrl: service.url,
    ...(options.publicKey !== undefined && { skillsPublicKey: options.publicKey }),
  });
  const install = async (name: string, body = '# 手順\n') => {
    const zip = join(h.root, `${name}-${Math.random().toString(36).slice(2)}.zip`);
    writeFileSync(zip, makeZip([{ path: `${name}/SKILL.md`, data: skillMd(name, `${name} の作法`, body) }]));
    await h.client.call('skills.install', { path: zip, items: [{ key: '.', name }], providers: ['claude_code'] });
  };
  return { service, secrets, h, install };
}

test('ふつうの利用者には運営の欄が出ず、運営の操作も断る', async (t) => {
  const { h } = await setup(t, { operator: false });
  const state = await h.client.call('operator.state', {});
  assert.equal(state.enabled, false);
  await assert.rejects(h.client.call('operator.createKey', { password: PASSWORD, backupPath: join(h.root, 'key.pem') }), code('ERR-008'));
  assert.equal(existsSync(join(h.root, 'key.pem')), false);
});

test('AT-073 鍵を作って控えを書き、通行証を置き、入れた Skills を確かめ・署名して載せる。画面には秘密を返さない', async (t) => {
  const { h, service, secrets, install } = await setup(t);
  let state = await h.client.call('operator.state', {});
  assert.deepEqual(state, { enabled: true, hasKey: false, publicKey: null, matchesApp: false, hasAccess: false, names: 0 });

  const backup = join(h.root, 'key.pem');
  state = (await h.client.call('operator.createKey', { password: PASSWORD, backupPath: backup })).state;
  assert.equal(state.hasKey, true);
  assert.match(readFileSync(backup, 'utf8'), /ENCRYPTED PRIVATE KEY/);
  // 控えは上書きしない・鍵は作り直さない
  await assert.rejects(h.client.call('operator.createKey', { password: PASSWORD, backupPath: join(h.root, 'key2.pem') }), code('ERR-008'));
  service.env.SKILLS_PUBLIC_KEY = state.publicKey!;

  await install('team-rules');
  // 通行証がまだ無い
  await assert.rejects(h.client.call('operator.publish', { name: 'team-rules', audience: 'all', release: '1' }), code('ERR-004'));
  state = (await h.client.call('operator.setAccess', { clientId: ACCESS.id, clientSecret: ACCESS.secret })).state;
  assert.equal(state.hasAccess, true);

  const { published } = await h.client.call('operator.publish', { name: 'team-rules', audience: 'sodateai', release: '2026.12.12-1430' });
  assert.equal(published.name, 'team-rules');
  assert.equal(service.rows<{ audience: string }>("SELECT audience FROM skill_catalog WHERE name = 'team-rules'")[0]!.audience, 'sodateai');
  // 道具の組の印（D-55）も付けて送れる
  const kit = await h.client.call('operator.publish', { name: 'team-rules', audience: 'sodateai', release: '2026.12.12-1500', toolSetPackage: 'PKG_RULES' });
  assert.equal(kit.published.toolSetPackage, 'PKG_RULES');

  // 画面に返したもの・ログに、秘密鍵・通行証の秘密が無い
  const privateKey = secrets.get('skills-signing-key')!;
  const shown = JSON.stringify([state, published, await h.client.call('operator.state', {})]);
  for (const secret of [privateKey, ACCESS.secret, PASSWORD]) {
    assert.equal(shown.includes(secret), false);
    assert.equal(h.logs.join('\n').includes(secret), false);
  }
});

test('照合する名前を置くと、その名前が入った Skills は署名せずに止める。名前は画面にもログにも出さない', async (t) => {
  const { h, service, install } = await setup(t);
  const { state } = await h.client.call('operator.createKey', { password: PASSWORD, backupPath: join(h.root, 'key.pem') });
  service.env.SKILLS_PUBLIC_KEY = state.publicKey!;
  await h.client.call('operator.setAccess', { clientId: ACCESS.id, clientSecret: ACCESS.secret });
  const named = (await h.client.call('operator.setNames', { names: ['山田花子'] })).state;
  assert.equal(named.names, 1);
  await install('with-name', '山田花子の口ぐせ\n');
  await assert.rejects(h.client.call('operator.publish', { name: 'with-name', audience: 'all', release: '1' }), (e: { code?: string; params?: Record<string, string> }) => e.code === 'ERR-168' && !JSON.stringify(e).includes('山田'));
  assert.equal(service.rows('SELECT id FROM skill_catalog').length, 0);
  assert.equal(h.logs.join('\n').includes('山田'), false);
});

test('控えから戻すと同じ公開鍵になり、アプリの公開鍵と同じかが分かる。パスワードが違えば ERR-167', async (t) => {
  const key = createSigningKey(PASSWORD);
  const { h } = await setup(t, { publicKey: key.publicKey });
  const backup = join(h.root, 'restore.pem');
  writeFileSync(backup, key.backup);
  await assert.rejects(h.client.call('operator.restoreKey', { password: 'wrong password!', backupPath: backup }), code('ERR-167'));
  const { state } = await h.client.call('operator.restoreKey', { password: PASSWORD, backupPath: backup });
  assert.equal(state.publicKey, key.publicKey);
  assert.equal(state.matchesApp, true);
});
