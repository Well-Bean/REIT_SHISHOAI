/** 連携の同意（SC-09 ⑩⑲、FR-30、AT-024 の画面の分）。状態は RE:IT アカウントから読み、変えるときは RE:IT アカウントの画面をブラウザで開く */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

test('設定の「連携の同意」に RE:IT アカウントの状態が出て、変えるボタンで RE:IT アカウントの画面が開く', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, { threads: 1, events: 2 });
  const auth = await FakeAccount.start(t);
  const sodateai = await FakePartner.start(t, 'sodateai', { started: true });
  const tsugimo = await FakePartner.start(t, 'tsugimo', { started: true });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_FAKE_AI: '1',
    SHISHOAI_PHASE_2: '1',
    SHISHOAI_OPEN_SERVICES: 'sodateai,tsugimo',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
    SHISHOAI_TSUGIMO_URL: tsugimo.origin,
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
  const opened = async (n: number): Promise<string> => {
    for (let i = 0; i < 100; i++) {
      const url = (await app.evaluate((_, n) => (globalThis as { opened?: string[] }).opened?.[n] ?? '', n)) as string;
      if (url) return url;
      await page.waitForTimeout(100);
    }
    return '';
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

  await button('設定').click();
  await page.getByRole('heading', { name: '設定' }).waitFor();
  await button(/^連携の同意/).click();
  // ログインしていなければ、まずログイン
  await page.getByText('連携の状態を見るには、RE:IT アカウントでログインしてください').waitFor();
  await page.getByText('まだ送っていません').waitFor();

  await button(/設定に戻る/).click();
  await button(/^RE:IT アカウント/).click();
  await button('ブラウザでログインする').click();
  assert.equal(await auth.browse(await opened(0)), 200);
  await page.getByRole('button', { name: 'ログアウトする' }).waitFor();
  await button(/設定に戻る/).click();

  await button(/^連携の同意/).click();
  await page.getByText('まだ許していません').waitFor();
  await screenshot(page, 'link-consent');
  const before = ((await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])) as string[]).length;
  await button('RE:IT アカウントで変える').click();
  assert.equal(await opened(before), `${auth.origin}/links`);

  // 本人が RE:IT アカウントで許したら、読み直すと変わる
  auth.links = [{ pair: 'sodateai-tsugimo', on: true, usable: true }];
  await button('読み直す').click();
  await page.getByText('許しています', { exact: true }).waitFor();
  assert.ok(auth.linkCalls.every((c) => c.method === 'GET'), 'SHISHOAI は同意を書かない');
  await logout(page);
  assert.deepEqual(errors, []);
});
