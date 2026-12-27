/** 保存の共通メソッド。SQL はこのファイルにだけ書く。 */
import { USAGE_MODES, type AiGrant, type Entry, type ServiceSnapshot, type PlanStatus, type UsageMode, type UsageSettings, type OwnEdit, type OwnEditCandidate, type Draft, type WeeklyReview } from '#contracts/dto';
import type { CompareMode, CompareStatus, CharacterId, VoiceLevel, InstalledSkill, SkillSource, Approval, ApprovalDetail, ApprovalKind, ApprovalStatus, AuthMethod, Effort, EffortChoice, EventPayloads, LoginStatus, NewEvent, Preset, Project, ProviderId, Risk, Settings, Thread, ThreadEvent, ThreadStatus, VersionStatus, WorkSetLink } from '#contracts/dto';
import type { PanelInfo, PanelService } from '#contracts/dto';
import type { ContractState } from '#contracts/desktop-link';
import type { FirstRun } from '#contracts/first-run';
import { AppError } from '#contracts/errors';
import type { DataSummary, ProjectListItem } from '#contracts/methods';
import { ulid } from '#core/ulid';
import type { ModelInfo } from '#providers/cli';
import type { Database, Row } from './database.ts';
import type { Change, Method } from './snapshot.ts';

/** 画面に出さない列を足した、Runtime の中だけの形 */
export interface ThreadRecord extends Thread {
  sessionId: string | null;
  autoAllowKinds: ApprovalKind[];
}

export interface AiConnectionRow {
  auth_method: AuthMethod;
  usage_limit_usd: number | null;
  cli_path: string | null;
  cli_version: string | null;
  version_status: VersionStatus;
  login_status: LoginStatus;
  plan_label: string | null;
  /** 資格情報ストアの中の名前。キーの本体は DB に持たない */
  api_key_ref: string | null;
  api_key_last4: string | null;
  checked_at: number | null;
}

export interface CatalogRow extends ModelInfo {
  efforts: Effort[];
  /** 前は一覧にあって、いまは無いものは false */
  available: boolean;
  firstSeenAt: number;
  fetchedAt: number;
}

/** 1回の依頼の前と後。turnNo の 0 は「元に戻す」 */
export interface Checkpoint {
  id: string;
  threadId: string;
  turnNo: number;
  folderPath: string;
  method: Method;
  ref: string;
  /** まだ終わっていなければ null */
  afterRef: string | null;
  changes: Change[] | null;
  createdAt: number;
}

export interface SkillRow {
  name: string;
  provider: ProviderId;
  folderPath: string;
  displayName: string | null;
  description: string;
  /** 入れた中身の印（SHA-256）。外で変わったかを見分ける */
  contentHash: string;
  source: SkillSource;
  /** 配布の版（運営の配布で入れたときだけ） */
  release: string | null;
  updatedAt: number;
}

export type ProjectPatch = Partial<Omit<Project, 'id' | 'presetId' | 'version'>>;

export interface TelemetryState {
  consent: boolean | null;
  anonDeviceId: string | null;
  firstChatAt: number | null;
  /** 消す依頼を送れなかった匿名端末 ID（次に送るときにやり直す） */
  deletePending: string | null;
  firstLaunchAt: number;
}

export interface CompareRunRow {
  id: string;
  projectId: string;
  prompt: string;
  mode: CompareMode;
  status: Exclude<CompareStatus, 'ready'>;
  adoptedThreadId: string | null;
  baseCommit: string | null;
  adoptedCommit: string | null;
  summary: string | null;
  version: number;
}

export interface NewThread {
  id: string;
  title: string;
  provider: ProviderId;
  model: string | null;
  reasoningEffort: EffortChoice;
  permissionMode: Thread['permissionMode'];
  workPath: string;
  branch: string | null;
  continuedFrom?: string;
  compareRunId?: string;
  panelService?: PanelService | null;
}

/** 横の窓の覚え（TBL-027） */
export type PanelRow = Omit<PanelInfo, 'state' | 'projectId'>;

const iso = (ms: unknown): string => new Date(ms as number).toISOString();

function toProject(r: Row): Project {
  return {
    id: r.id as string,
    name: r.name as string,
    folderPath: r.folder_path as string,
    defaultProvider: r.default_provider as ProviderId,
    defaultModel: r.default_model as string | null,
    reasoningEffort: r.reasoning_effort as EffortChoice,
    permissionMode: r.permission_mode as Project['permissionMode'],
    useWorktree: r.use_worktree === 1,
    ignorePatterns: JSON.parse(r.ignore_patterns as string),
    toolPlaces: JSON.parse(r.tool_places as string),
    // 道具の組のひな形で作ったものは、その ID（最初の依頼の例を引くため、D-63②）
    presetId: (r.service_preset_id as string | null) ?? (r.preset_id as string),
    version: r.version as number,
  };
}

export interface WorkSetRow {
  id: string;
  name: string;
  projectId: string;
  instructions: string;
  links: WorkSetLink[];
  lastOpenedAt: number | null;
  version: number;
}
function toWorkSet(r: Row): WorkSetRow {
  return {
    id: r.id as string, name: r.name as string, projectId: r.project_id as string, instructions: (r.instructions as string | null) ?? '',
    links: JSON.parse(r.links as string) as WorkSetLink[], lastOpenedAt: (r.last_opened_at as number | null) ?? null, version: r.version as number,
  };
}

export interface WeeklyReviewRow {
  weekStart: string;
  doneCount: number;
  projects: WeeklyReview['projects'];
  ownEdits: OwnEdit[];
  summary: string | null;
  openedAt: number | null;
  version: number;
}
function toWeeklyReview(r: Row): WeeklyReviewRow {
  return {
    weekStart: r.week_start as string, doneCount: r.done_count as number,
    projects: JSON.parse(r.projects as string) as WeeklyReview['projects'], ownEdits: JSON.parse(r.own_edits as string) as OwnEdit[],
    summary: (r.summary as string | null) ?? null, openedAt: (r.opened_at as number | null) ?? null, version: r.version as number,
  };
}

/** 初回の進み具合（TBL-024）。place は Runtime が決めて添える */
export interface FirstRunRow extends Omit<FirstRun, 'place' | 'continued'> {
  parentPath: string | null;
}

function toThread(r: Row): Thread {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    provider: r.provider as ProviderId,
    model: r.model as string | null,
    reasoningEffort: r.reasoning_effort as EffortChoice,
    permissionMode: r.permission_mode as Thread['permissionMode'],
    status: r.status as ThreadStatus,
    unread: r.unread === 1,
    workPath: r.work_path as string,
    branch: r.branch as string | null,
    pane: { changes: false, terminal: false, ...JSON.parse((r.pane_state as string | null) ?? '{}') },
    lastEventAt: r.last_event_at === null ? null : iso(r.last_event_at),
    compareRunId: (r.compare_run_id as string | null) ?? null,
    closed: r.closed === 1,
    panelService: (r.panel_service as PanelService | null) ?? null,
    version: r.version as number,
  };
}

function toEvent(r: Row): ThreadEvent {
  return {
    threadId: r.thread_id,
    seq: r.seq,
    turnNo: r.turn_no,
    kind: r.kind,
    payload: JSON.parse(r.payload as string),
    createdAt: iso(r.created_at),
  } as ThreadEvent;
}

function toApproval(r: Row): Approval {
  return {
    id: r.id as string,
    threadId: r.thread_id as string,
    kind: r.kind as ApprovalKind,
    risk: r.risk as Risk,
    detail: JSON.parse(r.detail as string),
    status: r.status as ApprovalStatus,
  };
}

function toCheckpoint(r: Row): Checkpoint {
  return {
    id: r.id as string,
    threadId: r.thread_id as string,
    turnNo: r.turn_no as number,
    folderPath: r.folder_path as string,
    method: r.method as Method,
    ref: r.ref as string,
    afterRef: r.after_ref as string | null,
    changes: r.changes === null ? null : JSON.parse(r.changes as string),
    createdAt: r.created_at as number,
  };
}

