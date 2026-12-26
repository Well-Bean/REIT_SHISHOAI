/** ログを PC に7日分だけ残す（API 設計方針「ログ」、SR-8） */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LogFiles } from '#runtime/log-files';

const day = (iso: string) => Date.parse(`${iso}T09:00:00+09:00`);

test('ログは日ごとのファイルに足していき、7日より古いファイルは消す。ほかのファイルには触らない', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shishoai-logs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'runtime-2026-12-01.log'), '古い\n');
  writeFileSync(join(dir, 'runtime-2026-12-03.log'), '残す\n');
  writeFileSync(join(dir, 'メモ.txt'), '人のファイル\n');
  let now = day('2026-12-09');
  const logs = new LogFiles(dir, { keepDays: 7, now: () => now });
  logs.prune();
  logs.write('{"a":1}');
  logs.write('{"a":2}');
  assert.deepEqual(readdirSync(dir).sort(), ['runtime-2026-12-03.log', 'runtime-2026-12-09.log', 'メモ.txt']);
  assert.equal(readFileSync(join(dir, 'runtime-2026-12-09.log'), 'utf8'), '{"a":1}\n{"a":2}\n');
  // 日が変わると新しいファイルに書き、古くなったものを消す
  now = day('2026-12-10');
  logs.write('{"a":3}');
  assert.deepEqual(readdirSync(dir).sort(), ['runtime-2026-12-09.log', 'runtime-2026-12-10.log', 'メモ.txt']);
});

test('書けないときは、アプリを止めずに捨てる', () => {
  const logs = new LogFiles(join(tmpdir(), 'shishoai-無い', '\0'), { keepDays: 7 });
  assert.doesNotThrow(() => logs.write('x'));
  assert.doesNotThrow(() => logs.prune());
});
