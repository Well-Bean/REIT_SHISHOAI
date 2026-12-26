/** SC-18 プロジェクトを作る。目的 → フォルダ → 名前の3手を、決定案（P-SC-18）どおり1枚の画面で進める。 */
import type { Preset } from '#contracts/dto';
import { PROJECT_NAME_MAX, type FolderInspection } from '#contracts/methods';
import { Button, Choice, Steps, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import type { VoiceLine } from './voice.ts';
import { VOICE_CSS, voiceView } from './parts/voice-line.ts';

interface NewProjectModel {
  presets: readonly Preset[];
  /** プリセットの AI の名前。決まっていなければ空 */
  aiName: (preset: Preset) => string;
  pickFolder: () => Promise<string | null>;
  inspect: (path: string) => Promise<FolderInspection>;
  create: (presetId: Preset['id'], folder: string, name: string) => Promise<void>;
  /** 選んだフォルダをもう使っているプロジェクトを開く（MSG-E-009 の「そのプロジェクトを開く」） */
  openProject: (projectId: string) => void;
  /** ししょーの一言（声の強さが「しっかり」のときだけ。通常版・控えめ・オフは null） */
  voice: VoiceLine | null;
}

declare global {
  interface UiEvents {
    /** 確かめ終わって、本当に閉じる */
    'app-close': void;
    /** やりたいことから始める案内を、もう一度出したい（D-69⑥） */
    'app-first-run': void;
  }
}

const STEPS = ['purpose', 'folder', 'name'] as const;

export class NewProjectScreen extends UiScreen<NewProjectModel> {
  static readonly tag = 'app-new-project-screen';
  static override readonly css = VOICE_CSS + `
    .body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 16px; padding-bottom: 8px; }
    .card {
      width: min(860px, 100%); box-sizing: border-box; padding: 24px 26px; background: var(--panel);
      border: 1px solid var(--border); border-radius: 22px; box-shadow: 0 30px 70px color-mix(in srgb, black 40%, transparent);
    }
    .foot { display: flex; justify-content: flex-end; gap: 12px; padding: 12px 0 4px; }
    .foot ui-button::part(control) { min-height: 52px; padding: 0 28px; font-size: 16px; }
    p { margin: 0 0 16px; font-size: 14px; line-height: 1.8; color: var(--text-muted); }
    .voice { width: min(860px, 100%); margin: 0; }
    ul { margin: 0 0 16px; padding-left: 20px; line-height: 1.9; }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 18px; margin: 20px 0 0; font-size: 14px; }
    dt { color: var(--text-muted); }
    dd { margin: 0; }
    .folder { margin: 12px 0 16px; font: 13px/1.6 var(--font-mono); overflow-wrap: anywhere; color: var(--text); }
    .error { color: var(--danger); margin: 12px 0 0; }
  `;
  readonly #step = this.state(0);
  readonly #preset = this.state<Preset['id'] | ''>('');
  readonly #folder = this.state('');
  readonly #found = this.state<FolderInspection | null>(null);
  readonly #name = this.state('');
  readonly #error = this.state('');
  /** 選んだフォルダを使っているプロジェクトの ID。開けるようにボタンを出す */
  readonly #usedBy = this.state<string | null>(null);
  readonly #busy = this.state(false);
  readonly #leaving = this.state(false);

  protected defaults(): NewProjectModel {
    return { presets: [], aiName: () => '', pickFolder: async () => null, inspect: () => Promise.reject(new Error('not ready')), create: async () => {}, openProject: () => {}, voice: null };
  }
  protected override connected(): void {
    super.connected();
    // Esc は「やめる」と同じ（確かめてから閉じる）。中の確認が開いているときは確認が受け持つ
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !this.#leaving.value && !e.defaultPrevented) this.#leave();
    };
    document.addEventListener('keydown', onKey);
    this.addCleanup(() => document.removeEventListener('keydown', onKey));
  }
  protected phase(): Phase {
    return 'ready';
  }
  protected override heading(): string {
    return this.t('project.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('ai.back'), path: ['SHISHOAI', this.t('project.title')], run: () => this.#leave() };
  }
  protected override nextStep(): NextStep {
    return { text: this.t(`project.nextStep.${STEPS[this.#step.value]!}`), action: '', run: () => {} };
  }
  protected renderReady(): Child {
    const step = STEPS[this.#step.value]!;
    return [
      h(
        'div',
        { key: 'body', class: 'body' },
        h(Steps, { key: 'steps', model: { label: this.t('project.title'), items: STEPS.map((id) => this.t(`project.step.${id}`)), current: this.#step.value } }),
        step === 'purpose' && voiceView(this.model.voice),
        h(
          'section',
          { key: step, class: 'card', attrs: { 'aria-label': this.t(`project.step.${step}`) } },
          step === 'purpose' ? this.#renderPurpose() : step === 'folder' ? this.#renderFolder() : this.#renderName(),
          this.#error.value && h('p', { key: 'error', class: 'error', attrs: { role: 'alert' } }, this.#error.value),
          this.#usedBy.value &&
            h(Button, {
              key: 'open-used',
              model: { label: this.t('project.openUsed'), look: 'primary' },
              on: { 'ui-activate': () => this.model.openProject(this.#usedBy.value!) },
            }),
        ),
      ),
      h('div', { key: 'foot', class: 'foot' }, this.#renderActions()),
      this.#leaving.value &&
        h(ConfirmDialog, {
          key: 'leaving',
          model: {
            title: this.t('project.leave'),
            text: this.t('MSG-C-001'),
            action: this.t('project.close'),
            cancel: this.t('project.stay'),
            run: async () => this.emit('app-close'),
          },
          on: { 'ui-dismiss': () => (this.#leaving.value = false) },
        }),
    ];
  }
  #renderPurpose(): Child {
    return h(Choice, {
      model: {
        label: this.t('project.purpose'),
        look: 'cards',
        value: this.#preset.value,
        // SODATEAI の道具の組から入れたひな形は、運営のプリセットの下に出所を添えて出す（D-63②）
        options: this.model.presets.map((p) => ({ value: p.id, label: p.name, detail: p.source ? this.t('project.presetFromTools', { 目的: p.purpose }) : p.purpose })),
      },
      on: { 'ui-change': (e) => (this.#preset.value = e.detail as Preset['id']) },
    });
  }
  #renderFolder(): Child {
    const folder = this.#folder.value;
    const found = this.#found.value;
    const template = this.#chosen?.rulesTemplate;
    return [
      h('p', null, this.t('project.hint')),
      h(Button, {
        model: { label: this.t(folder ? 'project.pickAgain' : 'project.pick'), look: folder ? 'plain' : 'primary', busy: this.#busy.value },
        on: { 'ui-activate': () => void this.#during(() => this.#pick()) },
      }),
      folder && h('p', { class: 'folder' }, folder),
      found &&
        h(
          'ul',
          null,
          h('li', null, this.t(found.agentsMd ? 'found.agents' : template ? 'found.template' : 'found.noRules')),
          found.claudeMd && h('li', null, this.t('found.claude')),
          h('li', null, this.t(found.git ? 'found.git' : 'found.noGit')),
          h('li', null, this.t('found.ignored')),
        ),
    ];
  }
  #renderName(): Child {
    const preset = this.#chosen!;
    const ai = this.model.aiName(preset);
    const row = (name: string, value: string) => [h('dt', null, name), h('dd', null, value)];
    return [
      h(TextField, {
        model: { label: this.t('project.name'), value: this.#name.value, maxLength: PROJECT_NAME_MAX },
        on: { 'ui-change': (e) => (this.#name.value = String(e.detail)), 'ui-activate': () => this.#next() },
      }),
      h(
        'dl',
        null,
        row(this.t('project.step.purpose'), preset.name),
        row(this.t('ai.use'), ai || this.t('project.lastAi')),
        row(this.t('effort.label'), this.t(`effort.${preset.reasoningEffort}`)),
        row(this.t('mode.label'), this.t('mode.ask')),
        row(this.t('worktree.row'), this.t(preset.useWorktree && this.#found.value?.git ? 'worktree.on' : 'worktree.off')),
      ),
    ];
  }
  #renderActions(): Child {
    const last = this.#step.value === STEPS.length - 1;
    const ready = [this.#preset.value, this.#folder.value, this.#name.value.trim()][this.#step.value];
    return [
      h(Button, {
        key: 'back',
        model: { label: this.t(this.#step.value ? 'project.back' : 'project.cancel') },
        on: { 'ui-activate': () => (this.#step.value ? this.#go(this.#step.value - 1) : this.#leave()) },
      }),
      this.#step.value === 0 && h(Button, { key: 'first-run', model: { label: this.t('first.fromPurpose') }, on: { 'ui-activate': () => this.emit('app-first-run') } }),
      h(Button, {
        key: 'next',
        model: { label: this.t(last ? 'project.create' : 'project.next'), look: 'primary', busy: this.#busy.value, disabled: !ready },
        on: { 'ui-activate': () => this.#next() },
      }),
    ];
  }

  get #chosen(): Preset | undefined {
    return this.model.presets.find((p) => p.id === this.#preset.value);
  }
  #go(step: number): void {
    this.#error.value = '';
    this.#usedBy.value = null;
    this.#step.value = step;
  }
  #next(): void {
    if (this.#step.value < STEPS.length - 1) return this.#go(this.#step.value + 1);
    const name = this.#name.value.trim();
    if (!name) this.#error.value = this.t('MSG-E-001', { 項目名: this.t('project.name') });
    else void this.#during(() => this.model.create(this.#chosen!.id, this.#folder.value, name));
  }
  #leave(): void {
    if (this.#busy.value) return;
    if (this.#preset.value) this.#leaving.value = true;
    else this.emit('app-close');
  }
  async #pick(): Promise<void> {
    const path = await this.model.pickFolder();
    if (!path) return;
    const found = await this.model.inspect(path);
    this.#usedBy.value = found.usedBy?.id ?? null;
    if (found.usedBy) {
      this.#error.value = this.t('MSG-E-009', { プロジェクト名: found.usedBy.name });
      return;
    }
    this.#error.value = '';
    this.#folder.value = path;
    this.#found.value = found;
    this.#name.value = [...(path.split(/[\\/]/).filter(Boolean).at(-1) ?? '')].slice(0, PROJECT_NAME_MAX).join('');
  }
  async #during(work: () => Promise<void>): Promise<void> {
    if (this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    await work().catch((error: unknown) => (this.#error.value = errorText(error)));
    this.#busy.value = false;
  }
}
define(NewProjectScreen);
