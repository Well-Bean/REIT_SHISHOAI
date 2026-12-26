/**
 * 作業空間の橋渡し（FR-33、AT-026。SODATEAI 要件 v2.18 D86 (1)(3)、FR-54 は AT-061 の続き）。
 * SODATEAI の画面にだけ window.shishoaiWorkspace を渡し、依頼の ID を受けると PC の AI に会話で渡す。
 * 認証サービスとサービスは偽物。ブラウザの代わりに、殻が開こうとした場所を試験が開く。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ElectronApplication } from 'playwright-core';
import type { ShishoaiBridge } from '../../apps/desktop/src/bridge.ts';
import type { WorkspaceRequest } from '../../apps/desktop/src/workspace-bridge.ts';
import { Database } from '#runtime/database';
import { launch, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

const AREA = { x: 0, y: 120, width: 640, height: 480 };
const REQUEST_ID = '01KCX5G7Z8Q9R0S1T2V3W4X5Y6';
const EARLY_ID = '01KCX5G7Z8Q9R0S1T2V3W4X5Y7';

/** そのオリジンを出しているサービスの画面の一番上の枠で、式を評価する */
async function inService<T>(app: ElectronApplication, origin: string, expression: string): Promise<T> {
  return app.evaluate(
    ({ webContents }, [from, code]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(from!))!.executeJavaScript(code!, true),
    [origin, expression],
  ) as Promise<T>;
}

/** その画面の読み込みの状態（まだ無ければ空） */
async function loaded(app: ElectronApplication, origin: string): Promise<string> {
  return app.evaluate(
    async ({ webContents }, from) => (await webContents.getAllWebContents().find((w) => w.getURL().startsWith(from))?.executeJavaScript('document.readyState')) ?? '',
    origin,
  );
}

/** その画面が前に出ているか（切り替えで回っている間は隠れていて、橋渡しは受けない） */
async function visible(app: ElectronApplication, origin: string): Promise<boolean> {
  return app.evaluate(
    ({ BaseWindow }, from) =>
      BaseWindow.getAllWindows()[0]!.contentView.children.some((child) => child.getVisible() && (child as unknown as { webContents: { getURL(): string } }).webContents.getURL().startsWith(from)),
    origin,
  );
}

/** 本人が窓を見ている状態にする（橋渡しは、窓がフォーカスされているときだけ受ける） */
async function focus(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.focus());
  await waitFor(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isFocused()), '窓のフォーカス');
}

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`${what} になりませんでした`);
}

test('作業空間の橋渡し：SODATEAI の画面にだけ決めた形で渡し、形の違う依頼は受けない（FR-33、SR-15）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const sodateai = await FakePartner.start(t, 'sodateai', { pages: { '/': '<h1>SODATEAI</h1><iframe id="inner" src="/inner"></iframe>', '/inner': '<p>中</p>' } });
  const tsugimo = await FakePartner.start(t, 'tsugimo');
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_SODATEAI_URL: sodateai.origin,
    SHISHOAI_TSUGIMO_URL: tsugimo.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await page.evaluate(() => {
    const got: WorkspaceRequest[] = [];
    (window as unknown as { got: WorkspaceRequest[] }).got = got;
    (window as unknown as { shishoai: ShishoaiBridge }).shishoai.onWorkspaceRequest((request) => got.push(request));
  });
  const got = () => page.evaluate(() => (window as unknown as { got: WorkspaceRequest[] }).got);
  for (const service of ['tsugimo', 'sodateai'] as const) {
    await page.evaluate(([id, area]) => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService(id, area), [service, AREA] as const);
  }
  for (const origin of [sodateai.origin, tsugimo.origin]) await waitFor(async () => (await loaded(app, origin)) === 'complete', origin);
  await focus(app);

  await t.test('SODATEAI の画面には版・サービス名・決まった操作だけがある。TSUGIMO と中の枠には無い', async () => {
    const shape = await inService<{ keys: string[]; version: number; service: string; frozen: boolean; shishoai: boolean }>(
      app,
      sodateai.origin,
      `({ keys: Object.keys(window.shishoaiWorkspace).sort(), version: window.shishoaiWorkspace.version, service: window.shishoaiWorkspace.service,
          frozen: Object.isFrozen(window.shishoaiWorkspace), shishoai: 'shishoai' in window })`,
    );
    assert.deepEqual(shape, { keys: ['draftSaved', 'onDraftChanged', 'onShow', 'openAiLink', 'openAiPanel', 'requestAi', 'service', 'tellScreen', 'version'], version: 3, service: 'sodateai', frozen: true, shishoai: false });
    assert.equal(await inService<boolean>(app, tsugimo.origin, `'shishoaiWorkspace' in window || 'shishoai' in window`), false);
    assert.equal(await inService<boolean>(app, sodateai.origin, `'shishoaiWorkspace' in document.getElementById('inner').contentWindow`), false);
  });

  await t.test('依頼の ID は ULID だけ。同じ依頼は1回だけ SHISHOAI の画面に知らせる', async () => {
    for (const bad of ['', 'abc', `${REQUEST_ID}0`, REQUEST_ID.toLowerCase(), '../../etc', '{"x":1}']) {
      assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(bad)})`), false, bad);
    }
    assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(42)`), false);
    assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(REQUEST_ID)})`), true);
    assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(REQUEST_ID)})`), false);
    await waitFor(async () => (await got()).length === 1, '知らせ');
    assert.deepEqual(await got(), [{ kind: 'ai', service: 'sodateai', requestId: REQUEST_ID }]);
  });

  await t.test('隠れている作業空間・窓が見られていないときは受けない', async () => {
    const id = '01KCX5G7Z8Q9R0S1T2V3W4X5Z0';
    await page.evaluate((area) => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('tsugimo', area), AREA);
    assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(id)})`), false);
    await page.evaluate((area) => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('sodateai', area), AREA);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.blur());
    const blurred = await app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0]!.isFocused());
    if (blurred) assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(id)})`), false);
    await focus(app);
    assert.equal((await got()).length, 1);
  });

  await t.test('「AI とつなぐ」の画面を開くよう SHISHOAI の画面に知らせる。続けては受けない', async () => {
    assert.equal(await inService<boolean>(app, sodateai.origin, 'window.shishoaiWorkspace.openAiLink()'), true);
    await waitFor(async () => (await got()).length === 2, '知らせ');
    assert.deepEqual((await got())[1], { kind: 'aiLink', service: 'sodateai' });
    assert.equal(await inService<boolean>(app, sodateai.origin, 'window.shishoaiWorkspace.openAiLink()'), false);
  });

  await t.test('SHISHOAI の窓の画面からは作業空間の操作を呼べない', async () => {
    const refused = await page.evaluate(async () => {
      const ipc = (window as unknown as { shishoaiWorkspace?: unknown }).shishoaiWorkspace;
      return ipc === undefined;
    });
    assert.equal(refused, true);
    assert.deepEqual(errors, []);
  });
});

