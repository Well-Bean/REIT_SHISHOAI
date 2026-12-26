/** 共通エラーコード（API設計書）。使い始めたものから足す。 */
import type { FieldIssue } from './schema.ts';

export const ERRORS = {
  'ERR-001': { status: 400, title: '必須項目がありません', messageId: 'MSG-E-001' },
  'ERR-002': { status: 400, title: '形式が正しくありません', messageId: 'MSG-E-002' },
  'ERR-003': { status: 400, title: '文字数・数値が範囲外です', messageId: 'MSG-E-003' },
  'ERR-004': { status: 401, title: '接続を確かめられません', messageId: 'MSG-E-007' },
  'ERR-005': { status: 403, title: 'この呼出元からは使えません', messageId: null },
  'ERR-006': { status: 404, title: '対象が見つかりません', messageId: null },
  'ERR-007': { status: 409, title: 'ほかで先に変わりました', messageId: 'error.changed' },
  'ERR-008': { status: 409, title: '今の状態では実行できません', messageId: null },
  'ERR-009': { status: 429, title: '要求が多すぎます', messageId: null },
  'ERR-010': { status: 504, title: '時間がかかっています', messageId: 'MSG-E-006' },
  'ERR-012': { status: 422, title: '同じ要求 ID で中身が違います', messageId: 'MSG-E-007' },
  'ERR-013': { status: 0, title: '接続が切れました', messageId: 'MSG-E-007' },
  'ERR-101': { status: 422, title: 'AI が見つかりません', messageId: 'MSG-E-011' },
  'ERR-102': { status: 422, title: 'AI の版が対応外です', messageId: 'MSG-E-012' },
  'ERR-103': { status: 422, title: 'AI のログインを確かめられません', messageId: 'MSG-E-013' },
  'ERR-104': { status: 422, title: 'API キーが使えません', messageId: 'MSG-E-014' },
  'ERR-105': { status: 429, title: 'AI の利用枠の上限です', messageId: 'MSG-E-015' },
  'ERR-106': { status: 502, title: 'AI が途中で止まりました', messageId: 'MSG-E-016' },
  'ERR-107': { status: 409, title: 'この許可は使えなくなりました', messageId: 'MSG-E-017' },
  'ERR-108': { status: 422, title: 'Git 管理外では比べられません', messageId: 'MSG-E-018' },
  'ERR-109': { status: 422, title: 'Git の操作に失敗しました', messageId: 'MSG-E-019' },
  'ERR-110': { status: 422, title: '秘密らしい文字列があります', messageId: 'MSG-E-020' },
  'ERR-111': { status: 422, title: 'ターミナルを開けません', messageId: 'MSG-E-021' },
  'ERR-112': { status: 409, title: 'その後に別の変更を受けています', messageId: 'MSG-E-022' },
  'ERR-113': { status: 400, title: '使い方を1つ以上選んでください', messageId: 'MSG-E-023' },
  'ERR-134': { status: 502, title: 'AI への許可を出せませんでした', messageId: 'MSG-E-039' },
  'ERR-135': { status: 422, title: 'サービスをまだ始めていません', messageId: 'MSG-E-040' },
  // SHISHOAI 本体とサービスの接続が無い・切れた（D-58②）。もう一度つなぐ案内を出す
  'ERR-136': { status: 428, title: 'サービスとつないでいません', messageId: 'service.link.needed' },
  'ERR-117': { status: 422, title: 'このフォルダには書き込めません', messageId: 'MSG-E-008' },
  'ERR-118': { status: 409, title: 'このフォルダは使われています', messageId: 'MSG-E-009' },
  'ERR-119': { status: 409, title: 'ルールのファイルがほかで変わりました', messageId: 'MSG-E-010' },
  'ERR-126': { status: 422, title: 'このファイルは開けません', messageId: 'MSG-E-038' },
  // 開いたフォルダの Git の設定を、本人がまだ信頼していない（SR-6、D-43）
  'ERR-133': { status: 409, title: 'このフォルダの Git の設定を確かめてください', messageId: 'MSG-E-044' },
  'ERR-132': { status: 422, title: '使える AI がありません', messageId: 'MSG-E-011' },
  // Skills（FR-56、SR-20）。API設計書 v1.5 へは未反映（レビュー記録 R-22）
  'ERR-160': { status: 422, title: 'Skills の形が正しくありません', messageId: 'skills.error.format' },
  'ERR-161': { status: 422, title: 'このファイルは Skills として読めません', messageId: 'skills.error.pack' },
  'ERR-162': { status: 409, title: '同じ名前の Skills がほかにあります', messageId: 'skills.error.foreign' },
  // 作業セットは有料契約の特典（FR-28、MSG-W-009）。params.reason は no_login・no_link（つなぎ直す）・no_paid・unknown（契約を確かめられない）
  'ERR-127': { status: 403, title: '有料契約がありません', messageId: 'MSG-W-009' },
  // SODATEAI に残す理由が空（API-REV-03、MSG-E-027）
  'ERR-116': { status: 400, title: '理由がありません', messageId: 'MSG-E-027' },
  'ERR-121': { status: 502, title: 'SHISHOAI サービスにつながりません', messageId: 'MSG-E-031' },
  // RE:IT アカウント（API-SVC-01〜03、D-28）
  'ERR-120': { status: 401, title: 'RE:IT アカウントのログインが切れました', messageId: 'MSG-E-030' },
  'ERR-122': { status: 401, title: 'ログインできませんでした', messageId: 'MSG-E-032' },
  'ERR-129': { status: 502, title: '問い合わせを送れませんでした', messageId: 'MSG-E-029' },
  'ERR-163': { status: 409, title: '入れた Skills がほかで変わりました', messageId: 'skills.error.changed' },
  // 届いた Skills（FR-57、SR-21）。置き場につながらない／署名・ハッシュが合わない
  'ERR-164': { status: 502, title: 'Skills を受け取れませんでした', messageId: 'skills.error.download' },
  'ERR-165': { status: 422, title: 'Skills が運営の配ったものと確かめられません', messageId: 'skills.error.signature' },
  // 運営が配る Skills（D-54、API-SKL-08〜10）。鍵が無い／控えを開けない／配る前の確かめで止めた／置き場に載せられない
  'ERR-166': { status: 422, title: '署名の鍵がありません', messageId: 'operator.error.noKey' },
  'ERR-167': { status: 422, title: '鍵の控えを開けませんでした', messageId: 'operator.error.backup' },
  'ERR-168': { status: 422, title: '配る前の確かめで止めました', messageId: 'operator.error.screen' },
  'ERR-169': { status: 502, title: '配布の置き場に載せられませんでした', messageId: 'operator.error.upload' },
  'ERR-900': { status: 500, title: '内部エラーです', messageId: 'MSG-E-007' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** RFC 9457 Problem Details（DTO-01） */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  messageId: string | null;
  requestId: string;
  errors?: FieldIssue[];
  params?: Record<string, string>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly params?: Record<string, string>;
  readonly issues?: FieldIssue[];
  /** Runtime が返したエラーの要求 ID。画面の問い合わせ番号（MSG-E-007）で、ログと突き合わせる */
  readonly requestId?: string;
  constructor(code: ErrorCode, extra: { params?: Record<string, string>; issues?: FieldIssue[]; requestId?: string } = {}) {
    super(`${code} ${ERRORS[code].title}`);
    this.name = 'AppError';
    this.code = code;
    this.params = extra.params;
    this.issues = extra.issues;
    this.requestId = extra.requestId;
  }
  /** 内部情報（パス・スタック）は入れない。 */
  toProblem(requestId: string): Problem {
    const { title, status, messageId } = ERRORS[this.code];
    return {
      type: `https://docs.reit-platform.com/errors/${this.code}`,
      title,
      status,
      code: this.code,
      messageId,
      requestId,
      ...(this.issues && { errors: this.issues }),
      ...(this.params && { params: this.params }),
    };
  }
  static from(error: unknown): AppError {
    return error instanceof AppError ? error : new AppError('ERR-900');
  }
}

/** JSON-RPC の error.code。ERR の番号から -32000〜-32099 に割り当てる（001〜→-32001〜、101〜→-32021〜、900→-32099）。 */
export function rpcCode(code: ErrorCode): number {
  const n = Number(code.slice(4));
  if (n === 900) return -32099;
  return -32000 - (n > 100 ? n - 80 : n);
}
