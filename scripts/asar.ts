/**
 * asar（Electron の配布物の中身の束）を読むだけの小さな読み取り器。依存を足さないため、形式を直接読む。
 * 形式：先頭8バイトの Pickle（4バイト目から見出しの大きさ）→ 見出しの Pickle（12バイト目から JSON の長さ、16バイト目から JSON）→ 中身。
 */
import { readFileSync } from 'node:fs';

interface Node {
  files?: Record<string, Node>;
  size?: number;
  offset?: string;
  unpacked?: boolean;
  link?: string;
}
export interface AsarFile {
  path: string;
  size: number;
  unpacked: boolean;
  read(): Buffer;
}

export function readAsar(archive: string): AsarFile[] {
  const buffer = readFileSync(archive);
  const headerSize = buffer.readUInt32LE(4);
  const jsonSize = buffer.readUInt32LE(12);
  const header = JSON.parse(buffer.toString('utf8', 16, 16 + jsonSize)) as Node;
  const base = 8 + headerSize;
  const out: AsarFile[] = [];
  const walk = (node: Node, prefix: string) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.files) walk(child, path);
      else if (child.link === undefined) {
        const size = child.size ?? 0;
        const unpacked = child.unpacked === true;
        const start = base + Number(child.offset ?? 0);
        out.push({
          path,
          size,
          unpacked,
          read: () => {
            if (unpacked) throw new Error(`asar の外にあるファイルです: ${path}`);
            return buffer.subarray(start, start + size);
          },
        });
      }
    }
  };
  walk(header, '');
  return out;
}

/** 試験用：ファイルの組から asar を作る（形式の往復を確かめる） */
export function writeAsar(files: Record<string, string>): Buffer {
  const root: Node = { files: {} };
  const chunks: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/');
    let node = root;
    for (const dir of parts.slice(0, -1)) node = node.files![dir] ??= { files: {} };
    const data = Buffer.from(text);
    node.files![parts.at(-1)!] = { size: data.length, offset: String(offset) };
    chunks.push(data);
    offset += data.length;
  }
  const json = Buffer.from(JSON.stringify(root));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(8 + padded);
  header.writeUInt32LE(4 + padded, 0);
  header.writeUInt32LE(json.length, 4);
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header, ...chunks]);
}
