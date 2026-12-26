/**
 * 並びを見せる部品の基本クラス。
 * rowHeight を決めると、見えている行だけを作る（何万行でも重くならない）。決めないと、高さの違う項目をそのまま並べる。
 * selectable にすると、矢印・Home・End・Enter で選べる一覧になる。
 */
import { UiElement } from './element.ts';
import { h, type Child, type VNode } from './vdom.ts';

export interface CollectionModel<T> {
  items: readonly T[];
  label: string;
  selectedKey: string | null;
}

const OVERSCAN = 8;

export abstract class UiCollection<T, M extends CollectionModel<T> = CollectionModel<T>> extends UiElement<M> {
  static override readonly css: string = `
    :host { display: block; min-height: 0; }
    .list { height: 100%; overflow: auto; position: relative; }
    .list.auto > .item { content-visibility: auto; contain-intrinsic-size: auto 80px; }
    .list.rows > .item { position: absolute; left: 0; right: 0; overflow: hidden; }
    .spacer { width: 1px; }
  `;

  protected readonly rowHeight: number | null = null;
  protected readonly selectable: boolean = false;
  /** 選べない一覧の役割（list・log など） */
  protected readonly listRole: string = 'list';

  readonly #active = this.state<string | null>(null);
  readonly #top = this.state(0);
  readonly #height = this.state(600);

  protected abstract keyOf(item: T, index: number): string;
  protected abstract renderItem(item: T, index: number): Child;
  protected renderEmpty(): Child {
    return null;
  }
  protected itemClass(_item: T): string {
    return '';
  }

  protected override connected(): void {
    const observer = new ResizeObserver(() => (this.#height.value = this.clientHeight));
    observer.observe(this);
    this.addCleanup(() => observer.disconnect());
  }

  /** スクロールする要素 */
  get viewport(): HTMLElement | null {
    return this.find('.list');
  }

  get #activeIndex(): number {
    const key = this.#active.value ?? this.model.selectedKey;
    return this.model.items.findIndex((item, i) => this.keyOf(item, i) === key);
  }

  protected override render(): Child {
    const { items, label } = this.model;
    const row = this.rowHeight;
    const active = this.selectable ? this.#activeIndex : -1;
    const from = row ? Math.max(0, Math.floor(this.#top.value / row) - OVERSCAN) : 0;
    const to = row ? Math.min(items.length, Math.ceil((this.#top.value + this.#height.value) / row) + OVERSCAN) : items.length;
    const visible: VNode[] = [];
    for (let i = from; i < to; i++) visible.push(this.#renderRow(items[i]!, i, i === active));
    return h(
      'div',
      {
        class: `list ${row ? 'rows' : 'auto'}`,
        attrs: {
          role: this.selectable ? 'listbox' : this.listRole,
          'aria-label': label,
          tabindex: 0,
          'aria-activedescendant': active >= from && active < to ? `i${active}` : null,
        },
        on: {
          scroll: (e) => {
            if (row) this.#top.value = (e.currentTarget as HTMLElement).scrollTop;
          },
          keydown: (e) => this.#keydown(e),
          blur: () => (this.#active.value = null),
        },
      },
      items.length === 0 && this.renderEmpty(),
      visible,
      row && h('div', { key: '/spacer', class: 'spacer', attrs: { 'aria-hidden': 'true' } }),
    );
  }

  #renderRow(item: T, index: number, active: boolean): VNode {
    const key = this.keyOf(item, index);
    return h(
      'div',
      {
        key,
        class: ['item', this.itemClass(item), active && 'active'].filter(Boolean).join(' '),
        attrs: {
          id: `i${index}`,
          'data-index': index,
          role: this.selectable ? 'option' : this.listRole === 'list' ? 'listitem' : null,
          'aria-selected': this.selectable ? String(key === this.model.selectedKey) : null,
          'aria-setsize': this.rowHeight ? this.model.items.length : null,
          'aria-posinset': this.rowHeight ? index + 1 : null,
        },
        on: this.selectable ? { click: () => this.emit('ui-select', key) } : {},
      },
      this.renderItem(item, index),
    );
  }

  protected override updated(): void {
    const row = this.rowHeight;
    if (!row) return;
    this.find('.spacer')!.style.height = `${this.model.items.length * row}px`;
    for (const el of this.root.querySelectorAll<HTMLElement>('.item')) {
      el.style.height = `${row}px`;
      el.style.top = `${Number(el.dataset['index']) * row}px`;
    }
  }

  #keydown(event: KeyboardEvent): void {
    const { items } = this.model;
    if (!this.selectable || items.length === 0 || event.isComposing) return;
    const now = this.#activeIndex;
    const last = items.length - 1;
    const moves: Record<string, number> = { ArrowDown: Math.min(last, now + 1), ArrowUp: Math.max(0, now - 1), Home: 0, End: last };
    const next = moves[event.key];
    if (next !== undefined) {
      event.preventDefault();
      this.#active.value = this.keyOf(items[next]!, next);
      this.#reveal(next);
    } else if ((event.key === 'Enter' || event.key === ' ') && now >= 0) {
      event.preventDefault();
      this.emit('ui-select', this.keyOf(items[now]!, now));
    }
  }

  #reveal(index: number): void {
    const list = this.viewport!;
    const row = this.rowHeight;
    if (!row) return this.find(`#i${index}`)?.scrollIntoView({ block: 'nearest' });
    const top = index * row;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + row > list.scrollTop + list.clientHeight) list.scrollTop = top + row - list.clientHeight;
  }
}
