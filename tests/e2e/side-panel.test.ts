/**
 * SODATEAI の横で AI と話す窓の画面（SC-05、FR-61・FR-62、D-71、AT-103〜111 の画面側）。
 * 認証サービスと SODATEAI は偽物、AI はテスト用。右の画面は、橋渡し（版3）の知らせを受けて控えるだけの頁。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch, logout, screenshot } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { seed } from '../support/seed.ts';

const RIGHT = `<h1>工房</h1><script>
  window.news = [];
  shishoaiWorkspace.onShow((n) => news.push(['show', n.screen, n.id]));
  shishoaiWorkspace.onDraftChanged((n) => news.push(['draft', n.draftId, n.version]));
</script>`;

async function right<T>(app: ElectronApplication, origin: string, code: string): Promise<T> {
  return app.evaluate(({ webContents }, [from, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(from!))!.executeJavaScript(js!, true), [origin, code]) as Promise<T>;
}
/** 右の画面が前に出ていれば、その置き場 */
async function bounds(app: ElectronApplication, origin: string): Promise<{ x: number; width: number } | null> {
  return app.evaluate(({ BaseWindow }, from) => {
    const view = BaseWindow.getAllWindows()[0]!.contentView.children.find((c) => c.getVisible() && (c as unknown as { webContents: { getURL(): string } }).webContents.getURL().startsWith(from));
    return view ? view.getBounds() : null;
  }, origin);
}
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${what} になりませんでした`);
}
const resize = (app: ElectronApplication, page: Page, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [width, height]).then(() => until(() => page.evaluate((w) => Math.abs(innerWidth - w) < 40, width), '窓の大きさ'));

test('横で AI と話す窓：開け閉め・幅・モデル・会話・右の画面への知らせ・許可・AI の切り替え・狭い窓', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  seed(root, { threads: 1, events: 2 });
  const auth = await FakeAccount.start(t);
  const sodateai = await FakePartner.start(t, 'sodateai', { started: true, accepts: (token) => auth.appKey(token, 'sodateai'), pages: { '/': RIGHT, '/start': RIGHT } });
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_HOME: join(root, 'home'),
    SHISHOAI_FAKE_AI: '2',
    SHISHOAI_OPEN_SERVICES: 'sodateai',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: sodateai.origin,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  const nextOpened = async (count: number) => {
    await until(() => app.evaluate((_e, n) => ((globalThis as { opened?: string[] }).opened ?? []).length >= n, count), 'ブラウザで開く');
    return app.evaluate((_e, n) => (globalThis as { opened?: string[] }).opened![n - 1]!, count);
  };
  await resize(app, page, 1280, 800);
  await logout(page);

  const panel = page.locator('app-side-panel');
  const open = page.getByRole('button', { name: 'AI と一緒に', exact: true });
  const box = panel.getByRole('textbox');
  const send = async (text: string) => {
    await box.fill(text);
    await panel.getByRole('button', { name: '送る', exact: true }).click();
  };
  const workspace = async () => {
    await page.getByRole('button', { name: 'SODATEAI', exact: true }).click();
    await until(async () => (await bounds(app, sodateai.origin)) !== null, '右の画面');
  };

  await t.test('閉じて始まる。ログイン前はログインだけを出す', async () => {
    await workspace();
    await open.waitFor();
    assert.equal(await panel.count(), 0);
    const full = (await bounds(app, sodateai.origin))!;
    await open.click();
    await panel.getByText('ログインすると、ここで AI と一緒に作れます').waitFor();
    await until(async () => (await bounds(app, sodateai.origin))!.width < full.width - 380, '右の画面が狭くなった');
    await panel.getByRole('button', { name: 'SODATEAI にログイン' }).click();
    assert.equal(await auth.browse(await nextOpened(1)), 200);
    await panel.getByText('何を作りたいですか？').waitFor();
  });

  await t.test('つないでいなくても話せる。つなぐ前は案内を出す', async () => {
    await page.getByRole('button', { name: '設定', exact: true }).click();
    await workspace();
    await box.waitFor();
    if (await panel.getByText(/つなぐと、話した内容が右の画面に出ます/).count()) await panel.getByRole('button', { name: 'つなぐ', exact: true }).click();
    await panel.getByText(/つなぐと、話した内容/).waitFor({ state: 'detached' });
  });

  await t.test('例は欄に入るだけ。モデルは窓の中で選び、AI ごとに覚える', async () => {
    await panel.getByRole('button', { name: '持っているスキルを組み合わせて、新しいスキルを作りたい' }).click();
    assert.equal(await box.inputValue(), '持っているスキルを組み合わせて、新しいスキルを作りたい');
    assert.equal(sodateai.coDrafts.writes.length, 0);
    await panel.getByRole('button', { name: 'モデル：AI の既定' }).click();
    await screenshot(page, 'side-panel-model');
    await panel.getByLabel('モデル', { exact: true }).selectOption('model-b');
    await panel.getByRole('button', { name: 'モデル：model-b' }).waitFor();
    await panel.getByLabel('モデル', { exact: true }).focus();
    await page.keyboard.press('Escape');
    await panel.getByLabel('モデル', { exact: true }).waitFor({ state: 'detached' });
  });

  await t.test('話すと右の画面に知らせが届き、会話には1行だけ出る', async () => {
    await send('組み合わせて 予習つき講座づくり');
    await panel.getByText(/案を右の画面に書きました/).waitFor();
    const wrote = panel.getByRole('button', { name: '右の画面に書きました：スキルの組み合わせ' });
    assert.equal(await wrote.count(), 1);
    assert.equal(await box.inputValue(), '');
    const id = sodateai.coDrafts.drafts[0]!.id;
    await until(async () => (await right<unknown[][]>(app, sodateai.origin, 'news')).some((n) => n[0] === 'draft' && n[1] === id && n[2] === 2), '書いた知らせ');
    await right(app, sodateai.origin, 'news.length = 0');
    await wrote.click();
    await until(async () => JSON.stringify(await right(app, sodateai.origin, 'news')) === JSON.stringify([['show', 'alchemy', id]]), '開く知らせ');
    const text = await panel.evaluate((host) => {
      const all = (n: Node): string => (n instanceof Element && n.shadowRoot ? all(n.shadowRoot) : n.nodeName === 'STYLE' ? '' : n.nodeType === 3 ? n.nodeValue! : [...n.childNodes].map(all).join(' '));
      return all(host);
    });
    assert.match(text, /右の画面に書きました/);
    for (const hidden of [id, 'start_draft', 'edit_draft', 'version', 'ERR-']) assert.equal(text.includes(hidden), false, hidden);
    await screenshot(page, 'side-panel-talk');
    // 本人が右で直した
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.focus());
    assert.equal(await right(app, sodateai.origin, `shishoaiWorkspace.draftSaved(${JSON.stringify(id)}, 3)`), true);
    await panel.getByText('右で直した内容は、AI も見ています').waitFor();
  });

  await t.test('AT-114 右に出ているものと、それに合わせて頼めることを出す。押すと欄に入るだけ', async () => {
    const tell = (sight: object) => right<boolean>(app, sodateai.origin, `shishoaiWorkspace.tellScreen(${JSON.stringify({ filled: [], ...sight })})`);
    assert.equal(await tell({ screen: 'SC-05', id: null, step: 'answer', item: 'who', at: 1, total: 5 }), true);
    await panel.getByText('質問に答えて作る 1 / 5').waitFor();
    await screenshot(page, 'side-panel-sight');
    await panel.getByRole('button', { name: 'ここには何を書けばいい？' }).click();
    assert.equal(await box.inputValue(), 'ここには何を書けばいい？');
    await box.fill('');
    assert.equal(await tell({ screen: 'SC-14', step: 'compose' }), true);
    await panel.getByRole('button', { name: '何を合わせるとよいか、案を出して' }).waitFor();
    for (const bad of [{ screen: 'SC-05', step: '本人の文' }, { screen: 'x' }]) assert.equal(await tell(bad), false);
    assert.equal(await tell({ screen: 'SC-04' }), true);
    await panel.getByText('ホーム', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '何を合わせるとよいか、案を出して' }).count(), 0);
  });

  await t.test('AT-115〜118 右の「迷ったら…」で AI がすぐ聞き、押すだけで答えられる。質問が変わると AI から話しかける', async () => {
    const tell = (sight: object) => right<boolean>(app, sodateai.origin, `shishoaiWorkspace.tellScreen(${JSON.stringify({ filled: [], ...sight })})`);
    const ask = () => right<boolean>(app, sodateai.origin, `shishoaiWorkspace.openAiPanel('quest_answers')`);
    const question = (item: string, at: number, more = {}) => tell({ screen: 'SC-05', step: 'answer', item, at, total: 3, ...more });
    const hello = panel.getByText('迷ったら、一緒に考えましょう。', { exact: true });
    const idle = () => panel.getByRole('button', { name: '送る', exact: true }).waitFor();
    await idle();
    const from = await hello.count();
    await question('aim', 1);
    await until(async () => (await hello.count()) === from + 1, '質問が変わって話しかける');
    await idle();
    assert.equal(await panel.getByText(/右に新しい質問が出た/).count(), 0, 'きっかけの文は出さない');
    // 同じ所では、もう話しかけない。書きかけているあいだも話しかけない
    await question('aim', 1, { filled: ['aim'] });
    await box.fill('書きかけ');
    await question('facts', 2);
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(await hello.count(), from + 1);

    await app.evaluate(({ BrowserWindow, webContents }, origin) => {
      BrowserWindow.getAllWindows()[0]!.focus();
      webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin))!.focus();
    }, sodateai.origin);
    assert.equal(await ask(), true);
    const answer = panel.getByRole('button', { name: 'はじめての人', exact: true });
    await answer.waitFor();
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.isFocused()), true, 'キーの行き先も窓へ');
    await idle();
    assert.equal(await box.inputValue(), '書きかけ');
    await screenshot(page, 'side-panel-ask');
    await answer.click();
    await panel.getByText(/「はじめての人」を受け取りました/).waitFor();
    assert.equal(await answer.getAttribute('aria-disabled'), 'true');
    assert.equal(await box.inputValue(), '書きかけ', '書きかけは残る');
    await idle();

    // 右のボタンの合図でも動く。同じ合図は1度だけ。形の違う合図は捨てる
    const asks = panel.getByRole('group', { name: 'だれに見せますか？' });
    const count = await asks.count();
    assert.equal(await question('facts', 2, { cue: 'another', n: 1 }), true);
    await until(async () => (await asks.count()) === count + 1, '別の案を聞く');
    await question('facts', 2, { cue: 'another', n: 1, filled: ['aim'] });
    for (const bad of [{ cue: '本人の文', n: 1 }, { cue: 'short' }, { n: 2 }]) assert.equal(await question('facts', 2, bad), false);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await asks.count(), count + 1);
    await box.fill('');
    await tell({ screen: 'SC-18' });
  });

  await t.test('AT-114 右の画面の「コピー」が効く。読み取り・ほかの許可・中の枠からのコピーは断る', async () => {
    const before = await app.evaluate(({ clipboard }) => clipboard.readText());
    await app.evaluate(({ BrowserWindow, webContents }, from) => {
      BrowserWindow.getAllWindows()[0]!.focus();
      webContents.getAllWebContents().find((w) => w.getURL().startsWith(from))!.focus();
    }, sodateai.origin);
    try {
      const tryIt = (code: string) => right<string>(app, sodateai.origin, `${code}.then(() => 'ok', (e) => e.name)`);
      assert.equal(await tryIt(`navigator.clipboard.writeText('頼み方の文')`), 'ok');
      assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '頼み方の文');
      assert.equal(await tryIt('navigator.clipboard.readText()'), 'NotAllowedError');
      assert.equal(await right(app, sodateai.origin, 'Notification.permission'), 'denied');
      const inner = `new Promise((done, fail) => { const f = document.createElement('iframe'); f.allow = 'clipboard-write'; f.src = '/start'; f.onload = () => { f.contentWindow.focus(); f.contentWindow.navigator.clipboard.writeText('枠').then(done, fail); }; document.body.append(f); })`;
      assert.equal(await tryIt(inner), 'NotAllowedError');
    } finally {
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before);
    }
  });

  await t.test('AT-112 送った瞬間から返事が終わるまで、AI がしていることと時間を出す', async () => {
    await box.fill('長い処理');
    // 上を読んでいるところから送っても、進み具合が見える所へ戻る
    await panel.locator('app-conversation .list').evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      el.scrollTop = 0;
    });
    // 押してから、送った文と進み具合が画面に出るまで（同じページの時計で測る）
    const ms = await page.evaluate(async () => {
      const host = document.querySelector('app-shell') ?? document.body;
      const all = (root: ParentNode): Element[] => [...root.querySelectorAll('*')].flatMap((e) => [e, ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
      const inside = () => [host, ...all(host.shadowRoot ?? host)];
      const send = inside().find((e) => e.tagName === 'BUTTON' && e.textContent?.trim() === '送る') as HTMLButtonElement;
      const started = performance.now();
      send.click();
      while (!inside().some((e) => e.tagName === 'APP-PANEL-PROGRESS')) {
        if (performance.now() - started > 3000) return Infinity;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return performance.now() - started;
    });
    assert.ok(ms < 200, `進み具合が出るまで ${ms}ms`);
    const progress = panel.locator('app-panel-progress');
    await progress.getByText('返事を書いています').waitFor();
    const gap = () => panel.locator('app-conversation .list').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await progress.getByText(/^[2-9]秒$/).waitFor();
    await screenshot(page, 'side-panel-progress');
    assert.ok((await gap()) < 40, '進み具合が見えている');
    // 本人が上へ動かしたら、返事が伸びても動かさない
    await panel.locator('app-conversation .list').hover();
    await page.mouse.wheel(0, -200);
    await new Promise((r) => setTimeout(r, 400));
    assert.ok((await gap()) > 100, '上を読んでいる間は動かさない');
    await panel.getByRole('button', { name: '止める', exact: true }).click();
    await progress.waitFor({ state: 'detached' });
    assert.equal(await panel.getByText('長い処理', { exact: true }).count(), 1);
  });

  await t.test('長い知らせが、右の画面の後ろに隠れない。消えたら右の画面は元の高さに戻る', async () => {
    const top = async () => ((await bounds(app, sodateai.origin)) as { y: number } | null)?.y ?? -1;
    const before = await top();
    await page.evaluate(() => (document.querySelector('app-shell') as unknown as { model: { store: { notify(text: string): void } } }).model.store.notify('スキルを組み合わせて次の講座の予習を作る案を書いています。'.repeat(5)));
    const bottom = await until(async () => (await top()) > before, '右の画面が下がる').then(() => page.locator('ui-toast dialog').evaluate((d) => d.getBoundingClientRect().bottom));
    assert.ok(bottom <= (await top()), `知らせの下 ${bottom}、右の画面の上 ${await top()}`);
    await screenshot(page, 'side-panel-notice');
    await until(async () => (await top()) === before, '右の画面が元の高さ');
    // 見ているかは、画面ではなく窓に聞く（右の画面を触っている間、こちらの画面のフォーカスは外れる）
    const watching = () => page.evaluate(() => (window as unknown as { shishoai: { watching(): Promise<boolean> } }).shishoai.watching());
    for (const focused of [true, false]) {
      await app.evaluate(({ BrowserWindow }, on) => void (BrowserWindow.getAllWindows()[0]!.isFocused = () => on), focused);
      assert.equal(await watching(), focused);
    }
    await app.evaluate(({ BrowserWindow }) => void Reflect.deleteProperty(BrowserWindow.getAllWindows()[0]!, 'isFocused'));
  });
  await t.test('許可は窓の中で聞き、右の画面を隠さない', async () => {
    await send('実行 echo 1');
    const card = panel.getByRole('alertdialog');
    await card.waitFor();
    assert.equal(await page.locator('app-approval-dialog').count(), 0);
    assert.notEqual(await bounds(app, sodateai.origin), null);
    await screenshot(page, 'side-panel-approval');
    await card.getByRole('button', { name: '断る', exact: true }).click();
    await panel.getByText('実行しませんでした。').waitFor();
    await card.waitFor({ state: 'detached' });
  });

  await t.test('返事の途中は AI とモデルを変えられない。閉じても AI は続き、開き直すと続きが見える', async () => {
    await send('長い処理');
    await panel.getByRole('button', { name: '止める', exact: true }).waitFor();
    assert.equal(await panel.locator('.choose ui-button button').first().getAttribute('aria-disabled'), 'true');
    await panel.getByRole('button', { name: '閉じる', exact: true }).click();
    await panel.waitFor({ state: 'detached' });
    await until(() => open.evaluate((el) => el === (el.getRootNode() as ShadowRoot).activeElement), '「AI と話す」にフォーカス');
    await open.click();
    await panel.getByRole('button', { name: '止める', exact: true }).click();
    await panel.getByRole('button', { name: '送る', exact: true }).waitFor();
  });

  await t.test('幅は矢印キーで動き、覚える。狭い窓では右の画面と入れ替える', async () => {
    const grip = page.getByRole('separator', { name: '窓の幅' });
    assert.equal(await grip.getAttribute('aria-valuenow'), '390');
    await grip.focus();
    await page.keyboard.press('ArrowRight');
    await until(async () => (await grip.getAttribute('aria-valuenow')) === '410', '幅 410');
    await until(async () => Math.round((await panel.boundingBox())!.width) === 410, '見た目の幅');
    // 拡大表示などで狭くなったとき（ふだんの窓の下限は 1024px）
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setMinimumSize(600, 400));
    await resize(app, page, 860, 700);
    await panel.getByRole('button', { name: '画面に戻る' }).waitFor();
    assert.equal(await bounds(app, sodateai.origin), null);
    await screenshot(page, 'side-panel-narrow');
    await panel.getByRole('button', { name: '画面に戻る' }).click();
    await until(async () => (await bounds(app, sodateai.origin)) !== null, '右の画面に戻る');
  });
  await t.test('AI を替えると、窓の会話を引き継いで新しい会話になる。普段の会話は変わらない', async () => {
    await resize(app, page, 1280, 800);
    await open.click();
    await panel.getByRole('button', { name: 'テスト用の AI', exact: true }).click();
    await panel.getByText('テスト用の AI 2', { exact: true }).click();
    await panel.getByRole('button', { name: 'テスト用の AI 2', exact: true }).waitFor();
    await panel.getByText(/との会話の続きです/).waitFor();
    await panel.getByRole('button', { name: 'モデル：AI の既定' }).waitFor();
  });
  assert.deepEqual(errors, []);
  await logout(page);
});
