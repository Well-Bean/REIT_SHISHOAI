/** 作業セット（SC-07、FR-27・FR-28、AT-023 の画面の分）。つくって開くと、会話と指示と関連の画面がそろう */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

test('作業セットをつくって開くと、新しい会話に指示が入り、関連の画面が作業空間に読み込まれる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, { threads: 1, events: 2 });

  const auth = await FakeAccount.start(t);
  const sodateai: FakePartner = await FakePartner.start(t, 'sodateai', {
    started: true,
    paid: true,
    pages: { '/quests': '<h1>クエスト</h1>' },
    accepts: (token) => auth.appKey(token, 'sodateai'),
  });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_FAKE_AI: '1',
    SHISHOAI_PHASE_2: '1',
    SHISHOAI_OPEN_SERVICES: 'sodateai',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

  // 会話の「その他」から作業セットへ
  await button('SHISHOAI').click();
  await button('その他').click();
  await page.getByRole('menuitem', { name: '作業セット' }).click();

  // ログインしていなければ見るだけで、次の1手はログイン
  await page.getByText('作業セットを使うにはログインしてください').waitFor();
  assert.equal(await button('作業セットをつくる').count(), 0);
  await button('ログインする').click();
  let url = '';
  for (let i = 0; i < 100 && !url; i++) {
    url = (await app.evaluate(() => (globalThis as { opened?: string[] }).opened?.[0] ?? '')) as string;
    if (!url) await page.waitForTimeout(100);
  }
  assert.equal(await auth.browse(url), 200);

  // ログインだけではどのサービスともつながらない。使うものを本人が選ぶ（D-69⑦）
  await page.getByText('有料プランをお使いのサービスを1つ選んで').waitFor();
  await screenshot(page, 'work-sets-link');
  await button('SODATEAIとつなぐ').click();

  // 有料プランならつくれる
  await page.getByText('まだ作業セットはありません').first().waitFor();
  await button('作業セットをつくる').first().click();
  await page.getByRole('textbox', { name: '名前', exact: true }).fill('月曜の見積もり');
  await page.getByRole('textbox', { name: 'よく使う指示', exact: true }).fill('今週の見積もりを3つにまとめて');
  await page.getByRole('combobox', { name: 'サービス', exact: true }).selectOption('sodateai');
  // ほかのサイトのアドレスは足せない
  await page.getByRole('textbox', { name: '画面のアドレス', exact: true }).fill('https://example.com/quests');
  await page.getByText('選んだサービスの画面のアドレスを入れてください').waitFor();
  await page.getByRole('textbox', { name: '画面のアドレス', exact: true }).fill(`${sodateai.origin}/quests`);
  await page.getByRole('textbox', { name: '画面の名前', exact: true }).fill('クエスト');
  await button('足す').click();
  await screenshot(page, 'work-sets-edit');
  // 保存のときに契約を確かめられなければ、理由と確かめ直すボタンを出す。書いたものは残り、確かめ直せば続きから保存できる
  sodateai.state.failNext = 2;
  await button('保存する').click();
  await page.getByText('契約を確かめられませんでした').first().waitFor();
  await screenshot(page, 'work-sets-recheck');
  await button('確かめ直す').click();
  assert.equal(await page.getByRole('textbox', { name: '名前', exact: true }).inputValue(), '月曜の見積もり');
  await button('保存する').click();

  await page.getByText('「月曜の見積もり」で仕事を始めましょう').waitFor();
  await screenshot(page, 'work-sets');
  await button('開く').first().click();
  await page.waitForTimeout(1500);
  await screenshot(page, 'work-sets-opened');

  // 会話に戻り、入力欄に指示が入っている。送るのは本人
  const box = page.getByRole('textbox', { name: '次に頼むこと', exact: true });
  await box.waitFor();
  assert.equal(await box.inputValue(), '今週の見積もりを3つにまとめて');
  for (let i = 0; i < 50 && !sodateai.requests.some((r) => r.path === '/quests'); i++) await page.waitForTimeout(100);
  assert.ok(sodateai.requests.some((r) => r.path === '/quests'), '関連の画面を作業空間に読み込む');
  await logout(page);
  assert.deepEqual(errors, []);
});
