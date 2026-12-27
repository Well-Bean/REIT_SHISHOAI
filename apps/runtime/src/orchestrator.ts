/** 命令 → 判定 → イベントの記録 → 知らせ。会話の状態を変えるのはこのクラスだけ。 */
import { setTimeout as delay } from 'node:timers/promises';
import type { NewEvent, ProviderId, Thread, ThreadStatus, TurnUsage } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import type { ApprovalAsk, ProviderAdapter, ProviderRegistry } from '#providers/adapter';
import type { Launch } from '#providers/cli';
import type { Checkpoints } from './checkpoints.ts';
import { DeltaBuffer } from './delta-buffer.ts';
import type { EventBus } from './event-bus.ts';
import { withHandoff, withRevert } from './handoff.ts';
import type { Models } from './models.ts';
import { canRemember, judge, outsideOf, riskOf } from './permission.ts';
import { copyRules, rulesForPrompt } from './rules.ts';
import type { Store, ThreadPatch, ThreadRecord } from './store.ts';
import { styleFor } from './persona.ts';
import { assertTransition, isActive } from './thread-machine.ts';
import type { OpenTools } from './tool-port.ts';

type Decision = 'approve' | 'deny';

/** 横の窓の会話（D-71）の、1回の依頼に足すもの */
export interface TurnExtras {
  /** 話し方の決まりに続けて添える決まり */
  style: string;
  /** 依頼の前に添える1行。無ければ null */
  note: string | null;
  tools: OpenTools | null;
}
export type PrepareTurn = (thread: Thread, emit: (event: NewEvent) => void) => Promise<TurnExtras | null>;

interface Turn {
  readonly threadId: string;
  readonly turnNo: number;
  readonly adapter: ProviderAdapter;
  readonly text: string;
  readonly launch: Launch;
  readonly abort: AbortController;
  readonly waiting: Map<string, (decision: Decision) => void>;
  done: Promise<void>;
  /** 利用者が「止める」を押した（中身のエラーによる中断と分ける） */
  stopping: boolean;
}

interface Commit {
  threadId: string;
  turnNo: number;
  status: ThreadStatus;
  events?: NewEvent[];
  patch?: ThreadPatch;
  queued?: boolean;
  /** 同じトランザクションで書くもの */
  also?: () => void;
}

/** 「止める」は5秒以内（AT-008）。AI が応じなくても、ここで待つのをやめる。 */
const STOP_GRACE_MS = 4000;

export const DEFAULT_TITLE = '新しい会話';

export class Orchestrator {
  readonly #store: Store;
  readonly #bus: EventBus;
  readonly #providers: ProviderRegistry;
  readonly #launch: (provider: ProviderId) => Launch;
  readonly #log: Logger;
  readonly #models: Models;
  readonly #checkpoints: Checkpoints;
  readonly #gitTrust: { require(folder: string): void; recheck?(folder: string): void } | null;
  /** 消している途中などで、依頼を受けない会話 */
  readonly #held = new Set<string>();
  readonly #turns = new Map<string, Turn>();
  /** 会話ごとに、AI に最後に渡したルールの文。変わったら、続きの依頼に添える（FR-50） */
  readonly #rulesGiven = new Map<string, string | null>();
  readonly #queue: Turn[] = [];
  #running = 0;

  readonly #usage: { record(thread: { id: string; provider: ProviderId; model: string | null }, usage: TurnUsage): void } | null;
  readonly #prepare: PrepareTurn;
  constructor(deps: {
    store: Store;
    bus: EventBus;
    providers: ProviderRegistry;
    launch: (provider: ProviderId) => Launch;
    log: Logger;
    models: Models;
    checkpoints: Checkpoints;
    gitTrust?: { require(folder: string): void; recheck?(folder: string): void };
    /** 利用量の目安（FR-34）。API キー方式の依頼の使用量を残す */
    usage?: { record(thread: { id: string; provider: ProviderId; model: string | null }, usage: TurnUsage): void };
    /** 横の窓の会話だけに足すもの（FR-62）。普段の会話では null を返す */
    prepare?: PrepareTurn;
  }) {
    this.#prepare = deps.prepare ?? (async () => null);
    this.#usage = deps.usage ?? null;
    this.#gitTrust = deps.gitTrust ?? null;
    this.#store = deps.store;
    this.#bus = deps.bus;
    this.#providers = deps.providers;
    this.#launch = deps.launch;
    this.#log = deps.log;
    this.#models = deps.models;
    this.#checkpoints = deps.checkpoints;
  }

