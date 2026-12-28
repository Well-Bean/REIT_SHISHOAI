/**
 * 目的から始まる初回体験（SC-01、FR-59、D-69、AT-088〜092）を、本物の Electron で始めから終わりまで通す。
 * AI はテスト用（ネットも利用枠も使わない）。作るファイルは一時の「ドキュメント」の中だけ
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { launch, screenshot } from '../support/electron.ts';
import { CODEX_ENV, installCodex } from '../support/fake-cli.ts';

function place(t: TestContext) {
  // 画面に出る場所と比べるので、短い名前（RUNNER~1）ではなく本当の名前にそろえる
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shishoai-e2e-')));
  const open: ElectronApplication[] = [];
  // Windows では、アプリが閉じ終わるまでファイルを消せない
  t.after(async () => {
    for (const app of open) await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  /** 起動する。閉じるのは後片づけに任せてよい */
  const start = async (env: Record<string, string>) => {
    const one = await launch(['.'], env, { firstRun: 'ask' });
    open.push(one.app);
    return one;
  };
  const documents = join(root, 'ドキュメント');
  return { start, root, documents, home: join(documents, 'SHISHOAI'), env: { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_DOCUMENTS: documents } };
}
/** 画面を写す。窓の枠が動いて、見出しやボタンがずれていないことも確かめる */
async function shot(page: Page, name: string): Promise<void> {
  assert.deepEqual(await page.evaluate(() => [document.scrollingElement?.scrollTop, document.querySelector('app-shell')?.getBoundingClientRect().top]), [0, 0], `${name}：窓の枠が動いた`);
  await screenshot(page, name);
}
const review = 'できたものを確かめてください';
const goalBox = (page: Page) => page.getByRole('textbox', { name: 'やりたいこと' });
const requestBox = (page: Page) => page.getByRole('textbox', { name: 'AI に送る依頼（自由に直せます）' });
/** 目的を選んで書き、依頼の確認まで進む */
async function toRequest(page: Page, goal: string, kind: string | RegExp = /自由に相談する/): Promise<void> {
  await page.getByRole('radio', { name: kind }).check();
  await goalBox(page).fill(goal);
  await button(page, '次へ').click();
  await title(page, 'この内容で頼みます');
}
/** 影の中まで含めた、画面に見えている文字 */
const shownText = (page: Page) =>
  page.locator('app-first-run-screen').evaluate((host) => {
    const read = (node: Node): string => (node instanceof HTMLStyleElement ? '' : node.nodeType === Node.TEXT_NODE ? (node.textContent ?? '') : [...((node as Element).shadowRoot ?? node).childNodes].map(read).join(' '));
    return read(host);
  });
/** いま文字の位置がある見出し */
const focused = (page: Page) => page.evaluate(() => {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el?.tagName === 'H1' ? (el.textContent ?? '').trim() : (el?.tagName ?? '');
});
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const title = (page: Page, name: string) => page.getByRole('heading', { name }).waitFor();
/**
 * 1つの画面で、目立つ主ボタンは1つだけ。
 * ボタンを探すのと数えるのを、画面の中で一度に行う（分かれていると、あいだに描き直されたとき、消えたボタンまで数える）
 */
const primaries = (page: Page) =>
  page.locator('app-first-run-screen').evaluate((host) => [...host.shadowRoot!.querySelectorAll('.foot ui-button')].filter((b) => (b as unknown as { model: { look?: string } }).model.look === 'primary').length);

