/** プロジェクトと会話を作る・設定を変える・消す。会話を進めるのは Orchestrator。 */
import type { NewEvent, PanelService, PermissionMode, Project, ProviderId, Thread } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import { ulid } from '#core/ulid';
import type { AiConnections } from './ai-connections.ts';
import type { Checkpoints } from './checkpoints.ts';
import type { EventBus } from './event-bus.ts';
import type { Git } from './git.ts';
import { summarize } from './handoff.ts';
import type { Journal } from './journal.ts';
import type { Models } from './models.ts';
import { MATERIALS_FOLDER } from '#contracts/first-run';
import { isGuardedPath } from './permission.ts';
import { DEFAULT_TITLE, type Orchestrator } from './orchestrator.ts';
import { requireWritableFolder } from './paths.ts';
import { PRESETS, PRESET_VERSION } from './presets.ts';
import { copyRules, createRules, sameRules } from './rules.ts';
import type { NewThread, Store } from './store.ts';
import type { Terminals } from './terminals.ts';
import { isActive } from './thread-machine.ts';

export interface WorkspaceDeps {
  store: Store;
  bus: EventBus;
  orchestrator: Orchestrator;
  connections: AiConnections;
  models: Models;
  git: Git;
  journal: Journal;
  checkpoints: Checkpoints;
  terminals: Terminals;
}

export class Workspace {
  readonly #deps: WorkspaceDeps;

  constructor(deps: WorkspaceDeps) {
    this.#deps = deps;
  }

  /** extra は初回体験だけが使う（使える AI を既定にする・（　）の雛形でないルールで始める、D-69） */
  createProject({ presetId, folderPath, name }: ParamsOf<'project.create'>, extra: { provider?: ProviderId; rules?: string } = {}): Project {
    const { store, connections } = this.#deps;
    const service = store.listServicePresets().find((p) => p.id === presetId);
    const preset = PRESETS.find((p) => p.id === presetId) ?? service;
    if (!preset) throw new AppError('ERR-006');
    const folder = requireWritableFolder(folderPath);
    const provider = extra.provider ?? preset.provider ?? store.lastUsedProvider() ?? connections.list().find((a) => a.usable)?.provider ?? 'claude_code';
    // ルールのファイルが作れなければ、プロジェクトも作らない
    const project = store.transaction(() => {
      const created = store.createProject({ preset, presetVersion: service?.release ?? PRESET_VERSION, name, folderPath: folder, provider });
      createRules(folder, extra.rules ?? preset.rulesTemplate);
      return created;
    });
    return this.#projectChanged(project);
  }

  updateProject({ projectId, version, folderPath, defaultModel, toolPlaces, ...rest }: ParamsOf<'project.update'>): Project {
    const { store, orchestrator } = this.#deps;
    const patch = {
      ...rest,
      ...(folderPath !== undefined && { folderPath: requireWritableFolder(folderPath) }),
      ...(defaultModel !== undefined && { defaultModel: defaultModel || null }),
      // 画面からは取り消すだけ。足せるのは、許可の画面で中身を見て選んだときだけ（D-79）
      ...(toolPlaces !== undefined && { toolPlaces: store.getProject(projectId).toolPlaces.filter((place) => toolPlaces.includes(place)) }),
    };
    if (folderPath === undefined) return this.#projectChanged(store.updateProject(projectId, version, patch));
    // 進行中の会話の足元のフォルダは変えない
    const release = orchestrator.hold(store.listThreads(projectId).map((t) => t.id));
    try {
      return this.#projectChanged(store.updateProject(projectId, version, patch));
    } finally {
      release();
    }
  }

  async deleteProject({ projectId, version, removeWorktrees = false }: ParamsOf<'project.delete'>): Promise<void> {
    const { store, bus, orchestrator, git, checkpoints, terminals } = this.#deps;
    const project = store.getProject(projectId);
    if (project.version !== version) throw new AppError('ERR-007');
    const threads = store.listThreads(projectId);
    const release = orchestrator.hold(threads.map((t) => t.id));
    try {
      await terminals.closeFor(threads.map((t) => t.id));
      if (removeWorktrees) {
        const branches = new Map(threads.flatMap((t) => (t.branch ? [[t.branch, t.workPath] as const] : [])));
        for (const [branch, workPath] of branches) await git.removeWorktree(project.folderPath, { workPath, branch });
      }
      const clean = checkpoints.collect(threads.map((t) => t.id), project.folderPath);
      store.deleteProject(projectId);
      void clean();
    } finally {
      release();
    }
    bus.publish({ type: 'removed', data: { projectId, threadId: null } });
  }