  /** 前回の終了で途切れた会話を「止めた」にする。待っていた許可は使えなくする。 */
  recover(): void {
    for (const thread of this.#store.listUnfinishedThreads()) {
      this.#commit({
        threadId: thread.id,
        turnNo: this.#store.lastTurnNo(thread.id),
        status: 'stopped',
        events: [{ kind: 'stop', payload: { reason: 'restart' } }],
        patch: { unread: true },
      });
    }
  }

  /** 進行中なら断り、戻り値を呼ぶまで新しい依頼を受けない。 */
  hold(threadIds: readonly string[]): () => void {
    for (const id of threadIds) if (this.#isBusy(id)) throw new AppError('ERR-008');
    for (const id of threadIds) this.#held.add(id);
    return () => threadIds.forEach((id) => this.#held.delete(id));
  }
  /** 空きがあれば、待っている会話を始める。同時に動かす数を変えたときにも呼ぶ */
  startWaiting(): void {
    while (this.#hasRoom()) {
      const next = this.#queue.shift();
      if (!next) return;
      this.#append(next.threadId, next.turnNo, { kind: 'status', payload: { status: 'running' } });
      this.#start(next);
    }
  }

  /** auto は、AI のほうから話しかけるきっかけ（D-76⑤）。本人の文ではないので、会話の名前にも使わない */
  send(threadId: string, text: string, { auto = false }: { auto?: boolean } = {}): number {
    const thread = this.#store.getThreadRecord(threadId);
    if (this.#isBusy(threadId)) throw new AppError('ERR-008');
    // AI 本体も、作業フォルダで自分から Git を動かす
    this.#gitTrust?.require(thread.workPath);
    const adapter = this.#providers.get(thread.provider);
    if (!adapter) throw new AppError('ERR-132', { params: { 'AI 名': thread.provider } });

    const turn: Turn = {
      threadId,
      turnNo: this.#store.lastTurnNo(threadId) + 1,
      adapter,
      text,
      launch: this.#launch(thread.provider),
      abort: new AbortController(),
      waiting: new Map(),
      done: Promise.resolve(),
      stopping: false,
    };
    const queued = !this.#hasRoom();
    // 使えなくなったモデルは AI の既定に戻し、1度だけ知らせる（MSG-W-006）
    const gone = this.#models.goneLabel(thread.provider, thread.model);
    const reset: NewEvent[] = gone ? [{ kind: 'model_change', payload: { model: null, reasoningEffort: thread.reasoningEffort, gone } }] : [];
    this.#commit({
      threadId,
      turnNo: turn.turnNo,
      status: 'running',
      events: [...reset, { kind: 'user_message', payload: { text, ...(auto && { auto: true as const }) } }],
      patch: { ...(thread.title === DEFAULT_TITLE && !auto && { title: titleFrom(text) }), ...(gone && { model: null }), ...(thread.closed && { closed: false as const }) },
      queued,
    });
    this.#turns.set(threadId, turn);
    if (queued) this.#queue.push(turn);
    else this.#start(turn);
    return turn.turnNo;
  }

  async stop(threadId: string): Promise<void> {
    if (!isActive(this.#store.getThread(threadId).status)) return;
    const turn = this.#turns.get(threadId);
    if (turn) {
      turn.stopping = true;
      turn.abort.abort(new Error('stopped'));
      const index = this.#queue.indexOf(turn);
      if (index >= 0) {
        this.#queue.splice(index, 1);
        this.#turns.delete(threadId);
      }
      const timer = new AbortController();
      await Promise.race([turn.done, delay(STOP_GRACE_MS, undefined, { signal: timer.signal }).catch(() => {})]);
      timer.abort();
    }
    // 待っている間に、別の「止める」が先に終えていることがある
    if (!isActive(this.#store.getThread(threadId).status)) return;
    this.#commit({
      threadId,
      turnNo: this.#store.lastTurnNo(threadId),
      status: 'stopped',
      events: [{ kind: 'stop', payload: { reason: 'user' } }],
    });
  }

  respond(approvalId: string, decision: Decision, remember: boolean): void {
    const approval = this.#store.getApproval(approvalId);
    if (approval.status === 'expired') throw new AppError('ERR-107');
    if (approval.status !== 'pending') throw new AppError('ERR-008');
    const turn = this.#turns.get(approval.threadId);
    const answer = turn?.waiting.get(approvalId);
    if (!turn || !answer || turn.abort.signal.aborted) throw new AppError('ERR-107');

    const thread = this.#store.getThreadRecord(approval.threadId);
    const kept = remember && decision === 'approve';
    const keep = kept && approval.risk === 'normal' && canRemember(approval.kind);
    // 覚えるのは、画面に出した置き場だけ（D-79）
    const places = (kept && approval.detail.outside?.keep) || [];
    this.#commit({
      threadId: thread.id,
      turnNo: turn.turnNo,
      status: turn.waiting.size > 1 ? 'awaiting_approval' : 'running',
      events: [{ kind: 'approval_decision', payload: { approvalId, kind: approval.kind, decision, by: 'user' } }],
      patch: keep ? { autoAllowKinds: [...new Set([...thread.autoAllowKinds, approval.kind])] } : {},
      also: () => {
        this.#store.settleApproval(approvalId, decision === 'approve' ? 'approved' : 'denied');
        if (places.length > 0) this.#keepPlaces(thread.projectId, places);
      },
    });
    if (places.length > 0) this.#bus.publish({ type: 'project', data: this.#store.getProject(thread.projectId) });
    this.#bus.publish({ type: 'approval', data: this.#store.getApproval(approvalId) });
    turn.waiting.delete(approvalId);
    answer(decision);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#turns.keys()].map((id) => this.stop(id)));
    await this.#providers.dispose();
  }

  #hasRoom(): boolean {
    return this.#running < this.#store.getSettings().maxParallel;
  }
  /** 止めたあとも AI が片づいていない間は、次を重ねない */
  #isBusy(threadId: string): boolean {
    return isActive(this.#store.getThread(threadId).status) || this.#turns.has(threadId) || this.#held.has(threadId);
  }

  #start(turn: Turn): void {
    this.#running++;
    turn.done = this.#run(turn)
      .catch((error: unknown) => this.#log.error('turn.unexpected', { threadId: turn.threadId, name: errorName(error) }))
      .finally(() => {
        this.#running--;
        if (this.#turns.get(turn.threadId) === turn) this.#turns.delete(turn.threadId);
        this.startWaiting();
      });
  }

  async #run(turn: Turn): Promise<void> {
    const { threadId, turnNo, abort } = turn;
    const thread = this.#store.getThreadRecord(threadId);
    const project = this.#store.getProject(thread.projectId);
    const buffer = new DeltaBuffer(
      (event) => {
        if (!abort.signal.aborted) this.#append(threadId, turnNo, event);
      },
      (error) => abort.abort(error),
    );
    let extras: TurnExtras | null = null;
    try {
      // 待っている間に設定が変わっていないかを、動かす直前にも確かめる
      this.#gitTrust?.require(thread.workPath);
      if (thread.branch) copyRules(project.folderPath, thread.workPath, false);
      const checkpoint = await this.#checkpoints.begin(threadId, turnNo);
      abort.signal.throwIfAborted();
      extras = await this.#prepare(thread, (event) => {
        buffer.flush();
        if (!abort.signal.aborted) this.#append(threadId, turnNo, event);
      });
      const { tools = null, note = null } = extras ?? {};
      const style = [this.#style(), extras?.style].filter(Boolean).join('\n\n') || null;
      abort.signal.throwIfAborted();
      // AI が何かをし始めたか。し始める前に本体が終わったときだけ、1回つなぎ直す（F-THR-11）
      let progressed = false;
      const rules = rulesForPrompt(thread.workPath, turn.adapter.readsClaudeMd);
      const attempt = (sessionId: string | null) => turn.adapter.runTurn({
        threadId,
        workPath: thread.workPath,
        text: (note ? `${note}\n\n` : '') + this.#textFor(thread, turn),
        model: thread.model,
        effort: this.#models.effortFor(thread),
        ignorePatterns: project.ignorePatterns,
        style,
        tools,
        rules,
        rulesChanged: this.#rulesGiven.has(threadId) ? this.#rulesGiven.get(threadId) !== rules : rules !== null,
        launch: turn.launch,
        permissionMode: thread.permissionMode,
        sessionId,
        signal: abort.signal,
        setSession: (sessionId) => void this.#store.patchThread(threadId, { sessionId }),
        emit: (event) => {
          progressed = true;
          // 決まった道具の名前は会話に出さない（SR-22）。書けた・書けなかったは、道具の側が残す
          if (event.kind === 'tool_use' && tools && isToolOf(tools.server, event.payload.name)) return;
          buffer.push(event);
        },
        reportUsage: (usage) => {
          try {
            this.#usage?.record({ id: threadId, provider: thread.provider, model: thread.model }, usage);
          } catch {
            // 目安が残せなくても、依頼は止めない
            this.#log.error('usage.record.failed', { threadId });
          }
        },
        stepDone: () => {
          if (!this.#stillTrusted(turn, thread.workPath)) buffer.flush();
        },
        requestApproval: (ask) => {
          progressed = true;
          buffer.flush();
          // 途中で Git の置き場が作られていたら、許可を聞かずに断り、AI を止める（D-46）
          if (!this.#stillTrusted(turn, thread.workPath)) return Promise.resolve('deny');
          return this.#requestApproval(turn, ask);
        },
      });
      const work = attempt(thread.sessionId).catch((error: unknown) => {
        if (progressed || abort.signal.aborted || !isLost(error)) throw error;
        this.#log.info('turn.reconnect', { threadId });
        return attempt(this.#store.getThreadRecord(threadId).sessionId);
      });
      // 止めた・失敗した依頼の変更も、元に戻せるようにする
      await work.finally(() => checkpoint && this.#checkpoints.finish(checkpoint));
      buffer.flush();
      abort.signal.throwIfAborted();
      this.#rulesGiven.set(threadId, rules);
      this.#commit({ threadId, turnNo, status: 'completed', patch: { unread: true } });
    } catch (error) {
      buffer.flush();
      // 「止める」の記録は stop() が書く
      if (turn.stopping) return;
      this.#log.error('turn.failed', { threadId, name: errorName(error) });
      const failure = error instanceof AppError ? error : new AppError('ERR-106');
      const { code, messageId, params } = failure.toProblem('');
      this.#commit({
        threadId,
        turnNo,
        status: 'failed',
        events: [{ kind: 'error', payload: { code, messageId, ...(params && { params }) } }],
        patch: { unread: true },
      });
    } finally {
      // 終わった依頼の鍵では、もう道具を呼べない
      extras?.tools?.close();
    }
  }

  /**
   * AI の作業の途中で、作業フォルダ（とその下）に新しい Git の置き場ができていないかを確かめる。
   * できていれば AI を止める。本人が信頼するまで、続きを動かさない（D-46）。
   */
  #stillTrusted(turn: Turn, workPath: string): boolean {
    if (turn.abort.signal.aborted) return false;
    try {
      this.#gitTrust?.recheck?.(workPath);
      return true;
    } catch (error) {
      turn.abort.abort(error);
      return false;
    }
  }

  /** 別の AI から引き継いだ会話の最初の依頼には要点を、元に戻した後の依頼にはそのことを付ける。 */
  /** 本人の依頼に添える話し方。キャラと声の強さで決まる（D-40・D-49） */
  #style(): string | null {
    const { characterId, voiceLevel } = this.#store.getSettings();
    return styleFor(characterId, voiceLevel);
  }

  #textFor(thread: ThreadRecord, turn: Turn): string {
    const reverted = this.#store.listGitOps(thread.id, turn.turnNo - 1).some((e) => e.op === 'revert');
    const text = reverted ? withRevert(turn.text) : turn.text;
    const first = thread.sessionId ? undefined : this.#store.listEvents(thread.id, 0, 1)[0];
    return first?.kind === 'handoff' ? withHandoff(first.payload.summary, text) : text;
  }

  #keepPlaces(projectId: string, places: readonly string[]): void {
    const { version, toolPlaces } = this.#store.getProject(projectId);
    this.#store.updateProject(projectId, version, { toolPlaces: [...new Set([...toolPlaces, ...places])] });
  }

  async #requestApproval(turn: Turn, ask: ApprovalAsk): Promise<Decision> {
    const { signal } = turn.abort;
    signal.throwIfAborted();
    const thread: ThreadRecord = this.#store.getThreadRecord(turn.threadId);
    const verdict = judge(ask, { ...thread, toolPlaces: this.#store.getProject(thread.projectId).toolPlaces });
    if (verdict !== 'ask') {
      const decision = verdict === 'allow' ? 'approve' : 'deny';
      this.#append(thread.id, turn.turnNo, { kind: 'approval_decision', payload: { kind: ask.kind, decision, by: 'policy' } });
      return decision;
    }
    const outside = outsideOf(ask, thread.workPath);
    const detail = outside ? { ...ask.detail, outside: { paths: outside.paths, keep: outside.places } } : ask.detail;
    const approval = this.#store.createApproval(thread.id, ask.kind, riskOf(ask, thread.workPath), detail);
    const answer = new Promise<Decision>((resolve, reject) => {
      turn.waiting.set(approval.id, resolve);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    answer.catch(() => {});
    this.#commit({
      threadId: thread.id,
      turnNo: turn.turnNo,
      status: 'awaiting_approval',
      events: [{ kind: 'approval_request', payload: { approvalId: approval.id, kind: approval.kind, risk: approval.risk } }],
    });
    this.#bus.publish({ type: 'approval', data: approval });
    return answer;
  }

  #append(threadId: string, turnNo: number, event: NewEvent): void {
    this.#bus.publish({ type: 'threadEvent', data: this.#store.appendEvent(threadId, turnNo, event) });
  }

  /** イベントと状態を1つのトランザクションで書き、書けたものだけを知らせる。 */
  #commit({ threadId, turnNo, status, events = [], patch = {}, queued = false, also }: Commit): void {
    const { written, thread, expired } = this.#store.transaction(() => {
      also?.();
      const from = this.#store.getThread(threadId).status;
      const changed = from !== status;
      if (changed) assertTransition(from, status);
      const all: NewEvent[] = changed ? [...events, { kind: 'status', payload: { status, ...(queued && { queued }) } }] : events;
      const pending = isActive(status) ? [] : this.#store.listPendingApprovals(threadId);
      for (const a of pending) this.#store.settleApproval(a.id, 'expired');
      const written = all.map((e) => this.#store.appendEvent(threadId, turnNo, e));
      return { written, expired: pending, thread: this.#store.patchThread(threadId, { ...patch, status }) };
    });
    for (const data of written) this.#bus.publish({ type: 'threadEvent', data });
    for (const a of expired) this.#bus.publish({ type: 'approval', data: { ...a, status: 'expired' } });
    this.#bus.publish({ type: 'thread', data: thread });
  }
}

/** AI が知らせてきた道具が、その口のものか（Codex は口の名前、Claude Code は mcp__口__道具） */
const isToolOf = (server: string, name: string): boolean => name === server || name.startsWith(`mcp__${server}__`);

/** AI の本体が途中で終わった・起動できなかった（つなぎ直せば動くかもしれない） */
function isLost(error: unknown): boolean {
  if (!(error instanceof AppError) || error.code !== 'ERR-106') return false;
  const reason = error.params?.['reason'];
  return reason === 'ai_exited' || reason === 'ai_start';
}

function titleFrom(text: string): string {
  return [...text.trim().split('\n')[0]!].slice(0, 40).join('');
}

/** エラーの本文にはパスや会話が入りうるので、ログには種類だけを書く。 */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
