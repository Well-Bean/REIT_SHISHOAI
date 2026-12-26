/**
 * 運営が配る Skills の置き場（API-SKL-07・08、SC-A1、D-54、AT-073）。
 * 運営の PC の SHISHOAI が署名して送り、置き場は公開鍵で確かめてから載せる。届いたものはアプリと同じ決まりで確かめられる。
 */
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseSkillCatalog } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import { MemorySecretStore } from '#runtime/secret-store';
import { readPack } from '#runtime/skill-pack';
import { createSigningKey, OPERATOR_SECRETS, prepareSkill, publishSkill } from '#runtime/skill-publish';
import { forgetPlans } from '../../apps/cloud/src/plan-check.ts';
import { accessToken, accountToken, memoryLimiter, Service } from '../support/service.ts';

const MEMBER = { authorization: `Bearer ${accountToken('member-1')}` };
import { skillMd } from '../support/zip-writer.ts';

const ACCESS = { id: 'operator-pc.access', secret: 'operator-secret' };

async function setup(t: TestContext) {
  const service = await Service.start(t);
  forgetPlans();
  // 目録を取る本人は、SODATEAI・TSUGIMO とも有料（D-57 の確かめを通る）
  service.plans.set('member-1', { sodateai: true, tsugimo: true });
  const key = createSigningKey('correct horse battery');
  service.env.SKILLS_PUBLIC_KEY = key.publicKey;
  service.env.ADMIN_SERVICE_TOKENS = ACCESS.id;
  service.serviceTokens.set(ACCESS.id, ACCESS.secret);
  const secrets = new MemorySecretStore();
  secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
  secrets.set(OPERATOR_SECRETS.accessId, ACCESS.id);
  secrets.set(OPERATOR_SECRETS.accessSecret, ACCESS.secret);
  const root = mkdtempSync(join(tmpdir(), 'shishoai-dist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = (name: string, body = '# 手順\n') => {
    const dir = join(root, `${name}-${Math.random().toString(36).slice(2)}`, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skillMd(name, `${name} の作法`, body));
    return dir;
  };
  const publish = (path: string, audience: 'all' | 'sodateai' | 'tsugimo', release: string, toolSetPackage?: string) =>
    publishSkill({ path, audience, release, toolSetPackage: toolSetPackage ?? null }, { secrets, origin: service.url });
  const catalog = async (audiences = 'all,sodateai,tsugimo') => {
    const response = await service.call(`/v1/skills/catalog?audiences=${audiences}`, { headers: MEMBER });
    return parseSkillCatalog(await response.json(), 'https://api.reit-platform.com');
  };
  return { service, key, secrets, folder, publish, catalog };
}

test('運営の PC で署名して載せると目録に出て、届いた zip はアプリと同じ決まり（ハッシュ・署名・形）で確かめられる', async (t) => {
  const { service, key, folder, publish, catalog } = await setup(t);
  const done = await publish(folder('weekly-report'), 'all', '2026.12.12');
  assert.equal(done.name, 'weekly-report');
  const items = await catalog('all');
  assert.equal(items.length, 1);
  const item = items[0]!;
  assert.equal(item.release, '2026.12.12');
  const file = await service.call(new URL(item.url).pathname, { headers: MEMBER });
  assert.equal(file.status, 200);
  const data = Buffer.from(await file.arrayBuffer());
  assert.equal(createHash('sha512').update(data).digest('hex'), item.sha512);
  const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
  assert.equal(verify(null, data, publicKey, Buffer.from(item.signature, 'base64')), true);
  const zip = join(mkdtempSync(join(tmpdir(), 'shishoai-got-')), 'got.zip');
  writeFileSync(zip, data);
  assert.equal(readPack(zip).skills[0]!.name, 'weekly-report');
  // 置き場には秘密鍵が無い
  assert.equal(JSON.stringify(service.env).includes(key.privateKey), false);
  assert.equal(JSON.stringify(service.rows('SELECT * FROM skill_catalog')).includes(key.privateKey), false);
});

test('相手の分だけ目録に出る。新しい版を載せると前の版は目録から外れ、同じ版を同じ中身で送り直しても1つのまま', async (t) => {
  const { folder, publish, catalog, service } = await setup(t);
  const dir = folder('paid-skill');
  await publish(dir, 'sodateai', '1');
  assert.equal((await catalog('all')).length, 0);
  assert.equal((await catalog('all,sodateai')).length, 1);
  await publish(dir, 'sodateai', '1');
  assert.equal(service.rows('SELECT id FROM skill_catalog').length, 1);
  writeFileSync(join(dir, 'SKILL.md'), skillMd('paid-skill', '新しい作法'));
  // 同じ版で中身が違うものは受けない（版を上げてもらう）
  await assert.rejects(publish(dir, 'sodateai', '1'), (e) => AppError.from(e).code === 'ERR-007');
  await publish(dir, 'sodateai', '2');
  const items = await catalog('sodateai');
  assert.deepEqual(items.map((i) => i.release), ['2']);
  assert.deepEqual(service.rows<{ release: string; status: string }>('SELECT release, status FROM skill_catalog ORDER BY release').map((r) => `${r.release}:${r.status}`), ['1:replaced', '2:active']);
});

test('置き場は、公開鍵で確かめられないもの・通行証の無いもの・公開鍵が置かれていないときは受けない', async (t) => {
  const { service, secrets, folder } = await setup(t);
  const dir = folder('guarded');
  const { body } = prepareSkill({ path: dir, audience: 'all', release: '1' }, secrets);
  const post = (payload: unknown, headers: Record<string, string>) =>
    fetch(`${service.url}/v1/admin/skills`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  const pass = { 'cf-access-client-id': ACCESS.id, 'cf-access-client-secret': ACCESS.secret };

  // 中身をすり替える（署名はそのまま）
  const other = Buffer.from(body.data, 'base64');
  other[other.length - 30] = other[other.length - 30]! ^ 1;
  const tampered = await post({ ...body, data: other.toString('base64'), sha512: createHash('sha512').update(other).digest('hex') }, pass);
  assert.equal(tampered.status, 422);
  assert.equal(((await tampered.json()) as { code: string }).code, 'ERR-165');
  // 別の鍵で署名したもの
  const stranger = createSigningKey('another password');
  const s2 = new MemorySecretStore();
  s2.set(OPERATOR_SECRETS.signingKey, stranger.privateKey);
  const forged = await post(prepareSkill({ path: dir, audience: 'all', release: '1' }, s2).body, pass);
  assert.equal(forged.status, 422);
  // 通行証が無い・違う・載せていない ID
  assert.equal((await post(body, {})).status, 401);
  assert.equal((await post(body, { ...pass, 'cf-access-client-secret': 'wrong' })).status, 403);
  service.serviceTokens.set('someone.access', 'x');
  assert.equal((await post(body, { 'cf-access-client-id': 'someone.access', 'cf-access-client-secret': 'x' })).status, 403);
  // 公開鍵が置かれていない
  service.env.SKILLS_PUBLIC_KEY = '';
  assert.equal((await post(body, pass)).status, 409);
  assert.equal(service.rows('SELECT id FROM skill_catalog').length, 0);
});

test('管理画面：Access を通った運営者だけが見られ、配る相手を変える・止める・この版を配るができる。ほかのサイトからの送信は断る', async (t) => {
  const { service, folder, publish, catalog } = await setup(t);
  const dir = folder('admin-skill');
  const first = await publish(dir, 'all', '1');
  writeFileSync(join(dir, 'SKILL.md'), skillMd('admin-skill', '版2'));
  await publish(dir, 'all', '2');
  const admin = { 'cf-access-jwt-assertion': accessToken('admin@example.com') };
  const origin = 'https://api.reit-platform.com';

  assert.equal((await service.call('/admin/skills')).status, 401);
  const page = await service.call('/admin/skills', { headers: admin });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /form-action 'self'/);
  const text = await page.text();
  assert.match(text, /admin-skill/);
  assert.match(text, /新しい版に替わった/);

  const current = (await catalog('all'))[0]!;
  const form = (id: string, fields: Record<string, string>, headers: Record<string, string> = { origin }) =>
    service.call(`/admin/skills/${id}`, { method: 'POST', headers: { ...admin, ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

  assert.equal((await form(current.id, { action: 'stop' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await form(current.id, { action: 'audience', audience: 'tsugimo' })).status, 303);
  assert.equal((await catalog('all')).length, 0);
  assert.equal((await catalog('tsugimo'))[0]!.release, '2');
  assert.equal((await form(current.id, { action: 'audience', audience: 'nobody' })).status, 400);

  assert.equal((await form(current.id, { action: 'stop' })).status, 303);
  assert.equal((await catalog()).length, 0);
  assert.equal((await service.call(new URL(current.url).pathname, { headers: MEMBER })).status, 404);

  // 前の版に戻す
  assert.equal((await form(first.id, { action: 'resume' })).status, 303);
  assert.deepEqual((await catalog()).map((i) => i.release), ['1']);
});

test('道具の組の印（D-55）：道具の組を持つサービス向けだけに付けられ、目録にそのまま出る。相手をほかへ変えることはできない', async (t) => {
  const { service, secrets, folder, publish, catalog } = await setup(t);
  const dir = folder('proposal-kit');
  // 道具の組の無い相手には付けられない（送る前に止める）
  await assert.rejects(publish(dir, 'all', '1', 'PKG_PROPOSAL'), (e) => AppError.from(e).code === 'ERR-002');
  await assert.rejects(publish(dir, 'tsugimo', '1', 'PKG_PROPOSAL'), (e) => AppError.from(e).code === 'ERR-002');
  // 置き場も、送られてきたら断る
  const { body } = prepareSkill({ path: dir, audience: 'all', release: '1' }, secrets);
  const sent = await fetch(`${service.url}/v1/admin/skills`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-access-client-id': ACCESS.id, 'cf-access-client-secret': ACCESS.secret },
    body: JSON.stringify({ ...body, toolSetPackage: 'PKG_PROPOSAL' }),
  });
  assert.equal(sent.status, 400);

  const done = await publish(dir, 'sodateai', '1', 'PKG_PROPOSAL');
  assert.equal(done.toolSetPackage, 'PKG_PROPOSAL');
  const item = (await catalog('sodateai'))[0]!;
  assert.equal(item.toolSetPackage, 'PKG_PROPOSAL');
  // 同じ版で印だけ違うものは受けない
  await assert.rejects(publish(dir, 'sodateai', '1'), (e) => AppError.from(e).code === 'ERR-007');

  const admin = { 'cf-access-jwt-assertion': accessToken('admin@example.com') };
  const text = await (await service.call('/admin/skills', { headers: admin })).text();
  assert.match(text, /道具の組：PKG_PROPOSAL/);
  assert.doesNotMatch(text, /<option value="all"/);
  const moved = await service.call(`/admin/skills/${item.id}`, {
    method: 'POST',
    headers: { ...admin, origin: 'https://api.reit-platform.com', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'action=audience&audience=all',
  });
  assert.equal(moved.status, 400);
  assert.equal((await catalog('sodateai')).length, 1);
});

test('目録とファイルは、置き場を宛先にした RE:IT アカウントの鍵が無いと出さない（API-SKL-07、SR-3・SR-5）', async (t) => {
  const { service, folder, publish } = await setup(t);
  await publish(folder('member-only'), 'all', '1');
  const get = (path: string, token?: string) => service.call(path, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } });
  assert.equal((await get('/v1/skills/catalog?audiences=all')).status, 401);
  // 宛先がほかのサービス・AI に渡した鍵（cid 付き）・期限切れ・ほかの発行元
  assert.equal((await get('/v1/skills/catalog?audiences=all', accountToken('m', {}, 'https://sodateai.reit-platform.com'))).status, 401);
  assert.equal((await get('/v1/skills/catalog?audiences=all', accountToken('m', { cid: 'ai-key' }))).status, 401);
  assert.equal((await get('/v1/skills/catalog?audiences=all', accountToken('m', { exp: Math.floor(Date.now() / 1000) - 10 }))).status, 401);
  assert.equal((await get('/v1/skills/catalog?audiences=all', accountToken('m', { iss: 'https://evil.example' }))).status, 401);
  const ok = await get('/v1/skills/catalog?audiences=all', accountToken('m'));
  assert.equal(ok.status, 200);
  const { items } = (await ok.json()) as { items: { url: string }[] };
  assert.equal((await get(items[0]!.url)).status, 401);
  assert.equal((await get(items[0]!.url, accountToken('m'))).status, 200);
  // 発行元の設定が無い置き場は出さない
  service.env.ACCOUNT_JWKS_URL = '';
  assert.equal((await get('/v1/skills/catalog?audiences=all', accountToken('m'))).status, 401);
});

test('目録とファイルも、1つの IP からの呼び過ぎを止める。鍵を確かめる前に数え、ほかの IP は止めない（SR-10）', async (t) => {
  const { service, folder, publish } = await setup(t);
  await publish(folder('limited'), 'all', '1');
  service.env.LIMITER = memoryLimiter(3);
  const from = (ip: string, path: string, token?: string) =>
    service.call(path, { headers: { 'cf-connecting-ip': ip, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) } });
  const first = await from('203.0.113.9', '/v1/skills/catalog?audiences=all', accountToken('m'));
  assert.equal(first.status, 200);
  const { items } = (await first.json()) as { items: { url: string }[] };
  const path = new URL(items[0]!.url, service.url).pathname;
  assert.equal((await from('203.0.113.9', path, accountToken('m'))).status, 200);
  // 鍵の無い呼び出しも数える（JWKS を取りに行かせない）
  assert.equal((await from('203.0.113.9', '/v1/skills/catalog?audiences=all')).status, 401);
  const over = await from('203.0.113.9', path, accountToken('m'));
  assert.equal(over.status, 429);
  assert.equal(((await over.json()) as { code: string }).code, 'ERR-009');
  assert.equal((await from('198.51.100.4', '/v1/skills/catalog?audiences=all', accountToken('m'))).status, 200);
});

test('有料向けは、置き場が RE:IT アカウント経由で各サービスに確かめた人にだけ出す。アプリが相手を偽っても出ない（D-57、AT-077）', async (t) => {
  const { service, folder, publish } = await setup(t);
  await publish(folder('for-all'), 'all', '1');
  await publish(folder('for-sodateai'), 'sodateai', '1');
  await publish(folder('for-tsugimo'), 'tsugimo', '1');
  const names = async (sub: string) => {
    const response = await service.call('/v1/skills/catalog?audiences=all,sodateai,tsugimo', { headers: { authorization: `Bearer ${accountToken(sub)}` } });
    assert.equal(response.status, 200);
    return ((await response.json()) as { items: { name: string; url: string }[] }).items;
  };
  // SODATEAI は有料・TSUGIMO は無料の人
  service.plans.set('paid-1', { sodateai: true, tsugimo: false });
  const paidItems = await names('paid-1');
  assert.deepEqual(paidItems.map((i) => i.name), ['for-all', 'for-sodateai']);
  // どのサービスも使っていない人（RE:IT アカウントが鍵を出さない）・無料の人には、全員向けだけ
  assert.deepEqual((await names('nobody')).map((i) => i.name), ['for-all']);
  service.plans.set('free-1', { sodateai: false });
  assert.deepEqual((await names('free-1')).map((i) => i.name), ['for-all']);
  // ファイルも同じ確かめ。当たらない人には無いものと同じ 404
  const paidFile = paidItems.find((i) => i.name === 'for-sodateai')!;
  const file = (sub: string) => service.call(paidFile.url, { headers: { authorization: `Bearer ${accountToken(sub)}` } });
  assert.equal((await file('paid-1')).status, 200);
  assert.equal((await file('free-1')).status, 404);
  assert.equal((await file('nobody')).status, 404);
});

test('答えは5分だけ覚える。聞けない・設定が無いときは有料向けだけを出さない（D-57③、AT-077）', async (t) => {
  const { service, folder, publish } = await setup(t);
  await publish(folder('for-all'), 'all', '1');
  await publish(folder('for-sodateai'), 'sodateai', '1');
  const names = async (sub: string) =>
    ((await (await service.call('/v1/skills/catalog?audiences=all,sodateai', { headers: { authorization: `Bearer ${accountToken(sub)}` } })).json()) as { items: { name: string }[] }).items.map((i) => i.name);
  service.plans.set('cached-1', { sodateai: true });
  const before = service.planCalls;
  assert.deepEqual(await names('cached-1'), ['for-all', 'for-sodateai']);
  assert.deepEqual(await names('cached-1'), ['for-all', 'for-sodateai']);
  assert.equal(service.planCalls - before, 1);
  // 契約が切れても5分は覚えた答え、5分を過ぎたら聞き直す
  service.plans.set('cached-1', { sodateai: false });
  service.now += 4 * 60 * 1000;
  assert.deepEqual(await names('cached-1'), ['for-all', 'for-sodateai']);
  service.now += 2 * 60 * 1000;
  assert.deepEqual(await names('cached-1'), ['for-all']);
  // サービスが答えない：有料向けは出さず、覚えない（直ったら次の呼び出しで出る）
  service.plans.set('down-1', { sodateai: 'down' });
  assert.deepEqual(await names('down-1'), ['for-all']);
  service.plans.set('down-1', { sodateai: true });
  assert.deepEqual(await names('down-1'), ['for-all', 'for-sodateai']);
  // 置き場の秘密が置かれていない：有料向けは出さない
  delete service.env.DIST_CLIENT_SECRET;
  assert.deepEqual(await names('unset-1'), ['for-all']);
});
