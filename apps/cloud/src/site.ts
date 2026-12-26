/**
 * トップの LP（D-59、API-UPD-06・07）。LP の HTML は運営が作り（元は非公開リポジトリ REIT_SHISHOAI_LP、docs/lp.md）、scripts/site-publish.ts で置き場（R2 の site/）へ載せる。
 * Worker は LP の中の目印をダウンロードの部分に置き換えて返す。ここは Worker と載せる道具の両方が使う（Workers の仕組みに依存しない）。
 *
 * 置き場の中身：
 * - site/images/{name} … LP の写真（先に載せる）
 * - site/index.html     … LP（次に載せる）
 * - site/site.json      … HTML の指紋と、中のスクリプトの指紋（最後に載せる。これが切り替えの合図）
 * HTML の指紋が site.json と合わないあいだ（載せている途中・道具を通さずに置いた HTML）は、LP を出さずに今のダウンロードページを返す。
 */

/** ダウンロードの部分を差し込む場所。LP に1つだけ置く */
export const SITE_MARKER = '<!-- SHISHOAI:DOWNLOAD -->';
/** LP のボタンの行き先（ダウンロードの部分の id） */
export const SITE_ANCHOR = 'download';
export const SITE_KEYS = { html: 'site/index.html', meta: 'site/site.json', images: 'site/images/' } as const;
/** LP の HTML の大きさの上限（写真は別のファイル） */
export const SITE_HTML_MAX = 1024 * 1024;
/** 写真1枚の大きさの上限 */
export const SITE_IMAGE_MAX = 5 * 1024 * 1024;

/** 写真の名前：英数字・点・下線・ハイフンだけ。svg は中にスクリプトを持てるので受けない */
const IMAGE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** 写真の名前なら種類（content-type）を返す。受けない名前は null */
export function imageType(name: string): string | null {
  if (!IMAGE_NAME.test(name) || name.includes('..')) return null;
  const ext = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
  return ext ? (IMAGE_TYPES[ext] ?? null) : null;
}

export interface SiteMeta {
  /** LP の HTML の指紋（SHA-256、base64） */
  html: string;
  /** LP の中のスクリプトの指紋（CSP の 'sha256-…' の形） */
  scripts: string[];
}

const HASH = /^[A-Za-z0-9+/]{43}=$/;
const SCRIPT_HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;

/** site.json を読む。形が違えば null（LP を出さない） */
export function parseSiteMeta(text: string): SiteMeta | null {
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== 'object' || value === null) return null;
    const { html, scripts } = value as Record<string, unknown>;
    if (typeof html !== 'string' || !HASH.test(html)) return null;
    if (!Array.isArray(scripts) || scripts.length > 50 || !scripts.every((s) => typeof s === 'string' && SCRIPT_HASH.test(s))) return null;
    return { html, scripts: scripts as string[] };
  } catch {
    return null;
  }
}

function base64(bytes: ArrayBuffer): string {
  let text = '';
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text);
}

export async function sha256(text: string): Promise<string> {
  return base64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

interface Script {
  attrs: string;
  body: string;
}
function scriptsOf(html: string): Script[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ attrs: m[1] ?? '', body: m[2] ?? '' }));
}

/**
 * LP の中のスクリプトの指紋（CSP の形）。同じ中身は1つにまとめる。
 * ブラウザは HTML を読むときに改行（CRLF・CR）を LF にそろえてから指紋を取るので、Windows で保存した HTML でも合うように同じくそろえる。
 */
export async function scriptHashes(html: string): Promise<string[]> {
  const hashes = await Promise.all(scriptsOf(html).map(async (s) => `sha256-${await sha256(s.body.replace(/\r\n?/g, '\n'))}`));
  return [...new Set(hashes)];
}

/** 載せてよい LP か確かめる。問題が無ければ空の配列 */
export function inspectSite(html: string): string[] {
  const problems: string[] = [];
  if (new TextEncoder().encode(html).byteLength > SITE_HTML_MAX) problems.push(`HTML が大きすぎます（${SITE_HTML_MAX / 1024}KB まで。写真は images/ に分けてください）`);
  const markers = html.split(SITE_MARKER).length - 1;
  if (markers !== 1) problems.push(`ダウンロードを出す目印 ${SITE_MARKER} を、LP の中にちょうど1つ置いてください（いま ${markers} 個）`);
  if (!new RegExp(`href\\s*=\\s*["']#${SITE_ANCHOR}["']`).test(html)) problems.push(`ダウンロードのボタンの行き先が見つかりません。ボタンの href を "#${SITE_ANCHOR}" にしてください`);
  if (new RegExp(`\\sid\\s*=\\s*["']${SITE_ANCHOR}["']`, 'i').test(html)) problems.push(`id="${SITE_ANCHOR}" は差し込む部分が使います。LP の中では別の id にしてください`);
  for (const s of scriptsOf(html)) {
    if (/\bsrc\s*=/i.test(s.attrs)) problems.push('外から読むスクリプト（<script src=…>）は使えません。LP の中に書いてください');
  }
  // 安全設定で止まり、動かないもの
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) problems.push('onclick などの属性に書いたスクリプトは動きません。<script> の中に書いてください');
  if (/javascript:/i.test(html)) problems.push('javascript: のリンクは動きません');
  if (/<(iframe|object|embed|base|form)\b/i.test(html)) problems.push('iframe・object・embed・base・form は使えません');
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
    if (/rel\s*=\s*["'][^"']*(stylesheet|preload|modulepreload)/i.test(tag) && !href.startsWith('https://fonts.googleapis.com/')) {
      problems.push(`読めない場所の CSS です：${href}（書体は Google Fonts だけ使えます）`);
    }
  }
  for (const m of html.matchAll(/<(img|source)\b[^>]*\s(src|srcset)\s*=\s*["']([^"']*)["']/gi)) {
    const src = m[3] ?? '';
    if (!/^(images\/|\/images\/|data:image\/)/.test(src)) problems.push(`読めない場所の写真です：${src}（images/ に入れてください）`);
  }
  for (const m of html.matchAll(/url\(\s*["']?([^"')]*)/gi)) {
    const src = m[1] ?? '';
    if (/^(https?:)?\/\//i.test(src) && !src.startsWith('https://fonts.gstatic.com/')) problems.push(`読めない場所のファイルです：${src}`);
  }
  return [...new Set(problems)];
}

/** LP の安全設定（D-59④）：スクリプトは指紋の合うものだけ、書体は Google Fonts だけ、写真は同じ場所と data: だけ */
export function siteCsp(meta: SiteMeta): string {
  const script = meta.scripts.length > 0 ? meta.scripts.map((h) => `'${h}'`).join(' ') : "'none'";
  return [
    "default-src 'none'",
    `script-src ${script}`,
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** 目印（最初の1つ）をダウンロードの部分に置き換える。目印が無ければ null */
export function insertDownload(html: string, section: string): string | null {
  const at = html.indexOf(SITE_MARKER);
  if (at < 0) return null;
  return html.slice(0, at) + section + html.slice(at + SITE_MARKER.length);
}
