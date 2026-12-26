/**
 * 作業空間へ移るキー（⌘／Ctrl＋1〜3、2.4.3、DP-8）。1 が SHISHOAI、2 が SODATEAI、3 が TSUGIMO（SC-05・06 の遷移元）。
 * SHISHOAI の画面とサービスの画面は別々にキーを受けるので、決め方だけをここに1つ置く。
 */
import type { UsageMode } from './dto.ts';

const WORKSPACE_KEYS: Readonly<Record<string, UsageMode>> = { '1': 'shishoai', '2': 'sodateai', '3': 'tsugimo' };

export interface KeyPress {
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  /** 押したままの繰り返し */
  repeat: boolean;
}

/** 移る先の作業空間。作業空間のキーでなければ null */
export function workspaceOfKey(press: KeyPress): UsageMode | null {
  if (press.control === press.meta || press.alt || press.shift || press.repeat) return null;
  return Object.hasOwn(WORKSPACE_KEYS, press.key) ? WORKSPACE_KEYS[press.key]! : null;
}
