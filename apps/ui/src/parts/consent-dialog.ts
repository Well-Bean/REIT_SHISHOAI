/**
 * SC-01 手順1：匿名の利用計測の同意（FR-25、AT-062）。
 * 「協力しない」「協力する」は同じ見た目・同じ大きさで並べ、どちらかを押すまで何も送らない。
 */
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';

interface ConsentModel {
  decide: (consent: boolean) => Promise<void>;
}

export class ConsentDialog extends UiOverlay<ConsentModel> {
  static readonly tag = 'app-consent-dialog';
  static override readonly css = `
    p { margin: 0 0 12px; line-height: 1.7; }
    .lists { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    h3 { margin: 0 0 6px; font-size: 15px; }
    ul { margin: 0; padding-left: 20px; line-height: 1.7; color: var(--text-muted); }
    .actions { justify-content: center; }
    .actions > * { flex: 0 1 220px; }
  `;
  readonly #busy = this.state(false);

  protected defaults(): ConsentModel {
    return { decide: async () => {} };
  }
  protected renderTitle(): string {
    return this.t('consent.title');
  }
  protected renderBody(): Child {
    return [
      h('p', { key: 'lead' }, this.t('consent.lead')),
      h(
        'div',
        { key: 'lists', class: 'lists' },
        h('section', null, h('h3', null, this.t('consent.send')), h('ul', null, ['1', '2', '3'].map((n) => h('li', { key: n }, this.t(`consent.send.${n}`))))),
        h('section', null, h('h3', null, this.t('consent.never')), h('ul', null, ['1', '2', '3'].map((n) => h('li', { key: n }, this.t(`consent.never.${n}`))))),
      ),
      h('p', { key: 'later' }, this.t('consent.later')),
    ];
  }
  protected override renderActions(): Child {
    const busy = this.#busy.value;
    // 同じ重み：どちらも同じ見た目（主ボタンにしない、R-47）
    return [
      h(Button, { key: 'no', model: { label: this.t('consent.no'), disabled: busy }, on: { 'ui-activate': () => void this.#decide(false) } }),
      h(Button, { key: 'yes', model: { label: this.t('consent.yes'), disabled: busy }, on: { 'ui-activate': () => void this.#decide(true) } }),
    ];
  }
  async #decide(consent: boolean): Promise<void> {
    this.#busy.value = true;
    await this.model.decide(consent);
    this.#busy.value = false;
  }
}
define(ConsentDialog);