test('AT-088・089・091 目的 → 依頼の確認 → 許可 → できたものを開く・写す・直す → 使う、まで通す', async (t) => {
  const { start, documents, home, env, root } = place(t);
  const { app, page, errors } = await start(env);
  // ファイルを OS で開く所は Runtime から別のプログラムを動かすので、ここでは見えない（tests/acceptance と実機で確かめる）
  await app.evaluate(({ clipboard }) => {
    const seen: { copied: string[] } = { copied: [] };
    (globalThis as { seen?: typeof seen }).seen = seen;
    clipboard.writeText = (async (text: string) => void seen.copied.push(text)) as typeof clipboard.writeText;
  });

  await title(page, '今日、何を手伝ってほしいですか？');
  // 普段使いだけの配布では、ほかのサービスの名前も専門の言葉も出さない（AT-058）
  const first = await shownText(page);
  assert.match(first, /お知らせ、お客様への返信/);
  assert.doesNotMatch(first, /SODATEAI|TSUGIMO|リポジトリ|Git|ターミナル|プロンプト|トークン/);
  assert.equal(await button(page, '次へ').getAttribute('aria-disabled'), 'true');
  await goalBox(page).fill('体験会のお知らせを作りたい');
  // 種類を選ぶまでは進めない（どんな依頼になるかが決まらない）
  assert.equal(await button(page, '次へ').getAttribute('aria-disabled'), 'true');
  await page.getByRole('radio', { name: /お知らせ/ }).check();
  assert.equal(await primaries(page), 1);
  await shot(page, 'purpose-1');
  await button(page, '次へ').click();

  await title(page, 'この内容で頼みます');
  const box = requestBox(page);
  assert.match(await box.inputValue(), /体験会のお知らせを作りたい/);
  await page.getByText(join(home, '体験会のお知らせを作りたい')).waitFor();
  assert.equal(await primaries(page), 1);
  await shot(page, 'purpose-2-request');
  // 押すまでは何も作らない
  assert.equal(existsSync(documents), false);

  // 直した依頼は、戻って見直しても、資料を足しても残る
  await box.fill('書いて お知らせ.txt こんにちは');
  await button(page, '書き直す').click();
  await title(page, '今日、何を手伝ってほしいですか？');
  await button(page, '次へ').click();
  assert.equal(await box.inputValue(), '書いて お知らせ.txt こんにちは');
  // 目的を変えたら、どちらで進めるかを聞く。黙って捨てたり、古い依頼を送ったりしない
  await button(page, '書き直す').click();
  await goalBox(page).fill('別のこと');
  await button(page, '次へ').click();
  await page.getByText('から「別のこと」に変わりました').waitFor();
  await shot(page, 'purpose-1b-changed');
  // 前の依頼に戻すと、やりたいことも前のものに戻る（フォルダの名前と食い違わない）
  await button(page, '前に直した依頼を使う').click();
  assert.equal(await box.inputValue(), '書いて お知らせ.txt こんにちは');
  await page.getByText(join(home, '体験会のお知らせを作りたい')).waitFor();
  // 2回続けて押しても1つだけ（AT-090）
  await button(page, 'この内容で始める').dblclick();
  await title(page, 'AI が作業しています');
  await page.getByText('AI が許可を待っています。内容を見て決めてください。').waitFor();
  await page.getByRole('heading', { name: 'このファイルを作ってよいですか' }).waitFor();
  await shot(page, 'purpose-3-approval');
  assert.deepEqual(readdirSync(home), ['体験会のお知らせを作りたい']);
  await button(page, '許可する').click();

  await title(page, review);
  await page.getByRole('heading', { name: 'できた文章（お知らせ.txt）' }).waitFor();
  assert.equal(await primaries(page), 1);
  await shot(page, 'purpose-4-review');
  // できた文章そのものを画面で読めて、写せる。AI の返事とは別
  await page.getByText('こんにちは', { exact: true }).waitFor();
  await button(page, 'お知らせ.txtを開く').click();
  await button(page, 'この文章をコピーする').click();
  await page.getByText(/コピーしました/).waitFor();
  type Seen = { seen: { copied: string[] } };
  const seen = await app.evaluate(() => (globalThis as unknown as Seen).seen);
  assert.equal(seen.copied[0], 'こんにちは');
  await button(page, 'AI の返事をコピーする').click();
  await page.getByText(/コピーしました/).last().waitFor();
  assert.match((await app.evaluate(() => (globalThis as unknown as Seen).seen)).copied[1]!, /変更しました/);

  // 直しを頼む。返事を書いているあいだは「AI に送る」が次の1手
  const reply = page.getByRole('textbox', { name: '質問の答え・直してほしいこと' });
  await reply.fill('書いて お知らせ.html <h1>こんにちは</h1>');
  assert.equal(await primaries(page), 1);
  await button(page, 'AI に送る').click();
  await button(page, '許可する').click();
  await title(page, review);
  await button(page, 'お知らせ.htmlのページを見る').waitFor();
  assert.equal(await reply.inputValue(), '');
  await shot(page, 'purpose-5-revised');
  await button(page, 'この内容で使う').click();
  await title(page, 'はじめの作業が終わりました');
  await shot(page, 'purpose-6-done');
  await button(page, '作ったものの会話に戻る').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).waitFor();
  // 作ったものは残っている
  assert.equal(readFileSync(join(home, '体験会のお知らせを作りたい', 'お知らせ.txt'), 'utf8'), 'こんにちは');
  assert.equal(existsSync(join(root, 'data')), true);
  assert.deepEqual(errors, []);
});

