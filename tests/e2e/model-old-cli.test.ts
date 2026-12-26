/** 古い版の AI 本体では、モデルを選ぶ所に更新の入り口を出す（FR-4・FR-53、MSG-W-004） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { CODEX_ENV, installCodex } from '../support/fake-cli.ts';

test('古い版の Codex では、モデルを選ぶ所から更新へ進める', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const state = join(root, 'state.json');
  // 対応する範囲の中で、すすめる版より古い
  writeFileSync(state, JSON.stringify({ loggedIn: true, version: '0.147.0' }));
  installCodex(join(root, 'bin'));
  mkdirSync(join(root, '教室'));
  const { app, page } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_CLI_DIR: join(root, 'bin'), SHISHOAI_FAKE_STATE: state, ...CODEX_ENV });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, join(root, '教室'));
  await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: '作る', exact: true }).click();

  await page.getByRole('button', { name: /^モデル：/ }).click();
  await page.getByText('この PC の Codex（版 0.147.0）は古いため、新しいモデルが出ないことがあります。').waitFor();
  // 一覧が長くても、低い窓でも、入力欄が会話の面からはみ出さない
  for (const height of [900, 640]) {
    await app.evaluate(({ BaseWindow }, h) => BaseWindow.getAllWindows()[0]!.setContentSize(1200, h), height);
    await page.waitForTimeout(300);
    const [outer, inner] = [(await page.locator('main').boundingBox())!, (await page.locator('app-composer').boundingBox())!];
    assert.ok(inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height, `窓の高さ ${height}：入力欄が面からはみ出した`);
    await screenshot(page, `17-old-cli-${height}`);
  }
  await page.getByRole('button', { name: 'Codex を更新する' }).click();
  // AI の画面に、更新の手順の入り口がある
  await page.getByText('Codexの版 0.147.0 は動きますが古い版です').waitFor();
  await screenshot(page, '18-old-cli-connect');
});
