/**
 * 作業空間の切り替え（FR-12、NFR-2・NFR-9、2.4.3、AT-048）。サービスは偽物。
 * 見るもの：サイコロの面が回る・下の切替は動かない・止まったら本物の画面が出る・書きかけが残る・キーで移れる・動きを減らす設定では回らない。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch } from '../support/electron.ts';
import { FakePartner } from '../support/fake-partner.ts';

/** 速さとコマの数字で合否を決めるか。GPU の無い仮想の画面（CI・Linux の作業環境）では数字を残すだけにし、実機（Windows・Mac）で判定する */
const JUDGE_SPEED = !process.env['CI'] && process.platform !== 'linux';

/** 窓の上に出しているサービスの画面のオリジン。読み込みが始まる前の画面は、場所がまだ無いので空の文 */
async function shownServices(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows()[0]!
      .contentView.children.filter((child) => child.getVisible())
      .map((child) => {
        const url = (child as unknown as { webContents: { getURL(): string } }).webContents.getURL();
        return URL.canParse(url) ? new URL(url).origin : '';
      }),
  );
}
async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`${what} になりませんでした`);
}

interface Turn {
  direction: string;
  /** 回っている面・切替に付いた動き（擬似要素 → 動きの名前） */
  moves: Record<string, string>;
  /** 動かした CSS の項目 */
  properties: string[];
  /** 押してから、回り始め・回り終わりまで（ms） */
  startedAt: number;
  endedAt: number;
  /** 回っている間のコマの間隔（ms） */
  gaps: number[];
  /** 回っている間、サービスの場所に貼ってあったもの */
  face: string | null;
}

