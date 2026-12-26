/**
 * ボタンで開く短いメニュー（WAI-ARIA の menu button）。
 * 開くと最初の項目へ移り、↑↓・Home・End で動き、Enter・Space で選ぶ。Esc・外を押す・選ぶと閉じて、ボタンにフォーカスを返す。
 * 選ぶと ui-select（項目の id）を出す。選べない項目は飛ばす。
 */
import { define, UiElement } from './element.ts';
import { h, type Child } from './vdom.ts';

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
}

export interface MenuModel {
  label: string;
  items: readonly MenuItem[];
  /** メニューを出す向き */
  align: 'start' | 'center' | 'end';
}

export class Menu extends UiElement<MenuModel> {
  static readonly tag = 'ui-menu';
  static override readonly css = `
    :host { position: relative; display: inline-block; }
    .open {
      min-height: 36px; padding: 0 14px; font: inherit; font-size: 13px; font-weight: 600; color: inherit;
      background: transparent; border: 1px solid var(--border-strong); border-radius: 999px; cursor: pointer;
    }
    .open[aria-expanded=true] { border-color: var(--accent); }
    [role=menu] {
      position: absolute; top: calc(100% + 6px); z-index: 20; min-width: 220px; margin: 0; padding: 6px; list-style: none;
      background: var(--panel-raised); border: 1px solid var(--border-strong); border-radius: 14px; box-shadow: 0 16px 40px -12px var(--backdrop);
    }
    .start [role=menu] { left: 0; }
    .end [role=menu] { right: 0; }
    .center [role=menu] { left: 50%; transform: translateX(-50%); }
    [role=menuitem] {
      display: block; width: 100%; min-height: 40px; padding: 0 12px; font: inherit; font-size: 14px; color: inherit; text-align: left;
      background: none; border: 0; border-radius: 10px; cursor: pointer; white-space: nowrap;
    }
    [role=menuitem]:hover, [role=menuitem]:focus-visible { background: var(--panel); outline: none; }
    [role=menuitem][aria-disabled=true] { opacity: .5; cursor: default; }
  `;
  static override readonly shadow = { delegatesFocus: true };
  readonly #open = this.state(false);

  protected defaults(): MenuModel {
    return { label: '', items: [], align: 'end' };
  }
  protected override connected(): void {
    // 外を押したら閉じる（中を押したときは、composedPath にこの部品が入る）
    this.listen(document, 'pointerdown', (event) => {
      if (this.#open.value && !event.composedPath().includes(this)) this.#open.value = false;
    });
  }
  protected override updated(): void {
    if (this.#open.value && !this.shadowRoot!.activeElement?.matches('[role=menuitem]')) this.#items()[0]?.focus();
  }
  protected render(): Child {
    const { label, items, align } = this.model;
    const open = this.#open.value;
    return h(
      'div',
      { class: align, on: { keydown: (e) => this.#key(e as KeyboardEvent) } },
      h('button', { key: 'open', class: 'open', attrs: { type: 'button', part: 'control', 'aria-haspopup': 'menu', 'aria-expanded': String(open) }, on: { click: () => (this.#open.value = !open) } }, label),
      open &&
        h(
          'div',
          { key: 'menu', attrs: { role: 'menu', 'aria-label': label } },
          items.map((item) =>
            h(
              'button',
              {
                key: item.id,
                attrs: { type: 'button', role: 'menuitem', tabindex: '-1', 'aria-disabled': item.disabled ? 'true' : null },
                on: { click: () => this.#pick(item) },
              },
              item.label,
            ),
          ),
        ),
    );
  }
  #items(): HTMLElement[] {
    return [...this.shadowRoot!.querySelectorAll<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')];
  }
  #close(): void {
    this.#open.value = false;
    this.shadowRoot!.querySelector<HTMLElement>('.open')?.focus();
  }
  #pick(item: MenuItem): void {
    if (item.disabled) return;
    this.#close();
    this.emit('ui-select', item.id);
  }
  #key(event: KeyboardEvent): void {
    if (!this.#open.value) return;
    const items = this.#items();
    const at = items.indexOf(this.shadowRoot!.activeElement as HTMLElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.#close();
    } else if (move !== undefined && items.length) {
      items[(move + items.length) % items.length]!.focus();
    } else if (event.key === 'Tab') {
      this.#open.value = false;
      return;
    } else return;
    event.preventDefault();
  }
}
define(Menu);
