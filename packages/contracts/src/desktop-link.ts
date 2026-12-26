/**
 * デスクトップ連携の約束（要件定義書 v1.25 の 3.1.5.1、D-51）。
 * SODATEAI・TSUGIMO は同じ約束を満たし、SHISHOAI の中でサービスごとに違うのは「サービスの定義」（SERVICE_DEFINITIONS）だけにする。
 * ログイン・利用状態・今日・AI に渡す鍵・画面の橋渡し・Skills の判定・計測は、この定義を受け取る共通の部品1つで扱う。
 * サービスを足すときは SERVICE_IDS と SERVICE_DEFINITIONS に1つずつ足す（足し忘れは型エラー）。
 */
import { s, type FieldIssue, type Infer } from './schema.ts';

/** サービス（CD-017） */
export const SERVICE_IDS = ['sodateai', 'tsugimo'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

/** 流入元（CD-026、約束8） */
export const ENTRY_SOURCES = ['shishoai', 'desktop-sodateai', 'desktop-tsugimo', 'web'] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

/**
 * RE:IT アカウント（REITAccount v0.5、D-33）。AI Runtime が持つログインの相手。
 * 場所と登録名は暫定（account.reit-platform.com は D-4 の暫定の名前）。開発と試験のときだけ宛先を替える。
 */
export const ACCOUNT = {
  origin: 'https://account.reit-platform.com',
  /** 認証サービスに登録する SHISHOAI の名前（仮） */
  clientId: 'shishoai-desktop',
  /** 戻り先は 127.0.0.1 の空きポートのこの道（RFC 8252 7.3、API-SVC-01）。RE:IT アカウントはデスクトップアプリとしてポート違いを受ける（REITAccount D-10） */
  callbackPath: '/callback',
} as const;

/** 確認コードで送る端末名の長さの上限（RE:IT アカウントの決まり、REITAccount FR-5） */
export const DEVICE_NAME_MAX = 60;

/**
 * AI に渡す鍵の置き場（約束4、FR-54、SR-19）。利用者のホームの下の `.reit/credentials/<サービス>.json`（本人だけが読める）。
 * SODATEAI・TSUGIMO の Skills はここを読み、使う鍵が切れたら自分で取り直す。作業フォルダには置かない（仮置き、OQ-48）
 */
export const AI_KEY_DIR = ['.reit', 'credentials'] as const;

/** 画面のログインから戻る場所の形（約束1）。`shishoai://<サービス>/callback` */
export const CALLBACK_SCHEME = 'shishoai:';
const CALLBACK_PATH = '/callback';

export interface ServiceDefinition {
  readonly id: ServiceId;
  /** 画面に出す名前（ウィンドウの題名・見出し・MSG の {サービス名}） */
  readonly name: string;
  /** 作業空間で開いてよいただ1つのオリジン（約束5・6） */
  readonly origin: string;
  /** 画面のログインの戻り先（約束1） */
  readonly callback: `shishoai://${ServiceId}/callback`;
  /** 専用モードの流入元（約束8） */
  readonly source: EntrySource;
  /** サービスの API の場所（オリジンからの道） */
  readonly paths: {
    readonly exchange: string;
    readonly status: string;
    readonly today: string;
    /** 約束1：ブラウザでのログインから戻ったとき、殻が code と state を付けて開くサービスの画面（仮置き、OQ-48） */
    readonly callbackPage: string;
    /** FR-20：契約の画面（既定のブラウザで開く。中は各サービスの Stripe Checkout）。仮置き、OQ-48 */
    readonly checkout: string;
    /** FR-19：体験で作った成果物を見る・書き出す画面（作業空間で開く）。仮置き、OQ-48 */
    readonly results: string;
    /** 約束7：道具の組（D-55）。道具の組を持つサービスだけ（SODATEAI は API-DSK-05） */
    readonly toolSets?: string;
    /** 約束10：経験の記録の受け口（FR-29・FR-48、D-56）。SODATEAI だけ。仮置き（OQ-50） */
    readonly experiences?: string;
    /** 約束11：振り返りの回答の受け口（FR-31、D-56）。SODATEAI だけ（TSUGIMO は開けるまで使わない） */
    readonly reflections?: string;
    /**
     * 計画 C の第1段：「つなぐ」のあと、作業空間でそのまま画面のログインを始める道（画面が PKCE を作る、D-66 案）。
     * ログイン済みなら画面はそのまま続きへ進む。無いサービスは、画面の「ログイン」を本人が押す
     */
    readonly loginPage?: string;
    /** 本人が書き出した Agent Skills の一覧（D-63⑤、SODATEAI API-DSK-08）。受け取りは `<この場所>/<ID>/download`（API-DSK-09）。SODATEAI だけ */
    readonly agentSkills?: string;
    /** 一緒に直す下書き（FR-62、SODATEAI API-COD-01〜04）。1件は `<この場所>/<ID>`。横の窓を出すサービスだけ */
    readonly coDrafts?: string;
    /** 作っている途中のクエスト1つの様子（SODATEAI API-DSK-11、D-74）。`<この場所>/<クエストの ID>` */
    readonly quests?: string;
    /** 持っているものの一覧（SODATEAI API-WS-01）。横の窓の AI が材料を探すときに読む */
    readonly workshop?: string;
    /** スキルの星図（SODATEAI API-GRW-01）。横の窓の AI が材料を探すときに読む */
    readonly starMap?: string;
  };
  /**
   * 利用状態（`{ status: {...} }` の status の中）で「有料契約か」を表す前の版の名前（約束2）。
   * 共通の名前 status.paid（連携契約 v0.5 約束2、SODATEAI D109）を先に読み、無いときだけこちらを読む
   */
  readonly paidField: string;
  /**
   * 約束2：サービスの plan の値を、SHISHOAI が見せ分ける契約の種類に読み替える（H-R03、提供側の形は変えない）。
   * free＝無料、free_done＝無料の体験を終えた、paid＝有料、payment＝支払いの確かめ中、canceled＝解約済み。ここに無い値は「確かめられない」にする
   */
  readonly plans: Readonly<Record<string, PlanKind>>;
  /** plan が null のときの意味（TSUGIMO は事業者にまだ入っていない）。無いサービスでは「確かめられない」 */
  readonly noPlan?: 'no_tenant';
  /** 有料のプランなのに paid が false のときの意味（SODATEAI は支払いの確かめ中、TSUGIMO は事業者の停止・削除中） */
  readonly paidButOff: 'payment_issue' | 'suspended';
  /**
   * 約束3：今日の要約に「今日の分を作ったか」（generated）を必ず付けるサービスか（H-R02。TSUGIMO の API-DSK-02）。
   * true のサービスで generated が無く 0 件なら、片づいたとは言わず「確かめられない」1枚にする
   */
  readonly todayGenerated: boolean;
  /** 約束がサービス側で用意済みか。false は仮置き（TSUGIMO は OQ-48・OQ-API-07） */
  readonly settled: boolean;
  /**
   * 約束4（D-58②③）：確認コード方式でそのサービスの鍵を取るときの決まり。
   * clientId はそのサービスの AI の登録名、aiScopes は AI に渡す鍵の範囲（Skills の範囲）、appScopes は SHISHOAI 本体の接続の範囲
   */
  readonly link: { readonly clientId: string; readonly aiScopes: readonly string[]; readonly appScopes: readonly string[] };
  /**
   * 作業空間の画面に橋渡し（window.shishoaiWorkspace、FR-33）を渡すか。渡すのは、版・サービス名・PC の AI に依頼の ID を渡す・
   * AI とサービスをつなぐ画面を開く、の4つだけ（SODATEAI 要件 v2.18 D86 (1)）。サービスの側が使う用意のあるものだけ true
   */
  readonly workspaceBridge: boolean;
  /** 作業空間の横に「AI と話す」窓を出し、その会話に決まった道具を渡すか（FR-61・FR-62、D-71）。TSUGIMO は決めるまで出さない（OQ-54） */
  readonly sidePanel: boolean;
}

const API_DSK = { exchange: '/api/v1/auth/desktop/exchange', status: '/api/v1/desktop/status', today: '/api/v1/desktop/today', callbackPage: '/desktop/callback', checkout: '/desktop/checkout', results: '/desktop/results' } as const;

/** サービスの定義。差はここだけに書く */
export const SERVICE_DEFINITIONS: { readonly [K in ServiceId]: ServiceDefinition & { readonly id: K } } = {
  sodateai: {
    id: 'sodateai',
    name: 'SODATEAI',
    origin: 'https://sodateai.reit-platform.com',
    callback: 'shishoai://sodateai/callback',
    source: 'desktop-sodateai',
    paths: { ...API_DSK, loginPage: '/start?login=desktop', toolSets: '/api/v1/desktop/tool-sets', experiences: '/api/v1/desktop/experiences', reflections: '/api/v1/desktop/reflections', agentSkills: '/api/v1/desktop/agent-skills', coDrafts: '/api/v1/co-drafts', quests: '/api/v1/desktop/quests', workshop: '/api/v1/workshop', starMap: '/api/v1/star-map' },
    paidField: 'growthActive',
    // API-DSK-04 の plan は free か growth。解約が終わると free に戻る（D99）。支払いの確かめ中・止めた間は growth のまま paid が false
    plans: { free: 'free', growth: 'paid' },
    paidButOff: 'payment_issue',
    // SODATEAI の今日（API-DSK-03）は毎朝作らないので generated を返さない。0 件は 0 件
    todayGenerated: false,
    settled: true,
    link: { clientId: 'sodateai-ai', aiScopes: ['read', 'write', 'job', 'assess'], appScopes: ['read', 'write'] },
    workspaceBridge: true,
    sidePanel: true,
  },
  tsugimo: {
    id: 'tsugimo',
    name: 'TSUGIMO',
    // 仮置き（D-51③、OQ-48）：作り直し後の TSUGIMO が SODATEAI と同じ道で約束を満たす
    origin: 'https://tsugimo.reit-platform.com',
    callback: 'shishoai://tsugimo/callback',
    source: 'desktop-tsugimo',
    // 画面のログインの入口は TSUGIMO の /desktop/login（H-R01。開くとそのまま許可画面へ、ログイン済みならホームへ）
    paths: { ...API_DSK, loginPage: '/desktop/login' },
    paidField: 'paid',
    // API-DSK-03 の plan は契約の状態（TSUGIMO CD）。past_due は猶予中だけ paid が true。停止・削除中の事業者は active でも paid が false
    plans: { free: 'free', free_done: 'free_done', active: 'paid', past_due: 'payment', unpaid: 'payment', canceled: 'canceled' },
    noPlan: 'no_tenant',
    paidButOff: 'suspended',
    todayGenerated: true,
    settled: false,
    // 仮置き（D-58⑥、OQ-48）：TSUGIMO の AI の登録名と範囲は SODATEAI と同じ形にしておく
    // TSUGIMO の Skills が使う範囲（TSUGIMO の tsugimo setup と同じ。agent は中継の端末だけなので渡さない）。初回体験の改善指示書 H1
    link: { clientId: 'tsugimo-ai', aiScopes: ['read', 'write', 'job', 'approve', 'customers:read', 'customers:write'], appScopes: ['read', 'write'] },
    // TSUGIMO の画面はまだ橋渡しを使わない（使うときに TSUGIMO の決定と一緒に開ける）
    workspaceBridge: false,
    sidePanel: false,
  },
};

/**
 * 約束10：SODATEAI に送る経験の記録（SODATEAI 要件 v2.14 D68 の形。OQ-50 は SHISHOAI 要件の次の版で閉じる）。送るのはこの項目だけ。
 * ファイルの本文・作業フォルダの中身・プロジェクト名・会話の題名・顧客の個人情報は送らない（FR-29、AT-046）
 */
export interface DesktopExperience {
  /** 同じ記録は1件（SODATEAI が重複を捨てる）。週と会話から決まる */
  eventId: string;
  sentAt: string;
  before: string;
  after: string;
  reason: string;
  /** 作業の種類（任意、1〜60字）。送らないと SODATEAI は「（日付）に直したもの」と出す。題名やプロジェクト名は入れない */
  workType?: string;
}

/** 約束11で送る振り返りの回答（SODATEAI D68 の形）。問いの ID と選んだ答えだけ。自由記述は無い */
export interface DesktopReflection {
  /** 同じ回答は1件。月から決まる */
  eventId: string;
  answeredAt: string;
  trigger: 'trial_completed' | 'monthly';
  answers: { questionId: 'applied_skill' | 'link_value'; answer: 'yes' | 'partly' | 'no' }[];
}

const DAY = /^\d{4}-\d\d-\d\d$/;

/** 約束3：今日の要約（API-DSK-03 の形）。url は約束6で確かめる */
export const desktopToday = s.object({
  count: s.int({ min: 0, max: 10_000 }),
  items: s.array(
    s.object({
      title: s.string({ min: 1, max: 200 }),
      dueOn: s.optional(s.string({ pattern: DAY })),
      url: s.string({ min: 1, max: 2000 }),
    }),
    { max: 50 },
  ),
  /** 今日の分を作ったか（TSUGIMO の API-DSK-02。朝の作成の前の 0 件と、片づいた 0 件を見分ける）。無ければ作った扱い */
  generated: s.optional(s.bool()),
});
export type DesktopToday = Infer<typeof desktopToday>;

const PACKAGE_ID = /^[A-Za-z0-9_-]+$/;

export const ENVIRONMENT_KINDS = ['agent', 'preset'] as const;
export const ENVIRONMENT_PERMISSIONS = ['read', 'write', 'command'] as const;
const environment = s.object({
  packageId: s.string({ min: 1, max: 64, pattern: PACKAGE_ID }),
  name: s.string({ min: 1, max: 200 }),
  kind: s.oneOf(ENVIRONMENT_KINDS),
  permissions: s.array(s.oneOf(ENVIRONMENT_PERMISSIONS), { max: 3 }),
  checksum: s.string({ pattern: /^[0-9a-f]{64}$/ }),
});
export type DesktopEnvironment = Infer<typeof environment>;

/** 約束7：道具の組（API-DSK-05 の形、D-55）。名前・版・配る Skills の ID だけ。中身や習熟の段は受け取らない */
export const desktopToolSets = s.object({
  toolSets: s.array(
    s.object({
      id: s.string({ min: 1, max: 64 }),
      code: s.string({ min: 1, max: 64 }),
      version: s.int({ min: 1, max: 1_000_000 }),
      name: s.string({ min: 1, max: 200 }),
      skillPackageIds: s.array(s.string({ min: 1, max: 64, pattern: PACKAGE_ID }), { max: 50 }),
      /**
       * 作業環境（SODATEAI D88・D92、D-63）：専門の AI（agent）とプロジェクトのひな形（preset）。
       * 本体は配布の置き場の目録の道具の組の印（packageId）から受け取り、checksum（zip の SHA-256）を照らす。
       */
      environments: s.optional(s.array(environment, { max: 20 })),
    }),
    { max: 100 },
  ),
});
export type DesktopToolSets = Infer<typeof desktopToolSets>;

/** SODATEAI の Agent Skills の ID（ULID） */
const AGENT_SKILL_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * 本人が SODATEAI で書き出した Agent Skills の一覧（D-63⑤、SODATEAI API-DSK-08 の形）。名前・説明・版・使う権限・チェックサムだけ。
 * 本文は受け取るとき（API-DSK-09 の zip、SKILL.md だけ）に、checksum（zip の SHA-256）を照らす
 */
const desktopAgentSkill = s.object({
  id: s.string({ pattern: AGENT_SKILL_ID }),
  name: s.string({ min: 1, max: 64, pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ }),
  // SODATEAI は 200 字（コードポイント）まで。UTF-16 では 400 まで伸びうる
  description: s.string({ min: 1, max: 400 }),
  skillVersion: s.int({ min: 1, max: 1_000_000 }),
  permissions: s.array(s.oneOf(ENVIRONMENT_PERMISSIONS), { max: 3 }),
  checksum: s.string({ pattern: /^[0-9a-f]{64}$/ }),
});
export const desktopAgentSkills = s.object({ items: s.array(desktopAgentSkill, { max: 1000 }) });
export type DesktopAgentSkills = Infer<typeof desktopAgentSkills>;
export type DesktopAgentSkill = DesktopAgentSkills['items'][number];

/**
 * 約束2：体験の状態（FR-18、SODATEAI API-DSK-04 の trial の形。中身と判定は各サービス、D-27。SHISHOAI は表示するだけ）。
 * 文言はサービスから受け取らず、SHISHOAI の文言ファイルで出す（AT-078 で本物と突き合わせた）
 */
const trialState = s.object({
  /** 無料ではじめられる残りの数。数えないとき（有料のときなど）は null */
  questsLeft: s.optional(s.int({ min: 0, max: 1000 })),
  /** 体験で成果が出たか */
  hasResult: s.bool(),
  /** 体験の目標を作ったか（TSUGIMO の API-DSK-03 だけが返す。返さないサービスでは無い） */
  goalCreated: s.optional(s.bool()),
});

/** サービスの plan の値の種類（ServiceDefinition.plans） */
export type PlanKind = 'free' | 'free_done' | 'paid' | 'payment' | 'canceled';

/**
 * 契約の状態（H-R03、CD-018 の細目）。SHISHOAI が帯の出し分けに使う。判定はサービスのもの（D-27）で、ここは読み替えだけ。
 * not_started＝無料で始める前、free＝無料の体験中、free_result＝無料で成果が出た、paid＝有料、payment_issue＝支払いの確かめ中、
 * canceled＝解約済み、suspended＝事業者が止まっている、no_tenant＝事業者にまだ入っていない、unknown＝知らない値・食い違い
 */
export const CONTRACT_STATES = ['not_started', 'free', 'free_result', 'paid', 'payment_issue', 'canceled', 'suspended', 'no_tenant', 'unknown'] as const;
export type ContractState = (typeof CONTRACT_STATES)[number];

/** plan・paid・始めたか・体験の状態から契約の状態を決める。有料と言えるのは、有料の種類のプランで paid が true のときだけ */
export function contractOf(
  def: Pick<ServiceDefinition, 'plans' | 'noPlan' | 'paidButOff'>,
  plan: string | null,
  paid: boolean,
  started: boolean | undefined,
  trial: { hasResult: boolean } | undefined,
): ContractState {
  const kind = plan === null ? undefined : Object.hasOwn(def.plans, plan) ? def.plans[plan] : undefined;
  if (plan === null && def.noPlan) return paid ? 'unknown' : def.noPlan;
  if (!kind) return 'unknown';
  // 猶予中（支払いの確かめ中でも使える間）は有料
  if (paid) return kind === 'paid' || kind === 'payment' ? 'paid' : 'unknown';
  if (kind === 'paid') return def.paidButOff;
  if (kind === 'payment') return 'payment_issue';
  if (kind === 'canceled') return 'canceled';
  if (kind === 'free_done' || trial?.hasResult) return 'free_result';
  return started ? 'free' : 'not_started';
}

/** 約束2：利用状態を、サービスごとの項目の名前の差を除いて読んだもの */
export interface ServiceStatus {
  service: ServiceId;
  /** 有料契約か（作業セット FR-28・Skills の配布 FR-57・家の外からの中継の判定に使う） */
  paid: boolean;
  /** そのサービスを始めたか。返さないサービスでは undefined */
  started?: boolean;
  trial?: Infer<typeof trialState>;
  /** 契約の状態（H-R03）。plan と paid から読み替えたもの */
  contract: ContractState;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; issues: FieldIssue[] };

/** 開発と試験だけで替えてよい宛先：https か、127.0.0.1 の http */
function checkOrigin(origin: string): string {
  const url = new URL(origin);
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.origin !== origin.replace(/\/$/, '')) {
    throw new Error(`サービスの宛先にできない形です: ${origin}`);
  }
  return url.origin;
}