/** 回った記録を画面の側でためる。押した時刻は、押すかキーを受けた瞬間 */
async function watchTurns(page: Page): Promise<() => Promise<Turn[]>> {
  await page.evaluate(() => {
    const turns: unknown[] = [];
    (window as unknown as { turns: unknown[] }).turns = turns;
    let pressed = 0;
    for (const type of ['pointerup', 'keydown']) window.addEventListener(type, () => (pressed = performance.now()), true);
    let open: Record<string, unknown> | null = null;
    new MutationObserver(() => {
      const direction = document.documentElement.dataset['cube'];
      if (!direction) {
        if (open) turns.push({ ...open, endedAt: performance.now() - pressed });
        open = null;
        return;
      }
      const turn: Record<string, unknown> = (open = { direction, moves: {}, properties: [], startedAt: 0, gaps: [], face: null });
      const look = () => {
        const all = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition'));
        if (!all.some((a) => a instanceof CSSAnimation && a.animationName.startsWith('cube-'))) return open === turn ? void requestAnimationFrame(look) : undefined;
        turn['startedAt'] = performance.now() - pressed;
        turn['moves'] = Object.fromEntries(all.map((a) => [(a.effect as KeyframeEffect).pseudoElement, (a as CSSAnimation).animationName]));
        const cube = all.filter((a) => (a as CSSAnimation).animationName.startsWith('cube-'));
        const meta = ['offset', 'computedOffset', 'easing', 'composite'];
        turn['properties'] = [...new Set(cube.flatMap((a) => (a.effect as KeyframeEffect).getKeyframes()).flatMap((k) => Object.keys(k)))].filter((k) => !meta.includes(k));
        const area = document.querySelector('app-shell')!.shadowRoot!.querySelector('app-service-screen')?.shadowRoot!.querySelector('.area');
        turn['face'] = area ? (area.firstElementChild?.localName ?? 'none') : null;
        let last = performance.now();
        const pace = (now: number) => {
          if (open !== turn) return;
          (turn['gaps'] as number[]).push(now - last);
          last = now;
          requestAnimationFrame(pace);
        };
        requestAnimationFrame((now) => ((last = now), requestAnimationFrame(pace)));
      };
      requestAnimationFrame(look);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-cube'] });
  });
  return () => page.evaluate(() => (window as unknown as { turns: Turn[] }).turns.splice(0));
}

test('作業空間を切り替えると、サイコロの面が回って次の画面が正面に来る（AT-048）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const page1 = (color: string, name: string) => ({ '/': `<style>body{margin:0;background:${color};height:100vh}</style><h1>${name}</h1><input id="note">` });
  const sodateai = await FakePartner.start(t, 'sodateai', { pages: page1('rgb(20, 140, 90)', '育てる画面') });
  const tsugimo = await FakePartner.start(t, 'tsugimo', { pages: page1('rgb(200, 90, 30)', '次の画面') });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_FAKE_AI: '1',
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_SODATEAI_URL: sodateai.origin,
    SHISHOAI_TSUGIMO_URL: tsugimo.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const dock = page.getByRole('navigation', { name: '作業空間' });
  await dock.waitFor();
  const go = (name: string) => dock.getByRole('button', { name, exact: true }).click();
  const current = async (name: string) => waitFor(async () => (await dock.locator('[aria-current=page]').textContent()) === name, name);
  // 切り替えの 0.5 秒（NFR-2）は、起動（3秒以内）が落ち着いてから測る。起動直後は GPU の用意が重なって延びることがある
  await page.waitForTimeout(2000);
  const turns = await watchTurns(page);
  const allGaps: number[] = [];
  const oneTurn = async (): Promise<Turn> => {
    let seen: Turn[] = [];
    await waitFor(async () => (seen = [...seen, ...(await turns())]).length > 0, '回り終わった状態');
    assert.equal(seen.length, 1);
    // 切り替えは 0.5 秒以内（NFR-2・NFR-9）
    if (JUDGE_SPEED) assert.ok(seen[0]!.endedAt <= 500, `切り替えに ${Math.round(seen[0]!.endedAt)}ms かかりました（上限 500ms）`);
    t.diagnostic(`回り始め ${Math.round(seen[0]!.startedAt)}ms・回り終わり ${Math.round(seen[0]!.endedAt)}ms`);
    allGaps.push(...seen[0]!.gaps);
    return seen[0]!;
  };
  const shows = async (origins: string[]) => waitFor(async () => JSON.stringify(await shownServices(app)) === JSON.stringify(origins), `出ている画面 ${origins.join()}`);

  await t.test('面は左右に回り、動かすのは transform だけ。下の切替は面から外れて動かない', async () => {
    await go('今日');
    const back = await oneTurn();
    assert.equal(back.direction, 'prev');
    assert.equal(back.moves['::view-transition-old(root)'], 'cube-prev-out');
    assert.equal(back.moves['::view-transition-new(root)'], 'cube-prev-in');
    assert.deepEqual(back.properties, ['transform']);
    assert.ok(Object.keys(back.moves).some((name) => name.includes('(dock)')), '切替は別の絵になる');
    await go('SHISHOAI');
    assert.equal((await oneTurn()).direction, 'next');
    await current('SHISHOAI');
  });

  await t.test('SODATEAI・TSUGIMO もその画面ごと回り、止まったら本物を出す', async () => {
    await go('SODATEAI');
    // はじめてのときは、まだ写しが無いのでサービスの名前の面で回す
    assert.equal((await oneTurn()).face, 'div');
    await shows([sodateai.origin]);
    await go('TSUGIMO');
    await oneTurn();
    await shows([tsugimo.origin]);
    await go('SODATEAI');
    const again = await oneTurn();
    assert.equal(again.direction, 'prev');
    assert.equal(again.face, 'canvas', '2回目からは前に出した画面の写し');
    await shows([sodateai.origin]);
    await go('SHISHOAI');
    await oneTurn();
    await shows([]);
  });

  await t.test('⌘／Ctrl＋1〜3 で移れる。サービスの画面の中で押しても効く', async () => {
    await page.keyboard.press('Control+2');
    await oneTurn();
    await shows([sodateai.origin]);
    /** サービスの画面の入力欄にいるときに押す */
    const press = (origin: string, key: string) =>
      app.evaluate(
        async ({ webContents }, [from, code]) => {
          const view = webContents.getAllWebContents().find((w) => w.getURL().startsWith(from!))!;
          view.focus();
          await view.executeJavaScript("document.getElementById('note').focus()", true);
          view.sendInputEvent({ type: 'keyDown', keyCode: code!, modifiers: ['control'] });
          view.sendInputEvent({ type: 'keyUp', keyCode: code!, modifiers: ['control'] });
        },
        [origin, key],
      );
    await press(sodateai.origin, '3');
    await shows([tsugimo.origin]);
    await press(tsugimo.origin, '1');
    await shows([]);
    await current('SHISHOAI');
    let seen = 0;
    await waitFor(async () => (seen += (await turns()).length) === 2, 'キーでも2回とも回った状態');
    // 数字だけ・押したままの組み合わせ違いでは移らない
    await page.keyboard.press('2');
    await page.keyboard.press('Control+Shift+2');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await current('SHISHOAI');
  });

  await t.test('続けて押しても、最後に押した所で止まる', async () => {
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+3');
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Control+3');
    await shows([tsugimo.origin]);
    await current('TSUGIMO');
    await go('SHISHOAI');
    await current('SHISHOAI');
    await shows([]);
    await waitFor(async () => (await page.locator('html').getAttribute('data-cube')) === null, '回り終わった状態');
    await turns();
  });

  await t.test('回っている間も AI の作業は続き、書きかけが残る', async () => {
    const folder = join(root, '教室サイト');
    mkdirSync(folder);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    await page.getByRole('button', { name: 'プロジェクトを作る', exact: true }).click();
    await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByRole('button', { name: '作る', exact: true }).click();
    const box = page.getByRole('textbox', { name: '次に頼むこと' });
    const long = `${'長い依頼です。'.repeat(200)}おしまい`;
    await box.fill(long);
    await page.getByRole('button', { name: '送る' }).click();
    const running = page.locator('app-shell .top b').first();
    await waitFor(async () => (await running.textContent()) === '1', '進行中 1件');
    await box.fill('書きかけの文');
    await go('SODATEAI');
    await oneTurn();
    assert.equal(await running.textContent(), '1', '回り終わっても作業中');
    await waitFor(async () => (await running.textContent()) === '0', '離れている間に終わった状態');
    await go('SHISHOAI');
    await oneTurn();
    await page.getByText(`「${long}」を受け取りました`).waitFor();
    assert.equal(await box.inputValue(), '書きかけの文');
  });

  await t.test('回っている間も毎秒60コマを保つ（NFR-9）', () => {
    const sorted = [...allGaps].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    t.diagnostic(`回っている間のコマ ${sorted.length}、間隔の中央 ${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)}ms、95% ${p95.toFixed(1)}ms、最大 ${sorted.at(-1)!.toFixed(1)}ms`);
    // 見方は today.test.ts と同じ：95% が2コマ分に届かないこと
    if (JUDGE_SPEED) assert.ok(p95 < 33, `95% の間隔が ${p95}ms`);
  });

  await t.test('確認の窓が出ている間は、キーで移らない', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await page.getByRole('button', { name: /^使い方/ }).click();
    await page.getByRole('checkbox', { name: 'TSUGIMO' }).uncheck();
    await page.getByRole('button', { name: '保存する' }).click();
    await page.getByText('TSUGIMOを外します').waitFor();
    await page.keyboard.press('Control+2');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.getByText('TSUGIMOを外します').waitFor();
    assert.deepEqual(await shownServices(app), []);
    await page.getByRole('button', { name: '外す', exact: true }).click();
    // 外した使い方へは、キーでも移らない
    await page.keyboard.press('Control+3');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(await shownServices(app), []);
    await go('SHISHOAI');
    await turns();
  });

  await t.test('始まりが大きく遅れたら、回さずに次の画面を出す（NFR-2）', async () => {
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = ((update: () => Promise<void>) => {
        document.startViewTransition = start as typeof document.startViewTransition;
        return start(async () => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          await update();
        });
      }) as typeof document.startViewTransition;
    });
    await go('今日');
    let seen: Turn[] = [];
    await waitFor(async () => (seen = [...seen, ...(await turns())]).length > 0, '切り替わった状態');
    assert.deepEqual([seen[0]!.moves, seen[0]!.gaps], [{}, []], '回っていない');
    await current('今日');
    await go('SHISHOAI');
    await oneTurn();
  });

  await t.test('動きを減らす設定では、回さずに切り替える', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await go('SODATEAI');
    await shows([sodateai.origin]);
    await go('今日');
    await shows([]);
    await current('今日');
    assert.deepEqual(await turns(), []);
  });
  assert.deepEqual(errors, []);
});

