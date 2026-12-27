/** SC-19 プロジェクトのルールと設定。ルールは「保存する」で、設定はその場で保存する。 */
import { PERMISSION_MODES, PROVIDERS, type PermissionMode, type ProviderId } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { PROJECT_NAME_MAX, RULES_MAX, type ProjectListItem, type Rules } from '#contracts/methods';
import { Button, Checkbox, Select, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, type AppState, type AppStore, type ProjectChange } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { showInvisible } from './parts/diff-view.ts';
import { ModelPicker } from './parts/model-picker.ts';

interface ProjectModel {
  state: AppState | null;
  store: AppStore | null;
  projectId: string;
  pickFolder: () => Promise<string | null>;
}

type Dialog = 'link' | 'auto' | 'delete' | 'leave' | 'conflict';

export class ProjectScreen extends UiScreen<ProjectModel> {
  static readonly tag = 'app-project-screen';
  static override readonly css = `
    h2 { margin: 0; font-size: 16px; }
    .columns { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr); gap: 16px; }
    .panel {
      min-height: 0; display: flex; flex-direction: column; gap: 14px; padding: 20px; overflow: auto;
      background: var(--panel); border: 1px solid var(--border); border-radius: 22px;
    }
    .panel > * { flex: none; }
    /* 見出しと次の1手が上に入っても、ルールの欄は広く保つ（狭い窓では枠の中で送る） */
    .panel > .rules { flex: 1; min-height: 320px; display: flex; flex-direction: column; }
    p { margin: 0; font-size: 13px; line-height: 1.7; color: var(--text-muted); }
    .folder { font-family: var(--font-mono); overflow-wrap: anywhere; color: var(--text); }
    .places { display: flex; flex-direction: column; gap: 10px; }
    .place { display: flex; align-items: center; gap: 10px; }
    .place > .folder { flex: 1; min-width: 0; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; }
  `;
  readonly #rules = this.state<Rules | null>(null);
  readonly #body = this.state('');
  readonly #rulesError = this.state('');
  readonly #nameError = this.state('');
  readonly #busy = this.state(false);
  readonly #dialog = this.state<Dialog | null>(null);
  /** 打っている途中の値。null なら保存済みの値を出す */
  readonly #name = this.state<string | null>(null);
  readonly #ignored = this.state<string | null>(null);

