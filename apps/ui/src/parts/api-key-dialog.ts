/** SC-02 の API キーの登録。キーはこの窓の中だけに持ち、閉じると消える。 */
import { API_KEY_LENGTH } from '#contracts/methods';
import { Button, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';

interface ApiKeyModel {
  ai: string;
  save: (apiKey: string) => Promise<void>;
}

export class ApiKeyDialog extends UiOverlay<ApiKeyModel> {
  static readonly tag = 'app-api-key-dialog';
  static override readonly css = `p { margin: 0 0 16px; line-height: 1.7; color: var(--text-muted); }`;
  readonly #key = this.state('');
  readonly #error = this.state('');
  readonly #busy = this.state(false);

  protected defaults(): ApiKeyModel {
    return { ai: '', save: async () => {} };
  }
  protected renderTitle(): string {
    return this.t('ai.keyButton', { 'AI 名': this.model.ai });
  }
  protected renderBody(): Child {
    return [
      h('p', null, this.t('ai.keyHint')),
      h(TextField, {
        model: { label: this.t('ai.key'), value: this.#key.value, secret: true, maxLength: API_KEY_LENGTH.max, error: this.#error.value, busy: this.#busy.value },
        on: { 'ui-change': (e) => (this.#key.value = String(e.detail)), 'ui-activate': () => void this.#save() },
      }),
    ];
  }
  protected override renderActions(): Child {
    return [
      h(Button, { model: { label: this.t('project.cancel') }, on: { 'ui-activate': () => this.emit('ui-dismiss') } }),
      h(Button, {
        model: { label: this.t('ai.keySave'), look: 'primary', disabled: !this.#key.value.trim(), busy: this.#busy.value },
        on: { 'ui-activate': () => void this.#save() },
      }),
    ];
  }
  async #save(): Promise<void> {
    const key = this.#key.value.trim();
    if (!key || this.#busy.value) return;
    const { min, max } = API_KEY_LENGTH;
    if (key.length < min) {
      this.#error.value = this.t('MSG-E-003', { 項目名: this.t('ai.key'), 最小: min, 最大: max });
      return;
    }
    this.#busy.value = true;
    this.#error.value = '';
    await this.model.save(key).catch((error: unknown) => (this.#error.value = errorText(error)));
    this.#busy.value = false;
  }
}
define(ApiKeyDialog);
