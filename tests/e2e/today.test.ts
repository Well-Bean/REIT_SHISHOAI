/** 今日の段取り（SC-15、AT-041・042・049・063 の画面の分） */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';

test('許可待ちが手前に出て、押すとその会話に入り、片づけて戻ると印が押される', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  const start = () => launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1' });
  let { app, page, errors } = await start();
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const stage = () => page.getByRole('region', { name: '今日の段取り' });

  // プロジェクトが無いうちは、普段の画面から始まる
  await button('プロジェクトを作る').waitFor();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('書いて a.txt 1');
  await button('送る').click();
  // 許可の画面には、どのキャラでも一言を出さない（AT-063）
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '許可する' }).waitFor();
  assert.equal(await dialog.getByText('ししょー').count(), 0);
  await page.keyboard.press('Escape');

  await button('今日').click();
  await stage().getByText('テスト用の AIが許可を待っています').waitFor();
  await stage().getByText('門の灯りは、あと1つ').waitFor();
  // 一言には名前と「AI」の印を付ける（AIR-10）
  await stage().getByText('ししょー').first().waitFor();
  await stage().getByText('AI', { exact: true }).first().waitFor();
  await page.waitForTimeout(500); // 上がりきるのを待つ
  await screenshot(page, 'today-approval');
  // キーボードだけで選べる
  await stage().getByRole('button', { name: '許可を見る' }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: '許可する' }).click();
  await page.getByText('変更しました。').waitFor();

  await button('今日').click();
  await stage().getByText(/1個前進/).waitFor();
  await screenshot(page, 'today-stamp');
  assert.deepEqual(errors, []);

  // 2回目からは今日の段取りで始まる。最初の1枚は画面が開いてから1.5秒以内（NFR）
  await app.close();
  const launched = Date.now();
  ({ app, page, errors } = await start());
  await stage().getByText('今日はここまで。1つ片づきました').waitFor();
  const shown = await page.evaluate(() => performance.now());
  t.diagnostic(`起動から ${Date.now() - launched}ms、画面が開いてから ${Math.round(shown)}ms で今日の段取りが出た`);
  assert.ok(shown < 1500, `画面が開いてから ${shown}ms`);

  // 動きを減らす設定では平面の表示
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // 設定の変化は少し遅れて届く
  await page.locator('section[aria-label="今日の段取り"][data-flat="true"]').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: '次に頼むこと' }).waitFor();
  assert.deepEqual(errors, []);
});

test('何も片づけていない0件の日は、片づいたとは言わずに行き先を1つ出す（AT-101）。SUNRISE では灯りが一直線になる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, 'メモ');
  mkdirSync(folder);
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const stage = page.getByRole('region', { name: '今日の段取り' });
  await page.getByRole('button', { name: '今日', exact: true }).click();
  await stage.getByText('今日の予定は、いまはありません').waitFor();
  const arch = await stage.getByRole('list', { name: '門の灯り' }).getAttribute('class');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: /見た目/ }).click();
  await page.getByRole('radio', { name: /SUNRISE/ }).check();
  await page.getByRole('button', { name: '今日', exact: true }).click();
  const line = await stage.getByRole('list', { name: '門の灯り' }).getAttribute('class');
  assert.notEqual(arch, line);
  await screenshot(page, 'today-empty-sunrise');
  await stage.getByRole('button', { name: '普段の画面へ' }).click();
  await page.getByRole('button', { name: 'プロジェクトを作る' }).waitFor();
  assert.deepEqual(errors, []);
});

test('手前の1枚が上がる間も、毎秒60コマを保つ（位置・大きさ・透明度だけを動かす）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const folder = join(root, '教室サイト');
  mkdirSync(folder);
  const { app, page, errors } = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button('プロジェクトを作る').click();
  await page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button('次へ').click();
  await button('フォルダを選ぶ').click();
  await button('次へ').click();
  await button('作る').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).fill('書いて a.txt 1');
  await button('送る').click();
  await page.getByRole('dialog').getByRole('button', { name: '許可する' }).waitFor();
  await page.keyboard.press('Escape');

  // 面が回り終わってから、手前の1枚が上がりきるまで（上がる動きは 0.9 秒）の、描いた間隔を測る。回っている間は workspace-switch.test.ts で測る
  const measuring = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const times: number[] = [];
        let turned = false;
        const step = (time: number) => {
          const turning = document.documentElement.hasAttribute('data-cube');
          turned ||= turning;
          if (!turned || turning) return void requestAnimationFrame(step);
          times.push(time);
          if (time - times[0]! < 500) requestAnimationFrame(step);
          else resolve(times.slice(1).map((x, i) => x - times[i]!));
        };
        requestAnimationFrame(step);
      }),
  );
  await button('今日').click();
  const gaps = await measuring;
  const sorted = [...gaps].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  t.diagnostic(`コマ数 ${gaps.length + 1}、間隔の中央 ${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)}ms、95% ${p95.toFixed(1)}ms、最大 ${sorted.at(-1)!.toFixed(1)}ms`);
  // 1コマ 16.7ms。測る側の揺れを見込んで、95% が 2コマ分に届かないこと。
  // GPU の無い CI の仮想機械では描く速さそのものが出ないので、数字を残すだけにする（実機で確かめる）
  if (!process.env['CI']) assert.ok(p95 < 33, `95% の間隔が ${p95}ms`);
  // 動かすのは transform と opacity だけ
  const animated = await page.evaluate(() => {
    const sheets: CSSStyleSheet[] = [...document.styleSheets];
    const walk = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll('*')) {
        if (!el.shadowRoot) continue;
        sheets.push(...el.shadowRoot.adoptedStyleSheets, ...el.shadowRoot.styleSheets);
        walk(el.shadowRoot);
      }
    };
    walk(document);
    const css = sheets;
    return css.flatMap((sheet) => [...sheet.cssRules]).filter((r) => r instanceof CSSKeyframesRule).flatMap((r) => [...(r as CSSKeyframesRule).cssRules].map((k) => (k as CSSKeyframeRule).style.cssText));
  });
  assert.ok(animated.length > 0, '上がる動きが見つからない');
  for (const text of animated) for (const prop of text.split(';').map((x) => x.split(':')[0]!.trim()).filter(Boolean)) assert.ok(['transform', 'opacity'].includes(prop), `動かしている: ${prop}`);
  assert.deepEqual(errors, []);
});