test('AT-091・092 途中で止めた・閉じた・失敗したあとも、書いた内容から続けられ、勝手に送り直さない', async (t) => {
  const { start, home, env } = place(t);
  const open = () => start(env);
  const close = (app: ElectronApplication) => app.close().catch(() => {});
  let { app, page, errors } = await open();
  t.after(() => close(app));
  await page.getByRole('radio', { name: /自由に相談する/ }).check();
  await goalBox(page).fill('見積の案内文');
  // 目的を書いただけで、待たずに閉じる
  await goalBox(page).blur();
  await close(app);
  ({ app, page, errors } = await open());
  await title(page, '今日、何を手伝ってほしいですか？');
  assert.equal(await page.getByRole('textbox', { name: 'やりたいこと' }).inputValue(), '見積の案内文');
  await button(page, '次へ').click();
  await requestBox(page).fill('長い処理');
  await button(page, 'この内容で始める').click();
  await title(page, 'AI が作業しています');
  await page.getByText('続けています。').first().waitFor();
  // 作業の途中で閉じる
  await close(app);
  ({ app, page, errors } = await open());
  await title(page, '作業が途中で止まりました');
  await shot(page, 'purpose-7-stopped');
  const retry = page.getByRole('textbox', { name: 'もう一度送る依頼（自由に直せます）' });
  assert.equal(await retry.inputValue(), '長い処理');
  await page.waitForTimeout(1000);
  await title(page, '作業が途中で止まりました');
  // 本人が押したときだけ送る。失敗したら理由と、書いた依頼が残る
  await retry.fill('落ちて');
  await button(page, 'もう一度頼む').click();
  await page.locator('app-first-run-screen p.error').waitFor();
  await title(page, '作業が途中で止まりました');
  assert.equal(await retry.inputValue(), '落ちて');
  await shot(page, 'purpose-8-failed');
  // 直して頼むと、AI の返事だけの段になる
  await retry.fill('こんにちは');
  await button(page, 'もう一度頼む').click();
  await title(page, 'AI からの返事です');
  // 段が変わると、読み上げとキーボードの位置も新しい見出しへ移る
  assert.equal(await focused(page), 'AI からの返事です');
  assert.equal(await primaries(page), 1);
  await shot(page, 'purpose-9-answer');
  // 返事を書きかけて閉じても残る
  const reply = page.getByRole('textbox', { name: '質問の答え・直してほしいこと' });
  await reply.fill('日付は5日です');
  await reply.blur();
  await close(app);
  ({ app, page, errors } = await open());
  await title(page, 'AI からの返事です');
  assert.equal(await page.getByRole('textbox', { name: '質問の答え・直してほしいこと' }).inputValue(), '日付は5日です');
  // ファイルが無いときは「使う」と言わず、ここで終える
  await page.getByRole('textbox', { name: '質問の答え・直してほしいこと' }).fill('');
  await button(page, 'ここで終える').click();
  await title(page, 'ここまでで終えました');
  await button(page, '会話に戻る').waitFor();
  assert.deepEqual(readdirSync(home), ['見積の案内文']);
  assert.deepEqual(errors, []);
});

