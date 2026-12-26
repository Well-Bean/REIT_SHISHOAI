/**
 * ししょーの記録の写しを、本人の RAG から作り直す（キャラ設計 7章・AIR-10②・D-40）。
 * 写すのは「公開・機密なし・有効・確認済み」の記録だけ。家族の話を含む記録と、RAG の運用そのものの記録は外す。
 * 名前は「ししょー」に置き換える。RAG 本体と文字起こしは、リポジトリにも配布物にも入れない。
 *
 * 実行：SHISHOAI_PERSONA_NAMES に本人の名前（1行に1つ。姓名・姓・名など）を入れて、
 *       node scripts/persona-records.ts <RAG の SQLite ファイル>
 * 出力：resources/persona/shisho-records.json
 */
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export interface RagRecord {
  record_id: string;
  record_type: string;
  title: string;
  canonical_statement: string;
  interpretation: string;
  applicable_conditions: string;
  exception_conditions: string;
  visibility: string;
  sensitivity: string;
  status: string;
  confidence: string;
}

export interface PersonaRecord {
  id: string;
  type: string;
  title: string;
  statement: string;
  when: string;
  caution?: string;
}

/** 家族の話（キャラ設計 6章）。この語を含む記録は丸ごと外す */
export const FAMILY = /家族|妻|嫁|娘|息子|父|母|子ども|子供|親族/;

/** RAG の作り方・運用の記録。会話のししょーらしさには関わらないので外す */
const ABOUT_RAG = new Set([
  'ai_view_000001',
  'boundary_000014',
  'decision_rule_000005',
  'preference_000004',
  'preference_000007',
  'privacy_rule_000003',
  'technology_view_000006',
]);

/** 中身の無い決まり文句の例外 */
const NO_EXCEPTION = /^(例外条件は、現在の情報源では確認されていない。|特になし。)$/;

/**
 * 本人の名前を「ししょー」に置き換える。名前はリポジトリに入れず、実行のときに環境変数で渡す（AT-063 の一覧と同じ扱い）。
 * 長い名前から先に置き換える。
 */
export function renamer(names: readonly string[]): (text: string) => string {
  const ordered = [...names].sort((a, b) => b.length - a.length);
  return (text) => ordered.reduce((out, name) => out.replaceAll(name, 'ししょー'), text).trim();
}

/** 記録の ID の頭に付いている、持ち主を示す文字を外す */
const plainId = (id: string): string => id.replace(/^[^_]+_/, '');

export function distill(rows: readonly RagRecord[], names: readonly string[]): PersonaRecord[] {
  const rename = renamer(names);
  return rows
    .filter((r) => r.visibility === 'public' && r.sensitivity === 'none' && r.status === 'active' && r.confidence === 'confirmed')
    .filter((r) => !ABOUT_RAG.has(plainId(r.record_id)))
    .filter((r) => !FAMILY.test([r.title, r.canonical_statement, r.applicable_conditions, r.exception_conditions].join('\n')))
    .map((r) => {
      const out: PersonaRecord = { id: plainId(r.record_id), type: r.record_type, title: rename(r.title), statement: rename(r.canonical_statement), when: rename(r.applicable_conditions) };
      const caution = rename(r.exception_conditions);
      if (caution && !NO_EXCEPTION.test(caution)) out.caution = caution;
      return out;
    });
}

if (import.meta.main) {
  const source = process.argv[2];
  const names = (process.env['SHISHOAI_PERSONA_NAMES'] ?? '').split(/\r?\n|,/).map((n) => n.trim()).filter((n) => n.length >= 2);
  if (!source || names.length === 0) {
    console.error('使い方：SHISHOAI_PERSONA_NAMES=<本人の名前。1行に1つ> node scripts/persona-records.ts <RAG の SQLite ファイル>');
    process.exit(1);
  }
  const db = new DatabaseSync(source, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT record_id, record_type, title, canonical_statement, interpretation, applicable_conditions, exception_conditions, visibility, sensitivity, status, confidence
       FROM records ORDER BY record_type, record_id`,
    )
    .all() as unknown as RagRecord[];
  const records = distill(rows, names);
  const left = names.filter((n) => JSON.stringify(records).includes(n));
  if (left.length > 0) throw new Error('名前が残っています。SHISHOAI_PERSONA_NAMES を確かめてください');
  const note = '本人の RAG のうち、公開・機密なし・有効・確認済みの記録の写し（scripts/persona-records.ts で作り直す）。身内の話と RAG の運用の記録は外し、名前は「ししょー」にした。MIT の対象外（OQ-23）';
  writeFileSync('resources/persona/shisho-records.json', `${JSON.stringify({ note, records }, null, 2)}\n`);
  console.log(`${records.length} 件を写しました（元の記録 ${rows.length} 件）`);
}
