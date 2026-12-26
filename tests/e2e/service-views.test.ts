/**
 * SODATEAI・TSUGIMO の作業空間の画面の土台（FR-14・16・20、D-51⑤⑥、約束1）。
 * サービスは偽物（tests/support/fake-partner.ts）。2つのサービスを同じ試験で通し、差が定義だけであることを確かめる。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import type { ElectronApplication } from 'playwright-core';
import type { ShishoaiBridge } from '../../apps/desktop/src/bridge.ts';
import { launch, screenshot } from '../support/electron.ts';
import { FakePartner } from '../support/fake-partner.ts';

const AREA = { x: 0, y: 120, width: 640, height: 480 };

/** 窓の中のサービスの画面の URL（SHISHOAI の画面は除く） */
async function serviceUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .map((w) => w.getURL())
      .filter((url) => url.startsWith('http://127.0.0.1:')),
  );
}

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`${what} になりませんでした`);
}

/** サービスの画面の中のリンクを押す（人が押すのと同じく、画面の中から移る） */
async function click(app: ElectronApplication, origin: string, id: string): Promise<void> {
  await app.evaluate(
    ({ webContents }, [from, target]) => {
      const contents = webContents.getAllWebContents().find((w) => w.getURL().startsWith(from!));
      // 人が押したのと同じ扱いにする（ユーザー操作なしの移動は「戻る」で飛ばされ、別窓は止められるため）
      return contents?.executeJavaScript(`document.getElementById(${JSON.stringify(target)}).click()`, true);
    },
    [origin, id],
  );
}

test('Phase 1b の前は、サービスの画面を出さない', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const tsugimo = await FakePartner.start(t, 'tsugimo');
  const { app, page } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_TSUGIMO_URL: tsugimo.origin });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const shown = await page.evaluate((area) => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('tsugimo', area), AREA);
  assert.equal(shown, false);
  assert.deepEqual(await serviceUrls(app), []);
  assert.deepEqual(tsugimo.requests, []);
});

test('作業空間：許したオリジンだけを開き、もう一方のサービスへは作業空間ごと移る', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const sodateai = await FakePartner.start(t, 'sodateai');
  const tsugimo = await FakePartner.start(t, 'tsugimo', {
    pages: {
      '/': `<a id="same" href="/plan">段取り</a><a id="other" href="${sodateai.origin}/growth">育て</a><a id="plain" href="http://127.0.0.1:9/x">ほか</a><a id="popup" href="/popup" target="_blank">別窓</a>`,
      '/plan': '<a id="home" href="/">はじめ</a>',
      '/popup': '<a id="home" href="/">はじめ</a>',
      '/desktop/callback': '<p>戻り</p>',
    },
  });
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
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    (window as unknown as { shishoai: ShishoaiBridge }).shishoai.onServiceOpen((service) => opened.push(service));
  });
  const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  const tsugimoUrl = async () => (await serviceUrls(app)).find((url) => url.startsWith(tsugimo.origin));
  const settle = async (url: string) => waitFor(async () => (await tsugimoUrl()) === url, url);

  await t.test('画面の場所を確かめ、決めたオリジンを開く', async () => {
    assert.equal(await page.evaluate(() => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('tsugimo', { x: -1, y: 0, width: 10, height: 10 })), false);
    assert.equal(await page.evaluate(() => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('other' as 'tsugimo', { x: 0, y: 0, width: 10, height: 10 })), false);
    assert.equal(await page.evaluate((area) => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.showService('tsugimo', area), AREA), true);
    await settle(`${tsugimo.origin}/`);
  });

  await t.test('同じサービスの中は移れる。別窓は今の画面で開く', async () => {
    await click(app, tsugimo.origin, 'same');
    await settle(`${tsugimo.origin}/plan`);
    await click(app, tsugimo.origin, 'home');
    await settle(`${tsugimo.origin}/`);
    await click(app, tsugimo.origin, 'popup');
    await settle(`${tsugimo.origin}/popup`);
    await click(app, tsugimo.origin, 'home');
    await settle(`${tsugimo.origin}/`);
  });

  await t.test('決まりに無い場所へは移らない', async () => {
    await click(app, tsugimo.origin, 'plain');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await tsugimoUrl(), `${tsugimo.origin}/`);
    assert.equal(tsugimo.requests.some((r) => r.path === '/x'), false);
  });

  await t.test('もう一方のサービスへのリンクは、その作業空間で開く（FR-16）', async () => {
    await click(app, tsugimo.origin, 'other');
    await waitFor(async () => (await serviceUrls(app)).includes(`${sodateai.origin}/growth`), 'SODATEAI の画面');
    assert.equal(await tsugimoUrl(), `${tsugimo.origin}/`);
    assert.deepEqual(await opened(), ['sodateai']);
  });

  await t.test('ログインの戻りは、そのサービスの画面に code と state だけを渡す（約束1）', async () => {
    // Windows は2つ目の起動の引数で届く。形の違う戻りは捨てる
    await app.evaluate(({ app: electron }) => {
      electron.emit('second-instance', {}, ['shishoai', 'shishoai://tsugimo/callback?code=c1'], '');
      electron.emit('second-instance', {}, ['shishoai', 'shishoai://tsugimo/callback?code=c2&state=s2&token=x'], '');
    });
    await settle(`${tsugimo.origin}/desktop/callback?code=c2&state=s2`);
    assert.deepEqual(await opened(), ['sodateai', 'tsugimo']);
  });

  await t.test('離れたら隠す', async () => {
    await page.evaluate(() => (window as unknown as { shishoai: ShishoaiBridge }).shishoai.hideService());
    const visible = await app.evaluate(({ BaseWindow }) =>
      BaseWindow.getAllWindows()[0]!.contentView.children.filter((child) => child.getVisible()).length,
    );
    assert.equal(visible, 0);
    assert.deepEqual(errors, []);
  });
});

