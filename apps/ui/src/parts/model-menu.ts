/**
 * 会話で使うモデルを選ぶ（SC-03 ⑨、D-75）。使える AI のモデルを1つの一覧に並べ、「AI を変える」と「モデルを変える」を分けない。
 * 選んだあとどうするか（その場で替える・次の依頼から別の AI で続ける）は、使う側が決める。
 */
import { EFFORTS, type EffortChoice, type ModelList, type ProviderId } from '#contracts/dto';
import { Button, Choice, TextField } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';

export interface ModelGroup {
  provider: ProviderId;
  label: string;
  /** 見出しの下の一言（いま使っている・選ぶとどうなる・いまは選べない） */
  note: string;
  list: ModelList | undefined;
  disabled: boolean;
  /** 本体の版が古いとき、その版。新しいモデルが出ないので、更新の入り口を出す */
  oldVersion: string | null;
}
/** model の空は「AI の既定」 */
export interface ModelPick {
  provider: ProviderId;
  model: string;
}
interface MenuModel {
  groups: readonly ModelGroup[];
  provider: ProviderId | null;
  /** null は「AI の既定」 */
  model: string | null;
  effort: EffortChoice;
  disabled: boolean;
}

declare global {
  interface UiEvents {
    'app-pick-model': ModelPick;
    'app-pick-effort': EffortChoice;
    /** この AI を更新したい */
    'app-update-ai': ProviderId;
  }
}

/** はじめに見せる数。残りは「ほかのモデルを見る」で開く */
const SHOWN = 3;

export class ModelMenu extends UiElement<MenuModel> {
  static readonly tag = 'app-model-menu';
  static override readonly css = `
    :host { display: block; }
    .groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px 20px; }
    section { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    h2 { margin: 0; font-size: 14px; }
    p { margin: 0 0 4px; font-size: 12px; color: var(--text-muted); }
    ui-button { display: block; }
    .update { align-self: start; }
    .hand { display: flex; align-items: end; gap: 8px; }
    .hand > :first-child { flex: 1; min-width: 0; }
    .effort { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
  `;
  readonly #open = this.state<readonly ProviderId[]>([]);
  readonly #typing = this.state<ProviderId | null>(null);
  readonly #text = this.state('');

  protected defaults(): MenuModel {
    return { groups: [], provider: null, model: null, effort: 'default', disabled: false };
  }
  protected render(): Child {
    const { groups, provider, model, effort, disabled } = this.model;
    const items = groups.find((g) => g.provider === provider)?.list?.items;
    const chosen = items?.find((m) => (model ? m.modelId === model : m.isDefault));
    const depths = chosen?.efforts.length ? chosen.efforts : EFFORTS;
    const efforts = (['default', ...EFFORTS] as const).filter((e) => e === 'default' || e === effort || depths.includes(e));
    return [
      h('div', { key: 'groups', class: 'groups' }, groups.map((g) => this.#renderGroup(g))),
      h(
        'div',
        { key: 'effort', class: 'effort' },
        h(Choice, {
          model: { label: this.t('effort.label'), value: effort, options: efforts.map((value) => ({ value, label: this.t(`effort.${value}`) })), disabled },
          on: { 'ui-change': (e) => this.emit('app-pick-effort', e.detail as EffortChoice) },
        }),
      ),
    ];
  }
  #renderGroup(group: ModelGroup): Child {
    const { provider, label, note, list, oldVersion } = group;
    const disabled = group.disabled || this.model.disabled;
    const here = provider === this.model.provider;
    const { model } = this.model;
    // 「default」は AI の既定そのものなので、「AI の既定」にまとめる
    const items = (list?.items ?? []).filter((m) => m.modelId !== 'default').map((m) => ({ id: m.modelId, label: m.isNew ? this.t('model.new', { モデル: m.displayName }) : m.displayName, isDefault: m.isDefault }));
    // 一覧に無いモデルを手で入れてあるときも、いまのモデルは見せる
    if (here && model && !items.some((m) => m.id === model)) items.unshift({ id: model, label: model, isDefault: false });
    const isChosen = (m: { id: string; isDefault: boolean }) => here && (model ? m.id === model : m.isDefault);
    const open = this.#open.value.includes(provider);
    const shown = open ? items : items.filter((m, i) => i < SHOWN || isChosen(m));
    const byDefault = here && !model && !items.some(isChosen);
    const pick = (id: string, text: string, pressed: boolean) =>
      h(Button, { key: `m-${id}`, model: { label: pressed ? `✓ ${text}` : text, look: 'option', pressed, disabled }, on: { 'ui-activate': () => this.emit('app-pick-model', { provider, model: id }) } });
    return h(
      'section',
      { key: provider, attrs: { role: 'group', 'aria-label': label } },
      h('h2', null, label),
      h('p', { key: 'note' }, note),
      oldVersion !== null && [
        h('p', { key: 'old', attrs: { role: 'status' } }, this.t('model.oldCli', { 'AI 名': label, 版: oldVersion })),
        h(Button, { key: 'update', class: 'update', model: { label: this.t('model.updateCli', { 'AI 名': label }), look: 'chip' }, on: { 'ui-activate': () => this.emit('app-update-ai', provider) } }),
      ],
      list?.stale && list.fetchedAt && h('p', { key: 'stale' }, this.t('MSG-W-005', { 日付: new Date(list.fetchedAt).toLocaleDateString('ja-JP') })),
      shown.map((m) => pick(m.id, m.label, isChosen(m))),
      (open || items.length === 0 || byDefault) && pick('', this.t('model.default'), byDefault),
      open
        ? this.#renderByHand(provider, disabled)
        : h(Button, { key: 'more', model: { label: this.t('model.more'), look: 'option', disabled }, on: { 'ui-activate': () => (this.#open.value = [...this.#open.value, provider]) } }),
    );
  }
  #renderByHand(provider: ProviderId, disabled: boolean): Child {
    if (this.#typing.value !== provider) {
      return h(Button, {
        key: 'hand',
        model: { label: this.t('model.byHand'), look: 'option', disabled },
        on: {
          'ui-activate': () => {
            this.#text.value = '';
            this.#typing.value = provider;
          },
        },
      });
    }
    const use = () => {
      const model = this.#text.value.trim();
      if (!model || disabled) return;
      this.#typing.value = null;
      this.emit('app-pick-model', { provider, model });
    };
    return h(
      'div',
      { key: 'typing', class: 'hand' },
      h(TextField, { model: { label: this.t('model.name'), value: this.#text.value, maxLength: 100 }, on: { 'ui-change': (e) => (this.#text.value = String(e.detail)), 'ui-activate': use } }),
      h(Button, { model: { label: this.t('model.use'), disabled: disabled || !this.#text.value.trim() }, on: { 'ui-activate': use } }),
    );
  }
}
define(ModelMenu);
