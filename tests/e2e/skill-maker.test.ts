/** Skills をつくる（SC-20、FR-58、AT-067 の画面の分）と、Phase 2 の開け閉め（D-56、AT-072・AT-075） */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';

test('3つの問いに答えて下書きを作り、直して試してから、両方の AI に入れる。閉じた起動では入口が出ない', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const start = (phase2: string) => launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2', SHISHOAI_HOME: home, SHISHOAI_PHASE_2: phase2 });
  let { app, page, errors } = await start('0');
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const openSkills = async () => {
    await button('設定').click();
    await page.getByRole('button', { name: /^Skills/ }).click();
    await button('zip を選ぶ').first().waitFor();
  };

  // 閉じた起動では「Skills をつくる」が出ない（AT-072）
  mkdirSync(join(root, '教室'));
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, join(root, '教室'));
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await openSkills();
  assert.equal(await button('Skills をつくる').count(), 0);
  await app.close();

  ({ app, page, errors } = await start('1'));
  await openSkills();
  await button('Skills をつくる').click();

  // ① 3つの問い。2つ答えるまで次の1手のボタンは出ない
  await page.getByText('上の2つ（任せたいこと・使うとき）に答えてください').waitFor();
  assert.equal(await button('下書きを作る').count(), 0);
  await page.getByLabel('何を任せたいですか').fill('週の報告を書く');
  await page.getByLabel('いつ使いますか').fill('金曜の夕方');
  await page.getByLabel(/守ってほしいこと/).fill('敬語で書く');
  await screenshot(page, 'skill-maker-ask');
  await button('下書きを作る').click();

  // ② 下書き。名前を壊すと入れられず、直すと戻る
  const editor = page.getByRole('textbox', { name: '下書き' });
  await editor.waitFor();
  const text = await editor.inputValue();
  assert.match(text, /name: my-helper/);
  assert.match(text, /週の報告を書く/);
  await editor.fill(text.replace('name: my-helper', 'name: My Helper'));
  await page.getByText('name は英小文字・数字・ハイフンで64字までにしてください').waitFor();
  assert.equal(await button('保存して入れる').count(), 0);

  // API キーらしい文字があると知らせ、確かめるまで入れられない
  await editor.fill(`${text}\n鍵は sk-${'a'.repeat(40)}\n`);
  await page.getByText(/API キーらしい文字があります/).waitFor();
  await page.getByText('知らせた所を確かめて、チェックを入れてください').waitFor();
  await editor.fill(text);
  await page.getByText('「my-helper」を AI に入れます').waitFor();

  // 書きかけは開き直しても残る（DM-23）
  await app.close();
  ({ app, page, errors } = await start('1'));
  await openSkills();
  await button('Skills をつくる').click();
  await page.getByRole('textbox', { name: '下書き' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '下書き' }).inputValue(), text);

  // ③ 試す（ファイルは変わらない）
  await page.getByLabel('試しの依頼').fill('今週の報告をお願い');
  await button('試す').last().click();
  await page.getByRole('region', { name: '試す' }).locator('pre').waitFor();
  assert.ok(!existsSync(join(home, '.fake-codex', 'skills', 'my-helper')));
  await screenshot(page, 'skill-maker-edit');

  // ④ 保存して入れる（FR-56 と同じ置き場）
  await button('保存して入れる').click();
  await page.getByText('会話で「my-helperを使って」と頼んでみてください', { exact: false }).first().waitFor();
  for (const provider of ['claude_code', 'codex']) {
    assert.equal(readFileSync(join(home, `.fake-${provider}`, 'skills', 'my-helper', 'SKILL.md'), 'utf8'), text);
  }
  await button(/Skills に戻る/).click();
  await page.getByText('つく～るで作成').first().waitFor();
  assert.deepEqual(errors, []);
});
