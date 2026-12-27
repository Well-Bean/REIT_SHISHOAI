/** 作業フォルダの外にあるスキルの道具を、許可の画面で許して続けて使い、設定で取り消す（D-79、SC-04・SC-19） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';

test('外の道具は場所を見せて聞き、続けて使うと選べば次から聞かず、設定で取り消せる', async (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shishoai-e2e-')));
  const [folder, kit] = [join(root, '街づくり'), join(root, 'tools', '3d-system')];
  for (const dir of [folder, kit]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(kit, 'pr_env.py'), '');
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
  await page.getByRole('radio', { name: /空/ }).check();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: '作る', exact: true }).click();

  const run = async () => {
    await page.getByRole('textbox', { name: '次に頼むこと' }).fill(`実行 python -B '${join(kit, 'pr_env.py').replaceAll('\\', '/')}' --run 'build.py'`);
    await page.getByRole('button', { name: '送る' }).click();
  };
  const keep = page.getByRole('checkbox', { name: /このプロジェクトでは、次の場所の道具を続けて使う/ });
  const done = page.getByText('許可されました（テスト用なので実行はしません）。');

  await run();
  await page.getByText('作業フォルダの外にある、次の場所を使います').waitFor();
  assert.equal(await keep.isChecked(), false);
  await keep.check();
  await screenshot(page, 'tool-places-approval');
  await page.getByRole('button', { name: '許可する' }).click();
  await done.first().waitFor();

  await run();
  await done.nth(1).waitFor();
  assert.equal(await page.locator('app-approval-dialog').count(), 0, '次からは聞かない');

  await page.getByRole('button', { name: 'その他' }).click();
  await page.getByRole('menuitem', { name: 'ルールと設定' }).click();
  await page.getByRole('heading', { name: '続けて使ってよい道具' }).waitFor();
  await page.getByText(kit, { exact: true }).scrollIntoViewIfNeeded();
  await screenshot(page, 'tool-places-settings');
  await page.getByRole('button', { name: '取り消す', exact: true }).click();
  await page.getByRole('heading', { name: '続けて使ってよい道具' }).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});
