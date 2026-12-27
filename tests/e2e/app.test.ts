/** 実際のアプリを、起動から再起動まで通す（スライス1の合格条件）。 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch, screenshot } from '../support/electron.ts';

const NL = String.fromCharCode(10);
const send = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill(text);
  await page.getByRole('button', { name: '送る' }).click();
};

test('起動 → フォルダを選ぶ → 会話 → 許可・断る → 止める → 再起動しても残る', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  const start = () => launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1' });
  let { app, page, errors } = await start();
  t.after(async () => {
    await (app as ElectronApplication).close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  await t.test('最初の画面は、次の1手を1つだけ示す', async () => {
    await page.getByText('最初のプロジェクトを作りましょう').waitFor();
    // はじめる（SC-01）を「あとで」で閉じた後の画面。はじめるは first-run-purpose.test.ts で確かめる（D-69）
    await screenshot(page, '1-first');
    // AT-058：Phase 1a では SODATEAI・TSUGIMO を出さない
    assert.equal(await page.getByText(/SODATEAI|TSUGIMO/).count(), 0);
  });

  await t.test('画面から Node.js や外のサイトに届かない', async () => {
    const result = await page.evaluate(async () => {
      const html = (() => {
        try {
          document.createElement('div').innerHTML = '<b>x</b>';
          return '入った';
        } catch {
          return '断られた';
        }
      })();
      return {
        html,
        node: typeof (globalThis as { require?: unknown }).require,
        bridge: Object.keys((window as unknown as { shishoai: object }).shishoai).sort(),
        fetch: await fetch('https://example.com').then(() => '届いた', () => '断られた'),
        popup: window.open('https://example.com') === null,
      };
    });
    assert.deepEqual(result, { html: '断られた', node: 'undefined', bridge: ['connection', 'copyText', 'hideService', 'notify', 'onLeaving', 'onServiceFailed', 'onServiceOpen', 'onWorkspaceKey', 'onWorkspaceRequest', 'openAccountPage', 'openDownloadPage', 'openGuide', 'openServicePage', 'openServiceUrl', 'pathOf', 'pickFiles', 'pickFolder', 'pickKeyBackup', 'pickSkillFile', 'retryService', 'showService', 'snapService', 'tellService', 'watching'], fetch: '断られた', popup: true });
    errors.length = 0;
  });

  await t.test('フォルダを選んでプロジェクトを作る', async () => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
    await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
    await page.getByRole('button', { name: '次へ' }).click();
    assert.equal(await page.getByRole('textbox', { name: 'プロジェクトの名前' }).inputValue(), '教室サイト');
    await page.getByRole('button', { name: '作る', exact: true }).click();
    await page.getByRole('option', { name: '教室サイト' }).waitFor();
  });

  await t.test('AI の文にある HTML は文字として出る', async () => {
    await send(page, '冬の講座のページを足したい');
    await page.getByText('これはテスト用の返事です。').waitFor();
    await send(page, '<img src=x onerror=alert(1)> やあ');
    await page.getByText('「<img src=x onerror=alert(1)> やあ」を受け取りました').waitFor();
    // 最初の会話ができたので、はじめるの手順は消える
    await page.getByRole('list', { name: 'はじめる' }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('img').count(), 0);
  });

  await t.test('AI の文の Markdown は、形を整えて出す（リンクは移らない）', async () => {
    const markdown = ['', '## 見出し', '**太字**と`コード`と[説明](https://example.com)', '', '- 1つ目', '- 2つ目', '', '| 名前 | 数 |', '|---|--:|', '| a | 1 |', '', '```', 'const a = 1;', '```', ''];
    await send(page, markdown.join(String.fromCharCode(10)));
    const reply = page.getByRole('log').locator('.assistant').last();
    await reply.getByText('を受け取りました', { exact: false }).waitFor();
    await reply.locator('h2', { hasText: '見出し' }).waitFor();
    await reply.locator('table td', { hasText: '1' }).waitFor();
    await reply.scrollIntoViewIfNeeded();
    await reply.locator('strong', { hasText: '太字' }).waitFor();
    await reply.locator('code', { hasText: 'コード' }).waitFor();
    await reply.getByText('(https://example.com)').waitFor();
    assert.equal(await reply.locator('a').count(), 0);
    await screenshot(page, '2-markdown');
  });

  await t.test('許可するまで書かず、許可すると書く', async () => {
    await send(page, '書いて index.html <h1>冬の講座</h1>');
    const dialog = page.getByRole('dialog', { name: 'このファイルを作ってよいですか' });
    await dialog.getByText('+<h1>冬の講座</h1>').waitFor();
    await screenshot(page, '2-approval');
    await page.keyboard.press('Escape');
    await page.getByText('テスト用の AIが許可を待っています').waitFor();
    assert.equal(existsSync(join(folder, 'index.html')), false);
    await page.getByRole('button', { name: '変更を見て決める' }).click();
    await page.getByRole('button', { name: '許可する' }).click();
    await page.getByText('変更しました。').waitFor();
    assert.equal(readFileSync(join(folder, 'index.html'), 'utf8'), '<h1>冬の講座</h1>');
    await screenshot(page, '3-done');
  });

  await t.test('危険なコマンドは注意を出し、続けて許可を選べない', async () => {
    await send(page, '実行 rm -rf old');
    await page.getByText(/毎回確かめます/).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.getByRole('button', { name: '断る' }).click();
    await page.getByText('実行しませんでした。').waitFor();
  });

  await t.test('長い処理を止める', async () => {
    await send(page, '長い処理');
    await page.getByText('続けています。').first().waitFor();
    await page.getByRole('button', { name: '止める' }).click();
    await page.getByText('ここで止めました').waitFor();
    await page.getByRole('button', { name: '送る' }).waitFor();
  });

  await t.test('Git の設定にプログラムを動かす指定があるフォルダは、信頼するかを聞く（D-43）', async () => {
    // 人からもらったフォルダに入っていた .git のつもり
    for (const dir of ['objects', 'refs', 'hooks']) mkdirSync(join(folder, '.git', dir), { recursive: true });
    writeFileSync(join(folder, '.git', 'HEAD'), 'ref: refs/heads/main' + NL);
    writeFileSync(join(folder, '.git', 'config'), ['[core]', 'repositoryformatversion = 0', 'pager = node -e 0', ''].join(NL));
    await send(page, 'こんにちは');
    await page.getByText('このフォルダの Git の置き場を信頼しますか').waitFor();
    await page.getByText(/core\.pager/).waitFor();
    await screenshot(page, '3-git-trust');
    await page.getByRole('button', { name: '信頼しない' }).click();
    // 送っていない。入れた文は残っている
    assert.equal(await page.getByRole('textbox', { name: '次に頼むこと' }).inputValue(), 'こんにちは');
    await page.getByRole('button', { name: '送る' }).click();
    await page.getByRole('button', { name: '信頼する' }).click();
    // 信頼すると、止めていた依頼がそのまま送られる
    await page.getByText('このフォルダの Git の置き場を信頼しますか').waitFor({ state: 'detached' });
    await page.getByText('こんにちは').first().waitFor();
    await page.getByRole('button', { name: '送る' }).waitFor();
    for (let i = 0; i < 50 && (await page.getByRole('textbox', { name: '次に頼むこと' }).inputValue()) !== ''; i++) await page.waitForTimeout(100);
    assert.equal(await page.getByRole('textbox', { name: '次に頼むこと' }).inputValue(), '');
    rmSync(join(folder, '.git'), { recursive: true, force: true });
  });

  assert.deepEqual(errors, []);
  await app.close();
  ({ app, page, errors } = await start());
  // 2回目からは今日の段取りで始まるので、普段の画面へ
  await page.getByRole('region', { name: '今日の段取り' }).waitFor();
  await page.getByRole('button', { name: 'SHISHOAI', exact: true }).click();

  await t.test('再起動しても会話が残り、続きを頼める', async () => {
    await page.getByText('ここで止めました').waitFor();
    await page.getByText('変更しました。').waitFor();
    await send(page, '続き');
    await page.getByText('「続き」を受け取りました。これはテスト用の返事です。').waitFor();
    await screenshot(page, '4-resumed');
    assert.deepEqual(errors, []);
  });
});
