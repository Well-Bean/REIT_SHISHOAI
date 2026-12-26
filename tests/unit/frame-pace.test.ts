import assert from 'node:assert/strict';
import { test } from 'node:test';
import { framePace } from '../../apps/ui/src/frame-pace.ts';

/** 実際と同じように1コマずつ渡し、決まるまでの時間と結果を返す */
function decide(gaps: readonly number[]): { pace: 'ok' | 'slow' | null; after: number } {
  const seen: number[] = [];
  for (const gap of gaps) {
    seen.push(gap);
    const pace = framePace(seen);
    if (pace) return { pace, after: seen.reduce((sum, value) => sum + value, 0) };
  }
  return { pace: null, after: seen.reduce((sum, value) => sum + value, 0) };
}
const steady = (gap: number, count = 400) => Array.from({ length: count }, () => gap);

test('起動直後の一時的な止まりでは「遅い PC」にしない（FR-45、AT-042）', () => {
  // 2026-12-22 に Windows の実機で測った、手前の1枚が出てからのコマの間隔。前の決め方（平均）では3つとも「遅い」になっていた
  const measured = [
    [87, 664, 8, 19, 6, 8, 9],
    [94, 388, 65, 303, 72, 20, 11, 3],
    [356, 5, 6, 25, 492, 8, 8],
  ];
  for (const start of measured) assert.equal(decide([...start, ...steady(8)]).pace, 'ok');
});

test('ずっとコマが間に合わない PC は「遅い」と決める（毎秒40コマが境）', () => {
  assert.equal(decide(steady(1000 / 60)).pace, 'ok');
  assert.equal(decide(steady(24)).pace, 'ok');
  assert.equal(decide(steady(26)).pace, 'slow');
  // 起動の止まりがあっても、そのあともずっと遅ければ遅い
  assert.equal(decide([300, 400, ...steady(40)]).pace, 'slow');
  assert.equal(decide([8, 8, 8, ...steady(50)]).pace, 'slow');
});

test('とても遅い PC でも、待ち続けずに決める', () => {
  assert.deepEqual(decide(steady(500)), { pace: 'slow', after: 2000 });
  assert.equal(decide([]).pace, null);
});
