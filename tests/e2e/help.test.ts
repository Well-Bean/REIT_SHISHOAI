/** SC-12 ヘルプ（AT-022）：探して見つからなければ問い合わせ。診断情報は中身を見て選び、送れなければ入力が残る */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { Service } from '../support/service.ts';

test('ヘルプで探し、問い合わせる。選んだ診断情報だけが届き、送れないときは入力が残る', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const service = await Service.start(t);
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_API_URL: `${service.url}/v1` });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  await page.getByRole('button', { name: 'ヘルプ', exact: true }).click();
  await page.getByRole('heading', { name: 'ヘルプ' }).waitFor();
  await page.getByRole('textbox', { name: '使い方を探す' }).fill('学習');
  await page.getByText('AI に送られるもの・送られないもの').waitFor();
  await page.getByRole('textbox', { name: '使い方を探す' }).fill('存在しない言葉');
  await page.getByText('近い答えが見つかりませんでした').waitFor();
  await page.getByRole('button', { name: '問い合わせる' }).click();

  await page.getByText('下に出ている中身だけが送られます').waitFor();
  await page.getByRole('checkbox', { name: '直近のエラー' }).waitFor();
  await page.getByRole('button', { name: '送る', exact: true }).click();
  await page.getByText('困っていることを入れてください').waitFor();
  await page.getByRole('textbox', { name: '困っていること' }).fill('起動が遅いです');
  await page.getByRole('textbox', { name: '返事を受け取るメール' }).fill('mail');
  await page.getByRole('button', { name: '送る', exact: true }).click();
  await page.getByText('返事を受け取るメールの形を確かめてください').waitFor();
  await page.getByRole('textbox', { name: '返事を受け取るメール' }).fill('user@example.com');
  await page.getByRole('checkbox', { name: 'AI の状態' }).uncheck();
  await screenshot(page, 'help-inquiry');

  service.failMails = 3;
  await page.getByRole('button', { name: '送る', exact: true }).click();
  await page.getByText('問い合わせを送れませんでした。内容は残っています').waitFor();
  assert.equal(await page.getByRole('textbox', { name: '困っていること' }).inputValue(), '起動が遅いです');

  await page.getByRole('button', { name: '送る', exact: true }).click();
  await page.getByText('問い合わせを受け付けました').waitFor();
  assert.equal(service.mails.length, 1);
  assert.match(service.mails[0]!.text, /起動が遅いです/);
  assert.match(service.mails[0]!.text, /SHISHOAI の版/);
  assert.ok(!service.mails[0]!.text.includes('AI の状態'));
  assert.deepEqual(errors, []);
});