test('AT-026：SODATEAI の作業空間で頼むと、PC の AI に依頼の ID を添えた会話が始まる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const home = join(root, 'home');
  seed(root, { threads: 1, events: 2 });
  const auth = await FakeAccount.start(t);
  const sodateai = await FakePartner.start(t, 'sodateai', { started: true, accepts: (token) => auth.appKey(token, 'sodateai') });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_HOME: home,
    SHISHOAI_FAKE_AI: '1',
    SHISHOAI_OPEN_SERVICES: 'sodateai',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
  });
  let closed = false;
  t.after(async () => {
    if (!closed) await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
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

  const workspace = async () => {
    await page.getByRole('button', { name: 'SODATEAI', exact: true }).click();
    await waitFor(async () => (await loaded(app, sodateai.origin)) === 'complete', 'SODATEAI の画面');
    await waitFor(async () => (await inService<string>(app, sodateai.origin, 'typeof window.shishoaiWorkspace')) === 'object', '橋渡し');
    await waitFor(() => visible(app, sodateai.origin), 'SODATEAI の画面が前に出た状態');
    await focus(app);
  };

  // 前の試験のログインが OS の資格情報ストアに残っていれば消してから、ログインする
  await logout(page);
  await page.getByRole('button', { name: 'ブラウザでログインする' }).click();
  assert.equal(await auth.browse(await nextOpened(1)), 200);
  await page.getByRole('button', { name: 'SODATEAIとつなぐ' }).click();
  await nextOpened(2);
  await page.getByRole('checkbox', { name: 'SODATEAI' }).waitFor();

  // AI から SODATEAI を使う許可（FR-54）が無ければ、会話を作らずに設定の RE:IT アカウントを開く
  await workspace();
  assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(EARLY_ID)})`), true);
  await page.getByText('SODATEAIの依頼を AI に渡すには、先に設定の「AI とつなぐ」でSODATEAIを選んでください').waitFor();

  // SODATEAI を AI につなぐ（AT-061 と同じ流れ）
  await page.getByRole('checkbox', { name: 'SODATEAI' }).check();
  const before = (await opened()).length;
  await page.getByRole('button', { name: 'AI とつなぐ' }).click();
  auth.decide(new URL(await nextOpened(before + 1)).searchParams.get('user_code')!, true);
  await page.getByText(/AI から使えます/).waitFor();

  // SODATEAI の作業空間から頼む（続けて頼めるのは2秒あけてから）
  await new Promise((r) => setTimeout(r, 2_100));
  await workspace();
  assert.equal(await inService<boolean>(app, sodateai.origin, `window.shishoaiWorkspace.requestAi(${JSON.stringify(REQUEST_ID)})`), true);
  await page.getByText(/SODATEAIの依頼を.+に渡しました/).waitFor();
  assert.deepEqual(errors, []);
  await logout(page);
  await app.close();
  closed = true;

  // 新しい会話に、依頼の番号を添えた頼みごとが入っている（中身は PC の中だけ、SODATEAI には ID だけが行く）
  const db = new Database(join(root, 'data', 'shishoai.db'));
  try {
    const rows = db.all<{ text: string }>(`SELECT json_extract(payload, '$.text') AS text FROM thread_events WHERE kind = 'user_message' AND thread_id <> printf('%026d', 1)`);
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.text, new RegExp(`依頼の番号 ${REQUEST_ID}`));
    assert.match(rows[0]!.text, /SODATEAIの Skills の手順で/);
  } finally {
    db.close();
  }
  assert.equal(sodateai.requests.some((r) => r.path.includes(REQUEST_ID)), false);
});
