/**
 * AI の利用量の目安（FR-34、API-AI-07、AT-027）。Phase 2（D-56）。
 * API キー方式の依頼だけ、AI が返した使用量を残し、会話ごと・今月の金額の目安（米ドル）を出す。請求は各社（AIR-7）。
 * 金額は、AI が返したとき（Claude Code）はその値、返さないとき（Codex）はモデル一覧の値段から出す。値段の無いモデルは金額を出さない。
 */
import type { ProviderId, TurnUsage, UsageEstimate } from '#contracts/dto';
import type { ProviderManifest } from './manifest.ts';
import type { Store } from './store.ts';

/** 上限のこの割合を超えたら知らせる（AT-027） */
export const NEAR_LIMIT = 0.8;
const MILLION = 1_000_000;

function monthRange(ms: number): { from: number; to: number } {
  const d = new Date(ms);
  return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() };
}
const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

export class Usage {
  readonly #store: Store;
  readonly #now: () => number;
  readonly #manifest: { of(id: ProviderId): ProviderManifest } | null;
  /** この AI の既定のモデル（モデルを選んでいない会話の値段に使う） */
  readonly #defaultModel: (provider: ProviderId) => string | null;

  constructor(deps: { store: Store; now: () => number; manifest?: { of(id: ProviderId): ProviderManifest }; defaultModel?: (provider: ProviderId) => string | null }) {
    this.#store = deps.store;
    this.#now = deps.now;
    this.#manifest = deps.manifest ?? null;
    this.#defaultModel = deps.defaultModel ?? (() => null);
  }

  /** 依頼が終わったときに Orchestrator が呼ぶ。API キー方式でなければ何も残さない */
  record(thread: { id: string; provider: ProviderId; model: string | null }, usage: TurnUsage): void {
    if (this.#store.getAiConnection(thread.provider)?.auth_method !== 'api_key') return;
    let cost = usage.costUsd;
    let session: number | null = null;
    if (usage.cumulative && cost !== null) {
      // セッションの始めからの合計なので、前回との差がこの依頼の分。減っていれば新しいセッション
      session = cost;
      const before = this.#store.lastSessionCost(thread.id);
      cost = before !== null && cost >= before ? cost - before : cost;
    }
    if (cost === null) cost = this.#price(thread.provider, thread.model, usage);
    this.#store.addUsage({
      threadId: thread.id,
      provider: thread.provider,
      model: thread.model,
      inputTokens: Math.max(0, Math.round(usage.inputTokens)),
      cachedInputTokens: Math.max(0, Math.round(usage.cachedInputTokens)),
      outputTokens: Math.max(0, Math.round(usage.outputTokens)),
      costUsd: cost === null ? null : round(cost),
      sessionCostUsd: session,
    });
  }

  /** API-AI-07 */
  estimate(thread: { id: string; provider: ProviderId }): UsageEstimate {
    const { provider } = thread;
    const apiKey = this.#store.getAiConnection(provider)?.auth_method === 'api_key';
    const limitUsd = this.#store.getUsageLimit(provider);
    const one = this.#store.sumUsage({ threadId: thread.id });
    const month = this.#store.sumUsage({ provider, ...monthRange(this.#now()) });
    // 金額が1つも分からなければ null（「分からない」と「0」を分ける）
    const known = (s: { costUsd: number; count: number; unknown: number }) => (s.count > s.unknown ? round(s.costUsd) : null);
    const monthUsd = known(month);
    return {
      provider,
      apiKey,
      thread: known(one),
      month: monthUsd,
      limitUsd,
      nearLimit: apiKey && limitUsd !== null && monthUsd !== null && monthUsd >= limitUsd * NEAR_LIMIT,
    };
  }

  setLimit(provider: ProviderId, limitUsd: number | null): void {
    this.#store.setUsageLimit(provider, limitUsd);
  }

  /** モデル一覧の値段から出す。値段の無いモデルは null */
  #price(provider: ProviderId, model: string | null, usage: TurnUsage): number | null {
    const id = model ?? this.#defaultModel(provider);
    const price = id ? this.#manifest?.of(provider).models.find((m) => m.id === id)?.price : undefined;
    if (!price) return null;
    return (usage.inputTokens * price.input + usage.cachedInputTokens * price.cachedInput + usage.outputTokens * price.output) / MILLION;
  }
}