/**
 * サービスの定義をまとめて引く入口。URL・戻り先・応答の確かめはすべてここを通す。
 * origins は開発と試験のときだけ渡す（偽のサーバの宛先）。配布したアプリでは渡さない。
 */
export class ServiceRegistry {
  readonly #defs: ReadonlyMap<ServiceId, ServiceDefinition>;
  readonly #open: ReadonlySet<ServiceId>;

  /**
   * open は開いているサービス（D-53）。閉じたサービスは all()・ofUrl() に出ず、問い合わせも画面も作らない。
   * 省くとすべて開いている（開発と試験）。
   */
  constructor(origins: Partial<Record<ServiceId, string>> = {}, open: readonly ServiceId[] = SERVICE_IDS) {
    this.#open = new Set(SERVICE_IDS.filter((id) => open.includes(id)));
    this.#defs = new Map(
      SERVICE_IDS.map((id) => {
        const base = SERVICE_DEFINITIONS[id];
        const origin = origins[id];
        return [id, origin === undefined ? base : { ...base, origin: checkOrigin(origin) }];
      }),
    );
  }

  get(id: ServiceId): ServiceDefinition {
    return this.#defs.get(id)!;
  }

  /** 開いているサービスの定義（D-53） */
  all(): ServiceDefinition[] {
    return this.openIds().map((id) => this.get(id));
  }

  /** 開いているサービス。SERVICE_IDS の順 */
  openIds(): ServiceId[] {
    return SERVICE_IDS.filter((id) => this.#open.has(id));
  }

  isOpen(id: ServiceId): boolean {
    return this.#open.has(id);
  }

  /** API の場所。そのサービスに無い口（道具の組の無いサービスの toolSets）は、呼ぶ前に hasPath で確かめる */
  endpoint(id: ServiceId, key: keyof ServiceDefinition['paths']): string {
    const def = this.get(id);
    const path = def.paths[key];
    if (path === undefined) throw new Error(`${def.name} には ${key} の口がありません`);
    return def.origin + path;
  }

  /** そのサービスにその口があるか（約束7の道具の組は SODATEAI だけ） */
  hasPath(id: ServiceId, key: keyof ServiceDefinition['paths']): boolean {
    return this.get(id).paths[key] !== undefined;
  }

  /**
   * 約束5・6：作業空間で開いてよい URL なら、そのサービスを返す。
   * オリジンがぴったり同じときだけ（名前の付け足し・別のポート・名前とパスワード入り・http は断る）。
   */
  ofUrl(url: string): ServiceDefinition | undefined {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    if (parsed.username || parsed.password) return undefined;
    return this.all().find((def) => def.origin === parsed.origin);
  }

  /** 約束1：画面のログインの戻り先なら、そのサービスと受け取った値を返す */
  ofCallback(url: string): { service: ServiceDefinition; params: URLSearchParams } | undefined {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    if (parsed.protocol !== CALLBACK_SCHEME || parsed.pathname !== CALLBACK_PATH || parsed.username || parsed.password || parsed.port) return undefined;
    const service = this.all().find((def) => def.callback === `${CALLBACK_SCHEME}//${parsed.hostname}${CALLBACK_PATH}`);
    return service && { service, params: parsed.searchParams };
  }

  /**
   * 約束5・6：サービスの画面が移ろうとした・開こうとした場所の扱い。
   * - stay：同じサービスのオリジン。作業空間の中で開く
   * - switch：もう一方のサービス。その作業空間へ移って開く（FR-16）
   * - browser：ほかの https（契約の画面など）。既定のブラウザで開く（FR-20）
   * - block：それ以外（http・file・javascript など）。開かない
   */
  navigation(from: ServiceId, url: string): { kind: 'stay' | 'switch'; service: ServiceId } | { kind: 'browser' | 'block' } {
    const target = this.ofUrl(url);
    if (target) return { kind: target.id === from ? 'stay' : 'switch', service: target.id };
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? { kind: 'browser' } : { kind: 'block' };
    } catch {
      return { kind: 'block' };
    }
  }

  /** 約束1：戻りを受けたら、そのサービスの画面で開く場所（code・state だけを渡す） */
  callbackTarget(url: string): { service: ServiceId; url: string } | undefined {
    const hit = this.ofCallback(url);
    if (!hit) return undefined;
    const pass = new URLSearchParams();
    for (const key of ['code', 'state', 'error']) {
      const value = hit.params.get(key);
      if (value !== null && value.length <= 2000) pass.set(key, value);
    }
    if (!pass.has('state')) return undefined;
    return { service: hit.service.id, url: `${hit.service.origin}${hit.service.paths.callbackPage}?${pass.toString()}` };
  }

  /** 約束3：今日の要約を読む。そのサービスのオリジンでない url の項目は捨てる（約束6） */
  parseToday(id: ServiceId, raw: unknown): Parsed<DesktopToday> {
    const issues: FieldIssue[] = [];
    const value = desktopToday.parse(raw, '', issues);
    if (issues.length > 0) return { ok: false, issues };
    const items = value.items.filter((item) => this.ofUrl(item.url)?.id === id);
    return { ok: true, value: { count: value.count, items, ...(value.generated === undefined ? {} : { generated: value.generated }) } };
  }

  /** 約束7：道具の組を読む（D-55） */
  parseToolSets(raw: unknown): Parsed<DesktopToolSets> {
    const issues: FieldIssue[] = [];
    const value = desktopToolSets.parse(raw, '', issues);
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value };
  }

  /** 本人が書き出した Agent Skills の一覧を読む（D-63⑤）。形の違う項目はその1件だけ捨て、一覧の形が違えば失敗にする */
  parseAgentSkills(raw: unknown): Parsed<DesktopAgentSkills> {
    const list = (raw as { items?: unknown } | null)?.items;
    if (raw === null || typeof raw !== 'object' || !Array.isArray(list) || list.length > 1000) {
      return { ok: false, issues: [{ field: 'items', code: 'ERR-002' }] };
    }
    const items = list.flatMap((item, i) => {
      const issues: FieldIssue[] = [];
      const value = desktopAgentSkill.parse(item, `items[${i}]`, issues);
      return issues.length > 0 ? [] : [value];
    });
    return { ok: true, value: { items } };
  }

  /** 約束2：利用状態を読む。有料契約の項目の名前はサービスの定義から取る */
  parseStatus(id: ServiceId, raw: unknown): Parsed<ServiceStatus> {
    const def = this.get(id);
    const issues: FieldIssue[] = [];
    // 形：{ status: { paid, started, plan, trial } }（連携契約 v0.5 約束2、AT-078）。前の版の名前（growthActive など）は paid が無いときだけ読む
    const body = s
      .object({
        status: s.object({
          paid: s.optional(s.bool()),
          [def.paidField]: s.optional(s.bool()),
          plan: s.optional(s.string({ max: 200 })),
          started: s.optional(s.bool()),
          trial: s.optional(trialState),
        }),
      })
      .parse(raw, '', issues) as { status?: Record<string, unknown> };
    if (issues.length > 0 || !body.status) return { ok: false, issues };
    const value = body.status;
    const paid = (value['paid'] ?? value[def.paidField]) as boolean | undefined;
    if (typeof paid !== 'boolean') return { ok: false, issues: [{ field: 'status.paid', code: 'ERR-001' }] };
    // plan が無い（項目ごと無い）応答は契約を確かめられない。null はサービスの定義の意味（noPlan）で読む
    const rawPlan = (raw as { status: Record<string, unknown> }).status['plan'];
    const plan = rawPlan === null ? null : typeof value['plan'] === 'string' ? (value['plan'] as string) : undefined;
    const started = value['started'] as boolean | undefined;
    const trial = value['trial'] as ServiceStatus['trial'];
    const status: ServiceStatus = {
      service: id,
      paid,
      contract: plan === undefined ? 'unknown' : contractOf(def, plan, paid, started, trial),
    };
    if (started !== undefined) status.started = started;
    if (trial !== undefined) status.trial = trial;
    return { ok: true, value: status };
  }
}

