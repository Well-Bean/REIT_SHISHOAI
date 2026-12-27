/**
 * SC-20 Skills をつくる（ししょーAIスキルつく～る、FR-58、D-37、2.4.18）。Phase 2（D-56）。SC-09 の「Skills」から開く。
 * ①3つの問い ②下書きの確認と直し ③試す ④保存して入れる。次の1手は1つだけ示す。
 * 下書きは本人の AI に読むだけで頼み、形が通ったものだけを FR-56 と同じ仕組みで入れる。秘密・個人情報らしい文字列は保存の前に知らせる。
 * 書きかけは保存するか消すまで PC の中に残す（DM-23）。作ったものは運営へ送らない（OQ-46）。
 */
import type { KeptSkillDraft, ProviderId, SkillDraft } from '#contracts/dto';
import { Button, Checkbox, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, type AppState, type AppStore } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';

interface SkillMakerModel {
  state: AppState | null;
  store: AppStore | null;
}

type Step = 'loading' | 'ask' | 'edit' | 'saved';
interface Answers {
  task: string;
  when: string;
  rules: string;
}

export class SkillMakerScreen extends UiScreen<SkillMakerModel> {
  static readonly tag = 'app-skill-maker-screen';
  static override readonly css = `
    .lead { margin: 0 0 16px; color: var(--text-muted); line-height: 1.7; }
    .body { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; min-height: 0; overflow: auto; }
    .body.single { grid-template-columns: minmax(0, 640px); }
    .panel { display: flex; flex-direction: column; gap: 14px; padding: 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    h2 { margin: 0; font-size: 17px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; }
    .targets { border: 0; padding: 0; margin: 0; }
    .muted, .note { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.7; }
    .warn { margin: 0; color: var(--danger); line-height: 1.6; }
    .editor { min-height: 360px; display: flex; flex-direction: column; }
    .answer { margin: 0; padding: 14px 16px; border: 1px solid var(--border); border-radius: 14px; white-space: pre-wrap; line-height: 1.7; max-height: 320px; overflow: auto; }
  `;
  readonly #step = this.state<Step>('loading');
  readonly #answers = this.state<Answers>({ task: '', when: '', rules: '' });
  readonly #draft = this.state<SkillDraft | null>(null);
  readonly #providers = this.state<ProviderId[] | null>(null);
  readonly #confirm = this.state(false);
  readonly #prompt = this.state('');
  readonly #answer = this.state('');
  readonly #busy = this.state<'' | 'make' | 'try' | 'save' | 'keep'>('');
  readonly #error = this.state('');
  readonly #failed = this.state(false);
  readonly #discarding = this.state(false);
  readonly #saved = this.state('');
  #loaded = false;
  #keepTimer: ReturnType<typeof setTimeout> | undefined;

