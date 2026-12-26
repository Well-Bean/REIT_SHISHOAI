/** ししょーの記録の写し（D-40・AIR-10②）と、会話に添える話し方の決まり */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { VOICE_LEVELS } from '#contracts/dto';
import { styleFor } from '#runtime/persona';
import { forbiddenNames } from '../../scripts/dist-checks.ts';
import { FAMILY, distill, type RagRecord } from '../../scripts/persona-records.ts';

const file = JSON.parse(readFileSync('resources/persona/shisho-records.json', 'utf8')) as { records: { id: string; title: string; statement: string; when: string; caution?: string }[] };

test('写しには、家族の話・本人の実名・RAG の運用の記録が入っていない', () => {
  const text = JSON.stringify(file);
  assert.ok(file.records.length >= 40, '確認済みの記録が入っている');
  assert.doesNotMatch(text, FAMILY);
  // 本人の実名は、リポジトリに入れない一覧（AT-063 と同じ一覧）があるときに照らす
  for (const name of forbiddenNames() ?? []) assert.ok(!text.includes(name), '実名が入っています');
  assert.ok(file.records.every((r) => /^[a-z_]+_\d{6}$/.test(r.id)), 'ID に持ち主を示す文字が無い');
  assert.doesNotMatch(text, /レコード|Markdown構造|BigQuery/);
  for (const r of file.records) assert.ok(r.id && r.title && r.statement && r.when, r.id);
});

test('写しの作り方：公開・機密なし・有効・確認済みだけ。家族の話は外し、名前は「ししょー」にする', () => {
  const base: RagRecord = {
    record_id: 'xx_value_1', record_type: 'value', title: 't', canonical_statement: '山田太郎は、基盤を重視する。山田太郎AI ではない。', interpretation: '', applicable_conditions: '設計の場面。',
    exception_conditions: '例外条件は、現在の情報源では確認されていない。', visibility: 'public', sensitivity: 'none', status: 'active', confidence: 'confirmed',
  };
  const out = distill([
    base,
    { ...base, record_id: 'xx_value_2', visibility: 'private' },
    { ...base, record_id: 'xx_value_3', confidence: 'medium' },
    { ...base, record_id: 'xx_value_4', canonical_statement: '山田太郎は家族と…' },
    { ...base, record_id: 'xx_value_5', status: 'superseded' },
    { ...base, record_id: 'xx_value_6', exception_conditions: '医療の文脈で断定しない。' },
  ], ['山田太郎', '山田']);
  assert.deepEqual(out.map((r) => r.id), ['value_1', 'value_6']);
  assert.equal(out[0]!.statement, 'ししょーは、基盤を重視する。ししょーAI ではない。');
  assert.equal(out[0]!.caution, undefined, '決まり文句の例外は落とす');
  assert.equal(out[1]!.caution, '医療の文脈で断定しない。');
});

test('ししょー版の決まりには、記録と、記録の使い方が入る。通常版は何も添えない', () => {
  for (const level of VOICE_LEVELS) {
    const style = styleFor('shisho', level)!;
    assert.match(style, /【ししょーの記録から】/);
    assert.match(style, /健康の話/);
    assert.match(style, /話し方を混ぜないところ/, 'コードやコマンドには混ぜない決まりはどの強さでも残す');
    for (const r of file.records) assert.ok(style.includes(r.statement), r.id);
    assert.equal(styleFor('plain', level), null);
  }
});

test('話し方は声の強さで変わる：しっかり＝関西弁と伴走、控えめ＝関西弁、オフ＝標準語（D-49）', () => {
  const strong = styleFor('shisho', 'strong')!;
  const soft = styleFor('shisho', 'soft')!;
  const off = styleFor('shisho', 'off')!;
  for (const s of [strong, soft]) assert.match(s, /関西弁を土台/);
  assert.match(strong, /伴走/);
  assert.match(strong, /記録も.*関西弁/);
  assert.doesNotMatch(soft, /伴走|記録も.*関西弁/);
  assert.match(off, /標準語/);
  assert.doesNotMatch(off, /関西弁を土台|伴走/);
  assert.equal(new Set([strong, soft, off]).size, 3);
});