test('AT-090・092 場所の失敗は理由を出して目的を残し、場所を変えると始められる。「あとで」の後はいつもの画面', async (t) => {
  const { start, root, documents, env } = place(t);
  writeFileSync(documents, 'フォルダではない');
  const other = join(root, '別の場所');
  mkdirSync(other);
  const { app, page, errors } = await start(env);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, other);
  await toRequest(page, '案内文');
  await button(page, 'この内容で始める').click();
  await page.locator('app-first-run-screen p.error').waitFor();
  await shot(page, 'purpose-10-place-error');
  await title(page, 'この内容で頼みます');
  // 赤い知らせのすぐ横から変えられる
  await button(page, '場所を変える').last().click();
  await page.getByText(join(other, '案内文')).waitFor();
  await button(page, 'この内容で始める').click();
  await title(page, 'AI からの返事です');
  assert.deepEqual(readdirSync(other), ['案内文']);
  assert.deepEqual(errors, []);
});

test('AT-092 「あとで」で閉じると、次の起動でも出ない。プロジェクトを作る画面から、やりたいことの画面に戻れる', async (t) => {
  const { start, env } = place(t);
  const one = await start(env);
  await button(one.page, 'あとで').click();
  await one.page.getByText('最初のプロジェクトを作りましょう').waitFor();
  await one.app.close();
  const { app, page, errors } = await start(env);
  await page.getByText('最初のプロジェクトを作りましょう').waitFor();
  await button(page, 'プロジェクトを作る').click();
  await button(page, 'やりたいことから始める').click();
  await title(page, '今日、何を手伝ってほしいですか？');
  assert.deepEqual(errors, []);
});

test('AT-089 AI がまだなら、書いた内容を残したまま、費用 → つなぐ → 使える1つの AI で始める、と進む', async (t) => {
  const { start, root, documents, env } = place(t);
  const state = join(root, 'state.json');
  const set = (value: object) => writeFileSync(state, JSON.stringify(value));
  set({ loggedIn: false });
  installCodex(join(root, 'bin'));
  const { SHISHOAI_FAKE_AI: _, ...real } = env;
  const { app, page, errors } = await start({ ...real, SHISHOAI_CLI_DIR: join(root, 'bin'), SHISHOAI_FAKE_STATE: state, ...CODEX_ENV });
  await page.getByText(/SHISHOAI は無料です。.*料金は別です/).waitFor();
  await toRequest(page, '案内文を作りたい');
  const box = requestBox(page);
  await box.fill('こんにちは');
  await shot(page, 'purpose-11-no-ai');
  // つなぐ前は、始めるボタンの代わりに、つなぐボタンだけを出す
  assert.equal(await button(page, 'この内容で始める').count(), 0);
  await button(page, 'AI をつないで始める').click();
  await page.getByText(/料金は AI の提供元へのお支払い/).waitFor();
  // 入れていない Claude Code ではなく、近いほう（Codex のサインイン）を次の1手にする
  await page.getByRole('status').filter({ hasText: 'Codexにサインインすると使えます' }).waitFor();
  await shot(page, 'purpose-12-connect');
  set({ loggedIn: true });
  await button(page, 'Codex を確認する').click();
  await button(page, 'この AI で始める').click();
  await title(page, 'この内容で頼みます');
  assert.equal(await box.inputValue(), 'こんにちは');
  assert.equal(existsSync(documents), false);
  await button(page, 'この内容で始める').click();
  await title(page, 'AI からの返事です');
  assert.deepEqual(errors, []);
});

