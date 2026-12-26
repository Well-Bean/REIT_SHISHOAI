/** 先行公開の合格条件のうち、本物のアプリで確かめるもの（AT-012・013・042・049） */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { launch, screenshot } from '../support/electron.ts';
import { seed, type SeedOptions } from '../support/seed.ts';

interface Running {
  app: ElectronApplication;
  page: Page;
  errors: string[];
  /** 今日の段取り */
  stage: Locator;
  /** 手前の1枚 */
  front: Locator;
  /** 左の一覧の会話 */
  item: (title: string) => Locator;
  button: (name: string) => Locator;
}

/** 会話を作っておいて、アプリを起動する */
async function start(t: TestContext, options: SeedOptions, env: Record<string, string> = {}): Promise<Running> {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, options);
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_HOME: join(root, 'home'), ...env });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const stage = page.getByRole('region', { name: '今日の段取り' });
  return {
    app, page, errors, stage,
    front: stage.getByRole('article'),
    item: (title) => page.getByRole('option').filter({ has: page.getByText(title, { exact: true }) }),
    button: (name) => page.getByRole('button', { name, exact: true }),
  };
}

/**
 * 決まった時間に間に合ったか。GPU の無い CI の仮想機械は、使う人の PC の速さにならないので、数字を残すだけにする
 */
function within(t: TestContext, what: string, ms: number, limit: number): void {
  t.diagnostic(`${what}：${Math.round(ms)}ms（${limit}ms 以内）`);
  if (!process.env['CI']) assert.ok(ms <= limit, `${what}に ${Math.round(ms)}ms かかった（${limit}ms 以内）`);
}
async function measure(run: () => Promise<unknown>): Promise<number> {
  const from = performance.now();
  await run();
  return performance.now() - from;
}
/** アプリが動き始めてからの時間（ms） */
const sinceLaunch = (app: ElectronApplication): Promise<number> => app.evaluate(() => Date.now() - process.getCreationTime()!);
/**
 * ネットの切れた・つながったを、OS と同じように画面へ知らせる。試験の道具の「オフライン」は、
 * 実際には切れない PC の中のやりとり（127.0.0.1）まで止めてしまうので使わない
 */
const setOnline = (page: Page, online: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(navigator, 'onLine', { value, configurable: true });
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  }, online);
/** 上がりきるのを待つ */
const settled = (front: Locator) => front.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));

test('AT-012 ネットにつながらなくても、起動して、履歴を読み、ほかの画面も使える', async (t) => {
  // つながるのに何も返さない相手。すぐ断られるより待たされやすい
  const silent = createServer((socket) => socket.on('error', () => {}));
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  t.after(() => silent.close());
  const url = `http://127.0.0.1:${(silent.address() as { port: number }).port}`;
  const { app, page, errors, front, item, button } = await start(t, { threads: 3, events: 4, unread: 1 }, { SHISHOAI_SITE_URL: url, SHISHOAI_API_URL: `${url}/v1` });
  await setOnline(page, false);
  const offline = page.getByRole('status').filter({ hasText: 'インターネットにつながっていません' });
  await offline.waitFor();

  await front.getByRole('button', { name: '結果を見る' }).click();
  await page.getByText('会話 1 の返事 2').waitFor();
  await item('会話 2').click();
  await page.getByText('会話 2 の返事 2').waitFor();
  const box = page.getByRole('textbox', { name: '次に頼むこと' });
  await box.fill('つながったら頼む');

  for (const [open, shown] of [['設定', '見た目'], ['ヘルプ', 'ヘルプ']] as const) {
    await button(open).click();
    await page.getByText(shown).first().waitFor();
    await offline.waitFor();
  }
  await screenshot(page, 'offline');
  // Phase 1a には SODATEAI・TSUGIMO の作業空間を出さない（AT-058）。つながらない表示も出さない
  assert.equal(await page.getByRole('navigation', { name: '作業空間' }).getByText(/SODATEAI|TSUGIMO/).count(), 0);

  await button('SHISHOAI').click();
  assert.equal(await box.inputValue(), 'つながったら頼む');
  await setOnline(page, true);
  await offline.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  // 返事の来ない相手を待って、終わるのが遅れない
  within(t, 'アプリを終える', await measure(() => app.close()), 6000);
});

test('AT-013 会話1,000件・記録100万件でも、3秒以内に起動し、一覧が1秒以内に出る', async (t) => {
  const { app, page, errors, front, item, button } = await start(t, { threads: 1000, events: 1000, unread: 1 });
  // 手前の1枚が押せる（上がりきって、動かなくなる）まで
  await front.getByRole('button', { name: '結果を見る' }).click({ trial: true });
  within(t, '起動から操作できるまで', await sinceLaunch(app), 3000);

  within(t, '一覧が出るまで', await measure(async () => {
    await button('SHISHOAI').click();
    await item('会話 1').waitFor();
  }), 1000);
  within(t, '一覧の一番下が出るまで', await measure(async () => {
    await page.getByRole('listbox', { name: 'プロジェクトと会話' }).press('End');
    await item('会話 1000').waitFor();
  }), 1000);
  within(t, '記録1,000件の会話が開くまで', await measure(async () => {
    await item('会話 999').click();
    await page.getByText('会話 999 の返事 500').waitFor();
  }), 1000);
  assert.deepEqual(errors, []);
});

