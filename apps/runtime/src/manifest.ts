/** モデル一覧ファイル（DM-19、D-21）。同梱の版と取り直した版の、新しいほうを使う。 */
import type { ProviderId } from '#contracts/dto';
import { s, type FieldIssue, type Infer } from '#contracts/schema';
import bundled from '../../../resources/model-manifest.json' with { type: 'json' };
import { readText, request } from './http.ts';
import type { Store } from './store.ts';

const version = s.string({ pattern: /^\d{1,6}\.\d{1,6}\.\d{1,6}$/ });
const usd = s.number({ min: 0, max: 10_000 });
const date = s.string({ pattern: /^\d{4}-\d\d-\d\dT[\d:.]+Z$/ });
const provider = s.object({
  cli: s.object({ min: version, recommended: version }),
  models: s.array(
    s.object({
      id: s.string({ min: 1, max: 100 }),
      label: s.string({ min: 1, max: 100 }),
      status: s.oneOf(['current', 'legacy']),
      minCli: s.optional(version),
      /** 100万あたりの値段（米ドル）。利用量の目安に使う（FR-34）。無いモデルは金額を出さない */
      price: s.optional(s.object({ input: usd, cachedInput: usd, output: usd })),
      addedAt: s.optional(date),
    }),
    { max: 200 },
  ),
});
const schema = s.object({ version: s.int({ min: 1 }), updatedAt: date, providers: s.object({ claude_code: provider, codex: provider }) });
type ManifestFile = Infer<typeof schema>;
export type ProviderManifest = ManifestFile['providers'][ProviderId];

const MAX_LENGTH = 500_000;

function parse(text: string): ManifestFile | null {
  try {
    const issues: FieldIssue[] = [];
    const file = schema.parse(JSON.parse(text), '', issues);
    return issues.length === 0 ? file : null;
  } catch {
    return null;
  }
}

export class Manifest {
  readonly #store: Store;
  readonly #url: string | null;
  #file: ManifestFile;

  /** url が null なら取り直さない（公開場所ができるまで） */
  constructor(store: Store, url: string | null) {
    this.#store = store;
    this.#url = url;
    this.#file = parse(JSON.stringify(bundled))!;
    this.#use(parse(store.getFetchedManifest() ?? ''));
  }
  of(id: ProviderId): ProviderManifest {
    return this.#file.providers[id];
  }
  /** 新しい版に替わったら true。つながらない・壊れているときは今の版のまま */
  async refresh(signal: AbortSignal): Promise<boolean> {
    if (!this.#url) return false;
    try {
      const response = await request(this.#url, {}, signal);
      const text = await readText(response, MAX_LENGTH);
      signal.throwIfAborted();
      const file = text ? parse(text) : null;
      if (!text) return false;
      if (!file || !this.#use(file)) return false;
      this.#store.saveFetchedManifest({ version: String(file.version), updatedAt: Date.parse(file.updatedAt), body: text });
      return true;
    } catch {
      return false;
    }
  }
  #use(file: ManifestFile | null): boolean {
    if (!file || file.version <= this.#file.version) return false;
    this.#file = file;
    return true;
  }
}
