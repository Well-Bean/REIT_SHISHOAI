/**
 * AI の返事の Markdown を、決まった形の部品（h()）にだけ直す。HTML としては一切読まない。
 * - HTML の書き方は文字のまま出す（要素にしない）
 * - リンクと画像は、文字と URL を並べるだけ。押しても移らず、画像は読み込まない（画面から外へ出ない）
 * - 書いている途中の文（閉じていないコードの囲み・印）でも崩れない
 */
import { h, type Child } from './vdom.ts';

export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del'; c: MdInline[] }
  | { t: 'link'; c: MdInline[]; href: string; image?: true };

export type MdAlign = 'left' | 'center' | 'right' | null;

export type MdBlock =
  | { t: 'p'; c: MdInline[] }
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'hr' }
  | { t: 'ul'; items: MdBlock[][] }
  | { t: 'ol'; start: number; items: MdBlock[][] }
  | { t: 'table'; align: MdAlign[]; head: MdInline[][]; rows: MdInline[][][] };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const QUOTE = /^ {0,3}>[ ]?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const BLANK = /^[ \t]*$/;
/** 文字として出す前に \ を外せる記号 */
const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

export function parseMarkdown(source: string): MdBlock[] {
  budget = SCAN_BUDGET;
  return blocks(source.replace(/\r\n?/g, '\n').split('\n'));
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HR.test(line) || HEADING.test(line) || QUOTE.test(line) || ITEM.test(line);
}

