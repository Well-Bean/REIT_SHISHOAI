/** 元に戻せない操作の前の確認（CMP-08） */
import { Button, Checkbox } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';

interface ConfirmModel {
  title: string;
  text: string;
  action: string;
  /** 空なら「やめる」 */
  cancel: string;
  /** 一緒に選べること。空なら出さない */
  option: string;
  run: (option: boolean) => Promise<void>;
}

export class ConfirmDialog extends UiOverlay<ConfirmModel> {
  static readonly tag = 'app-confirm-dialog';
  static override readonly css = `p { margin: 0; line-height: 1.7; }`;
  readonly #busy = this.state(false);
  readonly #option = this.state(false);

  protected defaults(): ConfirmModel {
    return { title: '', text: '', action: '', cancel: '', option: '', run: async () => {} };
  }
  protected renderTitle(): string {
    return this.model.title;
  }
  protected renderBody(): Child {
    const { text, option } = this.model;
    return [
      h('p', null, text),
      option && h(Checkbox, { model: { label: option, checked: this.#option.value }, on: { 'ui-change': (e) => (this.#option.value = e.detail === true) } }),
    ];
  }
  protected override renderActions(): Child {
    return [
      h(Button, { model: { label: this.model.cancel || this.t('project.cancel') }, on: { 'ui-activate': () => this.emit('ui-dismiss') } }),
      h(Button, { model: { label: this.model.action, look: 'primary', busy: this.#busy.value }, on: { 'ui-activate': () => void this.#run() } }),
    ];
  }
  async #run(): Promise<void> {
    this.#busy.value = true;
    await this.model.run(this.#option.value);
    this.#busy.value = false;
  }
}
define(ConfirmDialog);
