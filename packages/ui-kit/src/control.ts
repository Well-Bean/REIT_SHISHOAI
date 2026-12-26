/** 押す・入れる部品の基本クラス。無効・処理中のときは、どの派生クラスでも操作が届かない。 */
import { UiElement } from './element.ts';

export interface ControlModel {
  label: string;
  disabled: boolean;
  /** 処理中。二度押しを防ぐ */
  busy: boolean;
}

export const CONTROL_DEFAULTS: ControlModel = { label: '', disabled: false, busy: false };

export abstract class UiControl<M extends ControlModel = ControlModel> extends UiElement<M> {
  static override readonly shadow = { delegatesFocus: true };
  static override readonly css: string = `
    :host { display: inline-block; }
    :where([part=control]) { font: inherit; color: inherit; min-height: 44px; }
    [part=control][aria-disabled=true] { opacity: .5; cursor: default; }
  `;

  get inactive(): boolean {
    return this.model.disabled || this.model.busy;
  }

  /** 派生クラスが操作できる要素に必ず付ける属性。フォーカスを失わないよう disabled ではなく aria-disabled を使う。 */
  protected controlAttrs(): Record<string, string | null> {
    return {
      part: 'control',
      'aria-disabled': this.inactive ? 'true' : null,
      'aria-busy': this.model.busy ? 'true' : null,
    };
  }

  protected activate(): void {
    if (!this.inactive) this.emit('ui-activate');
  }

  protected override connected(): void {
    const guard = (event: Event) => {
      if (!this.inactive) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ['click', 'beforeinput'] as const) this.listen(this, type, guard, { capture: true });
  }
}