test('AT-090・091 許可を断ると、そう書いて、ほかのやり方を頼める。止めると依頼が残る。資料は20件まで', async (t) => {
  const { start, root, home, env } = place(t);
  const { app, page, errors } = await start(env);
  const files = Array.from({ length: 21 }, (_, i) => join(root, `資料${i}.txt`));
  for (const file of files) writeFileSync(file, 'x');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, files);
  await toRequest(page, '案内文');
  await button(page, '資料を選ぶ').click();
  await page.getByText('資料は20件までです。選び直してください').waitFor();
  await requestBox(page).fill('書いて 案内.txt あ');
  await button(page, 'この内容で始める').click();
  await button(page, '断る').click();
  await title(page, '断ったので、ファイルは作っていません');
  await shot(page, 'purpose-13-denied');
  assert.equal(existsSync(join(home, '案内文', '案内.txt')), false);
  await page.getByRole('textbox', { name: '質問の答え・直してほしいこと' }).fill('長い処理');
  await button(page, 'AI に送る').click();
  await title(page, 'AI が作業しています');
  await button(page, '止める').click();
  await title(page, '作業が途中で止まりました');
  assert.equal(await page.getByRole('textbox', { name: 'もう一度送る依頼（自由に直せます）' }).inputValue(), '長い処理');
  // 案内だけを閉じても、会話は残る
  await button(page, '案内を閉じる').click();
  await page.getByRole('textbox', { name: '次に頼むこと' }).waitFor();
  await page.getByText('案内を閉じました').waitFor();
  assert.deepEqual(errors, []);
});

test('AT-092 途中で今日の画面を開くと「今日はここまで」ではなく、続きへ戻る入口を出す', async (t) => {
  const { start, env } = place(t);
  const { app, page, errors } = await start(env);
  await toRequest(page, '案内文');
  await requestBox(page).fill('こんにちは');
  await button(page, 'この内容で始める').click();
  await title(page, 'AI からの返事です');
  await button(page, 'くわしい画面で見る').click();
  await button(page, '今日').click();
  await page.locator('app-today-screen').getByRole('button', { name: '続きを開く' }).waitFor();
  assert.equal(await page.getByText('今日はここまで').count(), 0);
  await shot(page, 'purpose-14-today');
  await page.locator('app-today-screen').getByRole('button', { name: '続きを開く' }).click();
  await title(page, 'AI からの返事です');
  assert.deepEqual(errors, []);
});

/** テスト用の AI が2つある状態で始め、案内.txt を1つ作るところまで進める */
async function madeOne(t: TestContext, extra: Record<string, string> = {}) {
  const made = place(t);
  const one = await made.start({ ...made.env, ...extra });
  t.after(() => one.app.close().catch(() => {}));
  await toRequest(one.page, '案内文');
  await requestBox(one.page).fill('書いて 案内.txt まえ');
  await button(one.page, 'この内容で始める').click();
  await button(one.page, '許可する').click();
  await title(one.page, review);
  return { ...made, ...one, reply: one.page.getByRole('textbox', { name: '質問の答え・直してほしいこと' }) };
}

test('AT-091 直しを断る・別の名前で直す・返事だけ、のどれでも、いま見るべきものが先に出る', async (t) => {
  const { app, page, errors, reply } = await madeOne(t);
  // 欄が画面の外でも、押すと書く所へ移る
  await button(page, '直しを頼む').click();
  await page.keyboard.type('書いて 案内.txt あと');
  assert.equal(await reply.inputValue(), '書いて 案内.txt あと');
  await button(page, 'AI に送る').click();
  await page.getByRole('heading', { name: '変えてよいですか' }).waitFor();
  await button(page, '断る').click();
  await title(page, '直しは断ったので、前のままです');
  assert.equal(await primaries(page), 1);
  await shot(page, 'purpose-15-kept');
  // 直しが別の名前でできたら、そちらを先に見せる
  await reply.fill('書いて 案内_修正版.txt なおした文');
  await button(page, 'AI に送る').click();
  await button(page, '許可する').click();
  await title(page, review);
  await page.getByRole('heading', { name: 'できた文章（案内_修正版.txt）' }).waitFor();
  await page.getByText('なおした文', { exact: true }).waitFor();
  await shot(page, 'purpose-16-latest');
  await button(page, '案内.txtの中身を見る').click();
  await page.getByRole('heading', { name: 'できた文章（案内.txt）' }).waitFor();
  // 返事だけなら、返事と書く欄を先に見せる。できたものも残す
  await reply.fill('こんにちは');
  await button(page, 'AI に送る').click();
  await title(page, 'AI からの返事です');
  await page.getByRole('heading', { name: '案内_修正版.txt' }).or(page.getByText('案内_修正版.txt', { exact: true })).first().waitFor();
  await shot(page, 'purpose-17-answer-kept');
  // 途中で止めて「ここまでの内容で使う」でも、できたものへの入口が残る
  await reply.fill('長い処理');
  await button(page, 'AI に送る').click();
  await button(page, '止める').click();
  await title(page, '作業が途中で止まりました');
  await page.getByText('案内_修正版.txt', { exact: true }).waitFor();
  await shot(page, 'purpose-18-stopped-files');
  await button(page, 'ここまでの内容で使う').click();
  await title(page, 'はじめの作業が終わりました');
  await button(page, 'フォルダを開く').waitFor();
  await page.getByRole('heading', { name: 'できた文章（案内_修正版.txt）' }).waitFor();
  await button(page, 'この文章をコピーする').waitFor();
  await shot(page, 'purpose-19-done');
  void app;
  assert.deepEqual(errors, []);
});

