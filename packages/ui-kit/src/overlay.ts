/** 重ねて出すものの基本クラス。置くと開き、外すと閉じて、フォーカスを元の場所に返す。 */
import { UiElement } from './element.ts';
import { h, type Child } from './vdom.ts';

/** 開いている modal。キー操作は一番上だけが受け取る。 */
const stack: HTMLElement[] = [];

/** 後ろの操作を止める窓が開いているか */
export function modalOpen(): boolean {
  return stack.length > 0;
}

function focusedElement(): HTMLElement | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el instanceof HTMLElement && el !== document.body ? el : null;
}

export abstract class UiOverlay<M extends object = object> extends UiElement<M> {
  /** false にすると、後ろの操作を止めない知らせになる */
  static readonly modal: boolean = true;
  static override readonly css: string = `
    dialog {
      color: inherit; background: var(--panel); border: 1px solid var(--accent); border-radius: 26px;
      padding: 30px 34px; width: min(640px, calc(100vw - 48px)); max-height: calc(100vh - 48px); overflow: auto; box-sizing: border-box;
      box-shadow: 0 0 0 1px var(--accent), 0 0 90px color-mix(in srgb, var(--accent) 25%, transparent), 0 40px 90px color-mix(in srgb, black 60%, transparent);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 10px; font-size: 22px; font-weight: 800; outline: none; }
    .actions { display: flex; justify-content: flex-end; gap: 12px; margin-top: 18px; }
  `;

  #returnTo: HTMLElement | null = null;

  protected abstract renderTitle(): string;
  protected abstract renderBody(): Child;
  protected renderActions(): Child {
    return null;
  }
  /** 一番上にあるときのキー操作。Esc は基本クラスが受け持つ。 */
  protected keydown(_event: KeyboardEvent): void {}

  get #modal(): boolean {
    return (this.constructor as typeof UiOverlay).modal;
  }

  protected override render(): Child {
    const title = this.renderTitle();
    const actions = this.renderActions();
    return h(
      'dialog',
      {
        attrs: this.#modal ? { 'aria-labelledby': 'title', closedby: 'none' } : { popover: 'manual', role: 'status' },
        on: { cancel: (e) => e.preventDefault() },
      },
      // 最初のフォーカスは見出しに置く。開いた直後の Enter で「許可」などを押してしまわないため
      title && h('h2', { attrs: { id: 'title', tabindex: -1, autofocus: true } }, title),
      this.renderBody(),
      actions && h('div', { class: 'actions' }, actions),
    );
  }

  protected override connected(): void {
    if (!this.#modal) return;
    this.#returnTo = focusedElement();
    stack.push(this);
    this.listen(document, 'keydown', (event) => {
      if (stack.at(-1) !== this || event.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        this.emit('ui-dismiss');
      } else this.keydown(event);
    });
  }

  protected override updated(): void {
    const dialog = this.find<HTMLDialogElement>('dialog')!;
    if (this.#modal) {
      if (!dialog.open) dialog.showModal();
    } else if (!dialog.matches(':popover-open')) dialog.showPopover();
  }

  protected override disconnected(): void {
    const index = stack.indexOf(this);
    if (index < 0) return;
    stack.splice(index, 1);
    this.#returnTo?.focus();
    this.#returnTo = null;
  }
}
