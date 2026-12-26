/**
 * AT-078（TSUGIMO、D-58・H-R03・H-R04）：本物の RE:IT アカウントと TSUGIMO（REIT_TSUGIMO の手元の Worker）に、SHISHOAI が本当につながるかを確かめる。
 * SODATEAI の AT-078（account-keys.test.ts）と同じ流れを TSUGIMO で通し、契約の状態（有料・猶予中・支払いの問題・解約・無料・無料の成果あり・
 * 利用停止・事業者なし）を本物の API-DSK-03 の応答から見分けられるかを確かめる。TSUGIMO の stg はまだ無いので、年内はこの手元の本物どうしで確かめる。
 *
 * 実行（毎日の自動テストには入れない。外のサービスには出ない）：
 *   1. REIT_SODATEAI で npm ci と npm run dev:setup。dev:account は止めておく（同じポートを使う）
 *   2. REIT_TSUGIMO の backend で npm ci、cli/node で npm ci と npm run build
 *   3. REIT_SODATEAI_DIR=<REIT_SODATEAI> REIT_TSUGIMO_DIR=<REIT_TSUGIMO> npm run test:real -- --test-name-pattern 'AT-078（TSUGIMO'
 * TSUGIMO の D1 は一時フォルダに作って終わったら消す（種は backend/scripts/fixtures/seed.sql。Workers AI・Vectorize・画面のファイルは外す）。
 * RE:IT アカウントの手元の D1 には、TSUGIMO の登録（クライアント tsugimo・tsugimo-ai と宛先 127.0.0.1:8789）を足したまま残す。
 *
 * 手元だけの近道（本物の画面の外）：
 *   - ログインのメールの最初の画面（Turnstile）は飛ばす（AT-078 と同じ）
 *   - TSUGIMO の利用者は Web のログインで作るので、種のオーナー（山田）をこの試験で作った RE:IT アカウントの人に結びつける
 *   - 契約の状態は TSUGIMO の D1 を直に書き換えて作る（Stripe を通さない）
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness } from '../support/harness.ts';
import { ACCOUNT, approve, CHROMIUM, d1, d1At, local, mailbox, serve, serveWrangler, signIn, SODATEAI_DIR, sql, until, wranglerJs } from '../support/real-account.ts';

const TSUGIMO_DIR = process.env.REIT_TSUGIMO_DIR;
const TSG = 'http://127.0.0.1:8789';
/** 配布の置き場（ログインの鍵の宛先として登録するだけ。AT-078 と同じ） */
const DIST = 'http://127.0.0.1:8791';
/** TSUGIMO の範囲（REITAccount D-11 の登録どおり） */
const TSG_SCOPES = '["read","write","job","approve","agent","customers:read","customers:write","offline_access"]';
const CLIENT_SECRET = 'real-test-tsugimo-client-secret';
/** RE:IT アカウントから TSUGIMO への知らせ（接続の取り消しなど、API-WH-03）の共有の鍵 */
const WEBHOOK_SECRET = 'real-test-tsugimo-webhook-secret';
/** 種（seed.sql）の事業者・契約・オーナー */
const TENANT = '01JX00000000000000000000T1';
const SUB = '01JX0000000000000000000SB1';
const OWNER = '01JX00000000000000000000W1';

