/** ファイルの変更を、画面に出す差分の形にそろえる。 */
import { isAbsolute, relative } from 'node:path';
import type { FileDiff } from '#contracts/dto';

const CONTEXT = 3;
/** 行ごとに総当たりで比べてよい広さ */
const SMALL = 250_000;
/** 離れた変更の間に挟む印 */
export const GAP = '@@';

function split(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 変わった行と、その前後の数行だけを出す。離れた変更の間には GAP を挟む。 */
export function diffLines(before: string | null, after: string | null): string[] {
  const a = before === null ? [] : split(before);
  const b = after === null ? [] : split(after);
  const out: string[] = [];
  let [i, j, shown] = [0, 0, 0];
  for (const [x, y] of [...matches(a, b), [a.length, b.length] as const]) {
    if (x === i && y === j) {
      i++;
      j++;
      continue;
    }
    // ここまでの同じ行は、前の変更の後と、次の変更の前の分だけ
    const from = Math.max(shown, i - CONTEXT);
    const tail = out.length === 0 ? shown : Math.min(shown + CONTEXT, from);
    for (const line of a.slice(shown, tail)) out.push(` ${line}`);
    if (out.length > 0 && from > tail) out.push(GAP);
    for (const line of a.slice(from, i)) out.push(` ${line}`);
    for (const line of a.slice(i, x)) out.push(`-${line}`);
    for (const line of b.slice(j, y)) out.push(`+${line}`);
    [i, j, shown] = [x + 1, y + 1, x];
  }
  if (out.length > 0) for (const line of a.slice(shown, shown + CONTEXT)) out.push(` ${line}`);
  return out;
}

type Pair = readonly [number, number];

/** 同じ行の組。両方に1度だけ出る行を目印にして区切り、残りの狭い範囲だけを細かく比べる。 */
function matches(a: readonly string[], b: readonly string[]): Pair[] {
  const found: Pair[] = [];
  const ranges: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    let [a0, a1, b0, b1] = range;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) found.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) found.push([--a1, --b1]);
    if (a0 === a1 || b0 === b1) continue;
    const marks = anchors(a, b, a0, a1, b0, b1);
    if (marks.length === 0) {
      if ((a1 - a0) * (b1 - b0) <= SMALL) found.push(...longest(a, b, a0, a1, b0, b1));
      continue;
    }
    for (const [x, y] of marks) {
      ranges.push([a0, x, b0, y]);
      found.push([x, y]);
      [a0, b0] = [x + 1, y + 1];
    }
    ranges.push([a0, a1, b0, b1]);
  }
  return found.sort((p, q) => p[0] - q[0]);
}

/** 両方に1度だけ出る行のうち、順番が保たれている一番長い並び */
function anchors(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): Pair[] {
  const once = (lines: readonly string[], from: number, to: number) => {
    const at = new Map<string, number>();
    for (let i = from; i < to; i++) at.set(lines[i]!, at.has(lines[i]!) ? -1 : i);
    return at;
  };
  const inB = once(b, b0, b1);
  const pairs = [...once(a, a0, a1)].flatMap(([line, x]) => {
    const y = inB.get(line) ?? -1;
    return x >= 0 && y >= 0 ? [[x, y] as const] : [];
  });
  pairs.sort((p, q) => p[0] - q[0]);
  const ends: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, y], k) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[ends[mid]!]![1] < y) low = mid + 1;
      else high = mid;
    }
    previous[k] = low > 0 ? ends[low - 1]! : -1;
    ends[low] = k;
  });
  const result: Pair[] = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = previous[k]!) result.unshift(pairs[k]!);
  return result;
}

/** 最長共通部分列 */
function longest(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): Pair[] {
  const width = b1 - b0 + 1;
  const table = new Uint32Array((a1 - a0 + 1) * width);
  const at = (x: number, y: number) => (x - a0) * width + (y - b0);
  for (let x = a1 - 1; x >= a0; x--) {
    for (let y = b1 - 1; y >= b0; y--) {
      table[at(x, y)] = a[x] === b[y] ? table[at(x + 1, y + 1)]! + 1 : Math.max(table[at(x + 1, y)]!, table[at(x, y + 1)]!);
    }
  }
  const result: Pair[] = [];
  for (let [x, y] = [a0, b0]; x < a1 && y < b1; ) {
    if (a[x] === b[y]) result.push([x++, y++]);
    else if (table[at(x + 1, y)]! >= table[at(x, y + 1)]!) x++;
    else y++;
  }
  return result;
}

/** 作業フォルダの中なら短い形、外なら外だと分かる絶対パスのまま */
export function displayPath(root: string, path: string): string {
  const rel = relative(root, path);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? path : rel;
}

export function fileDiff(root: string, path: string, change: FileDiff['change'], lines: string[]): FileDiff {
  return { path: displayPath(root, path), change, lines };
}
