/** 利用量の目安（FR-34、AT-027 の画面の分、SC-03 EV-22・SC-02）。API キー方式のときだけ、入力欄の下に目安を出し、決めた上限の80%で知らせる */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ulid } from '#core/ulid';
import { Database } from '#runtime/database';
import { launch, screenshot } from '../support/electron.ts';

test('API キー方式のときだけ目安が出る。上限を決めると、80%を超えたときに知らせる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  const data = join(root, 'data');
  const start = () => launch(['.'], { SHISHOAI_DATA_DIR: data, SHISHOAI_FAKE_AI: '1', SHISHOAI_PHASE_2: '1' });
  let { app, page, errors } = await start();
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const send = async (text: string) => {
    await page.getByRole('textbox', { name: '次に頼むこと' }).fill(text);
    await button('送る').click();
    await page.getByText(`「${text}」を受け取りました。これはテスト用の返事です。`).waitFor();
  };

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await send('一つ目');
  // サインイン方式（試験用の AI）では出さない
  await page.waitForTimeout(500);
  assert.equal(await page.getByText(/利用量の目安/).count(), 0);
  await app.close();

  // 試験用の AI には API キーを登録できないので、閉じている間に方式だけ書き換える
  const db = new Database(join(data, 'shishoai.db'));
  const provider = (db.get<{ provider: string }>('SELECT provider FROM threads LIMIT 1'))!.provider;
  db.run("INSERT INTO ai_connections (id, provider, auth_method) VALUES (?, ?, 'api_key') ON CONFLICT (provider) DO UPDATE SET auth_method='api_key'", ulid(), provider);
  db.close();

  ({ app, page, errors } = await start());
  await page.getByRole('button', { name: 'SHISHOAI', exact: true }).click();
  await send('二つ目');
  await page.getByText('この依頼の利用量の目安：$0.25（今月 $0.25）').waitFor();
  await screenshot(page, 'usage-estimate');

  // 札を押すと AI の画面へ。月の上限を決める
  await button(/利用量の目安/).click();
  await button(/月の上限を決める/).click();
  await page.getByRole('textbox', { name: '月の上限（米ドル）' }).fill('0.6');
  await button('決める').click();
  await page.getByRole('textbox', { name: '月の上限（米ドル）' }).waitFor({ state: 'detached' });
  await button(/戻る/).first().click();

  await send('三つ目');
  await page.getByText(/今月の利用量の目安が、決めた上限の80%を超えました（\$0\.50／\$0\.60）/).waitFor();
  assert.deepEqual(errors, []);
});
