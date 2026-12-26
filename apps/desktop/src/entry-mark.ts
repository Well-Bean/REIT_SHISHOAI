/**
 * 専用モードの入口の印（FR-40、OQ-24、D-70④）。
 * SODATEAI・TSUGIMO の案内から落とした Windows のインストーラは、ファイルの名前の終わりに印が付く（SHISHOAI-Setup-1.0.0-sodateai.exe）。
 * インストーラは自分のファイルの名前を resources/entry.txt に残すだけで（build/installer.nsh）、読み取りはここで行う。
 * 印は最初に出す使い方を決めるだけで、ログインや許可は省かない。印が無い・読めない・知らない印なら unknown（画面が SC-14 で選んでもらう）。
 */
import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { Entry } from '#contracts/dto';

/** 同じファイルを何度か落とすと付く「 (1)」も受ける */
const MARKED = /^SHISHOAI-Setup-[\w.-]+-(sodateai|tsugimo)(?: ?\(\d{1,3}\))?\.exe$/i;
const FILE = 'entry.txt';
const MAX_BYTES = 512;

export function entryOf(installerName: string): Entry {
  return (MARKED.exec(installerName.trim())?.[1]?.toLowerCase() as Entry | undefined) ?? 'unknown';
}

export function readEntryMark(resources: string): Entry {
  let file: number | null = null;
  try {
    file = openSync(join(resources, FILE), 'r');
    const buffer = Buffer.alloc(MAX_BYTES);
    return entryOf(buffer.toString('latin1', 0, readSync(file, buffer, 0, MAX_BYTES, 0)));
  } catch {
    return 'unknown';
  } finally {
    if (file !== null) closeSync(file);
  }
}