  protected defaults(): SkillMakerModel {
    return { state: null, store: null };
  }
  protected override connected(): void {
    super.connected();
    const forget = this.model.store?.keepOnLeave(async () => {
      if (this.#keepTimer === undefined || !this.#draft.value) return;
      clearTimeout(this.#keepTimer);
      await this.#keep(this.#draft.value.text);
    });
    if (forget) this.addCleanup(forget);
  }
  protected override updated(): void {
    if (this.model.store && !this.#loaded) {
      this.#loaded = true;
      void this.#load();
    }
  }
  override disconnectedCallback(): void {
    clearTimeout(this.#keepTimer);
    super.disconnectedCallback();
  }
  protected phase(): Phase {
    if (this.#failed.value || this.model.state?.connection === 'lost') return 'error';
    return this.#step.value === 'loading' ? 'loading' : 'ready';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override heading(): string {
    return this.t('maker.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('maker.back'), path: [this.t('skills.title'), this.t('maker.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    const busy = this.#busy.value;
    const wait = (text: string): NextStep => ({ text, action: '', run: () => {} });
    switch (this.#step.value) {
      case 'ask': {
        if (busy === 'make') return wait(this.t('maker.making'));
        const { task, when } = this.#answers.value;
        if (!task.trim() || !when.trim()) return wait(this.t('maker.next.ask'));
        return { text: this.t('maker.next.make'), action: this.t('maker.make'), run: () => void this.#make() };
      }
      case 'edit': {
        const draft = this.#draft.value;
        if (!draft) return null;
        if (busy === 'save') return wait(this.t('maker.saving'));
        if (draft.problems.length > 0) return wait(this.t('maker.next.fix'));
        if ((this.#providers.value ?? []).length === 0) return wait(this.t('maker.next.targets'));
        if (draft.warnings.length > 0 && !this.#confirm.value) return wait(this.t('maker.next.confirm'));
        return { text: this.t('maker.next.save', { 名前: draft.name }), action: this.t('maker.save'), run: () => void this.#save() };
      }
      case 'saved':
        return { text: this.t('skills.next.try', { 名前: this.#saved.value }), action: this.t('skills.next.chat'), run: () => this.emit('app-chat') };
      default:
        return null;
    }
  }

  protected renderReady(): Child {
    const step = this.#step.value;
    return [
      h('p', { key: 'lead', class: 'lead' }, this.t('maker.lead')),
      step === 'ask' && this.#renderAsk(),
      step === 'edit' && this.#renderEdit(),
      step === 'saved' && h('div', { key: 'saved', class: 'body single' }, h('section', { class: 'panel' }, h('h2', null, this.t('maker.saved', { 名前: this.#saved.value })), h('p', { class: 'note' }, this.t('maker.saved.note')))),
      this.#discarding.value &&
        h(ConfirmDialog, {
          key: 'discard',
          model: {
            title: this.t('maker.discard.title'),
            text: this.t('maker.discard.text'),
            action: this.t('maker.discard.yes'),
            run: async () => {
              const store = this.model.store!;
              if (await store.run(() => store.discardSkillDraft())) {
                this.#draft.value = null;
                this.#answers.value = { task: '', when: '', rules: '' };
                this.#answer.value = '';
                this.#step.value = 'ask';
                store.notify(this.t('maker.discarded'));
              }
              this.#discarding.value = false;
            },
          },
          on: { 'ui-dismiss': () => (this.#discarding.value = false) },
        }),
    ];
  }

  #renderAsk(): Child {
    const answers = this.#answers.value;
    const field = (key: keyof Answers, placeholder: string) =>
      h(TextField, {
        key,
        model: { label: this.t(`maker.q.${key}`), value: answers[key], placeholder: this.t(placeholder), maxLength: 1000, disabled: this.#busy.value === 'make' },
        on: { 'ui-change': (e) => (this.#answers.value = { ...this.#answers.value, [key]: String(e.detail) }) },
      });
    return h(
      'div',
      { key: 'ask', class: 'body single' },
      h(
        'section',
        { class: 'panel', attrs: { 'aria-label': this.t('maker.ask') } },
        h('h2', null, this.t('maker.ask')),
        field('task', 'maker.q.task.example'),
        field('when', 'maker.q.when.example'),
        field('rules', 'maker.q.rules.example'),
        h('p', { class: 'note' }, this.t('maker.ask.note')),
        this.#error.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
      ),
    );
  }

  #renderEdit(): Child {
    const draft = this.#draft.value!;
    const providers = this.#providers.value ?? [];
    const ais = this.model.state?.ais ?? [];
    return h(
      'div',
      { key: 'edit', class: 'body' },
      h(
        'section',
        { class: 'panel', attrs: { 'aria-label': this.t('maker.draft') } },
        h('h2', null, this.t('maker.draft')),
        h('p', { class: 'note' }, this.t('maker.draft.note')),
        h(TextField, {
          class: 'editor',
          model: { label: this.t('maker.draft'), value: draft.text, multiline: true, fill: true, maxLength: 50_000 },
          on: { 'ui-change': (e) => this.#edit(String(e.detail)) },
        }),
        draft.problems.map((p) => h('p', { key: p, class: 'warn' }, this.t(`skills.problem.${p}`))),
        draft.warnings.map((w) => h('p', { key: w, class: 'warn', attrs: { role: 'alert' } }, this.t(`maker.warning.${w}`))),
        draft.warnings.length > 0 &&
          h(Checkbox, { key: 'confirm', model: { label: this.t('maker.warning.confirm'), checked: this.#confirm.value }, on: { 'ui-change': (e) => (this.#confirm.value = e.detail === true) } }),
        h(
          'fieldset',
          { key: 'targets', class: 'row targets' },
          h('legend', { class: 'muted' }, this.t('skills.targets')),
          ais.map((ai) =>
            h(Checkbox, {
              key: ai.provider,
              model: { label: ai.label, checked: providers.includes(ai.provider) },
              on: { 'ui-change': (e) => (this.#providers.value = e.detail === true ? [...providers, ai.provider] : providers.filter((p) => p !== ai.provider)) },
            }),
          ),
        ),
        this.#error.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
        h(
          'div',
          { key: 'actions', class: 'row' },
          h(Button, { model: { label: this.t('maker.again') }, on: { 'ui-activate': () => (this.#step.value = 'ask') } }),
          h(Button, { model: { label: this.t('maker.discard') }, on: { 'ui-activate': () => (this.#discarding.value = true) } }),
        ),
      ),
      h(
        'section',
        { class: 'panel', attrs: { 'aria-label': this.t('maker.try') } },
        h('h2', null, this.t('maker.try')),
        h('p', { class: 'note' }, this.t('maker.try.note')),
        h(TextField, {
          model: { label: this.t('maker.try.prompt'), value: this.#prompt.value, placeholder: this.t('maker.try.example'), maxLength: 2000 },
          on: { 'ui-change': (e) => (this.#prompt.value = String(e.detail)), 'ui-activate': () => void this.#try() },
        }),
        h('div', { class: 'row' }, h(Button, { model: { label: this.t('maker.try.run'), busy: this.#busy.value === 'try', disabled: !this.#prompt.value.trim() }, on: { 'ui-activate': () => void this.#try() } })),
        this.#busy.value === 'try' && h('p', { key: 'busy', class: 'note', attrs: { role: 'status' } }, this.t('maker.trying')),
        this.#answer.value && h('pre', { key: 'answer', class: 'answer', attrs: { 'aria-label': this.t('maker.try.answer') } }, this.#answer.value),
      ),
    );
  }

  async #load(): Promise<void> {
    try {
      const kept: KeptSkillDraft | null = await this.model.store!.skillDraft();
      if (kept) {
        this.#answers.value = { task: kept.task, when: kept.when, rules: kept.rules };
        this.#show(kept.draft);
      } else this.#step.value = 'ask';
    } catch {
      this.#failed.value = true;
    }
  }
  #show(draft: SkillDraft): void {
    this.#draft.value = draft;
    this.#confirm.value = false;
    this.#providers.value ??= (this.model.state?.ais ?? []).map((a) => a.provider);
    this.#step.value = 'edit';
  }
  async #make(): Promise<void> {
    const store = this.model.store;
    if (!store || this.#busy.value) return;
    const { task, when, rules } = this.#answers.value;
    this.#busy.value = 'make';
    this.#error.value = '';
    try {
      this.#answer.value = '';
      this.#show(await store.makeSkillDraft({ task, when, ...(rules.trim() && { rules }) }));
    } catch (error) {
      // 答えはそのまま残し、もう一度押せる
      this.#error.value = errorText(error);
    } finally {
      this.#busy.value = '';
    }
  }
  /** 打つたびに形を確かめ直して残す（少し待ってからまとめて） */
  #edit(text: string): void {
    const draft = this.#draft.value;
    if (!draft) return;
    this.#draft.value = { ...draft, text };
    clearTimeout(this.#keepTimer);
    this.#keepTimer = setTimeout(() => void this.#keep(text), 300);
  }
  async #keep(text: string): Promise<void> {
    this.#keepTimer = undefined;
    if (!text.trim()) {
      this.#draft.value = { ...this.#draft.value!, text, problems: ['no_frontmatter'], warnings: [] };
      return;
    }
    try {
      const checked = await this.model.store!.keepSkillDraft(text);
      // 待つ間にさらに打っていたら、古い結果は捨てる
      if (this.#draft.value?.text !== text) return;
      if (checked.warnings.join() !== this.#draft.value.warnings.join()) this.#confirm.value = false;
      this.#draft.value = checked;
    } catch (error) {
      this.#error.value = errorText(error);
    }
  }
  async #try(): Promise<void> {
    const store = this.model.store;
    const draft = this.#draft.value;
    const prompt = this.#prompt.value.trim();
    if (!store || !draft || !prompt || this.#busy.value) return;
    this.#busy.value = 'try';
    this.#error.value = '';
    try {
      this.#answer.value = await store.trySkillDraft(draft.text, prompt);
    } catch (error) {
      this.#error.value = errorText(error);
    } finally {
      this.#busy.value = '';
    }
  }
  async #save(): Promise<void> {
    const store = this.model.store;
    const draft = this.#draft.value;
    if (!store || !draft || this.#busy.value) return;
    clearTimeout(this.#keepTimer);
    this.#busy.value = 'save';
    this.#error.value = '';
    try {
      await store.saveSkillDraft({ text: draft.text, providers: this.#providers.value ?? [], ...(this.#confirm.value && { confirmWarnings: true }) });
      this.#saved.value = draft.name;
      this.#step.value = 'saved';
      store.notify(this.t('skills.done', { 名前: draft.name }));
    } catch (error) {
      this.#error.value = errorText(error, { 名前: draft.name });
    } finally {
      this.#busy.value = '';
    }
  }
}
define(SkillMakerScreen);
