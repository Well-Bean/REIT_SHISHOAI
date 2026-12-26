/**
 * AI とサービスをつなぐ（FR-54、API-SVC-04・05、約束4、SR-19）。
 * サービスごとに確認コード方式（RFC 8628）で別の鍵を取り、利用者のホームの下の置き場（AI_KEY_DIR）に本人だけが読める形で置く。
 * 同じ鍵を資格情報ストアにも写し、取り消しに使う。鍵の本体は応答・ログ・知らせに出さず、末尾4文字だけを残す。
 * サービスの名前は知らない（定義は ServiceRegistry）。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceId, ServiceRegistry } from '#contracts/desktop-link';
import { AI_KEY_DIR } from '#contracts/desktop-link';
import type { GrantsState, ProviderId } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import type { Account, AiKey, DeviceRequest } from './account.ts';
import type { SecretStore } from './secret-store.ts';
import type { Store } from './store.ts';

/** 置き場のファイルの形（Skills が読む約束。版を上げるときは Skills と合わせる） */
export interface AiKeyFile {
  version: 1;
  service: ServiceId;
  /** 鍵を使うサービスのオリジン */
  origin: string;
  /** 鍵を取り直す場所と登録名（そのサービスの AI の登録名、D-58③。Skills・サービスの道具が使う鍵が切れたら自分で取り直し、ここへ書き戻す） */
  tokenEndpoint: string;
  clientId: string;
  refreshToken: string;
  accessToken: string;
  expiresAt: string;
}

export class AiGrants {
  readonly #account: Account;
  readonly #registry: ServiceRegistry;
  readonly #store: Store;
  readonly #secrets: SecretStore;
  readonly #dir: string;
  readonly #log: Logger;
  readonly #deviceName: () => string;
  readonly #publish: (state: GrantsState) => void;
  readonly #now: () => number;
  /** ブラウザでの許可を待っているサービス */
  readonly #pending = new Set<ServiceId>();
  #failed: GrantsState['failed'] = [];

  constructor(deps: {
    account: Account;
    registry: ServiceRegistry;
    store: Store;
    secrets: SecretStore;
    home: string;
    /** 端末名（PC の名前）。RE:IT アカウントの承認画面と接続の一覧に出る */
    deviceName: () => string;
    log: Logger;
    publish: (state: GrantsState) => void;
    now?: () => number;
  }) {
    this.#account = deps.account;
    this.#registry = deps.registry;
    this.#store = deps.store;
    this.#secrets = deps.secrets;
    this.#dir = join(deps.home, ...AI_KEY_DIR);
    this.#log = deps.log;
    this.#deviceName = deps.deviceName;
    this.#publish = deps.publish;
    this.#now = deps.now ?? Date.now;
  }

