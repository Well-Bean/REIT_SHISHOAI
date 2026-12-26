/**
 * AI ごとの差を閉じ込める基本クラス（AIR-2）。
 * 新しい AI はこれを継承し、tests/support/adapter-contract.ts の共通テストを通す。
 */
import type { ApprovalDetail, ApprovalKind, Effort, NewEvent, PermissionMode, ProviderId, TurnUsage } from '#contracts/dto';
import type { CliSpec, Launch, ModelInfo } from './cli.ts';
import type { HostTools } from './host-tools.ts';

/** AI が出してよいイベント。許可・状態・停止は Runtime だけが書く。 */
export type AdapterEvent = Extract<NewEvent, { kind: 'assistant_message' | 'thinking' | 'tool_use' | 'diff' }>;

export interface ApprovalAsk {
  kind: ApprovalKind;
  detail: ApprovalDetail;
  /** OS のシェルの包みを外した中身。危険の判定にだけ使い、人には必ず detail.command の全文を見せる */
  inner?: string;
  /** コマンドが、作業フォルダの外に書けない囲い（OS のサンドボックス）の中で動く */
  sandboxed?: boolean;
}

export interface TurnContext {
  readonly threadId: string;
  readonly workPath: string;
  readonly text: string;
  readonly launch: Launch;
  readonly permissionMode: PermissionMode;
  /** null なら AI の既定 */
  readonly model: string | null;
  readonly effort: Effort | null;
  /** AI に読ませないファイル（FR-7） */
  readonly ignorePatterns: readonly string[];
  /** 話し方の決まり（D-40）。AI ごとのやり方で、依頼に添える。null・無しなら添えない */
  readonly style?: string | null;
  /**
   * 作業フォルダのルールの文（CLAUDE.md・AGENTS.md）。フォルダの設定を読み込ませない AI は、これを指示に添える。
   * 自分でルールのファイルを読む AI は使わない。null・無しなら添えない
   */
  readonly rules?: string | null;
  /** この会話の AI だけに渡す、決まった道具（FR-62）。無ければ渡さない */
  readonly tools?: HostTools | null;
  /** 前回の AI 側のセッション（FR-10） */
  readonly sessionId: string | null;
  /** 「止める」で中断される。中断後はファイルを変えてはならない。 */
  readonly signal: AbortSignal;
  /** AI 側のセッションが決まったら、すぐ知らせる。途中で止めても続きから頼めるようにするため */
  setSession(sessionId: string): void;
  emit(event: AdapterEvent): void;
  /** 依頼が終わったときの使用量（FR-34）。AI が返したときだけ呼ぶ */
  reportUsage?(usage: TurnUsage): void;
  /** コマンドやファイルの変更が1つ終わった。作業フォルダに Git の置き場が増えていないかを確かめる（D-46） */
  stepDone?(): void;
  /** ファイルの変更・コマンド・ネット接続の前に必ず呼ぶ。'approve' 以外では実行しない。 */
  requestApproval(ask: ApprovalAsk): Promise<'approve' | 'deny'>;
}

/**
 * 続きの依頼（AI 側の会話を引き継ぐ）に、話し方の決まりを添える（D-40）。
 * Claude Code・Codex とも、引き継いだ会話では最初の指示を使い続け、途中で足した指示が効かないため。
 * 新しい会話では、AI ごとのシステム側の指示だけで足りるので添えない。
 */
export function withStyle(text: string, style: string | null | undefined, resuming: boolean): string {
  return style && resuming ? `<話し方の決まり>\n${style}\n</話し方の決まり>\n\n${text}` : text;
}

export abstract class ProviderAdapter {
  abstract readonly provider: ProviderId;
  /** 画面に出す名前 */
  abstract readonly label: string;
  /** 本人の PC にある本体。テスト用の AI は持たない */
  readonly cli: CliSpec | null = null;
  /** 1回の依頼を最後まで進める。中断されたら signal.reason を投げる。 */
  abstract runTurn(ctx: TurnContext): Promise<void>;
  /** 使えるモデル。利用枠は使わない */
  async listModels(_launch: Launch): Promise<ModelInfo[]> {
    return [];
  }
  /**
   * 本人全体の Skills の置き場（FR-56、要件 2.4.18）。持たない AI は null。
   * 置き場が変わったら、ここだけを直す。
   */
  skillsFolder(_home: string): string | null {
    return null;
  }
  /** アプリの終了時に子プロセスなどを片づける。 */
  async dispose(): Promise<void> {}
}

export class ProviderRegistry {
  readonly #adapters = new Map<ProviderId, ProviderAdapter>();
  constructor(adapters: readonly ProviderAdapter[]) {
    for (const a of adapters) this.#adapters.set(a.provider, a);
  }
  get(id: ProviderId): ProviderAdapter | undefined {
    return this.#adapters.get(id);
  }
  list(): ProviderAdapter[] {
    return [...this.#adapters.values()];
  }
  async dispose(): Promise<void> {
    await Promise.allSettled(this.list().map((a) => a.dispose()));
  }
}
