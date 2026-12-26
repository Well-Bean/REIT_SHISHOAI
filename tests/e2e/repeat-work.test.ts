/** 二度目の仕事を前回から始める（D-70、FR-60）の画面の分：AT-096 送る前の文、AT-097 前回の依頼、AT-098 会話のリンク、AT-101 この仕事は終わり */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { FakePartner } from '../support/fake-partner.ts';

type App = Awaited<ReturnType<typeof launch>>;

function setUp(t: TestContext, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  let now: App | null = null;
  t.after(async () => {
    await now?.app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const start = async (more: Record<string, string> = {}): Promise<App> => (now = await launch(['.'], { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', ...env, ...more }));
  return { root, start };
}
const button = ({ page }: App, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const box = ({ page }: App) => page.getByRole('textbox', { name: '次に頼むこと', exact: true });

/** フォルダの名前がそのままプロジェクトの名前になる */
async function newProject(a: App, folder: string, open: () => Promise<void> = () => button(a, 'プロジェクトを作る').click()): Promise<void> {
  mkdirSync(folder);
  await a.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await open();
  await a.page.getByRole('radio', { name: /空のプロジェクト/ }).check();
  await button(a, '次へ').click();
  await button(a, 'フォルダを選ぶ').click();
  await button(a, '次へ').click();
  await button(a, '作る').click();
  await box(a).waitFor();
}
async function send(a: App, text: string): Promise<void> {
  await box(a).fill(text);
  await button(a, '送る').click();
}
const list = ({ page }: App) => page.getByRole('navigation', { name: 'プロジェクトと会話' });

test('AT-096 送る前の文は会話ごとに分かれ、ほかのプロジェクトの欄に出ず、開き直しても残る', async (t) => {
  const { root, start } = setUp(t);
  let a = await start();
  await newProject(a, join(root, 'A社'));
  await send(a, 'やあ');
  await a.page.getByText(/テスト用の返事です/).waitFor();
  await box(a).fill('A社だけの続き');
  await newProject(a, join(root, 'B社'), () => button(a, '＋ プロジェクトを作る').click());
  assert.equal(await box(a).inputValue(), '', 'A 社の文が B 社の欄に出ない');
  await box(a).fill('B社の新しい依頼');
  // 会話を行き来すると、それぞれの文が戻る
  await a.page.getByText('やあ', { exact: true }).first().click();
  await a.page.waitForFunction(() => document.title !== '');
  await assertBox(a, 'A社だけの続き');
  await button(a, '＋ 新しい会話').click();
  await assertBox(a, '');
  await a.page.waitForTimeout(500);
  assert.deepEqual(a.errors, []);
  await a.app.close();

  a = await start();
  await button(a, 'SHISHOAI').click();
  await a.page.getByText('やあ', { exact: true }).first().click();
  await assertBox(a, 'A社だけの続き');
  await a.page.getByText('B社', { exact: true }).first().click();
  await assertBox(a, 'B社の新しい依頼');
  // 送ると無くなる
  await button(a, '送る').click();
  await a.page.getByText(/テスト用の返事です/).waitFor();
  await assertBox(a, '');
  await a.page.waitForTimeout(500);
  await a.app.close();
  a = await start();
  await button(a, 'SHISHOAI').click();
  await a.page.getByText('B社', { exact: true }).first().click();
  await assertBox(a, '');
  assert.deepEqual(a.errors, []);
});
async function assertBox(a: App, text: string): Promise<void> {
  for (let i = 0; i < 50 && (await box(a).inputValue()) !== text; i++) await a.page.waitForTimeout(100);
  assert.equal(await box(a).inputValue(), text);
}

test('AT-097・101 前回の依頼をもとに頼む：本人が送るまで会話は増えない。前回のファイルは選んだものだけ。終わった仕事は今日から外せる', async (t) => {
  const { root, start } = setUp(t);
  let a = await start();
  const folder = join(root, '教室');
  await newProject(a, folder);
  await send(a, '書いて 案内.md 12月のお知らせ');
  await button(a, '許可する').click();
  await a.page.getByText('変更しました。').waitFor();
  assert.ok(existsSync(join(folder, '案内.md')));

  await button(a, 'これをもとに頼む').click();
  await assertBox(a, '書いて 案内.md 12月のお知らせ');
  await a.page.getByText(/変わるところ（日付・金額・相手など）を直してから送ってください/).waitFor();
  await screenshot(a.page, 'reuse');
  assert.equal(await list(a).getByText('書いて 案内.md 12月のお知らせ').count(), 1, '送るまで会話は増えない');
  await button(a, '案内.md').click();
  await assertBox(a, '書いて 案内.md 12月のお知らせ\n\n参考にする前回のファイル：案内.md');
  assert.equal(await button(a, '案内.md').count(), 0, '選んだものは候補から外れる');
  // 消すと案内も消え、新しい会話には前回の依頼が並ぶ
  await box(a).fill('');
  await a.page.getByText('前回の依頼をもとに頼む').waitFor();
  await screenshot(a.page, 'reuse-recent');
  await button(a, '書いて 案内.md 12月のお知らせ').last().click();
  await assertBox(a, '書いて 案内.md 12月のお知らせ');
  await send(a, '1月のお知らせを作って');
  await a.page.getByText(/テスト用の返事です/).waitFor();
  assert.equal(await list(a).getByText('書いて 案内.md 12月のお知らせ').count(), 1, '元の会話は残る');

  // 会話の「その他」から終わりにし、取り消せる
  await button(a, 'その他').click();
  await a.page.getByRole('menuitem', { name: 'この仕事は終わり' }).click();
  await a.page.getByText('この仕事を終わりにしました').waitFor();
  await button(a, 'その他').click();
  await a.page.getByRole('menuitem', { name: '「終わり」を取り消す' }).click();
  await a.page.getByText('「終わり」を取り消しました').waitFor();
  assert.deepEqual(a.errors, []);
  await a.app.close();

  // 翌日：今日の「前回の続き」から、開かずに外せる
  a = await start({ SHISHOAI_NOW_OFFSET_DAYS: '1' });
  const stage = a.page.getByRole('region', { name: '今日の段取り' });
  for (let n = 2; n > 0; n--) {
    await stage.getByText('前回の続き').first().waitFor();
    if (n === 2) await screenshot(a.page, 'today-close');
    const title = await stage.locator('.front > span').textContent();
    await stage.getByRole('button', { name: 'この仕事は終わり' }).click();
    await a.page.waitForFunction((old) => !JSON.stringify([...document.querySelectorAll('app-shell')].map((s) => s.shadowRoot?.querySelector('app-today-screen')?.shadowRoot?.querySelector('.front > span')?.textContent)).includes(old!), title);
  }
  await stage.getByText('今日の予定は、いまはありません').waitFor();
  assert.equal(await stage.getByText('片づい').count(), 0, '片づけていない日に「片づいた」と言わない');
  await screenshot(a.page, 'today-none');
  assert.deepEqual(a.errors, []);
});

test('AT-098 会話に出たサービスのリンクは、押したときだけその作業空間で開く。似せたアドレスにはボタンを出さない', async (t) => {
  const sodateai = await FakePartner.start(t, 'sodateai', { pages: { '/quests/01': '<h1>課題</h1>' } });
  const { root, start } = setUp(t, { SHISHOAI_OPEN_SERVICES: 'sodateai', SHISHOAI_SODATEAI_URL: sodateai.origin, SHISHOAI_ENTRY: 'unknown' });
  const a = await start();
  // 普段使いと SODATEAI を選ぶ（SC-14）
  await a.page.getByRole('checkbox', { name: /SODATEAI/ }).check();
  await button(a, 'この使い方ではじめる').click();
  await button(a, 'あとで').click();
  await newProject(a, join(root, '教室'));
  await send(a, `次の課題は ${sodateai.origin}/quests/01 と http://127.0.0.1:9/quests/02 です`);
  await a.page.getByText(/テスト用の返事です/).waitFor();
  await button(a, 'SODATEAI で開く').waitFor();
  assert.equal(await button(a, /で開く/).count(), 1);
  await screenshot(a.page, 'conversation-link');
  assert.equal(sodateai.requests.some((r) => r.path === '/quests/01'), false, '押すまで移らない');
  await button(a, 'SODATEAI で開く').click();
  for (let i = 0; i < 50 && !sodateai.requests.some((r) => r.path === '/quests/01'); i++) await a.page.waitForTimeout(100);
  assert.ok(sodateai.requests.some((r) => r.path === '/quests/01'));
  // 殻も、決めたオリジンでなければ開かない
  const refused = await a.page.evaluate(() => (window as unknown as { shishoai: { openServiceUrl(url: string): Promise<boolean> } }).shishoai.openServiceUrl('http://127.0.0.1:9/quests/02'));
  assert.equal(refused, false);
  assert.deepEqual(a.errors, []);
});
