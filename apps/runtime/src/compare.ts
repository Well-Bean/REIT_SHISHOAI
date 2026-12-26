/**
 * 2つの AI で比べる（FR-45、2.4.13）。同じ依頼を Codex と Claude Code に、別々の作業ツリーで頼む。
 * 採ると、その作業ツリーの中身を手元のフォルダに当て、もう一方は止めて片づける。
 * 採った中身は Git の隠し参照に残すので、後から元に戻せる（人がその後に変えたファイルがあれば戻さない）。
 */
import type { CompareDifference, CompareRun, CompareSide, FileChange, ProviderId, Thread, ThreadEvent } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import { ulid } from '#core/ulid';
import type { ProviderRegistry } from '#providers/adapter';
import type { AiConnections } from './ai-connections.ts';
import type { Checkpoints } from './checkpoints.ts';
import type { EventBus } from './event-bus.ts';
import type { Git, Worktree } from './git.ts';
import type { Orchestrator } from './orchestrator.ts';
import { sameRules } from './rules.ts';
import type { CompareRunRow, Store } from './store.ts';
import { isActive } from './thread-machine.ts';
import type { Workspace } from './workspace.ts';

/** 比べる2つの AI。並べる順もこの順 */
const PAIR: readonly ProviderId[] = ['codex', 'claude_code'];
/** 画面に出す違いは4つまで（SC-16） */
const DIFFERENCES_MAX = 4;
/** まとめも4行まで（SC-16 の中央） */
const SUMMARY_LINES = 4;
/** AI に渡す答えと変更の長さ。利用枠を使いすぎないように切る */
const ANSWER_MAX = 4_000;
const DIFF_MAX = 12_000;

export interface CompareDeps {
  store: Store;
  bus: EventBus;
  orchestrator: Orchestrator;
  connections: AiConnections;
  workspace: Workspace;
  checkpoints: Checkpoints;
  git: Git;
  providers: ProviderRegistry;
  gitTrust?: { require(folder: string): void };
}

export class Compare {
  readonly #deps: CompareDeps;
  /** まとめている途中のもの。同じ比べるを2度押しても、AI には1度だけ頼む */
  readonly #summarizing = new Map<string, Promise<string>>();

  constructor(deps: CompareDeps) {
    this.#deps = deps;
  }

  async start({ projectId, prompt, mode = 'write' }: ParamsOf<'compare.start'>): Promise<CompareRun> {
    const { store, connections, workspace, orchestrator, git } = this.#deps;
    const project = store.getProject(projectId);
    // 先に確かめて、だめなら何も作らない
    for (const provider of PAIR) connections.launch(provider);
    const base = await git.head(project.folderPath);
    if (mode === 'write' && !base) throw new AppError('ERR-108');

    const id = ulid();
    store.createCompareRun({ id, projectId, prompt, mode, baseCommit: base });
    const made: Thread[] = [];
    try {
      for (const provider of PAIR) {
        made.push(
          await workspace.createThread(
            { projectId, provider, worktree: mode === 'write' },
            { compareRunId: id, ...(mode === 'read_only' && { permissionMode: 'read_only' as const }) },
          ),
        );
      }
    } catch (error) {
      for (const thread of made) await workspace.deleteThread(thread.id, true).catch(() => {});
      store.deleteCompareRun(id);
      throw error;
    }
    for (const thread of made) orchestrator.send(thread.id, prompt);
    return this.get(id);
  }

  async get(compareId: string): Promise<CompareRun> {
    const { store, checkpoints } = this.#deps;
    const row = store.getCompareRun(compareId);
    const threads = store.listCompareThreads(compareId);
    const changes = await Promise.all(threads.map((t) => (row.mode === 'write' && row.status === 'running' ? checkpoints.changes(t.id) : Promise.resolve([]))));
    const sides: CompareSide[] = threads.map((t, i) => {
      const files = changes[i]!;
      return {
        threadId: t.id,
        provider: t.provider,
        status: t.status,
        files: files.length,
        added: files.reduce((n, f) => n + f.added, 0),
        removed: files.reduce((n, f) => n + f.removed, 0),
      };
    });
    const differences = differ(changes);
    const settled = threads.length === PAIR.length && threads.every((t) => !isActive(t.status));
    return {
      id: row.id,
      projectId: row.projectId,
      prompt: row.prompt,
      mode: row.mode,
      status: row.status === 'running' && settled ? 'ready' : row.status,
      sides,
      differences: differences.slice(0, DIFFERENCES_MAX),
      more: Math.max(0, differences.length - DIFFERENCES_MAX),
      adoptedThreadId: row.adoptedThreadId,
      summary: row.summary,
      version: row.version,
    };
  }