test('AT-042 起動から1.5秒以内に手前の1枚が出る。押すと0.4秒以内に仕事の画面に入り、戻ると次の1枚が上がる', async (t) => {
  const { app, page, errors, stage, front, button } = await start(t, { threads: 3, events: 4, unread: 3 });
  const enter = front.getByRole('button', { name: '結果を見る' });
  await enter.waitFor();
  within(t, '起動から手前の1枚が出るまで', await sinceLaunch(app), 1500);
  // 起動の忙しさで「遅い PC」と取り違えて、平面の表示にしない。決まるまで長くて2秒
  await page.waitForTimeout(2200);
  if (!process.env['CI']) assert.equal(await stage.getAttribute('data-flat'), 'false');

  for (const [title, next] of [['会話 1', '会話 2'], ['会話 2', '会話 3'], ['会話 3', null]] as const) {
    await front.getByText(title, { exact: true }).waitFor();
    await settled(front);
    await enter.focus();
    within(t, `${title}を押してから仕事の画面に入るまで`, await measure(async () => {
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
    }), 400);
    await page.getByText(`${title} の返事 2`).waitFor();
    await button('今日').click();
    if (next) {
      await front.getByText(next, { exact: true }).waitFor();
      // 奥から上がってくる
      assert.ok(await front.evaluate((el) => el.getAnimations().some((a) => (a as CSSAnimation).animationName === 'rise')));
    } else await stage.getByText('今日はここまで。3つ片づきました').waitFor();
  }
  assert.deepEqual(errors, []);
});

test('AT-042 使う人が開いていない会話は、次に起動しても「終わって未確認」のまま残る', async (t) => {
  const { page, errors, front, stage } = await start(t, { threads: 2, events: 2, unread: 2 });
  await front.getByText('会話 1', { exact: true }).waitFor();
  await stage.getByText('門の灯りは、あと2つ').waitFor();
  // 起動の後の読み直しが終わっても消えない
  await page.waitForTimeout(1000);
  await stage.getByText('門の灯りは、あと2つ').waitFor();
  assert.deepEqual(errors, []);
});

/** 見えている部品の場所と言葉。灯りの並べ方（門の絵と灯りの場所）は除く */
function layout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const walk = (node: Element | ShadowRoot) => {
      for (const el of node.children) {
        if (el.matches('.gate')) continue;
        const r = el.getBoundingClientRect();
        const text = el.childElementCount === 0 && !el.shadowRoot ? (el.textContent ?? '') : '';
        if (r.width && !el.matches('style')) found.push(`${el.localName}.${el.className} ${[r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(',')} ${text}`);
        if (el.shadowRoot) walk(el.shadowRoot);
        walk(el);
      }
    };
    walk(document.body);
    return found;
  });
}

test('AT-049 スキンを変えても、色と灯りの並べ方だけが変わる', async (t) => {
  const { page, errors, stage, front, button } = await start(t, { threads: 7, events: 2, unread: 7 });
  await front.waitFor();
  const look = async (skin: string) => {
    await button('設定').click();
    await page.getByRole('button', { name: /見た目/ }).click();
    await page.getByRole('radio', { name: new RegExp(skin) }).check();
    await button('SHISHOAI').click();
    await page.getByText('会話 1 の返事 1').waitFor();
    const work = await layout(page);
    await button('今日').click();
    await front.getByText('会話 2', { exact: true }).waitFor();
    await settled(front);
    await screenshot(page, `today-${skin}`);
    const lights = await stage.getByRole('list', { name: '門の灯り' }).getByRole('listitem').all();
    return {
      work,
      today: await layout(page),
      lights: await Promise.all(lights.map(async (x) => ({ text: await x.innerText(), current: await x.getAttribute('class'), top: (await x.boundingBox())!.y }))),
      color: await front.evaluate((el) => [getComputedStyle(el).borderTopColor, getComputedStyle(el).backgroundColor, getComputedStyle(document.body).backgroundColor].join(' ')),
      button: await front.getByRole('button').innerText(),
    };
  };
  // 一番新しい会話は選ばれているので、先に開いて見たことにする
  await front.getByRole('button', { name: '結果を見る' }).click();
  await page.getByText('会話 1 の返事 1').waitFor();
  const aurora = await look('AURORA');
  const sunrise = await look('SUNRISE');

  // 灯りの数・順番は同じ
  assert.equal(aurora.lights.length, 5);
  const named = (x: typeof aurora) => x.lights.map(({ text, current }) => ({ text, current }));
  assert.deepEqual(named(sunrise), named(aurora));
  // 手前の1枚の位置・言葉・ボタンも、ほかの部品も同じ
  assert.equal(sunrise.button, aurora.button);
  assert.ok(aurora.today.length > 20 && aurora.work.length > 20);
  assert.deepEqual(sunrise.today, aurora.today);
  assert.deepEqual(sunrise.work, aurora.work);
  // 変わるのは、色と、アーチ→一直線
  assert.notEqual(sunrise.color, aurora.color);
  assert.ok(new Set(aurora.lights.map((x) => Math.round(x.top))).size > 1);
  assert.equal(new Set(sunrise.lights.filter((x) => x.current !== 'current').map((x) => Math.round(x.top))).size, 1);
  assert.deepEqual(errors, []);
});
