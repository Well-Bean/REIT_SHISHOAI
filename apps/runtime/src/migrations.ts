/** 連番のマイグレーション（DBP-13）。出した後の行は直さず、後ろに足す。列の定義は DB設計書 TBL-001・003・004・006・007・008・009・012・013。 */
const NOW = `(CAST(unixepoch('subsec')*1000 AS INTEGER))`;

export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
    folder_path TEXT NOT NULL UNIQUE CHECK (length(folder_path) <= 1024),
    default_provider TEXT NOT NULL CHECK (default_provider IN ('claude_code','codex')),
    default_model TEXT,
    reasoning_effort TEXT NOT NULL DEFAULT 'default' CHECK (reasoning_effort IN ('default','low','medium','high','xhigh')),
    permission_mode TEXT NOT NULL DEFAULT 'ask' CHECK (permission_mode IN ('read_only','ask','auto')),
    use_worktree INTEGER NOT NULL DEFAULT 0 CHECK (use_worktree IN (0,1)),
    ignore_patterns TEXT NOT NULL DEFAULT '[".env","*.pem",".ssh"]' CHECK (json_valid(ignore_patterns)),
    preset_id TEXT NOT NULL DEFAULT 'PS-0' CHECK (preset_id IN ('PS-0','PS-1','PS-2','PS-3','PS-4','PS-5')),
    preset_version TEXT NOT NULL DEFAULT '1',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  CREATE INDEX idx_projects_sort ON projects (sort_order, created_at);

  CREATE TABLE threads (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
    provider TEXT NOT NULL CHECK (provider IN ('claude_code','codex')),
    model TEXT,
    reasoning_effort TEXT NOT NULL DEFAULT 'default' CHECK (reasoning_effort IN ('default','low','medium','high','xhigh')),
    permission_mode TEXT NOT NULL DEFAULT 'ask' CHECK (permission_mode IN ('read_only','ask','auto')),
    status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','running','awaiting_approval','completed','failed','stopped')),
    unread INTEGER NOT NULL DEFAULT 0 CHECK (unread IN (0,1)),
    work_path TEXT NOT NULL,
    branch TEXT,
    provider_session_id TEXT,
    continued_from_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    pane_state TEXT CHECK (pane_state IS NULL OR json_valid(pane_state)),
    auto_allow_kinds TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(auto_allow_kinds)),
    last_event_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  CREATE INDEX idx_threads_project ON threads (project_id, last_event_at DESC);
  CREATE INDEX idx_threads_status ON threads (status, unread);

  CREATE TABLE thread_events (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    turn_no INTEGER NOT NULL CHECK (turn_no >= 0),
    kind TEXT NOT NULL CHECK (kind IN ('user_message','assistant_message','thinking','tool_use','diff','approval_request','approval_decision','status','model_change','git_op','error','stop','handoff')),
    payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),
    created_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX uq_thread_events_seq ON thread_events (thread_id, seq);
  CREATE INDEX idx_thread_events_turn ON thread_events (thread_id, turn_no, kind);
  CREATE TRIGGER trg_thread_events_no_update BEFORE UPDATE ON thread_events
    BEGIN SELECT RAISE(ABORT, 'append only'); END;

  CREATE TABLE approvals (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('file_change','command','network')),
    risk TEXT NOT NULL DEFAULT 'normal' CHECK (risk IN ('normal','dangerous')),
    detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired')),
    decided_via TEXT CHECK (decided_via IS NULL OR decided_via IN ('desktop','mobile','service')),
    decided_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX idx_approvals_pending ON approvals (status, created_at);
  CREATE INDEX idx_approvals_thread ON approvals (thread_id, created_at);
  `,
  `
  CREATE TABLE ai_connections (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    provider TEXT NOT NULL UNIQUE CHECK (provider IN ('claude_code','codex')),
    auth_method TEXT NOT NULL DEFAULT 'none' CHECK (auth_method IN ('signin','api_key','none')),
    cli_path TEXT CHECK (length(cli_path) <= 1024),
    cli_version TEXT CHECK (length(cli_version) <= 40),
    version_status TEXT NOT NULL DEFAULT 'not_found' CHECK (version_status IN ('ok','old','unsupported','not_found')),
    login_status TEXT NOT NULL DEFAULT 'unknown' CHECK (login_status IN ('logged_in','logged_out','expired','unknown')),
    plan_label TEXT CHECK (length(plan_label) <= 60),
    api_key_ref TEXT CHECK (length(api_key_ref) <= 100),
    api_key_last4 TEXT CHECK (api_key_last4 IS NULL OR length(api_key_last4)=4),
    checked_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  `,
  `
  CREATE TABLE device_settings (
    id TEXT PRIMARY KEY NOT NULL DEFAULT 'local' CHECK (id='local'),
    model_refresh_enabled INTEGER NOT NULL DEFAULT 1 CHECK (model_refresh_enabled IN (0,1)),
    max_parallel INTEGER NOT NULL DEFAULT 3 CHECK (max_parallel BETWEEN 1 AND 8),
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  INSERT INTO device_settings DEFAULT VALUES;

  CREATE TABLE model_catalog (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    provider TEXT NOT NULL CHECK (provider IN ('claude_code','codex')),
    model_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
    efforts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(efforts)),
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0,1)),
    first_seen_at INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX uq_model_catalog ON model_catalog (provider, model_id);

  CREATE TABLE model_manifests (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    source TEXT NOT NULL UNIQUE CHECK (source IN ('bundled','fetched')),
    file_version TEXT NOT NULL,
    file_updated_at INTEGER NOT NULL,
    body TEXT NOT NULL CHECK (json_valid(body)),
    fetched_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  `,
  `
  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    turn_no INTEGER NOT NULL CHECK (turn_no >= 0),
    folder_path TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('git_ref','copy')),
    ref TEXT NOT NULL,
    after_ref TEXT,
    changes TEXT CHECK (changes IS NULL OR json_valid(changes)),
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX idx_checkpoints_thread ON checkpoints (thread_id, turn_no);
  CREATE INDEX idx_checkpoints_expires ON checkpoints (expires_at);
  `,
  // Skills の入れた記録（要件 DM-21、FR-56）。設計書（DB v1.5）へは未反映（レビュー記録 R-22）
  `
  CREATE TABLE installed_skills (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    provider TEXT NOT NULL CHECK (provider IN ('claude_code','codex')),
    folder_path TEXT NOT NULL CHECK (length(folder_path) <= 1024),
    display_name TEXT,
    description TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL CHECK (length(content_hash)=64),
    source TEXT NOT NULL DEFAULT 'file' CHECK (source IN ('file','operator','maker')),
    installed_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  CREATE UNIQUE INDEX uq_installed_skills ON installed_skills (name, provider);
  `,
  // 見た目とキャラ（DB設計書 TBL-001）。最初から入っているスキンは「新しい」にしない
  `
  ALTER TABLE device_settings ADD COLUMN skin_id TEXT NOT NULL DEFAULT 'aurora' CHECK (length(skin_id) BETWEEN 1 AND 40);
  ALTER TABLE device_settings ADD COLUMN follow_os_theme INTEGER NOT NULL DEFAULT 1 CHECK (follow_os_theme IN (0,1));
  ALTER TABLE device_settings ADD COLUMN character_id TEXT NOT NULL DEFAULT 'shisho' CHECK (character_id IN ('shisho','plain'));
  ALTER TABLE device_settings ADD COLUMN voice_level TEXT NOT NULL DEFAULT 'soft' CHECK (voice_level IN ('strong','soft','off'));
  ALTER TABLE device_settings ADD COLUMN seen_skin_ids TEXT NOT NULL DEFAULT '["aurora","sunrise"]' CHECK (json_valid(seen_skin_ids));
  ALTER TABLE device_settings ADD COLUMN withdrawn_notice_skin_id TEXT;
  `,
  // 今日の段取りの記録（DB設計書 TBL-014）。題名は持たない（SR-17）
  `
  CREATE TABLE today_logs (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    log_date TEXT NOT NULL CHECK (log_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    cards TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cards)),
    selected_kind TEXT CHECK (selected_kind IS NULL OR selected_kind IN ('approval','finished','resume','work_set','sodateai','tsugimo','weekly_review','try_free')),
    selected_order INTEGER CHECK (selected_order IS NULL OR selected_order BETWEEN 0 AND 9),
    completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX idx_today_logs_date ON today_logs (log_date);
  `,
  // 2つの AI で比べる（TBL-005）。base_commit・adopted_commit は Git の隠し参照で戻すための印（設計書との差は architecture.md）
  `
  CREATE TABLE compare_runs (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 20000),
    mode TEXT NOT NULL CHECK (mode IN ('write','read_only')),
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ready','adopted','reverted','cancelled')),
    adopted_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    adopted_at INTEGER,
    base_commit TEXT,
    adopted_commit TEXT,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  CREATE INDEX idx_compare_runs_project ON compare_runs (project_id);
  ALTER TABLE threads ADD COLUMN compare_run_id TEXT REFERENCES compare_runs(id) ON DELETE SET NULL;
  `,
  // 版の案内・計測の同意（TBL-001）。telemetry_asked_at が空なら、まだ聞いていない。
  // first_chat_at・telemetry_delete_pending と telemetry_queue（送る前の数え上げ）は設計書に足す分（architecture.md）
  `
  ALTER TABLE device_settings ADD COLUMN update_channel TEXT NOT NULL DEFAULT 'stable' CHECK (update_channel IN ('stable','beta'));
  ALTER TABLE device_settings ADD COLUMN dismissed_version TEXT CHECK (dismissed_version IS NULL OR length(dismissed_version) <= 20);
  ALTER TABLE device_settings ADD COLUMN telemetry_consent INTEGER NOT NULL DEFAULT 0 CHECK (telemetry_consent IN (0,1));
  ALTER TABLE device_settings ADD COLUMN telemetry_asked_at INTEGER;
  ALTER TABLE device_settings ADD COLUMN anon_device_id TEXT CHECK (anon_device_id IS NULL OR length(anon_device_id)=26);
  ALTER TABLE device_settings ADD COLUMN first_chat_at INTEGER;
  ALTER TABLE device_settings ADD COLUMN telemetry_delete_pending TEXT CHECK (telemetry_delete_pending IS NULL OR length(telemetry_delete_pending)=26);
  CREATE TABLE telemetry_queue (
    event_date TEXT NOT NULL CHECK (event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    feature TEXT NOT NULL CHECK (length(feature) BETWEEN 1 AND 40),
    success INTEGER NOT NULL CHECK (success IN (0,1)),
    count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 0),
    PRIMARY KEY (event_date, feature, success)
  );
  `,
  // 違いを言葉でまとめたもの（API-CMP-06）。設計書はイベントに残すが、会話を増やさないため比べるの行に持つ（architecture.md）
  `
  ALTER TABLE compare_runs ADD COLUMN summary TEXT CHECK (summary IS NULL OR length(summary) <= 2000);
  `,
  // 本人が信頼した Git の設定（D-43）。鍵は置き場と設定・フックの中身から作った値で、中身そのものは持たない。設計書に足す分（architecture.md）
  `
  CREATE TABLE trusted_git_configs (
    fingerprint TEXT PRIMARY KEY CHECK (length(fingerprint) = 64),
    created_at INTEGER NOT NULL DEFAULT ${NOW}
  ) WITHOUT ROWID;
  `,
  // SODATEAI・TSUGIMO の利用状態の写し（TBL-011、DM-6、D-51）。判定はサービスがし、ここは表示のための写し。鍵は持たない（D-28）
  `
  CREATE TABLE service_status (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    service TEXT NOT NULL UNIQUE CHECK (service IN ('sodateai','tsugimo')),
    started INTEGER NOT NULL DEFAULT 0 CHECK (started IN (0,1)),
    plan_status TEXT NOT NULL DEFAULT 'none' CHECK (plan_status IN ('none','free','paid','expired')),
    trial_state TEXT CHECK (trial_state IS NULL OR json_valid(trial_state)),
    checked_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  `,
  // 使い方の設定（TBL-002、DM-14、FR-40・41）。1行だけ。版が1のままなら、まだ使い方が決まっていない（入口が分からない初回）
  `
  CREATE TABLE usage_settings (
    id TEXT PRIMARY KEY NOT NULL DEFAULT 'local' CHECK (id='local'),
    entry TEXT NOT NULL DEFAULT 'unknown' CHECK (entry IN ('shishoai','sodateai','tsugimo','unknown')),
    modes TEXT NOT NULL DEFAULT '["shishoai"]' CHECK (json_valid(modes)),
    dedicated_mode INTEGER NOT NULL DEFAULT 0 CHECK (dedicated_mode IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  INSERT INTO usage_settings DEFAULT VALUES;
  `,
  // AI へのサービスの許可（DM-20、FR-54）。鍵の本体は置き場と資格情報ストアにだけあり、ここには末尾4文字だけ
  `
  CREATE TABLE ai_service_grants (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    service TEXT NOT NULL UNIQUE CHECK (service IN ('sodateai','tsugimo')),
    providers TEXT NOT NULL CHECK (json_valid(providers)),
    key_last4 TEXT NOT NULL CHECK (length(key_last4) <= 4),
    granted_at INTEGER NOT NULL,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  `,
  // 届いた Skills の版（DM-21 に足す、FR-17・FR-57）。配布の目録の版と違えば更新を知らせる。本人が入れたものは null
  `
  ALTER TABLE installed_skills ADD COLUMN release TEXT CHECK (release IS NULL OR length(release) BETWEEN 1 AND 40);
  `,
  // 週のふりかえり（TBL-015、DM-16、FR-47）。Phase 2 の表だが、閉じていても作っておく（開け閉めでデータを消さない、AT-075）
  `
  CREATE TABLE weekly_reviews (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    week_start TEXT NOT NULL UNIQUE CHECK (week_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    done_count INTEGER NOT NULL DEFAULT 0 CHECK (done_count >= 0),
    projects TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(projects)),
    own_edits TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(own_edits)),
    summary TEXT CHECK (summary IS NULL OR length(summary) <= 2000),
    opened_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  `,
  // 利用量の目安（FR-34、API-AI-07）。API キー方式の依頼だけを残す。設計書は会話のイベントに足すが、種類の制約を変えずに済むよう別の表にした（architecture.md）
  `
  CREATE TABLE usage_logs (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    provider TEXT NOT NULL CHECK (provider IN ('claude_code','codex')),
    model TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0),
    output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),
    session_cost_usd REAL,
    created_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX idx_usage_logs_thread ON usage_logs (thread_id, created_at);
  CREATE INDEX idx_usage_logs_month ON usage_logs (provider, created_at);
  ALTER TABLE ai_connections ADD COLUMN usage_limit_usd REAL CHECK (usage_limit_usd IS NULL OR usage_limit_usd > 0);
  `,
  // 作業セット（FR-27・FR-28、TBL-010、DM-5）。PC の中だけ（OQ-7 の仮置き）。プロジェクトを消すと一緒に消える
  `
  CREATE TABLE work_sets (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    instructions TEXT NOT NULL DEFAULT '' CHECK (length(instructions) <= 4000),
    links TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(links)),
    last_opened_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  );
  CREATE INDEX idx_work_sets_project ON work_sets (project_id);
  `,
  // 振り返りの問い（FR-31）。その月に答えた・答えなかったの印だけ。答えの中身は SODATEAI に送り、PC には残さない
  `
  CREATE TABLE reflection_marks (
    month TEXT PRIMARY KEY NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
    trigger TEXT NOT NULL CHECK (trigger IN ('trial_completed','monthly')),
    status TEXT NOT NULL CHECK (status IN ('answered','skipped')),
    marked_at INTEGER NOT NULL
  );
  `,
  // SODATEAI の道具の組から入れたプロジェクトのひな形（D-63②、SR-18、DM-21）。権限モードとモデル名は持たない。作ったプロジェクトはふつうのプロジェクトと同じ
  `
  CREATE TABLE service_presets (
    id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB 'SV-*' AND length(id)=29),
    name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64),
    service TEXT NOT NULL CHECK (service IN ('sodateai')),
    tool_set TEXT CHECK (tool_set IS NULL OR length(tool_set) <= 200),
    release TEXT NOT NULL CHECK (length(release) BETWEEN 1 AND 40),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 40),
    purpose TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 1 AND 80),
    provider TEXT CHECK (provider IS NULL OR provider IN ('claude_code','codex')),
    reasoning_effort TEXT NOT NULL CHECK (reasoning_effort IN ('medium','high')),
    use_worktree INTEGER NOT NULL CHECK (use_worktree IN (0,1)),
    rules_template TEXT NOT NULL CHECK (length(rules_template) BETWEEN 1 AND 4000),
    example TEXT CHECK (example IS NULL OR length(example) BETWEEN 1 AND 200),
    content_hash TEXT NOT NULL CHECK (length(content_hash)=128),
    installed_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  ALTER TABLE projects ADD COLUMN service_preset_id TEXT;
  `,
  // 入手元に「SODATEAI で作った手順」（made）を足す（D-63⑤、DM-21）。CHECK を変えるので表を作り直す
  `
  CREATE TABLE installed_skills_next (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    provider TEXT NOT NULL CHECK (provider IN ('claude_code','codex')),
    folder_path TEXT NOT NULL CHECK (length(folder_path) <= 1024),
    display_name TEXT,
    description TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL CHECK (length(content_hash)=64),
    source TEXT NOT NULL DEFAULT 'file' CHECK (source IN ('file','operator','maker','made')),
    installed_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    release TEXT CHECK (release IS NULL OR length(release) BETWEEN 1 AND 40)
  );
  INSERT INTO installed_skills_next (id, name, provider, folder_path, display_name, description, content_hash, source, installed_at, updated_at, version, release)
    SELECT id, name, provider, folder_path, display_name, description, content_hash, source, installed_at, updated_at, version, release FROM installed_skills;
  DROP TABLE installed_skills;
  ALTER TABLE installed_skills_next RENAME TO installed_skills;
  CREATE UNIQUE INDEX uq_installed_skills ON installed_skills (name, provider);
  `,
  // 契約の状態の細目（H-R03）：解約済み・停止中・支払いの確かめ中・事業者なし・確かめられないを分けて写す。前の写しは次に確かめるまで unknown
  `
  ALTER TABLE service_status ADD COLUMN contract_state TEXT NOT NULL DEFAULT 'unknown'
    CHECK (contract_state IN ('not_started','free','free_result','paid','payment_issue','canceled','suspended','no_tenant','unknown'));
  UPDATE service_status SET plan_status='none' WHERE contract_state='unknown';
  `,
  // 目的から始まる初回体験（FR-59、D-69、DM-24）。1台に1行。前からの利用者（プロジェクトがある）には出さない
  `
  CREATE TABLE first_run (
    id TEXT PRIMARY KEY NOT NULL CHECK (id='local'),
    step TEXT NOT NULL CHECK (step IN ('purpose','request','started','done','skipped')),
    kind TEXT CHECK (kind IS NULL OR kind IN ('writing','web','table','automate','free','sample')),
    goal TEXT NOT NULL DEFAULT '' CHECK (length(goal) <= 1000),
    request TEXT NOT NULL DEFAULT '' CHECK (length(request) <= 8000),
    draft_kind TEXT CHECK (draft_kind IS NULL OR draft_kind IN ('writing','web','table','automate','free','sample')),
    draft_goal TEXT NOT NULL DEFAULT '' CHECK (length(draft_goal) <= 1000),
    reply TEXT NOT NULL DEFAULT '' CHECK (length(reply) <= 8000),
    materials TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(materials)),
    parent_path TEXT CHECK (parent_path IS NULL OR length(parent_path) <= 1024),
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL DEFAULT ${NOW},
    updated_at INTEGER NOT NULL DEFAULT ${NOW},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (step <> 'done' OR (goal='' AND request='' AND draft_goal='' AND reply='' AND materials='[]'))
  );
  INSERT INTO first_run (id, step) SELECT 'local', CASE WHEN EXISTS (SELECT 1 FROM projects) THEN 'skipped' ELSE 'purpose' END;
  `,
  // 二度目の仕事を前回から始める（D-70）。送る前の文（DM-25）、「この仕事は終わり」と「自分で直した」の印
  `
  CREATE TABLE drafts (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX uq_drafts ON drafts (project_id, coalesce(thread_id, ''));
  CREATE INDEX idx_drafts_thread ON drafts (thread_id);
  ALTER TABLE threads ADD COLUMN closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0,1));
  CREATE TABLE thread_marks (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('closed','own_edit')),
    week_start TEXT CHECK (week_start IS NULL OR week_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    marked_at INTEGER NOT NULL,
    CHECK ((kind='own_edit') = (week_start IS NOT NULL))
  );
  CREATE UNIQUE INDEX uq_thread_marks_own ON thread_marks (thread_id, week_start) WHERE kind='own_edit';
  CREATE INDEX idx_thread_marks_at ON thread_marks (kind, marked_at);
  `,
  // SODATEAI の横で AI と話す窓（D-71、DM-26、TBL-027）。モデルは「次に始める会話で使う値」の覚えで、会話のモデルは threads が正
  `
  CREATE TABLE service_panels (
    service TEXT PRIMARY KEY NOT NULL CHECK (service IN ('sodateai')),
    is_open INTEGER NOT NULL DEFAULT 0 CHECK (is_open IN (0,1)),
    width INTEGER NOT NULL DEFAULT 390 CHECK (width BETWEEN 360 AND 520),
    agent TEXT NOT NULL CHECK (agent IN ('claude_code','codex')),
    claude_model TEXT CHECK (claude_model IS NULL OR length(claude_model) BETWEEN 1 AND 100),
    claude_effort TEXT NOT NULL DEFAULT 'default' CHECK (claude_effort IN ('default','low','medium','high','xhigh')),
    codex_model TEXT CHECK (codex_model IS NULL OR length(codex_model) BETWEEN 1 AND 100),
    codex_effort TEXT NOT NULL DEFAULT 'default' CHECK (codex_effort IN ('default','low','medium','high','xhigh')),
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX idx_service_panels_thread ON service_panels (thread_id);
  ALTER TABLE threads ADD COLUMN panel_service TEXT CHECK (panel_service IS NULL OR panel_service IN ('sodateai'));
  `,
  // 作業フォルダの外にあるスキルの道具の置き場のうち、本人が続けて使ってよいとしたもの（D-79）。プロジェクトごと
  `
  ALTER TABLE projects ADD COLUMN tool_places TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tool_places));
  `,
];
