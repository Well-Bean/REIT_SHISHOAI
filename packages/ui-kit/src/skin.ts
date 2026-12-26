/** スキンの唯一の入口。部品は色や丸みを直接書かず、この名前の CSS 変数だけを使う。 */
export const SKIN_TOKENS = [
  'bg', 'glow', 'glow-mid', 'ring', 'core', 'panel', 'panel-raised', 'code-bg', 'border', 'border-strong', 'backdrop',
  'text', 'text-muted', 'accent', 'accent-text', 'added', 'removed', 'danger', 'radius', 'font', 'font-mono',
] as const;
export type SkinToken = (typeof SKIN_TOKENS)[number];
export type Scheme = 'light' | 'dark';
/** 今日の段取りの灯りの並べ方（2.4.11）。スキンが変えてよい並びはこれだけ */
export const GATE_LAYOUTS = ['arch', 'line'] as const;
export type GateLayout = (typeof GATE_LAYOUTS)[number];

export interface SkinColors {
  scheme: Scheme;
  tokens: Record<SkinToken, string>;
}
export interface Skin extends SkinColors {
  id: string;
  name: string;
  gate: GateLayout;
  /** OS のライト／ダークに合わせて切り替える、もう一方の組 */
  alt?: SkinColors;
}

export function applySkin(colors: SkinColors, root: HTMLElement = document.documentElement): void {
  root.style.setProperty('color-scheme', colors.scheme);
  for (const token of SKIN_TOKENS) root.style.setProperty(`--${token}`, colors.tokens[token]);
}

/** OS の明るさに合う組。組が無ければスキンのまま */
export function colorsFor(skin: Skin, os: Scheme, followOs: boolean): SkinColors {
  return followOs && skin.alt && skin.scheme !== os && skin.alt.scheme === os ? skin.alt : skin;
}

/** WCAG の明るさの比。#rrggbb だけを扱う */
export function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

const COLOR = /^#[0-9a-f]{6}$/i;
/** 色の変数。文字と背景の組で AA を確かめる */
const COLOR_TOKENS: readonly SkinToken[] = [
  'bg', 'glow', 'glow-mid', 'ring', 'panel', 'panel-raised', 'code-bg', 'border', 'border-strong', 'text', 'text-muted', 'accent', 'accent-text', 'added', 'removed', 'danger',
];
const READABLE: readonly (readonly [SkinToken, SkinToken])[] = [
  ['text', 'bg'], ['text', 'panel'], ['text', 'panel-raised'], ['text-muted', 'bg'], ['text-muted', 'panel'], ['text-muted', 'panel-raised'],
  ['text-muted', 'code-bg'], ['accent-text', 'accent'], ['accent', 'bg'], ['added', 'code-bg'], ['removed', 'code-bg'], ['danger', 'panel'],
];
/** 値に使ってよい関数。url() や expression() は外から読み込めるので通さない */
const FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'radial-gradient', 'linear-gradient']);
const KEYS = new Set(['id', 'name', 'scheme', 'gate', 'tokens', 'alt']);

function checkColors(where: string, value: unknown): string[] {
  const problems: string[] = [];
  const colors = value as Partial<SkinColors> | null;
  if (!colors || typeof colors !== 'object') return [`${where}：形が違います`];
  if (colors.scheme !== 'light' && colors.scheme !== 'dark') problems.push(`${where}.scheme：light か dark にしてください`);
  const tokens = (colors.tokens ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(tokens)) if (!(SKIN_TOKENS as readonly string[]).includes(name)) problems.push(`${where}.${name}：知らない変数です`);
  for (const name of SKIN_TOKENS) {
    const v = tokens[name];
    if (typeof v !== 'string' || v.length === 0 || v.length > 200) {
      problems.push(`${where}.${name}：ありません`);
      continue;
    }
    // 宣言を閉じる・抜け出す・外へつなぐ文字
    if (/[;{}<>\\@`]|\/\*|:\s*\/\/|!important/i.test(v)) problems.push(`${where}.${name}：使えない文字があります`);
    for (const [, fn] of v.matchAll(/([a-z-]+)\s*\(/gi)) if (!FUNCTIONS.has(fn!.toLowerCase())) problems.push(`${where}.${name}：${fn}() は使えません`);
    if ((v.match(/["']/g)?.length ?? 0) % 2 !== 0) problems.push(`${where}.${name}：引用符が閉じていません`);
    if (COLOR_TOKENS.includes(name) && !COLOR.test(v)) problems.push(`${where}.${name}：#rrggbb で書いてください`);
  }
  if (problems.length > 0) return problems;
  const t = tokens as Record<SkinToken, string>;
  for (const [fg, bg] of READABLE) {
    const ratio = contrast(t[fg], t[bg]);
    if (ratio < 4.5) problems.push(`${where}：${fg} と ${bg} の差が ${ratio.toFixed(2)}（4.5 以上が必要）`);
  }
  return problems;
}

/** 運営がスキンを出す前の点検（NFR-6・SR-16・AT-040）。問題が無ければ空 */
export function checkSkin(value: unknown): string[] {
  const skin = value as Partial<Skin> | null;
  if (!skin || typeof skin !== 'object') return ['スキンの形が違います'];
  const problems: string[] = [];
  for (const key of Object.keys(skin)) if (!KEYS.has(key)) problems.push(`${key}：知らない項目です`);
  if (typeof skin.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(skin.id)) problems.push('id：英小文字・数字・ハイフンで40文字まで');
  if (typeof skin.name !== 'string' || !/^[^<>{};\\]{1,20}$/.test(skin.name)) problems.push('name：1〜20文字');
  if (!(GATE_LAYOUTS as readonly unknown[]).includes(skin.gate)) problems.push(`gate：${GATE_LAYOUTS.join('・')} のどれか`);
  problems.push(...checkColors(skin.id ?? 'skin', skin));
  if (skin.alt !== undefined) {
    problems.push(...checkColors(`${skin.id}.alt`, skin.alt));
    if (skin.alt?.scheme === skin.scheme) problems.push('alt：scheme をもう一方にしてください');
  }
  return problems;
}
