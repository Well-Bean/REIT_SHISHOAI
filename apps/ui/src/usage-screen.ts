/**
 * SC-14 使い方を選ぶ（FR-40・41、2.4.10）。普段使い・SODATEAI・TSUGIMO のどれを出すか。
 * 入口が分からない初回に1度だけ出し、あとは設定から開く。外してもデータとログインは消さない（MSG-C-008）。
 */
import { USAGE_MODES, type UsageMode } from '#contracts/dto';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { availableModes, type AppState, type AppStore } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';

interface UsageModel {
  state: AppState | null;
  store: AppStore | null;
  /** 初回（はじめる）か、設定から開いたか */
  from: 'first' | 'settings';
}

declare global {
  interface UiEvents {
    'app-usage-done': void;
  }
}

export class UsageScreen extends UiScreen<UsageModel> {
  static readonly tag = 'app-usage-screen';
  static override readonly css = `
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 16px; margin: 0; padding: 0; border: 0; }
    .cards legend { margin-bottom: 10px; color: var(--text-muted); font-size: 14px; }
    .card {
      display: flex; flex-direction: column; gap: 8px; padding: 20px; cursor: pointer;
      background: color-mix(in srgb, var(--panel) 85%, transparent); border: 1px solid var(--border-strong); border-radius: 22px;
    }
    .card:has(:checked) { border-color: var(--accent); box-shadow: 0 0 24px -10px var(--accent); }
    .card span { display: flex; align-items: center; gap: 10px; font-size: 18px; font-weight: 700; }
    .card input { width: 18px; height: 18px; margin: 0; accent-color: var(--accent); }
    .card small { color: var(--text-muted); line-height: 1.6; }
    .error { margin: 12px 0 0; color: var(--danger); }
  `;
  /** 選んでいるもの。開いたときは今の使い方 */
  readonly #chosen = this.state<readonly UsageMode[] | null>(null);
  /** 外すことの確認（MSG-C-008） */
  readonly #confirm = this.state(false);
  #saving = false;

  protected defaults(): UsageModel {
    return { state: null, store: null, from: 'first' };
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.settings ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override crumb(): Crumb | null {
    if (this.model.from === 'first') return null;
    return { back: this.t('device.backList'), path: [this.t('device.title'), this.t('usage.title')], run: () => this.emit('app-back') };
  }
  protected override heading(): string {
    return this.t('usage.title');
  }
  protected override nextStep(): NextStep | null {
    const chosen = this.#current();
    if (chosen.length === 0) return { text: this.t('MSG-E-023'), action: '', run: () => {} };
    const first = this.model.from === 'first';
    return {
      text: this.t(first ? 'usage.next.first' : 'usage.next.settings'),
      action: this.t(first ? 'usage.start' : 'usage.save'),
      run: () => this.#save(),
    };
  }
  protected renderReady(): Child {
    const chosen = this.#current();
    return [
      h(
        'fieldset',
        { key: 'cards', class: 'cards' },
        h('legend', null, this.t('usage.lead')),
        this.#available().map((mode) =>
          h(
            'label',
            { key: mode, class: 'card' },
            h(
              'span',
              null,
              h('input', {
                attrs: { type: 'checkbox', 'aria-describedby': `note-${mode}` },
                props: { checked: chosen.includes(mode) },
                on: { change: (e) => this.#toggle(mode, (e.currentTarget as HTMLInputElement).checked) },
              }),
              this.t(`usage.mode.${mode}`),
            ),
            h('small', { attrs: { id: `note-${mode}` } }, this.t(`usage.mode.${mode}.note`)),
          ),
        ),
      ),
      !chosen.some((mode) => this.#available().includes(mode)) && h('p', { key: 'error', class: 'error', attrs: { role: 'alert' } }, this.t('MSG-E-023')),
      this.#confirm.value &&
        h(ConfirmDialog, {
          key: 'confirm',
          model: {
            title: this.t('usage.removeTitle'),
            text: this.t('MSG-C-008', { 使い方: this.#removed().map((mode) => this.t(`usage.mode.${mode}`)).join('・') }),
            action: this.t('usage.remove'),
            run: () => this.#write(),
          },
          on: { 'ui-dismiss': () => (this.#confirm.value = false) },
        }),
    ];
  }

  /** 選べる使い方（閉じたサービスは出さない、D-53） */
  #available(): readonly UsageMode[] {
    const state = this.model.state;
    return state ? availableModes(state.launch) : ['shishoai'];
  }
  #current(): readonly UsageMode[] {
    return this.#chosen.value ?? this.model.state?.settings?.usage.modes ?? [];
  }
  #toggle(mode: UsageMode, on: boolean): void {
    const current = this.#current();
    this.#chosen.value = USAGE_MODES.filter((m) => (m === mode ? on : current.includes(m)));
  }
  /** 今出しているもののうち、外そうとしているもの */
  #removed(): UsageMode[] {
    const chosen = this.#current();
    return (this.model.state?.settings?.usage.modes ?? []).filter((mode) => !chosen.includes(mode));
  }
  #save(): void {
    if (this.#current().length === 0) return;
    // 設定から減らすときは、消えないことを確かめてから
    if (this.model.from === 'settings' && this.#removed().length > 0) this.#confirm.value = true;
    else void this.#write();
  }
  async #write(): Promise<void> {
    const store = this.model.store;
    if (!store || this.#saving) return;
    this.#saving = true;
    try {
      const done = await store.run(() => store.setUsage(this.#current()));
      this.#confirm.value = false;
      if (done) this.emit('app-usage-done');
    } finally {
      this.#saving = false;
    }
  }
}
define(UsageScreen);
