/**
 * SHISHOAI 本体とサービスの接続（D-58②、約束2・3・7・10・11、REITAccount D-10）。
 * サービスを使い始めるとき、確認コード方式（RFC 8628）でサービスごとに1つ「SHISHOAI の接続」を取る。
 * 登録名はそのサービスの AI の登録名、範囲は本体の範囲（read・write）、種類は shishoai、端末名は PC の名前。
 * 更新用の鍵はサービスごとに OS の資格情報ストアへ置き、使う鍵はメモリにだけ置く（SR-2）。AI には渡さない（SR-19）。
 * 本人がサービスの画面で接続を切ると取り直せなくなるので、そのときは鍵を消して「もう一度つなぐ」案内を出す（ERR-136）。
 * サービスの名前は知らない（定義は ServiceRegistry）。
 */
import { SERVICE_IDS, type ServiceId, type ServiceRegistry } from '#contracts/desktop-link';
import type { ServiceLinksState } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import type { Account, AiKey } from './account.ts';
import { Mutex } from './mutex.ts';
import type { SecretStore } from './secret-store.ts';

/** 使う鍵は、切れる少し前に取り直す */
const MARGIN_MS = 60 * 1000;

export class ServiceLinks {
  readonly #account: Account;
  readonly #registry: ServiceRegistry;
  readonly #secrets: SecretStore;
  readonly #deviceName: () => string;
  readonly #log: Logger;
  readonly #publish: (state: ServiceLinksState) => void;
  readonly #now: () => number;
  readonly #refreshing = new Mutex();
  /** サービスごとの使う鍵。メモリにだけ置く */
  readonly #access = new Map<ServiceId, { token: string; expiresAt: number }>();
  /** ブラウザでの許可を待っているサービス（同じサービスで2つ目は始めない） */
  readonly #pending = new Map<ServiceId, { url: string; userCode: string; flow: symbol }>();
  /** ログアウト・切れたときに上がる。始めたときと違えば、あとから届いた鍵は使わずに取り消す */
  #generation = 0;
  #failed: ServiceLinksState['failed'] = [];

  constructor(deps: {
    account: Account;
    registry: ServiceRegistry;
    secrets: SecretStore;
    /** 端末名（PC の名前）。RE:IT アカウントの承認画面と接続の一覧に出る */
    deviceName: () => string;
    log: Logger;
    publish: (state: ServiceLinksState) => void;
    now?: () => number;
  }) {
    this.#account = deps.account;
    this.#registry = deps.registry;
    this.#secrets = deps.secrets;
    this.#deviceName = deps.deviceName;
    this.#log = deps.log;
    this.#publish = deps.publish;
    this.#now = deps.now ?? Date.now;
  }

