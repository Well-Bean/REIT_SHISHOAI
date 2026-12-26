/** AI をつなぐ画面（SC-02）と、AI Runtime の起こし直し */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { CODEX_ENV, installCodex } from '../support/fake-cli.ts';

test('未ログイン → 直し方を1つ出す → つながる → Runtime が落ちても続けられる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const state = join(root, 'state.json');
  const set = (value: object) => writeFileSync(state, JSON.stringify(value));
  set({ loggedIn: false });
  installCodex(join(root, 'bin'));
  mkdirSync(join(root, '教室'));
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_CLI_DIR: join(root, 'bin'),
    SHISHOAI_FAKE_STATE: state,
    ...CODEX_ENV,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  await page.getByText('使う AI をつなぎましょう').waitFor();
  await page.getByRole('button', { name: 'AI をつなぐ' }).first().click();
  await page.getByText('Claude Codeが見つかりません').waitFor();
  await page.getByRole('status').filter({ hasText: 'Codexにサインインすると使えます' }).waitFor();
  await screenshot(page, '5-connect');

  // 計画 B（SH-04・SH-05）：入れる前に有料の契約が要ることと、3つの手順・公式の1行を見せる
  await page.getByRole('button', { name: 'Claude Code の入れ方を見る' }).click();
  await page.getByRole('dialog', { name: 'Claude Code を入れる' }).waitFor();
  await page.getByText('Claude Code は、Claude の有料プラン（Pro・Max など）で使えます。無料プランでは使えません').waitFor();
  await page.getByText(/^1\/3 入れる/).waitFor();
  await page.getByText(/^2\/3 サインイン/).waitFor();
  await page.getByText(/^3\/3 確かめる/).waitFor();
  await page.getByText(process.platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash').waitFor();
  assert.equal(await page.getByRole('button', { name: '入れる', exact: true }).getAttribute('aria-disabled'), null);
  await screenshot(page, '5b-install-guide');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Codex の API キーを登録' }).click();
  const field = page.getByLabel('API キー', { exact: true });
  assert.equal(await field.getAttribute('type'), 'password');
  assert.equal(await page.getByRole('button', { name: '登録する' }).getAttribute('aria-disabled'), 'true');
  await screenshot(page, '6-api-key');
  await page.keyboard.press('Escape');

  set({ loggedIn: true });
  await page.getByRole('button', { name: 'Codex を確認する' }).click();
  await page.getByText('サインイン（ChatGPT）').waitFor();
  await page.getByText('2つ使えます').waitFor();
  await screenshot(page, '7-connected');

  await page.getByRole('button', { name: 'Codex のつなぎ方を解除' }).click();
  await page.getByText('Codexのつなぎ方（サインイン）を解除します').waitFor();
  await page.getByRole('button', { name: 'やめる' }).click();
  await page.getByRole('button', { name: '普段使いに戻る' }).click();

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, join(root, '教室'));
  await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: '作る', exact: true }).click();
  const send = async (text: string) => {
    await page.getByRole('textbox', { name: '次に頼むこと' }).fill(text);
    await page.getByRole('button', { name: '送る' }).click();
    await page.getByText(`「${text}」を受け取りました。`).waitFor();
  };
  await send('やあ');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  // 同時に進める数とモデル一覧の取り直しは、設定の一覧から変える
  await page.getByRole('button', { name: /同時に進める会話の数/ }).click();
  const parallel = page.getByRole('combobox', { name: '同時に進める会話の数' });
  assert.equal(await parallel.inputValue(), '3');
  await parallel.selectOption('5');
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: /同時に進める会話の数.*5つまで/ }).waitFor();
  await page.getByRole('button', { name: /更新/ }).click();
  await page.getByRole('checkbox', { name: /モデルの一覧を自動で/ }).uncheck();
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: /AI をつなぐ/ }).first().click();
  await page.getByText('Codex が使えます。1つあれば始められます').first().waitFor();
  await screenshot(page, '8-settings');
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: '普段使いに戻る' }).click();
  assert.deepEqual(errors, []);

  await app.evaluate(({ app: electron }) => {
    const runtime = electron.getAppMetrics().find((m) => m.name === 'SHISHOAI AI Runtime' || m.serviceName === 'SHISHOAI AI Runtime');
    process.kill(runtime!.pid, 'SIGKILL');
  });
  await page.waitForTimeout(3000);
  await send('続き');
});