/**
 * Skills の配布の置き場（約束7、FR-17・FR-57、D-36、SR-21）。SODATEAI・TSUGIMO の公開 Skills と運営が配る Skills を、同じ目録（DM-22）で配る。
 * 場所と鍵は仮置き（OQ-44）：目録は api.reit-platform.com、ファイルは同じ場所。署名は Ed25519 で、公開鍵が決まるまでは空（空なら何も入れない）。
 * 開発と試験のときだけ、宛先と公開鍵を替える。
 */
export const SKILLS_DIST = {
  origin: 'https://api.reit-platform.com',
  catalogPath: '/v1/skills/catalog',
  /** 運営の署名の公開鍵（Ed25519、SPKI の DER を base64）。運営が鍵を作ったら入れる（D-54、docs/skills-distribution.md）。空のあいだは何も入れない */
  publicKey: 'MCowBQYDK2VwAyEAOkDQT7/QiYgntQ3Ho8HNlS4pA0ZfjMTT+GVxxxK1VLI=',
  /** 運営が Skills を載せる受け口（Cloudflare Access の内側、API-SKL-08、D-54） */
  adminOrigin: 'https://admin.reit-platform.com',
} as const;

/** 配る相手（DM-22）。all＝ログインした全員、サービス名＝そのサービスの有料契約の人 */
export const SKILL_AUDIENCES = ['all', ...SERVICE_IDS] as const;
/** サービスの Skills の ID（道具の組の印、D-55） */
export const SKILL_PACKAGE_ID = PACKAGE_ID;
/** 道具の組の印を付けられる配る相手（道具の組を持つサービス。D-55） */
export function hasToolSets(audience: (typeof SKILL_AUDIENCES)[number]): boolean {
  return audience !== 'all' && SERVICE_DEFINITIONS[audience].paths.toolSets !== undefined;
}
export type SkillAudience = (typeof SKILL_AUDIENCES)[number];