function blocks(lines: readonly string[]): MdBlock[] {
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (BLANK.test(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}[ \\t]*$`).test(lines[i]!)) body.push(lines[i++]!);
      i++;
      out.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n') });
      continue;
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ t: 'h', level: heading[1]!.length, c: inlineNodes(heading[2] ?? '') });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) body.push(lines[i++]!.replace(QUOTE, ''));
      out.push({ t: 'quote', c: blocks(body) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      i = list(lines, i, out);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      i = table(lines, i, out);
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && !BLANK.test(lines[i]!) && (body.length === 0 || !startsBlock(lines[i]!))) body.push(lines[i++]!.trim());
    out.push({ t: 'p', c: inlineNodes(body.join('\n')) });
  }
  return out;
}

/** 箇条書き1つ分を読んで、次の行の位置を返す */
function list(lines: readonly string[], from: number, out: MdBlock[]): number {
  const first = ITEM.exec(lines[from]!)!;
  const ordered = /\d/.test(first[2]!);
  const items: MdBlock[][] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || /\d/.test(m[2]!) !== ordered || m[1]!.length > first[1]!.length + 1) break;
    const gap = m[3]!.length;
    const indent = m[1]!.length + m[2]!.length + (gap === 0 || gap > 4 ? 1 : gap);
    const body = [m[4]!];
    i++;
    while (i < lines.length) {
      const line = lines[i]!;
      if (BLANK.test(line)) {
        // 空行の後は、字下げが続くときだけ同じ項目
        const next = lines.slice(i + 1).find((l) => !BLANK.test(l));
        if (next === undefined || leading(next) < indent) break;
        body.push('');
        i++;
        continue;
      }
      if (leading(line) >= indent) body.push(line.slice(indent));
      else if (!startsBlock(line) && !BLANK.test(body.at(-1) ?? '')) body.push(line.trim());
      else break;
      i++;
    }
    items.push(blocks(body));
    // 項目の間の空行は飛ばす（続きが同じ種類の項目なら、同じ一覧）
    let j = i;
    while (j < lines.length && BLANK.test(lines[j]!)) j++;
    const next = j < lines.length ? ITEM.exec(lines[j]!) : null;
    if (j !== i && !(next && /\d/.test(next[2]!) === ordered)) break;
    i = j;
  }
  out.push(ordered ? { t: 'ol', start: Number.parseInt(first[2]!, 10), items } : { t: 'ul', items });
  return i;
}

function leading(line: string): number {
  return line.length - line.replace(/^ +/, '').length;
}

function table(lines: readonly string[], from: number, out: MdBlock[]): number {
  const head = cells(lines[from]!);
  const align: MdAlign[] = cells(lines[from + 1]!).map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
  });
  const rows: MdInline[][][] = [];
  let i = from + 2;
  while (i < lines.length && !BLANK.test(lines[i]!) && lines[i]!.includes('|')) {
    const row = cells(lines[i++]!);
    rows.push(head.map((_, k) => inlineNodes(row[k] ?? '')));
  }
  out.push({ t: 'table', align: head.map((_, k) => align[k] ?? null), head: head.map((c) => inlineNodes(c)), rows });
  return i;
}

/** 表の1行を、セルに分ける。コードの中と \| の | では分けない */
function cells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let tick = 0;
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '\\' && body[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '`') {
      tick = tick ? 0 : 1;
      cell += ch;
    } else if (ch === '|' && !tick) {
      out.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

const PAIRS = [
  ['**', 'strong'],
  ['__', 'strong'],
  ['~~', 'del'],
  ['*', 'em'],
  ['_', 'em'],
] as const;

export function inlines(source: string): MdInline[] {
  budget = SCAN_BUDGET;
  return inlineNodes(source);
}

function inlineNodes(source: string): MdInline[] {
  const out: MdInline[] = [];
  const push = (v: string) => {
    const last = out.at(-1);
    if (last?.t === 'text') last.v += v;
    else if (v) out.push({ t: 'text', v });
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\\' && i + 1 < source.length && ESCAPABLE.test(source[i + 1]!)) {
      push(source[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '\n') {
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(source.slice(i))![0];
      const end = source.indexOf(run, i + run.length);
      if (end > 0) {
        const v = source.slice(i + run.length, end);
        out.push({ t: 'code', v: /^ .+ $/.test(v) ? v.slice(1, -1) : v });
        i = end + run.length;
        continue;
      }
      push(run);
      i += run.length;
      continue;
    }
    const link = linkAt(source, i);
    if (link) {
      out.push(link.node);
      i = link.end;
      continue;
    }
    const pair = PAIRS.find(([mark]) => source.startsWith(mark, i));
    if (pair) {
      const [mark, t] = pair;
      const end = closing(source, i, mark);
      if (end > 0) {
        out.push({ t, c: inlineNodes(source.slice(i + mark.length, end)) });
        i = end + mark.length;
        continue;
      }
      push(mark);
      i += mark.length;
      continue;
    }
    push(ch);
    i++;
  }
  return out;
}

/**
 * 1つの印・リンクが及ぶ長さの上限。閉じない印や「[」が大量に続く長文でも、読む手間が文字数の2乗に増えないようにする。
 * これより離れた閉じは、対応させない（そのままの文字として出す）。
 */
const MAX_SPAN = 2000;
/**
 * 1回の読み取りで、閉じやリンクの終わりを探して進める文字数の合計の上限。使い切ったら、残りの印やリンクは対応させず文字のまま出す。
 * 閉じない印が大量に続く長文でも、読む手間が文字数に比例する小さな量で止まる（SEC-011）。ふつうの文書では使い切らない。
 */
const SCAN_BUDGET = 2_000_000;
let budget = SCAN_BUDGET;

/** 開きの印に対応する閉じの位置。無ければ -1 */
function closing(source: string, at: number, mark: string): number {
  const inner = source[at + mark.length];
  if (inner === undefined || /\s/.test(inner)) return -1;
  // 単語の中の _ は印にしない（snake_case）
  if (mark[0] === '_' && at > 0 && /[\p{L}\p{N}]/u.test(source[at - 1]!)) return -1;
  if (budget <= 0) return -1;
  const last = Math.min(source.length - mark.length, at + MAX_SPAN);
  for (let j = at + mark.length + 1; j <= last; j++) {
    if (--budget <= 0) return -1;
    if (source[j] === '\\') {
      j++;
      continue;
    }
    if (source[j] === '`') {
      const end = source.indexOf('`', j + 1);
      if (end > 0) j = end;
      continue;
    }
    if (!source.startsWith(mark, j) || /\s/.test(source[j - 1]!)) continue;
    // ** の中の * は飛ばす
    if (mark.length === 1 && source[j + 1] === mark) {
      j++;
      continue;
    }
    if (mark[0] === '_' && /[\p{L}\p{N}]/u.test(source[j + mark.length] ?? '')) continue;
    return j;
  }
  return -1;
}

function linkAt(source: string, at: number): { node: MdInline; end: number } | null {
  const image = source.startsWith('![', at);
  if (!image && source[at] !== '[') return null;
  const open = at + (image ? 1 : 0);
  let depth = 0;
  let close = -1;
  if (budget <= 0) return null;
  for (let j = open, last = Math.min(source.length, open + MAX_SPAN); j < last; j++) {
    if (--budget <= 0) return null;
    if (source[j] === '\\') j++;
    else if (source[j] === '[') depth++;
    else if (source[j] === ']' && --depth === 0) {
      close = j;
      break;
    }
  }
  if (close < 0 || source[close + 1] !== '(') return null;
  const m = /^\(\s*<?([^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)>?(?:\s+"[^"]*")?\s*\)/.exec(source.slice(close + 1));
  if (!m) return null;
  const node: MdInline = { t: 'link', c: inlineNodes(source.slice(open + 1, close)), href: m[1]! };
  if (image) node.image = true;
  return { node, end: close + 1 + m[0].length };
}

/** 部品の見た目。使う画面の css に足す */
export const MARKDOWN_CSS = `
  .md > :first-child { margin-top: 0; }
  .md > :last-child { margin-bottom: 0; }
  .md p, .md ul, .md ol, .md pre, .md blockquote, .md table { margin: 0 0 12px; }
  .md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin: 18px 0 8px; line-height: 1.5; }
  .md h1 { font-size: 1.4em; } .md h2 { font-size: 1.25em; } .md h3 { font-size: 1.1em; } .md h4, .md h5, .md h6 { font-size: 1em; }
  .md ul, .md ol { padding-left: 1.6em; }
  .md li > p { margin: 0; }
  .md li > ul, .md li > ol { margin: 4px 0; }
  .md code { padding: 1px 6px; border-radius: 6px; background: var(--panel-raised); font-family: var(--font-mono); font-size: 0.92em; }
  .md pre { padding: 12px 14px; border-radius: 10px; background: var(--code-bg, var(--panel-raised)); overflow-x: auto; white-space: pre; line-height: 1.6; }
  .md pre code { padding: 0; background: none; }
  .md blockquote { padding: 2px 0 2px 14px; border-left: 3px solid var(--border); color: var(--text-muted); }
  .md hr { border: 0; border-top: 1px solid var(--border); margin: 16px 0; opacity: 0.6; }
  .md table { border-collapse: collapse; display: block; overflow-x: auto; }
  .md th, .md td { padding: 6px 12px; border: 1px solid var(--border); }
  .md th { background: var(--panel-raised); }
  .md .url { color: var(--text-muted); font-size: 0.9em; overflow-wrap: anywhere; }
`;

/** 読んだ形を h() の部品にする。リンク・画像の URL は文字として並べるだけ */
export function renderMarkdown(list: readonly MdBlock[]): Child[] {
  return list.map(block);
}

function block(b: MdBlock): Child {
  switch (b.t) {
    case 'p':
      return h('p', null, inline(b.c));
    case 'h':
      return h(`h${Math.min(Math.max(b.level, 1), 6)}`, null, inline(b.c));
    case 'code':
      return h('pre', null, h('code', b.lang ? { attrs: { 'data-lang': b.lang } } : null, b.v));
    case 'quote':
      return h('blockquote', null, renderMarkdown(b.c));
    case 'hr':
      return h('hr');
    case 'ul':
      return h('ul', null, b.items.map(item));
    case 'ol':
      return h('ol', b.start === 1 ? null : { attrs: { start: b.start } }, b.items.map(item));
    case 'table': {
      const align = (k: number) => (b.align[k] ? { attrs: { align: b.align[k] } } : null);
      return h(
        'table',
        null,
        h('thead', null, h('tr', null, b.head.map((c, k) => h('th', align(k), inline(c))))),
        h('tbody', null, b.rows.map((row) => h('tr', null, row.map((c, k) => h('td', align(k), inline(c)))))),
      );
    }
  }
}

/** 段落1つだけの項目は、段落で囲まない（詰めた一覧） */
function item(blocks: MdBlock[]): Child {
  const [first, ...rest] = blocks;
  return h('li', null, first?.t === 'p' ? [inline(first.c), renderMarkdown(rest)] : renderMarkdown(blocks));
}

function inline(list: readonly MdInline[]): Child[] {
  return list.map((n): Child => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return h('br');
      case 'code':
        return h('code', null, n.v);
      case 'strong':
      case 'em':
      case 'del':
        return h(n.t, null, inline(n.c));
      case 'link': {
        const label = inline(n.c);
        const shown = n.c.length === 1 && n.c[0]!.t === 'text' && n.c[0]!.v === n.href;
        return h('span', { class: n.image ? 'image' : 'link' }, n.image ? ['🖼 ', label] : label, shown ? null : h('span', { class: 'url' }, ` (${n.href})`));
      }
    }
  });
}