export interface ThreadPatch {
  pane?: Thread['pane'];
  status?: ThreadStatus;
  unread?: boolean;
  title?: string;
  model?: string | null;
  reasoningEffort?: EffortChoice;
  sessionId?: string | null;
  autoAllowKinds?: ApprovalKind[];
  /** 比べて採った会話を、手元のフォルダへ移す */
  workPath?: string;
  branch?: string | null;
  /** 頼み直したとき、終わりの印を外す（終わりにした記録は残す） */
  closed?: false;
}

/** 写しの体験の状態。前の形（文言つき、AT-078 の前）は捨てて、次の問い合わせで取り直す */
function readTrial(raw: unknown): ServiceSnapshot['trial'] {
  if (typeof raw !== 'string') return null;
  const value = JSON.parse(raw) as { questsLeft?: unknown; hasResult?: unknown; goalCreated?: unknown };
  if (typeof value.hasResult !== 'boolean') return null;
  return {
    hasResult: value.hasResult,
    ...(typeof value.questsLeft === 'number' && { questsLeft: value.questsLeft }),
    ...(typeof value.goalCreated === 'boolean' && { goalCreated: value.goalCreated }),
  };
}

export class Store {
  readonly #db: Database;
  constructor(db: Database) {
    this.#db = db;
  }
  transaction<T>(work: () => T): T {
    return this.#db.transaction(work);
  }

  getAiConnection(provider: ProviderId): AiConnectionRow | null {
    return this.#db.get<AiConnectionRow>('SELECT * FROM ai_connections WHERE provider=?', provider) ?? null;
  }
  saveAiConnection(provider: ProviderId, patch: Partial<AiConnectionRow>): void {
    this.transaction(() => {
      this.#db.run('INSERT INTO ai_connections (id, provider) VALUES (?,?) ON CONFLICT (provider) DO NOTHING', ulid(), provider);
      for (const [column, value] of Object.entries(patch)) this.#db.run(`UPDATE ai_connections SET ${column}=? WHERE provider=?`, value, provider);
      this.#db.run('UPDATE ai_connections SET updated_at=?, version=version+1 WHERE provider=?', Date.now(), provider);
    });
  }

  getSettings(): Settings {
    const r = this.#db.get('SELECT * FROM device_settings')!;
    return {
      maxParallel: r.max_parallel as number,
      modelRefreshEnabled: r.model_refresh_enabled === 1,
      skinId: r.skin_id as string,
      followOsTheme: r.follow_os_theme === 1,
      characterId: r.character_id as CharacterId,
      voiceLevel: r.voice_level as VoiceLevel,
      updateChannel: r.update_channel as Settings['updateChannel'],
      telemetryConsent: r.telemetry_asked_at === null ? null : r.telemetry_consent === 1,
      usage: this.getUsage(),
      version: r.version as number,
    };
  }

