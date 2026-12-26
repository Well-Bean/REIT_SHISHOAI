/** SC-03 普段使いの画面 */
import type { ProviderId, Thread } from '#contracts/dto';
import type { ProjectListItem } from '#contracts/methods';
import { Button, Checkbox } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { Menu } from '#ui-kit/menu';
import { UiScreen, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { AppError } from '#contracts/errors';
import { errorText, firstRunKept, firstRunUnfinished, linkServices, phase2Shown, usd, type AppState, type AppStore, type ThreadStart } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { Composer, type ComposerChip } from './parts/composer.ts';
import { Conversation } from './parts/conversation.ts';
import { ChangesPane } from './parts/changes-pane.ts';
import { BranchDialog, CommitDialog } from './parts/git-dialogs.ts';
import { ModelMenu, type ModelGroup, type ModelPick } from './parts/model-menu.ts';
import type { ModelChoice } from './parts/model-picker.ts';
import type { EffortChoice, PermissionMode } from '#contracts/dto';
import { TerminalView } from './parts/terminal-view.ts';
import { ThreadList, type ThreadListItem } from './parts/thread-list.ts';
import { requests, toTimeline } from './timeline.ts';

interface ChatModel {
  state: AppState | null;
  store: AppStore | null;
}

declare global {
  interface UiEvents {
    /** 2つの AI で比べたい（頼む文） */
    'app-compare': string;
    /** プロジェクトを作りたい */
    'app-new-project': void;
    /** プロジェクトのルールと設定を開きたい（プロジェクトの ID） */
    'app-project': string;
    /** この許可の中身を見たい（許可の ID） */
    'app-review': string;
    /** 比べる画面に戻りたい */
    'app-show-compare': void;
    /** AI をつなぐ画面を開きたい */
    'app-connect': void;
    /** 作業セットを開きたい（SC-07） */
    'app-work-sets': void;
  }
}

export class ChatScreen extends UiScreen<ChatModel> {
  static readonly tag = 'app-chat-screen';
  protected override readonly nextStepInline = true;
  static override readonly css = `
    .columns {
      flex: 1; min-height: 0; display: grid; gap: 16px;
      grid-template-columns: clamp(200px, 18vw, 260px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
    }
    .with-changes { grid-template-columns: clamp(200px, 18vw, 260px) minmax(0, 1fr) clamp(240px, 20vw, 300px); }
    .panel {
      min-height: 0; display: flex; flex-direction: column; gap: 12px; padding: 16px;
      background: color-mix(in srgb, var(--panel) 82%, transparent); border: 1px solid var(--border); border-radius: 22px;
    }
    /* 左右の面は、右上の件数の下から始める */
    nav.panel, aside.panel { margin-top: 34px; }
    .columns:not(.with-changes) .center { margin-top: 34px; }
    .center { padding: 16px 22px 12px; border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); box-shadow: 0 0 60px -30px var(--accent); }
    .center app-conversation { flex: 1; }
    .meta { flex: none; margin: 0; font-family: var(--font-mono); font-size: 12px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    header { display: flex; align-items: center; gap: 8px; margin-top: -6px; }
    h1 { flex: 1; min-width: 0; margin: 0; font-size: 19px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .note { margin: 0; font-size: 13px; color: var(--text-muted); }
    .reuse { display: flex; flex-direction: column; gap: 6px; flex: none; }
    .reuse .row { display: flex; flex-wrap: wrap; gap: 8px; }
    /* ターミナルの帯（⑬⑭）。開くと帯の下にターミナルを出す */
    .termbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .termbar .where { flex: 1; min-width: 0; font-family: var(--font-mono); font-size: 12px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .terminal { height: clamp(150px, 28vh, 320px); flex: none; }
    @media (max-height: 760px) { .terminal { height: 140px; } }
  `;

  /** 新しい会話で使う AI */
  readonly #provider = this.state<ProviderId | null>(null);
  /** 新しい会話で、プロジェクトの設定から変えたもの */
  readonly #draft = this.state<ModelChoice & { worktree?: boolean }>({});
  readonly #deleting = this.state<{ threadId: string; worktree: boolean; uncommitted: number } | null>(null);

  /** 次の依頼から、別の AI で続ける（D-75）。送るまでは切り替えない */
  readonly #next = this.state<NextAi | null>(null);
  /** 入力欄の札から開いた設定 */
  readonly #options = this.state(false);
  #here = '';
  readonly #asking = this.state<'branch' | 'commit' | 'push' | null>(null);
  readonly #reverting = this.state<number | null>(null);
  /** ターミナルを開いた会話。ほかの会話を見ている間も、動かしておく */
  readonly #terminals = new Set<string>();

  protected override connected(): void {
    // 外のアプリでファイルや Git を変えて戻ってきたとき
    const refresh = () => this.model.store?.refreshWork();
    window.addEventListener('focus', refresh);
    this.addCleanup(() => window.removeEventListener('focus', refresh));
  }
  protected defaults(): ChatModel {
    return { state: null, store: null };
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    if (!state?.loaded) return 'loading';
    return state.projects.length === 0 ? 'empty' : 'ready';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    if (phase === 'error') return this.t('app.lost');
    return phase === 'empty' ? this.t('project.hint') : super.stateText(phase);
  }
  protected override nextStep(): NextStep | null {
    const { state, store } = this.model;
    if (!state?.loaded || !store || state.connection === 'lost') return null;
    const here = state.approvals.find((a) => a.threadId === state.selection?.threadId);
    const approval = here ?? state.approvals[0];
    // はじめの作業（FR-59）が途中なら、その続きへ戻れるようにする。待っている許可のほうが先
    if (!approval && firstRunUnfinished(state)) return this.#keyStep(state, store) ?? { text: this.t('first.unfinished'), action: this.t('first.resume'), run: () => this.emit('app-first-run') };
    if (state.projects.length === 0 && firstRunKept(state)) return { text: this.t('first.kept'), action: this.t('first.resume'), run: () => this.emit('app-first-run') };
    // 確かめ終わるまでは出さない
    if (!state.ais.some((a) => a.usable) && state.ais.every((a) => a.checkedAt)) {
      return { text: this.t('ai.needOne'), action: this.t('ai.title'), run: () => this.emit('app-connect') };
    }
    if (state.projects.length === 0) {
      return { text: this.t('MSG-I-004'), action: this.t('project.title'), run: () => this.emit('app-new-project') };
    }
    if (!approval) {
      const withKey = this.#keyStep(state, store);
      if (withKey) return withKey;
      // 作った直後だけ、最初の依頼の例を出す
      const project = state.projects.find((p) => p.id === state.selection?.projectId);
      const example = project?.threads.length === 0 && state.presets.find((p) => p.id === project.presetId)?.example;
      if (example) return { text: this.t('MSG-I-005', { 例: example }), action: this.t('project.start'), run: () => store.suggest(example) };
      // 比べている途中なら、比べる画面へ戻れる
      return state.compare ? { text: this.t('compare.going'), action: this.t('compare.show'), run: () => this.emit('app-show-compare') } : null;
    }
    return {
      text: this.t('MSG-I-006', { 'AI 名': store.aiName(store.thread(approval.threadId)?.provider) }),
      action: this.t('thread.review'),
      run: () => this.emit('app-review', approval.id),
    };
  }

  /**
   * 利用枠の上限で止まった会話。同じ AI の API キーを登録してあれば、API キー方式に切り替えて
   * 同じ依頼をもう一度送る1ボタンを出す（SC-03 EV-20・PT-05、MSG-E-015）
   */
  #keyStep(state: AppState, store: AppStore): NextStep | null {
    const thread = store.thread(state.selection?.threadId);
    if (thread?.status !== 'failed') return null;
    const error = state.events.findLast((e) => e.kind === 'error');
    if (error?.kind !== 'error' || error.payload.code !== 'ERR-105') return null;
    const ai = state.ais.find((a) => a.provider === thread.provider);
    if (!ai || ai.authMethod !== 'signin' || !ai.apiKeyLast4) return null;
    const asked = state.events.findLast((e) => e.kind === 'user_message' && !e.payload.auto);
    const text = asked?.kind === 'user_message' ? asked.payload.text : '';
    return {
      text: errorText(new AppError('ERR-105'), { 'AI 名': ai.label, ...error.payload.params }),
      action: this.t('ai.continueWithKey'),
      run: () =>
        void store.run(async () => {
          await store.useApiKey(thread.provider);
          if (text) await store.send(text);
        }),
    };
  }

  protected renderReady(): Child {
    const { state, store } = this.model;
    if (!state || !store) return null;
    const { selection, projects, events } = state;
    const project = projects.find((p) => p.id === selection?.projectId);
    const thread = store.thread(selection?.threadId);
    const usable = state.ais.filter((a) => a.usable);
    const ai = store.aiName(thread?.provider ?? this.#nextAi());
    const pane = thread?.pane;
    if (thread && pane?.terminal) this.#terminals.add(thread.id);
    for (const id of this.#terminals) if (!store.thread(id)?.pane.terminal) this.#terminals.delete(id);
    const active = thread !== undefined && isActive(thread);
    const choice = project && this.#choice(state, project, thread);
    const branch = thread?.branch ?? state.git?.branch ?? null;
    // 札から開いた設定は、会話を移ったら閉じる
    const here = selection ? `${selection.projectId}/${selection.threadId}` : '';
    if (here !== this.#here) {
      this.#here = here;
      this.#options.value = false;
    }
    return [this.#renderDelete(), thread && this.#renderAsking(state, store, thread), h(
      'div',
      { key: 'columns', class: ['columns', pane?.changes && 'with-changes'].filter(Boolean).join(' ') },
      h('nav', { key: 'nav', class: 'panel', attrs: { 'aria-label': this.t('list.label') } }, this.#renderList(state, store)),
      h(
        'main',
        { key: 'main', class: 'panel center' },
        this.renderNextStep(),
        // ⑤ どこで・どの AI で動いているか
        h('p', { key: 'meta', class: 'meta' }, [project?.name, branch, ai, choice?.modelLabel, choice?.effortLabel].filter(Boolean).join('  ・  ')),
        h('header', { key: 'header' }, h('h1', null, thread?.title ?? this.t('thread.new')), project && this.#renderHeaderTools(state, store, project, thread)),
        // 会話ごとに作り直して、スクロールの位置を持ち越さない
        h(Conversation, { key: `log-${thread?.id}`, model: { items: toTimeline(events), label: this.t('thread.log'), selectedKey: null, ai, aiName: (p) => store.aiName(p), limit: state.settings?.maxParallel ?? 3, services: linkServices(state), writing: active } }),
        project && !thread && this.#renderReuse(state, store, project),
        choice?.overlaps && h('p', { key: 'overlaps', class: 'note', attrs: { role: 'status' } }, this.t('MSG-W-003')),
        h(Composer, {
          key: 'composer',
          model: {
            active,
            disabled: state.connection !== 'ready' || !project,
            send: this.#send,
            stop: this.#stop,
            // 新しい会話で、2つの AI がつながっているときだけ
            compare: !thread && usable.length > 1 ? this.#compare : null,
            chips: project && choice ? this.#chips(project, thread, choice) : [],
            panel: project && choice && this.#options.value ? this.#renderOptions(state, project, thread, choice) : null,
            notice: choice ? this.#renderNext(thread, choice) : null,
            text: project ? store.draft(project.id, thread?.id ?? null) : '',
            change: (text) => project && this.#change(store, project.id, thread?.id ?? null, text),
          },
        }),
        thread && this.#renderTermbar(state, store, thread, project?.name ?? '', branch),
        [...this.#terminals].map((id) =>
          h(TerminalView, { key: `terminal-${id}`, class: 'terminal', attrs: { hidden: id === thread?.id ? null : '' }, model: { threadId: id, client: store.terminals } }),
        ),
      ),
      thread &&
        pane?.changes &&
        h(
          'aside',
          { key: 'changes', class: 'panel' },
          h(ChangesPane, {
            key: `changes-${thread.id}`,
            model: {
              files: state.changes.files,
              turns: requests(events).filter((r) => state.changes.turns.includes(r.turnNo)),
              turnNo: state.changes.turnNo,
              busy: active || state.connection !== 'ready',
            },
            on: {
              'app-turn': (e) => void store.showChanges(e.detail),
              'app-revert': (e) => (this.#reverting.value = e.detail),
              'app-open-file': (e) => void store.run(() => store.openFile(thread.id, e.detail)),
            },
          }),
        ),
    )];
  }

  #change(store: AppStore, projectId: string, threadId: string | null, text: string): void {
    // 書いた文を全部消したら、前回をもとにする案内も終わる
    if (threadId === null && !text.trim()) store.clearDraft(projectId, null);
    else store.writeDraft(projectId, threadId, text);
  }
  /**
   * 新しい会話の欄の上（D-70②、FR-60）。何も書いていなければ、同じプロジェクトの前回の依頼を3つまで。
   * 選んだあとは、直すところの案内と、前回できたファイルの名前（押したものだけ依頼に添える）
   */
  #renderReuse(state: AppState, store: AppStore, project: ProjectListItem): Child {
    const text = store.draft(project.id, null);
    const disabled = state.connection !== 'ready';
    if (state.reuse?.projectId === project.id && text.trim()) {
      const line = (file: string) => this.t('reuse.fileLine', { ファイル: file });
      const files = state.reuse.files.filter((file) => !text.includes(line(file))).slice(0, REUSE_FILES);
      return h(
        'div',
        { key: 'reuse', class: 'reuse', attrs: { role: 'group', 'aria-label': this.t('reuse.title') } },
        h('p', { class: 'note', attrs: { role: 'status' } }, this.t('reuse.note')),
        files.length > 0 && [
          h('p', { key: 'files', class: 'note' }, this.t('reuse.files')),
          h('div', { key: 'chips', class: 'row' }, files.map((file) => h(Button, { key: file, model: { label: file, look: 'chip', disabled }, on: { 'ui-activate': () => store.addDraft(project.id, null, line(file)) } }))),
        ],
      );
    }
    const recent = text.trim() ? [] : project.threads.filter((x, i, all) => x.status !== 'idle' && !isActive(x) && all.findIndex((y) => y.title === x.title) === i).slice(0, REUSE_RECENT);
    if (recent.length === 0) return null;
    return h(
      'div',
      { key: 'reuse', class: 'reuse', attrs: { role: 'group', 'aria-label': this.t('reuse.title') } },
      h('p', { class: 'note' }, this.t('reuse.title')),
      h('div', { class: 'row' }, recent.map((x) => h(Button, { key: x.id, model: { label: x.title, look: 'chip', disabled }, on: { 'ui-activate': () => void store.run(() => store.reuseRequest(x.id)) } }))),
    );
  }

  /** いま使う AI・モデル・深さ・権限と、同じフォルダで重なっているか */
  #choice(state: AppState, project: ProjectListItem, thread: Thread | undefined): Choosing {
    const next = thread ? this.#nextFor(thread) : null;
    const provider = next?.provider ?? thread?.provider ?? this.#nextAi() ?? null;
    const draft = this.#draft.value;
    const inherited = provider === project.defaultProvider ? project.defaultModel : null;
    const model = next ? next.model : thread ? thread.model : draft.model === undefined ? inherited : draft.model || null;
    const effort = next?.effort ?? thread?.reasoningEffort ?? draft.reasoningEffort ?? project.reasoningEffort;
    const list = provider ? state.models[provider] : undefined;
    const known = list?.items.find((m) => (model ? m.modelId === model : m.isDefault));
    const folder = thread?.workPath ?? project.folderPath;
    return {
      provider,
      model,
      effort,
      modelLabel: known?.displayName ?? model ?? this.t('model.default'),
      effortLabel: this.t(`effort.${effort}`),
      mode: thread?.permissionMode ?? project.permissionMode,
      overlaps: state.projects.some((p) => p.threads.some((x) => x.id !== thread?.id && x.workPath === folder && isActive(x))),
    };
  }
  /** 入力欄の下の札（⑨⑩）。モデル・深さはその場で開き、権限はプロジェクトの設定で変える */
  #chips(project: ProjectListItem, thread: Thread | undefined, choice: Choosing): ComposerChip[] {
    const usage = this.model.state?.usage ?? null;
    return [
      {
        key: 'model',
        label: this.t('model.chip', { モデル: choice.modelLabel }),
        pressed: this.#options.value,
        run: () => (this.#options.value = !this.#options.value),
      },
      { key: 'mode', label: this.t(`mode.${choice.mode}`), pressed: null, run: () => this.emit('app-project', project.id) },
      // API キー方式のときだけ、利用量の目安（FR-34、MSG-W-008）。押すと上限を決められる AI の画面へ
      ...(usage && thread && usage.provider === thread.provider
        ? [{ key: 'usage', label: this.t('MSG-W-008', { 金額: usd(usage.thread), 合計: usd(usage.month) }), pressed: null, run: () => this.emit('app-connect') }]
        : []),
    ].filter((chip) => chip.key !== 'model' || thread || choice.provider);
  }
  /** この会話から、別の AI で続けられるか。返事の途中・まだ何も無い会話では続けられない */
  #canHandoff(state: AppState, thread: Thread): boolean {
    return !isActive(thread) && state.events.length > 0;
  }
  /** モデルを選んだとき（D-75）。別の AI のモデルなら、次の依頼を送るまで切り替えずに覚えておく */
  #pickModel(thread: Thread | undefined, choice: Choosing, { provider, model }: ModelPick): void {
    const store = this.model.store!;
    this.#options.value = false;
    if (!thread) {
      const { reasoningEffort, worktree } = this.#draft.value;
      this.#provider.value = provider;
      this.#draft.value = { model, ...(reasoningEffort && { reasoningEffort }), ...(worktree !== undefined && { worktree }) };
    } else if (provider !== thread.provider) {
      this.#next.value = { threadId: thread.id, provider, model: model || null, effort: choice.effort };
    } else {
      this.#next.value = null;
      if ((model || null) !== thread.model) void store.run(() => store.setModel(thread.id, { model }));
    }
  }
  #pickEffort(thread: Thread | undefined, effort: EffortChoice): void {
    const store = this.model.store!;
    const next = thread && this.#nextFor(thread);
    if (next) this.#next.value = { ...next, effort };
    else if (thread) void store.run(() => store.setModel(thread.id, { reasoningEffort: effort }));
    else this.#draft.value = { ...this.#draft.value, reasoningEffort: effort };
  }
  /** 札から開く設定：モデルの一覧と思考の深さ・作業場所の分け方（新しい会話だけ） */
  #renderOptions(state: AppState, project: ProjectListItem, thread: Thread | undefined, choice: Choosing): Child {
    const can = !thread || this.#canHandoff(state, thread);
    const groups = state.ais
      .filter((a) => a.usable || a.provider === choice.provider)
      // いま使っている AI を先に出す
      .sort((a, b) => Number(b.provider === thread?.provider) - Number(a.provider === thread?.provider))
      .map((a): ModelGroup => {
        const other = thread !== undefined && a.provider !== thread.provider;
        return {
          provider: a.provider,
          label: a.label,
          note: !thread ? '' : !other ? this.t('model.here') : this.t(can ? 'handoff.note' : 'handoff.later'),
          list: state.models[a.provider],
          disabled: other && !can,
          oldVersion: a.versionStatus === 'old' ? (a.cliVersion ?? '') : null,
        };
      });
    return [
      h(ModelMenu, {
        key: `model-${thread?.id}`,
        model: { groups, provider: choice.provider, model: choice.model, effort: choice.effort, disabled: state.connection !== 'ready' },
        on: {
          'app-pick-model': (e) => this.#pickModel(thread, choice, e.detail),
          'app-pick-effort': (e) => this.#pickEffort(thread, e.detail),
          'app-update-ai': () => this.emit('app-connect'),
        },
      }),
      !thread &&
        h(Checkbox, {
          key: 'worktree',
          model: { label: this.t('worktree.split'), checked: this.#draft.value.worktree ?? project.useWorktree },
          on: { 'ui-change': (e) => (this.#draft.value = { ...this.#draft.value, worktree: e.detail === true }) },
        }),
    ];
  }
  /** 次の依頼から別の AI になることを、送る前に知らせる。送るまでは元に戻せる */
  #renderNext(thread: Thread | undefined, choice: Choosing): Child {
    const next = thread && this.#nextFor(thread);
    if (!next) return null;
    return [
      h('p', { key: 'text' }, this.t('handoff.next', { モデル: choice.modelLabel, 'AI 名': this.model.store!.aiName(next.provider) })),
      h(Button, { key: 'undo', model: { label: this.t('handoff.undo'), look: 'chip' }, on: { 'ui-activate': () => (this.#next.value = null) } }),
    ];
  }
  /** この会話で、次の依頼から使うと決めた別の AI */
  #nextFor(thread: Thread): NextAi | null {
    const next = this.#next.value;
    return next?.threadId === thread.id && this.model.state?.ais.some((a) => a.provider === next.provider && a.usable) ? next : null;
  }
  /** 題名の右：変更点の開閉と、そのほかの操作（ルールと設定・会話を消す） */
  #renderHeaderTools(state: AppState, store: AppStore, project: ProjectListItem, thread: Thread | undefined): Child {
    const off = state.connection !== 'ready';
    const active = thread !== undefined && isActive(thread);
    // まだ何も頼んでいない会話には、使い直す依頼も終わりも無い
    const asked = thread !== undefined && thread.status !== 'idle' && !active;
    const items = [
      ...(asked ? [{ id: 'close', label: this.t(thread.closed ? 'thread.reopen' : 'thread.close') }] : []),
      { id: 'rules', label: this.t('settings.open') },
      // 作業セット（Phase 2）。関連の画面を出すサービスが1つも開いていなければ出さない
      ...(phase2Shown(state.launch) && state.launch.services.length > 0 ? [{ id: 'worksets', label: this.t('worksets.title') }] : []),
      ...(thread && !active ? [{ id: 'delete', label: this.t('delete.thread') }] : []),
    ];
    return [
      asked && h(Button, { key: 'reuse', model: { label: this.t('reuse.button'), look: 'tool', disabled: off }, on: { 'ui-activate': () => void store.run(() => store.reuseRequest(thread.id)) } }),
      thread &&
        h(Button, {
          key: 'changes',
          model: { label: this.t('changes.title'), look: 'tool', pressed: thread.pane.changes, disabled: off },
          on: { 'ui-activate': () => void store.run(() => store.setPane(thread.id, { changes: !thread.pane.changes })) },
        }),
      h(Menu, {
        key: 'more',
        model: { label: this.t('menu.more'), items },
        on: {
          'ui-select': (e) => {
            if (e.detail === 'rules') this.emit('app-project', project.id);
            else if (e.detail === 'close' && thread) void store.run(() => store.setClosed(thread.id, !thread.closed));
            else if (e.detail === 'worksets') this.emit('app-work-sets');
            else if (e.detail === 'delete' && thread) void this.#askDelete(thread.id);
          },
        },
      }),
    ];
  }
  /** ターミナルの帯と Git（⑬⑭）。Git の操作は、Git で管理しているフォルダだけに出す */
  #renderTermbar(state: AppState, store: AppStore, thread: Thread, projectName: string, branch: string | null): Child {
    const { git } = state;
    const off = state.connection !== 'ready';
    const working = off || isActive(thread);
    const ask = (name: 'branch' | 'commit' | 'push', label: string, disabled: boolean) =>
      h(Button, { key: name, model: { label, look: 'tool', disabled }, on: { 'ui-activate': () => (this.#asking.value = name) } });
    return h(
      'div',
      { key: 'termbar', class: 'termbar' },
      h(Button, {
        key: 'terminal',
        model: { label: this.t('terminal.title'), look: 'tool', pressed: thread.pane.terminal, disabled: off },
        on: { 'ui-activate': () => void store.run(() => store.setPane(thread.id, { terminal: !thread.pane.terminal })) },
      }),
      h('span', { class: 'where' }, [projectName, branch].filter(Boolean).join('  ・  ')),
      git && [
        ask('branch', this.t('git.branch', { ブランチ: git.branch ?? this.t('git.noBranch') }), working),
        ask('commit', git.files ? this.t('git.commitCount', { 件数: git.files }) : this.t('git.commit'), working || !git.files),
        git.remote && git.branch && ask('push', git.unpushed ? this.t('git.pushCount', { 件数: git.unpushed }) : this.t('git.push'), off || !git.unpushed),
      ],
    );
  }
  /** 元に戻す・Git の前に確かめる */
  #renderAsking(state: AppState, store: AppStore, thread: Thread): Child {
    const { git } = state;
    const asking = this.#asking.value;
    const turnNo = this.#reverting.value;
    const close = () => {
      this.#asking.value = null;
      this.#reverting.value = null;
    };
    const on = { 'ui-dismiss': close };
    const confirm = (title: string, text: string, action: string, work: () => Promise<void>) =>
      h(ConfirmDialog, {
        key: 'confirm',
        model: {
          title,
          text,
          action,
          run: async () => {
            await store.run(work);
            close();
          },
        },
        on,
      });
    if (turnNo !== null) {
      const text = requests(state.events).find((r) => r.turnNo === turnNo)?.text ?? '';
      const ask = this.t('MSG-C-006', { 時点: this.t('changes.point', { 依頼: text }) });
      return confirm(this.t('changes.revert'), ask, this.t('changes.revertYes'), () => store.revert(thread.id, turnNo));
    }
    if (!git || !asking) return null;
    if (asking === 'commit') {
      const run = (message: string) => store.run(() => store.commit(thread.id, message));
      return h(CommitDialog, { key: 'commit', model: { git, suggest: () => store.suggestMessage(thread.id), run }, on });
    }
    if (asking === 'branch') {
      const run = (name: string, create: boolean) => store.run(() => store.switchBranch(thread.id, name, create));
      return h(BranchDialog, { key: 'branch', model: { git, run }, on });
    }
    const { remote, branch } = git;
    if (!remote || !branch) return null;
    const ask = this.t('MSG-C-005', { 送り先: `${remote.name}（${remote.url}）`, ブランチ: branch });
    return confirm(this.t('git.push'), ask, this.t('git.pushYes'), () => store.push(thread.id, remote.name, branch));
  }
  #renderDelete(): Child {
    const { store } = this.model;
    const target = this.#deleting.value;
    if (!target || !store) return null;
    const { threadId, worktree, uncommitted } = target;
    const close = () => (this.#deleting.value = null);
    return h(ConfirmDialog, {
      key: 'deleting',
      model: {
        title: this.t('delete.thread'),
        text: this.t(worktree ? 'MSG-C-003' : 'delete.threadOnly', { 件数: 1 }) + (uncommitted ? `。${this.t('MSG-W-011', { 件数: uncommitted })}` : ''),
        action: this.t('delete.yes'),
        option: worktree ? this.t('delete.worktree') : '',
        run: async (removeWorktree) => {
          await store.run(() => store.deleteThread(threadId, removeWorktree));
          close();
        },
      },
      on: { 'ui-dismiss': close },
    });
  }
  async #askDelete(threadId: string): Promise<void> {
    this.#deleting.value = { threadId, ...(await this.model.store!.inspectThread(threadId)) };
  }

  #renderList(state: AppState, store: AppStore): Child {
    const items = state.projects.flatMap((p): ThreadListItem[] => [
      { type: 'project', id: p.id, name: p.name },
      ...p.threads.map((thread) => ({ type: 'thread' as const, thread, ai: store.aiName(thread.provider) })),
    ]);
    const { selection } = state;
    return [
      h(ThreadList, {
        model: { items, selectedKey: selection?.threadId ?? selection?.projectId ?? null, label: this.t('list.label') },
        on: {
          'ui-select': (e) => {
            const thread = store.thread(e.detail);
            void store.run(() => store.select(thread?.projectId ?? e.detail, thread?.id ?? null));
          },
        },
      }),
      h(Button, {
        key: 'new-thread',
        model: { label: this.t('list.newThread'), look: 'dashed', disabled: !selection },
        on: { 'ui-activate': () => selection && void store.run(() => store.select(selection.projectId, null)) },
      }),
      h(Button, {
        key: 'new-project',
        model: { label: this.t('list.newProject'), look: 'dashed' },
        on: { 'ui-activate': () => this.emit('app-new-project') },
      }),
    ];
  }

  /** 新しい会話で使う AI。選んだもの → プロジェクトの既定 → 使える最初のもの */
  #nextAi(): ProviderId | undefined {
    const { state } = this.model;
    const usable = state?.ais.filter((a) => a.usable).map((a) => a.provider) ?? [];
    const project = state?.projects.find((p) => p.id === state.selection?.projectId);
    return [this.#provider.value, project?.defaultProvider].find((p) => p && usable.includes(p)) ?? usable[0];
  }
  readonly #compare = async (text: string): Promise<boolean> => {
    this.emit('app-compare', text);
    return true;
  };
  readonly #send = (text: string): Promise<boolean> => {
    const { store } = this.model;
    if (!store) return Promise.resolve(false);
    const thread = store.thread(this.model.state?.selection?.threadId);
    const next = thread && this.#nextFor(thread);
    if (next) {
      return store.run(async () => {
        try {
          await store.sendToOtherAi(text, next.threadId, next.provider, { model: next.model ?? '', reasoningEffort: next.effort });
        } finally {
          // 新しい会話ができていれば、もとの会話に予定は残さない
          if (this.model.state?.selection?.threadId !== next.threadId) this.#next.value = null;
        }
      });
    }
    const provider = this.#nextAi();
    const start: ThreadStart = { ...this.#draft.value, ...(provider && { provider }) };
    return store.run(async () => {
      await store.sendDraft(text, start);
      this.#draft.value = {};
    });
  };
  readonly #stop = (): Promise<boolean> => {
    const { state, store } = this.model;
    const threadId = state?.selection?.threadId;
    return store && threadId ? store.run(() => store.stop(threadId)) : Promise.resolve(false);
  };
}
define(ChatScreen);

/** 新しい会話に出す前回の依頼と、選べる前回のファイルの数（並べすぎない） */
const REUSE_RECENT = 3;
const REUSE_FILES = 5;

/** 次の依頼から使う、別の AI。model の null は AI の既定 */
interface NextAi {
  threadId: string;
  provider: ProviderId;
  model: string | null;
  effort: EffortChoice;
}
interface Choosing {
  provider: ProviderId | null;
  model: string | null;
  effort: EffortChoice;
  modelLabel: string;
  effortLabel: string;
  mode: PermissionMode;
  overlaps: boolean;
}

const isActive = (thread: Thread): boolean => thread.status === 'running' || thread.status === 'awaiting_approval';
