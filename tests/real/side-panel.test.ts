/**
 * TC-D71-12・13（D-71、FR-61・62、SODATEAI AT-181〜187）：横の「AI と話す」窓と、本物の SODATEAI の画面・API・RE:IT アカウントをつないで確かめる。
 * AI は、ふだんはテスト用（利用枠を使わない）。REAL_AI=claude か codex のときだけ本物の AI で、同じ相談を1回する。
 *
 * 実行（毎日の自動テストには入れない）：
 *   1. REIT_SODATEAI で npm run dev:setup と npm run build:app。dev:account・dev:api は止めておく
 *   2. npm run build のあと REIT_SODATEAI_DIR=<場所> SHISHOAI_CHROMIUM=<場所> node --test tests/real/side-panel.test.ts
 * 手元だけの近道は account-keys.test.ts と同じ2つと、作業空間のログイン：
 *   - 戻り先の shishoai:// を OS に登録しないので、見本の会員のセッションを手元の D1 に置き、作業空間の画面に渡す
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium, type ElectronApplication, type Page } from 'playwright-core';
import { ulid } from '#core/ulid';
import { launch } from '../support/electron.ts';
import { ACCOUNT, aimAtLoopback, API, approve, b64url, CHROMIUM, d1, DIST, mailbox, serve, signIn, SODATEAI_DIR as DIR, sql, until } from '../support/real-account.ts';

const REAL = process.env.REAL_AI;
const skip = (!DIR && 'REIT_SODATEAI_DIR が無い') || (!existsSync(CHROMIUM) && `Chromium が無い（${CHROMIUM}）`);

/** 右の画面（本物の SODATEAI）で動かす */
const right = <T>(app: ElectronApplication, code: string) =>
  app.evaluate(({ webContents }, [from, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(from!))!.executeJavaScript(js!, true), [API, code]) as Promise<T>;
/** Flutter の画面の文（読み上げ用の木から） */
const shown = (app: ElectronApplication) =>
  right<string>(app, `(() => { document.querySelector('flt-semantics-placeholder')?.click(); return [...document.querySelectorAll('flt-semantics-host *')].map((e) => (e.getAttribute('aria-label') ?? '') + ' ' + (e.value ?? '') + ' ' + (e.children.length ? '' : e.textContent)).join('\\n'); })()`);
/** 窓全体（左の会話と右の画面）を1枚に撮る */
async function capture(app: ElectronApplication, page: Page, name: string): Promise<void> {
  mkdirSync('test-output', { recursive: true });
  await page.screenshot({ path: `test-output/${name}-window.png` });
  const png = await app.evaluate(async ({ webContents }, from) => {
    const image = await webContents.getAllWebContents().find((w) => w.getURL().startsWith(from))!.capturePage();
    return image.toPNG().toString('base64');
  }, API);
  writeFileSync(`test-output/${name}-right.png`, Buffer.from(png, 'base64'));
}

test('横の窓で話すと、本物の SODATEAI の錬金術の画面がその場で変わり、本人が押すまで何も作られない', { skip, timeout: 600_000 }, async (t) => {
  const log: string[] = [];
  aimAtLoopback(t);
  const mail = await mailbox(t);
  await serve(t, 'account', 8788, { BASE_URL: ACCOUNT, MAIL_URL: mail.origin }, log);
  await serve(t, 'api', 8787, { ACCOUNT_ISSUER: ACCOUNT, ACCOUNT_JWKS_URL: `${ACCOUNT}/.well-known/jwks.json`, ACCESS_TEAM_DOMAIN: 'http://127.0.0.1:8790', ACCESS_AUD: 'dev-admin', MAIL_URL: mail.origin, APP_URL: API }, log);

  const root = mkdtempSync(join(tmpdir(), 'shishoai-real-'));
  const { app, page } = await launch(['.'], {
    SHISHOAI_DATA_DIR: join(root, 'data'),
    // 本物の AI も、鍵や Skills の置き場は一時の場所にする（本人の置き場に書かない）。サインインは CLI 自身が使う
    SHISHOAI_HOME: join(root, 'home'),
    ...(REAL ? {} : { SHISHOAI_FAKE_AI: '2' }),
    SHISHOAI_OPEN_SERVICES: 'sodateai',
    SHISHOAI_ENTRY: 'shishoai',
    SHISHOAI_ACCOUNT_URL: ACCOUNT,
    SHISHOAI_SODATEAI_URL: API,
    SHISHOAI_SKILLS_URL: DIST,
  });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (process.env.SIDE_LOG) console.log(log.join(''));
  });
  await app.evaluate(({ shell, BrowserWindow }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
    BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900);
  });
  const nextOpened = async (count: number) => {
    await until('ブラウザで開く', () => app.evaluate((_e, n) => ((globalThis as { opened?: string[] }).opened ?? []).length >= n, count));
    return app.evaluate((_e, n) => (globalThis as { opened?: string[] }).opened![n - 1]!, count);
  };
  const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const web = await browser.newPage();

  // 1. 窓からログインし、見本の会員をこの人に結びつけて Growth にする
  await page.getByRole('button', { name: 'SODATEAI', exact: true }).click();
  await page.getByRole('button', { name: 'AI と一緒に', exact: true }).click();
  const panel = page.locator('app-side-panel');
  await panel.getByRole('button', { name: 'SODATEAI にログイン' }).click();
  const email = `side-${Date.now()}@example.com`;
  await web.goto(await nextOpened(1));
  await signIn(web, email);
  await panel.getByText('何を作りたいですか？').waitFor();
  const [user] = d1('account', 'account', `SELECT id FROM user WHERE email = ${sql(email)}`);
  const [member] = d1('api', 'sodateai', "SELECT id, account_sub FROM members WHERE display_name = '森田' ORDER BY created_at DESC LIMIT 1");
  assert.ok(user && member, '見本の会員がいる（npm run dev:setup）');
  const id = sql(String(member.id));
  t.after(() => d1('api', 'sodateai', `UPDATE members SET account_sub = ${sql(String(member.account_sub))} WHERE id = ${id}`));
  const session = b64url(randomBytes(32));
  const now = Date.now();
  d1('api', 'sodateai', [
    `UPDATE members SET account_sub = ${sql(String(user.id))} WHERE id = ${id};`,
    `INSERT INTO sessions (id, member_id, token_hash, idle_expires_at, expires_at) VALUES (${sql(ulid())}, ${id}, ${sql(createHash('sha256').update(session).digest('base64url'))}, ${now + 86_400_000}, ${now + 86_400_000});`,
    // 見本の会員に前の試験の作りかけが残っていると、AI が書かずに開くだけで通ってしまう
    `UPDATE co_drafts SET status = 'discarded' WHERE member_id = ${id} AND status = 'open';`,
    "INSERT INTO plans (id, code, name, valid_from, price_jpy) SELECT '01KC0000000000000000000GRW','growth','Growth',0,1980 WHERE NOT EXISTS (SELECT 1 FROM plans WHERE code = 'growth');",
    `INSERT INTO subscriptions (id, member_id, plan_id, status) SELECT ${sql(ulid())}, ${id}, (SELECT id FROM plans WHERE code = 'growth' LIMIT 1), 'active' WHERE NOT EXISTS (SELECT 1 FROM subscriptions WHERE member_id = ${id});`,
  ].join('\n'));
  const count = (table: string) => Number(d1('api', 'sodateai', `SELECT count(*) AS n FROM ${table} WHERE member_id = ${id}`)[0]!.n);
  const before = count('quest_progress');

  // 2. 作業空間にログインし、AI とつなぐ（窓の AI が SODATEAI を使ってよいかを、本人が確かめる）
  await until('右の画面', () => right<string>(app, 'document.readyState').then((s) => s === 'complete', () => false));
  await right(app, `document.cookie = '__Host-sodateai_session=${session}; Path=/; Secure'; setTimeout(() => location.assign('/'), 0); 1`);
  await until('会員のホーム', async () => /ホーム/.test(await shown(app).catch(() => '')) && /工房/.test(await shown(app).catch(() => '')), 600);
  // ログインしたあと、窓はそのまま「つなぐ」の確認を開いている
  await approve(web, await nextOpened(2));
  await panel.getByText(/ブラウザで「つなぐ」を押してください|つなぐと、話した内容/).waitFor({ state: 'detached' });

  // 3. 話すと、右の画面が錬金術に移り、書いたものがそのまま出る
  if (REAL) {
    const name = REAL === 'codex' ? 'Codex' : 'Claude Code';
    const other = name === 'Codex' ? 'Claude Code' : 'Codex';
    const chosen = panel.locator('.choose').getByRole('button', { name, exact: true });
    if ((await chosen.count()) === 0) {
      await panel.locator('.choose').getByRole('button', { name: other, exact: true }).click();
      await panel.getByText(name, { exact: true }).click();
      await chosen.click();
    }
  }
  /** 右の画面のボタンを、本人の代わりに押す */
  const press = (label: string) =>
    right(app, `(() => { const b = [...document.querySelectorAll('flt-semantics-host [role=button], flt-semantics-host flt-semantics')].filter((e) => (e.getAttribute('aria-label') ?? e.textContent).trim() === ${JSON.stringify(label)}).at(-1); b.click(); return 1; })()`);
  const drafts = () => d1('api', 'sodateai', `SELECT id, kind, version, status, last_editor FROM co_drafts WHERE member_id = ${id} AND kind = 'alchemy' AND status = 'open'`);
  await panel.getByRole('textbox').fill(REAL ? '持っているスキルを2つ組み合わせて、「予習つき講座づくり」という名前で、次の講座の予習を1回分つくるスキルの案を、右の画面に書いてください。質問はしないで進めてください。' : '組み合わせて 予習つき講座づくり');
  await panel.getByRole('button', { name: '送る', exact: true }).click();
  // 本物の AI では、待っている間に見えた「いましていること」を控える
  const seen: string[] = [];
  let watching = !!REAL;
  let lost = 0;
  const sent = Date.now();
  const watch = (async () => {
    while (watching) {
      const now = await panel.locator('app-panel-progress .now > span:nth-child(2)').textContent({ timeout: 100 }).catch(() => null);
      if (now && seen.at(-1)?.replace(/^\d+ms /, '') !== now) {
        seen.push(`${Date.now() - sent}ms ${now}`);
        // 返事や進み具合が増えても、いつも下に見えている
        lost = Math.max(lost, await panel.locator('app-conversation .list').evaluate((el) => new Promise<number>((r) => setTimeout(() => r(el.scrollHeight - el.scrollTop - el.clientHeight), 60))));
        if (/探して|画面に書いて/.test(now)) await capture(app, page, `real-side-${REAL}-progress`).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  await until('右の画面に案が出る', async () => /新しいスキルの案です[\s\S]*試してみる/.test(await shown(app)), REAL ? 1500 : 400).catch(async (error: unknown) => {
    await capture(app, page, 'real-side-failed');
    console.log(await panel.innerText());
    throw error;
  });
  const text = await shown(app);
  assert.match(text, /「.+」と「.+」を合わせる/);
  assert.match(text, /試してみる/);
  if (REAL) await panel.getByRole('button', { name: '送る', exact: true }).waitFor({ timeout: 120_000 });
  watching = false;
  await watch;
  if (REAL) {
    console.log(`いましていること：${seen.join(' / ')}`);
    assert.match(seen[0] ?? '', /送っています|考えています/);
    assert.ok(seen.some((x) => /右の画面に書いています/.test(x)));
    assert.equal(await panel.locator('app-panel-progress').count(), 0);
    assert.ok(lost < 40, `進み具合が画面の外にあった（${lost}px）`);
  }
  await new Promise((r) => setTimeout(r, 1500));
  await capture(app, page, REAL ? `real-side-${REAL}` : 'real-side');
  assert.deepEqual(drafts().map((d) => d['last_editor']), ['ai'], '作りかけは1つで、AI が書いた');
  assert.equal(count('quest_progress'), before, '本人が押すまで、試作は始まらない');
  if (REAL) {
    // 3b. ホームに戻ってから、作りかけがあるまま同じことを頼んでも、右が錬金術に移る（AT-113）
    await press('ホーム');
    await until('ホームに戻る', async () => !/新しいスキルの案です/.test(await shown(app)));
    await panel.getByRole('textbox').fill('スキルを2つ組み合わせて、次の講座の予習を作る案を書いて');
    await panel.getByRole('button', { name: '送る', exact: true }).click();
    const asked = Date.now();
    await until('ホームから錬金術へ移る', async () => /新しいスキルの案です/.test(await shown(app)), 600);
    console.log(`ホームから移るまで ${Date.now() - asked}ms`);
    await panel.getByRole('button', { name: '送る', exact: true }).waitFor({ timeout: 120_000 });
    assert.match(await shown(app), /新しいスキルの案です/);
    await capture(app, page, `real-side-${REAL}-home`);
    await press('中身を見る・直す');
    await until('中身が開く', async () => /作りかけです。話しても/.test(await shown(app)));
    assert.match(await shown(app), /始めると、この順に聞きます/, '作るものに合わせた質問がある（SODATEAI D176、AT-192）');

    // 3c. 本人が始めたあと、右の画面のことを説明しなくても、AI がいまの質問を読んで答え、右に書く（AT-114）
    await press('試してみる');
    await until('試作が始まる', async () => count('quest_progress') === before + 1);
    await panel.getByText(/質問に答えて作る 1 \/ \d/).waitFor();
    await new Promise((r) => setTimeout(r, 4000));
    await capture(app, page, `real-side-${REAL}-quest`);
    const talk = async (text: string) => {
      await panel.getByRole('textbox').fill(text);
      await panel.getByRole('button', { name: '送る', exact: true }).click();
      await panel.getByRole('button', { name: '止める', exact: true }).waitFor();
      await panel.getByRole('button', { name: '送る', exact: true }).waitFor({ timeout: 180_000 });
      console.log(`${text}\n${(await panel.locator('app-conversation').innerText()).slice(-900)}`);
    };
    await talk('ここには何を書けばいい？');
    await talk('おまかせで、この質問の答えを1つ右に書いて。聞き返さないで。');
    await until('答えが右に出る', async () => /AI が書きました/.test(await shown(app)), 200);
    await capture(app, page, `real-side-${REAL}-answer`);
    return;
  }

  // 4. 合図が届いてから、読み直して描くまで（NFR-14：p95 500ms 以内。この PC の中のサーバーでの値）
  await right(app, `(() => { window.__took = []; let at = 0;
    shishoaiWorkspace.onDraftChanged(() => { at = performance.now(); });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (at && /co-drafts\\/[0-9A-Z]{26}$/.test(e.name) && e.startTime >= at - 5) { const from = at; at = 0; requestAnimationFrame(() => requestAnimationFrame(() => __took.push(Math.round(performance.now() - from)))); } }).observe({ type: 'resource' });
    return 1; })()`);
  for (let i = 1; i <= 8; i++) {
    await panel.getByRole('textbox').fill(`組み合わせて 予習つき講座づくり${i}`);
    await panel.getByRole('button', { name: '送る', exact: true }).click();
    await until(`${i}回目の合図`, async () => (await right<number[]>(app, '__took')).length >= i, 200);
  }
  const took = (await right<number[]>(app, '__took')).sort((a, b) => a - b);
  console.log('合図から画面まで（ms）', took.join(' '));
  assert.ok(took.at(-1)! <= 500, `合図から画面まで ${took.at(-1)}ms`);

  // 5. 本人が押すと、見えている中身で試作が始まり、作りかけは使った印になる
  await press('試してみる');
  await until('試作が始まる', async () => count('quest_progress') === before + 1);
  assert.equal(drafts().length, 0);
  await new Promise((r) => setTimeout(r, 4000));
  await capture(app, page, 'real-side-made');
});
