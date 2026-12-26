/** SC-02 の利用量の目安の月の上限（FR-34、AT-027、Phase 2）。米ドルで決め、80%を超えたら知らせる。空にすると上限なし。 */
import { Button, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';

interface UsageLimitModel {
  ai: string;
  /** いまの上限。無ければ null */
  value: number | null;
  save: (limitUsd: number | null) => Promise<void>;
}

const MAX = 100_000;

export class UsageLimitDialog extends UiOverlay<UsageLimitModel> {
  static readonly tag = 'app-usage-limit-dialog';
  static override readonly css = `p { margin: 0 0 16px; line-height: 1.7; color: var(--text-muted); }`;
  readonly #text = this.state<string | null>(null);
  readonly #error = this.state('');
  readonly #busy = this.state(false);

  protected defaults(): UsageLimitModel {
    return { ai: '', value: null, save: async () => {} };
  }
  protected renderTitle(): string {
    return this.t('usage.limit.title', { 'AI 名': this.model.ai });
  }
  #value(): string {
    return this.#text.value ?? (this.model.value === null ? '' : String(this.model.value));
  }
  protected renderBody(): Child {
    return [
      h('p', null, this.t('usage.limit.hint')),
      h(TextField, {
        model: { label: this.t('usage.limit.label'), value: this.#value(), maxLength: 9, error: this.#error.value, busy: this.#busy.value },
        on: { 'ui-change': (e) => (this.#text.value = String(e.detail)), 'ui-activate': () => void this.#save() },
      }),
    ];
  }
  protected override renderActions(): Child {
    return [
      h(Button, { model: { label: this.t('project.cancel') }, on: { 'ui-activate': () => this.emit('ui-dismiss') } }),
      h(Button, { model: { label: this.t('usage.limit.save'), look: 'primary', busy: this.#busy.value }, on: { 'ui-activate': () => void this.#save() } }),
    ];
  }
  async #save(): Promise<void> {
    if (this.#busy.value) return;
    const text = this.#value().trim().replace(/^\$/, '');
    const value = text === '' ? null : Number(text);
    if (value !== null && (!Number.isFinite(value) || value < 0.01 || value > MAX)) {
      this.#error.value = this.t('usage.limit.invalid');
      return;
    }
    this.#busy.value = true;
    this.#error.value = '';
    await this.model.save(value === null ? null : Math.round(value * 100) / 100).catch((error: unknown) => (this.#error.value = errorText(error)));
    this.#busy.value = false;
  }
}
define(UsageLimitDialog);
