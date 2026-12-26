/**
 * SC-02 の AI の入れ方（計画 B）。公式の1行と、入れる → サインイン → 確かめるの3つの手順を見せる。
 * 1行は Runtime が AI の定義から決めたもので、画面では変えられない。押すと見える窓で動き、入ると自動で見つかる
 */
import type { AiConnection } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';

interface InstallGuideModel {
  ai: AiConnection | null;
  /** 開いたときの版（入っていなければ null）。替われば入ったと分かる */
  from: string | null;
  /** 開いたときの状態。版が同じでも、使えない状態から使える状態になれば入ったと分かる（Runtime と同じ決まり） */
  fromStatus: AiConnection['versionStatus'];
  /** 公式の1行を見える窓で動かす */
  install: () => Promise<void>;
  /** 公式の手順のページを開く（1行で入らないときの道） */
  openGuide: () => Promise<void>;
  /** 入ったあと、次の手順（サインイン）へ進む */
  next: () => void;
}

export class InstallGuideDialog extends UiOverlay<InstallGuideModel> {
  static readonly tag = 'app-install-guide-dialog';
  static override readonly css = `
    p { margin: 0 0 12px; line-height: 1.7; }
    .plan { padding: 10px 14px; border: 1px solid var(--border-strong); border-radius: 12px; }
    ol { margin: 0 0 12px; padding: 0; list-style: none; line-height: 1.8; }
    .line { display: block; margin: 0 0 12px; padding: 10px 14px; font-family: var(--font-mono, monospace); font-size: 13px; overflow-wrap: anywhere; background: color-mix(in srgb, var(--panel) 70%, transparent); border: 1px solid var(--border); border-radius: 10px; user-select: text; }
    .muted { color: var(--text-muted); font-size: 13px; }
    .problem { color: var(--danger); }
  `;
  readonly #busy = this.state(false);
  readonly #error = this.state('');

  protected defaults(): InstallGuideModel {
    return { ai: null, from: null, fromStatus: 'not_found', install: async () => {}, openGuide: async () => {}, next: () => {} };
  }
  /** 入った（版が替わり、動く版になった） */
  #done(): boolean {
    const { ai, from, fromStatus } = this.model;
    if (!ai || ai.installing || (ai.versionStatus !== 'ok' && ai.versionStatus !== 'old')) return false;
    return ai.cliVersion !== from || (fromStatus !== 'ok' && ai.versionStatus === 'ok');
  }
  protected renderTitle(): string {
    return this.t('ai.install.title', { 'AI 名': this.model.ai?.label ?? '' });
  }
  protected renderBody(): Child {
    const { ai } = this.model;
    if (!ai) return null;
    if (this.#done()) return h('p', { attrs: { role: 'status' } }, this.t(ai.usable ? 'ai.install.doneUsable' : 'ai.install.done', { 'AI 名': ai.label, 版: ai.cliVersion ?? '' }));
    const update = ai.versionStatus !== 'not_found';
    return [
      // 有料の契約が要ることは、入れる前に出す（入れてからサインインで気づかせない）
      h('p', { class: 'plan' }, this.t(`ai.install.plan.${ai.provider}`)),
      h(
        'ol',
        null,
        h('li', null, this.t(update ? 'ai.install.step1Update' : 'ai.install.step1')),
        h('li', null, this.t('ai.install.step2')),
        h('li', null, this.t('ai.install.step3')),
      ),
      ai.installCommand && [h('p', { class: 'muted' }, this.t('ai.install.lineLabel')), h('code', { class: 'line' }, ai.installCommand)],
      ai.installing && h('p', { attrs: { role: 'status' } }, this.t('ai.install.waiting', { 'AI 名': ai.label })),
      this.#error.value && h('p', { class: 'problem', attrs: { role: 'alert' } }, this.#error.value),
    ];
  }
  protected override renderActions(): Child {
    const { ai } = this.model;
    if (this.#done()) {
      return h(Button, { model: { label: this.t(ai?.usable ? 'ai.install.close' : 'ai.install.toSignin'), look: 'primary' }, on: { 'ui-activate': () => this.model.next() } });
    }
    const update = ai?.versionStatus !== 'not_found';
    return [
      h(Button, { model: { label: this.t('ai.install.official') }, on: { 'ui-activate': () => void this.model.openGuide() } }),
      h(Button, {
        model: {
          label: this.t(ai?.installing ? 'ai.install.again' : update ? 'ai.install.runUpdate' : 'ai.install.run'),
          look: 'primary',
          disabled: !ai?.installCommand,
          busy: this.#busy.value,
        },
        on: { 'ui-activate': () => void this.#install() },
      }),
    ];
  }
  async #install(): Promise<void> {
    if (this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    await this.model.install().catch((error: unknown) => (this.#error.value = errorText(error)));
    this.#busy.value = false;
  }
}
define(InstallGuideDialog);
