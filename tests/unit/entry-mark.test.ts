/** 専用モードの入口の印（FR-40、AT-099、D-70④）。インストーラの名前から読み、読めなければ unknown（SC-14 で選ぶ） */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { entryOf, readEntryMark } from '../../apps/desktop/src/entry-mark.ts';

test('印の付いた名前だけを受ける。印が無い・知らない印・違うファイルは unknown', () => {
  assert.equal(entryOf('SHISHOAI-Setup-1.0.0-sodateai.exe'), 'sodateai');
  assert.equal(entryOf('SHISHOAI-Setup-1.0.0-tsugimo.exe'), 'tsugimo');
  assert.equal(entryOf('SHISHOAI-Setup-1.0.0-sodateai (2).exe'), 'sodateai', '何度か落としたとき');
  assert.equal(entryOf('SHISHOAI-Setup-1.0.0-beta.1-TSUGIMO.EXE\r\n'), 'tsugimo');
  for (const name of ['SHISHOAI-Setup-1.0.0.exe', 'SHISHOAI-Setup-1.0.0-other.exe', 'SHISHOAI-Setup-1.0.0-shishoai.exe', 'setup.exe', 'evil-sodateai.exe', 'SHISHOAI-Setup-1.0.0-sodateai.exe.bat', '', 'sodateai'])
    assert.equal(entryOf(name), 'unknown', name);
});

test('アプリの横の印のファイルを読む。無い・大きすぎる・読めない字でも止まらない', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shishoai-mark-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readEntryMark(dir), 'unknown');
  writeFileSync(join(dir, 'entry.txt'), 'SHISHOAI-Setup-1.0.0-sodateai.exe');
  assert.equal(readEntryMark(dir), 'sodateai');
  writeFileSync(join(dir, 'entry.txt'), Buffer.from([0x8e, 0x52, 0xff, 0x00]));
  assert.equal(readEntryMark(dir), 'unknown');
  writeFileSync(join(dir, 'entry.txt'), 'x'.repeat(100_000));
  assert.equal(readEntryMark(dir), 'unknown');
});

test('配布物の作り方：インストーラが、印を読む場所と同じ所に名前を残す', () => {
  assert.match(readFileSync('electron-builder.yml', 'utf8'), /include: build\/installer\.nsh/);
  const script = readFileSync('build/installer.nsh', 'utf8');
  assert.match(script, /!macro customInstall\n[\s\S]*\$INSTDIR\\resources\\entry\.txt[\s\S]*FileWrite \$0 "\$EXEFILE"[\s\S]*!macroend/);
});