  protected defaults(): ProjectModel {
    return { state: null, store: null, projectId: '', pickFolder: async () => null };
  }
  protected override connected(): void {
    void this.#read();
  }
  get #project(): ProjectListItem | undefined {
    return this.model.state?.projects.find((p) => p.id === this.model.projectId);
  }
  get #changed(): boolean {
    return this.#rules.value !== null && this.#rules.value.body !== this.#body.value;
  }
  protected phase(): Phase {
    if (this.model.state?.connection === 'lost') return 'error';
    return this.#project ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override nextStep(): NextStep | null {
    // 決定案（P-SC-19）：つなぐ1行が要らないときは、ルールを書く利点をヒントとして出す
    if (this.#rules.value?.claudeLinked !== false) return { label: this.t('rules.tipLabel'), text: this.t('rules.tip'), action: '', run: () => {} };
    return { text: this.t('rules.linkHint'), action: this.t('rules.link'), run: () => (this.#dialog.value = 'link') };
  }

  protected override heading(): string | null {
    const project = this.#project;
    return project ? this.t('settings.title', { 名前: project.name }) : null;
  }
  protected override crumb(): Crumb {
    return { back: this.t('ai.back'), path: ['SHISHOAI', this.#project?.name ?? ''], run: () => (this.#changed ? (this.#dialog.value = 'leave') : this.emit('app-back')) };
  }
  protected renderReady(): Child {
    const { state } = this.model;
    const project = this.#project;
    if (!state || !project) return null;
    return [
      h('div', { key: 'columns', class: 'columns' }, this.#renderRules(), this.#renderSettings(state, project)),
      this.#renderDialog(project),
    ];
  }

  #renderRules(): Child {
    const ready = this.#rules.value !== null;
    return h(
      'section',
      { key: 'rules', class: 'panel' },
      h('h2', null, this.t('rules.title')),
      h('p', null, this.t('rules.hint')),
      h(TextField, {
        class: 'rules',
        model: {
          label: this.t('rules.label'),
          multiline: true,
          fill: true,
          value: this.#body.value,
          maxLength: RULES_MAX,
          disabled: !ready,
          error: this.#rulesError.value,
        },
        on: { 'ui-change': (e) => (this.#body.value = String(e.detail)), 'ui-activate': () => void this.#save() },
      }),
      h(
        'div',
        { class: 'actions' },
        h(Button, {
          model: { label: this.t('rules.revert'), disabled: !this.#changed },
          on: {
            'ui-activate': () => {
              this.#body.value = this.#rules.value!.body;
              this.#rulesError.value = '';
            },
          },
        }),
        h(Button, { model: { label: this.t('rules.save'), look: 'primary', disabled: !this.#changed, busy: this.#busy.value }, on: { 'ui-activate': () => void this.#save() } }),
      ),
    );
  }

  #renderSettings(state: AppState, project: ProjectListItem): Child {
    const { store } = this.model;
    const ais = PROVIDERS.filter((p) => p === project.defaultProvider || state.ais.some((a) => a.provider === p));
    return h(
      'section',
      { key: 'settings', class: 'panel', attrs: { 'aria-label': this.t('settings.label') } },
      h(TextField, {
        key: 'name',
        model: { label: this.t('project.name'), value: this.#name.value ?? project.name, maxLength: PROJECT_NAME_MAX, error: this.#nameError.value },
        on: { 'ui-change': (e) => (this.#name.value = String(e.detail)), 'ui-activate': () => void this.#saveName(), focusout: () => void this.#saveName() },
      }),
      h('p', { key: 'folder', class: 'folder' }, project.folderPath),
      h(Button, { key: 'pick', model: { label: this.t('project.pickAgain'), disabled: this.#changed }, on: { 'ui-activate': () => void this.#pickFolder() } }),
      h(Select, {
        key: 'ai',
        model: { label: this.t('settings.ai'), value: project.defaultProvider, options: ais.map((value) => ({ value, label: store!.aiName(value) })) },
        // モデルは AI ごとに違うので、既定に戻す
        on: { 'ui-change': (e) => void this.#update({ defaultProvider: e.detail as ProviderId, defaultModel: '' }) },
      }),
      h(ModelPicker, {
        key: 'model',
        model: { list: state.models[project.defaultProvider], model: project.defaultModel, effort: project.reasoningEffort },
        on: {
          'app-model': ({ detail: { model, reasoningEffort } }) =>
            void this.#update({ ...(model !== undefined && { defaultModel: model }), ...(reasoningEffort && { reasoningEffort }) }),
        },
      }),
      h(Select, {
        key: 'mode',
        model: { label: this.t('mode.label'), value: project.permissionMode, options: PERMISSION_MODES.map((value) => ({ value, label: this.t(`mode.${value}`) })) },
        on: {
          'ui-change': (e) => {
            if (e.detail === 'auto') this.#dialog.value = 'auto';
            else void this.#update({ permissionMode: e.detail as PermissionMode });
          },
        },
      }),
      h(Checkbox, {
        key: 'worktree',
        model: { label: this.t('worktree.default'), checked: project.useWorktree },
        on: { 'ui-change': (e) => void this.#update({ useWorktree: e.detail === true }) },
      }),
      h(TextField, {
        key: 'ignored',
        model: { label: this.t('settings.ignored'), value: this.#ignored.value ?? project.ignorePatterns.join(' ') },
        on: { 'ui-change': (e) => (this.#ignored.value = String(e.detail)), 'ui-activate': () => void this.#saveIgnored(), focusout: () => void this.#saveIgnored() },
      }),
      project.toolPlaces.length > 0 &&
        h(
          'div',
          { key: 'places', class: 'places' },
          h('h2', null, this.t('settings.places')),
          h('p', null, this.t('settings.placesHint')),
          project.toolPlaces.map((place) =>
            h(
              'div',
              { key: place, class: 'place' },
              h('p', { class: 'folder' }, showInvisible(place)),
              h(Button, {
                model: { label: this.t('settings.placeRemove') },
                on: { 'ui-activate': () => void this.#update({ toolPlaces: project.toolPlaces.filter((p) => p !== place) }) },
              }),
            ),
          ),
        ),
      h('p', { key: 'note' }, this.t('settings.note')),
      h(Button, { key: 'delete', model: { label: this.t('settings.delete') }, on: { 'ui-activate': () => (this.#dialog.value = 'delete') } }),
    );
  }

  #renderDialog(project: ProjectListItem): Child {
    const { store } = this.model;
    const open = this.#dialog.value;
    if (!open || !store) return null;
    const close = () => (this.#dialog.value = null);
    const then = (work: (option: boolean) => Promise<unknown>) => async (option: boolean) => {
      await work(option);
      close();
    };
    const trees = new Set(project.threads.flatMap((x) => x.branch ?? [])).size;
    const dialogs = {
      link: {
        title: this.t('rules.link'),
        text: this.t('MSG-C-007'),
        action: this.t('rules.linkYes'),
        run: then(() => store.run(async () => {
          await store.linkClaudeMd(project.id);
          this.#rules.value = { ...this.#rules.value!, claudeLinked: true };
        })),
      },
      auto: { title: this.t('mode.auto'), text: this.t('MSG-W-002'), action: this.t('mode.autoYes'), run: then(() => this.#update({ permissionMode: 'auto' })) },
      leave: { title: this.t('project.leave'), text: this.t('MSG-C-001'), action: this.t('project.close'), cancel: this.t('project.stay'), run: async () => this.emit('app-back') },
      conflict: {
        title: this.t('rules.title'),
        text: this.t('MSG-E-010'),
        action: this.t('rules.overwrite'),
        cancel: this.t('rules.reload'),
        run: then(() => this.#overwrite()),
      },
      delete: {
        title: this.t('settings.delete'),
        text: this.t('MSG-C-002', { 名前: project.name }),
        action: this.t('delete.yes'),
        option: trees > 0 ? this.t('delete.worktrees', { 件数: trees }) : '',
        run: then(async (removeWorktrees) => {
          if (await store.run(() => store.deleteProject(project, removeWorktrees))) this.emit('app-back');
        }),
      },
    };
    const dismiss = () => {
      close();
      if (open === 'conflict') void this.#read();
    };
    return h(ConfirmDialog, { key: open, model: dialogs[open], on: { 'ui-dismiss': dismiss } });
  }

  async #read(): Promise<void> {
    const { store, projectId } = this.model;
    this.#rulesError.value = '';
    try {
      const rules = await store!.readRules(projectId);
      this.#rules.value = rules;
      this.#body.value = rules.body;
    } catch (error) {
      this.#rulesError.value = errorText(error);
    }
  }
  async #save(): Promise<void> {
    const { store, projectId } = this.model;
    const rules = this.#rules.value;
    if (!store || !rules || this.#busy.value || !this.#changed) return;
    const body = this.#body.value;
    this.#busy.value = true;
    this.#rulesError.value = '';
    try {
      const etag = await store.saveRules(projectId, body, rules.etag);
      this.#rules.value = { ...rules, body, etag };
    } catch (error) {
      if (AppError.from(error).code === 'ERR-119') this.#dialog.value = 'conflict';
      else this.#rulesError.value = errorText(error);
    }
    this.#busy.value = false;
  }
  /** 外で変わった中身を確かめたうえで、自分の内容にする */
  async #overwrite(): Promise<void> {
    const { store, projectId } = this.model;
    await store!.run(async () => {
      this.#rules.value = await store!.readRules(projectId);
    });
    await this.#save();
  }
  #update(change: ProjectChange): Promise<boolean> {
    const { store } = this.model;
    const project = this.#project;
    return project && store ? store.run(() => store.updateProject(project, change)) : Promise.resolve(false);
  }
  async #saveName(): Promise<void> {
    const name = this.#name.value?.trim();
    if (name === undefined) return;
    this.#nameError.value = name ? '' : this.t('MSG-E-001', { 項目名: this.t('project.name') });
    if (!name) return;
    // 先に空けて、Enter とフォーカスの移動で2回保存しないようにする
    this.#name.value = null;
    if (name !== this.#project?.name) await this.#update({ name });
  }
  async #saveIgnored(): Promise<void> {
    const text = this.#ignored.value;
    if (text === null) return;
    this.#ignored.value = null;
    await this.#update({ ignorePatterns: text.split(/[\s、,]+/).filter(Boolean) });
  }
  async #pickFolder(): Promise<void> {
    const folderPath = await this.model.pickFolder();
    if (folderPath && (await this.#update({ folderPath }))) await this.#read();
  }
}
define(ProjectScreen);
