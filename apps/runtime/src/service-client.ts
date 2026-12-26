/**
 * SODATEAI・TSUGIMO を呼ぶ共通の部品（Service Client、3.6.1・D-51）。サービスごとの差は ServiceRegistry の定義だけで、
 * ここはサービスの名前を知らない。鍵はサービスごとの本体の接続（ServiceLinks、D-58②）のもので、ログインの鍵は使わない（SR-3）。
 * - 約束2：利用状態 → 写しを service_status に残す（API-SVC-03、TBL-011）
 * - 約束3：今日の要約（FR-44、今日の段取りに足すのは後の段）
 * - 約束7：道具の組（D-55。道具の組を持つサービスだけ）
 * - 約束10：経験の記録を送る（FR-29・FR-48、D-56。仮置き OQ-50）
 * - 約束11：振り返りの回答を送る（FR-31、D-56）
 * - 本人が書き出した Agent Skills の一覧と受け取り（D-63⑤、SODATEAI API-DSK-08・09）
 * - 横の窓の AI に渡す決まった道具の読み書き（FR-62、SODATEAI API-COD-01〜04・API-WS-01・API-GRW-01）
 * 失敗の扱い：ログインが切れた → ERR-120。本体の接続が無い・切れた（取り直せない）→ ERR-136（もう一度つなぐ）。取り直した鍵も断られた → ERR-121。つながらない・形が違う → ERR-121（{サービス名}）。普段使いは止めない。
 */
import type { PlanStatus, ServiceSnapshot } from '#contracts/dto';
import type { DesktopAgentSkills, DesktopExperience, DesktopReflection, DesktopToday, DesktopToolSets, ServiceId, ServiceRegistry, ServiceStatus } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import type { Account } from './account.ts';
import type { ServiceLinks } from './service-links.ts';
import { callJson, postJson, readBytes, readText, request } from './http.ts';
import type { Store } from './store.ts';

const MAX_LENGTH = 64 * 1024;
/** 横の窓の道具が読む応答（星図・工房は件数が多い）の上限 */
/** 横の窓の道具が使える口 */
export type PanelPath = 'coDrafts' | 'workshop' | 'starMap' | 'quests';
const MAX_CALL = 2 * 1024 * 1024;

/**
 * 約束2の読みを、写しの形（CD-018）にする。判定はサービスがしたもののまま。
 * 有料（作業セット・有料の Skills・中継を開ける）は契約の状態が有料のときだけ。解約・停止・支払いの確かめ中は expired、
 * 確かめられない（知らない値・食い違い）は有料にも無料にもしない（none）
 */
export function toPlanStatus(status: ServiceStatus): PlanStatus {
  switch (status.contract) {
    case 'paid':
      return 'paid';
    case 'canceled':
    case 'suspended':
    case 'payment_issue':
      return 'expired';
    case 'free':
    case 'free_result':
      return 'free';
    default:
      return 'none';
  }
}

export class ServiceClient {
  readonly #account: Account;
  readonly #links: ServiceLinks;
  readonly #registry: ServiceRegistry;
  readonly #store: Store;
  readonly #log: Logger;
  readonly #now: () => number;

  constructor(deps: { account: Account; links: ServiceLinks; registry: ServiceRegistry; store: Store; log: Logger; now?: () => number }) {
    this.#account = deps.account;
    this.#links = deps.links;
    this.#registry = deps.registry;
    this.#store = deps.store;
    this.#log = deps.log;
    this.#now = deps.now ?? Date.now;
  }

