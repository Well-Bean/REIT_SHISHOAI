/**
 * Phase 1b を入れて閉じ、運営がサービスごとに開ける（D-53）。
 * 配布物と同じく SHISHOAI_PHASE_1B を渡さず、偽の配信の /operator.json だけで開け閉めする。開け閉めは次の起動から効く。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readOpenPhase2, readOpenServices } from '#runtime/open-services';
import { launch } from '../support/electron.ts';
import { FakePartner } from '../support/fake-partner.ts';

async function fakeSite(t: TestContext): Promise<{ origin: string; open: { value: string[] }; phase2: { value: boolean | undefined } }> {
  const open = { value: [] as string[] };
  const phase2 = { value: undefined as boolean | undefined };
  const server = createServer((req, res) => {
    if (req.url !== '/operator.json') return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ disabledSignin: [], openServices: open.value, ...(phase2.value !== undefined && { openPhase2: phase2.value }) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, open, phase2 };
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`${what} になりませんでした`);
}

test('運営が開けたサービスだけが、次の起動から出る（D-53）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const apps: { close(): Promise<void> }[] = [];
  // 後片づけは1つにまとめ、アプリを閉じてからフォルダを消す（Windows は開いているファイルを消せない）
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const site = await fakeSite(t);
  const sodateai = await FakePartner.start(t, 'sodateai');
  const tsugimo = await FakePartner.start(t, 'tsugimo');
  const data = join(root, 'data');
  const env = { SHISHOAI_DATA_DIR: data, SHISHOAI_SITE_URL: site.origin, SHISHOAI_ENTRY: 'shishoai', SHISHOAI_SODATEAI_URL: sodateai.origin, SHISHOAI_TSUGIMO_URL: tsugimo.origin };
  const start = async () => {
    const opened = await launch(['.'], env);
    apps.push(opened.app);
    return opened;
  };
  /** 下の切替に並ぶ作業空間 */
  const dockOf = async (page: Awaited<ReturnType<typeof start>>['page']) => {
    const dock = page.getByRole('navigation', { name: '作業空間' });
    await dock.waitFor();
    return dock.getByRole('button').allTextContents();
  };
  const EVERYDAY = ['今日', 'SHISHOAI'];
  const bridge = (page: Awaited<ReturnType<typeof start>>['page'], service: string) =>
    page.evaluate((s) => (window as unknown as { shishoai: { showService(s: string, b: object): Promise<boolean> } }).shishoai.showService(s, { x: 0, y: 0, width: 100, height: 100 }), service);

  await t.test('運営が開けるまでは、普段使いだけで開く（0.1.0 の配布物と同じ）', async () => {
    site.open.value = ['sodateai'];
    const { app, page } = await start();
    assert.deepEqual(await dockOf(page), EVERYDAY);
    assert.equal(await bridge(page, 'sodateai'), false);
    // 裏で運営の設定を取り直し、次の起動のための写しを残す
    await waitFor(() => existsSync(join(data, 'open-services.json')), '写し');
    assert.deepEqual(await dockOf(page), EVERYDAY, '起動の途中では開けない');
    await app.close();
  });

  await t.test('次の起動から SODATEAI だけが出て、TSUGIMO は出ない', async () => {
    const { app, page, errors } = await start();
    assert.deepEqual(await dockOf(page), [...EVERYDAY, 'SODATEAI']);
    assert.equal(await bridge(page, 'tsugimo'), false, '閉じたサービスの画面は殻が出さない');
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: /^使い方/ }).click();
    assert.equal(await page.getByRole('checkbox', { name: 'TSUGIMO' }).count(), 0);
    assert.equal(await page.getByRole('checkbox', { name: 'SODATEAI' }).count(), 1);
    assert.deepEqual(tsugimo.requests, [], 'TSUGIMO には問い合わせない');
    assert.deepEqual(errors, []);
    await app.close();
  });

  await t.test('運営が閉じたら、その次の起動から普段使いだけに戻る', async () => {
    site.open.value = [];
    const first = await start();
    // この起動は前の写しのまま。裏で閉じた写しに書き直す
    assert.deepEqual(await dockOf(first.page), [...EVERYDAY, 'SODATEAI']);
    await waitFor(() => readOpenServices(data).length === 0, '閉じた写し');
    await first.app.close();
    const { page } = await start();
    assert.deepEqual(await dockOf(page), EVERYDAY);
    assert.equal(await bridge(page, 'sodateai'), false);
  });
});

test('運営が Phase 2 を開けると次の起動から開き、閉じると次の起動から閉じる（D-56、AT-072・AT-075）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const apps: { close(): Promise<void> }[] = [];
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const site = await fakeSite(t);
  const data = join(root, 'data');
  const env = { SHISHOAI_DATA_DIR: data, SHISHOAI_SITE_URL: site.origin, SHISHOAI_ENTRY: 'shishoai' };
  const phase2Of = async () => {
    const opened = await launch(['.'], env);
    apps.push(opened.app);
    const info = await opened.page.evaluate(() => (window as unknown as { shishoai: { connection(): Promise<{ phase2: boolean } | null> } }).shishoai.connection());
    return { ...opened, phase2: info?.phase2 };
  };

  site.phase2.value = true;
  const first = await phase2Of();
  assert.equal(first.phase2, false, '運営が開けるまで（初回）は閉じている');
  await waitFor(() => readOpenPhase2(data), '開けた写し');
  await first.app.close();

  const second = await phase2Of();
  assert.equal(second.phase2, true, '次の起動から開く');
  await second.app.close();

  // 運営が閉じた。この起動は前の写しのまま開いていて、裏で閉じた写しに書き直す
  site.phase2.value = false;
  const third = await phase2Of();
  assert.equal(third.phase2, true, '起動の途中では閉じない');
  await waitFor(() => !readOpenPhase2(data), '閉じた写し');
  await third.app.close();

  const fourth = await phase2Of();
  assert.equal(fourth.phase2, false, '次の起動から閉じる');
});
