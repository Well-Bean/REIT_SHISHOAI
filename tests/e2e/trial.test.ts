/**
 * 体験と契約への導線（FR-18〜20、SC-06、AT-018）。TSUGIMO の専用モードで、帯の出し方を確かめる。
 * 認証サービスとサービスは偽物。ブラウザの代わりに、殻が開こうとした場所を試験が見る。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { launch, screenshot, logout } from '../support/electron.ts';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';

test('ログインの前は無料の始め方、体験中は残りと「体験を続ける」「プランを見る」、契約して戻ると帯が消える（AT-018）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of ['sodateai', 'tsugimo'] as const) {
    partners[id] = await FakePartner.start(t, id, { started: false, accepts: (token) => auth.appKey(token, id) });
  }
  const { app, page, errors } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    SHISHOAI_PHASE_1B: '1',
    SHISHOAI_ENTRY: 'tsugimo',
    SHISHOAI_ACCOUNT_URL: auth.origin,
    SHISHOAI_SODATEAI_URL: partners.sodateai.origin,
    SHISHOAI_TSUGIMO_URL: partners.tsugimo.origin,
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
    for (let i = 0; i < 100; i++) {
      const list = await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
      if (list.length >= count) return list[count - 1]!;
      await new Promise((r) => setTimeout(r, 100));
    }
    return assert.fail('ブラウザで開こうとしませんでした');
  };

  await t.test('ログインの前は、無料の始め方を出す（FR-18）', async () => {
    await page.getByText('TSUGIMOは、はじめての方は無料で試せます').waitFor();
    // 契約中の人にも、AI の契約が別だと知らない人にも分かるように書く
    await page.getByText(/ご契約中の方も.*ご自分の AI/).waitFor();
    await page.getByRole('button', { name: 'ログインして始める' }).click();
    const login = await nextOpened(1);
    assert.equal(new URL(login).origin, auth.origin);
    // ログインしても、始める前は帯を出さない（始め方はサービスの画面が出す）
    assert.equal(await auth.browse(login), 200);
    await page.getByText('はじめての方は無料で試せます').waitFor({ state: 'detached' });
  });

  await t.test('体験中は、サービスが返した残りの数を出し、「体験を続ける」はそのサービスの画面、「プランを見る」は契約の画面を開く（FR-20、AT-094）', async () => {
    partners.tsugimo.state.started = true;
    partners.tsugimo.state.trial = { questsLeft: 1, hasResult: false };
    // サービスの Web で体験を始めて、窓に戻ってきたとき
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('無料の体験：あと1つ始められます').waitFor();
    // 始められる分を使い切ったときは、そう伝える（成果はまだ）
    partners.tsugimo.state.trial = { questsLeft: 0, hasResult: false };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('無料で始められる分は使い切りました').waitFor();
    partners.tsugimo.state.trial = { questsLeft: 1, hasResult: false };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('無料の体験：あと1つ始められます').waitFor();
    await screenshot(page, 'trial-1-remaining');
    const before = (await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])).length;
    // 体験を続けるは、作業空間のサービスの最初の画面。契約のページは開かない
    const visits = () => partners.tsugimo.requests.filter((r) => r.path === '/').length;
    const seen = visits();
    await page.getByRole('button', { name: '体験を続ける' }).click();
    for (let i = 0; i < 100 && visits() === seen; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(visits() > seen);
    assert.equal((await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])).length, before);
    await page.getByRole('button', { name: 'プランを見る' }).click();
    assert.equal(await nextOpened(before + 1), `${partners.tsugimo.origin}/desktop/checkout`);
    await page.getByText('ブラウザでプランの画面を開きました').waitFor();
  });

  await t.test('AT-094・AT-095 目標がまだ無ければ「目標を決める」、成果があれば「作ったものを見る」が主で、どちらも契約の画面を開かない', async () => {
    const opened = async () => (await app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])).length;
    const visits = (path: string) => partners.tsugimo.requests.filter((r) => r.path.split('?')[0] === path).length;
    const looks = (name: string) => page.locator('ui-button').evaluateAll((all, label) => all.map((b) => (b as unknown as { model: { label: string; look?: string } }).model).find((m) => m.label === label)?.look, name);
    const before = await opened();
    partners.tsugimo.state.trial = { hasResult: false, goalCreated: false };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('片づけたい仕事を1つ決めましょう').waitFor();
    const home = visits('/');
    await page.getByRole('button', { name: '目標を決める' }).click();
    for (let i = 0; i < 100 && visits('/') === home; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(visits('/') > home);
    partners.tsugimo.state.trial = { hasResult: true, goalCreated: true };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: '作ったものを見る' }).waitFor();
    assert.deepEqual([await looks('作ったものを見る'), await looks('プランを見る')], ['primary', 'plain']);
    await screenshot(page, 'trial-2-result');
    await page.getByRole('button', { name: '作ったものを見る' }).click();
    for (let i = 0; i < 100 && visits('/desktop/results') === 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(visits('/desktop/results') > 0);
    assert.equal(await opened(), before);
    partners.tsugimo.state.trial = { questsLeft: 1, hasResult: false };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('無料の体験：あと1つ始められます').waitFor();
  });

  await t.test('契約して窓に戻ると、状態を確かめ直して帯を消す', async () => {
    partners.tsugimo.state.paid = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('無料の体験：あと1つ始められます').waitFor({ state: 'detached' });
  });

  await t.test('H-R03：解約済み・停止中・支払いの確かめ中・事業者なし・確かめられない・つながらないを、帯で見分ける', async () => {
    const state = partners.tsugimo.state;
    const show = async (patch: Partial<typeof state>, text: string) => {
      Object.assign(state, patch);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.getByText(text).waitFor();
    };
    await show({ plan: 'canceled', paid: false }, 'TSUGIMOの有料プランは終わっています');
    await page.getByRole('button', { name: 'プランを見る' }).waitFor();
    await show({ plan: 'active', paid: false }, 'TSUGIMOの事業者がいま使えない状態です');
    assert.equal(await page.getByRole('button', { name: 'プランを見る' }).count(), 0, '停止中は申し込みを勧めない');
    await show({ plan: 'past_due', paid: false }, 'TSUGIMOのお支払いを確かめられていません');
    await show({ plan: null, paid: false, started: false }, 'TSUGIMOで事業者を作るか、招待を受けると始められます');
    await show({ plan: 'trialing', paid: false, started: true }, 'TSUGIMOのご利用の状態を確かめられませんでした');
    // つながらないときは、前に確かめた状態だと分かるように出し、申し込みの案内は出さない
    await show({ plan: 'canceled', paid: false }, 'TSUGIMOの有料プランは終わっています');
    state.failNext = 100;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText(/TSUGIMOにいまつながりません。.*に確かめた状態です/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'プランを見る' }).count(), 0);
    await screenshot(page, 'trial-contract-stale');
    state.failNext = 0;
    Object.assign(state, { plan: 'active', paid: true });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('TSUGIMOにいまつながりません').waitFor({ state: 'detached' });
  });

  await logout(page);
  assert.deepEqual(errors, []);
});
