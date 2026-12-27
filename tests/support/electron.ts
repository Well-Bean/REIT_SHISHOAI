/** 実際の Electron を動かす試験の共通部品 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Entry, findCredentials } from '@napi-rs/keyring';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

/** 試験が使った鍵の置き場。試験の終わりに中身を消す（落ちた試験の鍵を OS に残さない） */
const secretServices = new Set<string>();
process.on('exit', () => {
  // Linux の置き場（カーネルの鍵束）は一覧を出せず、PC を止めれば消える
  if (process.platform === 'linux') return;
  for (const service of secretServices) {
    for (const { account } of findCredentials(service)) new Entry(service, account).deletePassword();
  }
});

/**
 * 鍵の置き場の名前。データの場所ごとに分ける：アプリはログインしていなければ起動のときに残った接続を消すので、
 * 1つを使い回すと、並んで動く別の試験の接続まで消してしまう。同じデータの場所で起動し直したときは同じ鍵を使う
 */
function secretService(dataDir: string): string {
  const name = `SHISHOAI-test-${createHash('sha256').update(dataDir).digest('hex').slice(0, 16)}`;
  secretServices.add(name);
  return name;
}

interface LaunchOptions {
  consent?: 'decline' | 'ask';
  firstRun?: 'later' | 'ask';
}

/**
 * アプリを起動し、最初に読み終わるまで待つ。初回の計測の同意は「協力しない」で答える（consent: 'ask' なら答えずに残す）。
 * はじめる（SC-01）が出たら「あとで」で閉じる（firstRun: 'ask' なら残す）。「ドキュメント」は一時の場所に向ける。
 * 鍵の置き場とホームも試験用にして、本人の鍵・Skills に触らない。
 * SHISHOAI サービスは、指定が無ければつながらない場所に向ける（外へ出さない）。
 */
export async function launch(
  args: string[],
  env: Record<string, string> = {},
  options: LaunchOptions = {},
): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const own = mkdtempSync(join(tmpdir(), 'shishoai-own-'));
  const app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args,
    env: { ...(process.env as Record<string, string>), SHISHOAI_API_URL: 'http://127.0.0.1:9/v1', SHISHOAI_SITE_URL: 'http://127.0.0.1:9', SHISHOAI_ACCOUNT_URL: 'http://127.0.0.1:9', SHISHOAI_SECRET_SERVICE: secretService(env['SHISHOAI_DATA_DIR'] ?? own), SHISHOAI_HOME: join(own, 'home'), SHISHOAI_DOCUMENTS: join(own, 'documents'), ...env },
  });
  app.on('close', () => rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // 開き終わらなかったら閉じてから知らせる（残ったアプリを待って、試験がいつまでも終わらないのを防ぐ）
  try {
    return await settle(app, args, options);
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

async function settle(app: ElectronApplication, args: string[], options: LaunchOptions): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.setDefaultTimeout(10_000);
  // アプリ本体（'.'）のときだけ、読み終わるのと同意の確認を待つ
  if (args[0] !== '.') return { app, page, errors };
  await page.locator('app-shell[data-loaded]').waitFor({ state: 'attached' });
  const decline = page.getByRole('button', { name: '協力しない', exact: true });
  if (options.consent !== 'ask' && (await decline.count()) > 0) {
    await decline.click();
    await decline.waitFor({ state: 'detached' });
  }
  const later = page.locator('app-first-run-screen').getByRole('button', { name: 'あとで', exact: true });
  if (options.firstRun !== 'ask' && options.consent !== 'ask' && (await later.count()) > 0) {
    await later.click();
    await later.waitFor({ state: 'detached' });
  }
  return { app, page, errors };
}

export async function screenshot(page: Page, name: string): Promise<void> {
  mkdirSync('test-output', { recursive: true });
  await page.screenshot({ path: `test-output/${name}.png` });
}

/**
 * 設定からログアウトする。ログインした試験は終わりに呼び、鍵の片づけまで通す
 */
export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: '設定', exact: true }).click();
  // 設定の中の別の行を開いていれば、一覧に戻る
  const back = page.getByRole('button', { name: /設定に戻る/ });
  if ((await back.count()) > 0) await back.click();
  await page.getByRole('button', { name: /^RE:IT アカウント/ }).click();
  const button = page.getByRole('button', { name: 'ログアウトする' });
  if ((await button.count()) > 0) await button.click();
  await page.getByRole('button', { name: 'ブラウザでログインする' }).waitFor();
}
