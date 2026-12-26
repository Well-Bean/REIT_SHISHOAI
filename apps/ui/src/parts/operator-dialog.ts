/**
 * 運営として配る（D-54）の入力の窓。鍵の組を作る・控えから戻す・通行証・照合する名前・配る。
 * パスワードと通行証の秘密は、この窓の中だけに持ち、閉じると消える。
 */
import { hasToolSets, SERVICE_DEFINITIONS, SKILL_AUDIENCES, SKILL_PACKAGE_ID, type SkillAudience } from '#contracts/desktop-link';
import { SKILL_RELEASE } from '#contracts/service';
import { Button, Select, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';

export type OperatorDialogKind = 'createKey' | 'restoreKey' | 'access' | 'names' | 'publish';
export interface OperatorValues {
  password: string;
  confirm: string;
  clientId: string;
  clientSecret: string;
  names: string;
  audience: SkillAudience;
  release: string;
  /** 道具の組の印（D-55）。空なら印なし */
  toolSetPackage: string;
}

interface OperatorDialogModel {
  kind: OperatorDialogKind;
  /** 配る Skills の名前（publish のとき） */
  skill: string;
  run: (values: OperatorValues) => Promise<void>;
}

const PASSWORD_MIN = 12;

/** 版の既定（日本時間の日付と時刻。例 2026.12.12-1430） */
export function defaultRelease(now = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString();
  return `${jst.slice(0, 10).replaceAll('-', '.')}-${jst.slice(11, 13)}${jst.slice(14, 16)}`;
}

/** 送る道具の組の印。道具の組の無い相手のときと、空のときは付けない */
export function toolSetPackage(values: OperatorValues): string | undefined {
  const value = values.toolSetPackage.trim();
  return value && hasToolSets(values.audience) ? value : undefined;
}

export class OperatorDialog extends UiOverlay<OperatorDialogModel> {
  static readonly tag = 'app-operator-dialog';
  static override readonly css = `p { margin: 0 0 12px; line-height: 1.7; color: var(--text-muted); } .fields { display: flex; flex-direction: column; gap: 12px; }`;
  readonly #values = this.state<OperatorValues>({ password: '', confirm: '', clientId: '', clientSecret: '', names: '', audience: 'all', release: defaultRelease(), toolSetPackage: '' });
  readonly #error = this.state('');
  readonly #busy = this.state(false);

  protected defaults(): OperatorDialogModel {
    return { kind: 'publish', skill: '', run: async () => {} };
  }
  protected renderTitle(): string {
    return this.t(`operator.${this.model.kind}.title`, { 名前: this.model.skill });
  }
  #field(key: keyof OperatorValues, label: string, options: { secret?: boolean; multiline?: boolean; maxLength?: number } = {}): Child {
    return h(TextField, {
      key,
      model: { label, value: this.#values.value[key], secret: options.secret ?? false, multiline: options.multiline ?? false, maxLength: options.maxLength ?? 200, busy: this.#busy.value },
      on: { 'ui-change': (e) => (this.#values.value = { ...this.#values.value, [key]: String(e.detail) }) },
    });
  }
  protected renderBody(): Child {
    const { kind } = this.model;
    const fields: Child[] = [];
    if (kind === 'createKey' || kind === 'restoreKey') {
      fields.push(this.#field('password', this.t('operator.password'), { secret: true }));
      if (kind === 'createKey') fields.push(this.#field('confirm', this.t('operator.confirm'), { secret: true }));
    } else if (kind === 'access') {
      fields.push(this.#field('clientId', this.t('operator.clientId')), this.#field('clientSecret', this.t('operator.clientSecret'), { secret: true }));
    } else if (kind === 'names') {
      fields.push(this.#field('names', this.t('operator.namesField'), { multiline: true, maxLength: 4000 }));
    } else {
      fields.push(
        h(Select, {
          key: 'audience',
          model: {
            label: this.t('operator.audience'),
            value: this.#values.value.audience,
            options: SKILL_AUDIENCES.map((a) => ({ value: a, label: a === 'all' ? this.t('operator.audience.all') : this.t('operator.audience.paid', { サービス名: SERVICE_DEFINITIONS[a].name }) })),
          },
          on: { 'ui-change': (e) => (this.#values.value = { ...this.#values.value, audience: String(e.detail) as SkillAudience }) },
        }),
        this.#field('release', this.t('operator.release'), { maxLength: 40 }),
      );
      // 道具の組の印は、道具の組を持つサービス向けのときだけ（D-55）
      if (hasToolSets(this.#values.value.audience)) fields.push(this.#field('toolSetPackage', this.t('operator.toolSetPackage', { サービス名: SERVICE_DEFINITIONS[this.#values.value.audience as Exclude<SkillAudience, 'all'>].name }), { maxLength: 64 }));
    }
    return [
      h('p', { key: 'hint' }, this.t(`operator.${kind}.hint`, { 名前: this.model.skill })),
      h('div', { key: 'fields', class: 'fields' }, fields),
      this.#error.value && h('p', { key: 'error', attrs: { role: 'alert' } }, this.#error.value),
    ];
  }
  protected override renderActions(): Child {
    return [
      h(Button, { model: { label: this.t('project.cancel') }, on: { 'ui-activate': () => this.emit('ui-dismiss') } }),
      h(Button, { model: { label: this.t(`operator.${this.model.kind}.action`), look: 'primary', busy: this.#busy.value }, on: { 'ui-activate': () => void this.#run() } }),
    ];
  }
  #check(): string {
    const v = this.#values.value;
    switch (this.model.kind) {
      case 'createKey':
        if (v.password.length < PASSWORD_MIN) return this.t('operator.passwordShort', { 最小: PASSWORD_MIN });
        return v.password === v.confirm ? '' : this.t('operator.passwordMismatch');
      case 'restoreKey':
        return v.password.length < PASSWORD_MIN ? this.t('operator.passwordShort', { 最小: PASSWORD_MIN }) : '';
      case 'access':
        return v.clientId.trim() && v.clientSecret.trim() ? '' : this.t('operator.accessMissing');
      case 'publish':
        if (!SKILL_RELEASE.test(v.release)) return this.t('operator.releaseBad');
        return toolSetPackage(v) === undefined || SKILL_PACKAGE_ID.test(toolSetPackage(v)!) ? '' : this.t('operator.toolSetBad');
      default:
        return '';
    }
  }
  async #run(): Promise<void> {
    if (this.#busy.value) return;
    const problem = this.#check();
    this.#error.value = problem;
    if (problem) return;
    this.#busy.value = true;
    try {
      await this.model.run(this.#values.value);
    } catch (error) {
      this.#error.value = errorText(error);
    } finally {
      this.#busy.value = false;
    }
  }
}
define(OperatorDialog);
