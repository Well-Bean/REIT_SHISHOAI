/** モデルと思考の深さを選ぶ（CMP-13）。会話とプロジェクトの設定で同じものを使う。 */
import { EFFORTS, type EffortChoice, type ModelList } from '#contracts/dto';
import { Button, Select, TextField } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';

export interface ModelChoice {
  /** 空は「AI の既定」 */
  model?: string;
  reasoningEffort?: EffortChoice;
}

interface PickerModel {
  list: ModelList | undefined;
  model: string | null;
  effort: EffortChoice;
  disabled: boolean;
  /** 一覧から選ぶだけにする（横の窓、FR-61） */
  listOnly: boolean;
}

declare global {
  interface UiEvents {
    'app-model': ModelChoice;
  }
}

/** 一覧に無い名前を手で入れる */
const BY_HAND = '/hand';

export class ModelPicker extends UiElement<PickerModel> {
  static readonly tag = 'app-model-picker';
  static override readonly css = `
    :host { display: block; }
    .row { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
    .row > * { flex: 0 1 auto; min-width: 0; }
    p { margin: 6px 0 0; font-size: 13px; color: var(--text-muted); }
  `;
  readonly #typing = this.state(false);
  readonly #text = this.state('');

  protected defaults(): PickerModel {
    return { list: undefined, model: null, effort: 'default', disabled: false, listOnly: false };
  }
  protected render(): Child {
    const { list, model, effort, disabled, listOnly } = this.model;
    // 「default」は AI の既定そのものなので、空の選択肢にまとめる
    const items = (list?.items ?? []).filter((m) => m.modelId !== 'default');
    const options = [
      { value: '', label: this.t('model.default') },
      ...items.map((m) => ({ value: m.modelId, label: m.isNew ? this.t('model.new', { モデル: m.displayName }) : m.displayName })),
      ...(model && !items.some((m) => m.modelId === model) ? [{ value: model, label: model }] : []),
      ...(listOnly ? [] : [{ value: BY_HAND, label: this.t('model.byHand') }]),
    ];
    const chosen = list?.items.find((m) => (model ? m.modelId === model : m.isDefault));
    const depths = chosen?.efforts.length ? chosen.efforts : EFFORTS;
    const efforts = (['default', ...EFFORTS] as const).filter((e) => e === 'default' || e === effort || depths.includes(e));
    return [
      h(
        'div',
        { class: 'row' },
        h(Select, {
          key: 'model',
          model: { label: this.t('model.label'), value: this.#typing.value ? BY_HAND : (model ?? ''), options, disabled },
          on: {
            'ui-change': (e) => {
              this.#typing.value = e.detail === BY_HAND;
              if (e.detail !== BY_HAND) this.emit('app-model', { model: String(e.detail) });
            },
          },
        }),
        h(Select, {
          key: 'effort',
          model: { label: this.t('effort.label'), value: effort, options: efforts.map((value) => ({ value, label: this.t(`effort.${value}`) })), disabled },
          on: { 'ui-change': (e) => this.emit('app-model', { reasoningEffort: e.detail as EffortChoice }) },
        }),
        this.#typing.value && [
          h(TextField, {
            key: 'name',
            model: { label: this.t('model.name'), value: this.#text.value, maxLength: 100 },
            on: { 'ui-change': (e) => (this.#text.value = String(e.detail)), 'ui-activate': () => this.#useText() },
          }),
          h(Button, { key: 'use', model: { label: this.t('model.use'), disabled: !this.#text.value.trim() }, on: { 'ui-activate': () => this.#useText() } }),
        ],
      ),
      list?.stale &&
        list.fetchedAt &&
        h('p', { key: 'stale' }, this.t('MSG-W-005', { 日付: new Date(list.fetchedAt).toLocaleDateString('ja-JP') })),
    ];
  }
  #useText(): void {
    const model = this.#text.value.trim();
    if (!model) return;
    this.#typing.value = false;
    this.emit('app-model', { model });
  }
}
define(ModelPicker);
