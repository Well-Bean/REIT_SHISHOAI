/** 2つの AI で比べる（SC-16、AT-044 の画面の分） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../support/git.ts';
import { launch, screenshot } from '../support/electron.ts';

async function open(t: import('node:test').TestContext, managed: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.txt'), '秋\n');
  if (managed) {
    git(folder, 'init', '-b', 'main');
    git(folder, 'config', 'core.autocrlf', 'false');
    git(folder, 'config', 'user.name', 't');
    git(folder, 'config', 'user.email', 't@example.com');
    git(folder, 'add', '.');
    git(folder, 'commit', '-m', 'first');
  }
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await page.getByRole('option', { name: '教室サイト' }).waitFor();
  return { page, errors, folder, button };
}

test('同じ依頼を2つの AI に頼み、数字を並べて片方を採る。元に戻せる', async (t) => {
  const { page, errors, folder, button } = await open(t, true);
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('書いて a.txt 冬');
  await button('2つの AI で比べる').click();
  // Git の置き場があるフォルダは、最初に信頼するかを聞かれる（D-44）
  await button('信頼する').click();
  await page.getByRole('heading', { name: '2つの AI で比べる' }).waitFor();
  await page.getByText('2つの AI がそれぞれの利用枠を使います').waitFor();
  for (const name of ['テスト用の AI', 'テスト用の AI 2']) {
    const side = page.getByRole('region', { name, exact: true });
    await side.getByRole('button', { name: '許可を見る' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '許可する' }).click();
    await side.getByText('終わりました').waitFor();
  }
  const second = page.getByRole('region', { name: 'テスト用の AI 2', exact: true });
  assert.equal(await second.getByRole('definition').first().textContent(), '1');
  await screenshot(page, 'compare-ready');
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), '秋\n');
  await second.getByRole('button', { name: '採る' }).click();
  await page.getByText('テスト用の AI 2の変更を教室サイトに入れました').waitFor();
  await screenshot(page, 'compare-adopted');
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), '冬');
  await button('元に戻す').click();
  await page.getByText('採った変更を元に戻しました').waitFor();
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), '秋\n');
  assert.deepEqual(errors, []);
});

test('Git の管理外では理由を出し、読むだけの依頼で比べられる', async (t) => {
  const { page, errors, button } = await open(t, false);
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('説明して');
  await button('2つの AI で比べる').click();
  await page.getByText('このフォルダは Git で管理されていないため、ファイルを変える依頼は比べられません').waitFor();
  // 比べられなかったら、戻ったときに書いた文が残っている（AT-096）
  await page.getByRole('button', { name: '会話に戻る' }).click();
  assert.equal(await page.getByRole('textbox', { name: '次に頼むこと' }).inputValue(), '説明して');
  await button('2つの AI で比べる').click();
  await page.getByText('このフォルダは Git で管理されていないため、ファイルを変える依頼は比べられません').waitFor();
  await button('読むだけの依頼で比べる').click();
  await page.getByRole('region', { name: 'テスト用の AI 2', exact: true }).getByText('終わりました').waitFor();
  await page.getByRole('region', { name: 'テスト用の AI', exact: true }).getByText('終わりました').waitFor();
  // まとめは押したときだけ頼む
  assert.equal(await page.getByLabel('違いのまとめ').count(), 0);
  await button('違いを言葉でまとめる').click();
  await page.getByLabel('違いのまとめ').waitFor();
  assert.equal(await button('違いを言葉でまとめる').count(), 0);
  assert.deepEqual(errors, []);
});

test('両方の良いところを合わせると、選んだ方が手元に入り、その会話で続ける', async (t) => {
  const { page, errors, folder, button } = await open(t, true);
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('書いて a.txt 冬');
  await button('2つの AI で比べる').click();
  // Git の置き場があるフォルダは、最初に信頼するかを聞かれる（D-44）
  await button('信頼する').click();
  for (const name of ['テスト用の AI', 'テスト用の AI 2']) {
    const side = page.getByRole('region', { name, exact: true });
    await side.getByRole('button', { name: '許可を見る' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '許可する' }).click();
    await side.getByText('終わりました').waitFor();
  }
  await button('両方の良いところを合わせる').click();
  await page.getByRole('menuitem', { name: 'テスト用の AI 2 の結果を土台に合わせる' }).click();
  await page.getByText(/両方の良いところを合わせてください/).first().waitFor();
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), '冬');
  assert.deepEqual(errors, []);
});
