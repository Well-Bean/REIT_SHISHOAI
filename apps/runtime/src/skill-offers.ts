/**
 * 届いた Skills（FR-17・FR-57、約束7、D-36、SR-21、AT-066）。
 * SODATEAI・TSUGIMO の公開 Skills と運営が配る Skills を、配布の置き場の同じ目録（DM-22）から受け取る。
 * - 配る相手：all はログインした全員、サービス名はそのサービスの有料契約の人（契約は約束2で各サービスに聞く）。
 *   置き場も相手を確かめて目録を返す前提だが、ここでも相手に当たらないものは捨てる。
 * - 入れる前に、ハッシュ（SHA-512）と運営の署名（Ed25519）を確かめる。どちらかが合わなければ何も書かない。
 * - 契約が切れたら目録から外れるので、更新だけが止まる。入れた Skills は消さない。
 * - 本人が同じ名前を別に入れていたら、届いても知らせない（本人のものを上書きしない）。
 * - 道具の組の印のあるもの（D-55）は、そのサービスが道具の組（約束7）で本人に返したときだけ出す。読めなければ出さない。
 * 書き込みは Skills（FR-56 と同じ仕組み）に任せ、入手元は operator にする。
 * - 作業環境（D-63、SODATEAI D92）：道具の組の environments に返ったものだけを、種類と使う権限を添えて出す。
 *   専門の AI（agent）は Skills と同じ置き場に、ひな形（preset）は新しいプロジェクトの目的の一覧に入れる。
 *   署名に加えて、SODATEAI が返したチェックサム（SHA-256）を照らす。中身は .md・.txt・.json だけ。
 * - SODATEAI で作った手順（D-63⑤、SODATEAI D93）：本人が書き出した Agent Skills を SODATEAI の一覧（API-DSK-08）から知り、
 *   版と使う権限を添えて出す。押したときだけ SODATEAI から受け取り（API-DSK-09）、チェックサム（SHA-256）を照らして Skills の置き場に入れる。
 *   本人のものなので運営の署名は無い（本人の鍵で本人のものだけを受け取る）。中身は SKILL.md だけ。入手元は made。
 *   取り下げたものは一覧から消えるが、入れたものは消さない。本人が別に入れた同じ名前のものは上書きしない。
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSkillCatalog, SERVICE_IDS, SKILLS_DIST, type DesktopAgentSkill, type DesktopEnvironment, type SkillAudience, type SkillCatalogItem } from '#contracts/desktop-link';
import type { InstalledSkill, ProviderId, SkillOffer, SkillOffersState, SkillSource } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import { SKILL_LIMITS } from '#core/skill-format';
import type { Account } from './account.ts';
import { readBytes, readText, request } from './http.ts';
import type { ServiceClient } from './service-client.ts';
import { readPack } from './skill-pack.ts';
import { readZip } from './zip.ts';
import { readPreset } from './service-presets.ts';
import type { Skills } from './skills.ts';
import type { Store } from './store.ts';

const CATALOG_MAX = 256 * 1024;

/** 契約が分からなかったときに確かめ直すまでの間 */
const RETRY_MS = 5 * 60 * 1000;