  /**
   * 合わせて続ける（API-CMP-05）。もう一方の答えと変更を先に読んでから、選んだ方を採り（もう一方は片づく）、
   * 選んだ AI に、それを添えて続けて頼む。採った分は「元に戻す」で戻せる。
   */
  async merge({ compareId, threadId }: ParamsOf<'compare.merge'>): Promise<{ compare: CompareRun; turnNo: number }> {
    const { store, orchestrator, checkpoints } = this.#deps;
    const row = store.getCompareRun(compareId);
    const threads = store.listCompareThreads(compareId);
    const other = threads.find((t) => t.id !== threadId);
    if (row.status !== 'running' || !other || !threads.some((t) => t.id === threadId)) throw new AppError('ERR-008');
    const files = row.mode === 'write' ? await checkpoints.changes(other.id) : [];
    const prompt = mergePrompt(answerOf(store.allEvents(other.id)), files);
    await this.adopt({ compareId, version: row.version, threadId });
    const turnNo = orchestrator.send(threadId, prompt);
    return { compare: await this.get(compareId), turnNo };
  }

  /**
   * 違いを言葉でまとめる（API-CMP-06）。本人が押したときだけ、本人の既定の AI に読むだけで頼む。
   * 会話は作らず、許可も求めない（AI が何かしようとしたら断る）。画面が待ちきれなくても続け、次に読んだときに出す。
   */
  summarize({ compareId }: ParamsOf<'compare.summarize'>): Promise<string> {
    const row = this.#deps.store.getCompareRun(compareId);
    if (row.summary) return Promise.resolve(row.summary);
    let job = this.#summarizing.get(compareId);
    if (!job) {
      job = this.#summarize(compareId).finally(() => this.#summarizing.delete(compareId));
      this.#summarizing.set(compareId, job);
    }
    return job;
  }

  async #summarize(compareId: string): Promise<string> {
    const { store, connections, providers, checkpoints } = this.#deps;
    const row = store.getCompareRun(compareId);
    const threads = store.listCompareThreads(compareId);
    if (row.status !== 'running' || threads.length !== PAIR.length || threads.some((t) => isActive(t.status))) throw new AppError('ERR-008');
    const project = store.getProject(row.projectId);
    const provider = project.defaultProvider;
    const adapter = providers.get(provider);
    if (!adapter) throw new AppError('ERR-132', { params: { 'AI 名': provider } });
    const launch = connections.launch(provider);
    const sides = await Promise.all(
      threads.map(async (t) => ({ name: providers.get(t.provider)?.label ?? t.provider, answer: answerOf(store.allEvents(t.id)), files: row.mode === 'write' ? await checkpoints.changes(t.id) : [] })),
    );
    let text = '';
    this.#deps.gitTrust?.require(project.folderPath);
    try {
      await adapter.runTurn({
        threadId: compareId,
        workPath: project.folderPath,
        text: summaryPrompt(row.prompt, sides),
        launch,
        permissionMode: 'read_only',
        model: null,
        effort: null,
        ignorePatterns: project.ignorePatterns,
        sessionId: null,
        signal: new AbortController().signal,
        setSession: () => {},
        emit: (event) => {
          if (event.kind === 'assistant_message') text += event.payload.delta;
        },
        requestApproval: async () => 'deny',
      });
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('ERR-106');
    }
    const summary = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, SUMMARY_LINES)
      .join('\n')
      .slice(0, 2_000);
    if (!summary) throw new AppError('ERR-106');
    store.setCompareSummary(compareId, summary);
    return summary;
  }

  /** 採った方が終わっていれば、もう一方が動いていても許可を待っていても、聞かずに止める（PT-11） */
  async adopt({ compareId, version, threadId }: ParamsOf<'compare.adopt'>): Promise<CompareRun> {
    const { store, bus, orchestrator, workspace, git } = this.#deps;
    const row = this.#check(compareId, version, 'running');
    const threads = store.listCompareThreads(compareId);
    const chosen = threads.find((t) => t.id === threadId);
    if (!chosen || chosen.status !== 'completed') throw new AppError('ERR-008');
    const project = store.getProject(row.projectId);
    for (const other of threads.filter((t) => t !== chosen && isActive(t.status))) await orchestrator.stop(other.id);

    let commit: string | null = null;
    if (row.mode === 'write' && row.baseCommit) {
      commit = await git.snapshot(chosen.workPath, sameRules(project.folderPath, chosen.workPath));
      await git.keep(project.folderPath, `refs/shishoai/compare/${compareId.toLowerCase()}`, commit);
      if (!(await git.applyDiff(project.folderPath, row.baseCommit, commit))) {
        throw new AppError('ERR-109', { params: { 理由: '手元の同じファイルが変わっています。先にコミットするか、変更を戻してください' } });
      }
    }
    store.updateCompareRun(compareId, version, { status: 'adopted', adoptedThreadId: chosen.id, adoptedCommit: commit });
    // 採った会話は手元のフォルダで続ける。もう一方と作業ツリーは片づける
    const tree: Worktree | null = chosen.branch ? { workPath: chosen.workPath, branch: chosen.branch } : null;
    bus.publish({ type: 'thread', data: store.patchThread(chosen.id, { workPath: project.folderPath, branch: null }) });
    if (tree) await git.removeWorktree(project.folderPath, tree).catch(() => {});
    for (const other of threads.filter((t) => t !== chosen)) await workspace.deleteThread(other.id, true);
    return this.get(compareId);
  }

  async revert({ compareId, version }: ParamsOf<'compare.revert'>): Promise<CompareRun> {
    const { store, git } = this.#deps;
    const row = this.#check(compareId, version, 'adopted');
    if (row.mode !== 'write' || !row.baseCommit || !row.adoptedCommit) throw new AppError('ERR-008');
    const folder = store.getProject(row.projectId).folderPath;
    const drifted = await git.drifted(folder, row.baseCommit, row.adoptedCommit);
    if (drifted > 0 || !(await git.applyDiff(folder, row.baseCommit, row.adoptedCommit, true))) {
      throw new AppError('ERR-112', { params: { 件数: String(Math.max(drifted, 1)) } });
    }
    store.updateCompareRun(compareId, version, { status: 'reverted' });
    return this.get(compareId);
  }

  #check(compareId: string, version: number, want: CompareRunRow['status']): CompareRunRow {
    const row = this.#deps.store.getCompareRun(compareId);
    if (row.version !== version) throw new AppError('ERR-007');
    if (row.status !== want) throw new AppError('ERR-008');
    return row;
  }
}

