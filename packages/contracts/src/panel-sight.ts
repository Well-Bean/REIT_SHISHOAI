/**
 * 右の画面が、いま何を出しているか（橋渡しの版3の tellScreen、FR-62、D-74）。
 * 画面の番号・段階・項目の名前と数だけを受ける。本人の書いた文が入る形は、はじめから通さない（SR-15）。
 */
import { s, type Infer } from './schema.ts';

const name = s.string({ pattern: /^[A-Za-z0-9_]{1,24}$/ });
const count = s.int({ min: 1, max: 99 });

/** 右の画面のボタンから AI への合図（D-76④）。another＝別の案、tidy＝本人の文を整える、short・easy・example＝短く・やさしく・例を足す */
export const PANEL_CUES = ['another', 'tidy', 'short', 'easy', 'example'] as const;
export type PanelCue = (typeof PANEL_CUES)[number];

export const PANEL_SIGHT = s.object({
  /** サービスの画面の番号（SC-05 など） */
  screen: s.string({ pattern: /^SC-[0-9]{2}$/ }),
  /** 出しているもの。SC-05 はクエスト、SC-14 は下書き、SC-09・SC-10 はスキル */
  id: s.optional(s.ulid()),
  /** その画面の中の段階 */
  step: s.optional(name),
  /** いま開いている質問 */
  item: s.optional(name),
  at: s.optional(count),
  total: s.optional(count),
  /** もう書いてある項目の名前 */
  filled: s.array(name, { max: 30 }),
  /** 合図と、押した回数。回数が変わったら、もう一度押したと分かる。2つは一緒に入れる */
  cue: s.optional(s.oneOf(PANEL_CUES)),
  n: s.optional(count),
});
export type PanelSight = Infer<typeof PANEL_SIGHT>;

/** 形を確かめて写す。watched が false（本人がその画面を見ていない）なら、AI を始める合図だけを外す（SEC-061） */
export function sightOf(value: unknown, watched = true): PanelSight | null {
  const issues: Parameters<typeof PANEL_SIGHT.parse>[2] = [];
  const sight = PANEL_SIGHT.parse(value, '', issues);
  if (issues.length > 0 || !sight || (sight.cue === undefined) !== (sight.n === undefined)) return null;
  if (watched) return sight;
  const { cue: _cue, n: _n, ...seen } = sight;
  return seen;
}

/** 名前の分かっている画面と、その中の段階。言い方は、窓では文言の一覧（panel.place.*）、AI には panel-tools.ts が持つ */
export const PANEL_PLACES = {
  'SC-01': [], 'SC-02': [], 'SC-03': [], 'SC-04': [],
  'SC-05': ['answer', 'paper', 'practice', 'choose', 'ask', 'edit', 'check', 'made', 'used'],
  'SC-06': [], 'SC-08': [], 'SC-09': [], 'SC-10': [], 'SC-12': [], 'SC-13': [],
  'SC-14': ['ideas', 'ask', 'compose'],
  'SC-15': [], 'SC-16': [], 'SC-17': [], 'SC-18': [], 'SC-19': [], 'SC-20': [], 'SC-21': [], 'SC-22': [],
} as const satisfies Record<string, readonly string[]>;
export type PanelPlace = keyof typeof PANEL_PLACES | { [K in keyof typeof PANEL_PLACES]: `${K}.${(typeof PANEL_PLACES)[K][number]}` }[keyof typeof PANEL_PLACES];

/** 開いたとき・質問が変わったときに、AI のほうから話しかける所（D-76②） */
export const PANEL_LOOKS = ['SC-04', 'SC-05.answer', 'SC-06', 'SC-08', 'SC-14.ideas'] as const satisfies readonly PanelPlace[];
export type PanelLook = (typeof PANEL_LOOKS)[number];
export function lookOf(sight: PanelSight): PanelLook | null {
  const place = placeOf(sight);
  return PANEL_LOOKS.find((p) => p === place) ?? null;
}

/** 文言を引く名前。段階が分かれば段階まで、知らない画面なら null */
export function placeOf(sight: PanelSight): PanelPlace | null {
  if (!Object.hasOwn(PANEL_PLACES, sight.screen)) return null;
  const screen = sight.screen as keyof typeof PANEL_PLACES;
  const steps: readonly string[] = PANEL_PLACES[screen];
  return (sight.step && steps.includes(sight.step) ? `${screen}.${sight.step}` : screen) as PanelPlace;
}