for (const id of ['sodateai', 'tsugimo'] as const) {
  const name = SERVICE_DEFINITIONS[id].name;
  test(`${name} の画面を読み込めないときは、白いままにせず案内と「もう一度つなぐ」を出し、つながったら画面に戻る（SC-05・06 の MSG-E-031、NFR-1）`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
    const partner = await FakePartner.start(t, id, {
      down: true,
      pages: { '/': '<a id="next" href="/plan">つぎ</a>', '/plan': '<iframe src="http://127.0.0.1:9/"></iframe><a id="home" href="/">はじめ</a>' },
    });
    const { app, page } = await launch(['.'], {
      SHISHOAI_DATA_DIR: join(root, 'data'),
      SHISHOAI_PHASE_1B: '1',
      SHISHOAI_ENTRY: 'shishoai',
      [`SHISHOAI_${id.toUpperCase()}_URL`]: partner.origin,
    });
    t.after(async () => {
      await app.close().catch(() => {});
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    const dock = page.getByRole('navigation', { name: '作業空間' }).getByRole('button');
    const notice = page.getByRole('region', { name }).getByRole('alert');
    const retry = page.getByRole('region', { name }).getByRole('button', { name: 'もう一度つなぐ' });
    const visible = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.contentView.children.filter((child) => child.getVisible()).length);
    const at = async (path: string) => (await serviceUrls(app)).includes(`${partner.origin}${path}`);
    const back = async (path: string) => {
      await notice.waitFor({ state: 'detached' });
      await waitFor(async () => (await visible()) === 1 && (await at(path)), `${path} の画面`);
    };

    await t.test('はじめから読み込めない：案内を出し、押しても直らなければ出したまま、直れば画面が出る', async () => {
      await dock.filter({ hasText: name }).click();
      assert.equal(await notice.textContent(), `${name}につながりません。時間をおいてもう一度お試しください`);
      assert.equal(await visible(), 0, '白い画面を重ねない');
      await page.evaluate(() => {
        const seen: boolean[] = [];
        (window as unknown as { seen: boolean[] }).seen = seen;
        (window as unknown as { shishoai: ShishoaiBridge }).shishoai.onServiceFailed((_service, failed) => seen.push(failed));
      });
      const before = partner.requests.length;
      await retry.click();
      await waitFor(async () => partner.requests.length > before && (await retry.isEnabled()), '読み込み直し');
      await notice.waitFor();
      assert.deepEqual(await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen), [], '白い画面をはさまない');
      await screenshot(page, `service-failed-${id}`);
      partner.state.down = false;
      await retry.click();
      await back('/');
    });

    await t.test('途中で読み込めない：同じ場所から続けられる。サービスの中の枠の失敗では隠さない', async () => {
      partner.state.down = true;
      await click(app, partner.origin, 'next');
      await notice.waitFor();
      assert.equal(await visible(), 0);
      partner.state.down = false;
      await retry.click();
      await back('/plan');
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await notice.count(), 0);
    });

    await t.test('5xx の返事も、つながらないのと同じに扱う（PT-04）。離れて開き直すと、押さなくても読み込み直す', async () => {
      partner.state.failNext = 1;
      await click(app, partner.origin, 'home');
      await notice.waitFor();
      await dock.filter({ hasText: 'SHISHOAI' }).click();
      await notice.waitFor({ state: 'detached' });
      await dock.filter({ hasText: name }).click();
      await back('/');
    });

    await t.test('ネットが戻ったら、押さなくても読み込み直す。ほかの作業空間には案内を出さない', async () => {
      partner.state.down = true;
      await click(app, partner.origin, 'next');
      await notice.waitFor();
      partner.state.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await back('/plan');
      await dock.filter({ hasText: 'SHISHOAI' }).click();
      assert.equal(await page.getByText(/につながりません/).count(), 0);
    });
  });
}
