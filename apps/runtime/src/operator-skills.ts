/**
 * 運営として Skills を配る（SC-09 の「運営」、D-54、FR-57、AT-073）。運営の PC の SHISHOAI だけで使う。
 * - 出すのは、この PC に署名の鍵があるとき（または運営が SHISHOAI_OPERATOR=1 で起動して、初めて鍵を作るとき）だけ。ふつうの利用者には出ない
 * - 秘密鍵・通行証・実名の一覧は OS の資格情報ストアにだけ置き、画面に返さない（返すのは有無と公開鍵だけ）
 * - 鍵の控えは、本人が選んだ場所に書く。同じ名前のファイルがあれば上書きしない
 * 作る・確かめる・署名する・送るは skill-publish.ts（つなぎの道具と同じ部品）。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { SKILLS_DIST, type SkillAudience } from '#contracts/desktop-link';
import type { OperatorState } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { SkillUploaded } from '#contracts/service';
import type { Logger } from '#core/logger';
import type { SecretStore } from './secret-store.ts';
import { createSigningKey, loadSigningKey, OPERATOR_SECRETS, publishSkill, restoreSigningKey, screenNames } from './skill-publish.ts';
import type { Store } from './store.ts';

const BACKUP_MAX = 16 * 1024;

export class OperatorSkills {
  readonly #secrets: SecretStore;
  readonly #store: Store;
  readonly #log: Logger;
  readonly #origin: string;
  readonly #requested: boolean;
  readonly #appKey: string;

  constructor(deps: {
    secrets: SecretStore;
    store: Store;
    log: Logger;
    /** 運営の受け口（既定は SKILLS_DIST.adminOrigin） */
    origin?: string;
    /** 運営が「運営の機能を出す」と決めて起動した（SHISHOAI_OPERATOR=1）。鍵が無くても出す */
    requested?: boolean;
    /** アプリに入っている公開鍵（既定は SKILLS_DIST.publicKey） */
    appPublicKey?: string;
  }) {
    this.#secrets = deps.secrets;
    this.#store = deps.store;
    this.#log = deps.log;
    this.#origin = deps.origin ?? SKILLS_DIST.adminOrigin;
    this.#requested = deps.requested ?? false;
    this.#appKey = deps.appPublicKey ?? SKILLS_DIST.publicKey;
  }

  state(): OperatorState {
    let key = null;
    let access = false;
    let names = 0;
    try {
      key = loadSigningKey(this.#secrets);
      access = Boolean(this.#secrets.get(OPERATOR_SECRETS.accessId) && this.#secrets.get(OPERATOR_SECRETS.accessSecret));
      names = screenNames(this.#secrets).length;
    } catch {
      // 資格情報ストアが使えない PC では、運営の機能を出さない
      if (!this.#requested) return { enabled: false, hasKey: false, publicKey: null, matchesApp: false, hasAccess: false, names: 0 };
    }
    return {
      enabled: this.#requested || key !== null,
      hasKey: key !== null,
      publicKey: key?.publicKey ?? null,
      matchesApp: key !== null && key.publicKey === this.#appKey,
      hasAccess: access,
      names,
    };
  }

  #require(): void {
    if (!this.state().enabled) throw new AppError('ERR-008');
  }

  /** 鍵の組を作り、控えを書き出す。もう鍵があれば作らない（替えるのは手順書に従う） */
  createKey(password: string, backupPath: string): OperatorState {
    this.#require();
    if (loadSigningKey(this.#secrets)) throw new AppError('ERR-008');
    if (existsSync(backupPath)) throw new AppError('ERR-007');
    const key = createSigningKey(password);
    writeFileSync(backupPath, key.backup, { mode: 0o600, flag: 'wx' });
    this.#secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
    this.#log.info('operator.key.created');
    return this.state();
  }

  /** 控えから鍵を戻す（PC を替えたとき） */
  restoreKey(password: string, backupPath: string): OperatorState {
    this.#require();
    let text: string;
    try {
      if (statSync(backupPath).size > BACKUP_MAX) throw new AppError('ERR-167');
      text = readFileSync(backupPath, 'utf8');
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('ERR-167');
    }
    const key = restoreSigningKey(text, password);
    this.#secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
    this.#log.info('operator.key.restored');
    return this.state();
  }

  /** Cloudflare Access のサービス用の通行証 */
  setAccess(clientId: string, clientSecret: string): OperatorState {
    this.#require();
    this.#secrets.set(OPERATOR_SECRETS.accessId, clientId);
    this.#secrets.set(OPERATOR_SECRETS.accessSecret, clientSecret);
    this.#log.info('operator.access.set');
    return this.state();
  }

  /** 配る前の確かめで照合する実名（中身はログにも画面にも出さない） */
  setNames(names: readonly string[]): OperatorState {
    this.#require();
    this.#secrets.set(OPERATOR_SECRETS.names, names.map((n) => n.trim()).filter(Boolean).join('\n'));
    this.#log.info('operator.names.set', { count: names.length });
    return this.state();
  }

  /** 入れてある Skills を、確かめ・署名して置き場へ送る */
  async publish(name: string, audience: SkillAudience, release: string, toolSetPackage?: string): Promise<{ published: SkillUploaded; state: OperatorState }> {
    this.#require();
    const folder = this.#store.listSkillRows(name).map((r) => r.folderPath).find((f) => existsSync(f));
    if (!folder) throw new AppError('ERR-006');
    try {
      const published = await publishSkill({ path: folder, audience, release, toolSetPackage: toolSetPackage ?? null }, { secrets: this.#secrets, origin: this.#origin });
      this.#log.info('operator.skill.published', { audience, toolSet: Boolean(toolSetPackage) });
      return { published, state: this.state() };
    } catch (error) {
      this.#log.info('operator.skill.failed', { code: AppError.from(error).code });
      throw error;
    }
  }
}
