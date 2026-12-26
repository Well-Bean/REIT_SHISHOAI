/**
 * 作業空間の切替（CMP-03）。下の中央に固定し、どの画面でも同じ場所にある「動かない基準」。
 * 左端にブランドの印、続けて行き先を並べ、いまの場所を aria-current で示す。押すと ui-select（行き先の id）を出す。
 */
import { define, UiElement } from './element.ts';
import { h, type Child } from './vdom.ts';

export interface DockItem {
  id: string;
  label: string;
}

export interface DockModel {
  /** 読み上げ用の名前 */
  label: string;
  /** 左端の印（押せない） */
  brand: string;
  items: readonly DockItem[];
  /** いまの行き先。どれでもないときは null */
  current: string | null;
}

export class Dock extends UiElement<DockModel> {
  static readonly tag = 'ui-dock';
  static override readonly css = `
    :host { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 10; }
    nav {
      display: flex; align-items: center; gap: 4px; padding: 6px;
      background: color-mix(in srgb, var(--panel) 88%, transparent); border: 1px solid var(--border-strong); border-radius: 999px;
      box-shadow: 0 12px 40px -12px var(--backdrop); backdrop-filter: blur(8px);
    }
    .brand { padding: 0 14px 0 16px; font-weight: 800; letter-spacing: .02em; }
    button {
      min-height: 36px; padding: 0 16px; font: inherit; font-size: 14px; font-weight: 600; color: var(--text-muted);
      background: none; border: 0; border-radius: 999px; cursor: pointer; transition: opacity .2s;
    }
    button:hover { color: var(--text); }
    button[aria-current=page] { background: var(--accent); color: var(--accent-text); }
  `;
  protected defaults(): DockModel {
    return { label: '', brand: '', items: [], current: null };
  }
  protected render(): Child {
    const { label, brand, items, current } = this.model;
    return h(
      'nav',
      { attrs: { 'aria-label': label } },
      brand && h('span', { key: 'brand', class: 'brand', attrs: { 'aria-hidden': 'true' } }, brand),
      items.map((item) =>
        h(
          'button',
          { key: item.id, attrs: { type: 'button', 'aria-current': item.id === current ? 'page' : null }, on: { click: () => this.emit('ui-select', item.id) } },
          item.label,
        ),
      ),
    );
  }
}
define(Dock);
