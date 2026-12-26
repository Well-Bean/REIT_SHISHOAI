/** プロジェクトを作る（SC-18）・設定（SC-19）・モデルの選択・別の AI で続ける */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { launch, screenshot } from '../support/electron.ts';

const send = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill(text);
  await page.getByRole('button', { name: '送る' }).click();
  await page.getByText(`${text}」を受け取りました。`).waitFor();
};

test('3手で作る → 例で始める → モデル → 別の AI → ルールと設定 → 消す', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  writeFileSync(join(folder, 'CLAUDE.md'), '# 前からの決まり\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, stdio: 'ignore' });
  git('init');
  git('add', '.');
  git('commit', '-m', 'first');
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);

  await t.test('目的・フォルダ・名前の3手で作る', async () => {
    await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
    const next = page.getByRole('button', { name: '次へ' });
    assert.equal(await next.getAttribute('aria-disabled'), 'true');
    await page.getByRole('radio', { name: /LP・ホームページ/ }).check();
    await screenshot(page, '10-purpose');
    // 途中で閉じるときは確かめる
    await page.keyboard.press('Escape');
    await page.getByText('入れた内容は保存されていません').waitFor();
    await page.getByRole('button', { name: '続ける' }).click();
    await next.click();
    await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
    await page.getByText(/CLAUDE\.md があります/).waitFor();
    await screenshot(page, '11-folder');
    await next.click();
    assert.equal(await page.getByRole('textbox', { name: 'プロジェクトの名前' }).inputValue(), '教室サイト');
    await page.getByText('確認してから実行').first().waitFor();
    await screenshot(page, '12-name');
    await page.getByRole('button', { name: '作る', exact: true }).click();
    await page.getByRole('option', { name: '教室サイト' }).waitFor();
    assert.match(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), /スマホでの見え方/);
  });

  await t.test('最初の依頼の例は、入力欄に入れて確かめてから送る（D-69②）', async () => {
    await page.getByText(/最初の依頼の例/).waitFor();
    await screenshot(page, '13-example');
    await page.getByRole('button', { name: '入力欄に入れる' }).click();
    // 押しただけでは送らない
    assert.match(await page.getByRole('textbox', { name: '次に頼むこと' }).inputValue(), /3つ出して/);
    assert.equal(await page.getByText('は先に聞いて」を受け取りました。').count(), 0);
    await page.getByRole('button', { name: '送る' }).click();
    // Git の置き場があるフォルダは、最初に信頼するかを聞かれる（D-44）
    await page.getByRole('button', { name: '信頼する' }).click();
    await page.getByText('は先に聞いて」を受け取りました。').waitFor();
  });

  await t.test('使っているフォルダを選ぶと、作らずにそのプロジェクトを開ける', async () => {
    await page.getByRole('button', { name: '＋ プロジェクトを作る' }).click();
    await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
    await page.getByText('このフォルダはすでに「教室サイト」で使っています').waitFor();
    await page.getByRole('button', { name: 'そのプロジェクトを開く' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('option', { name: '教室サイト' }).count(), 1);
  });

  await t.test('モデルと思考の深さを、会話の途中で変える', async () => {
    // モデルの札を押すと、入力欄の上に一覧が開き、選ぶと閉じる
    const chip = page.getByRole('button', { name: /^モデル：/ });
    await chip.click();
    const here = page.getByRole('group', { name: 'テスト用の AI 2', exact: true });
    await screenshot(page, '14-model-menu');
    await here.getByRole('button', { name: 'model-b' }).click();
    await page.getByText(/次の依頼から、model-b/).waitFor();
    await here.waitFor({ state: 'detached' });
    await chip.click();
    await here.getByRole('button', { name: '✓ model-b' }).waitFor();
    await page.getByRole('radio', { name: '深く', exact: true }).check();
    await page.getByText(/思考の深さ：深く/).waitFor();
    await chip.click();
    await send(page, '続き');
    await screenshot(page, '14-model');
  });

  await t.test('別の AI のモデルを選ぶと、次の依頼から要点を引き継いで続く（D-75）', async () => {
    const chip = page.getByRole('button', { name: /^モデル：/ });
    const notice = page.getByText(/^次の依頼から .*（テスト用の AI）が答えます/);
    const box = page.getByRole('textbox', { name: '次に頼むこと' });
    const other = page.getByRole('group', { name: 'テスト用の AI', exact: true });
    const threads = await page.getByRole('option').count();
    await box.fill('引き継いで');
    await chip.click();
    await other.getByRole('button', { name: 'model-b' }).click();
    await notice.waitFor();
    await screenshot(page, '15-handoff-next');
    // 送るまでは切り替わらず、元に戻せる。書きかけも残る
    await page.getByRole('button', { name: '元に戻す' }).click();
    await notice.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('option').count(), threads);
    assert.equal(await box.inputValue(), '引き継いで');
    await chip.click();
    await other.getByRole('button', { name: 'model-b' }).click();
    await send(page, '引き継いで');
    await page.getByText(/テスト用の AI 2 との会話の続きです/).waitFor();
    await notice.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('option').count(), threads + 1);
    assert.match((await chip.textContent())!, /model-b/);
    assert.equal(await box.inputValue(), '');
    await screenshot(page, '15-handoff');
  });

  await t.test('会話を分けて始め、消すときに作業ツリーも消せる', async () => {
    await page.getByRole('button', { name: '＋ 新しい会話' }).click();
    await page.getByRole('button', { name: /^モデル：/ }).click();
    await page.getByRole('checkbox', { name: /作業場所を分ける/ }).check();
    await send(page, '分けて');
    await page.getByRole('button', { name: 'その他' }).click();
    await page.getByRole('menuitem', { name: '会話を消す' }).click();
    await page.getByRole('checkbox', { name: /作業ツリー/ }).check();
    await screenshot(page, '16-delete-thread');
    await page.getByRole('button', { name: '消す', exact: true }).click();
    await page.getByRole('option', { name: /分けて/ }).waitFor({ state: 'detached' });
  });

  await t.test('CLAUDE.md への1行は、押したときだけ足す', async () => {
    await page.getByRole('button', { name: 'その他' }).click();
    await page.getByRole('menuitem', { name: 'ルールと設定' }).click();
    await page.getByRole('button', { name: '1行を足す' }).click();
    assert.doesNotMatch(readFileSync(join(folder, 'CLAUDE.md'), 'utf8'), /AGENTS/);
    await page.getByRole('button', { name: '足す', exact: true }).click();
    await page.getByRole('button', { name: '1行を足す' }).waitFor({ state: 'detached' });
    assert.equal(readFileSync(join(folder, 'CLAUDE.md'), 'utf8'), '# 前からの決まり\n@AGENTS.md\n');
  });

  await t.test('ルールを保存する。秘密らしい文字と、外での変更は止める', async () => {
    const rules = page.getByRole('textbox', { name: 'ルール（AGENTS.md）' });
    const save = page.getByRole('button', { name: '保存する' });
    assert.ok((await rules.boundingBox())!.height > 300, 'ルールの欄が広い');
    await rules.fill('パスワード：hunter2024');
    await save.click();
    await page.getByText(/API キーのような文字列があります/).waitFor();
    await screenshot(page, '17-rules');
    await rules.fill('- 短く書く\n');
    writeFileSync(join(folder, 'AGENTS.md'), '外で変えた');
    await save.click();
    await page.getByText(/ほかで変わりました/).waitFor();
    await page.getByRole('button', { name: '自分の内容で上書きする' }).click();
    await page.getByText('ルールを保存しました。次の依頼から効きます').waitFor();
    assert.equal(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), '- 短く書く\n');
  });

  await t.test('設定はその場で保存する。「任せる」は先に注意を出す', async () => {
    await page.getByRole('textbox', { name: 'プロジェクトの名前' }).fill('冬の教室');
    await page.getByRole('textbox', { name: 'プロジェクトの名前' }).press('Enter');
    await page.getByRole('heading', { name: /冬の教室/ }).waitFor();
    await page.getByRole('combobox', { name: '権限' }).selectOption('auto');
    await page.getByText(/確かめずに進めます/).waitFor();
    await page.getByRole('button', { name: 'やめる' }).click();
    assert.equal(await page.getByRole('combobox', { name: '権限' }).inputValue(), 'ask');
    await screenshot(page, '18-settings');
  });

  await t.test('いちばん小さい窓でも、入力欄と送るボタンが見える', async () => {
    const size = (width: number, height: number) =>
      app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), [width, height]);
    await size(1024, 700);
    await screenshot(page, '19-small-settings');
    await page.getByRole('button', { name: '普段使いに戻る' }).click();
    await page.getByRole('button', { name: '＋ 新しい会話' }).click();
    const box = (await page.getByRole('button', { name: '送る' }).boundingBox())!;
    assert.ok(box.y + box.height <= (await page.evaluate(() => innerHeight)));
    await screenshot(page, '20-small-chat');
    await page.getByRole('button', { name: 'その他' }).click();
    await page.getByRole('menuitem', { name: 'ルールと設定' }).click();
    await size(1280, 800);
  });

  await t.test('消しても、フォルダとルールは残る', async () => {
    await page.getByRole('button', { name: 'プロジェクトを消す' }).click();
    await page.getByRole('button', { name: '消す', exact: true }).click();
    await page.getByText('最初のプロジェクトを作りましょう').waitFor();
    assert.ok(existsSync(join(folder, 'AGENTS.md')));
  });
  assert.deepEqual(errors, []);
});

