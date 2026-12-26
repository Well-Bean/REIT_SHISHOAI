/**
 * 作った配布物を実際に起動して、画面が開き、AI Runtime とつながることを確かめる（AT-001 の前半）。
 * あわせて、初回の起動では Phase 1b がどれも閉じていることを確かめる（D-53、AT-072）。
 *
 * 配布物は試験用の切り替え（データの置き場所など）を受け付けないので、この PC の本物のデータの置き場所を使う。
 * そのため CI（まっさらな PC）だけで動かす。手元で動かすときは --use-real-data を付ける（同意の確認で「協力しない」を押す）。
 * Node の検査の口は閉じてある（electronFuses）ので、画面の検査の口（Chromium）からつなぐ。
 *
 * 使い方：node scripts/smoke-packaged.ts [--use-real-data]
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const realData = process.argv.includes('--use-real-data');
if (!process.env['CI'] && !realData) {
  throw new Error('この PC の本物のデータの置き場所を使います。CI で動かすか、--use-real-data を付けてください');
}
const exe =
  process.platform === 'win32'
    ? 'release/win-unpacked/SHISHOAI.exe'
    : `release/${process.arch === 'arm64' ? 'mac-arm64' : 'mac'}/SHISHOAI.app/Contents/MacOS/SHISHOAI`;
if (!existsSync(exe)) throw new Error(`起動するアプリが見つかりません: ${exe}`);

/** 空いているポートを1つ借りる */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const port = await freePort();
const child = spawn(exe, [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], { stdio: 'ignore' });
const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
try {
  let browser = null;
  for (let i = 0; i < 60 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (!browser) await sleep(500);
  }
  if (!browser) throw new Error('アプリの画面につながりません');
  const page = browser.contexts()[0]?.pages().find((p) => p.url().startsWith('app://'));
  if (!page) throw new Error('アプリの画面が開いていません');
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  // 画面が読み終わる＝ AI Runtime と WebSocket でつながった
  await page.locator('app-shell[data-loaded]').waitFor({ state: 'attached', timeout: 30_000 });
  const consent = page.getByRole('button', { name: '協力しない' });
  if (await consent.isVisible()) await consent.click();
  await page.getByRole('button', { name: 'ヘルプ', exact: true }).click();
  await page.getByRole('heading', { name: 'ヘルプ' }).waitFor();
  // D-53・D-56：配布物では、運営が開けるまで Phase 1b はどれも閉じていて、Phase 2 も閉じている（まっさらな PC の初回の起動。AT-072）
  const launch = await page.evaluate(async (real) => {
    const bridge = (globalThis as unknown as { shishoai: { connection(): Promise<{ phase1b: boolean; services: string[]; phase2: boolean } | null>; showService(s: string, b: object): Promise<boolean> } }).shishoai;
    const info = await bridge.connection();
    return { phase1b: info?.phase1b, services: info?.services, phase2: info?.phase2, shown: !real && (await bridge.showService('sodateai', { x: 0, y: 0, width: 100, height: 100 })) };
  }, realData);
  // 手元の PC は、運営が開けたあとの値を覚えていることがある。閉じているかは、まっさらな PC（CI）だけで確かめる
  if (realData) console.log(`開いているもの：${JSON.stringify(launch)}`);
  else if (launch.phase1b !== false || launch.services?.length !== 0 || launch.shown !== false || launch.phase2 !== false) {
    throw new Error(`配布物の初回の起動で Phase 1b か Phase 2 が開いています: ${JSON.stringify(launch)}`);
  }
  // 配布物では Node の機能が画面から見えない
  const node = await page.evaluate(() => typeof (globalThis as { require?: unknown }).require);
  if (node !== 'undefined') throw new Error('画面から Node.js が見えます');
  if (errors.length > 0) throw new Error(`画面にエラーが出ました:\n${errors.join('\n')}`);
  await browser.close();
  console.log(`起動を確かめました：${exe}`);
} finally {
  child.kill();
  await Promise.race([exited, sleep(10_000)]);
}
