/**
 * 作業セット（FR-27・FR-28、2.4.5、API-WST-01〜04、TBL-010 work_sets、SC-07）。Phase 2（D-56）。
 * プロジェクトに、関連する SODATEAI・TSUGIMO の画面へのリンクとよく使う指示を結び付けて、一度に開く。
 * 使えるのはどれかの有料契約がある人だけ（判定はログイン中のサービスの契約の写し、service_status）。
 * 契約が無い・切れたときは消さずに見るだけにする。保存先は PC の中だけ（OQ-7 の仮置き）。
 * リンクは開いているサービスのオリジンのものだけ受ける（SR-4、D-53）。閉じたサービスのリンクは開かない（D-56③）。
 */
import { SERVICE_IDS, type ServiceId, type ServiceRegistry } from '#contracts/desktop-link';
import type { ServiceSnapshot, Thread, WorkSet, WorkSetLink, WorkSetList } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import type { Store } from './store.ts';

export class WorkSets {
  readonly #store: Store;
  readonly #registry: ServiceRegistry;
  readonly #loggedIn: () => boolean;
  readonly #status: (id: ServiceId) => Promise<ServiceSnapshot | null>;
  readonly #createThread: (projectId: string) => Promise<Thread>;
  readonly #now: () => number;

  constructor(deps: {
    store: Store;
    registry: ServiceRegistry;
    loggedIn: () => boolean;
    /** そのたび読む。ログインしていない・つないでいなければ null、つながらない・形が違えば throw */
    status: (id: ServiceId) => Promise<ServiceSnapshot | null>;
    createThread: (projectId: string) => Promise<Thread>;
    now: () => number;
  }) {
    this.#store = deps.store;
    this.#registry = deps.registry;
    this.#loggedIn = deps.loggedIn;
    this.#status = deps.status;
    this.#createThread = deps.createThread;
    this.#now = deps.now;
  }

