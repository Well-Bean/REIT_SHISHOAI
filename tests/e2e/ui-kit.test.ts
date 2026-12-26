/** UI の基本クラスの共通テスト。本物の Chromium（Electron）で動かす。 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { build } from 'esbuild';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch } from '../support/electron.ts';
import type { Kit } from '../support/ui-kit-page.ts';

declare const kit: Kit;
let app: ElectronApplication;
let page: Page;

before(async () => {
  ({ app, page } = await launch(['tests/support/blank-window.cjs']));
  const bundle = await build({ entryPoints: ['tests/support/ui-kit-page.ts'], bundle: true, write: false, format: 'iife', target: 'es2024' });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});
after(() => app.close());
beforeEach(() => page.evaluate(() => document.body.replaceChildren()));

test('描画：HTML は文字として出し、危ない要素・属性・URL は作れない', async () => {
  const result = await page.evaluate(() => {
    const { h, patch } = kit;
    const box = document.body.appendChild(document.createElement('div'));
    patch(box, h('p', null, '<img src=x onerror=alert(1)>'));
    const bad = [
      () => h('script'),
      () => h('p', { props: { innerHTML: 'x' } }),
      () => h('p', { attrs: { onclick: 'x' } }),
      () => h('a', { attrs: { href: 'javascript:alert(1)' } }),
      () => h('img', { attrs: { src: '//evil.example/a.png' } }),
    ];
    const thrown = bad.map((make) => {
      try {
        make();
        return false;
      } catch {
        return true;
      }
    });
    return { text: box.textContent, images: box.querySelectorAll('img').length, thrown };
  });
  assert.deepEqual(result, { text: '<img src=x onerror=alert(1)>', images: 0, thrown: [true, true, true, true, true] });
});

test('描画：並べ替えても同じ要素を使い、フォーカスを失わない', async () => {
  const result = await page.evaluate(() => {
    const { h, patch } = kit;
    const box = document.body.appendChild(document.createElement('div'));
    const draw = (keys: string[]) => patch(box, keys.map((key) => h('input', { key, attrs: { id: key } })));
    draw(['a', 'b', 'c']);
    const b = document.getElementById('b')!;
    b.focus();
    draw(['b', 'c', 'a']);
    const moved = [...box.children].map((e) => e.id).join('');
    draw(['c', 'b', 'x']);
    return { moved, last: [...box.children].map((e) => e.id).join(''), same: document.getElementById('b') === b, focused: document.activeElement === b };
  });
  assert.deepEqual(result, { moved: 'bca', last: 'cbx', same: true, focused: true });
});

test('UiElement：変更をまとめて1回で描き、外すと購読も外れる', async () => {
  const result = await page.evaluate(async () => {
    const probe = new kit.Probe();
    document.body.append(probe);
    probe.model = { a: 1, b: 1 };
    probe.model = { a: 2 };
    await Promise.resolve();
    probe.model = { a: 2, b: 0 };
    await Promise.resolve();
    document.body.click();
    probe.remove();
    document.body.click();
    return { text: probe.shadowRoot!.textContent, renders: probe.renders, clicks: probe.clicks };
  });
  assert.deepEqual(result, { text: '2,0', renders: 2, clicks: 1 });
});

for (const tag of ['Button', 'TextField', 'Checkbox', 'Choice', 'Select'] as const) {
  test(`UiControl（${tag}）：名前があり、44px 以上で、無効・処理中は操作が届かない`, async () => {
    await page.evaluate((name) => {
      const el = new kit[name]();
      el.model = { label: '名前', ...((name === 'Choice' || name === 'Select') && { options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }) };
      const log: string[] = [];
      for (const type of ['ui-activate', 'ui-change']) el.addEventListener(type, () => log.push(type));
      Object.assign(window, { el, log });
      document.body.append(el);
    }, tag);
    const role = ({ Button: 'button', TextField: 'textbox', Checkbox: 'checkbox', Choice: 'group', Select: 'combobox' } as const)[tag];
    const control = page.getByRole(role, { name: '名前' });
    const use = async () => {
      await page.evaluate(() => (window as unknown as { el: HTMLElement }).el.focus());
      await page.keyboard.press(({ Button: 'Space', TextField: 'Enter', Checkbox: 'Space', Choice: 'ArrowRight', Select: 'b' } as const)[tag]);
      if (tag === 'TextField') await page.keyboard.type('a');
    };
    const count = () => page.evaluate(() => (window as unknown as { log: string[] }).log.length);
    const height = await page.evaluate(() => (window as unknown as { el: HTMLElement }).el.getBoundingClientRect().height);
    assert.ok(height >= 44, `高さ ${height}`);
    assert.equal(await control.count(), 1);
    await use();
    const used = await count();
    assert.ok(used > 0);
    for (const model of [{ disabled: true }, { busy: true }]) {
      await page.evaluate((m) => ((window as unknown as { el: { model: object } }).el.model = { ...(window as unknown as { el: { model: object } }).el.model, disabled: false, busy: false, ...m }), model);
      await use();
      assert.equal(await count(), used, JSON.stringify(model));
    }
  });
}

test('UiOverlay：開くと中にフォーカスが移り、Esc は一番上だけに届き、外すと元に戻る', async () => {
  await page.evaluate(() => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.id = 'opener';
    opener.focus();
    for (const id of ['first', 'second']) {
      const dialog = new kit.Dialog();
      dialog.id = id;
      dialog.addEventListener('ui-dismiss', () => dialog.remove());
      document.body.append(dialog);
    }
  });
  const open = () => page.evaluate(() => [...document.querySelectorAll('test-dialog')].map((e) => e.id));
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'second');
  assert.equal(await page.getByRole('dialog', { name: '確認' }).count(), 2);
  await page.keyboard.press('Escape');
  assert.deepEqual(await open(), ['first']);
  await page.keyboard.press('Escape');
  assert.deepEqual(await open(), []);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener');
});

test('Toast：後ろを暗くせず、重なったボタンも押せる', async () => {
  const result = await page.evaluate(async () => {
    const toast = new kit.Toast();
    toast.model = { text: '知らせ' };
    document.body.append(toast);
    await new Promise((r) => setTimeout(r, 50));
    const dialog = toast.shadowRoot!.querySelector('dialog')!;
    const { left, top, width } = dialog.getBoundingClientRect();
    return { backdrop: getComputedStyle(dialog, '::backdrop').display, shown: width > 0, covers: document.elementFromPoint(left + 10, top + 10) === toast };
  });
  assert.deepEqual(result, { backdrop: 'none', shown: true, covers: false });
});

test('UiCollection：5万行でも見える分だけ作り、キーで選べる', async () => {
  await page.evaluate(() => {
    const rows = new kit.Rows();
    const picked: string[] = [];
    rows.model = { items: Array.from({ length: 50_000 }, (_, i) => `行${i}`), label: '行' };
    rows.addEventListener('ui-select', (e) => picked.push(e.detail));
    Object.assign(window, { rows, picked });
    document.body.append(rows);
  });
  await page.getByRole('listbox', { name: '行' }).focus();
  for (const key of ['ArrowDown', 'ArrowDown', 'Enter', 'End', 'Enter']) await page.keyboard.press(key);
  await page.getByRole('option', { name: '行49999' }).waitFor();
  const result = await page.evaluate(() => {
    const { rows, picked } = window as unknown as { rows: HTMLElement; picked: string[] };
    return { picked, made: rows.shadowRoot!.querySelectorAll('.item').length };
  });
  assert.deepEqual(result.picked, ['行1', '行49999']);
  assert.ok(result.made < 60, `${result.made} 行`);
});

test('Dock：下の中央に置き、いまの場所を aria-current で示し、押すと ui-select を出す', async () => {
  const result = await page.evaluate(async () => {
    const dock = new kit.Dock();
    dock.model = { label: '作業空間', brand: 'RE:IT', items: [{ id: 'today', label: '今日' }, { id: 'work', label: 'SHISHOAI' }], current: 'work' };
    const picked: string[] = [];
    dock.addEventListener('ui-select', (e) => picked.push((e as CustomEvent<string>).detail));
    document.body.append(dock);
    await new Promise((r) => setTimeout(r, 30));
    const nav = dock.shadowRoot!.querySelector('nav')!;
    const buttons = [...nav.querySelectorAll('button')];
    buttons[0]!.click();
    const { left, right, bottom } = nav.getBoundingClientRect();
    return {
      label: nav.getAttribute('aria-label'),
      current: buttons.map((b) => b.getAttribute('aria-current')),
      brand: nav.textContent?.startsWith('RE:IT'),
      picked,
      centered: Math.abs(left + right - innerWidth) < 4,
      atBottom: innerHeight - bottom < 40,
    };
  });
  assert.deepEqual(result, { label: '作業空間', current: [null, 'page'], brand: true, picked: ['today'], centered: true, atBottom: true });
});

test('Menu：開くと最初の項目へ移り、矢印で動き、Enter で選んで閉じ、Esc でボタンに戻る', async () => {
  await page.evaluate(() => {
    const menu = new kit.Menu();
    menu.id = 'menu';
    menu.model = { label: 'その他', items: [{ id: 'a', label: '一つ目' }, { id: 'b', label: '二つ目' }, { id: 'c', label: '三つ目', disabled: true }] };
    (window as unknown as { picked: string[] }).picked = [];
    menu.addEventListener('ui-select', (e) => (window as unknown as { picked: string[] }).picked.push((e as CustomEvent<string>).detail));
    document.body.append(menu);
  });
  const button = page.getByRole('button', { name: 'その他' });
  await button.click();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  await page.getByRole('menuitem', { name: '一つ目' }).waitFor();
  assert.equal(await page.evaluate(() => document.getElementById('menu')!.shadowRoot!.activeElement?.textContent), '一つ目');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => (window as unknown as { picked: string[] }).picked), ['b']);
  assert.equal(await page.getByRole('menuitem').count(), 0);
  await button.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.getElementById('menu')!.shadowRoot!.activeElement?.textContent), '一つ目', '選べない項目は飛ばす');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menuitem').count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById('menu')!.shadowRoot!.activeElement?.getAttribute('aria-haspopup')), 'menu');
  await button.click();
  await page.mouse.click(5, 5);
  assert.equal(await page.getByRole('menuitem').count(), 0, '外を押すと閉じる');
});