/** RE:IT アカウントに TSUGIMO を登録する（運営画面の「サービスを登録する」と同じ行、宛先は手元の 127.0.0.1:8789） */
function register(): void {
  const hash = createHash('sha256').update(CLIENT_SECRET).digest('base64url');
  d1('account', 'account', [
    `INSERT INTO oauthClient (id, clientId, clientSecret, name, redirectUris, scopes, grantTypes, responseTypes, tokenEndpointAuthMethod, requirePKCE, metadata)
     VALUES ('tsugimo', 'tsugimo', ${sql(hash)}, 'TSUGIMO', ${sql(`["${TSG}/api/v1/auth/reit/callback","shishoai://tsugimo/callback"]`)}, '["openid","profile","email"]', '["authorization_code"]', '["code"]', 'client_secret_basic', 1, ${sql(JSON.stringify({ webhookUrl: `${TSG}/api/v1/webhooks/reit-account` }))})
     ON CONFLICT (clientId) DO UPDATE SET clientSecret = excluded.clientSecret, redirectUris = excluded.redirectUris, metadata = excluded.metadata;`,
    `INSERT INTO oauthClient (id, clientId, name, redirectUris, scopes, grantTypes, responseTypes, tokenEndpointAuthMethod, metadata)
     VALUES ('tsugimo-ai', 'tsugimo-ai', 'TSUGIMO の AI', '[]', ${sql(TSG_SCOPES)}, '["urn:ietf:params:oauth:grant-type:device_code","refresh_token"]', '[]', 'none', ${sql(JSON.stringify({ service: 'tsugimo', resource: TSG }))})
     ON CONFLICT (clientId) DO UPDATE SET scopes = excluded.scopes, metadata = excluded.metadata;`,
    `INSERT INTO oauthResource (id, identifier, name, allowedScopes) VALUES ('real-tsugimo', ${sql(TSG)}, 'TSUGIMO', ${sql(TSG_SCOPES)}) ON CONFLICT DO NOTHING;`,
    `INSERT INTO oauthResource (id, identifier, name, allowedScopes) VALUES ('at078-account', ${sql(ACCOUNT)}, 'RE:IT アカウント', '["openid","offline_access"]') ON CONFLICT DO NOTHING;`,
    `INSERT INTO oauthResource (id, identifier, name, allowedScopes) VALUES ('at078-dist', ${sql(DIST)}, '配布の置き場', '["openid","offline_access"]') ON CONFLICT DO NOTHING;`,
    ...[
      ['tsugimo', TSG],
      ['tsugimo-ai', TSG],
      ['shishoai-desktop', ACCOUNT],
      ['shishoai-desktop', DIST],
    ].map(([client, resource]) => `INSERT INTO oauthClientResource (id, clientId, resourceId, createdAt) SELECT ${sql(`real-${client}-${resource}`)}, ${sql(client!)}, ${sql(resource!)}, '2026-12-22' WHERE NOT EXISTS (SELECT 1 FROM oauthClientResource WHERE clientId = ${sql(client!)} AND resourceId = ${sql(resource!)});`),
  ].join('\n'));
}