  state(): GrantsState {
    return { items: this.#store.listGrants(), pending: [...this.#pending], failed: this.#failed };
  }

  /** 置き場のファイルの場所 */
  fileOf(service: ServiceId): string {
    return join(this.#dir, `${service}.json`);
  }

  /**
   * 選んだサービスごとに確認コードを取り、本人がブラウザで許可する場所を返す。許可されたら置き場に置いて「grants」で知らせる。
   * 始めていないサービスがあれば、どれも始めずに ERR-135（3.1.3）
   */
  async begin(services: readonly ServiceId[], providers: readonly ProviderId[]): Promise<{ pending: { service: ServiceId; url: string; userCode: string }[] }> {
    if (services.length === 0) throw new AppError('ERR-003', { params: { field: 'services' } });
    const chosen = [...new Set(services)];
    // 閉じたサービス（D-53）には鍵を渡さない
    if (chosen.some((service) => !this.#registry.isOpen(service))) throw new AppError('ERR-003', { params: { field: 'services' } });
    for (const service of chosen) {
      if (!this.#store.getServiceStatus(service)?.started) throw new AppError('ERR-135', { params: { サービス名: this.#registry.get(service).name } });
    }
    const started: { service: ServiceId; url: string; userCode: string; done: Promise<AiKey> }[] = [];
    // AI の種類：1つだけならその AI、両方なら「そのほかの AI」（OQ-51 仮置き）
    const aiKind: DeviceRequest['aiKind'] = providers.length === 1 ? (providers[0] === 'codex' ? 'codex' : 'claude-code') : 'other';
    for (const service of chosen) {
      const def = this.#registry.get(service);
      started.push({ service, ...(await this.#account.beginDevice(def, { scopes: def.link.aiScopes, aiKind, deviceName: this.#deviceName() })) });
    }
    this.#failed = this.#failed.filter((f) => !chosen.includes(f.service));
    for (const { service, done } of started) {
      this.#pending.add(service);
      void done.then(
        (key) => this.#place(service, key, providers),
        (error: unknown) => this.#fail(service, AppError.from(error).code === 'ERR-121' ? 'ERR-121' : 'ERR-134'),
      );
    }
    this.#publish(this.state());
    return { pending: started.map(({ service, url, userCode }) => ({ service, url, userCode })) };
  }

  /** サービスで鍵を無効にしてから PC から消す。サービスにつながらなければ消さずに ERR-121（もう一度押せる） */
  async revoke(service: ServiceId): Promise<void> {
    if (!this.#store.listGrants().some((g) => g.service === service)) throw new AppError('ERR-006');
    // Skills・サービスの道具が取り直していれば置き場のほうが新しい。無ければ資格情報ストアの写し
    const token = this.#readFile(service)?.refreshToken ?? this.#secrets.get(service);
    if (token) await this.#account.revokeAiKey(token, this.#registry.get(service).link.clientId);
    rmSync(this.fileOf(service), { force: true });
    this.#secrets.delete(service);
    this.#store.revokeGrant(service, this.#now());
    this.#log.info('ai.grant.revoked', { service });
    this.#publish(this.state());
  }

  #place(service: ServiceId, key: AiKey, providers: readonly ProviderId[]): void {
    this.#pending.delete(service);
    try {
      const file: AiKeyFile = {
        version: 1,
        service,
        origin: this.#registry.get(service).origin,
        tokenEndpoint: key.tokenEndpoint,
        clientId: key.clientId,
        refreshToken: key.refreshToken,
        accessToken: key.accessToken,
        expiresAt: new Date(key.expiresAt).toISOString(),
      };
      this.#writeFile(service, file);
      this.#secrets.set(service, key.refreshToken);
      this.#store.putGrant({ service, providers: [...providers], keyLast4: key.refreshToken.slice(-4) }, this.#now());
      this.#log.info('ai.grant.placed', { service });
      this.#publish(this.state());
    } catch {
      // 置けなかった鍵は残さない（取り消しも試す）
      rmSync(this.fileOf(service), { force: true });
      this.#secrets.delete(service);
      void this.#account.revokeAiKey(key.refreshToken, key.clientId).catch(() => {});
      this.#fail(service, 'ERR-134');
    }
  }

  #fail(service: ServiceId, code: 'ERR-121' | 'ERR-134'): void {
    this.#pending.delete(service);
    this.#failed = [...this.#failed.filter((f) => f.service !== service), { service, code }];
    this.#log.info('ai.grant.failed', { service, code });
    this.#publish(this.state());
  }

  /** 本人だけが読める形で書く（フォルダは 0700、ファイルは 0600。Windows はホームの権限に従う）。書きかけを残さない */
  #writeFile(service: ServiceId, file: AiKeyFile): void {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    const target = this.fileOf(service);
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, target);
  }

  #readFile(service: ServiceId): AiKeyFile | null {
    try {
      const value = JSON.parse(readFileSync(this.fileOf(service), 'utf8')) as Partial<AiKeyFile>;
      return typeof value.refreshToken === 'string' ? (value as AiKeyFile) : null;
    } catch {
      return null;
    }
  }
}