export class SkillOffers {
  readonly #account: Account;
  readonly #services: ServiceClient;
  readonly #skills: Skills;
  readonly #store: Store;
  readonly #log: Logger;
  readonly #origin: string;
  readonly #key: KeyObject | null;
  readonly #publish: (state: SkillOffersState) => void;
  readonly #now: () => number;
  #catalog: SkillCatalogItem[] = [];
  /** 本人に返った道具の組：「サービス:Skills の ID」→ 道具の組の名前と、作業環境ならその中身（D-63） */
  #toolSets = new Map<string, Earned>();
  /** 本人が SODATEAI で書き出した Agent Skills（D-63⑤）。読めなければ空 */
  #made: DesktopAgentSkill[] = [];
  #checkedAt: string | null = null;
  /** 契約が分からなかったサービスがあったときの読み直し（1日待たずに数分後） */
  #retry: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: {
    account: Account;
    services: ServiceClient;
    skills: Skills;
    store: Store;
    log: Logger;
    /** 配布の置き場（skillsDistOrigin で確かめたもの） */
    origin: string;
    /** 運営の署名の公開鍵（SPKI の DER を base64）。空なら何も届けない（OQ-44 の仮置き） */
    publicKey?: string;
    publish: (state: SkillOffersState) => void;
    now?: () => number;
  }) {
    this.#account = deps.account;
    this.#services = deps.services;
    this.#skills = deps.skills;
    this.#store = deps.store;
    this.#log = deps.log;
    this.#origin = deps.origin;
    const key = deps.publicKey ?? SKILLS_DIST.publicKey;
    this.#key = key === '' ? null : createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    this.#publish = deps.publish;
    this.#now = deps.now ?? Date.now;
  }

  state(): SkillOffersState {
    return { offers: this.#offers(), checkedAt: this.#checkedAt };
  }

  /** 裏で確かめ直す。待っている間にアプリを閉じると、閉じた保存場所を読んで失敗するので、記録だけして落とさない */
  refresh(): void {
    void this.check().catch((error: unknown) => this.#log.info('skills.offers.failed', { code: AppError.from(error).code }));
  }

  /** 置き場に確かめ直す（起動時・ログインしたとき・1日1回）。つながらなければ前の目録のまま */
  async check(): Promise<SkillOffersState> {
    if (this.#account.status().status !== 'logged_in') return this.clear();
    // SODATEAI で作った手順は運営の署名を使わないので、鍵が無くても出す（D-63⑤）
    const made = await this.#readMade();
    // 待っている間にログアウトしたら、前の人の一覧を書き戻さない
    if (this.#account.status().status !== 'logged_in') return this.clear();
    this.#made = made;
    if (this.#key === null) {
      this.#log.info('skills.offers.skipped', { reason: 'no_key' });
      this.#catalog = [];
      this.#toolSets = new Map();
      this.#checkedAt = new Date(this.#now()).toISOString();
      const state = this.state();
      this.#publish(state);
      return state;
    }
    try {
      const { audiences, unknown } = await this.#audiences();
      this.#cancelRetry();
      // 契約が分からなかったサービスの有料向けは出さず、数分後に確かめ直す
      if (unknown) {
        this.#retry = setTimeout(() => {
          this.#retry = null;
          this.refresh();
        }, RETRY_MS);
        this.#retry.unref?.();
      }
      const raw = await this.#getCatalog(audiences);
      const catalog = parseSkillCatalog(raw, this.#origin).filter((item) => audiences.includes(item.audience));
      this.#toolSets = await this.#earnedToolSets(catalog);
      this.#catalog = catalog.filter((item) => item.toolSetPackage === undefined || this.#toolSets.has(toolKey(item)));
      this.#checkedAt = new Date(this.#now()).toISOString();
      this.#log.info('skills.offers.checked', { items: this.#catalog.length });
    } catch (error) {
      this.#log.info('skills.offers.failed', { code: AppError.from(error).code });
    }
    const state = this.state();
    this.#publish(state);
    return state;
  }

  /** ログアウトしたとき：知らせを消す（入れた Skills はそのまま） */
  clear(): SkillOffersState {
    this.#cancelRetry();
    this.#catalog = [];
    this.#made = [];
    this.#toolSets = new Map();
    this.#checkedAt = null;
    const state = this.state();
    this.#publish(state);
    return state;
  }

  /** 届いた Skills を1つ入れる・更新する */
  async receive(id: string): Promise<{ items: InstalledSkill[]; offers: SkillOffersState }> {
    if (id.startsWith(MADE_PREFIX)) return this.#receiveMade(id);
    const offer = this.#offers().find((o) => o.id === id);
    const item = this.#catalog.find((c) => c.id === id);
    if (!offer || !item || this.#key === null) throw new AppError('ERR-006');
    let env = this.#toolSets.get(toolKey(item))?.environment;
    if (env !== undefined) {
      // 作業環境は、入れるその時に SODATEAI が返しているかを聞き直す（D92 (4)「更新は返っているあいだだけ」）
      this.#toolSets = await this.#earnedToolSets(this.#catalog);
      const now = this.#toolSets.get(toolKey(item))?.environment;
      if (now === undefined || now.checksum !== env.checksum) {
        const state = this.state();
        this.#publish(state);
        throw new AppError('ERR-006');
      }
      env = now;
    }
    const data = await this.#download(item);
    if (
      createHash('sha512').update(data).digest('hex') !== item.sha512 ||
      !verify(null, data, this.#key, Buffer.from(item.signature, 'base64')) ||
      (env !== undefined && createHash('sha256').update(data).digest('hex') !== env.checksum)
    ) {
      this.#log.info('skills.offers.rejected', { reason: 'signature' });
      throw new AppError('ERR-165');
    }
    if (env !== undefined) {
      // 作業環境の中身は .md・.txt・.json だけ（プログラムを入れない、D-63③）
      let entries: { path: string; data: Buffer }[] = [];
      try {
        entries = readZip(data, SKILL_LIMITS);
      } catch {
        entries = [];
      }
      const kindMismatch = env.kind === 'agent' ? entries.some((e) => e.path === 'preset.json') : false;
      if (entries.length === 0 || kindMismatch || entries.some((e) => !ALLOWED_FILE.test(e.path))) {
        this.#log.info('skills.offers.rejected', { reason: 'environment_files' });
        throw new AppError('ERR-161', { params: { reason: 'environment' } });
      }
      if (env.kind === 'preset') return this.#receivePreset(item, entries, offer.toolSet);
    }
    const items = this.#installZip(data, { name: item.name, displayName: item.displayName ?? null, description: item.description, source: 'operator', release: item.release });
    this.#log.info('skills.offers.received', { kind: offer.kind });
    const offers = this.state();
    this.#publish(offers);
    return { items, offers };
  }

  /**
   * SODATEAI で作った手順を入れる（D-63⑤）。入れるその時に一覧を読み直し、まだ返っていて版とチェックサムが同じものだけを受け取る。
   * 受け取った zip の SHA-256 が一覧のチェックサムと合わなければ入れない（ERR-165）。中身は SKILL.md だけ
   */
  async #receiveMade(id: string): Promise<{ items: InstalledSkill[]; offers: SkillOffersState }> {
    const offer = this.#offers().find((o) => o.id === id);
    const before = this.#made.find((m) => `${MADE_PREFIX}${m.id}` === id);
    if (!offer || !before) throw new AppError('ERR-006');
    // 押した時に読み直す。つながらなければその理由（ERR-121 など）をそのまま返す
    this.#made = ((await this.#services.agentSkills('sodateai'))?.items ?? []).filter((m) => m.permissions.length > 0);
    const made = this.#made.find((m) => m.id === before.id);
    // 本人に示した名前・版・権限・チェックサムのままのものだけを入れる（権限は zip に入らないので別に照らす）
    if (
      !made ||
      made.checksum !== before.checksum ||
      made.name !== before.name ||
      made.skillVersion !== before.skillVersion ||
      made.permissions.join(',') !== before.permissions.join(',')
    ) {
      this.#publish(this.state());
      throw new AppError('ERR-006');
    }
    const data = await this.#services.agentSkillFile('sodateai', made.id, SKILL_LIMITS.totalBytes);
    if (createHash('sha256').update(data).digest('hex') !== made.checksum) {
      this.#log.info('skills.offers.rejected', { reason: 'checksum' });
      throw new AppError('ERR-165');
    }
    let entries: { path: string; data: Buffer }[] = [];
    try {
      entries = readZip(data, SKILL_LIMITS);
    } catch {
      entries = [];
    }
    if (entries.length !== 1 || entries[0]!.path !== 'SKILL.md') {
      this.#log.info('skills.offers.rejected', { reason: 'made_files' });
      throw new AppError('ERR-161', { params: { reason: 'no_skill' } });
    }
    // 待っている間に本人が別の入手元で同じ名前を入れていたら、上書きしない
    if (this.#store.listSkillRows(made.name).some((r) => r.source !== 'made')) throw new AppError('ERR-006');
    const items = this.#installZip(data, { name: made.name, displayName: null, description: made.description, source: 'made', release: releaseOf(made) });
    this.#log.info('skills.offers.received', { kind: offer.kind, from: 'made' });
    const offers = this.state();
    this.#publish(offers);
    return { items, offers };
  }

  /** zip（Skills 1つ）を Skills の置き場に入れる。名前が違えば入れない */
  #installZip(data: Buffer, meta: { name: string; displayName: string | null; description: string; source: SkillSource; release: string }): InstalledSkill[] {
    const folder = mkdtempSync(join(tmpdir(), 'shishoai-offer-'));
    try {
      const file = join(folder, `${meta.name}.zip`);
      writeFileSync(file, data);
      const pack = readPack(file);
      const skill = pack.skills[0];
      if (pack.skills.length !== 1 || !skill || skill.name !== meta.name) throw new AppError('ERR-161', { params: { reason: 'no_skill' } });
      return this.#skills.installFiles(
        [{ name: meta.name, displayName: meta.displayName ?? skill.displayName, description: meta.description || skill.description, files: skill.files }],
        this.#providers(meta.name),
        meta.source,
        meta.release,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  /** 本人が書き出した Agent Skills の一覧（D-63⑤）。閉じている・読めない・つないでいないときは空（ほかは止めない、D-63⑥） */
  async #readMade(): Promise<DesktopAgentSkill[]> {
    try {
      const list = await this.#services.agentSkills('sodateai');
      return (list?.items ?? []).filter((m) => m.permissions.length > 0);
    } catch (error) {
      this.#log.info('skills.offers.made_failed', { code: AppError.from(error).code });
      return [];
    }
  }

  /** ひな形を入れる：preset.json だけを読み、目的の一覧に足す（D-63②）。権限モードとモデル名は持たない */
  #receivePreset(item: SkillCatalogItem, entries: { path: string; data: Buffer }[], toolSet: string | null): { items: InstalledSkill[]; offers: SkillOffersState } {
    const preset = entries.length === 1 && entries[0]!.path === 'preset.json' ? readPreset(entries[0]!.data) : null;
    if (preset === null) {
      this.#log.info('skills.offers.rejected', { reason: 'preset_format' });
      throw new AppError('ERR-161', { params: { reason: 'environment' } });
    }
    this.#store.saveServicePreset({ name: item.name, service: 'sodateai', toolSet, release: item.release, contentHash: item.sha512, preset });
    this.#log.info('skills.offers.received', { kind: 'preset' });
    const offers = this.state();
    this.#publish(offers);
    return { items: this.#skills.list(), offers };
  }

  /** 目録と入れた記録を比べる */
  #offers(): SkillOffer[] {
    const offers: SkillOffer[] = [];
    const presets = new Map(this.#store.listServicePresets().map((p) => [p.catalogName, p.release]));
    for (const item of this.#catalog) {
      const earned = this.#toolSets.get(toolKey(item));
      const env = earned?.environment;
      let kind: SkillOffer['kind'];
      if (env?.kind === 'preset') {
        const release = presets.get(item.name);
        if (release === item.release) continue;
        kind = release === undefined ? 'new' : 'update';
      } else {
        const rows = this.#store.listSkillRows(item.name);
        if (rows.length === 0) kind = 'new';
        else if (rows.some((r) => r.source !== 'operator')) continue;
        else if (rows.every((r) => r.release === item.release)) continue;
        else kind = 'update';
      }
      offers.push({
        id: item.id,
        name: item.name,
        displayName: item.displayName ?? null,
        description: item.description,
        audience: item.audience,
        service: item.service ?? null,
        toolSet: earned?.name ?? null,
        release: item.release,
        kind,
        environment: env ? { kind: env.kind, permissions: [...env.permissions] } : null,
        made: null,
      });
    }
    // SODATEAI で作った手順（D-63⑤）。本人が別の入手元で入れた同じ名前のものがあれば出さない
    for (const made of this.#made) {
      const rows = this.#store.listSkillRows(made.name);
      let kind: SkillOffer['kind'];
      if (rows.length === 0) kind = 'new';
      else if (rows.some((r) => r.source !== 'made')) continue;
      else if (rows.every((r) => r.release === releaseOf(made))) continue;
      else kind = 'update';
      offers.push({
        id: `${MADE_PREFIX}${made.id}`,
        name: made.name,
        displayName: null,
        description: made.description,
        audience: 'sodateai',
        service: 'sodateai',
        toolSet: null,
        release: releaseOf(made),
        kind,
        environment: null,
        made: { skillVersion: made.skillVersion, permissions: [...made.permissions] },
      });
    }
    return offers;
  }

  /** 入れる先：もう入っている AI と、PC で見つかっている AI */
  #providers(name: string): ProviderId[] {
    const already = this.#store.listSkillRows(name).map((r) => r.provider);
    const detected = this.#skills.targets().filter((t) => t.detected).map((t) => t.provider);
    return [...new Set([...already, ...detected])];
  }

  /**
   * 配る相手に当たるもの。権限の判定なので画面用の写しは使わない（初回体験の改善指示書 H1）。
   * 契約が分からないサービス（つながらない・形が違う）の有料向けは出さず、次の読み直しで出す（置き場も同じく確かめる、D-57③）
   */
  async #audiences(): Promise<{ audiences: SkillAudience[]; unknown: boolean }> {
    const audiences: SkillAudience[] = ['all'];
    const results = await Promise.allSettled(SERVICE_IDS.map((id) => this.#services.status(id)));
    let unknown = false;
    results.forEach((r, i) => {
      if (r.status === 'rejected') unknown = true;
      else if (r.value?.planStatus === 'paid') audiences.push(SERVICE_IDS[i]!);
    });
    return { audiences, unknown };
  }

  /** 止めるとき・ログアウトのとき、読み直しの予約を外す */
  #cancelRetry(): void {
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
  }

  close(): void {
    this.#cancelRetry();
  }

  /** 目録に道具の組の印があるサービスだけ、道具の組を聞く。読めないサービスの印のものは出さない（D-55③） */
  async #earnedToolSets(catalog: readonly SkillCatalogItem[]): Promise<Map<string, Earned>> {
    const earned = new Map<string, Earned>();
    const services = new Set(catalog.flatMap((item) => (item.toolSetPackage !== undefined && item.audience !== 'all' ? [item.audience] : [])));
    for (const id of services) {
      const sets = await this.#services.toolSets(id).catch((error: unknown) => {
        this.#log.info('skills.offers.tool_sets_failed', { service: id, code: AppError.from(error).code });
        return null;
      });
      for (const set of sets?.toolSets ?? []) {
        for (const pkg of set.skillPackageIds) {
          const key = `${id}:${pkg}`;
          if (!earned.has(key)) earned.set(key, { name: set.name });
        }
        // 作業環境は権限を1つ以上宣言したものだけ（D88 (2)）。Skills と同じ ID で返っても、作業環境として確かめる側に倒す
        for (const environment of set.environments ?? []) {
          const key = `${id}:${environment.packageId}`;
          if (environment.permissions.length > 0 && earned.get(key)?.environment === undefined) earned.set(key, { name: set.name, environment });
        }
      }
    }
    return earned;
  }

  async #getCatalog(audiences: readonly SkillAudience[]): Promise<unknown> {
    const url = new URL(SKILLS_DIST.catalogPath, this.#origin);
    url.searchParams.set('audiences', audiences.join(','));
    const text = await this.#authorized(url.href, (response) => readText(response, CATALOG_MAX));
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError('ERR-164');
    }
  }

  async #download(item: SkillCatalogItem): Promise<Buffer> {
    return this.#authorized(item.url, (response) => readBytes(response, SKILL_LIMITS.totalBytes));
  }

  /** ログイン中の鍵（置き場を対象にしたもの）を付けて取る。断られたら鍵を取り直して1回だけやり直す */
  async #authorized<T>(url: string, read: (response: Response) => Promise<T | null>): Promise<T> {
    const target = { origin: this.#origin };
    for (let attempt = 0; ; attempt++) {
      const token = await this.#account.accessToken(target);
      let response: Response;
      try {
        response = await request(url, { authorization: `Bearer ${token}` });
      } catch {
        throw new AppError('ERR-164');
      }
      if (response.status === 401) {
        await response.body?.cancel();
        this.#account.forget(target);
        if (attempt === 0) continue;
        throw new AppError('ERR-120');
      }
      const value = await read(response);
      if (value === null) throw new AppError('ERR-164');
      return value;
    }
  }
}

interface Earned {
  /** 道具の組の名前 */
  name: string;
  environment?: DesktopEnvironment;
}

/** SODATEAI で作った手順の知らせの ID の頭（目録の ID とぶつけない） */
const MADE_PREFIX = 'made:';

/** SODATEAI で作った手順の版（入れた記録の release） */
const releaseOf = (made: DesktopAgentSkill): string => `v${made.skillVersion}`;

/** 作業環境の包みに入れてよいファイル（D-63③） */
const ALLOWED_FILE = /\.(md|txt|json)$/i;

/** 道具の組の印の引き当て。印の無いものは空文字（どれにも当たらない） */
function toolKey(item: SkillCatalogItem): string {
  return item.toolSetPackage === undefined ? '' : `${item.audience}:${item.toolSetPackage}`;
}