  /** API-SVC-03。ログインしていない・本体の接続が無ければ null（画面は紹介と「無料で1つ作ってみる」、または「つなぐ」を出す） */
  async status(id: ServiceId): Promise<ServiceSnapshot | null> {
    // 閉じたサービス（D-53）には問い合わせない
    if (!this.#ready(id)) return null;
    const raw = await this.#get(id, 'status');
    const parsed = this.#registry.parseStatus(id, raw);
    if (!parsed.ok) throw this.#unreachable(id, 'shape');
    const snapshot: ServiceSnapshot = {
      service: id,
      started: parsed.value.started ?? parsed.value.paid,
      planStatus: toPlanStatus(parsed.value),
      contract: parsed.value.contract,
      trial: parsed.value.trial ?? null,
      checkedAt: new Date(this.#now()).toISOString(),
    };
    this.#store.putServiceStatus(snapshot);
    return snapshot;
  }

  /** 前に確かめた写し（つながらないときの表示に使う）。閉じたサービスは無いものとする */
  cached(id: ServiceId): ServiceSnapshot | null {
    return this.#registry.isOpen(id) ? this.#store.getServiceStatus(id) : null;
  }

  /** 約束3。ログインしていない・本体の接続が無ければ null。そのサービスのオリジンでないリンクは捨ててある */
  async today(id: ServiceId): Promise<DesktopToday | null> {
    if (!this.#ready(id)) return null;
    const parsed = this.#registry.parseToday(id, await this.#get(id, 'today'));
    if (!parsed.ok) throw this.#unreachable(id, 'shape');
    return parsed.value;
  }

  /** 約束7（D-55）。閉じている・ログインしていない・道具の組の口が無いサービスは null */
  async toolSets(id: ServiceId): Promise<DesktopToolSets | null> {
    if (!this.#registry.hasPath(id, 'toolSets') || !this.#ready(id)) return null;
    const parsed = this.#registry.parseToolSets(await this.#get(id, 'toolSets'));
    if (!parsed.ok) throw this.#unreachable(id, 'shape');
    return parsed.value;
  }

  /** D-63⑤。閉じている・ログインしていない・口が無いサービスは null */
  async agentSkills(id: ServiceId): Promise<DesktopAgentSkills | null> {
    if (!this.#registry.hasPath(id, 'agentSkills') || !this.#ready(id)) return null;
    const parsed = this.#registry.parseAgentSkills(await this.#get(id, 'agentSkills'));
    if (!parsed.ok) throw this.#unreachable(id, 'shape');
    return parsed.value;
  }

  /** D-63⑤：Agent Skills の zip（SKILL.md だけ）を受け取る。中身の確かめ（チェックサム）は呼ぶ側 */
  async agentSkillFile(id: ServiceId, skillId: string, maxBytes: number): Promise<Buffer> {
    if (!this.#registry.hasPath(id, 'agentSkills') || !this.#ready(id)) throw new AppError('ERR-005');
    const url = `${this.#registry.endpoint(id, 'agentSkills')}/${encodeURIComponent(skillId)}/download`;
    return this.#withKey(id, 'agentSkills', url, 'application/zip', async (response) => {
      const bytes = await readBytes(response, maxBytes);
      if (bytes === null) throw this.#unreachable(id, `status-${response.status}`);
      return bytes;
    });
  }

  /**
   * 約束10。閉じている・口が無いサービスは ERR-005、ログインしていなければ ERR-120、本体の接続が無ければ ERR-136。
   * 受け取った（2xx）か、同じ eventId を前に受け取った（409）なら成功。送れなければ ERR-121（自動で再送しない）
   */
  async sendExperience(id: ServiceId, record: DesktopExperience): Promise<void> {
    await this.#post(id, 'experiences', record);
  }

  /** 約束11。決まりは sendExperience と同じ */
  async sendReflection(id: ServiceId, record: DesktopReflection): Promise<void> {
    await this.#post(id, 'reflections', record);
  }

  /** 鍵を付けて POST する。断られたら鍵を取り直して1回だけやり直す。同じ eventId を前に受け取った（409）も成功 */
  async #post(id: ServiceId, key: 'experiences' | 'reflections', record: DesktopExperience | DesktopReflection): Promise<void> {
    if (!this.#registry.isOpen(id) || !this.#registry.hasPath(id, key)) throw new AppError('ERR-005');
    if (this.#account.status().status !== 'logged_in') throw new AppError('ERR-120');
    for (let attempt = 0; ; attempt++) {
      const token = await this.#links.accessToken(id);
      let response: Response;
      try {
        response = await postJson(this.#registry.endpoint(id, key), record, { authorization: `Bearer ${token}`, accept: 'application/json' });
      } catch {
        throw this.#unreachable(id, 'network');
      }
      await response.body?.cancel();
      if (response.status === 401) {
        if (attempt === 0) {
          this.#links.forget(id);
          continue;
        }
        throw this.#refused(id, key);
      }
      if (response.ok || response.status === 409) {
        this.#log.info('service.call', { service: id, key, ok: true, status: response.status });
        return;
      }
      throw this.#unreachable(id, `status-${response.status}`);
    }
  }

  /**
   * 横の窓の道具から、サービスの決まった口を読み書きする（FR-62）。断られた応答（4xx）も、理由を AI に伝えるために状態と本文を返す。
   * つながらない・5xx は ERR-121。鍵は見出しにだけ使い、返す値・ログ・例外に入れない（SR-22①）。ログは口と状態だけ
   */
  async call(id: ServiceId, key: PanelPath, options: { method?: 'GET' | 'POST' | 'PATCH'; path?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; body: unknown }> {
    if (!this.#registry.isOpen(id) || !this.#registry.hasPath(id, key)) throw new AppError('ERR-005');
    if (this.#account.status().status !== 'logged_in') throw new AppError('ERR-120');
    const { method = 'GET', path = '', body, headers = {} } = options;
    for (let attempt = 0; ; attempt++) {
      const token = await this.#links.accessToken(id);
      let response: Response;
      let text: string | null;
      try {
        response = await callJson(this.#registry.endpoint(id, key) + path, method, body, { ...headers, authorization: `Bearer ${token}` });
        text = await readText(response, MAX_CALL, true);
      } catch {
        throw this.#unreachable(id, 'network');
      }
      if (response.status === 401) {
        if (attempt > 0) throw this.#refused(id, key);
        this.#links.forget(id);
        continue;
      }
      if (response.status >= 500 || text === null) throw this.#unreachable(id, `status-${response.status}`);
      this.#log.info('service.call', { service: id, key, method, ok: response.ok, status: response.status });
      try {
        return { status: response.status, body: JSON.parse(text) as unknown };
      } catch {
        throw this.#unreachable(id, 'json');
      }
    }
  }

  /** 約束10の受け口があって、開いているサービスか */
  canSend(id: ServiceId): boolean {
    return this.#registry.isOpen(id) && this.#registry.hasPath(id, 'experiences');
  }

  /** ログアウトのとき：写しを消す（API-SVC-02） */
  forget(): void {
    this.#store.clearServiceStatus();
  }

  /** 鍵を付けて GET する。断られたら鍵を取り直して1回だけやり直す */
  async #get(id: ServiceId, key: 'status' | 'today' | 'toolSets' | 'agentSkills'): Promise<unknown> {
    return this.#withKey(id, key, this.#registry.endpoint(id, key), 'application/json', async (response) => {
      const text = await readText(response, MAX_LENGTH);
      if (text === null) throw this.#unreachable(id, `status-${response.status}`);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw this.#unreachable(id, 'json');
      }
    });
  }

  /** 鍵を付けて GET し、応答を read で読む。断られたら鍵を取り直して1回だけやり直す */
  async #withKey<T>(id: ServiceId, key: string, url: string, accept: string, read: (response: Response) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.#links.accessToken(id);
      let response: Response;
      try {
        response = await request(url, { authorization: `Bearer ${token}`, accept });
      } catch {
        throw this.#unreachable(id, 'network');
      }
      if (response.status === 401) {
        await response.body?.cancel();
        if (attempt === 0) {
          this.#links.forget(id);
          continue;
        }
        throw this.#refused(id, key);
      }
      return read(response);
    }
  }

  /** 開いていて、ログインしていて、本体の接続があるサービスか */
  #ready(id: ServiceId): boolean {
    return this.#registry.isOpen(id) && this.#account.status().status === 'logged_in' && this.#links.linked(id);
  }

  /**
   * 取り直した鍵も断られた：一時のこともあるので接続は消さず、メモリの鍵だけ捨てて ERR-121。
   * 本人が接続を切ったときは RE:IT アカウントで取り直せなくなるので、次の取り直しで ERR-136（もう一度つなぐ）になる
   */
  #refused(id: ServiceId, key: string): AppError {
    this.#links.forget(id);
    return this.#unreachable(id, `${key}-status-401`);
  }

  #unreachable(id: ServiceId, reason: string): AppError {
    this.#log.info('service.call', { service: id, ok: false, reason });
    return new AppError('ERR-121', { params: { service: this.#registry.get(id).name } });
  }
}
