/**
 * 依頼を書く欄（SC-03 ⑧〜⑫）。下の段に、AI・モデル・深さや権限の札を並べ、右端に「送る」。
 * 札を押すと、欄の上にその場で設定を開く（panel）。進行中は「送る」が「止める」に替わる。
 */
import { Button, TextField } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';

export interface ComposerChip {
  key: string;
  label: string;
  /** 開閉する札なら、いま開いているか。押すだけの札は null */
  pressed: boolean | null;
  run: () => void;
}

interface ComposerModel {
  active: boolean;
  disabled: boolean;
  /** 送れたら true。送れなかったら、入力は残る */
  send: (text: string) => Promise<boolean>;
  stop: () => Promise<boolean>;
  /** 2つの AI で比べられるときだけ渡す（FR-45） */
  compare: ((text: string) => Promise<boolean>) | null;
  chips: readonly ComposerChip[];
  /** 札から開いた設定。閉じているときは null */
  panel: Child;
  /** 送る前に知らせておくこと（次の依頼から別の AI になる、など）。無ければ null */
  notice: Child;
  /** 書きかけの文。会話ごとに AppStore が持つ（D-70①）。送れたら空にするのも AppStore */
  text: string;
  change: (text: string) => void;
  /** 欄の案内。空なら、いつもの文 */
  placeholder: string;
}
const nothing = async (): Promise<boolean> => false;

export class Composer extends UiElement<ComposerModel> {
  static readonly tag = 'app-composer';
  static override readonly css = `
    :host { display: block; border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 10px 12px; background: color-mix(in srgb, var(--panel) 70%, transparent); }
    .panel { max-height: 36vh; overflow-y: auto; padding: 4px 4px 12px; margin-bottom: 8px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
    .panel .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .panel .note { margin: 0; font-size: 13px; color: var(--text-muted); }
    .notice { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; padding: 6px 12px; border: 1px solid var(--accent); border-radius: 12px; font-size: 13px; }
    .notice > :first-child { flex: 1; min-width: 0; margin: 0; }
    .bar { display: flex; align-items: center; gap: 8px; }
    .chips { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 8px; }
  `;
  static override readonly shadow = { delegatesFocus: true };
  readonly #busy = this.state(false);

  protected defaults(): ComposerModel {
    return { active: false, disabled: true, send: nothing, stop: nothing, compare: null, chips: [], panel: null, notice: null, text: '', change: () => {}, placeholder: '' };
  }
  protected render(): Child {
    const { active, disabled, chips, panel, notice, text, placeholder } = this.model;
    const busy = this.#busy.value;
    const empty = !text.trim();
    return [
      panel && h('div', { key: 'panel', class: 'panel' }, panel),
      notice && h('div', { key: 'notice', class: 'notice', attrs: { role: 'status' } }, notice),
      h(TextField, {
        key: 'text',
        model: {
          label: this.t('composer.label'),
          placeholder: placeholder || this.t('composer.placeholder'),
          multiline: true,
          value: text,
          disabled,
          busy: busy && !active,
        },
        on: { 'ui-change': (e) => this.model.change(String(e.detail)), 'ui-activate': () => this.#send() },
      }),
      h(
        'div',
        { key: 'bar', class: 'bar' },
        h(
          'div',
          { class: 'chips' },
          chips.map((chip) => h(Button, { key: chip.key, model: { label: chip.label, look: 'chip', pressed: chip.pressed }, on: { 'ui-activate': chip.run } })),
          !active &&
            this.model.compare &&
            h(Button, {
              key: 'compare',
              model: { label: this.t('compare.title'), look: 'chip', busy, disabled: disabled || empty },
              on: { 'ui-activate': () => this.#send(this.model.compare!) },
            }),
        ),
        active
          ? h(Button, { key: 'stop', model: { label: this.t('composer.stop'), busy, disabled }, on: { 'ui-activate': () => this.#during(this.model.stop) } })
          : h(Button, {
              key: 'send',
              model: { label: this.t('composer.send'), look: 'primary', busy, disabled: disabled || empty },
              on: { 'ui-activate': () => this.#send() },
            }),
      ),
    ];
  }
  #send(send = this.model.send): void {
    const { active, text } = this.model;
    if (active || !text.trim()) return;
    void this.#during(() => send(text));
  }
  async #during(work: () => Promise<boolean>): Promise<void> {
    if (this.#busy.value) return;
    this.#busy.value = true;
    await work();
    this.#busy.value = false;
  }
}
define(Composer);
