/**
 * AT-078（D-58）：本物の RE:IT アカウントと SODATEAI（REIT_SODATEAI の手元の開発サーバ）に、SHISHOAI が本当につながるかを確かめる。
 * 偽のサーバでは見つからないずれ（鍵の宛先・接続 ID・範囲・種類・端末名・ループバックの戻り先）を、本物のコードで突き合わせる。
 *
 * 実行（毎日の自動テストには入れない。外のサービスには出ない）：
 *   1. REIT_SODATEAI で npm ci と npm run dev:setup（手元の D1 と見本の会員）。dev:account・dev:api は止めておく（同じポートを使う）
 *   2. REIT_SODATEAI_DIR=<REIT_SODATEAI の場所> npm run test:real -- --test-name-pattern AT-078
 *      Chromium は SHISHOAI_CHROMIUM（既定 /opt/pw-browsers/chromium）。無ければ飛ばす
 * 手元の D1 に足した宛先（127.0.0.1）は残すが、書き換えた行（AI の鍵の宛先・見本の会員の結び付き）は終わったら戻す。
 * 試験が RE:IT アカウント（127.0.0.1:8788）と SODATEAI の API（127.0.0.1:8787）を起動して、終わったら止める。
 *
 * 手元だけの近道（本物の画面の外）は2つ：
 *   - ログインのメールの最初の画面は Cloudflare Turnstile（外の確かめ）を通るので、メールのリンクの鍵だけを手元の D1 に置き、/verify からは本物の画面を通る
 *   - SODATEAI の会員は招待で作るので、見本の会員（dev:setup の森田）をこの試験で作った RE:IT アカウントの人に結びつける
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { MemorySecretStore } from '#runtime/secret-store';
import { weekStartOf } from '#runtime/weekly';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';
import { ACCOUNT, aimAtLoopback, API, approve, CHROMIUM, d1, DIST, mailbox, serve, signIn, SODATEAI_DIR as DIR, sql, until } from '../support/real-account.ts';

test('AT-078：本物の RE:IT アカウントでログインし、本体の接続と AI の鍵で SODATEAI を呼べる。ログインの鍵では呼べない', { skip: (!DIR && 'REIT_SODATEAI_DIR が無い（手元の REIT_SODATEAI を指す）') || (!existsSync(CHROMIUM) && `Chromium が無い（${CHROMIUM}。SHISHOAI_CHROMIUM で指す）`), timeout: 600_000 }, async (t) => {
  assert.ok(existsSync(join(DIR!, 'services/account/.wrangler/state')), 'REIT_SODATEAI で npm run dev:setup を先に動かす');
  const log: string[] = [];
  t.after(() => {
    if (process.env.AT078_LOG) console.log(log.join(''));
  });
  aimAtLoopback(t);
  const mail = await mailbox(t);
  await serve(t, 'account', 8788, { BASE_URL: ACCOUNT, MAIL_URL: mail.origin }, log);
  await serve(t, 'api', 8787, { ACCOUNT_ISSUER: ACCOUNT, ACCOUNT_JWKS_URL: `${ACCOUNT}/.well-known/jwks.json`, ACCESS_TEAM_DOMAIN: 'http://127.0.0.1:8790', ACCESS_AUD: 'dev-admin', MAIL_URL: mail.origin, APP_URL: API }, log);

  const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const accountSecrets = new MemorySecretStore();
  const h = await Harness.start(t, { openPhase2: true, accountUrl: ACCOUNT, accountSecrets, serviceOrigins: { sodateai: API }, openServices: ['sodateai'], skillsUrl: DIST });
  t.after(() => {
    if (process.env.AT078_LOG) console.log(h.logs.join('\n'));
  });

  // 1. ループバックでログインする（AT-31：ポートは毎回違う）
  const email = `at078-${Date.now()}@example.com`;
  const { url } = await h.client.call('account.login', { source: 'shishoai' });
  await page.goto(url);
  await signIn(page, email);
  await until('ログイン', async () => (await h.client.call('account.status', {})).status === 'logged_in');

  // 見本の会員を、この人に結びつける（SODATEAI の会員は招待で作るため）
  const [user] = d1('account', 'account', `SELECT id FROM user WHERE email = ${sql(email)}`);
  assert.ok(user, 'RE:IT アカウントに人ができる');
  const [member] = d1('api', 'sodateai', "SELECT id, account_sub FROM members WHERE display_name = '森田' ORDER BY created_at DESC LIMIT 1");
  assert.ok(member, '見本の会員がいる（npm run dev:setup）');
  t.after(() => d1('api', 'sodateai', `UPDATE members SET account_sub = ${sql(String(member.account_sub))} WHERE id = ${sql(String(member.id))}`));
  d1('api', 'sodateai', `UPDATE members SET account_sub = ${sql(String(user.id))} WHERE id = ${sql(String(member.id))}`);

  // 2. 本体の接続（種類 shishoai・read write・端末名）を確認コードで取る
  const link = await h.client.call('service.link', { service: 'sodateai' });
  assert.ok(link.url, '確認コードの画面の場所が返る');
  const shownLink = await approve(page, link.url!);
  assert.match(shownLink, /SHISHOAI/);
  await until('本体の接続', async () => (await h.client.call('service.links', {})).linked.includes('sodateai'));
  const [linkRow] = d1('account', 'account', `SELECT resource, scopes, device_name, status FROM connections WHERE account_id = ${sql(String(user.id))} AND ai_kind = 'shishoai'`);
  assert.equal(linkRow?.status, 'active');
  assert.equal(linkRow?.resource, API, '本体の接続の宛先は SODATEAI');
  assert.deepEqual(JSON.parse(String(linkRow?.scopes)), ['read', 'write']);
  assert.ok(String(linkRow?.device_name).length > 0, '端末名が入る');

  // 3. 本体の接続で SODATEAI の受け口を呼べる（状態・今日・経験の記録）
  const { status } = await h.client.call('service.status', { service: 'sodateai' });
  assert.ok(status, '状態が読める（API-DSK-01）');
  assert.equal(status.started, true);
  // 本物の API-DSK-04 の plan・paid から、契約の状態を見分けられる（H-R03・H-R04）
  assert.ok(['free', 'free_result', 'paid'].includes(status.contract), status.contract);
  const today = await h.client.call('today.get', { services: ['sodateai'] });
  assert.ok(JSON.stringify(today).includes('sodateai'), '今日の要約にサービスが入る');

  git(h.folder, 'init', '-b', 'main');
  git(h.folder, 'config', 'user.name', 't');
  git(h.folder, 'config', 'user.email', 't@example.com');
  git(h.folder, 'commit', '--allow-empty', '-m', 'first');
  const thread = await h.newThread();
  await h.trustFolder(thread.projectId);
  const send = h.client.call('thread.send', { threadId: thread.id, text: '書いて a.txt 1' });
  await h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'approve' });
  await send;
  await h.status(thread.id, 'completed');
  await h.client.call('git.commit', { threadId: thread.id, message: '直した' });
  const d = new Date(weekStartOf(Date.now()));
  const weekStart = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await h.client.call('review.get', { weekStart });
  await h.client.call('review.sendToGrow', { weekStart, threadId: thread.id, before: 'AT-078 の前', after: 'AT-078 の後', reason: '本物で確かめる' });
  const candidates = d1('api', 'sodateai', `SELECT id FROM experience_candidates WHERE member_id = ${sql(String(member.id))}`);
  assert.ok(candidates.length >= 1, '経験の記録が SODATEAI に届く（API-DSK-06）');

  // 4. AI の鍵（sodateai-ai・read write job assess・種類・端末名）を取り、SODATEAI の CLI がその置き場を使える
  const { pending } = await h.client.call('account.grantAi', { services: ['sodateai'], providers: ['codex'] });
  const shownAi = await approve(page, pending[0]!.url);
  assert.match(shownAi, /Codex/);
  await until('AI の鍵', async () => (await h.client.call('account.grants', {})).items.some((g: { service: string }) => g.service === 'sodateai'));
  const [aiRow] = d1('account', 'account', `SELECT scopes, device_name FROM connections WHERE account_id = ${sql(String(user.id))} AND ai_kind = 'codex' AND status = 'active'`);
  assert.deepEqual(JSON.parse(String(aiRow?.scopes)), ['read', 'write', 'job', 'assess']);
  const home = join(h.root, 'home');
  assert.ok(existsSync(join(home, '.reit/credentials/sodateai.json')), 'AI の置き場に鍵がある');
  const cli = execFileSync(process.execPath, [join(DIR!, 'cli/reit-sodateai.mjs'), 'status'], {
    env: { ...process.env, HOME: home, REIT_SODATEAI_HOME: join(home, '.reit-sodateai'), REIT_SODATEAI_URL: API, REIT_ACCOUNT_URL: ACCOUNT },
    encoding: 'utf8',
  });
  assert.equal(JSON.parse(cli).connected, true, 'SODATEAI の CLI が SHISHOAI の置いた鍵で呼べる');

  // 5. ログインの鍵（宛先は RE:IT アカウントと配布の置き場）では SODATEAI を呼べない
  const refresh = accountSecrets.get('refresh');
  assert.ok(refresh, 'ログインの更新用の鍵がある');
  const forApi = await fetch(`${ACCOUNT}/api/auth/oauth2/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: 'shishoai-desktop', resource: API }) });
  assert.notEqual(forApi.status, 200, 'ログインの鍵を SODATEAI あてに取り直せない');
  const forAccount = await fetch(`${ACCOUNT}/api/auth/oauth2/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: 'shishoai-desktop', resource: ACCOUNT }) });
  assert.equal(forAccount.status, 200);
  const loginKey = (await forAccount.json()) as { access_token: string; refresh_token: string };
  // 作り直した更新用の鍵をアプリに戻す（古い鍵はもう使えない）
  accountSecrets.set('refresh', loginKey.refresh_token);
  const withLoginKey = await fetch(`${API}/api/v1/desktop/status`, { headers: { authorization: `Bearer ${loginKey.access_token}` } });
  assert.equal(withLoginKey.status, 401, 'ログインの鍵（宛先は RE:IT アカウント）では SODATEAI を呼べない');

  // 6. RE:IT アカウントで本体の接続を切ると、SHISHOAI はつなぎ直しを案内する（ERR-136）
  await page.goto(`${ACCOUNT}/devices`);
  await page.locator('li', { hasText: 'SHISHOAI' }).getByRole('button', { name: 'この AI を切る' }).click();
  await page.waitForURL(/done/);
  await assert.rejects(h.client.call('service.status', { service: 'sodateai' }), (e: { code?: string }) => ['ERR-136', 'ERR-121'].includes(e.code ?? ''));
  await until('つなぎ直しの案内', async () => {
    const links = await h.client.call('service.links', {});
    return !links.linked.includes('sodateai') && JSON.stringify(links.failed).includes('ERR-136');
  });

  // 7. ログアウトすると、RE:IT アカウントでもログインの鍵が無効になる（鍵を返す口、RFC 7009）
  await h.client.call('account.logout', {});
  const alive = d1('account', 'account', `SELECT id FROM oauthRefreshToken WHERE userId = ${sql(String(user.id))} AND clientId = 'shishoai-desktop' AND revoked IS NULL`);
  assert.deepEqual(alive, [], 'ログインの更新用の鍵が残らない');
  const linkAfter = d1('account', 'account', `SELECT status FROM connections WHERE account_id = ${sql(String(user.id))} AND ai_kind = 'shishoai'`);
  assert.ok(linkAfter.every((row) => row.status === 'revoked'), '本体の接続も残らない');
});
