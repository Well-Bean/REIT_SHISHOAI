/** 初回の計測の同意（SC-01 手順1、AT-062）・設定の計測と更新の行（SC-09）・新しい版のお知らせ（AT-001） */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, screenshot } from '../support/electron.ts';
import { Service } from '../support/service.ts';

test('初回は「協力しない」「協力する」が同じ重みで並び、押すまで何も送らない。設定で変えられ、記録を消してもらえる', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const service = await Service.start(t);
  const env = { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_API_URL: `${service.url}/v1`, SHISHOAI_SITE_URL: service.url };
  let { app, page, errors } = await launch(['.'], env, { consent: 'ask' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const no = page.getByRole('button', { name: '協力しない', exact: true });
  const yes = page.getByRole('button', { name: '協力する', exact: true });
  await yes.waitFor();
  await page.getByText('会話の中身').waitFor();
  // 後ろは、やりたいことを聞く画面（SC-01、D-69）。同意は手順に数えない
  const steps = page.getByRole('list', { name: 'はじめる' });
  assert.equal(await steps.locator('[aria-current="step"]').textContent(), 'やりたいこと');
  await screenshot(page, 'consent');
  // 同じ重み：同じ大きさ・同じ見た目
  const [a, b] = [await no.boundingBox(), await yes.boundingBox()];
  assert.ok(a && b && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1);
  const look = (name: string) =>
    page.getByRole('button', { name, exact: true }).evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.color, style.borderColor, style.fontWeight].join();
    });
  assert.equal(await look('協力しない'), await look('協力する'));

  // 押さずに閉じて開き直しても、まだ聞く（何も送っていない）
  await app.close();
  ({ app, page, errors } = await launch(['.'], env, { consent: 'ask' }));
  assert.deepEqual(service.rows('SELECT * FROM telemetry_events'), []);
  await page.getByRole('button', { name: '協力する', exact: true }).click();
  await page.getByRole('button', { name: '協力する', exact: true }).waitFor({ state: 'detached' });
  // 次は、やりたいことを聞く（D-69）。設定は先に開ける
  await page.getByRole('heading', { name: '今日、何を手伝ってほしいですか？' }).waitFor();

  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: /匿名の利用計測/ }).click();
  assert.equal(await page.getByRole('radio', { name: '協力する' }).isChecked(), true);
  await page.getByRole('button', { name: 'これまでの記録を消してもらう' }).click();
  await page.getByText('元に戻せません').waitFor();
  await page.getByRole('button', { name: '消す', exact: true }).click();
  await page.getByText('匿名の利用記録を消しました').waitFor();
  await page.getByRole('radio', { name: '協力しない' }).check();
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: /匿名の利用計測.*協力しない/ }).waitFor();

  // 更新の系統
  await page.getByRole('button', { name: /更新/ }).click();
  await page.getByRole('radio', { name: '先行版' }).check();
  await page.getByRole('button', { name: '設定に戻る' }).click();
  await page.getByRole('button', { name: /更新.*先行版/ }).waitFor();
  assert.deepEqual(errors, []);
});

test('新しい版があると起動時に版と説明を出し、公式のダウンロードページだけを開く。「あとで」は次の起動でまた出す（AT-001）', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-e2e-'));
  const service = await Service.start(t);
  service.r2.files['releases/stable/latest.json'] = JSON.stringify({ version: '9.0.0', notes: ['速くなりました', 'ヘルプを足しました'], downloadPage: 'https://evil.example.com/' });
  const env = { SHISHOAI_DATA_DIR: join(root, 'data'), SHISHOAI_FAKE_AI: '1', SHISHOAI_SITE_URL: service.url };
  let { app, page, errors } = await launch(['.'], env, { firstRun: 'ask' });
  t.after(async () => {
    await app.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  await page.getByRole('heading', { name: '新しい版があります：9.0.0' }).waitFor();
  await page.getByText('ヘルプを足しました').waitFor();
  await screenshot(page, 'update');
  await page.getByRole('button', { name: 'ダウンロードページを開く' }).click();
  await page.getByRole('heading', { name: /新しい版があります/ }).waitFor({ state: 'detached' });
  assert.deepEqual(await app.evaluate(() => (globalThis as { opened?: string[] }).opened), [`${service.url}/`]);

  await app.close();
  ({ app, page, errors } = await launch(['.'], env, { firstRun: 'ask' }));
  await page.getByRole('dialog').getByRole('button', { name: 'あとで' }).click();
  await page.getByRole('heading', { name: /新しい版があります/ }).waitFor({ state: 'detached' });
  await app.close();
  // 次の起動では、同じ版をまた知らせる（SC-15 EV-08）
  ({ app, page, errors } = await launch(['.'], env, { firstRun: 'ask' }));
  await page.getByRole('heading', { name: '新しい版があります：9.0.0' }).waitFor();
  assert.deepEqual(errors, []);
});
