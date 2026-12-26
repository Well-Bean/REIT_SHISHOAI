/**
 * 専用モードと使い方（FR-12・40・41、2.4.10、AT-038）。入口の印は SHISHOAI_ENTRY で渡し、サービスは偽物。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ElectronApplication } from 'playwright-core';
import { launch, screenshot } from '../support/electron.ts';
import { FakePartner } from '../support/fake-partner.ts';

/** 窓の上に出しているサービスの画面の URL */
async function shownServices(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows()[0]!
      .contentView.children.filter((child) => child.getVisible())
      .map((child) => (child as unknown as { webContents: { getURL(): string } }).webContents.getURL()),
  );
}

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`${what} になりませんでした`);
}

async function start(t: TestContext, entry: string) {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const sodateai = await FakePartner.start(t, 'sodateai');
  const tsugimo = await FakePartner.start(t, 'tsugimo');
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: entry,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
    SHISHOAI_TSUGIMO_URL: tsugimo.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return { app, page, errors, sodateai, tsugimo };
}

test('TSUGIMO のサイトから入れたら、TSUGIMO だけのアプリとして開く（専用モード）', async (t) => {
  const { app, page, errors, tsugimo } = await start(t, 'tsugimo');
  const dock = page.getByRole('navigation', { name: '作業空間' });

  await t.test('切替・はじめるの手順を出さず、題名は TSUGIMO', async () => {
    await waitFor(async () => (await shownServices(app)).includes(`${tsugimo.origin}/`), 'TSUGIMO の画面');
    assert.equal(await page.title(), 'TSUGIMO');
    assert.equal(await dock.count(), 0);
    assert.equal(await page.getByRole('list', { name: 'はじめる' }).count(), 0);
    await screenshot(page, 'usage-1-dedicated');
  });

  await t.test('設定から普段使いを足すと、切替が出る（FR-41）', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: 'TSUGIMOに戻る' }).waitFor();
    // 設定は HTML の画面なので、サービスの画面は隠れる
    await waitFor(async () => (await shownServices(app)).length === 0, 'サービスの画面が隠れた状態');
    await page.getByRole('button', { name: /^使い方/ }).click();
    await page.getByRole('checkbox', { name: '普段使い' }).check();
    await page.getByRole('button', { name: '保存する' }).click();
    // 保存すると設定に戻る。普段使いを足したので、戻る先は普段使い
    await page.getByRole('button', { name: '普段使いに戻る' }).click();
    await dock.waitFor();
    assert.deepEqual(await dock.getByRole('button').allTextContents(), ['今日', 'SHISHOAI', 'TSUGIMO']);
    assert.equal(await page.title(), 'SHISHOAI');
  });

  await t.test('TSUGIMO を外すときは、消えないことを確かめてから外す（MSG-C-008）', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: /^使い方/ }).click();
    await page.getByRole('checkbox', { name: 'TSUGIMO' }).uncheck();
    await page.getByRole('button', { name: '保存する' }).click();
    await page.getByText('TSUGIMOを外します。会話・作業セット・ログインは消えません').waitFor();
    await page.getByRole('button', { name: '外す', exact: true }).click();
    await page.getByRole('button', { name: /^使い方 *普段使い/ }).waitFor();
    assert.deepEqual(errors, []);
  });
});

test('入口が分からない初回は使い方を選び、選んだサービスへ切り替えられる（SC-14）', async (t) => {
  const { app, page, errors, sodateai } = await start(t, 'unknown');

  await t.test('1つも選ばなければ、はじめられない', async () => {
    await page.getByRole('heading', { name: '使い方' }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: '作業空間' }).count(), 0);
    await page.getByRole('checkbox', { name: '普段使い' }).uncheck();
    await page.getByRole('alert').getByText('1つ以上選んでください').waitFor();
    assert.equal(await page.getByRole('button', { name: 'この使い方ではじめる' }).count(), 0);
    await screenshot(page, 'usage-2-choose');
  });

  await t.test('普段使いと SODATEAI を選ぶと、切替に SODATEAI が出て、押すとその画面を出す', async () => {
    await page.getByRole('checkbox', { name: '普段使い' }).check();
    await page.getByRole('checkbox', { name: 'SODATEAI' }).check();
    await page.getByRole('button', { name: 'この使い方ではじめる' }).click();
    const dock = page.getByRole('navigation', { name: '作業空間' });
    await dock.waitFor();
    assert.deepEqual(await dock.getByRole('button').allTextContents(), ['今日', 'SHISHOAI', 'SODATEAI']);
    await dock.getByRole('button', { name: 'SODATEAI' }).click();
    await waitFor(async () => (await shownServices(app)).includes(`${sodateai.origin}/`), 'SODATEAI の画面');
    // 普段使いに戻ると隠す（中身は残す）
    await dock.getByRole('button', { name: 'SHISHOAI' }).click();
    await waitFor(async () => (await shownServices(app)).length === 0, 'サービスの画面が隠れた状態');
    assert.deepEqual(errors, []);
  });
});
