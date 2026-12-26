/** SODATEAI に残す（SC-08、FR-29・FR-48、AT-046 の画面の分）。先週のふりかえりから1つ選び、前・後・理由を書いて送る */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Database } from '#runtime/database';
import { launch, screenshot, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

test('ふりかえりの「自分で手を入れたもの」から SODATEAI に送る。ログインと理由が要り、送ると判子が付く', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  // 会話 1 は本人がコミットして「自分で直した」と選ぶ会話、会話 2 は AI だけで終わった会話
  seed(root, { threads: 2, events: 2 });
  // seed の会話は今週の時刻なので、ふりかえりの対象は下で足す先週の記録だけ
  const db = new Database(join(root, 'data', 'shishoai.db'));
  // 先週の記録にする（時計はずらさない。ずらすと RE:IT アカウントの鍵の期限が合わない）
  const now = Date.now() - 7 * 24 * 60 * 60 * 1000;
  db.run(
    `INSERT INTO thread_events (id, thread_id, seq, turn_no, kind, payload, created_at) VALUES
       ('01JX0000000000000000000001', '00000000000000000000000001', 10, 2, 'status', json_object('status','completed'), ?1),
       ('01JX0000000000000000000002', '00000000000000000000000001', 11, 2, 'git_op', json_object('op','commit','files',1), ?1),
       ('01JX0000000000000000000003', '00000000000000000000000002', 10, 2, 'status', json_object('status','completed'), ?1)`,
    now,
  );
  db.close();

  const auth = await FakeAccount.start(t);
  const sodateai: FakePartner = await FakePartner.start(t, 'sodateai', { started: true, accepts: (token) => auth.appKey(token, 'sodateai') });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_FAKE_AI: '1',
    SHISHOAI_PHASE_2: '1',
    SHISHOAI_OPEN_SERVICES: 'sodateai',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

  // 今日の段取りの奥から先週のふりかえりへ
  const stage = page.getByRole('region', { name: '今日の段取り' });
  // SODATEAI のカードが届く前後で、ふりかえりが手前の1枚か奥の1枚かが変わる。どちらでも「ふりかえる」まで進む
  const reflect = stage.getByRole('button', { name: 'ふりかえる' });
  const all = stage.getByRole('button', { name: 'ぜんぶ見る' });
  for (let i = 0; i < 100 && !(await reflect.first().isVisible()); i++) {
    if ((await all.isVisible()) && (await all.getAttribute('aria-pressed')) !== 'true') await all.click();
    else await page.waitForTimeout(100);
  }
  await reflect.first().click();
  const numbers = page.getByRole('region', { name: '先週の数字' });
  await numbers.getByText('会話 1').waitFor();
  // コミットしただけ・AI の作業が終わっただけでは送れない。本人が「自分で直した」と選んだものだけ（D-70⑤）
  assert.equal(await numbers.getByRole('button', { name: 'SODATEAI に残す' }).count(), 0);
  await numbers.getByRole('listitem').filter({ hasText: '会話 1' }).getByRole('button', { name: '自分で直した' }).click();
  await numbers.getByRole('button', { name: 'SODATEAI に残す' }).click();

  // ログインしていなければ、次の1手はログイン
  await page.getByText('SODATEAI に送るには、RE:IT アカウントでログインしてください').waitFor();
  await button('ログインする').click();
  let url = '';
  for (let i = 0; i < 100 && !url; i++) {
    url = (await app.evaluate(() => (globalThis as { opened?: string[] }).opened?.[0] ?? '')) as string;
    if (!url) await page.waitForTimeout(100);
  }
  assert.equal(await auth.browse(url), 200);
  await page.getByText('「前」と「後」を書いてください').waitFor();

  await page.getByLabel('前（AI が出したもの）').fill('値引きの理由が書いていなかった');
  await page.getByLabel('後（自分で直したもの）').fill('値引きの理由を一文足した');
  // 理由が空なら送らない（PT-02）
  await button('送る').click();
  await page.getByText('理由を1行でも書いてください').waitFor();
  assert.deepEqual(sodateai.state.experiences, []);
  await page.getByRole('textbox', { name: '直した理由' }).fill('相手が説明しやすいように');
  await screenshot(page, 'grow-send');
  await button('送る').click();

  await page.getByRole('img', { name: '送りました' }).waitFor();
  await page.getByRole('status').filter({ hasText: 'SODATEAI の実践記録に送りました' }).first().waitFor();
  await screenshot(page, 'grow-sent');
  assert.equal(sodateai.state.experiences.length, 1);
  assert.deepEqual(
    [sodateai.state.experiences[0]!['before'], sodateai.state.experiences[0]!['after'], sodateai.state.experiences[0]!['reason']],
    ['値引きの理由が書いていなかった', '値引きの理由を一文足した', '相手が説明しやすいように'],
  );
  assert.ok(!JSON.stringify(sodateai.state.experiences[0]).includes('会話 1'), '会話の題名は送らない');

  // ふりかえりに戻ると、送った印が付いている
  await button(/先週のふりかえりに戻る/).click();
  await numbers.getByText('SODATEAI に送りました').waitFor();
  await logout(page);
  assert.deepEqual(errors, []);
});
