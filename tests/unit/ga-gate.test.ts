/**
 * 一般公開の判定（要件 4.2 ③、D-56）の準備。判定に入る Phase 2 の AT が、どれも試験の名前に書かれて残っていることを確かめる。
 * 試験を消したり名前から AT を外したりすると、ここで落ちる（判定の材料が黙って減らないようにする）。
 * 本物の SODATEAI とつないだ確かめは docs/release-ga.md の手順で人が行う。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
/** 要件 v1.31 4.2 ③ の Phase 2 の AT（TSUGIMO の分は TSUGIMO を開けるまで閉じたままでよい） */
export const GA_PHASE2_ATS = ['AT-023', 'AT-024', 'AT-025', 'AT-027', 'AT-045', 'AT-046', 'AT-067', 'AT-075', 'AT-076'] as const;

/** 目的から始まる初回体験の AT（要件 v1.44 の D-69⑩）。画面の動きが中身の AT は、画面の試験で見る */
export const GA_FIRST_RUN_ATS = ['AT-088', 'AT-089', 'AT-090', 'AT-091', 'AT-092', 'AT-093', 'AT-094', 'AT-095'] as const;

/** 二度目の仕事を前回から始める AT（要件 v1.45 の D-70）。AT-099 の Windows の実機と AT-102 の運営画面は、手順書で人が確かめる */
export const GA_REPEAT_WORK_ATS = ['AT-096', 'AT-097', 'AT-098', 'AT-099', 'AT-100', 'AT-101', 'AT-102'] as const;

function namedTests(dir: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.test.ts'))) {
    const text = readFileSync(join(ROOT, dir, file), 'utf8');
    // 行の頭が // のものは数えない。名前は ' " ` のどれで囲んでもよい。skip・todo を付けた試験は数えない
    const live = text.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
    for (const m of live.matchAll(/\btest\(\s*(['"`])((?:(?!\1)[\s\S])*)\1\s*,\s*(\{[^}]*\})?/g)) {
      if (m[3] && /\b(skip|todo)\s*:/.test(m[3])) continue;
      for (const id of m[2]!.match(/AT-\d{3}/g) ?? []) found.set(id, [...(found.get(id) ?? []), `${dir}/${file}`]);
    }
  }
  return found;
}

test('一般公開の判定に入る Phase 2 の AT は、どれも名前つきの試験がある（4.2 ③）', () => {
  const named = new Map<string, string[]>();
  for (const dir of ['tests/unit', 'tests/acceptance']) {
    for (const [id, files] of namedTests(dir)) named.set(id, [...(named.get(id) ?? []), ...files]);
  }
  const missing = GA_PHASE2_ATS.filter((id) => !named.has(id));
  assert.deepEqual(missing, [], `名前つきの試験が無い AT：${missing.join('、')}`);
});

test('一般公開の判定に入る初回体験の AT は、どれも名前つきの試験があり、画面の試験でも通す（D-69⑩）', () => {
  const screens = namedTests('tests/e2e');
  const missing = GA_FIRST_RUN_ATS.filter((id) => !screens.has(id));
  assert.deepEqual(missing, [], `画面の試験が無い AT：${missing.join('、')}`);
});

test('二度目の仕事を前回から始める AT は、どれも名前つきの試験がある（D-70）', () => {
  const named = new Set(['tests/unit', 'tests/acceptance', 'tests/e2e'].flatMap((dir) => [...namedTests(dir).keys()]));
  const missing = GA_REPEAT_WORK_ATS.filter((id) => !named.has(id));
  assert.deepEqual(missing, [], `名前つきの試験が無い AT：${missing.join('、')}`);
});

test('判定の手順書に、判定に入る AT がすべて載っている', () => {
  const doc = readFileSync(join(ROOT, 'docs', 'release-ga.md'), 'utf8');
  const missing = [...GA_PHASE2_ATS, ...GA_FIRST_RUN_ATS, ...GA_REPEAT_WORK_ATS].filter((id) => !doc.includes(id));
  assert.deepEqual(missing, [], `手順書に無い AT：${missing.join('、')}`);
  // 脆弱性診断のやり直しも手順書に入れる
  assert.match(doc, /AT-029/);
});
