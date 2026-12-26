/**
 * Phase 1b を入れて閉じ、運営がサービスごとに開ける（D-53）。
 * 閉じたサービスは画面・戻り先・問い合わせ・鍵・使い方のどこにも出さない。開け閉めは次の起動から効く。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SERVICE_DEFINITIONS, SERVICE_IDS, ServiceRegistry, type ServiceId } from '#contracts/desktop-link';
import type { Settings } from '#contracts/dto';
import { OPEN_SERVICES_FILE, readOpenServices, writeOpenServices } from '#runtime/open-services';
import { OperatorConfig } from '#runtime/operator';
import { availableModes, shownModes, type Launch } from '../../apps/ui/src/app-store.ts';

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'open-services-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** /operator.json を返す偽の配信。body を差し替えて取り直しを試す */
async function fakeSite(t: TestContext): Promise<{ url: string; body: { value: string | null } }> {
  const body = { value: null as string | null };
  const server = createServer((req, res) => {
    if (req.url !== '/operator.json' || body.value === null) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(body.value);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/operator.json`, body };
}

test('サービスの定義：閉じたサービスは一覧・URL・戻り先のどれにも当たらない', () => {
  const registry = new ServiceRegistry({}, ['sodateai']);
  assert.deepEqual(registry.openIds(), ['sodateai']);
  assert.deepEqual(registry.all().map((d) => d.id), ['sodateai']);
  assert.equal(registry.isOpen('tsugimo'), false);
  assert.equal(registry.ofUrl(`${SERVICE_DEFINITIONS.tsugimo.origin}/`), undefined);
  assert.equal(registry.callbackTarget(`${SERVICE_DEFINITIONS.tsugimo.callback}?code=a&state=b`), undefined);
  assert.equal(registry.ofUrl(`${SERVICE_DEFINITIONS.sodateai.origin}/`)?.id, 'sodateai');
  // 閉じたサービスの画面へのリンクは、作業空間で開かず既定のブラウザへ
  assert.equal(registry.navigation('sodateai', `${SERVICE_DEFINITIONS.tsugimo.origin}/x`).kind, 'browser');
  // どれも閉じている
  assert.deepEqual(new ServiceRegistry({}, []).all(), []);
  // 省くとすべて開いている（開発と試験）
  assert.deepEqual(new ServiceRegistry().openIds(), [...SERVICE_IDS]);
});

test('写し：書いたものを読み戻す。無い・壊れている・知らない名前は閉じたまま', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(readOpenServices(dir), []);
  writeOpenServices(dir, ['tsugimo', 'sodateai']);
  assert.deepEqual(readOpenServices(dir), ['sodateai', 'tsugimo']);
  writeOpenServices(dir, []);
  assert.deepEqual(readOpenServices(dir), []);
  for (const broken of ['{', 'null', '[]', '{"openServices":"sodateai"}', '{"openServices":["other"]}', `{"openServices":["sodateai"],"x":"${'a'.repeat(2000)}"}`]) {
    writeFileSync(join(dir, OPEN_SERVICES_FILE), broken);
    assert.deepEqual(readOpenServices(dir), [], broken.slice(0, 30));
  }
});

test('運営の設定：開けたサービスを写しに残す。取れない・壊れているときは前の値のまま', async (t) => {
  const site = await fakeSite(t);
  const saved: (readonly ServiceId[])[] = [];
  const operator = new OperatorConfig(site.url, { onOpenGates: (open) => saved.push(open.services) });
  const signal = new AbortController().signal;
  assert.deepEqual(operator.openServices, []);

  // 項目が無い（今の運営の設定）→ 閉じたまま
  site.body.value = '{"disabledSignin":[]}';
  await operator.refresh(signal);
  assert.deepEqual(operator.openServices, []);
  assert.deepEqual(saved, []);

  site.body.value = '{"disabledSignin":[],"openServices":["sodateai"]}';
  assert.equal(await operator.refresh(signal), false, 'サインインの停止は変わっていない');
  assert.deepEqual(operator.openServices, ['sodateai']);
  assert.deepEqual(saved, [['sodateai']]);

  // 同じ値なら書き直さない
  await operator.refresh(signal);
  assert.equal(saved.length, 1);

  // 取れない・壊れている・知らない名前を含む → 前の値のまま
  for (const body of [null, '{', '{"disabledSignin":[],"openServices":["other"]}', '{"openServices":["sodateai"]}']) {
    site.body.value = body;
    await operator.refresh(signal);
    assert.deepEqual(operator.openServices, ['sodateai']);
  }
  assert.equal(saved.length, 1);

  // 運営が閉じた
  site.body.value = '{"disabledSignin":[],"openServices":[]}';
  await operator.refresh(signal);
  assert.deepEqual(operator.openServices, []);
  assert.deepEqual(saved, [['sodateai'], []]);

  // サインインの停止はこれまでどおり
  site.body.value = '{"disabledSignin":["codex"],"openServices":[]}';
  assert.equal(await operator.refresh(signal), true);
  assert.deepEqual(operator.disabledSignin, ['codex']);
});

test('使い方：閉じたサービスは選べず、選んであっても出さない', () => {
  const launch = (services: readonly ServiceId[]): Launch => ({ phase1b: services.length > 0, services, origins: {}, phase2: false, entry: 'unknown' });
  const settings = (modes: Settings['usage']['modes']) => ({ usage: { modes } }) as unknown as Settings;
  assert.deepEqual(availableModes(launch([])), ['shishoai']);
  assert.deepEqual(availableModes(launch(['sodateai'])), ['shishoai', 'sodateai']);
  assert.deepEqual(availableModes(launch([...SERVICE_IDS])), ['shishoai', 'sodateai', 'tsugimo']);
  // 閉じていれば、選んでいても普段使いだけ
  assert.deepEqual(shownModes({ launch: launch([]), settings: settings(['shishoai', 'sodateai', 'tsugimo']) }), ['shishoai']);
  assert.deepEqual(shownModes({ launch: launch(['sodateai']), settings: settings(['shishoai', 'sodateai', 'tsugimo']) }), ['shishoai', 'sodateai']);
  // TSUGIMO だけを選んでいて TSUGIMO が閉じている → 普段使いに戻す（何も出ない画面にしない）
  assert.deepEqual(shownModes({ launch: launch(['sodateai']), settings: settings(['tsugimo']) }), ['shishoai']);
});