  /** extra は、比べるとき（権限の強さを変える・比べる記録に結ぶ）と、横の窓の会話（D-71）だけが使う */
  async createThread(input: ParamsOf<'thread.create'>, extra: { permissionMode?: PermissionMode; compareRunId?: string; panelService?: PanelService } = {}): Promise<Thread> {
    const { store, connections, models } = this.#deps;
    let project = store.getProject(input.projectId);
    const provider = connections.choose(input.provider ?? project.defaultProvider);
    // プロジェクトのモデルは、既定の AI のもの
    const inherited = input.model === undefined && provider === project.defaultProvider;
    const wanted = (inherited ? project.defaultModel : input.model) || null;
    const gone = models.goneLabel(provider, wanted);
    if (gone && inherited) project = this.#projectChanged(store.updateProject(project.id, project.version, { defaultModel: null }));

    const id = ulid();
    const tree = (input.worktree ?? project.useWorktree) ? await this.#deps.git.addWorktree(project.folderPath, id) : null;
    if (tree) copyRules(project.folderPath, tree.workPath, true);
    const reasoningEffort = input.reasoningEffort ?? project.reasoningEffort;
    const model = gone ? null : wanted;
    return this.#insert(
      project.id,
      {
        id,
        title: DEFAULT_TITLE,
        provider,
        model,
        reasoningEffort,
        // 作業空間の画面から頼まれた会話（FR-33）は、プロジェクトが「任せる」でも確認してから実行にする。依頼の中身は Web から来るので、確認なしで動かさない
        permissionMode: extra.permissionMode ?? (input.fromService && project.permissionMode === 'auto' ? 'ask' : project.permissionMode),
        workPath: tree?.workPath ?? project.folderPath,
        branch: tree?.branch ?? null,
        ...(extra.compareRunId && { compareRunId: extra.compareRunId }),
        ...(extra.panelService && { panelService: extra.panelService }),
      },
      gone ? { kind: 'model_change', payload: { model, reasoningEffort, gone } } : null,
    );
  }

  setModel({ threadId, model, reasoningEffort }: ParamsOf<'thread.setModel'>): Thread {
    const { store, journal } = this.#deps;
    const before = store.getThread(threadId);
    const next = { model: model === undefined ? before.model : model || null, reasoningEffort: reasoningEffort ?? before.reasoningEffort };
    if (next.model === before.model && next.reasoningEffort === before.reasoningEffort) return before;
    return journal.append(threadId, { kind: 'model_change', payload: next }, next);
  }

  /**
   * 前回の依頼（D-70②）。会話の最初の依頼の文と、AI が作ったファイルの名前を返すだけで、何も作らず変えない。
   * 別の AI で続けた会話は、最初の会話の依頼を返す。作業場所を分けた会話のファイルは、新しい会話からは見えないので返さない
   */
  async reuse(threadId: string): Promise<{ text: string; files: string[] }> {
    const { store, checkpoints } = this.#deps;
    const thread = store.getThread(threadId);
    const line = store.threadLine(threadId);
    const text = line.map((t) => store.firstRequest(t.id)).find((found) => found !== null) ?? null;
    if (text === null) throw new AppError('ERR-008');
    if (thread.workPath !== store.getProject(thread.projectId).folderPath) return { text, files: [] };
    const files = new Set<string>();
    for (const t of line) for (const f of await checkpoints.changes(t.id)) if (f.change !== 'delete' && !isGuardedPath(f.path) && !f.path.startsWith(`${MATERIALS_FOLDER}/`)) files.add(f.path);
    return { text, files: [...files] };
  }

  /** 本人が「この仕事は終わり」にする・取り消す（D-70⑥）。動いている会話は終わりにできない */
  setClosed(threadId: string, closed: boolean): Thread {
    const { store, bus } = this.#deps;
    if (closed && isActive(store.getThread(threadId).status)) throw new AppError('ERR-008');
    const thread = store.setClosed(threadId, closed);
    bus.publish({ type: 'thread', data: thread });
    return thread;
  }

  /** 要点を持った新しい会話を、同じ作業フォルダで始める。元の会話は残す。 */
  handoff({ threadId, provider, model, reasoningEffort }: ParamsOf<'thread.handoff'>): Thread {
    const { store, connections } = this.#deps;
    const from = store.getThreadRecord(threadId);
    if (isActive(from.status) || from.provider === provider) throw new AppError('ERR-008');
    connections.launch(provider); // つながっていなければ、ここで理由を返す
    return this.#insert(
      from.projectId,
      {
        id: ulid(),
        title: from.title,
        provider,
        model: model || null,
        reasoningEffort: reasoningEffort ?? from.reasoningEffort,
        permissionMode: from.permissionMode,
        workPath: from.workPath,
        branch: from.branch,
        continuedFrom: from.id,
        panelService: from.panelService,
      },
      { kind: 'handoff', payload: { fromTitle: from.title, fromProvider: from.provider, summary: summarize(store.allEvents(threadId)) } },
    );
  }

  async inspectThread(threadId: string): Promise<{ worktree: boolean; uncommitted: number }> {
    const { store, git } = this.#deps;
    const thread = store.getThread(threadId);
    if (!this.#ownsWorktree(thread)) return { worktree: false, uncommitted: 0 };
    // 写しただけのルールは、失う変更に数えない
    const copied = sameRules(store.getProject(thread.projectId).folderPath, thread.workPath);
    return { worktree: true, uncommitted: await git.uncommitted(thread.workPath, copied) };
  }

  setPane({ threadId, ...change }: ParamsOf<'thread.setPane'>): Thread {
    const { store, bus } = this.#deps;
    const thread = store.patchThread(threadId, { pane: { ...store.getThread(threadId).pane, ...change } });
    bus.publish({ type: 'thread', data: thread });
    return thread;
  }

  async deleteThread(threadId: string, removeWorktree: boolean): Promise<void> {
    const { store, bus, orchestrator, git, checkpoints, terminals } = this.#deps;
    const thread = store.getThread(threadId);
    const release = orchestrator.hold([threadId]);
    try {
      await terminals.closeFor([threadId]);
      if (removeWorktree && thread.branch && this.#ownsWorktree(thread)) {
        await git.removeWorktree(store.getProject(thread.projectId).folderPath, { workPath: thread.workPath, branch: thread.branch });
      }
      const clean = checkpoints.collect([threadId], store.getProject(thread.projectId).folderPath);
      store.deleteThread(threadId);
      void clean();
    } finally {
      release();
    }
    bus.publish({ type: 'removed', data: { projectId: thread.projectId, threadId } });
  }

  /**
   * 会話を全部消す（設定の「データ」、F-SET-07）。プロジェクト・フォルダ・ルール・作業ツリーは残す。
   * 1つでも進行中なら何も消さない（ERR-008）。
   */
  async deleteAllThreads(): Promise<void> {
    const { store, bus, orchestrator, checkpoints, terminals } = this.#deps;
    const projects = store.listProjects(10_000).items;
    const ids = projects.flatMap((p) => p.threads.map((t) => t.id));
    if (ids.length === 0) return;
    const release = orchestrator.hold(ids);
    const cleans: (() => Promise<void>)[] = [];
    try {
      await terminals.closeFor(ids);
      for (const project of projects) cleans.push(checkpoints.collect(project.threads.map((t) => t.id), project.folderPath));
      store.transaction(() => ids.forEach((id) => store.deleteThread(id)));
    } finally {
      release();
    }
    for (const clean of cleans) void clean();
    for (const project of projects) for (const t of project.threads) bus.publish({ type: 'removed', data: { projectId: project.id, threadId: t.id } });
  }

  /** 別の AI で続けた会話と分け合っている作業ツリーは、片方だけでは消さない */
  #ownsWorktree(thread: Thread): boolean {
    return thread.branch !== null && !this.#deps.store.listThreads(thread.projectId).some((t) => t.id !== thread.id && t.branch === thread.branch);
  }
  #insert(projectId: string, input: NewThread, first: NewEvent | null): Thread {
    const { store, bus } = this.#deps;
    const { thread, event } = store.transaction(() => {
      const thread = store.createThread(projectId, input);
      if (input.continuedFrom && input.panelService) store.movePanel(input.continuedFrom, input.id, input.provider);
      return { thread, event: first && store.appendEvent(input.id, 0, first) };
    });
    if (event) bus.publish({ type: 'threadEvent', data: event });
    bus.publish({ type: 'thread', data: thread });
    return thread;
  }
  #projectChanged(project: Project): Project {
    this.#deps.bus.publish({ type: 'project', data: project });
    return project;
  }
}
