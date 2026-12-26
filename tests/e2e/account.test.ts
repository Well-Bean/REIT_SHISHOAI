/**
 * RE:IT アカウントのログインと、AI とサービスをつなぐ（FR-13・54、SC-09、AT-061）。
 * 認証サービスとサービスは偽物。ブラウザの代わりに、殻が開こうとした場所を試験が開く。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { launch, screenshot } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';

test('設定からログインし、SODATEAI だけを AI につなぎ、止められる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const home = join(root, 'home');
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of ['sodateai', 'tsugimo'] as const) {
    partners[id] = await FakePartner.start(t, id, { started: true, accepts: (token) => auth.appKey(token, id) });
  }
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_HOME: home,
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: partners.sodateai.origin,
    SHISHOAI_TSUGIMO_URL: partners.tsugimo.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  // 既定のブラウザは開かず、開こうとした場所を残す
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  const opened = () => app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
  const nextOpened = async (count: number) => {
    for (let i = 0; i < 100; i++) {
      const list = await opened();
      if (list.length >= count) return list[count - 1]!;
      await new Promise((r) => setTimeout(r, 100));
    }
    return assert.fail('ブラウザで開こうとしませんでした');
  };
  const keyFile = join(home, '.reit', 'credentials', 'sodateai.json');

  await t.test('ログインすると、AI から使うサービスを選べる', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: /^RE:IT アカウント/ }).click();
    await page.getByRole('button', { name: 'ブラウザでログインする' }).click();
    await page.getByText('ブラウザで RE:IT アカウントのログイン画面を開きました').waitFor();
    const login = await nextOpened(1);
    assert.equal(new URL(login).origin, auth.origin);
    assert.equal(await auth.browse(login), 200);
    await page.getByRole('button', { name: 'TSUGIMOとつなぐ' }).waitFor();
    // 設定からのログインだけでは、どのサービスの「つなぐ」も始めない（D-69⑦、AT-093）
    assert.equal(auth.deviceRequests.length, 0);
    assert.equal((await opened()).length, 1);
    // 本人が選んだ SODATEAI だけをつなぐ
    await page.getByRole('button', { name: 'SODATEAIとつなぐ' }).click();
    assert.equal(new URL(await nextOpened(2)).origin, auth.origin);
    await page.getByRole('checkbox', { name: 'SODATEAI' }).waitFor();
    assert.deepEqual(auth.deviceRequests.map((r) => [r.clientId, r.scope]), [['sodateai-ai', 'read write']]);
    await page.getByRole('button', { name: 'TSUGIMOとつなぐ' }).waitFor();
    await screenshot(page, 'account-1-logged-in');
  });

  await t.test('SODATEAI だけを選んでつなぐと、SODATEAI の鍵だけをホームの下に置く', async () => {
    await page.getByRole('checkbox', { name: 'SODATEAI' }).check();
    const before = (await opened()).length;
    await page.getByRole('button', { name: 'AI とつなぐ' }).click();
    const approval = new URL(await nextOpened(before + 1));
    assert.equal(approval.origin, auth.origin);
    await page.getByText(/ブラウザで許可してください/).waitFor();
    auth.decide(approval.searchParams.get('user_code')!, true);
    await page.getByText(/AI から使えます/).waitFor();
    assert.equal(existsSync(keyFile), true);
    assert.equal(existsSync(join(home, '.reit', 'credentials', 'tsugimo.json')), false);
    // 鍵の本体は画面に出さない
    const shown = await page.locator('body').innerText();
    assert.equal([...auth.aiKeys.keys()].some((key) => shown.includes(key)), false);
    // AI に渡す鍵は SODATEAI の AI の登録名・Skills の範囲で取る（D-58③）
    const ai = auth.deviceRequests.filter((r) => r.aiKind !== 'shishoai');
    assert.deepEqual(ai.map((r) => [r.clientId, r.scope]), [['sodateai-ai', 'read write job assess']]);
  });

  await t.test('止めると、鍵を無効にして消す。ログアウトもできる', async () => {
    await page.getByRole('button', { name: '止める' }).click();
    await page.getByRole('checkbox', { name: 'SODATEAI' }).waitFor();
    assert.equal(existsSync(keyFile), false);
    // 残るのは SHISHOAI 本体の接続だけ（AI に渡した鍵は無い）
    assert.equal([...auth.aiKeys.values()].every((g) => g.aiKind === 'shishoai'), true);
    await page.getByRole('button', { name: 'ログアウトする' }).click();
    await page.getByRole('button', { name: 'ブラウザでログインする' }).waitFor();
    // ログアウトすると、SHISHOAI 本体の接続も取り消す（D-58②）
    for (let i = 0; i < 50 && auth.aiKeys.size > 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(auth.aiKeys.size, 0);
    assert.deepEqual(errors, []);
  });
});