test('起動してから初めて「今日」を開くときも、大きく止まらない（NFR-2・NFR-9、AT-048）', async (t) => {
  // GPU の部品の組み立ては保存先に残るので、毎回まっさらな保存先で見る。OS の都合で1回だけ止まることもあるので、3回の中央の値で決める
  const stops: number[] = [];
  for (let round = 1; round <= 3; round++) {
    const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
    const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data') });
    try {
      // 手が空いたときの用意（today-warm.ts）が終わり、下書きを残していないこと
      await page.waitForTimeout(2500);
      assert.equal(await page.locator('app-today-sketch').count(), 0);
      const measuring = page.evaluate(
        () =>
          new Promise<number[]>((resolve) => {
            let pressed = 0;
            window.addEventListener('pointerup', () => (pressed = performance.now()), { capture: true, once: true });
            const gaps: number[] = [];
            let last = performance.now();
            const step = (now: number) => {
              if (pressed) gaps.push(now - last);
              last = now;
              if (pressed && now - pressed > 1000) resolve(gaps);
              else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }),
      );
      await page.getByRole('navigation', { name: '作業空間' }).getByRole('button', { name: '今日', exact: true }).click();
      const longest = Math.max(...(await measuring));
      t.diagnostic(`${round}回目：いちばん長い止まり ${longest.toFixed(0)}ms`);
      stops.push(longest);
      assert.deepEqual(errors, []);
    } finally {
      await app.close().catch(() => {});
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
  const middle = stops.sort((a, b) => a - b)[1]!;
  // 用意をしていなかったときの中央の値は 142〜191ms（docs/release-ga.md）
  if (JUDGE_SPEED) assert.ok(middle <= 75, `${middle.toFixed(0)}ms 止まりました（3回の中央、上限 75ms）`);
});
