/**
 * アプリのアイコン（build/icon.png、1024×1024）を作る。AURORA「光の門」の色で、夜空に光の門が立つ形。
 * 他社の名称・ロゴは使わない。画像のライブラリを足さず、PNG を直接書く。
 * 使い方：node scripts/make-icon.ts（作った PNG はリポジトリに入れる。electron-builder が Mac・Windows 用に変換する）
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const hex = (value: string) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
const BG = hex('#0b0620');
const PANEL = hex('#17103a');
const ACCENT = hex('#7cf5ff');
const GLOW = hex('#c9b8ff');

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i]! - v) * Math.min(1, Math.max(0, t))));
const smooth = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** 角の丸い四角の内側か（端はなめらかに） */
function insideRounded(x: number, y: number, r: number, margin: number): number {
  const lo = margin + r;
  const hi = SIZE - margin - r;
  const dx = Math.max(lo - x, 0, x - hi);
  const dy = Math.max(lo - y, 0, y - hi);
  return 1 - smooth(r - 1.5, r + 1.5, Math.hypot(dx, dy));
}

/** 門（上が半円のアーチ）までの距離。中が負 */
function gateDistance(x: number, y: number): number {
  const cx = SIZE / 2;
  const top = 360;
  const bottom = 800;
  const half = 190;
  if (y < top) return Math.hypot(x - cx, y - top) - half;
  // 四角の部分の符号つき距離（角で光が斜めに割れないように）
  const qx = Math.abs(x - cx) - half;
  const qy = y - bottom;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  for (let x = 0; x < SIZE; x++) {
    const shape = insideRounded(x, y, 220, 40);
    // 夜空：上が濃く、下に向かって少し明るい
    let color = mix(BG, PANEL, y / SIZE);
    const d = gateDistance(x, y);
    // 門の縁の光
    const ring = Math.exp(-((Math.abs(d) - 0) ** 2) / (2 * 14 ** 2));
    // 門の中のやわらかい光
    const inner = d < 0 ? 0.2 + 0.55 * smooth(360, 800, y) : 0;
    // 地面の光の帯
    const floor = Math.exp(-((y - 800) ** 2) / (2 * 10 ** 2)) * smooth(420, 0, Math.abs(x - SIZE / 2) - 120);
    color = mix(color, GLOW, inner * 0.6);
    color = mix(color, ACCENT, Math.max(ring, floor * 0.9));
    const offset = y * (SIZE * 4 + 1) + 1 + x * 4;
    raw[offset] = color[0]!;
    raw[offset + 1] = color[1]!;
    raw[offset + 2] = color[2]!;
    raw[offset + 3] = Math.round(255 * shape);
  }
}

const table = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc(data: Buffer): number {
  let c = -1;
  for (const byte of data) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([length, body, sum]);
}
const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // 8 bit
header[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
