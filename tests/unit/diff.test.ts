import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines } from '#providers/diff';

test('差分：どんな変え方でも、行の順番と中身が元と合う', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 500; round++) {
    const make = () => Array.from({ length: random(8) }, () => 'abcd'[random(4)]!);
    const [a, b] = [make(), make()];
    const text = (lines: string[]) => lines.map((l) => `${l}\n`).join('');
    const out = diffLines(text(a), text(b));
    if (out.includes('@@') || out.length === 0) continue;
    const side = (sign: string) => out.filter((l) => l[0] === ' ' || l[0] === sign).map((l) => l.slice(1)).join('');
    // 出さなかった前後の同じ行を除いて、つながっている
    assert.ok(a.join('').includes(side('-')) && b.join('').includes(side('+')), JSON.stringify({ a, b, out }));
    assert.equal(out.filter((l) => l[0] === '+').length - out.filter((l) => l[0] === '-').length, b.length - a.length);
  }
});

test('差分：近い変更はつなげ、離れた変更は分ける', () => {
  const lines = Array.from({ length: 30 }, (_, i) => `${i}`);
  const show = (...at: number[]) => diffLines(lines.join('\n'), lines.map((l, i) => (at.includes(i) ? 'x' : l)).join('\n')).join(',');
  assert.equal(show(5, 8), ' 2, 3, 4,-5,+x, 6, 7,-8,+x, 9, 10, 11');
  assert.equal(show(5, 20), ' 2, 3, 4,-5,+x, 6, 7, 8,@@, 17, 18, 19,-20,+x, 21, 22, 23');
  assert.equal(show(), '');
});
