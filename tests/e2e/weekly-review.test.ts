/** 先週のふりかえり（SC-17、FR-47、AT-045 の画面の分）と、Phase 2 の開け閉め（D-56、AT-072・AT-075） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';

test('先週に片づいた依頼があれば、今日の段取りの奥にふりかえりが1枚。開くと数字が出て、まとめは押したときだけ', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  const start = (env: Record<string, string> = {}) => launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', ...env });
  let { app, page, errors } = await start({ SHISHOAI_PHASE_2: '1' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const stage = () => page.getByRole('region', { name: '今日の段取り' });

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('やあ');
  await button('送る').click();
  await page.getByText(/テスト用の返事です/).waitFor();
  // 今週の分は、まだ「先週」ではない
  await button('今日').click();
  await stage().waitFor();
  assert.equal(await stage().getByText(/先週は/).count(), 0);
  await app.close();

  // Phase 2 を閉じた起動では、1週間たっても出ない（AT-072）
  ({ app, page, errors } = await start({ SHISHOAI_PHASE_2: '0', SHISHOAI_NOW_OFFSET_DAYS: '7' }));
  await stage().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await stage().getByText(/先週は/).count(), 0);
  await app.close();

  // 開けた起動で1週間たつと、奥に1枚
  ({ app, page, errors } = await start({ SHISHOAI_PHASE_2: '1', SHISHOAI_NOW_OFFSET_DAYS: '7' }));
  await stage().waitFor();
  await stage().getByRole('button', { name: 'ぜんぶ見る' }).click();
  await stage().getByText(/先週は、AI の作業が1つ終わりました/).first().waitFor();
  await stage().getByRole('button', { name: 'ふりかえる' }).click();

  const review = page.getByRole('region', { name: '先週の数字' });
  await review.getByText('AI の作業が終わった', { exact: true }).waitFor();
  await review.getByText('あなたが終わりにした', { exact: true }).waitFor();
  assert.deepEqual(await review.locator('dd').allTextContents(), ['1', '0', '0']);
  assert.equal(await review.locator('dd').first().textContent(), '1');
  // Git を使っていなくても、本人が「自分で直した」と選べて、取り消せる（AT-100、D-70⑤）
  await review.getByText('「自分で直した」と選んだもの、元に戻したものは、まだありません').waitFor();
  await review.getByRole('button', { name: '自分で直した', exact: true }).click();
  await review.getByRole('button', { name: '選ぶのをやめる' }).waitFor();
  assert.deepEqual(await review.locator('dd').allTextContents(), ['1', '0', '1']);
  await screenshot(page, 'weekly-review-picked');
  await review.getByRole('button', { name: '選ぶのをやめる' }).click();
  await review.getByRole('button', { name: '自分で直した', exact: true }).waitFor();
  await screenshot(page, 'weekly-review');
  // 押したときだけ、自分の AI にまとめを頼む
  const summary = page.getByRole('region', { name: '短いまとめ' });
  await summary.getByText(/押したときだけ/).waitFor();
  await button('AI でまとめる').click();
  // テスト用の AI は頼まれた文をそのまま返すので、その頭の4行がまとめになる
  await summary.getByText(/AI に頼んだ仕事の記録/).waitFor();
  assert.equal(await button('AI でまとめる').count(), 0);

  // 開いたら、今日の段取りからは外れる
  await button('今日').click();
  await stage().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await stage().getByText(/先週は/).count(), 0);
  assert.deepEqual(errors, []);
});