/** 2つの AI で変え方が違うファイル。パスの順 */
function differ(changes: readonly (readonly FileChange[])[]): CompareDifference[] {
  const paths = [...new Set(changes.flatMap((files) => files.map((f) => f.path)))].sort();
  return paths.flatMap((path) => {
    const found = changes.map((files) => files.find((f) => f.path === path) ?? null);
    const same = found.every((f) => f && f.change === found[0]!.change && JSON.stringify(f.lines) === JSON.stringify(found[0]!.lines));
    return same ? [] : [{ path, sides: found.map((f) => f && { change: f.change, added: f.added, removed: f.removed }) }];
  });
}

/** その会話で AI が答えた文。長ければ後ろを残す */
function answerOf(events: readonly ThreadEvent[]): string {
  const text = events.flatMap((e) => (e.kind === 'assistant_message' ? [e.payload.delta] : [])).join('').trim();
  return text.length > ANSWER_MAX ? `…（略）${text.slice(-ANSWER_MAX)}` : text;
}

/** 変更を「--- パス」と差分の行で書く。長ければ切る */
function diffText(files: readonly FileChange[]): string {
  const text = files.map((f) => [`--- ${f.path}（${f.change}）`, ...(f.hidden ? ['（中身は出しません）'] : f.lines)].join('\n')).join('\n');
  return text.length > DIFF_MAX ? `${text.slice(0, DIFF_MAX)}\n…（略）` : text;
}

function mergePrompt(answer: string, files: readonly FileChange[]): string {
  return [
    '同じ依頼に、もう一つの AI も答えました。あなたの変更は、すでに作業フォルダに入っています。',
    `<もう一方の答え>\n${answer || '（文の答えはありません）'}\n</もう一方の答え>`,
    `<もう一方の変更>\n${files.length > 0 ? diffText(files) : '（ファイルの変更はありません）'}\n</もう一方の変更>`,
    'もう一方の良いところを取り入れて、両方の良いところを合わせてください',
  ].join('\n\n');
}

function summaryPrompt(prompt: string, sides: readonly { name: string; answer: string; files: readonly FileChange[] }[]): string {
  return [
    `次の依頼に、2つの AI が答えました。\n<依頼>\n${prompt}\n</依頼>`,
    ...sides.map((s) => `<${s.name}>\n答え：${s.answer || '（なし）'}\n変更：\n${s.files.length > 0 ? diffText(s.files) : '（なし）'}\n</${s.name}>`),
    `中身の違いを、日本語で${SUMMARY_LINES}行まで、1行ずつ書いてください。ファイルは変えず、ほかの文は付けずに、違いだけをまとめてください`,
  ].join('\n\n');
}
