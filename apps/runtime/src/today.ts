/**
 * 今日の段取りを集めて並べる（FR-44、2.4.12）。PC の中の会話と、出しているサービスの今日（約束3）。
 * 並べ方：①許可待ち ②TSUGIMO の今日 ③終わって未確認 ④SODATEAI の今日 ⑤前回の続き。ログインしていない・始めていないサービスは奥に「無料で1つ作ってみる」を1枚。
 * サービスにつながらなくても、PC の中の分は出す（サービスの分だけ省く）。
 */
import type { ServiceId, ServiceRegistry } from '#contracts/desktop-link';
import type { ServiceTodayCard, ThreadTodayCard, TodayCard, TodayPlan, TryFreeTodayCard } from '#contracts/dto';
import type { ParamsOf } from '#contracts/methods';
import { AppError } from '#contracts/errors';
import { ulid } from '#core/ulid';
import type { Logger } from '#core/logger';
import type { ServiceClient } from './service-client.ts';
import type { Store } from './store.ts';

/** サービスの今日は多くても3件ずつ（並べすぎない） */
const SERVICE_MAX = 3;

/** 前回の続きは多くても2枚（並べすぎない、画面原則「考えさせない」） */
const RESUME_MAX = 2;
/** 今日の段取りの記録は90日で片づける（F-CHG-05、DM-15） */
export const TODAY_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

/** その PC の日付（YYYY-MM-DD） */
export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class Today {
  readonly #store: Store;
  readonly #now: () => number;
  readonly #services: ServiceClient | null;
  readonly #registry: ServiceRegistry | null;
  readonly #log: Logger | null;

  constructor(deps: { store: Store; now: () => number; services?: ServiceClient; registry?: ServiceRegistry; log?: Logger }) {
    this.#store = deps.store;
    this.#now = deps.now;
    this.#services = deps.services ?? null;
    this.#registry = deps.registry ?? null;
    this.#log = deps.log ?? null;
  }

  async get(services: readonly ServiceId[] = []): Promise<TodayPlan> {
    const plan = this.#threads();
    const today: Partial<Record<ServiceId, ServiceTodayCard[]>> = {};
    const tryFree: TryFreeTodayCard[] = [];
    for (const service of services) {
      // 閉じたサービス（D-53）は出さない
      if (this.#registry && !this.#registry.isOpen(service)) continue;
      const result = await this.#service(service);
      if (result === 'try_free') tryFree.push({ kind: 'try_free', service, title: this.#registry?.get(service).name ?? service });
      else today[service] = result;
    }
    const { approvals, finished, resume } = plan;
    return {
      cards: [...approvals, ...(today.tsugimo ?? []), ...finished, ...(today.sodateai ?? []), ...resume, ...tryFree.slice(0, 1)],
      done: this.#store.countTodayDone(localDate(this.#now())),
    };
  }

  /**
   * そのサービスの今日。ログインしていない・始めていなければ try_free。
   * 読めないときは 0 件（今日はここまで）と取り違えないよう「読めなかった」1枚にする（H-R02）。ログイン・接続が切れたときは省く（サービスの画面が案内する）
   */
  async #service(service: ServiceId): Promise<ServiceTodayCard[] | 'try_free'> {
    if (!this.#services) return [];
    const open = (flag: 'notGenerated' | 'unconfirmed' | 'unreachable' | 'noGoal'): ServiceTodayCard[] => {
      const def = this.#registry?.get(service);
      return def ? [{ kind: service, service, title: def.name, dueOn: null, url: `${def.origin}/`, [flag]: true }] : [];
    };
    const failed = (e: unknown): ServiceTodayCard[] => {
      const code = AppError.from(e).code;
      this.#log?.info('today.service.skipped', { service, code });
      return code === 'ERR-120' || code === 'ERR-136' ? [] : open('unreachable');
    };
    if (!this.#services.cached(service)?.started) {
      // 写しが無いときだけ、問い合わせて確かめる（ログインしていなければ null）
      let status = this.#services.cached(service);
      if (!status) {
        try {
          status = await this.#services.status(service);
        } catch {
          // 一度も確かめていないサービスは、始めたかも分からないので出さない（「試す」も勧めない）
          this.#log?.info('today.service.skipped', { service });
          return [];
        }
      }
      if (!status?.started) return 'try_free';
    }
    try {
      const value = await this.#services.today(service);
      if (!value) return 'try_free';
      // 今日の分がまだ無い（朝の作成の前）。「今日はここまで」にせず、サービスを開いて今日の分を出す1枚にする（H03）
      if (value.items.length === 0) {
        // 目標がまだ無いサービスは、今日の分も出ない。「目標を決める」1枚にする（D-69⑨）
        if (await this.#noGoal(service)) return open('noGoal');
        if (value.generated === false) return open('notGenerated');
        // 返すはずの generated が無い 0 件は、作る前か片づいたのか分からない（H-R02）
        if (value.generated === undefined && this.#registry?.get(service).todayGenerated) return open('unconfirmed');
      }
      return value.items.slice(0, SERVICE_MAX).map((item) => ({ kind: service, service, title: item.title, dueOn: item.dueOn ?? null, url: item.url }));
    } catch (e) {
      return failed(e);
    }
  }

  /** 始めたが目標がまだ無いか。写しで無いと見えたときだけ、いまの状態を確かめ直す（決めた後の古い写しで案内しない） */
  async #noGoal(service: ServiceId): Promise<boolean> {
    if (this.#services?.cached(service)?.trial?.goalCreated !== false) return false;
    const now = await this.#services.status(service).catch(() => null);
    return now?.trial?.goalCreated === false;
  }

  #threads(): { approvals: ThreadTodayCard[]; finished: ThreadTodayCard[]; resume: ThreadTodayCard[] } {
    const now = this.#now();
    const threads = this.#store.listAllThreads();
    const card = (kind: ThreadTodayCard['kind'], t: (typeof threads)[number]): ThreadTodayCard => ({
      kind, threadId: t.id, projectId: t.projectId, projectName: t.projectName, title: t.title, provider: t.provider,
    });
    const waiting = new Set(this.#store.listPendingApprovals().map((a) => a.threadId));
    // ① 許可待ち（待っている時間が長い順）
    const approvals = threads.filter((t) => waiting.has(t.id)).reverse().map((t) => card('approval', t));
    // ③ 終わって未確認（新しい順）
    const finished = threads.filter((t) => !waiting.has(t.id) && t.unread && (t.status === 'completed' || t.status === 'failed')).map((t) => card('finished', t));
    // ⑤ 前回の続き：前の日までに頼んだことがあり、いま動いておらず、本人が終わりにしていない会話（D-70⑥）
    const today = startOfDay(now);
    const resume = threads
      .filter((t) => !waiting.has(t.id) && !t.unread && !t.closed && t.status !== 'running' && t.lastEventAt !== null && Date.parse(t.lastEventAt) < today)
      .filter((t) => this.#store.lastTurnNo(t.id) > 0)
      .slice(0, RESUME_MAX)
      .map((t) => card('resume', t));
    return { approvals, finished, resume };
  }

  /** 90日を過ぎた記録を消す。起動時と1時間ごとに呼ぶ */
  cleanUp(): number {
    return this.#store.deleteTodayLogs(this.#now() - TODAY_KEEP_MS);
  }

  record({ logId, ...log }: ParamsOf<'today.record'>): { logId: string } {
    if (logId && !this.#store.hasTodayLog(logId)) throw new AppError('ERR-006');
    const id = logId ?? ulid();
    this.#store.saveTodayLog({ id, date: localDate(this.#now()), ...log });
    return { logId: id };
  }
}
