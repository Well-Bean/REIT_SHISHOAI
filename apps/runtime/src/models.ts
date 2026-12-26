/** モデルの選択肢（FR-53）。AI から取った一覧と、モデル一覧ファイルを合わせる。 */
import { EFFORTS, type Effort, type ModelList, type ModelOption, type ProviderId, type Thread } from '#contracts/dto';
import type { ProviderAdapter } from '#providers/adapter';
import type { Launch } from '#providers/cli';
import { compareVersions } from './cli-locator.ts';
import type { EventBus } from './event-bus.ts';
import type { Manifest } from './manifest.ts';
import type { Store } from './store.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NEW_MS = 7 * DAY_MS;
const RETRY_MS = 10 * 60 * 1000;

export class Models {
  readonly #store: Store;
  readonly #bus: EventBus;
  readonly #manifest: Manifest;
  /** 最後の取り直しに失敗した AI */
  readonly #failed = new Set<ProviderId>();
  readonly #triedAt = new Map<ProviderId, number>();
  readonly #refreshing = new Map<ProviderId, Promise<void>>();

  constructor(deps: { store: Store; bus: EventBus; manifest: Manifest }) {
    this.#store = deps.store;
    this.#bus = deps.bus;
    this.#manifest = deps.manifest;
  }

  /** AI から取り直す。取れなければ前回の一覧を残して投げる。進行中なら、その結果を一緒に待つ */
  refresh(adapter: ProviderAdapter, launch: Launch, signal: AbortSignal): Promise<void> {
    const running = this.#refreshing.get(adapter.provider);
    if (running) return running;
    const started = this.#load(adapter, launch, signal).finally(() => this.#refreshing.delete(adapter.provider));
    this.#refreshing.set(adapter.provider, started);
    return started;
  }
  async #load(adapter: ProviderAdapter, launch: Launch, signal: AbortSignal): Promise<void> {
    const { provider } = adapter;
    this.#triedAt.set(provider, Date.now());
    try {
      const models = await adapter.listModels(launch);
      signal.throwIfAborted();
      if (models.length === 0) throw new Error('no models');
      this.#store.replaceCatalog(
        provider,
        models.map((m) => ({ ...m, efforts: EFFORTS.filter((e) => m.efforts.includes(e)) })),
      );
      this.#failed.delete(provider);
    } catch (error) {
      this.#failed.add(provider);
      throw error;
    } finally {
      if (!signal.aborted) this.changed(provider);
    }
  }
  changed(provider: ProviderId): void {
    this.#bus.publish({ type: 'models', data: { provider } });
  }
  /** 1日より古い、または1度も取れていない。試したばかりなら、続けては取りに行かない */
  isOld(provider: ProviderId): boolean {
    if (Date.now() - (this.#triedAt.get(provider) ?? 0) < RETRY_MS) return false;
    const fetchedAt = this.#store.listCatalog(provider)[0]?.fetchedAt;
    return !fetchedAt || Date.now() - fetchedAt > DAY_MS;
  }

  count(provider: ProviderId): number | null {
    const list = this.list(provider);
    return list.fetchedAt ? list.items.length : null;
  }
  list(provider: ProviderId): ModelList {
    const { models } = this.#manifest.of(provider);
    const cli = this.#store.getAiConnection(provider)?.cli_version;
    const fits = (minCli?: string) => !minCli || !cli || compareVersions(cli, minCli) >= 0;
    const recent = (ms: number) => Date.now() - ms < NEW_MS;
    const rows = this.#store.listCatalog(provider).filter((r) => r.available);
    const fetched = rows.flatMap((r): ModelOption[] => {
      const known = models.find((m) => m.id === r.id);
      if (known && (known.status === 'legacy' || !fits(known.minCli))) return [];
      return [
        {
          provider,
          modelId: r.id,
          // AI の名前のほうが詳しいときは、そちらを使う（例：Opus → Opus 5.5）
          displayName: known && !r.label.startsWith(known.label) ? known.label : r.label,
          description: r.description,
          isDefault: r.isDefault,
          efforts: r.efforts,
          isNew: recent(r.firstSeenAt) || recent(Date.parse(known?.addedAt ?? '') || 0),
        },
      ];
    });
    const bundled = models
      .filter((m) => m.status === 'current' && fits(m.minCli))
      .map((m): ModelOption => ({ provider, modelId: m.id, displayName: m.label, description: '', isDefault: false, efforts: [], isNew: false }));
    return {
      items: rows.length > 0 ? fetched : bundled,
      fetchedAt: rows[0] ? new Date(rows[0].fetchedAt).toISOString() : null,
      stale: this.#failed.has(provider),
    };
  }

  /** 前は一覧にあって、いまは使えないモデルなら、その名前。手で入れたモデルは含めない */
  goneLabel(provider: ProviderId, model: string | null): string | null {
    const row = this.#store.listCatalog(provider).find((r) => r.id === model);
    return row && !row.available ? row.label : null;
  }
  /** 選べる深さの中で一番近いもの。同じ近さなら浅いほう */
  effortFor({ provider, model, reasoningEffort }: Pick<Thread, 'provider' | 'model' | 'reasoningEffort'>): Effort | null {
    if (reasoningEffort === 'default') return null;
    const row = this.#store.listCatalog(provider).find((r) => r.available && (model ? r.id === model : r.isDefault));
    const distance = (e: Effort) => Math.abs(EFFORTS.indexOf(e) - EFFORTS.indexOf(reasoningEffort));
    return row?.efforts.toSorted((a, b) => distance(a) - distance(b))[0] ?? null;
  }
}
