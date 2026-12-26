/**
 * zip を読むだけの小さな部品（Skills の取り込み、SR-20）。依存を増やさず node:zlib だけで読む。
 * 中央ディレクトリを正として、危ない入り（パスの登り・絶対パス・リンク・暗号化・大きすぎるもの）は読む前に断る。
 */
import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  /** 区切りは「/」。フォルダの行は含めない */
  path: string;
  data: Buffer;
}

export type ZipProblem = 'broken' | 'unsafe_path' | 'link' | 'encrypted' | 'unsupported' | 'too_large' | 'too_many';

export class ZipError extends Error {
  readonly problem: ZipProblem;
  readonly entry: string | null;
  constructor(problem: ZipProblem, entry: string | null = null) {
    super(`zip: ${problem}${entry ? ` (${entry})` : ''}`);
    this.name = 'ZipError';
    this.problem = problem;
    this.entry = entry;
  }
}

export interface ZipLimits {
  totalBytes: number;
  fileBytes: number;
  files: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** パスとして安全な形に直す。だめなら null */
export function safeEntryPath(raw: string): string | null {
  const path = raw.replaceAll('\\', '/');
  if (path.startsWith('/') || /^[a-z]:/i.test(path) || path.includes('\0')) return null;
  const parts = path.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

export function readZip(buffer: Buffer, limits: ZipLimits): ZipEntry[] {
  const end = findEnd(buffer);
  const count = buffer.readUInt16LE(end + 10);
  const size = buffer.readUInt32LE(end + 12);
  const start = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff || size === 0xffffffff) throw new ZipError('unsupported');
  if (start + size > end) throw new ZipError('broken');
  if (count > limits.files) throw new ZipError('too_many');

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL) throw new ZipError('broken');
    const madeBy = buffer.readUInt16LE(at + 4) >> 8;
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const packed = buffer.readUInt32LE(at + 20);
    const unpacked = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const external = buffer.readUInt32LE(at + 38);
    const offset = buffer.readUInt32LE(at + 42);
    // 名前が UTF-8 と示されていなくても、いまの書き出し元はほぼ UTF-8
    const raw = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;

    if (raw.endsWith('/') || raw.endsWith('\\')) continue;
    const path = safeEntryPath(raw);
    if (!path) throw new ZipError('unsafe_path', raw);
    // Unix で作った zip は、上位16ビットにファイルの種類を持つ
    if (madeBy === 3 && ((external >>> 16) & S_IFMT) === S_IFLNK) throw new ZipError('link', path);
    if (flags & 0x1) throw new ZipError('encrypted', path);
    if (method !== 0 && method !== 8) throw new ZipError('unsupported', path);
    if (packed === 0xffffffff || unpacked === 0xffffffff) throw new ZipError('unsupported', path);
    if (unpacked > limits.fileBytes) throw new ZipError('too_large', path);
    total += unpacked;
    if (total > limits.totalBytes) throw new ZipError('too_large', path);
    const key = path.toLowerCase();
    if (seen.has(key)) throw new ZipError('unsafe_path', path);
    seen.add(key);

    if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== LOCAL) throw new ZipError('broken', path);
    const dataStart = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    if (dataStart + packed > buffer.length) throw new ZipError('broken', path);
    const body = buffer.subarray(dataStart, dataStart + packed);
    let data: Buffer;
    try {
      // 宣言より大きく膨らむものは途中で止める
      data = method === 0 ? Buffer.from(body) : inflateRawSync(body, { maxOutputLength: Math.max(unpacked, 1) });
    } catch {
      throw new ZipError(method === 8 ? 'too_large' : 'broken', path);
    }
    if (data.length !== unpacked || crc32(data) !== crc) throw new ZipError('broken', path);
    entries.push({ path, data });
  }
  return entries;
}

function findEnd(buffer: Buffer): number {
  // 末尾のコメントは最大 65535 バイト
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === EOCD) return i;
  }
  throw new ZipError('broken');
}

/**
 * zip を書く（運営が配る Skills、D-54）。圧縮せず、日時も固定にして、同じ中身からはいつも同じバイト列にする
 * （署名とハッシュが、作り直しても変わらない）。並びはパスの順。
 */
export function writeZip(files: readonly ZipEntry[]): Buffer {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  // 1980-01-01 00:00（DOS の日時の最初）
  const DOS_DATE = (0 << 9) | (1 << 5) | 1;
  for (const file of sorted) {
    const path = safeEntryPath(file.path);
    if (path !== file.path) throw new ZipError('unsafe_path', file.path);
    const name = Buffer.from(path, 'utf8');
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.data.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, file.data);
    centrals.push(central, name);
    offset += local.length + name.length + file.data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