  /** 使い方の設定（TBL-002） */
  getUsage(): UsageSettings {
    const r = this.#db.get('SELECT * FROM usage_settings')!;
    const saved = JSON.parse(r.modes as string) as unknown;
    const modes = USAGE_MODES.filter((mode) => Array.isArray(saved) && saved.includes(mode));
    return {
      entry: r.entry as Entry,
      modes: modes.length > 0 ? modes : ['shishoai'],
      dedicatedMode: r.dedicated_mode === 1,
      needsChoice: r.version === 1,
      version: r.version as number,
    };
  }
  /**
   * 入口の印で初回の使い方を決める（API-SET-06、2.4.10）。SHISHOAI のサイトからなら3つすべて、SODATEAI・TSUGIMO のサイトからならその専用モード。
   * もう決まっていれば何もしない。入口が分からなければ決めずに残す（画面が SC-14 を出す）
   */
  initUsage(entry: Entry): UsageSettings {
    const current = this.getUsage();
    if (!current.needsChoice || entry === 'unknown') return current;
    const modes: UsageMode[] = entry === 'shishoai' ? [...USAGE_MODES] : [entry];
    this.#writeUsage(current.version, modes, entry);
    return this.getUsage();
  }
  /** 出す使い方を変える（API-SET-05）。減らしてもデータとログインは消さない */
  setUsage(version: number, modes: readonly UsageMode[]): UsageSettings {
    if (modes.length === 0) throw new AppError('ERR-113');
    this.#writeUsage(version, USAGE_MODES.filter((mode) => modes.includes(mode)), null);
    return this.getUsage();
  }
  #writeUsage(version: number, modes: UsageMode[], entry: Entry | null): void {
    // 1つのサービスだけなら専用モード（切替と SHISHOAI を出さない、D-6）
    const dedicated = modes.length === 1 && modes[0] !== 'shishoai';
    const changed = this.#db.run(
      'UPDATE usage_settings SET entry=COALESCE(?, entry), modes=?, dedicated_mode=?, updated_at=?, version=version+1 WHERE version=?',
      entry, JSON.stringify(modes), dedicated ? 1 : 0, Date.now(), version,
    );
    if (changed === 0) throw new AppError('ERR-007');
  }
  updateSettings(version: number, patch: Partial<Omit<Settings, 'version' | 'telemetryConsent'>>): Settings {
    const next = { ...this.getSettings(), ...patch };
    const changed = this.#db.run(
      'UPDATE device_settings SET max_parallel=?, model_refresh_enabled=?, skin_id=?, follow_os_theme=?, character_id=?, voice_level=?, update_channel=?, updated_at=?, version=version+1 WHERE version=?',
      next.maxParallel, next.modelRefreshEnabled ? 1 : 0, next.skinId, next.followOsTheme ? 1 : 0, next.characterId, next.voiceLevel, next.updateChannel, Date.now(), version,
    );
    if (changed === 0) throw new AppError('ERR-007');
    return this.getSettings();
  }
  /** 初回の進み具合（TBL-024、D-69） */
  getFirstRun(): FirstRunRow {
    const r = this.#db.get('SELECT * FROM first_run')!;
    return {
      step: r.step as FirstRunRow['step'],
      kind: r.kind as FirstRunRow['kind'],
      goal: r.goal as string,
      request: r.request as string,
      draft: r.draft_kind ? { kind: r.draft_kind as NonNullable<FirstRunRow['kind']>, goal: r.draft_goal as string } : null,
      reply: r.reply as string,
      materials: JSON.parse(r.materials as string) as string[],
      parentPath: r.parent_path as string | null,
      projectId: r.project_id as string | null,
      threadId: r.thread_id as string | null,
      version: r.version as number,
    };
  }
  /** version を渡すと、その版のときだけ書く（ほかで先に変わっていれば ERR-007） */
  saveFirstRun(patch: Partial<Omit<FirstRunRow, 'version'>>, version?: number): FirstRunRow {
    const n = { ...this.getFirstRun(), ...patch };
    const changed = this.#db.run(
      'UPDATE first_run SET step=?, kind=?, goal=?, request=?, draft_kind=?, draft_goal=?, reply=?, materials=?, parent_path=?, project_id=?, thread_id=?, updated_at=?, version=version+1 WHERE version=?',
      n.step, n.kind, n.goal, n.request, n.draft?.kind ?? null, n.draft?.goal ?? '', n.reply, JSON.stringify(n.materials), n.parentPath, n.projectId, n.threadId, Date.now(), version ?? n.version,
    );
    if (changed === 0) throw new AppError('ERR-007');
    return this.getFirstRun();
  }
  /** 直近のエラーの番号と時刻だけ（問い合わせの診断情報） */
  recentErrors(limit: number): { code: string; at: number }[] {
    return this.#db
      .all("SELECT json_extract(payload, '$.code') AS code, created_at FROM thread_events WHERE kind='error' ORDER BY created_at DESC LIMIT ?", limit)
      .map((r) => ({ code: String(r.code), at: r.created_at as number }));
  }
  /** サービスの利用状態の写し（TBL-011）。無ければ null */
  getServiceStatus(service: ServiceSnapshot['service']): ServiceSnapshot | null {
    const r = this.#db.get('SELECT service, started, plan_status, contract_state, trial_state, checked_at FROM service_status WHERE service=?', service);
    if (!r) return null;
    return {
      service,
      started: r['started'] === 1,
      planStatus: r['plan_status'] as PlanStatus,
      contract: r['contract_state'] as ContractState,
      trial: readTrial(r['trial_state']),
      checkedAt: new Date(Number(r['checked_at'])).toISOString(),
    };
  }
  putServiceStatus(s: ServiceSnapshot): void {
    this.#db.run(
      `INSERT INTO service_status (id, service, started, plan_status, contract_state, trial_state, checked_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT (service) DO UPDATE SET started=excluded.started, plan_status=excluded.plan_status, contract_state=excluded.contract_state, trial_state=excluded.trial_state, checked_at=excluded.checked_at, updated_at=excluded.checked_at`,
      ulid(), s.service, s.started ? 1 : 0, s.planStatus, s.contract, s.trial ? JSON.stringify(s.trial) : null, Date.parse(s.checkedAt),
    );
  }
  /** AI への許可（取り消したものは除く、DM-20） */
  listGrants(): AiGrant[] {
    return this.#db
      .all('SELECT service, providers, key_last4, granted_at FROM ai_service_grants WHERE revoked_at IS NULL ORDER BY service')
      .map((r) => ({
        service: r['service'] as AiGrant['service'],
        providers: JSON.parse(r['providers'] as string) as AiGrant['providers'],
        keyLast4: r['key_last4'] as string,
        grantedAt: new Date(Number(r['granted_at'])).toISOString(),
      }));
  }
  /** 許可を作る・直す（取り消した組は許可し直し） */
  putGrant(grant: Omit<AiGrant, 'grantedAt'>, at: number): void {
    this.#db.run(
      `INSERT INTO ai_service_grants (id, service, providers, key_last4, granted_at) VALUES (?,?,?,?,?)
       ON CONFLICT (service) DO UPDATE SET providers=excluded.providers, key_last4=excluded.key_last4, granted_at=excluded.granted_at, revoked_at=NULL, updated_at=excluded.granted_at, version=version+1`,
      ulid(), grant.service, JSON.stringify(grant.providers), grant.keyLast4, at,
    );
  }
  revokeGrant(service: AiGrant['service'], at: number): void {
    this.#db.run('UPDATE ai_service_grants SET revoked_at=?, updated_at=?, version=version+1 WHERE service=? AND revoked_at IS NULL', at, at, service);
  }
  /** ログアウトで写しを消す（API-SVC-02） */
  clearServiceStatus(): void {
    this.#db.run('DELETE FROM service_status');
  }
  /** 本人が信頼した Git の設定か（D-43） */
  isGitTrusted(fingerprint: string): boolean {
    return this.#db.get('SELECT 1 AS ok FROM trusted_git_configs WHERE fingerprint=?', fingerprint) !== undefined;
  }
  trustGit(fingerprint: string): void {
    this.#db.run('INSERT OR IGNORE INTO trusted_git_configs (fingerprint) VALUES (?)', fingerprint);
  }
  /** 計測の状態（TBL-001 の計測の列） */
  getTelemetryState(): TelemetryState {
    const r = this.#db.get('SELECT telemetry_consent, telemetry_asked_at, anon_device_id, first_chat_at, telemetry_delete_pending, created_at FROM device_settings')!;
    return {
      consent: r.telemetry_asked_at === null ? null : r.telemetry_consent === 1,
      anonDeviceId: r.anon_device_id as string | null,
      firstChatAt: r.first_chat_at as number | null,
      deletePending: r.telemetry_delete_pending as string | null,
      firstLaunchAt: r.created_at as number,
    };
  }
  patchTelemetryState(patch: { consent?: boolean; askedAt?: number; anonDeviceId?: string | null; firstChatAt?: number; deletePending?: string | null }): void {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const put = (column: string, value: string | number | null) => {
      sets.push(`${column}=?`);
      args.push(value);
    };
    if (patch.consent !== undefined) put('telemetry_consent', patch.consent ? 1 : 0);
    if (patch.askedAt !== undefined) put('telemetry_asked_at', patch.askedAt);
    if (patch.anonDeviceId !== undefined) put('anon_device_id', patch.anonDeviceId);
    if (patch.firstChatAt !== undefined) put('first_chat_at', patch.firstChatAt);
    if (patch.deletePending !== undefined) put('telemetry_delete_pending', patch.deletePending);
    if (sets.length === 0) return;
    // 同意が変わったときだけ版を進める（裏で変わる列で、画面の設定を古くしない）
    const bump = patch.consent !== undefined ? ', version=version+1' : '';
    this.#db.run(`UPDATE device_settings SET ${sets.join(', ')}, updated_at=?${bump}`, ...args, Date.now());
  }
  /** 送る前の数え上げ。同じ日・機能・成否は1行にまとめる */
  countTelemetry(date: string, feature: string, success: boolean): void {
    this.#db.run(
      'INSERT INTO telemetry_queue (event_date, feature, success, count) VALUES (?,?,?,1) ON CONFLICT (event_date, feature, success) DO UPDATE SET count = count + 1',
      date, feature, success ? 1 : 0,
    );
  }
  listTelemetry(limit: number): { date: string; feature: string; success: boolean; count: number }[] {
    return this.#db
      .all('SELECT event_date, feature, success, count FROM telemetry_queue ORDER BY event_date, feature LIMIT ?', limit)
      .map((r) => ({ date: r.event_date as string, feature: r.feature as string, success: r.success === 1, count: r.count as number }));
  }
  /** 送った分だけ引く（送っている間に増えた分は残す） */
  takeTelemetry(sent: { date: string; feature: string; success: boolean; count: number }[]): void {
    this.#db.transaction(() => {
      for (const e of sent) {
        this.#db.run('UPDATE telemetry_queue SET count = count - ? WHERE event_date=? AND feature=? AND success=?', e.count, e.date, e.feature, e.success ? 1 : 0);
      }
      this.#db.run('DELETE FROM telemetry_queue WHERE count <= 0');
    });
  }
  clearTelemetry(): void {
    this.#db.run('DELETE FROM telemetry_queue');
  }
  createCompareRun(run: { id: string; projectId: string; prompt: string; mode: CompareMode; baseCommit: string | null }): void {
    this.#db.run(
      'INSERT INTO compare_runs (id, project_id, prompt, mode, base_commit) VALUES (?,?,?,?,?)',
      run.id, run.projectId, run.prompt, run.mode, run.baseCommit,
    );
  }
  getCompareRun(id: string): CompareRunRow {
    const r = found(this.#db.get('SELECT * FROM compare_runs WHERE id=?', id));
    return {
      id: r.id as string, projectId: r.project_id as string, prompt: r.prompt as string, mode: r.mode as CompareMode,
      status: r.status as CompareRunRow['status'], adoptedThreadId: r.adopted_thread_id as string | null,
      baseCommit: r.base_commit as string | null, adoptedCommit: r.adopted_commit as string | null,
      summary: r.summary as string | null, version: r.version as number,
    };
  }
  /** 版が違えば ERR-007 */
  updateCompareRun(id: string, version: number, patch: { status: CompareRunRow['status']; adoptedThreadId?: string; adoptedCommit?: string | null }): void {
    const now = Date.now();
    const changed = this.#db.run(
      `UPDATE compare_runs SET status=?, adopted_thread_id=COALESCE(?, adopted_thread_id), adopted_at=CASE WHEN ? IS NULL THEN adopted_at ELSE ? END,
       adopted_commit=COALESCE(?, adopted_commit), updated_at=?, version=version+1 WHERE id=? AND version=?`,
      patch.status, patch.adoptedThreadId ?? null, patch.adoptedThreadId ?? null, now, patch.adoptedCommit ?? null, now, id, version,
    );
    if (changed === 0) throw new AppError('ERR-007');
  }
  deleteCompareRun(id: string): void {
    this.#db.run('DELETE FROM compare_runs WHERE id=?', id);
  }
  /** まとめは版を進めない（採る・戻すと重ならないように） */
  setCompareSummary(id: string, summary: string): void {
    this.#db.run('UPDATE compare_runs SET summary=?, updated_at=? WHERE id=?', summary, Date.now(), id);
  }
  listCompareThreads(compareId: string): Thread[] {
    return this.#db.all('SELECT * FROM threads WHERE compare_run_id=? ORDER BY rowid', compareId).map(toThread);
  }

  /** 今日の段取りの記録。省いた項目は前のまま */
  saveTodayLog(log: { id: string; date: string; cards?: string[]; selectedKind?: string; selectedOrder?: number; completed?: boolean }): void {
    this.transaction(() => {
      this.#db.run('INSERT INTO today_logs (id, log_date) VALUES (?,?) ON CONFLICT (id) DO NOTHING', log.id, log.date);
      this.#db.run(
        `UPDATE today_logs SET cards=COALESCE(?, cards), selected_kind=COALESCE(?, selected_kind), selected_order=COALESCE(?, selected_order),
         completed=COALESCE(?, completed), updated_at=? WHERE id=?`,
        log.cards ? JSON.stringify(log.cards) : null, log.selectedKind ?? null, log.selectedOrder ?? null,
        log.completed === undefined ? null : log.completed ? 1 : 0, Date.now(), log.id,
      );
    });
  }
  hasTodayLog(id: string): boolean {
    return this.#db.get('SELECT 1 FROM today_logs WHERE id=?', id) !== undefined;
  }
  countTodayDone(date: string): number {
    return (this.#db.get<{ n: number }>('SELECT count(*) AS n FROM today_logs WHERE log_date=? AND completed=1', date)?.n ?? 0);
  }
  /** 設定の「データ」に出す件数と大きさ（F-SET-07）。大きさは記録の中身の長さの合計で、目安 */
  dataSummary(): DataSummary {
    const threads = this.#db.get<{ n: number }>('SELECT count(*) AS n FROM threads')!.n;
    const events = this.#db.get<{ b: number | null }>('SELECT sum(length(payload)) AS b FROM thread_events')!.b ?? 0;
    const drafts = this.#db.get<{ b: number | null }>('SELECT sum(length(text)) AS b FROM drafts')!.b ?? 0;
    const today = this.#db.get<{ n: number; b: number | null }>('SELECT count(*) AS n, sum(length(cards) + 64) AS b FROM today_logs')!;
    const reviews = this.#db.get<{ n: number; b: number | null }>(
      'SELECT count(*) AS n, sum(length(projects) + length(own_edits) + coalesce(length(summary), 0) + 64) AS b FROM weekly_reviews',
    )!;
    const worksets = this.#db.get<{ n: number; b: number | null }>('SELECT count(*) AS n, sum(length(name) + length(instructions) + length(links) + 64) AS b FROM work_sets')!;
    return {
      threads: { count: threads, bytes: events + drafts },
      today: { count: today.n, bytes: today.b ?? 0 },
      reviews: { count: reviews.n, bytes: reviews.b ?? 0 },
      worksets: { count: worksets.n, bytes: worksets.b ?? 0 },
    };
  }
  /** 今日の段取りの記録を消す。before を渡すと、その時刻より前に作ったものだけ（90日で片づける、F-CHG-05） */
  deleteTodayLogs(before?: number): number {
    return before === undefined ? this.#db.run('DELETE FROM today_logs') : this.#db.run('DELETE FROM today_logs WHERE created_at<?', before);
  }
  /** 週のふりかえりの数字を会話の記録から数える（FR-47、AT-045）。from〜to は UTC ミリ秒（to は含まない） */
  countWeek(weekStart: string, from: number, to: number): { doneCount: number; closedCount: number; projects: WeeklyReview['projects']; ownEdits: Omit<OwnEdit, 'sentToSodateai'>[]; candidates: OwnEditCandidate[] } {
    const projects = this.#db
      .all(
        `SELECT p.id AS project_id, p.name AS name, count(*) AS done FROM thread_events e JOIN threads t ON t.id=e.thread_id JOIN projects p ON p.id=t.project_id
         WHERE e.kind='status' AND json_extract(e.payload,'$.status')='completed' AND e.created_at>=? AND e.created_at<?
         GROUP BY p.id ORDER BY done DESC, p.name`,
        from, to,
      )
      .map((r) => ({ projectId: r.project_id as string, name: r.name as string, done: r.done as number }));
    const touched = this.#db
      .all(
        `SELECT t.id AS thread_id, t.title AS title, p.name AS project_name,
           sum(e.kind='git_op' AND json_extract(e.payload,'$.op')='commit') AS commits, sum(e.kind='git_op' AND json_extract(e.payload,'$.op')='revert') AS reverts,
           sum(CASE WHEN e.kind='git_op' AND json_extract(e.payload,'$.op')='commit' THEN json_extract(e.payload,'$.files') ELSE 0 END) AS files, max(e.created_at) AS last,
           EXISTS (SELECT 1 FROM thread_marks m WHERE m.thread_id=t.id AND m.kind='own_edit' AND m.week_start=?) AS marked
         FROM thread_events e JOIN threads t ON t.id=e.thread_id JOIN projects p ON p.id=t.project_id
         WHERE ((e.kind='git_op' AND json_extract(e.payload,'$.op') IN ('commit','revert')) OR (e.kind='status' AND json_extract(e.payload,'$.status')='completed'))
           AND e.created_at>=? AND e.created_at<?
         GROUP BY t.id ORDER BY last DESC`,
        weekStart, from, to,
      )
      .map((r) => ({
        threadId: r.thread_id as string, projectName: r.project_name as string, title: r.title as string,
        commits: r.commits as number, reverts: r.reverts as number, files: r.files as number, marked: r.marked === 1,
      }));
    const { n: closedCount } = this.#db.get<{ n: number }>("SELECT count(DISTINCT thread_id) AS n FROM thread_marks WHERE kind='closed' AND marked_at>=? AND marked_at<?", from, to)!;
    // コミットしただけ・AI の作業が終わっただけでは「自分で手を入れた」と言えない。本人が元に戻したか、選んだものだけ（AIR-9、D-70⑤）
    const own = (e: (typeof touched)[number]) => e.marked || e.reverts > 0;
    return {
      doneCount: projects.reduce((n, p) => n + p.done, 0),
      closedCount,
      projects,
      ownEdits: touched.filter(own),
      candidates: touched.filter((e) => !own(e)).map(({ marked: _, ...rest }) => rest),
    };
  }
  /** 振り返りの問い（FR-31）。その月の印 */
  getReflectionMark(month: string): { status: 'answered' | 'skipped' } | null {
    return this.#db.get<{ status: 'answered' | 'skipped' }>('SELECT status FROM reflection_marks WHERE month=?', month) ?? null;
  }
  /** 体験を終えたときの問いを、もう出した（答えた・答えなかった）か */
  hasTrialReflection(): boolean {
    return this.#db.get("SELECT 1 FROM reflection_marks WHERE trigger='trial_completed'") !== undefined;
  }
  markReflection(month: string, trigger: 'trial_completed' | 'monthly', status: 'answered' | 'skipped', at: number): void {
    this.#db.run('INSERT INTO reflection_marks (month, trigger, status, marked_at) VALUES (?,?,?,?) ON CONFLICT (month) DO NOTHING', month, trigger, status, at);
  }
  /** API-CNS-02。SODATEAI に送った印のある「自分で手を入れたもの」。新しい週から */
  listSentRecords(limit: number): { weekStart: string; threadId: string; title: string; projectName: string }[] {
    const rows = this.#db.all('SELECT * FROM weekly_reviews ORDER BY week_start DESC').map(toWeeklyReview);
    return rows
      .flatMap((r) => r.ownEdits.filter((e) => e.sentToSodateai).map((e) => ({ weekStart: r.weekStart, threadId: e.threadId, title: e.title, projectName: e.projectName })))
      .slice(0, limit);
  }
  getWeeklyReview(weekStart: string): WeeklyReviewRow | null {
    const r = this.#db.get('SELECT * FROM weekly_reviews WHERE week_start=?', weekStart);
    return r ? toWeeklyReview(r) : null;
  }
  /** 数えた数字を書く。変わったときだけ版を進める。まとめ・開いた印・送った印はそのまま */
  saveWeeklyCounts(weekStart: string, counts: { doneCount: number; projects: WeeklyReview['projects']; ownEdits: OwnEdit[] }): WeeklyReviewRow {
    return this.transaction(() => {
      this.#db.run('INSERT INTO weekly_reviews (id, week_start) VALUES (?,?) ON CONFLICT (week_start) DO NOTHING', ulid(), weekStart);
      const projects = JSON.stringify(counts.projects);
      const ownEdits = JSON.stringify(counts.ownEdits);
      this.#db.run(
        `UPDATE weekly_reviews SET done_count=?, projects=?, own_edits=?, updated_at=?, version=version+1
         WHERE week_start=? AND (done_count IS NOT ? OR projects IS NOT ? OR own_edits IS NOT ?)`,
        counts.doneCount, projects, ownEdits, Date.now(), weekStart, counts.doneCount, projects, ownEdits,
      );
      return this.getWeeklyReview(weekStart)!;
    });
  }
  /** 作業セット（TBL-010）。最後に開いた順、まだ開いていないものは作った順 */
  listWorkSets(): WorkSetRow[] {
    return this.#db.all('SELECT * FROM work_sets ORDER BY coalesce(last_opened_at, 0) DESC, created_at DESC').map(toWorkSet);
  }
  getWorkSet(id: string): WorkSetRow | null {
    const r = this.#db.get('SELECT * FROM work_sets WHERE id=?', id);
    return r ? toWorkSet(r) : null;
  }
  createWorkSet(v: { name: string; projectId: string; instructions: string; links: WorkSetLink[] }, at: number): WorkSetRow {
    const id = ulid();
    this.#db.run(
      'INSERT INTO work_sets (id, name, project_id, instructions, links, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, v.name, v.projectId, v.instructions, JSON.stringify(v.links), at, at,
    );
    return this.getWorkSet(id)!;
  }
  /** 版が違えば ERR-007 */
  updateWorkSet(id: string, version: number, v: { name: string; projectId: string; instructions: string; links: WorkSetLink[] }, at: number): WorkSetRow {
    if (!this.getWorkSet(id)) throw new AppError('ERR-006');
    const changed = this.#db.run(
      'UPDATE work_sets SET name=?, project_id=?, instructions=?, links=?, updated_at=?, version=version+1 WHERE id=? AND version=?',
      v.name, v.projectId, v.instructions, JSON.stringify(v.links), at, id, version,
    );
    if (changed === 0) throw new AppError('ERR-007');
    return this.getWorkSet(id)!;
  }
  touchWorkSet(id: string, at: number): void {
    this.#db.run('UPDATE work_sets SET last_opened_at=? WHERE id=?', at, id);
  }
  deleteWorkSet(id: string, version: number): void {
    if (this.#db.run('DELETE FROM work_sets WHERE id=? AND version=?', id, version) === 0) throw new AppError('ERR-007');
  }
  /** 設定の「データ」から全部消す（F-SET-07） */
  deleteAllWorkSets(): void {
    this.#db.run('DELETE FROM work_sets');
  }
  /** SODATEAI に送った印（API-REV-03）。数え直しても印は残る */
  markWeeklySent(weekStart: string, threadId: string): void {
    const row = this.getWeeklyReview(weekStart);
    if (!row) return;
    const ownEdits = row.ownEdits.map((e) => (e.threadId === threadId ? { ...e, sentToSodateai: true } : e));
    this.#db.run('UPDATE weekly_reviews SET own_edits=?, updated_at=?, version=version+1 WHERE week_start=?', JSON.stringify(ownEdits), Date.now(), weekStart);
  }
  markWeeklyOpened(weekStart: string, at: number): void {
    this.#db.run('UPDATE weekly_reviews SET opened_at=COALESCE(opened_at, ?) WHERE week_start=?', at, weekStart);
  }
  /** 版が違えば ERR-007 */
  setWeeklySummary(weekStart: string, version: number, summary: string): WeeklyReviewRow {
    const changed = this.#db.run('UPDATE weekly_reviews SET summary=?, updated_at=?, version=version+1 WHERE week_start=? AND version=?', summary, Date.now(), weekStart, version);
    if (changed === 0) throw new AppError('ERR-007');
    return this.getWeeklyReview(weekStart)!;
  }
  /** 週のふりかえりを消す。weekStart を渡すとその週だけ、before を渡すとその時刻より前に作ったものだけ */
  deleteWeeklyReviews(filter: { weekStart?: string; before?: number } = {}): number {
    return this.transaction(() => {
      this.#deleteOwnMarks(filter);
      return this.#deleteWeeklyRows(filter);
    });
  }
  /** 「自分で直した」と選んだことも、ふりかえりの記録と一緒に消す */
  #deleteOwnMarks({ weekStart, before }: { weekStart?: string; before?: number }): void {
    if (weekStart !== undefined) this.#db.run("DELETE FROM thread_marks WHERE kind='own_edit' AND week_start=?", weekStart);
    else if (before !== undefined) this.#db.run("DELETE FROM thread_marks WHERE kind='own_edit' AND marked_at<?", before);
    else this.#db.run("DELETE FROM thread_marks WHERE kind='own_edit'");
  }
  #deleteWeeklyRows(filter: { weekStart?: string; before?: number }): number {
    if (filter.weekStart !== undefined) return this.#db.run('DELETE FROM weekly_reviews WHERE week_start=?', filter.weekStart);
    if (filter.before !== undefined) return this.#db.run('DELETE FROM weekly_reviews WHERE created_at<?', filter.before);
    return this.#db.run('DELETE FROM weekly_reviews');
  }
  /** 利用量の目安（FR-34）。この会話の、前回のセッションの合計（Claude Code は合計で返すので差を取る） */
  lastSessionCost(threadId: string): number | null {
    return this.#db.get<{ c: number | null }>('SELECT session_cost_usd AS c FROM usage_logs WHERE thread_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1', threadId)?.c ?? null;
  }
  addUsage(row: { threadId: string; provider: ProviderId; model: string | null; inputTokens: number; cachedInputTokens: number; outputTokens: number; costUsd: number | null; sessionCostUsd: number | null }): void {
    this.#db.run(
      'INSERT INTO usage_logs (id, thread_id, provider, model, input_tokens, cached_input_tokens, output_tokens, cost_usd, session_cost_usd) VALUES (?,?,?,?,?,?,?,?,?)',
      ulid(), row.threadId, row.provider, row.model, row.inputTokens, row.cachedInputTokens, row.outputTokens, row.costUsd, row.sessionCostUsd,
    );
  }
  /** 金額の合計と、金額が分からなかった依頼の数。from〜to は UTC ミリ秒（to は含まない） */
  sumUsage(filter: { threadId: string } | { provider: ProviderId; from: number; to: number }): { costUsd: number; count: number; unknown: number } {
    const where = 'threadId' in filter ? ['thread_id=?', filter.threadId] : ['provider=? AND created_at>=? AND created_at<?', filter.provider, filter.from, filter.to];
    const r = this.#db.get<{ c: number | null; n: number; u: number | null }>(
      `SELECT sum(cost_usd) AS c, count(*) AS n, sum(cost_usd IS NULL) AS u FROM usage_logs WHERE ${where[0] as string}`,
      ...where.slice(1),
    )!;
    return { costUsd: r.c ?? 0, count: r.n, unknown: r.u ?? 0 };
  }
  getUsageLimit(provider: ProviderId): number | null {
    return this.#db.get<{ l: number | null }>('SELECT usage_limit_usd AS l FROM ai_connections WHERE provider=?', provider)?.l ?? null;
  }
  setUsageLimit(provider: ProviderId, limitUsd: number | null): void {
    this.transaction(() => {
      this.#db.run('INSERT INTO ai_connections (id, provider) VALUES (?,?) ON CONFLICT (provider) DO NOTHING', ulid(), provider);
      this.#db.run('UPDATE ai_connections SET usage_limit_usd=?, updated_at=?, version=version+1 WHERE provider=?', limitUsd, Date.now(), provider);
    });
  }
  /** 設定を初めの値に戻す（F-SET-07）。計測の同意・匿名の端末 ID は別の操作なので変えない */
  resetSettings(): Settings {
    this.#db.run('DELETE FROM service_panels');
    this.#db.run(
      `UPDATE device_settings SET max_parallel=3, model_refresh_enabled=1, skin_id='aurora', follow_os_theme=1, character_id='shisho',
       voice_level='soft', update_channel='stable', updated_at=?, version=version+1`,
      Date.now(),
    );
    return this.getSettings();
  }
  /** 全プロジェクトの会話。新しく触った順 */
  listAllThreads(): (Thread & { projectName: string })[] {
    return this.#db
      .all('SELECT t.*, p.name AS project_name FROM threads t JOIN projects p ON p.id=t.project_id ORDER BY t.last_event_at DESC, t.id DESC')
      .map((r) => ({ ...toThread(r), projectName: r.project_name as string }));
  }

  /** スキンの「新しい」の印と、取り下げの知らせ（画面には出さない列） */
  getSkinMarks(): { seen: string[]; withdrawn: string | null } {
    const r = this.#db.get('SELECT seen_skin_ids, withdrawn_notice_skin_id FROM device_settings')!;
    return { seen: JSON.parse(r.seen_skin_ids as string) as string[], withdrawn: (r.withdrawn_notice_skin_id as string | null) ?? null };
  }
  saveSkinMarks(marks: { seen?: string[]; withdrawn?: string | null }): void {
    if (marks.seen) this.#db.run('UPDATE device_settings SET seen_skin_ids=?', JSON.stringify(marks.seen));
    if (marks.withdrawn !== undefined) this.#db.run('UPDATE device_settings SET withdrawn_notice_skin_id=?', marks.withdrawn);
  }

  getFetchedManifest(): string | null {
    return this.#db.get<{ body: string }>("SELECT body FROM model_manifests WHERE source='fetched'")?.body ?? null;
  }
  saveFetchedManifest(file: { version: string; updatedAt: number; body: string }): void {
    this.#db.run(
      `INSERT OR REPLACE INTO model_manifests (id, source, file_version, file_updated_at, body, fetched_at) VALUES (?,'fetched',?,?,?,?)`,
      ulid(), file.version, file.updatedAt, file.body, Date.now(),
    );
  }

  /** 使えるものを AI の並びのまま先に、消えたものを後ろに返す。 */
  listCatalog(provider: ProviderId): CatalogRow[] {
    return this.#db.all('SELECT * FROM model_catalog WHERE provider=? ORDER BY rowid', provider).map((r) => ({
      id: r.model_id as string,
      label: r.display_name as string,
      description: r.description as string,
      isDefault: r.is_default === 1,
      efforts: JSON.parse(r.efforts as string),
      available: r.available === 1,
      firstSeenAt: r.first_seen_at as number,
      fetchedAt: r.fetched_at as number,
    }));
  }
  replaceCatalog(provider: ProviderId, models: readonly (ModelInfo & { efforts: Effort[] })[]): void {
    this.transaction(() => {
      const before = this.listCatalog(provider);
      const now = Date.now();
      // 最初に取った一覧には「新しい」を付けない
      const firstSeen = (id: string) => before.find((b) => b.id === id)?.firstSeenAt ?? (before.length === 0 ? 0 : now);
      const gone = before.filter((b) => !models.some((m) => m.id === b.id));
      this.#db.run('DELETE FROM model_catalog WHERE provider=?', provider);
      const insert = (m: ModelInfo, available: boolean) =>
        this.#db.run(
          `INSERT OR IGNORE INTO model_catalog (id, provider, model_id, display_name, description, is_default, efforts, available, first_seen_at, fetched_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          ulid(), provider, m.id, m.label, m.description, m.isDefault ? 1 : 0, JSON.stringify(m.efforts), available ? 1 : 0, firstSeen(m.id), now,
        );
      for (const m of models) insert(m, true);
      for (const m of gone) insert(m, false);
    });
  }

  /** 入れた Skills の記録（DM-21）。AI ごとに1行 */
  listSkillRows(name?: string): SkillRow[] {
    const rows = name === undefined ? this.#db.all('SELECT * FROM installed_skills ORDER BY name, provider') : this.#db.all('SELECT * FROM installed_skills WHERE name=? ORDER BY provider', name);
    return rows.map((r) => ({
      name: r.name as string,
      provider: r.provider as ProviderId,
      folderPath: r.folder_path as string,
      displayName: r.display_name as string | null,
      description: r.description as string,
      contentHash: r.content_hash as string,
      source: r.source as SkillSource,
      release: (r.release as string | null) ?? null,
      updatedAt: r.updated_at as number,
    }));
  }
  saveSkillRow(row: Omit<SkillRow, 'updatedAt'>): void {
    this.#db.run(
      `INSERT INTO installed_skills (id, name, provider, folder_path, display_name, description, content_hash, source, release, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (name, provider) DO UPDATE SET folder_path=excluded.folder_path, display_name=excluded.display_name, description=excluded.description,
         content_hash=excluded.content_hash, source=excluded.source, release=excluded.release, updated_at=excluded.updated_at, version=version+1`,
      ulid(), row.name, row.provider, row.folderPath, row.displayName, row.description, row.contentHash, row.source, row.release, Date.now(),
    );
  }
  deleteSkillRow(name: string, provider: ProviderId): void {
    this.#db.run('DELETE FROM installed_skills WHERE name=? AND provider=?', name, provider);
  }
  listSkills(): InstalledSkill[] {
    const byName = new Map<string, InstalledSkill>();
    for (const r of this.listSkillRows()) {
      const item = byName.get(r.name);
      const at = iso(r.updatedAt);
      if (item) {
        item.providers.push(r.provider);
        if (at > item.updatedAt) item.updatedAt = at;
      } else byName.set(r.name, { name: r.name, displayName: r.displayName, description: r.description, source: r.source, providers: [r.provider], updatedAt: at });
    }
    return [...byName.values()];
  }

  /** 道具の組から入れたひな形（D-63②）。release は入れた版、toolSet は知らせた道具の組の名前 */
  listServicePresets(): (Preset & { name: string; release: string; catalogName: string })[] {
    return this.#db.all('SELECT * FROM service_presets ORDER BY installed_at, id').map((r) => ({
      id: r.id as string,
      catalogName: r.name as string,
      name: r.display_name as string,
      purpose: r.purpose as string,
      provider: r.provider as ProviderId | null,
      reasoningEffort: r.reasoning_effort as EffortChoice,
      useWorktree: r.use_worktree === 1,
      rulesTemplate: r.rules_template as string,
      example: r.example as string | null,
      release: r.release as string,
      source: { service: r.service as 'sodateai', toolSet: r.tool_set as string | null },
    }));
  }

  /** ひな形を入れる・更新する。同じ名前なら ID はそのまま中身と版を変える */
  saveServicePreset(p: {
    name: string; service: 'sodateai'; toolSet: string | null; release: string; contentHash: string;
    preset: Omit<Preset, 'id' | 'source'>;
  }): string {
    return this.transaction(() => {
      const before = this.#db.get('SELECT id FROM service_presets WHERE name=?', p.name);
      const id = (before?.id as string | undefined) ?? `SV-${ulid()}`;
      this.#db.run(
        `INSERT INTO service_presets (id, name, service, tool_set, release, display_name, purpose, provider, reasoning_effort, use_worktree, rules_template, example, content_hash)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (name) DO UPDATE SET tool_set=excluded.tool_set, release=excluded.release, display_name=excluded.display_name, purpose=excluded.purpose,
           provider=excluded.provider, reasoning_effort=excluded.reasoning_effort, use_worktree=excluded.use_worktree, rules_template=excluded.rules_template,
           example=excluded.example, content_hash=excluded.content_hash, updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)`,
        id, p.name, p.service, p.toolSet, p.release, p.preset.name, p.preset.purpose, p.preset.provider, p.preset.reasoningEffort,
        p.preset.useWorktree ? 1 : 0, p.preset.rulesTemplate, p.preset.example, p.contentHash,
      );
      return id;
    });
  }

  createProject(p: { name: string; folderPath: string; preset: Preset; presetVersion: string; provider: ProviderId }): Project {
    return this.transaction(() => {
      const used = this.findProjectByFolder(p.folderPath);
      if (used) throw new AppError('ERR-118', { params: { プロジェクト名: used.name } });
      const id = ulid();
      // 道具の組のひな形は preset_id を空のプロジェクト（PS-0）にし、どのひな形かを別に残す。権限モードは既定の ask のまま（SR-18）
      const service = p.preset.source !== undefined;
      this.#db.run(
        `INSERT INTO projects (id, name, folder_path, preset_id, preset_version, default_provider, reasoning_effort, use_worktree, service_preset_id)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        id, p.name, p.folderPath, service ? 'PS-0' : p.preset.id, p.presetVersion, p.provider, p.preset.reasoningEffort, p.preset.useWorktree ? 1 : 0,
        service ? p.preset.id : null,
      );
      return this.getProject(id);
    });
  }
  updateProject(id: string, version: number, patch: ProjectPatch): Project {
    return this.transaction(() => {
      const before = this.getProject(id);
      if (before.version !== version) throw new AppError('ERR-007');
      const p = { ...before, ...patch };
      const used = this.findProjectByFolder(p.folderPath);
      if (used && used.id !== id) throw new AppError('ERR-118', { params: { プロジェクト名: used.name } });
      this.#db.run(
        `UPDATE projects SET name=?, folder_path=?, default_provider=?, default_model=?, reasoning_effort=?, permission_mode=?,
         use_worktree=?, ignore_patterns=?, tool_places=?, updated_at=?, version=version+1 WHERE id=?`,
        p.name, p.folderPath, p.defaultProvider, p.defaultModel, p.reasoningEffort, p.permissionMode,
        p.useWorktree ? 1 : 0, JSON.stringify(p.ignorePatterns),
        // 別のフォルダにしたら、前のフォルダで許した道具は引き継がない
        JSON.stringify(p.folderPath === before.folderPath ? p.toolPlaces : []), Date.now(), id,
      );
      // 作業ツリーを分けていない会話は、新しいフォルダで続ける
      if (p.folderPath !== before.folderPath) this.#db.run('UPDATE threads SET work_path=? WHERE project_id=? AND branch IS NULL', p.folderPath, id);
      return this.getProject(id);
    });
  }
  /** 会話・イベント・許可も一緒に消える（ON DELETE CASCADE）。 */
  deleteProject(id: string): void {
    this.#db.run('DELETE FROM projects WHERE id=?', id);
  }
  lastUsedProvider(): ProviderId | null {
    return this.#db.get<{ provider: ProviderId }>('SELECT provider FROM threads ORDER BY last_event_at DESC, id DESC LIMIT 1')?.provider ?? null;
  }
  findProjectByFolder(folder: string): Project | null {
    const row = this.#db.get('SELECT * FROM projects WHERE folder_path=?', folder);
    return row ? toProject(row) : null;
  }
  findProject(id: string): Project | null {
    const row = this.#db.get('SELECT * FROM projects WHERE id=?', id);
    return row ? toProject(row) : null;
  }
  getProject(id: string): Project {
    return toProject(found(this.#db.get('SELECT * FROM projects WHERE id=?', id)));
  }
  /** カーソルは最後のプロジェクトの ID。 */
  listProjects(limit: number, cursor?: string): { items: ProjectListItem[]; nextCursor: string | null } {
    const rows = this.#db.all(
      `SELECT p.* FROM projects p LEFT JOIN projects c ON c.id=?
       WHERE c.id IS NULL OR (p.sort_order, p.created_at, p.id) > (c.sort_order, c.created_at, c.id)
       ORDER BY p.sort_order, p.created_at, p.id LIMIT ?`,
      cursor ?? '', limit + 1,
    );
    const items = rows.slice(0, limit).map((r) => ({ ...toProject(r), threads: this.listThreads(r.id as string) }));
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
  }

  /** 同じフォルダで動く会話 */
  listThreadIdsAt(workPath: string): string[] {
    return this.#db.all('SELECT id FROM threads WHERE work_path=?', workPath).map((r) => r.id as string);
  }
  listThreads(projectId: string): Thread[] {
    return this.#db.all('SELECT * FROM threads WHERE project_id=? ORDER BY last_event_at DESC, id DESC', projectId).map(toThread);
  }
  /** この会話まで引き継いできた会話（古い順。自分を最後に含む） */
  threadLine(threadId: string): Thread[] {
    const line: Thread[] = [];
    for (let id: string | null = threadId; id !== null; ) {
      const row = this.#db.get('SELECT * FROM threads WHERE id=?', id);
      if (!row) break;
      line.unshift(toThread(row));
      id = row.continued_from_id as string | null;
    }
    return line;
  }
  createThread(projectId: string, t: NewThread): Thread {
    this.#db.run(
      `INSERT INTO threads (id, project_id, title, provider, model, reasoning_effort, permission_mode, work_path, branch, continued_from_id, compare_run_id, panel_service, last_event_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      t.id, projectId, t.title, t.provider, t.model, t.reasoningEffort, t.permissionMode, t.workPath, t.branch, t.continuedFrom ?? null, t.compareRunId ?? null, t.panelService ?? null, Date.now(),
    );
    return this.getThread(t.id);
  }
  /** 横の窓の覚え（TBL-027）。一度も使っていなければ null */
  getPanel(service: PanelService): PanelRow | null {
    const r = this.#db.get('SELECT * FROM service_panels WHERE service=?', service);
    if (!r) return null;
    return {
      isOpen: r.is_open === 1,
      width: r.width as number,
      agent: r.agent as ProviderId,
      choices: {
        claude_code: { model: r.claude_model as string | null, reasoningEffort: r.claude_effort as EffortChoice },
        codex: { model: r.codex_model as string | null, reasoningEffort: r.codex_effort as EffortChoice },
      },
      threadId: r.thread_id as string | null,
    };
  }
  savePanel(service: PanelService, p: PanelRow): void {
    const { claude_code: claude, codex } = p.choices;
    this.#db.run(
      `INSERT INTO service_panels (service, is_open, width, agent, claude_model, claude_effort, codex_model, codex_effort, thread_id, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (service) DO UPDATE SET is_open=excluded.is_open, width=excluded.width, agent=excluded.agent, claude_model=excluded.claude_model, claude_effort=excluded.claude_effort,
         codex_model=excluded.codex_model, codex_effort=excluded.codex_effort, thread_id=excluded.thread_id, updated_at=excluded.updated_at`,
      service, p.isOpen ? 1 : 0, p.width, p.agent, claude.model, claude.reasoningEffort, codex.model, codex.reasoningEffort, p.threadId, Date.now(),
    );
  }
  /** 別の AI で続けたとき、窓のいまの会話も新しいほうにする */
  movePanel(fromThreadId: string, toThreadId: string, agent: ProviderId): void {
    this.#db.run('UPDATE service_panels SET thread_id=?, agent=?, updated_at=? WHERE thread_id=?', toThreadId, agent, Date.now(), fromThreadId);
  }
  deleteThread(id: string): void {
    this.#db.run('DELETE FROM threads WHERE id=?', id);
  }
  /** 本人が「この仕事は終わり」にする・取り消す（D-70⑥）。取り消すと、終わりにした記録も1つ消す */
  setClosed(id: string, closed: boolean): Thread {
    return this.transaction(() => {
      const before = this.getThread(id);
      if (before.closed === closed) return before;
      if (closed) this.#db.run("INSERT INTO thread_marks (id, thread_id, kind, marked_at) VALUES (?,?,'closed',?)", ulid(), id, Date.now());
      else this.#db.run("DELETE FROM thread_marks WHERE id=(SELECT id FROM thread_marks WHERE thread_id=? AND kind='closed' ORDER BY marked_at DESC, rowid DESC LIMIT 1)", id);
      this.#db.run('UPDATE threads SET closed=?, updated_at=? WHERE id=?', closed ? 1 : 0, Date.now(), id);
      return this.getThread(id);
    });
  }
  /** 本人が、その週の会話を「自分で直した」と選ぶ・取り消す（D-70⑤） */
  markOwnEdit(weekStart: string, threadId: string, own: boolean, at: number): void {
    if (own) this.#db.run("INSERT INTO thread_marks (id, thread_id, kind, week_start, marked_at) VALUES (?,?,'own_edit',?,?) ON CONFLICT DO NOTHING", ulid(), threadId, weekStart, at);
    else this.#db.run("DELETE FROM thread_marks WHERE thread_id=? AND kind='own_edit' AND week_start=?", threadId, weekStart);
  }

  /** 送る前の文（DM-25、D-70①） */
  listDrafts(): Draft[] {
    return this.#db.all('SELECT project_id, thread_id, text FROM drafts').map((r) => ({ projectId: r.project_id as string, threadId: r.thread_id as string | null, text: r.text as string }));
  }
  /** 空なら消す */
  saveDraft({ projectId, threadId, text }: Draft): void {
    this.transaction(() => {
      this.#db.run('DELETE FROM drafts WHERE project_id=? AND thread_id IS ?', projectId, threadId);
      if (text) this.#db.run('INSERT INTO drafts (project_id, thread_id, text) VALUES (?,?,?)', projectId, threadId, text);
    });
  }
  deleteDrafts(): void {
    this.#db.run('DELETE FROM drafts');
  }
  getThread(id: string): Thread {
    return toThread(found(this.#db.get('SELECT * FROM threads WHERE id=?', id)));
  }
  getThreadRecord(id: string): ThreadRecord {
    const row = found(this.#db.get('SELECT * FROM threads WHERE id=?', id));
    return {
      ...toThread(row),
      sessionId: row.provider_session_id as string | null,
      autoAllowKinds: JSON.parse(row.auto_allow_kinds as string),
    };
  }
  patchThread(id: string, patch: ThreadPatch): Thread {
    const now = Date.now();
    const set = (column: string, value: string | number | null) =>
      this.#db.run(`UPDATE threads SET ${column}=?, updated_at=? WHERE id=?`, value, now, id);
    this.transaction(() => {
      if (patch.status !== undefined) set('status', patch.status);
      if (patch.unread !== undefined) set('unread', patch.unread ? 1 : 0);
      if (patch.title !== undefined) set('title', patch.title);
      if (patch.pane !== undefined) set('pane_state', JSON.stringify(patch.pane));
      if (patch.model !== undefined) set('model', patch.model);
      if (patch.reasoningEffort !== undefined) set('reasoning_effort', patch.reasoningEffort);
      if (patch.sessionId !== undefined) set('provider_session_id', patch.sessionId);
      if (patch.autoAllowKinds !== undefined) set('auto_allow_kinds', JSON.stringify(patch.autoAllowKinds));
      if (patch.workPath !== undefined) set('work_path', patch.workPath);
      if (patch.branch !== undefined) set('branch', patch.branch);
      if (patch.closed !== undefined) set('closed', 0);
    });
    return this.getThread(id);
  }
  listUnfinishedThreads(): Thread[] {
    return this.#db.all(`SELECT * FROM threads WHERE status IN ('running','awaiting_approval')`).map(toThread);
  }

  appendEvent(threadId: string, turnNo: number, event: NewEvent): ThreadEvent {
    return this.transaction(() => {
      const now = Date.now();
      const { next } = this.#db.get<{ next: number }>(
        'SELECT COALESCE(MAX(seq),0)+1 AS next FROM thread_events WHERE thread_id=?', threadId,
      )!;
      this.#db.run(
        'INSERT INTO thread_events (id, thread_id, seq, turn_no, kind, payload, created_at) VALUES (?,?,?,?,?,?,?)',
        ulid(), threadId, next, turnNo, event.kind, JSON.stringify(event.payload), now,
      );
      this.#db.run('UPDATE threads SET last_event_at=? WHERE id=?', now, threadId);
      return { ...event, threadId, seq: next, turnNo, createdAt: iso(now) };
    });
  }
  listEvents(threadId: string, afterSeq: number, limit: number): ThreadEvent[] {
    return this.#db
      .all('SELECT * FROM thread_events WHERE thread_id=? AND seq>? ORDER BY seq LIMIT ?', threadId, afterSeq, limit)
      .map(toEvent);
  }
  allEvents(threadId: string): ThreadEvent[] {
    return this.listEvents(threadId, 0, -1);
  }
  /** 会話の最初の依頼の文。まだ頼んでいなければ null */
  firstRequest(threadId: string): string | null {
    const row = this.#db.get<{ payload: string }>("SELECT payload FROM thread_events WHERE thread_id=? AND kind='user_message' AND json_extract(payload,'$.auto') IS NULL ORDER BY seq LIMIT 1", threadId);
    return row ? (JSON.parse(row.payload) as { text: string }).text : null;
  }
  lastTurnNo(threadId: string): number {
    return this.#db.get<{ n: number }>(
      'SELECT COALESCE(MAX(turn_no),0) AS n FROM thread_events WHERE thread_id=?', threadId,
    )!.n;
  }

  /** その依頼の間とその後に、人が行った操作 */
  listGitOps(threadId: string, turnNo: number): EventPayloads['git_op'][] {
    return this.#db.all(`SELECT payload FROM thread_events WHERE thread_id=? AND turn_no=? AND kind='git_op' ORDER BY seq`, threadId, turnNo).map((r) => JSON.parse(r.payload as string));
  }

  addCheckpoint(c: Omit<Checkpoint, 'createdAt'>, expiresAt: number): void {
    this.#db.run(
      'INSERT INTO checkpoints (id, thread_id, turn_no, folder_path, method, ref, after_ref, changes, expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
      c.id, c.threadId, c.turnNo, c.folderPath, c.method, c.ref, c.afterRef, c.changes && JSON.stringify(c.changes), expiresAt,
    );
  }
  finishCheckpoint(id: string, afterRef: string, changes: readonly Change[]): void {
    this.#db.run('UPDATE checkpoints SET after_ref=?, changes=? WHERE id=?', afterRef, JSON.stringify(changes), id);
  }
  /** 古いものから */
  listCheckpoints(threadId: string): Checkpoint[] {
    return this.#db.all('SELECT * FROM checkpoints WHERE thread_id=? ORDER BY rowid', threadId).map(toCheckpoint);
  }
  listOpenCheckpoints(): Checkpoint[] {
    return this.#db.all('SELECT * FROM checkpoints WHERE after_ref IS NULL ORDER BY rowid').map(toCheckpoint);
  }
  /** 期限の切れたものを消して返す。 */
  takeExpiredCheckpoints(now: number): Checkpoint[] {
    return this.#db.all('DELETE FROM checkpoints WHERE expires_at<? RETURNING *', now).map(toCheckpoint);
  }
  listCopiedRefs(): Set<string> {
    return new Set(this.#db.all(`SELECT ref, after_ref FROM checkpoints WHERE method='copy'`).flatMap((r) => [r.ref as string, r.after_ref as string]));
  }

  createApproval(threadId: string, kind: ApprovalKind, risk: Risk, detail: ApprovalDetail): Approval {
    const id = ulid();
    this.#db.run(
      'INSERT INTO approvals (id, thread_id, kind, risk, detail) VALUES (?,?,?,?,?)',
      id, threadId, kind, risk, JSON.stringify(detail),
    );
    return this.getApproval(id);
  }
  getApproval(id: string): Approval {
    return toApproval(found(this.#db.get('SELECT * FROM approvals WHERE id=?', id)));
  }
  listPendingApprovals(threadId?: string): Approval[] {
    return this.#db
      .all(`SELECT * FROM approvals WHERE status='pending' AND (?1 IS NULL OR thread_id=?1) ORDER BY created_at, id`, threadId ?? null)
      .map(toApproval);
  }
  /** 待っているものだけを変える。すでに決まっていれば false。 */
  settleApproval(id: string, status: 'approved' | 'denied' | 'expired'): boolean {
    const now = Date.now();
    const via = status === 'expired' ? null : 'desktop';
    return (
      this.#db.run(
        `UPDATE approvals SET status=?, decided_via=?, decided_at=?, updated_at=? WHERE id=? AND status='pending'`,
        status, via, via && now, now, id,
      ) === 1
    );
  }
}

function found(row: Row | undefined): Row {
  if (!row) throw new AppError('ERR-006');
  return row;
}
