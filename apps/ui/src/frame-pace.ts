/**
 * 画面の動きに PC が間に合っているかを、コマの間隔から決める（FR-45、NFR-9）。
 * 起動や最初の描き込みでは、速い PC でも 0.3〜0.7 秒の止まりが何度か入る。平均ではその数回に引っぱられるので、中央の値で見る。
 * 遅い PC は、ふだんのコマがずっと遅いので中央の値も遅い。
 */

/** 毎秒40コマを割る間隔（ms） */
const SLOW_FRAME_MS = 1000 / 40;
/** 少なくともこの時間と、このコマ数を見てから決める。コマが少ないと、止まりだけで中央の値が動く */
const MEASURE_MS = 700;
const MEASURE_FRAMES = 20;
/** ここまで待っても数がそろわない（毎秒10コマに届かない）ときは、あるだけで決める */
const GIVE_UP_MS = 2000;

/** 動きに間に合わない PC と分かったか。この起動の間は、今日の段取りを平面にし、作業空間を回さずに切り替える（NFR-9） */
let slow = false;
export const isSlowPc = (): boolean => slow;
export function markSlowPc(): void {
  slow = true;
}

/** 見始めてからのコマの間隔で決める。まだ足りなければ null */
export function framePace(gaps: readonly number[]): 'ok' | 'slow' | null {
  const elapsed = gaps.reduce((sum, gap) => sum + gap, 0);
  if (elapsed < MEASURE_MS || (gaps.length < MEASURE_FRAMES && elapsed < GIVE_UP_MS)) return null;
  const middle = [...gaps].sort((a, b) => a - b)[Math.floor((gaps.length - 1) / 2)]!;
  return middle > SLOW_FRAME_MS ? 'slow' : 'ok';
}
