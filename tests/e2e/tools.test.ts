/** 変更点・元に戻す・ターミナル・Git を、実際のアプリで通す（AT-010・034・035・036） */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { git } from '../support/git.ts';

const WINDOWS = process.platform === 'win32';

test('変更点 → 元に戻す → ターミナル → コミット → push → ブランチ', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  const origin = join(root, 'origin.git');
  mkdirSync(folder);
  git(root, 'init', '--bare', origin);
  git(folder, 'init', '-b', 'main');
  git(folder, 'config', 'user.name', 't');
  git(folder, 'config', 'user.email', 't@example.com');
  git(folder, 'remote', 'add', 'origin', origin);
  writeFileSync(join(folder, 'index.html'), '<h1>秋</h1>\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-m', 'first');
  const start = () => launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', OPENAI_API_KEY: 'himitsu' });
  let { app, page, errors } = await start();
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  // 試験の送り先は手元のフォルダなので、最初の依頼で信頼するかを聞かれる（D-43）
  let trusted = false;
  const ask = async (text: string) => {
    await page.getByRole('textbox', { name: '次に頼むこと' }).fill(text);
    await button('送る').click();
    if (!trusted) await button('信頼する').click();
    trusted = true;
  };
  const write = async (file: string, text: string) => {
    const done = await page.getByText('変更しました。').count();
    await ask(`書いて ${file} ${text}`);
    await button('許可する').click();
    await page.getByText('変更しました。').nth(done).waitFor();
    await button('送る').waitFor();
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
  await page.getByRole('option', { name: '教室サイト' }).waitFor();

  const files = page.getByRole('listbox', { name: '変えたファイル' });
  const diff = page.getByRole('group', { name: '変更の中身' });
  await t.test('変更点は、押したときだけ開き、会話全体と依頼ごとに見られる', async () => {
    await write('index.html', '<h1>冬</h1>');
    await write('news.txt', 'お知らせ');
    assert.equal(await files.count(), 0);
    await button('変更点').click();
    await files.getByRole('option', { name: /news\.txt/ }).waitFor();
    await files.getByRole('option', { name: /index\.html/ }).click();
    await diff.getByText('-<h1>秋</h1>').waitFor();
    await diff.getByText('+<h1>冬</h1>').waitFor();
    await screenshot(page, '30-changes');
    await page.getByRole('combobox', { name: '見る範囲' }).selectOption({ label: '2. 書いて news.txt お知らせ' });
    await files.getByRole('option', { name: /index\.html/ }).waitFor({ state: 'detached' });
  });

  await t.test('確かめてから、その依頼の前まで戻す', async () => {
    await button('この依頼の前に戻す').click();
    await page.getByText(/それより後の AI の変更は消えます/).waitFor();
    await screenshot(page, '31-revert');
    assert.ok(existsSync(join(folder, 'news.txt')));
    await button('戻す').click();
    await page.getByText('1つのファイルを元に戻しました').first().waitFor();
    assert.ok(!existsSync(join(folder, 'news.txt')));
    assert.equal(readFileSync(join(folder, 'index.html'), 'utf8'), '<h1>冬</h1>');
  });

  const terminal = page.getByRole('region', { name: 'ターミナル' });
  const type = async (text: string) => {
    await terminal.getByRole('textbox').focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  await t.test('ターミナルは作業フォルダで開き、AI の鍵は入らない', async () => {
    await button('ターミナル').click();
    await terminal.getByText('教室サイト').first().waitFor({ timeout: 30_000 });
    await type(WINDOWS ? 'echo "key=[$env:OPENAI_API_KEY]" | tee key.txt' : 'echo "key=[$OPENAI_API_KEY]" | tee key.txt');
    await terminal.getByText('key=[]', { exact: true }).waitFor();
    // 色の指定が効いている
    await type(WINDOWS ? 'Write-Host ([char]27 + "[38;2;10;200;30m" + "IR" + "O" + [char]27 + "[0m")' : `printf '\\033[38;2;10;200;30m%s%s\\033[0m\\n' IR O`);
    const color = () => terminal.getByText('IRO', { exact: true }).last().evaluate((el) => getComputedStyle(el).color);
    await terminal.getByText('IRO', { exact: true }).last().waitFor();
    assert.equal(await color(), 'rgb(10, 200, 30)');
    await screenshot(page, '32-terminal');
    rmSync(join(folder, 'key.txt'));
  });

  await t.test('1万行の差分を、1秒以内に出す', async () => {
    await ask('長い処理');
    await page.getByText('続けています。').first().waitFor();
    await type(WINDOWS ? '1..10000 | Out-File -Encoding ascii big.txt; echo ("owa" + "ri")' : 'seq 1 10000 > big.txt; echo owa""ri');
    await terminal.getByText('owari', { exact: true }).waitFor();
    await button('止める').click();
    await button('送る').waitFor();
    await page.getByRole('combobox', { name: '見る範囲' }).selectOption({ label: '会話全体' });
    const row = files.getByRole('option', { name: /big\.txt/ });
    await row.waitFor();
    const before = Date.now();
    await row.click();
    await diff.getByText('+5', { exact: true }).waitFor();
    assert.ok(Date.now() - before < 1000, `${Date.now() - before}ms`);
    assert.ok((await diff.locator('.item').count()) < 200, '見えている行だけを作る');
    await screenshot(page, '33-big');
    rmSync(join(folder, 'big.txt'));
  });

  await t.test('いちばん小さい窓で全部開いても、送るボタンが見える', async () => {
    const size = (w: number, h: number) => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0]!.setSize(x!, y!), [w, h]);
    await size(1024, 700);
    await page.waitForFunction(() => innerWidth <= 1024);
    await screenshot(page, '34-small');
    const box = (await button('送る').boundingBox())!;
    assert.ok(box.y + box.height <= (await page.evaluate(() => innerHeight)));
    await size(1280, 800);
  });

  await t.test('メッセージの案を確かめてコミットし、送り先を見てから push する', async () => {
    await button(/^コミット/).click();
    const message = page.getByRole('textbox', { name: 'コミットのメッセージ' });
    await page.waitForFunction(() => true);
    await page.getByRole('dialog').getByText(/mainにコミットします（push はしません）/).waitFor();
    for (let i = 0; i < 100 && !(await message.inputValue()); i++) await page.waitForTimeout(50);
    assert.equal(await message.inputValue(), 'テスト用のメッセージ');
    await screenshot(page, '35-commit');
    await message.fill('   ');
    assert.equal(await button('コミットする').getAttribute('aria-disabled'), 'true');
    await message.fill('冬の見出しにする');
    await button('コミットする').click();
    await page.getByText(/コミットしました（\w+）/).first().waitFor();
    assert.equal(git(folder, 'log', '-1', '--format=%s'), '冬の見出しにする');
    await button(/^push/).click();
    await page.getByRole('dialog').getByText(origin).waitFor();
    await screenshot(page, '36-push');
    assert.equal(git(origin, 'for-each-ref'), '');
    await button('push する').click();
    await page.getByText(/push しました/).first().waitFor();
    assert.match(git(origin, 'for-each-ref'), /refs\/heads\/main/);
  });

  await t.test('ブランチを作って切り替える', async () => {
    await button('ブランチ：main').click();
    await page.getByRole('textbox', { name: '新しいブランチの名前' }).fill('winter');
    await screenshot(page, '37-branch');
    await button('作って切り替える').click();
    await button('ブランチ：winter').waitFor();
    assert.equal(git(folder, 'branch', '--show-current'), 'winter');
  });

  assert.deepEqual(errors, []);
  await app.close();
  ({ app, page, errors } = await start());
  // 2回目からは今日の段取りで始まるので、普段の画面へ
  await page.getByRole('region', { name: '今日の段取り' }).waitFor();
  await page.getByRole('button', { name: 'SHISHOAI', exact: true }).click();
  await t.test('開いていた面は、起動し直しても開いている', async () => {
    await page.getByRole('listbox', { name: '変えたファイル' }).waitFor();
    await page.getByRole('region', { name: 'ターミナル' }).getByText('教室サイト').first().waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: 'ターミナル', exact: true }).click();
    await page.getByRole('region', { name: 'ターミナル' }).waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  });
});
