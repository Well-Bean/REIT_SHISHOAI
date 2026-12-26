/** 運営として配る（SC-09 の「運営」、D-54）。運営が出すと決めて起動したときだけ欄が出る。資格情報ストアには書かない */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';

async function openSkills(operator: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  mkdirSync(join(root, 'home'));
  const { app, page } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_HOME: join(root, 'home'), ...(operator && { SHISHOAI_OPERATOR: '1' }) });
  const close = async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: /^Skills/ }).click();
  await page.getByRole('heading', { name: '入れた Skills' }).waitFor();
  return { page, close };
}

test('運営として起動したときだけ「運営として配る」の欄が出て、入力の窓を開いて閉じられる', async (t) => {
  const plain = await openSkills(false);
  t.after(plain.close);
  assert.equal(await plain.page.getByRole('region', { name: '運営として配る' }).count(), 0);
  await plain.close();

  const operator = await openSkills(true);
  t.after(operator.close);
  const region = operator.page.getByRole('region', { name: '運営として配る' });
  await region.waitFor();
  await region.getByText('置き場への通行証').waitFor();
  await screenshot(operator.page, '21-operator');
  await region.getByRole('button', { name: '通行証を置く' }).click();
  const dialog = operator.page.getByRole('dialog', { name: '通行証を置く' });
  await dialog.waitFor();
  // 秘密の欄は伏せて表示する
  assert.equal(await dialog.getByLabel('通行証の秘密（Client Secret）').getAttribute('type'), 'password');
  await dialog.getByRole('button', { name: '置く' }).click();
  await dialog.getByText('ID と秘密の両方を入れてください').waitFor();
  await dialog.getByRole('button', { name: 'やめる' }).click();
  await dialog.waitFor({ state: 'detached' });
});