/** TSUGIMO の Worker の設定を一時フォルダに作る（cli/test/real_api.sh と同じ：AI・Vectorize・画面のファイルを外す） */
function tsugimoConfig(work: string): string[] {
  const api = join(TSUGIMO_DIR!, 'backend/workers/api');
  const text = readFileSync(join(api, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
  const c = JSON.parse(text) as Record<string, unknown> & { main: string; d1_databases: { migrations_dir: string }[] };
  delete c.ai;
  delete c.vectorize;
  delete c.assets;
  delete c.$schema;
  c.main = join(api, c.main);
  for (const d of c.d1_databases) d.migrations_dir = join(api, d.migrations_dir);
  writeFileSync(join(work, 'wrangler.json'), JSON.stringify(c, null, 2));
  return ['-c', 'wrangler.json', '--local', '--persist-to', './state'];
}

test('AT-078（TSUGIMO）：本物の RE:IT アカウントと TSUGIMO で、本体の接続・今日・契約の状態・AI の鍵がそろう', { skip: (!SODATEAI_DIR && 'REIT_SODATEAI_DIR が無い') || (!TSUGIMO_DIR && 'REIT_TSUGIMO_DIR が無い（手元の REIT_TSUGIMO を指す）') || (!existsSync(CHROMIUM) && `Chromium が無い（${CHROMIUM}）`), timeout: 600_000 }, async (t) => {
  assert.ok(existsSync(join(SODATEAI_DIR!, 'services/account/.wrangler/state')), 'REIT_SODATEAI で npm run dev:setup を先に動かす');
  const cliMain = join(TSUGIMO_DIR!, 'cli/node/dist/main.js');
  assert.ok(existsSync(cliMain), 'REIT_TSUGIMO の cli/node で npm run build を先に動かす');
  const log: string[] = [];
  t.after(() => {
    if (process.env.AT078_LOG) console.log(log.join(''));
  });

  // TSUGIMO の手元の D1（一時フォルダ）に、移行・種・Skills のカタログを入れる
  const work = mkdtempSync(join(tmpdir(), 'tsugimo-real-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const config = tsugimoConfig(work);
  const tsg = (command: string) => d1At(work, config, 'tsugimo-core', command);
  const wr = (...args: string[]) => execFileSync(process.execPath, [wranglerJs(), ...args, ...config], { cwd: work, env: local, stdio: ['ignore', 'pipe', 'pipe'] });
  wr('d1', 'migrations', 'apply', 'tsugimo-core');
  wr('d1', 'execute', 'tsugimo-core', '--yes', '--file', join(TSUGIMO_DIR!, 'backend/scripts/fixtures/seed.sql'));
  writeFileSync(join(work, 'catalog.sql'), execFileSync(process.execPath, [join(TSUGIMO_DIR!, 'cli/scripts/catalog.mjs')], { encoding: 'utf8' }));
  wr('d1', 'execute', 'tsugimo-core', '--yes', '--file', join(work, 'catalog.sql'));

  register();
  const mail = await mailbox(t);
  // 知らせの鍵は dev:setup の SODATEAI の分に TSUGIMO の分を足して渡す
  const devVars = readFileSync(join(SODATEAI_DIR!, 'services/account/.dev.vars'), 'utf8').match(/^WEBHOOK_SECRETS='(.*)'$/m)?.[1] ?? '{}';
  const webhookSecrets = JSON.stringify({ ...(JSON.parse(devVars) as Record<string, string>), tsugimo: WEBHOOK_SECRET });
  await serve(t, 'account', 8788, { BASE_URL: ACCOUNT, MAIL_URL: mail.origin, WEBHOOK_SECRETS: webhookSecrets }, log);
  await serveWrangler(t, 'tsugimo', 8789, work, [...config, '--var', `ACCOUNT_ISSUER:${ACCOUNT}`, '--var', `APP_ORIGIN:${TSG}`, '--var', `ACCOUNT_CLIENT_SECRET:${CLIENT_SECRET}`, '--var', `ACCOUNT_WEBHOOK_SECRET:${WEBHOOK_SECRET}`, '--var', 'SESSION_SECRET:real-test-secret-0123456789abcdef', '--var', 'DATA_ENCRYPTION_KEYS:realtest:0123456789abcdef0123456789abcdef'], log);

  const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const accountSecrets = new MemorySecretStore();
  const h = await Harness.start(t, { openPhase2: true, accountUrl: ACCOUNT, accountSecrets, serviceOrigins: { tsugimo: TSG }, openServices: ['tsugimo'], skillsUrl: DIST });
  t.after(() => {
    if (process.env.AT078_LOG) console.log(h.logs.join('\n'));
  });

  // 1. ループバックでログインする
  const email = `at078-tsugimo-${Date.now()}@example.com`;
  const { url } = await h.client.call('account.login', { source: 'shishoai' });
  await page.goto(url);
  await signIn(page, email);
  await until('ログイン', async () => (await h.client.call('account.status', {})).status === 'logged_in');
  const [user] = d1('account', 'account', `SELECT id FROM user WHERE email = ${sql(email)}`);
  assert.ok(user, 'RE:IT アカウントに人ができる');
  // 種のオーナーを、この人に結びつける（TSUGIMO の利用者は Web のログインで作るため）
  tsg(`UPDATE users SET account_sub = ${sql(String(user.id))} WHERE id = ${sql(OWNER)}`);

  // 2. 本体の接続（tsugimo-ai・種類 shishoai・read write）を確認コードで取る
  const link = await h.client.call('service.link', { service: 'tsugimo' });
  assert.ok(link.url, '確認コードの画面の場所が返る');
  assert.match(await approve(page, link.url!), /SHISHOAI/);
  await until('本体の接続', async () => (await h.client.call('service.links', {})).linked.includes('tsugimo'));
  const [linkRow] = d1('account', 'account', `SELECT resource, scopes, status FROM connections WHERE account_id = ${sql(String(user.id))} AND ai_kind = 'shishoai'`);
  assert.equal(linkRow?.status, 'active');
  assert.equal(linkRow?.resource, TSG, '本体の接続の宛先は TSUGIMO');
  assert.deepEqual(JSON.parse(String(linkRow?.scopes)), ['read', 'write']);

  // 3. 本物の API-DSK-03 の形から契約の状態を見分ける（H-R03・H-R04）。最初は種のとおり有料
  const contract = async () => (await h.client.call('service.status', { service: 'tsugimo' })).status!;
  const first = await contract();
  assert.equal(first.started, true);
  assert.equal(first.contract, 'paid');
  const bound = tsg(`SELECT tenant_id, ai_kind FROM ai_connections WHERE user_id = ${sql(OWNER)} AND connection_id <> 'cid-capture-key'`);
  assert.deepEqual(bound.map((r) => r.tenant_id), [TENANT], `所属が1つなので本体の接続は事業者に結び付く：${JSON.stringify(bound)}`);

  // 今日（API-DSK-02）：朝の作成の前なので「まだ作っていない」を 0 件と取り違えない（H-R02）
  const today = await h.client.call('today.get', { services: ['tsugimo'] });
  const card = today.cards.find((c) => 'service' in c && c.service === 'tsugimo');
  assert.ok(card && 'notGenerated' in card && card.notGenerated, `今日のまだ作っていない札が出る：${JSON.stringify(today.cards)}`);

  const later = Date.now() + 86_400_000;
  const cases: [what: string, sqlText: string, expect: string][] = [
    ['猶予中の支払いの遅れは有料のまま', `UPDATE subscriptions SET status = 'past_due', grace_until = ${later} WHERE id = ${sql(SUB)}`, 'paid'],
    ['猶予の切れた支払いの遅れ', `UPDATE subscriptions SET status = 'past_due', grace_until = 1 WHERE id = ${sql(SUB)}`, 'payment_issue'],
    ['未払い', `UPDATE subscriptions SET status = 'unpaid', grace_until = NULL WHERE id = ${sql(SUB)}`, 'payment_issue'],
    ['解約', `UPDATE subscriptions SET status = 'canceled' WHERE id = ${sql(SUB)}`, 'canceled'],
    ['無料体験', `UPDATE subscriptions SET status = 'free' WHERE id = ${sql(SUB)}`, 'free'],
    ['無料体験の成果を確かめた', `UPDATE subscriptions SET status = 'free_done' WHERE id = ${sql(SUB)}`, 'free_result'],
    ['有料でも事業者が利用停止', `UPDATE subscriptions SET status = 'active' WHERE id = ${sql(SUB)}; UPDATE tenants SET status = 'suspended', suspended_at = 1 WHERE id = ${sql(TENANT)}`, 'suspended'],
  ];
  for (const [what, change, expect] of cases) {
    tsg(change);
    assert.equal((await contract()).contract, expect, what);
  }
  tsg(`UPDATE tenants SET status = 'active', suspended_at = NULL WHERE id = ${sql(TENANT)}`);
  assert.equal((await contract()).contract, 'paid', '戻すと有料');

  // 4. AI の鍵（tsugimo-ai・TSUGIMO の範囲）を取り、TSUGIMO の CLI が SHISHOAI の置いた鍵で呼べる（H1）
  const { pending } = await h.client.call('account.grantAi', { services: ['tsugimo'], providers: ['codex'] });
  assert.match(await approve(page, pending[0]!.url), /Codex/);
  await until('AI の鍵', async () => (await h.client.call('account.grants', {})).items.some((g: { service: string }) => g.service === 'tsugimo'));
  const [aiRow] = d1('account', 'account', `SELECT scopes, resource FROM connections WHERE account_id = ${sql(String(user.id))} AND ai_kind = 'codex' AND status = 'active'`);
  assert.equal(aiRow?.resource, TSG);
  assert.deepEqual(JSON.parse(String(aiRow?.scopes)), ['read', 'write', 'job', 'approve', 'customers:read', 'customers:write']);
  const home = join(h.root, 'home');
  assert.ok(existsSync(join(home, '.reit/credentials/tsugimo.json')), 'AI の置き場に鍵がある');
  const doctor = execFileSync(process.execPath, [cliMain, 'doctor', '--json'], {
    env: { ...local, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), TSUGIMO_ACCOUNT_URL: ACCOUNT, TSUGIMO_CREDENTIAL_STORE: 'file', TSUGIMO_NO_BROWSER: '1' },
    encoding: 'utf8',
  });
  const checks = (JSON.parse(doctor) as { checks: { id: string; status: string; detail: string }[] }).checks;
  for (const id of ['server', 'key', 'api', 'business']) {
    const check = checks.find((c) => c.id === id);
    assert.equal(check?.status, 'ok', `tsugimo doctor の ${id}：${JSON.stringify(check)}`);
  }

  // 5. ログインの鍵（宛先は RE:IT アカウントと配布の置き場）では TSUGIMO を呼べない
  const refresh = accountSecrets.get('refresh');
  assert.ok(refresh);
  const forAccount = await fetch(`${ACCOUNT}/api/auth/oauth2/token`, { method: 'POST', body: new URLSearchParams([['grant_type', 'refresh_token'], ['refresh_token', refresh], ['client_id', 'shishoai-desktop'], ['resource', ACCOUNT], ['resource', DIST]]) });
  assert.equal(forAccount.status, 200);
  const loginKey = (await forAccount.json()) as { access_token: string; refresh_token: string };
  accountSecrets.set('refresh', loginKey.refresh_token);
  const withLoginKey = await fetch(`${TSG}/api/v1/desktop/status`, { headers: { authorization: `Bearer ${loginKey.access_token}` } });
  assert.equal(withLoginKey.status, 401, 'ログインの鍵では TSUGIMO を呼べない');

  // 6. RE:IT アカウントで本体の接続を切ると、つなぎ直しを案内する（ERR-136）
  await page.goto(`${ACCOUNT}/devices`);
  await page.locator('li', { hasText: 'SHISHOAI' }).getByRole('button', { name: 'この AI を切る' }).click();
  await page.waitForURL(/done/);
  await assert.rejects(h.client.call('service.status', { service: 'tsugimo' }), (e: { code?: string }) => ['ERR-136', 'ERR-121'].includes(e.code ?? ''));
  await until('つなぎ直しの案内', async () => {
    const links = await h.client.call('service.links', {});
    return !links.linked.includes('tsugimo') && JSON.stringify(links.failed).includes('ERR-136');
  });
  await h.client.call('account.logout', {});
});
