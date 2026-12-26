/** 本人の PC に入っている AI の本体（CLI）の扱い方。AI ごとに1つ書く。 */
import type { LoginStatus } from '#contracts/dto';
import type { Env, RunResult } from './process.ts';

export interface CliSpec {
  /** コマンドの名前 */
  readonly bin: string;
  /** 見つけたファイルから、直接起動できる本体を決める。使えなければ null */
  resolve?(file: string, exists: (path: string) => boolean): string | null;
  /** 公式の状態表示。SHISHOAI は資格情報のファイルを読まない（SR-1） */
  readonly statusArgs: readonly string[];
  readonly loginArgs: readonly string[];
  /**
   * 公式の入れ方の1行（本人が「入れる」を押したときに、見える窓で動かす。SHISHOAI は本体を同梱・改変しない）。
   * windows は PowerShell、unix は sh 系で動かす。中身は公式の手順の写しで、画面にもそのまま見せる
   */
  readonly installer: { readonly windows: string; readonly unix: string };
  readStatus(result: RunResult): { loginStatus: LoginStatus; planLabel: string | null };
  /** 本人の環境変数にあると、気づかないうちに API キーで課金されるもの。サインイン方式では渡さない */
  readonly keyVariables: readonly string[];
  /** キーが使えるかを確かめる、お金のかからない問い合わせ */
  keyCheck(apiKey: string): { url: string; headers: Record<string, string> };
}

/** 1回の起動に使うもの */
export interface Launch {
  readonly file: string;
  readonly env: Env;
  /** null ならサインイン方式 */
  readonly apiKey: string | null;
}

export interface ModelInfo {
  id: string;
  label: string;
  description: string;
  isDefault: boolean;
  /** 選べる思考の深さ。AI の言葉のまま */
  efforts: readonly string[];
}

/** 「12月9日 15:00」。秒で受け取る */
export function resumeTime(epochSeconds: number | null | undefined): string {
  if (!epochSeconds) return '数時間後';
  const d = new Date(epochSeconds * 1000);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
