/**
 * 初回体験の改善計画 C の第1段（SH-06）：ブラウザへ出る回数を先に見せ、ログイン → つなぐ → 作業空間の画面のログイン と止まらずに進む。
 * 認証サービスとサービスは偽物。ブラウザの代わりに、殻が開こうとした場所を試験が見る。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { launch, logout, screenshot } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';

/** 殻が既定のブラウザで開こうとした場所に url が出るまで待つ */
async function until(app: Awaited<ReturnType<typeof launch>>['app'], url: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])).includes(url)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  const seen = await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
  assert.fail(`押さずに開いた ${url} が既定のブラウザへ渡りませんでした：${JSON.stringify(seen)}`);
}

/**
 * 本物のサービスの画面は、読み込んだあと押さずに RE:IT アカウントの許可の画面へ出る。TSUGIMO の /desktop/login は window.open（新しい窓）、
 * SODATEAI の /start?login=desktop は location.assign（今の画面の移動）を使う。押していない操作でも、殻が既定のブラウザへ渡すかを
 * 本物の Electron で確かめる（Chromium のポップアップの止め方に止められない）。
 * 殻は https のほかの場所だけを既定のブラウザへ渡すので、許可の画面の場所は https の架空の場所にする（開く代わりに試験が受け取る）
 */
const autoLogin = (authorize: string, how: 'open' | 'assign') =>
  `<p>ログインを始めます</p><script>setTimeout(() => ${how === 'open' ? `window.open(${JSON.stringify(authorize)}, '_blank', 'noopener')` : `location.assign(${JSON.stringify(authorize)})`}, 300)</script>`;

test('SH-06・AT-093：SODATEAI から始めると回数を先に知らせ、つながったらそのまま作業空間の画面のログインへ進む', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  const authorize = 'https://account.example.test/api/auth/oauth2/authorize?from=sodateai-page';
  for (const id of ['sodateai', 'tsugimo'] as const) {
    partners[id] = await FakePartner.start(t, id, { started: false, accepts: (token) => auth.appKey(token, id), pages: id === 'sodateai' ? { '/start': autoLogin(authorize, 'assign') } : undefined });
  }
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: 'sodateai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: partners.sodateai.origin,
    SHISHOAI_TSUGIMO_URL: partners.tsugimo.origin,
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
  const nextOpened = async (count: number) => {
    for (let i = 0; i < 100; i++) {
      const list = await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
      if (list.length >= count) return list[count - 1]!;
      await new Promise((r) => setTimeout(r, 100));
    }
    return assert.fail('ブラウザで開こうとしませんでした');
  };

  // ログイン1回 ＋ このサービスの「つなぐ」1回 ＋ この画面のログイン1回（D-69⑦）
  await page.getByText('ブラウザで確かめるのは全部で3回です').waitFor();
  await screenshot(page, 'first-run-trips');
  await page.getByRole('button', { name: 'ログインして始める' }).click();
  assert.equal(await auth.browse(await nextOpened(1)), 200);
  // 偽の認証サービスは「つなぐ」をすぐ許可する。つながると、押さずに作業空間の画面のログインへ進む
  for (let i = 0; i < 100 && !partners.sodateai.requests.some((r) => r.path === '/start'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(partners.sodateai.requests.some((r) => r.path === '/start'), '作業空間で /start?login=desktop を開く');
  // 開いたページは最初の画面から /start へ移る。要求が届いてから、窓の場所が変わるまでに間がある
  const start = `${partners.sodateai.origin}/start?login=desktop`;
  const pages = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
  for (let i = 0; i < 100 && !(await pages()).includes(start); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok((await pages()).includes(start), '作業空間の画面が /start?login=desktop に移る');
  // 画面が押さずに開いた許可の画面は、作業空間ではなく既定のブラウザへ渡る
  await until(app, authorize);
  // TSUGIMO は選んでいないので、作業空間も「つなぐ」も始めない（AT-093）
  assert.deepEqual([...new Set(auth.deviceRequests.map((r) => r.clientId))], ['sodateai-ai']);
  assert.equal(partners.tsugimo.requests.some((r) => r.path === '/start'), false);

  await logout(page);
  assert.deepEqual(errors, []);
});

test('SH-06・H-R01・AT-093：TSUGIMO から始めても、つながったらそのまま TSUGIMO の画面のログイン（/desktop/login）へ進む', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  const authorize = 'https://account.example.test/api/auth/oauth2/authorize?from=tsugimo-page';
  for (const id of ['sodateai', 'tsugimo'] as const) {
    partners[id] = await FakePartner.start(t, id, { started: false, accepts: (token) => auth.appKey(token, id), pages: id === 'tsugimo' ? { '/desktop/login': autoLogin(authorize, 'open') } : undefined });
  }
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: 'tsugimo',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: partners.sodateai.origin,
    SHISHOAI_TSUGIMO_URL: partners.tsugimo.origin,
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
  await page.getByText('ブラウザで確かめるのは全部で3回です').waitFor();
  await page.getByText('1つ終わるたびに SHISHOAI が次へ進めます').waitFor();
  await page.getByRole('button', { name: 'ログインして始める' }).click();
  for (let i = 0; i < 100 && !(await app.evaluate(() => ((globalThis as { opened?: string[] }).opened ?? []).length)); i++) await new Promise((r) => setTimeout(r, 100));
  const first = await app.evaluate(() => (globalThis as { opened?: string[] }).opened![0]!);
  assert.equal(await auth.browse(first), 200);
  for (let i = 0; i < 100 && !partners.tsugimo.requests.some((r) => r.path === '/desktop/login'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(partners.tsugimo.requests.some((r) => r.path === '/desktop/login'), '作業空間で /desktop/login を開く');
  await until(app, authorize);
  // SODATEAI は選んでいないので、作業空間も「つなぐ」も始めない（AT-093）
  assert.deepEqual([...new Set(auth.deviceRequests.map((r) => r.clientId))], ['tsugimo-ai']);
  assert.equal(partners.sodateai.requests.some((r) => r.path === '/start'), false);
  await logout(page);
  assert.deepEqual(errors, []);
});
