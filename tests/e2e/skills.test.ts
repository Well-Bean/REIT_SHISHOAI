/** Skills の画面（FR-56、AT-064・AT-065）。ファイルを選ぶ → 名前を直す → 入れる → 外す */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { makeZip } from '../support/zip-writer.ts';

test('書き出した Skills を、名前を直して2つの AI に入れ、外せる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const zip = join(root, 'Sales Coach.zip');
  writeFileSync(
    zip,
    makeZip([
      { path: 'plugin.json', data: JSON.stringify({ extensions: { 'com.openai': { interface: { displayName: 'テストのコーチ' } } } }) },
      { path: 'skills/instructions/SKILL.md', data: '---\ndescription: 営業の文を見直すときに使う\nname: instructions\n---\n\n# 手順\n' },
    ]),
  );
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2', SHISHOAI_HOME: home });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const choose = (path: string) =>
    app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, path);

  // 「AI をつなぐ」は設定から開く
  mkdirSync(join(root, '教室'));
  await choose(join(root, '教室'));
  await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: '作る', exact: true }).click();

  await choose(zip);
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: /^Skills/ }).click();
  await page.getByRole('status').filter({ hasText: '人からもらった Skills' }).waitFor();
  await page.getByRole('button', { name: 'zip を選ぶ' }).first().click();

  await page.getByText('テストのコーチ').waitFor();
  await page.getByText('名前がぶつかります').waitFor();
  const name = page.getByLabel('名前（英小文字・数字・ハイフン）');
  assert.equal(await name.inputValue(), 'sales-coach');
  await name.fill('Bad Name');
  assert.equal(await page.getByRole('button', { name: '入れる', exact: true }).getAttribute('aria-disabled'), 'true');
  await name.fill('my-coach');
  await screenshot(page, '20-skills-preview');
  await page.getByRole('button', { name: '入れる', exact: true }).click();

  await page.getByRole('status').filter({ hasText: '「my-coachを使って」' }).waitFor();
  for (const provider of ['codex', 'claude_code']) {
    const md = readFileSync(join(home, `.fake-${provider}`, 'skills', 'my-coach', 'SKILL.md'), 'utf8');
    assert.match(md, /name: my-coach/);
  }
  await screenshot(page, '21-skills-installed');

  await page.getByRole('button', { name: 'my-coachを外す' }).click();
  await page.getByRole('button', { name: '外す', exact: true }).last().click();
  await page.getByText('まだ Skills を入れていません').waitFor();
  assert.ok(!existsSync(join(home, '.fake-codex', 'skills', 'my-coach')));
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: '普段使いに戻る' }).click();
  await page.getByRole('button', { name: '送る' }).waitFor();
  assert.deepEqual(errors, []);
});