  /**
   * FR-28。開けるか。開けなければ理由（ログインしていない／サービスとのつながりが切れた／有料契約が無い／契約を確かめられない）。
   * 権限の判定なので、画面用の写し（service_status）は使わず、そのたびサービスに聞く（初回体験の改善指示書 H1）。
   * どれかが有料なら開ける。有料が無く、読めなかったサービスがあれば unknown（無料とも有料とも決めず、取り直してもらう）
   */
  async access(): Promise<Pick<WorkSetList, 'canOpen' | 'reason' | 'services' | 'origins'>> {
    const services = this.#registry.openIds();
    const origins = Object.fromEntries(services.map((id) => [id, this.#registry.get(id).origin]));
    if (!this.#loggedIn()) return { canOpen: false, reason: 'no_login', services, origins };
    // 同時に聞く（1つずつ待つと、つながらないサービスの分だけ遅れる）
    const results = await Promise.allSettled(services.map((id) => this.#status(id)));
    if (results.some((r) => r.status === 'fulfilled' && r.value?.planStatus === 'paid')) return { canOpen: true, reason: null, services, origins };
    const codes = results.flatMap((r) => (r.status === 'rejected' ? [AppError.from(r.reason).code] : []));
    // ログインが切れた → ログインし直す。本体とサービスの接続が切れた → つなぎ直す。つながらない・形が違う → 確かめ直す
    if (codes.includes('ERR-120')) return { canOpen: false, reason: 'no_login', services, origins };
    // どのサービスともつないでいない（status が null）ときも、買う案内ではなく、つなぐ案内にする
    // （開いているサービスが無いときは、つなぐ先が無いので当てはめない）
    const noneLinked = results.length > 0 && results.every((r) => r.status === 'fulfilled' && r.value === null);
    if (codes.includes('ERR-136') || noneLinked) return { canOpen: false, reason: 'no_link', services, origins };
    return { canOpen: false, reason: codes.length > 0 ? 'unknown' : 'no_paid', services, origins };
  }

  /** API-WST-01。契約が無くても一覧は見せる（見るだけ） */
  async list(): Promise<WorkSetList> {
    return { items: this.#store.listWorkSets().map((w) => this.#view(w)), ...(await this.access()) };
  }

  /** API-WST-02。作る（id なし）・直す（id と version）。有料契約が無ければ ERR-127 */
  async save(params: ParamsOf<'workset.save'>): Promise<WorkSet> {
    await this.#requirePaid();
    this.#store.getProject(params.projectId);
    const links = params.links ?? [];
    links.forEach((link, i) => this.#checkLink(link, i));
    // 関連の画面はサービスごとに1つ（作業空間はサービスごとに1枚なので、2つ目は1つ目を上書きしてしまう）
    links.forEach((link, i) => {
      if (links.findIndex((l) => l.service === link.service) !== i) throw new AppError('ERR-002', { issues: [{ field: `links[${i}].service`, code: 'ERR-002' }] });
    });
    const value = { name: params.name, projectId: params.projectId, instructions: params.instructions ?? '', links };
    if (params.id === undefined) return this.#view(this.#store.createWorkSet(value, this.#now()));
    if (params.version === undefined) throw new AppError('ERR-001', { issues: [{ field: 'version', code: 'ERR-001' }] });
    // 閉じたサービスのリンクは画面に出していないので、直しても残す（同じサービスの画面は開いているものだけ）
    const hidden = this.#store.getWorkSet(params.id)?.links.filter((l) => !this.#registry.isOpen(l.service)) ?? [];
    return this.#view(this.#store.updateWorkSet(params.id, params.version, { ...value, links: [...links, ...hidden] }, this.#now()));
  }

  /**
   * API-WST-03。プロジェクトの新しい会話を作り、よく使う指示と、開いているサービスのリンクを返す（画面が会話と作業空間を開く）。
   * 契約が切れていれば ERR-127（見るだけ）
   */
  async open(workSetId: string): Promise<{ thread: Thread; instructions: string; links: WorkSetLink[] }> {
    const row = this.#store.getWorkSet(workSetId);
    if (!row) throw new AppError('ERR-006');
    await this.#requirePaid();
    const thread = await this.#createThread(row.projectId);
    this.#store.touchWorkSet(workSetId, this.#now());
    return { thread, instructions: row.instructions, links: row.links.filter((l) => this.#registry.isOpen(l.service)) };
  }

  /** API-WST-04。契約が無くても消せる（関連先は消さない） */
  delete(workSetId: string, version: number): void {
    if (!this.#store.getWorkSet(workSetId)) throw new AppError('ERR-006');
    this.#store.deleteWorkSet(workSetId, version);
  }

  async #requirePaid(): Promise<void> {
    const { canOpen, reason } = await this.access();
    if (!canOpen) throw new AppError('ERR-127', { params: { reason: reason ?? 'no_paid' } });
  }

  /** そのサービスのオリジンの https（試験は 127.0.0.1 の http）のリンクだけ */
  #checkLink(link: WorkSetLink, i: number): void {
    let ok = false;
    try {
      const url = new URL(link.url);
      ok = (SERVICE_IDS as readonly string[]).includes(link.service) && this.#registry.isOpen(link.service) && url.origin === this.#registry.get(link.service).origin && !url.username && !url.password;
    } catch {
      ok = false;
    }
    if (!ok) throw new AppError('ERR-002', { issues: [{ field: `links[${i}].url`, code: 'ERR-002' }] });
  }

  #view(row: ReturnType<Store['listWorkSets']>[number]): WorkSet {
    const project = this.#store.findProject(row.projectId);
    return {
      id: row.id,
      name: row.name,
      projectId: row.projectId,
      projectName: project?.name ?? '',
      instructions: row.instructions,
      // 閉じたサービスのリンクは出さない（消しはしない。開けたら戻る）
      links: row.links.filter((l) => this.#registry.isOpen(l.service)),
      lastOpenedAt: row.lastOpenedAt === null ? null : new Date(row.lastOpenedAt).toISOString(),
      version: row.version,
    };
  }
}
