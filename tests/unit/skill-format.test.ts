import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSkill, describeSkill, isPlaceholderDescription, parseFrontmatter, renameSkill, toSkillName } from '#core/skill-format';
import { readZip, safeEntryPath, ZipError } from '#runtime/zip';
import { makeZip } from '../support/zip-writer.ts';

const LIMITS = { totalBytes: 1000, fileBytes: 500, files: 5 };

test('SKILL.md の先頭から name と description を読む（折り返しと引用符）', () => {
  const meta = parseFrontmatter('---\ndescription: Default instructions for the plugin. Use this skill whenever\n  this plugin is invoked.\nname: instructions\n---\n\n# 本文\n');
  assert.equal(meta.name, 'instructions');
  assert.equal(meta.description, 'Default instructions for the plugin. Use this skill whenever this plugin is invoked.');
  assert.equal(meta.body, '\n# 本文\n');
  assert.equal(parseFrontmatter('---\nname: "a-b"\ndescription: \'x\'\n---\n').name, 'a-b');
  assert.deepEqual(checkSkill(parseFrontmatter('# 先頭が無い')), ['no_frontmatter']);
});

test('名前の決まり：英小文字・数字・ハイフンで64字まで、説明は必須', () => {
  const meta = (name: string, description: string | null = '説明') => ({ name, description, raw: '---' });
  assert.deepEqual(checkSkill(meta('kabeuchi-coach')), []);
  for (const bad of ['Kabeuchi', 'a_b', '-a', 'a--b', 'a-', 'あ', 'a'.repeat(65)]) assert.deepEqual(checkSkill(meta(bad)), ['bad_name'], bad);
  assert.deepEqual(checkSkill(meta('ok', null)), ['no_description']);
  assert.deepEqual(checkSkill(meta('ok', 'x'.repeat(1025))), ['long_description']);
});

test('名前を直しても、ほかの行と本文は変わらない', () => {
  const before = '---\ndescription: 説明が\n  2行に続く\nname: instructions\n  続き\n---\n本文\n';
  const after = renameSkill(before, 'my-coach');
  assert.equal(after, '---\ndescription: 説明が\n  2行に続く\nname: my-coach\n---\n本文\n');
  assert.equal(parseFrontmatter(after).name, 'my-coach');
  assert.throws(() => renameSkill(before, 'Bad Name'));
  const described = describeSkill(after, '「壁打ちして」と\n頼まれたら "使う"');
  assert.equal(parseFrontmatter(described).description, '「壁打ちして」と 頼まれたら "使う"');
  assert.equal(parseFrontmatter(described).name, 'my-coach');
  assert.ok(isPlaceholderDescription('Default instructions for the 何か plugin. Use this skill whenever'));
  assert.ok(!isPlaceholderDescription('営業の文を見直すときに使う'));
  assert.equal(toSkillName('Sales Coach 2'), 'sales-coach-2');
  assert.equal(toSkillName('壁打ち'), null);
  assert.equal(toSkillName('instructions'), null);
});

test('zip：ふつうに読める（圧縮あり・なし）', () => {
  for (const deflate of [true, false]) {
    const entries = readZip(makeZip([{ path: 'a/SKILL.md', data: 'hello' }, { path: 'a/', data: '' }], { deflate }), LIMITS);
    assert.deepEqual(entries.map((e) => [e.path, e.data.toString()]), [['a/SKILL.md', 'hello']]);
  }
});

test('zip：登り・絶対パス・リンク・大きすぎ・多すぎ・壊れたものを断る（SR-20）', () => {
  const problem = (zip: Buffer) => {
    try {
      readZip(zip, LIMITS);
      return 'ok';
    } catch (error) {
      assert.ok(error instanceof ZipError);
      return error.problem;
    }
  };
  assert.equal(problem(makeZip([{ path: '../evil.txt', data: 'x' }])), 'unsafe_path');
  assert.equal(problem(makeZip([{ path: 'a/../../evil.txt', data: 'x' }])), 'unsafe_path');
  assert.equal(problem(makeZip([{ path: '/etc/evil', data: 'x' }])), 'unsafe_path');
  assert.equal(problem(makeZip([{ path: 'C:\\evil', data: 'x' }])), 'unsafe_path');
  // Mac と Windows では大文字・小文字の違いだけの名前が重なる
  assert.equal(problem(makeZip([{ path: 'a/x', data: 'x' }, { path: 'A/X', data: 'y' }])), 'unsafe_path');
  assert.equal(problem(makeZip([{ path: 'link', data: '/etc/passwd', link: true }])), 'link');
  assert.equal(problem(makeZip([{ path: 'big', data: 'x'.repeat(600) }])), 'too_large');
  assert.equal(problem(makeZip(Array.from({ length: 6 }, (_, i) => ({ path: `f${i}`, data: 'x' })))), 'too_many');
  assert.equal(problem(makeZip([{ path: 'bomb', data: 'x'.repeat(400), claimSize: 10 }])), 'too_large');
  assert.equal(problem(Buffer.from('not a zip at all, just text............')), 'broken');
  assert.equal(safeEntryPath('./a//b'), 'a/b');
});
