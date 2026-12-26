/**
 * Phase 2 を入れて閉じ、運営が開ける（D-56、AT-072・AT-075、API-UPD-05 openPhase2）。
 * 写しが無い・壊れている・true でないときは閉じたまま。開け閉めは次の起動から（写しに残すだけ）。
 * 開けても、使うサービスが閉じている機能は出さない。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { OPEN_SERVICES_FILE, readOpenGates, readOpenPhase2, readOpenServices, writeOpenGates, writeOpenServices, type OpenGates } from '#runtime/open-services';
import { OperatorConfig } from '#runtime/operator';
import { phase2Shown } from '../../apps/ui/src/app-store.ts';

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'phase2-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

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

test('AT-072（D-56）：写しが無い・壊れている・true でなければ Phase 2 は閉じたまま', (t) => {
  const dir = tempDir(t);
  assert.equal(readOpenPhase2(dir), false);
  for (const broken of ['{', 'null', '{"openPhase2":"true"}', '{"openPhase2":1}', '{"openServices":["sodateai"]}', `{"openPhase2":true,"x":"${'a'.repeat(2000)}"}`]) {
    writeFileSync(join(dir, OPEN_SERVICES_FILE), broken);
    assert.equal(readOpenPhase2(dir), false, broken.slice(0, 30));
  }
  writeFileSync(join(dir, OPEN_SERVICES_FILE), '{"openServices":["sodateai"],"openPhase2":true}');
  assert.deepEqual(readOpenGates(dir), { services: ['sodateai'], phase2: true });
});

test('写し：サービスと Phase 2 を一緒に残し、サービスだけを書き直しても Phase 2 は消えない', (t) => {
  const dir = tempDir(t);
  writeOpenGates(dir, { services: ['tsugimo', 'sodateai'], phase2: true });
  assert.deepEqual(readOpenGates(dir), { services: ['sodateai', 'tsugimo'], phase2: true });
  writeOpenServices(dir, ['sodateai']);
  assert.deepEqual(readOpenServices(dir), ['sodateai']);
  assert.equal(readOpenPhase2(dir), true);
  writeOpenGates(dir, { services: [], phase2: false });
  assert.deepEqual(readOpenGates(dir), { services: [], phase2: false });
});

test('AT-075：運営が openPhase2 を開け閉めすると写しに残る。取れない・壊れているときは前の値のまま', async (t) => {
  const site = await fakeSite(t);
  const saved: OpenGates[] = [];
  const operator = new OperatorConfig(site.url, { gates: { services: [], phase2: false }, onOpenGates: (g) => saved.push(g) });
  const signal = new AbortController().signal;

  site.body.value = '{"disabledSignin":[]}';
  await operator.refresh(signal);
  assert.equal(operator.openPhase2, false);
  assert.deepEqual(saved, []);

  site.body.value = '{"disabledSignin":[],"openPhase2":true}';
  assert.equal(await operator.refresh(signal), false, 'サインインの停止は変わっていない');
  assert.equal(operator.openPhase2, true);
  assert.deepEqual(saved, [{ services: [], phase2: true }]);

  // 同じ値なら書き直さない。壊れた値・型の違う値は前の値のまま
  for (const body of ['{"disabledSignin":[],"openPhase2":true}', null, '{', '{"disabledSignin":[],"openPhase2":"yes"}']) {
    site.body.value = body;
    await operator.refresh(signal);
    assert.equal(operator.openPhase2, true);
  }
  assert.equal(saved.length, 1);

  // サービスを開けても Phase 2 はそのまま
  site.body.value = '{"disabledSignin":[],"openServices":["sodateai"],"openPhase2":true}';
  await operator.refresh(signal);
  assert.deepEqual(saved.at(-1), { services: ['sodateai'], phase2: true });

  // 運営が閉じた（項目を消しても閉じる）
  site.body.value = '{"disabledSignin":[],"openServices":["sodateai"]}';
  await operator.refresh(signal);
  assert.equal(operator.openPhase2, false);
  assert.deepEqual(saved.at(-1), { services: ['sodateai'], phase2: false });
});

test('AT-075：開けても、使うサービスが閉じている機能は出さない', () => {
  const closed = { phase2: false, services: ['sodateai', 'tsugimo'] as const };
  assert.equal(phase2Shown(closed), false);
  assert.equal(phase2Shown(closed, ['sodateai']), false);
  const open = { phase2: true, services: ['sodateai'] as const };
  // サービスの要らない機能（週のふりかえり・利用量の目安・Skills をつくる）
  assert.equal(phase2Shown(open), true);
  assert.equal(phase2Shown(open, ['sodateai']), true);
  // 作業セットの TSUGIMO の仕事など（D-56④）
  assert.equal(phase2Shown(open, ['tsugimo']), false);
  assert.equal(phase2Shown(open, ['sodateai', 'tsugimo']), false);
});
