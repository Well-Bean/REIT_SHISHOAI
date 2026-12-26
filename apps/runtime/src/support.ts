/**
 * ヘルプの問い合わせ（FR-24、F-HLP-02、AT-022）。
 * 診断情報は本人が画面で中身を見て選んだ種類だけを、ここで作り直して添える（画面から届いた値は使わない）。
 * 会話の中身・フォルダ名は、どの種類にも入れない。
 */
import { release } from 'node:os';
import type { AiConnection } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { DiagnosticKey } from '#contracts/service';
import { send } from './http.ts';
import type { Store } from './store.ts';

export interface Diagnostic {
  key: DiagnosticKey;
  label: string;
  value: string;
}

const METHODS: Record<AiConnection['authMethod'], string> = { signin: 'サインイン', api_key: 'API キー', none: 'つなぎ方が未設定' };
const LABELS: Record<DiagnosticKey, string> = { app: 'SHISHOAI の版', os: 'OS', ai: 'AI の状態', errors: '直近のエラー' };

export class Support {
  readonly #deps: { store: Store; version: string; apiUrl: string | null; ais: () => AiConnection[] };

  constructor(deps: { store: Store; version: string; apiUrl: string | null; ais: () => AiConnection[] }) {
    this.#deps = deps;
  }

  /** API-HLP-01。画面で中身を見せて選んでもらう */
  diagnostics(): Diagnostic[] {
    const { version, store, ais } = this.#deps;
    const os = `${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : process.platform} ${release()} ${process.arch}`;
    const ai = ais()
      .map((a) => `${a.label}：${a.cliVersion ?? '見つからない'}・${METHODS[a.authMethod]}・${a.usable ? '使える' : '使えない'}`)
      .join(' / ');
    // エラーは番号と時刻だけ（文言の差し込みには名前が入ることがある）
    const errors = store
      .recentErrors(5)
      .map((e) => `${e.code}（${new Date(e.at).toISOString()}）`)
      .join(' / ');
    const value: Record<DiagnosticKey, string> = { app: version, os, ai: ai || 'なし', errors: errors || 'なし' };
    return (Object.keys(LABELS) as DiagnosticKey[]).map((key) => ({ key, label: LABELS[key], value: value[key] }));
  }

  /** API-HLP-02。送れなければ ERR-129（入力は画面に残る） */
  async send(body: string, email: string, keys: readonly DiagnosticKey[]): Promise<void> {
    const { apiUrl } = this.#deps;
    if (!apiUrl) throw new AppError('ERR-129');
    const chosen = new Set(keys);
    const diagnostics = this.diagnostics().filter((d) => chosen.has(d.key));
    let ok = false;
    try {
      ok = (await send(`${apiUrl}/inquiries`, 'POST', { body, email, diagnostics })).ok;
    } catch {
      ok = false;
    }
    if (!ok) throw new AppError('ERR-129');
  }
}
