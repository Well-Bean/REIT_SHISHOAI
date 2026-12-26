/** ふりかえりの問い（SC-11、FR-31、AT-025 の画面の分）。今日の段取りから誘い、選んだ答えだけを SODATEAI に送る */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

test('今日の段取りから振り返りを開き、選んだ答えだけを送ると、その月はもう出ない', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, { threads: 1, events: 2 });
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

  // ログインしていなければ誘わない
  await page.getByRole('region', { name: '今日の段取り' }).waitFor();
  assert.equal(await page.getByRole('group', { name: 'ひとことふりかえり' }).count(), 0);

  await button('設定').click();
  await button(/^RE:IT アカウント/).click();
  await button('ブラウザでログインする').click();
  let url = '';
  for (let i = 0; i < 100 && !url; i++) {
    url = (await app.evaluate(() => (globalThis as { opened?: string[] }).opened?.[0] ?? '')) as string;
    if (!url) await page.waitForTimeout(100);
  }
  assert.equal(await auth.browse(url), 200);
  await button('SODATEAIとつなぐ').click();
  await page.getByRole('checkbox', { name: 'SODATEAI' }).waitFor();
  await button('今日').click();

  const ask = page.getByRole('group', { name: 'ひとことふりかえり' });
  await ask.waitFor();
  await ask.getByRole('button', { name: '答える' }).click();
  await page.getByText('SODATEAI で身につけたことを、仕事で使えましたか').waitFor();
  await page.getByText('答えられるものだけ選んでください').waitFor();
  await page.getByRole('radio', { name: '少し' }).check();
  await screenshot(page, 'reflection');
  await button('送る').click();

  await page.getByRole('status').filter({ hasText: '答えを送りました' }).first().waitFor();
  await page.getByRole('region', { name: '今日の段取り' }).waitFor();
  assert.equal(await ask.count(), 0, 'その月はもう出さない');
  assert.deepEqual(sodateai.state.reflections?.map((r) => r['answers']), [[{ questionId: 'applied_skill', answer: 'partly' }]]);
  await logout(page);
  assert.deepEqual(errors, []);
});
