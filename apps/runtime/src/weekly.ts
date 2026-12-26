/**
 * 週のふりかえり（FR-47、2.4.14、API-REV-01・02、TBL-015）。Phase 2（D-56）。
 * 数字は PC の中の会話の記録から数える（AT-045）。文章のまとめは本人が押したときだけ自分の AI に読むだけで頼む。
 * 「自分で手を入れたもの」は、本人が「元に戻す」をした会話と、「自分で直した」と選んだ会話（D-70⑤）。
 * AI だけで終わった会話・コミットしただけの会話は候補にとどめ、本人が選ぶまで入れない（AIR-9）。
 */
import type { ServiceId } from '#contracts/desktop-link';
import type { OwnEdit, WeeklyReview, WeeklyReviewTodayCard } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import type { ProviderRegistry } from '#providers/adapter';
import type { AiConnections } from './ai-connections.ts';
import type { ServiceClient } from './service-client.ts';
import type { Store, WeeklyReviewRow } from './store.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** まとめは4行・2000文字まで（TBL-015） */
const SUMMARY_LINES = 4;
const SUMMARY_MAX = 2_000;
/** 週のふりかえりは1年で片づける（DM-16、暫定） */
export const REVIEW_KEEP_MS = 365 * DAY_MS;

/** その PC の日付で、ms を含む週の月曜 0 時 */
export function weekStartOf(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
function dateText(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** YYYY-MM-DD（月曜）をその PC の 0 時に。月曜でない・日付でなければ ERR-002 */
function parseWeek(weekStart: string): number {
  const [y, m, d] = weekStart.split('-').map(Number) as [number, number, number];
  const at = new Date(y, m - 1, d).getTime();
  if (Number.isNaN(at) || dateText(at) !== weekStart || weekStartOf(at) !== at) throw new AppError('ERR-002', { issues: [{ field: 'weekStart', code: 'ERR-002' }] });
  return at;
}
/** 次の週の月曜 0 時（夏時間のある地域でも日付で進める） */
function nextWeek(start: number): number {
  const d = new Date(start);
  d.setDate(d.getDate() + 7);
  return d.getTime();
}

export class WeeklyReviews {
  readonly #store: Store;
  readonly #now: () => number;
  readonly #connections: AiConnections | null;
  readonly #providers: ProviderRegistry | null;
  readonly #gitTrust: { require(folder: string): void } | null;
  readonly #services: Pick<ServiceClient, 'sendExperience'> | null;
  /** まとめている途中のもの。2度押しても AI には1度だけ頼む */
  readonly #summarizing = new Map<string, Promise<string>>();
  /** 送っている途中のもの。連打しても1回だけ送る（SC-08 PT-07） */
  readonly #sending = new Map<string, Promise<string>>();

  constructor(deps: { store: Store; now: () => number; connections?: AiConnections; providers?: ProviderRegistry; gitTrust?: { require(folder: string): void }; services?: Pick<ServiceClient, 'sendExperience'> }) {
    this.#store = deps.store;
    this.#now = deps.now;
    this.#connections = deps.connections ?? null;
    this.#providers = deps.providers ?? null;
    this.#gitTrust = deps.gitTrust ?? null;
    this.#services = deps.services ?? null;
  }

  /**
   * API-REV-03。「自分で手を入れたもの」から本人が選んだ1つを、前・後・理由だけ SODATEAI に送る（FR-29・FR-48、約束10）。
   * AI だけで終わった会話は ownEdits に無いので送れない（AIR-9）。送れなかったときは印を付けず、自動で再送しない
   */
  sendToGrow({ weekStart, threadId, before, after, reason }: ParamsOf<'review.sendToGrow'>): Promise<string> {
    if (!reason.trim()) throw new AppError('ERR-116', { issues: [{ field: 'reason', code: 'ERR-001' }] });
    parseWeek(weekStart);
    const row = this.#store.getWeeklyReview(weekStart);
    if (!row?.ownEdits.some((e) => e.threadId === threadId)) throw new AppError('ERR-002', { issues: [{ field: 'threadId', code: 'ERR-002' }] });
    const key = `${weekStart}:${threadId}`;
    let job = this.#sending.get(key);
    if (!job) {
      job = this.#send(weekStart, threadId, { before, after, reason: reason.trim() }).finally(() => this.#sending.delete(key));
      this.#sending.set(key, job);
    }
    return job;
  }

  async #send(weekStart: string, threadId: string, text: { before: string; after: string; reason: string }): Promise<string> {
    if (!this.#services) throw new AppError('ERR-005');
    const sentAt = new Date(this.#now()).toISOString();
    const service: ServiceId = 'sodateai';
    // 同じ週の同じ会話は同じ eventId（送り直しても SODATEAI では1件）
    await this.#services.sendExperience(service, { eventId: `shishoai-${weekStart}-${threadId}`, sentAt, ...text });
    this.#store.markWeeklySent(weekStart, threadId);
    return sentAt;
  }

  /** 先週の月曜（YYYY-MM-DD） */
  lastWeek(): string {
    return dateText(weekStartOf(weekStartOf(this.#now()) - DAY_MS));
  }

  /** API-REV-01。数字は毎回数え直し、変わったときだけ版を進める。open で開いた印を付ける */
  get({ weekStart, open }: ParamsOf<'review.get'> = {}): WeeklyReview {
    const week = weekStart ?? this.lastWeek();
    const from = parseWeek(week);
    const counts = this.#store.countWeek(week, from, nextWeek(from));
    const before = this.#store.getWeeklyReview(week);
    const sent = new Set(before?.ownEdits.filter((e) => e.sentToSodateai).map((e) => e.threadId) ?? []);
    const counted: OwnEdit[] = counts.ownEdits.map((e) => ({ ...e, sentToSodateai: sent.has(e.threadId) }));
    // 送ったものは、会話を消しても「送った記録」（FR-30、API-CNS-02）に残す。SODATEAI にはもう届いているので
    const gone = before?.ownEdits.filter((e) => e.sentToSodateai && !counted.some((c) => c.threadId === e.threadId)) ?? [];
    const ownEdits = [...counted, ...gone];
    const row = this.#store.saveWeeklyCounts(week, { ...counts, ownEdits });
    if (open) this.#store.markWeeklyOpened(week, this.#now());
    // 送ったあとに選び直しても、もう届いているので候補には戻さない
    const candidates = counts.candidates.filter((c) => !gone.some((e) => e.threadId === c.threadId));
    return { ...view(open && row.openedAt === null ? { ...row, openedAt: this.#now() } : row, from), closedCount: counts.closedCount, candidates };
  }

  /** API-REV-05。本人が「自分で直した」と選ぶ・取り消す。その週に AI の作業が終わった・コミットした会話だけ（D-70⑤） */
  markOwn({ weekStart, threadId, own }: ParamsOf<'review.markOwn'>): WeeklyReview {
    const from = parseWeek(weekStart);
    const { ownEdits, candidates } = this.#store.countWeek(weekStart, from, nextWeek(from));
    if (![...ownEdits, ...candidates].some((e) => e.threadId === threadId)) throw new AppError('ERR-002', { issues: [{ field: 'threadId', code: 'ERR-002' }] });
    this.#store.markOwnEdit(weekStart, threadId, own, this.#now());
    return this.get({ weekStart });
  }

  /** 今日の段取りの奥に置く1枚。先週に片づいた依頼があり、まだ開いていなければ（2.4.14） */
  card(): WeeklyReviewTodayCard | null {
    const week = this.lastWeek();
    const from = parseWeek(week);
    if (this.#store.getWeeklyReview(week)?.openedAt) return null;
    const { doneCount } = this.#store.countWeek(week, from, nextWeek(from));
    return doneCount > 0 ? { kind: 'weekly_review', weekStart: week, doneCount } : null;
  }

  /** API-REV-02。本人が押したときだけ。会話は作らず、読むだけで頼み、許可は求めない（AI が何かしようとしたら断る） */
  summarize({ weekStart, version }: ParamsOf<'review.summarize'>): Promise<string> {
    const row = this.#store.getWeeklyReview(weekStart);
    if (!row) throw new AppError('ERR-006');
    if (row.version !== version) throw new AppError('ERR-007');
    if (row.summary) return Promise.resolve(row.summary);
    let job = this.#summarizing.get(weekStart);
    if (!job) {
      job = this.#summarize(row).finally(() => this.#summarizing.delete(weekStart));
      this.#summarizing.set(weekStart, job);
    }
    return job;
  }

  async #summarize(row: WeeklyReviewRow): Promise<string> {
    if (!this.#connections || !this.#providers) throw new AppError('ERR-132', { params: { 'AI 名': '使える AI ' } });
    // 片づいた数がいちばん多いプロジェクトのフォルダで、その既定の AI に頼む（無ければ使える最初の AI）
    const top = row.projects[0];
    if (!top) throw new AppError('ERR-008');
    const project = this.#store.getProject(top.projectId);
    const provider = this.#connections.choose(project.defaultProvider);
    const adapter = this.#providers.get(provider);
    if (!adapter) throw new AppError('ERR-132', { params: { 'AI 名': provider } });
    const launch = this.#connections.launch(provider);
    this.#gitTrust?.require(project.folderPath);
    let text = '';
    try {
      await adapter.runTurn({
        threadId: `weekly-${row.weekStart}`,
        workPath: project.folderPath,
        text: summaryPrompt(row),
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
      .slice(0, SUMMARY_MAX);
    if (!summary) throw new AppError('ERR-106');
    return this.#store.setWeeklySummary(row.weekStart, row.version, summary).summary!;
  }

  /** 1年を過ぎたものを消す。起動時と1時間ごとに呼ぶ */
  cleanUp(): number {
    return this.#store.deleteWeeklyReviews({ before: this.#now() - REVIEW_KEEP_MS });
  }
  delete(weekStart?: string): void {
    if (weekStart !== undefined) parseWeek(weekStart);
    this.#store.deleteWeeklyReviews(weekStart === undefined ? {} : { weekStart });
  }
}

function view(row: WeeklyReviewRow, from: number): Omit<WeeklyReview, 'closedCount' | 'candidates'> {
  return {
    weekStart: row.weekStart,
    weekEnd: dateText(nextWeek(from) - DAY_MS),
    doneCount: row.doneCount,
    projects: row.projects,
    ownEdits: row.ownEdits,
    summary: row.summary,
    openedAt: row.openedAt === null ? null : new Date(row.openedAt).toISOString(),
    version: row.version,
  };
}

/** AI に渡すのは数字・プロジェクト名・会話の題名だけ。会話の中身やファイルは渡さない */
function summaryPrompt(row: WeeklyReviewRow): string {
  const projects = row.projects.map((p) => `- ${p.name}：${p.done} 件`).join('\n');
  const edits = row.ownEdits.length === 0 ? '- なし' : row.ownEdits.map((e) => `- ${e.projectName}「${e.title}」：コミット ${e.commits} 回・元に戻す ${e.reverts} 回`).join('\n');
  return [
    `次は ${row.weekStart} からの1週間に、私が AI に頼んだ仕事の記録です。`,
    `AI の作業が終わった依頼：${row.doneCount} 件`,
    '作業フォルダごと：',
    projects,
    '自分で手を入れた会話：',
    edits,
    '',
    'この1週間を、やさしい日本語で4行までにまとめてください。1行目に、いちばん進んだこと。最後の行に、来週に続けるとよさそうなことを1つ。',
    'ファイルを読んだり、コマンドを動かしたりはしないでください。',
  ].join('\n');
}
