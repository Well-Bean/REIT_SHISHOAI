/** 画面の試験の前に、たくさんの会話を直に作る共通部品。アプリを動かす前に使う。 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from '#runtime/database';
import { PRESETS } from '#runtime/presets';
import { Store } from '#runtime/store';

const MINUTE = 60_000;

export interface SeedOptions {
  /** 会話の数 */
  threads: number;
  /** 1つの会話に入れる記録の数（依頼と返事を交互に） */
  events: number;
  /** 新しい順に、まだ見ていない会話の数 */
  unread?: number;
}

/** 計測の同意は「協力しない」で答え済みにする。会話の題名は「会話 1」（一番新しい）から。 */
export function seed(root: string, { threads, events, unread = 0 }: SeedOptions): void {
  const folder = join(root, '作業');
  mkdirSync(folder, { recursive: true });
  const db = new Database(join(root, 'data', 'shishoai.db'));
  try {
    const store = new Store(db);
    store.patchTelemetryState({ consent: false, askedAt: Date.now() });
    const project = store.createProject({ name: '試験', folderPath: folder, preset: PRESETS[0]!, presetVersion: '1', provider: 'codex' });
    const now = Date.now();
    db.run(
      `INSERT INTO threads (id, project_id, title, provider, status, unread, work_path, last_event_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1)
       SELECT printf('%026d', i), ?2, '会話 '||i, 'codex', 'completed', i<=?3, ?4, ?5-i*${MINUTE} FROM n`,
      threads, project.id, unread, folder, now,
    );
    db.run(
      `INSERT INTO thread_events (id, thread_id, seq, turn_no, kind, payload, created_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1), e(s) AS (SELECT 1 UNION ALL SELECT s+1 FROM e WHERE s<?2)
       SELECT printf('%026d', (i-1)*?2+s), printf('%026d', i), s, (s+1)/2,
         CASE s%2 WHEN 1 THEN 'user_message' ELSE 'assistant_message' END,
         CASE s%2 WHEN 1 THEN json_object('text', '会話 '||i||' の依頼 '||((s+1)/2))
           ELSE json_object('itemId', 'a'||s, 'delta', '会話 '||i||' の返事 '||(s/2)) END, ?3-i*${MINUTE}
       FROM n CROSS JOIN e`,
      threads, events, now,
    );
  } finally {
    db.close();
  }
}