  state(): ServiceLinksState {
    return {
      linked: this.#registry.openIds().filter((id) => this.linked(id)),
      pending: [...this.#pending.keys()],
      codes: Object.fromEntries([...this.#pending].map(([id, p]) => [id, p.userCode])),
      failed: this.#failed,
    };
  }

  /** そのサービスと本体の接続を持っているか */
  linked(id: ServiceId): boolean {
    return this.#secrets.get(id) !== null;
  }

  /**
   * 本体の接続を始める。本人がブラウザで「つなぐ」を押す場所と確認コードを返し、許可されたら「serviceLinks」で知らせる。
   * ログインしていなければ ERR-120、閉じたサービスは ERR-005。もうつながっていれば何もしない（url は null）
   */
  async begin(id: ServiceId): Promise<{ url: string | null; userCode: string | null }> {
    if (!this.#registry.isOpen(id)) throw new AppError('ERR-005');
    if (this.#account.status().status !== 'logged_in') throw new AppError('ERR-120');
    if (this.linked(id)) return { url: null, userCode: null };
    // 待っているものがあれば、同じ場所と確認コードを返す（2つ目を始めない）
    const waiting = this.#pending.get(id);
    if (waiting) return { url: waiting.url, userCode: waiting.userCode };
    const def = this.#registry.get(id);
    const generation = this.#generation;
    const { url, userCode, done } = await this.#account.beginDevice(def, { scopes: def.link.appScopes, aiKind: 'shishoai', deviceName: this.#deviceName() });
    const flow = Symbol(id);
    this.#pending.set(id, { url, userCode, flow });
    this.#failed = this.#failed.filter((f) => f.service !== id);
    this.#publish(this.state());
    void done.then(
      (key) => this.#place(id, key, flow, generation),
      (error: unknown) => this.#fail(id, AppError.from(error).code === 'ERR-121' ? 'ERR-121' : 'ERR-134', flow),
    );
    return { url, userCode };
  }

  /**
   * そのサービスを呼ぶ鍵。つないでいなければ ERR-136。
   * 取り直せない（本人がサービスの画面で切った・期限が切れた）ときは鍵を消して ERR-136（もう一度つなぐ案内）。つながらなければ ERR-121
   */
  async accessToken(id: ServiceId): Promise<string> {
    const cached = this.#access.get(id);
    if (cached && cached.expiresAt - MARGIN_MS > this.#now()) return cached.token;
    // 更新用の鍵は使うたびに作り直されるので、同時に2つ取りに行かない
    return this.#refreshing.run(async () => {
      const again = this.#access.get(id);
      if (again && again.expiresAt - MARGIN_MS > this.#now()) return again.token;
      const refresh = this.#secrets.get(id);
      if (refresh === null) throw this.#needed(id);
      let next: Awaited<ReturnType<Account['refreshDeviceKey']>>;
      try {
        next = await this.#account.refreshDeviceKey(this.#registry.get(id).link.clientId, refresh);
      } catch (error) {
        if (AppError.from(error).code !== 'ERR-120') throw error;
        this.#lost(id);
        throw this.#needed(id);
      }
      // 取り直している間にログアウト・切れた（鍵が消えた・替わった）なら、新しい鍵は残さずに取り消す
      if (this.#secrets.get(id) !== refresh) {
        if (next.refreshToken !== null) void this.#account.revokeAiKey(next.refreshToken, this.#registry.get(id).link.clientId).catch(() => {});
        throw this.#needed(id);
      }
      if (next.refreshToken !== null) this.#secrets.set(id, next.refreshToken);
      this.#access.set(id, { token: next.accessToken, expiresAt: next.expiresAt });
      return next.accessToken;
    });
  }

  /** サービスがその鍵を断ったときに、メモリの鍵を捨てる（次は取り直す） */
  forget(id: ServiceId): void {
    this.#access.delete(id);
  }

  /** 取り直しても断られる・取り直せない：接続は切れたものとして鍵を消し、もう一度つなぐ案内を出す */
  #lost(id: ServiceId): void {
    // サービスが断った鍵でも、RE:IT アカウントで生きていれば取り消しておく（取り消しに失敗しても PC からは消す）
    const token = this.#secrets.get(id);
    if (token !== null) void this.#account.revokeAiKey(token, this.#registry.get(id).link.clientId).catch(() => {});
    this.#secrets.delete(id);
    this.#access.delete(id);
    this.#failed = [...this.#failed.filter((f) => f.service !== id), { service: id, code: 'ERR-136' }];
    this.#log.info('service.link.lost', { service: id });
    this.#publish(this.state());
  }

  /** ログアウトのとき：本体の接続をすべて取り消して消す（別の人がログインしたときに前の人の接続を使わない）。取り消しに失敗しても PC からは消す */
  async clear(): Promise<void> {
    // 待っている確認コードは、あとで許可されても使わない（届いた鍵は取り消す）
    this.#generation++;
    this.#pending.clear();
    for (const def of SERVICE_IDS.map((id) => this.#registry.get(id))) {
      const token = this.#secrets.get(def.id);
      this.#secrets.delete(def.id);
      this.#access.delete(def.id);
      if (token === null) continue;
      await this.#account.revokeAiKey(token, def.link.clientId).catch(() => this.#log.error('service.link.revoke.failed', { service: def.id }));
    }
    this.#failed = [];
    this.#publish(this.state());
  }

  #needed(id: ServiceId): AppError {
    return new AppError('ERR-136', { params: { サービス名: this.#registry.get(id).name } });
  }

  #place(id: ServiceId, key: AiKey, flow: symbol, generation: number): void {
    const current = this.#pending.get(id)?.flow === flow;
    if (current) this.#pending.delete(id);
    // 待つ間にログアウトした・別のものに替わった・もうつながっているなら、取った鍵は残さない
    if (!current || generation !== this.#generation || this.linked(id) || this.#account.status().status !== 'logged_in') {
      void this.#account.revokeAiKey(key.refreshToken, key.clientId).catch(() => {});
      this.#publish(this.state());
      return;
    }
    this.#secrets.set(id, key.refreshToken);
    this.#access.set(id, { token: key.accessToken, expiresAt: key.expiresAt });
    this.#log.info('service.link.placed', { service: id });
    this.#publish(this.state());
  }

  #fail(id: ServiceId, code: 'ERR-121' | 'ERR-134', flow: symbol): void {
    // 替わった・やめた確認コードの失敗は出さない
    if (this.#pending.get(id)?.flow !== flow) return;
    this.#pending.delete(id);
    this.#failed = [...this.#failed.filter((f) => f.service !== id), { service: id, code }];
    this.#log.info('service.link.failed', { service: id, code });
    this.#publish(this.state());
  }
}
