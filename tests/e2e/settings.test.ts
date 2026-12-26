/** 設定の画面（SC-09）：見た目（AT-039・049 の画面の分）とキャラ（AT-063 の設定の分） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import aurora from '../../resources/skins/aurora.json' with { type: 'json' };
import sunrise from '../../resources/skins/sunrise.json' with { type: 'json' };
import { launch, screenshot } from '../support/electron.ts';

const bg = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());

test('スキンを選ぶとその場で変わり、元に戻せる。開き直しても残る。キャラと声の強さも選べる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const env = { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2', SHISHOAI_HOME: join(root, 'home') };
  let { app, page, errors } = await launch(['.'], env);
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('heading', { name: '設定' }).waitFor();
  await screenshot(page, 'settings-list');
  await page.getByRole('button', { name: /見た目/ }).click();
  await page.getByRole('radio', { name: /SUNRISE/ }).check();
  await page.getByText('SUNRISEにしました').waitFor();
  assert.equal(await bg(page), sunrise.tokens.bg);
  await screenshot(page, 'settings-sunrise');
  await page.getByRole('button', { name: '元に戻す' }).click();
  await page.waitForFunction((want) => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === want, aurora.tokens.bg);
  // OS の明るさが変わっても、組を持たないスキンはそのまま
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await bg(page), aurora.tokens.bg);

  await page.getByRole('radio', { name: /SUNRISE/ }).check();
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: /応答のキャラ/ }).click();
  await page.getByText('本人ではなく、ししょーらしさを示す AI').waitFor();
  await page.getByRole('radio', { name: /通常版/ }).check();
  await page.getByText('通常版にしました').waitFor();
  await page.getByRole('radio', { name: 'オフ' }).check();
  assert.deepEqual(errors, []);

  await app.close();
  ({ app, page, errors } = await launch(['.'], env));
  await page.waitForFunction((want) => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === want, sunrise.tokens.bg);
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: /応答のキャラ/ }).click();
  assert.equal(await page.getByRole('radio', { name: /通常版/ }).isChecked(), true);
  assert.equal(await page.getByRole('radio', { name: 'オフ' }).isChecked(), true);
  assert.deepEqual(errors, []);
});

test('データ：会話を全部消すと、件数と大きさを見せて確かめてから消す。ネットが切れたら知らせを出したままにする', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, 'メモ');
  mkdirSync(folder);
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_HOME: join(root, 'home') });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('こんにちは');
  await button('送る').click();
  await page.getByText(/テスト用の返事です/).waitFor();

  // SC-03 ⑳：オフラインの間は知らせを出したまま。会話はそのまま読める（AT-012 の画面の分）
  await page.context().setOffline(true);
  await page.getByRole('status').filter({ hasText: 'インターネットにつながっていません' }).waitFor();
  await page.getByText(/テスト用の返事です/).waitFor();
  await page.context().setOffline(false);
  await page.getByRole('status').filter({ hasText: 'インターネットにつながっていません' }).waitFor({ state: 'detached' });

  await button('設定').click();
  await page.getByRole('button', { name: /データ/ }).click();
  await page.getByText(/^1件・/).first().waitFor();
  await screenshot(page, 'settings-data');
  await button('会話を全部消す').click();
  const confirm = page.getByRole('dialog');
  await confirm.getByText(/会話（全部）を消します（1件・.+）。元に戻せません/).waitFor();
  await confirm.getByRole('button', { name: '会話を全部消す' }).click();
  await page.getByText('消しました').waitFor();
  await page.getByText(/^0件・0 KB/).first().waitFor();
  assert.deepEqual(errors, []);
});