test('AT-092 止まったあと別の AI で続けても、書いた文と、前にできたものが残る', async (t) => {
  const { page, errors, reply } = await madeOne(t, { SHISHOAI_FAKE_AI: '2' });
  await reply.fill('長い処理');
  await button(page, 'AI に送る').click();
  await button(page, '止める').click();
  await title(page, '作業が途中で止まりました');
  const retry = page.getByRole('textbox', { name: 'もう一度送る依頼（自由に直せます）' });
  await retry.fill('続きをお願いします');
  await page.locator('app-first-run-screen .foot').getByRole('button', { name: /で続ける$/ }).click();
  await title(page, 'AI からの返事です');
  await page.getByText('案内.txt', { exact: true }).waitFor();
  await shot(page, 'purpose-20-handed');
  await button(page, 'この内容で使う').click();
  await title(page, 'はじめの作業が終わりました');
  assert.deepEqual(errors, []);
});

test('AT-092 書き始めたあとにサービスが開いても、使い方の選択を割り込ませず、続きから出す', async (t) => {
  const { start, env } = place(t);
  const one = await start(env);
  await toRequest(one.page, '案内文');
  await one.app.close();
  const { app, page, errors } = await start({ ...env, SHISHOAI_OPEN_SERVICES: 'sodateai', SHISHOAI_ENTRY: 'unknown' });
  await title(page, 'この内容で頼みます');
  assert.deepEqual(errors, []);
});

test('AT-089 AI が1つも入っていなければ、契約に合うほうを本人が選び、料金と入れ方の公式ページを開き分けられる', async (t) => {
  const { start, root, env } = place(t);
  mkdirSync(join(root, 'bin'));
  const { SHISHOAI_FAKE_AI: _, ...real } = env;
  const { app, page, errors } = await start({ ...real, SHISHOAI_CLI_DIR: join(root, 'bin') });
  await app.evaluate(({ shell }) => {
    const urls: string[] = [];
    (globalThis as { urls?: string[] }).urls = urls;
    shell.openExternal = async (url: string) => void urls.push(url);
  });
  await toRequest(page, '案内文');
  await page.getByText('まだ何も送りません。AI をつないだら、この画面に戻ります。').waitFor();
  await button(page, 'AI をつないで始める').click();
  await page.getByText(/ふだんお使いの AI に合うほう/).waitFor();
  await shot(page, 'purpose-21-none');
  await button(page, 'Codex の料金と申し込みを見る').click();
  await button(page, 'Claude Code の料金と申し込みを見る').click();
  const urls = () => app.evaluate(() => (globalThis as { urls?: string[] }).urls ?? []);
  for (let i = 0; i < 50 && (await urls()).length < 2; i++) await page.waitForTimeout(100);
  assert.deepEqual(await urls(), ['https://chatgpt.com/pricing/', 'https://claude.com/pricing']);
  assert.deepEqual(errors, []);
});