test('SODATEAI の道具の組から入れたひな形が、目的の一覧に出所つきで出て、そのまま作れる（AT-080、D-63②）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '講座');
  mkdirSync(folder);
  mkdirSync(join(root, 'data'));
  // 入れたひな形を先に置いておく（受け取りは単体の試験 skill-offers で確かめる）
  const { Database } = await import('#runtime/database');
  const { Store } = await import('#runtime/store');
  const db = new Database(join(root, 'data', 'shishoai.db'));
  new Store(db).saveServicePreset({
    name: 'lecture-docs', service: 'sodateai', toolSet: '資料づくり', release: '1', contentHash: 'a'.repeat(128),
    preset: { name: '講座の資料づくり', purpose: '講座のスライドを作る', provider: null, reasoningEffort: 'medium', useWorktree: false, rulesTemplate: '# 講座のルール\n', example: null },
  });
  db.close();
  const { app, page } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '2' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
  await page.getByRole('radio', { name: /講座の資料づくり.*SODATEAI の道具の組から/ }).check();
  await screenshot(page, '18-preset-from-tools');
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByText('確認してから実行').first().waitFor();
  await page.getByRole('button', { name: '作る', exact: true }).click();
  await page.getByRole('option', { name: '講座' }).waitFor();
  assert.equal(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), '# 講座のルール\n');
});
