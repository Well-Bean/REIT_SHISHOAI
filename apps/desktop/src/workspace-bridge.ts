/**
 * 作業空間の画面（サービスの Web）に渡す橋渡しの約束（FR-33。SODATEAI 要件 v2.18 D86 (1)）。
 * サービスの画面が呼べるのはこの決まった操作だけで、任意のコマンド・ファイル操作・鍵は渡さない（SR-15）。
 * - requestAi：サービスに置いた依頼の ID（ULID）だけを受け取り、PC の AI にその依頼を取りに行かせる会話を始める
 * - openAiLink：SHISHOAI の「AI とつなぐ」（FR-54）を開く
 * 版2（FR-61・FR-62、D-71、SODATEAI D172）で足したもの。どちらの向きも、決まった名前・ID・版の数だけで、中身の文は渡さない：
 * - onShow・onDraftChanged：横の窓の AI が開く画面を決めた・下書きを書いた、という知らせを受け取る
 * - draftSaved：本人が右の画面で下書きを直して残した
 * - openAiPanel：横の「AI と一緒に」窓を開く
 * 版3（FR-62、D-74、SODATEAI D175）で足したもの：
 * - tellScreen：右の画面がいま出しているもの（画面の番号・段階・項目の名前と数だけ。本人の文は通さない）
 * SHISHOAI の窓の画面に渡す約束（bridge.ts）とは別にし、混ぜない。
 */
import type { ServiceId } from '#contracts/desktop-link';
import { PANEL_SCREENS, PANEL_TOPICS, type PanelScreen, type PanelTopic } from '#contracts/dto';
import type { PanelSight } from '#contracts/panel-sight';

/** 約束の版。サービスの画面は 1 以上なら使う（SODATEAI 要件 v2.18 P3-01） */
export const WORKSPACE_BRIDGE_VERSION = 3;

/** サービスの画面に出す名前（window.shishoaiWorkspace） */
export interface ShishoaiWorkspace {
  readonly version: number;
  readonly service: ServiceId;
  /** 依頼の ID（ULID）だけを渡す。受け付けたら true */
  requestAi(requestId: string): Promise<boolean>;
  /** AI とサービスをつなぐ画面を開く。開けたら true */
  openAiLink(): Promise<boolean>;
  /** 開く画面の知らせを受ける。聞き始める前に届いた最後の1つは、聞き始めたときに渡す。戻り値で聞くのをやめる */
  onShow(listener: (show: ShowScreen) => void): () => void;
  /** 下書きが書かれた知らせを受ける。画面は、その版になるまで読み直す */
  onDraftChanged(listener: (change: DraftChange) => void): () => void;
  /** 本人が下書きを直して残した。受け付けたら true */
  draftSaved(draftId: string, version: number): Promise<boolean>;
  /** 横の「AI と一緒に」窓を開く。開けたら true */
  openAiPanel(topic?: PanelTopic): Promise<boolean>;
  /** 画面・段階が変わった。受け付けたら true */
  tellScreen(sight: PanelSight): Promise<boolean>;
}

export interface ShowScreen {
  screen: PanelScreen;
  id: string | null;
}
export interface DraftChange {
  draftId: string;
  version: number;
}
/** SHISHOAI の窓の画面から、サービスの画面への知らせ */
export type WorkspaceNews = ({ kind: 'show' } & ShowScreen) | ({ kind: 'draftChanged' } & DraftChange);

/** 殻から SHISHOAI の窓の画面への知らせ（サービスの画面には出さない） */
export type WorkspaceRequest = { kind: 'ai'; service: ServiceId; requestId: string } | { kind: 'aiLink'; service: ServiceId } | ({ kind: 'draftSaved'; service: ServiceId } & DraftChange) | { kind: 'aiPanel'; service: ServiceId; topic: PanelTopic } | { kind: 'screen'; service: ServiceId; sight: PanelSight };

export const WORKSPACE_CHANNEL = {
  requestAi: 'shishoai-workspace:request-ai',
  openAiLink: 'shishoai-workspace:open-ai-link',
  draftSaved: 'shishoai-workspace:draft-saved',
  openAiPanel: 'shishoai-workspace:open-ai-panel',
  screen: 'shishoai-workspace:screen',
  /** 殻からサービスの画面へ */
  news: 'shishoai-workspace:news',
} as const;

/** preload にサービスの名前を渡す引数（webPreferences.additionalArguments） */
export const WORKSPACE_ARG = '--shishoai-workspace=';

/** ULID（Crockford の 32 文字、26 桁）。依頼の ID はこの形だけを受ける */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && ULID.test(value);
}
export function draftChangeOf(value: unknown): DraftChange | null {
  const { draftId, version } = (value ?? {}) as Record<string, unknown>;
  return isRequestId(draftId) && Number.isSafeInteger(version) && (version as number) >= 1 ? { draftId, version: version as number } : null;
}
export function topicOf(value: unknown): PanelTopic | null {
  return value === undefined ? 'general' : (PANEL_TOPICS.find((topic) => topic === value) ?? null);
}
/** 知らせを、決めた形だけに写す。知らない名前・形の違う ID は null */
export function newsOf(value: unknown): WorkspaceNews | null {
  const { kind, screen, id } = (value ?? {}) as Record<string, unknown>;
  if (kind === 'draftChanged') {
    const change = draftChangeOf(value);
    return change && { kind, ...change };
  }
  const known = PANEL_SCREENS.find((s) => s === screen);
  if (kind !== 'show' || !known || !(id === null || isRequestId(id))) return null;
  return { kind, screen: known, id };
}

/**
 * 同じ依頼を何度も渡さない・短い間に続けて渡さない・1時間に渡す数を限る（画面の連打やおかしな画面から、会話を次々に作らせない）。
 * 受け付けた依頼はアプリが動いている間ずっと覚える（覚える数は上限まで、古いものから忘れる）。受け付けたら true
 */
export class RequestGate {
  readonly #seen = new Set<string>();
  readonly #recent: number[] = [];
  readonly #gapMs: number;
  readonly #perHour: number;
  readonly #remember: number;

  constructor(gapMs = 2_000, perHour = 10, remember = 1_000) {
    this.#gapMs = gapMs;
    this.#perHour = perHour;
    this.#remember = remember;
  }

  admit(key: string, now: number): boolean {
    while (this.#recent.length > 0 && now - this.#recent[0]! >= HOUR_MS) this.#recent.shift();
    const last = this.#recent.at(-1) ?? Number.NEGATIVE_INFINITY;
    if (this.#seen.has(key) || now - last < this.#gapMs || this.#recent.length >= this.#perHour) return false;
    this.#seen.add(key);
    if (this.#seen.size > this.#remember) this.#seen.delete(this.#seen.values().next().value!);
    this.#recent.push(now);
    return true;
  }
}

const HOUR_MS = 60 * 60_000;
