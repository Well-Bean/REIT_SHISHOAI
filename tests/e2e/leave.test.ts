/**
 * 書いてすぐ閉じても文が残る（D-70①、AT-091）。「×」とアプリの終了（Mac の ⌘Q）の両方で、
 * 初回の画面とふだんの会話の書きかけが、次の起動で出る。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

const WAYS: Record<string, (app: ElectronApplication) => Promise<unknown>> = {
  '窓の「×」': (app) => app.evaluate(({ BrowserWindow }) => void setImmediate(() => BrowserWindow.getAllWindows()[0]!.close())),
  アプリの終了: (app) => app.evaluate(({ app: electron }) => void setImmediate(() => electron.quit())),
  // 急いで2回押しても、保存の途中で終わらない
  続けて2回の終了: (app) =>
    app.evaluate(({ app: electron }) =>
      void setImmediate(() => {
        electron.quit();
        setTimeout(() => electron.quit(), 5);
      }),
    ),
};
const goal = (page: Page) => page.getByRole('textbox', { name: 'やりたいこと' });
const next = (page: Page) => page.getByRole('textbox', { name: '次に頼むこと' });

for (const [name, leave] of Object.entries(WAYS)) {
  for (const place of ['初回の画面', 'ふだんの会話'] as const) {
    test(`${place}で書いた直後に${name}で閉じても、文が残る`, async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
      const first = place === '初回の画面';
      if (!first) seed(root, { threads: 1, events: 2 });
      const apps: ElectronApplication[] = [];
      t.after(async () => {
        for (const app of apps) await app.close().catch(() => {});
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      });
      const open = async () => {
        const one = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_DOCUMENTS: join(root, 'documents') }, { firstRun: first ? 'ask' : 'later' });
        apps.push(one.app);
        return one;
      };
      const box = first ? goal : next;
      // 2回目からは今日の段取りで始まるので、普段の画面へ
      const show = async (page: Page) => {
        if (!first) await page.getByRole('button', { name: 'SHISHOAI', exact: true }).click();
      };
      const { app, page } = await open();
      if (first) await page.getByRole('radio', { name: /自由に相談する/ }).check();
      await show(page);
      const closed = new Promise<void>((resolve) => void app.on('close', () => resolve()));
      await box(page).fill('見積の案内文');
      await leave(app).catch(() => {});
      await closed;
      const again = await open();
      await show(again.page);
      await box(again.page).waitFor();
      assert.equal(await box(again.page).inputValue(), '見積の案内文');
      assert.deepEqual(again.errors, []);
    });
  }
}

/** 会話もしまうプロジェクトもまだ無いときの書きかけ。送ると、始まった会話の欄に移ってから消える */
test('横の窓で一度も話さずに閉じても、書いた文が残る。送ったら残らない', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, { threads: 1, events: 2 });
  const auth = await FakeAccount.start(t);
  const sodateai = await FakePartner.start(t, 'sodateai', { started: true, accepts: (token) => auth.appKey(token, 'sodateai'), pages: { '/': '<h1>右</h1>', '/start': '<h1>右</h1>' } });
  const apps: ElectronApplication[] = [];
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const open = async () => {
    const one = await launch(['.'], {
      SHISHOAI_DATA_DIR: join(root, 'data'),
      SHISHOAI_HOME: join(root, 'home'),
      SHISHOAI_FAKE_AI: '1',
      SHISHOAI_OPEN_SERVICES: 'sodateai',
      SHISHOAI_ENTRY: 'shishoai',
      SHISHOAI_ACCOUNT_URL: auth.origin,
      SHISHOAI_SODATEAI_URL: sodateai.origin,
    });
    apps.push(one.app);
    await one.page.getByRole('button', { name: 'SODATEAI', exact: true }).click();
    return { ...one, box: one.page.locator('app-side-panel').getByRole('textbox') };
  };
  const quit = async (app: ElectronApplication) => {
    const closed = new Promise<void>((resolve) => void app.on('close', () => resolve()));
    await WAYS['アプリの終了']!(app).catch(() => {});
    await closed;
  };

  const first = await open();
  await first.app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => void ((globalThis as { opened?: string }).opened = url);
  });
  await first.page.getByRole('button', { name: 'AI と一緒に', exact: true }).click();
  await first.page.locator('app-side-panel').getByRole('button', { name: 'SODATEAI にログイン' }).click();
  let url: string | undefined;
  for (let i = 0; !url && i < 100; i++) {
    url = await first.app.evaluate(() => (globalThis as { opened?: string }).opened);
    if (!url) await first.page.waitForTimeout(100);
  }
  assert.equal(await auth.browse(url!), 200);
  await first.box.fill('見積の案内文');
  await quit(first.app);

  const second = await open();
  await second.box.waitFor();
  assert.equal(await second.box.inputValue(), '見積の案内文');
  await second.page.locator('app-side-panel').getByRole('button', { name: '送る', exact: true }).click();
  await second.page.locator('app-side-panel').getByText(/を受け取りました。これはテスト用の返事です/).waitFor();
  await quit(second.app);

  const third = await open();
  await third.box.waitFor();
  assert.equal(await third.box.inputValue(), '');
  assert.deepEqual([...second.errors, ...third.errors], []);
  await logout(third.page);
});