const HEX512 = /^[0-9a-f]{128}$/;
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** 目録（DM-22）の1件。取り下げたものは目録に載せない */
const catalogItem = s.object({
  id: s.string({ min: 1, max: 64, pattern: /^[A-Za-z0-9_-]+$/ }),
  name: s.string({ min: 1, max: 64, pattern: SKILL_NAME }),
  /** 版（運営が決める文字列。違えば更新） */
  release: s.string({ min: 1, max: 40 }),
  audience: s.oneOf(SKILL_AUDIENCES),
  /** どのサービスの公開 Skills か（FR-17）。運営だけのものは省く */
  service: s.optional(s.oneOf(SERVICE_IDS)),
  displayName: s.optional(s.string({ min: 1, max: 80 })),
  description: s.string({ max: 1024, blank: true }),
  /** zip の場所。目録と同じオリジンだけを受け付ける */
  url: s.string({ min: 1, max: 2000 }),
  sha512: s.string({ pattern: HEX512 }),
  /** zip の中身への Ed25519 の署名（base64） */
  signature: s.string({ min: 1, max: 200 }),
  /**
   * 道具の組の印（D-55）：サービスの Skills の ID（SODATEAI の API-DSK-05 の skillPackageIds）。
   * 印のあるものは、配る相手のサービスが「本人がいま使える」と返したときだけ届ける。
   */
  toolSetPackage: s.optional(s.string({ min: 1, max: 64, pattern: PACKAGE_ID })),
});
export type SkillCatalogItem = Infer<typeof catalogItem>;

/** 目録を読む。形が違う行・ほかの場所を指す行は捨てる（全部を捨てない） */
export function parseSkillCatalog(raw: unknown, origin: string): SkillCatalogItem[] {
  const list = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return [];
  const items: SkillCatalogItem[] = [];
  for (const entry of list.slice(0, 200)) {
    const issues: FieldIssue[] = [];
    const item = catalogItem.parse(entry, '', issues);
    if (issues.length > 0) continue;
    let url: URL;
    try {
      url = new URL(item.url, origin);
    } catch {
      continue;
    }
    if (url.origin !== origin || url.username || url.password) continue;
    // 道具の組の印は、道具の組を持つサービス向け（配る相手がそのサービス）のときだけ受け付ける
    if (item.toolSetPackage !== undefined && !hasToolSets(item.audience)) continue;
    items.push({ ...item, url: url.href });
  }
  return items;
}

/** 配布の置き場の宛先（開発と試験だけ替える） */
export function skillsDistOrigin(origin?: string): string {
  return origin === undefined ? SKILLS_DIST.origin : checkOrigin(origin);
}
