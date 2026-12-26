/**
 * 目的から始まる初回体験（FR-59、D-69）。「やりたいこと」→ 依頼の確認 → 作業 → 成果の確認 の1本の道。
 * 目的の例・依頼の組み立て・いまの段の決め方を、画面と Runtime の両方がここだけから使う（画面に依頼文を書き写さない）。
 */
import file from '../../../resources/first-run.json' with { type: 'json' };
import type { FileChange, PresetId, ThreadStatus } from './dto.ts';

export const FIRST_RUN_KINDS = ['writing', 'web', 'table', 'automate', 'free', 'sample'] as const;
export type FirstRunKind = (typeof FIRST_RUN_KINDS)[number];
/** 手順の覚え（DM-24）。作業がどうなったかは会話の状態から決めるので、ここには持たない */
export const FIRST_RUN_STEPS = ['purpose', 'request', 'started', 'done', 'skipped'] as const;
export type FirstRunStep = (typeof FIRST_RUN_STEPS)[number];

export interface FirstRunTheme {
  id: FirstRunKind;
  presetId: PresetId;
  label: string;
  detail: string;
  placeholder: string;
  /** 作業する場所の名前の既定（目的の文から作れないとき） */
  folder: string;
  makes: string;
  asks: readonly string[];
  /** 見本の目的（作り物だと分かる文） */
  sample?: string;
}
export const FIRST_RUN_THEMES = file.items as readonly FirstRunTheme[];
/** 初回に作るフォルダのルール（AGENTS.md）。書き換えの要る（　）の雛形は入れない：AI が例を事実と取り違えないため */
export const FIRST_RUN_RULES: string = file.rules;
export const FIRST_RUN_LIMITS = { goal: 1000, request: 8000, materials: 20, materialBytes: 100 * 1024 * 1024 } as const;
/** 成果の確認で、画面の中に中身を出す文章のファイル */
export const TEXT_FILE = /\.(txt|md|markdown)$/i;
/** 本人が選んだ資料の写しを入れるフォルダ */
export const MATERIALS_FOLDER = '資料';

export interface FirstRun {
  step: FirstRunStep;
  kind: FirstRunKind | null;
  /** 本人が書いた言葉のまま */
  goal: string;
  /** 送る依頼の本文（本人が直したもの） */
  request: string;
  /** いまの依頼を作ったときの目的。目的を変えて戻ってきたとき、古い依頼を黙って送らないために比べる */
  draft: { kind: FirstRunKind; goal: string } | null;
  /** 成果の確認・もう一度頼む で書きかけの文 */
  reply: string;
  /** 本人が選んだ資料（元のファイルの場所）。始めるときに写しを作るだけで、元は変えない */
  materials: readonly string[];
  /** これから作る場所。始めたあと・まだ決まらないときは null */
  place: { path: string; chosen: boolean } | null;
  projectId: string | null;
  threadId: string | null;
  /** 会話が、前の会話から別の AI に引き継いだものか */
  continued: boolean;
  version: number;
}

/** できたもの。別の AI に引き継いでいれば、前の会話で作ったものも合わせる */
export interface FirstRunResult {
  /** 本人に見せるファイル。資料の写しと、AI の決まりや設定のファイルは入れない。最後に変わったものから順に並べる */
  files: FileChange[];
  /** 最後の依頼で変わったファイルの名前 */
  latest: string[];
  /** AI が変えた、資料の写し・決まりや設定のファイル。成果とは別に知らせる */
  guarded: string[];
  /** 1度でも作業が終わっている（いまの内容で終えられる） */
  finishable: boolean;
}

export function themeOf(kind: FirstRunKind): FirstRunTheme {
  return FIRST_RUN_THEMES.find((t) => t.id === kind)!;
}

/** 目的から依頼の下書きを組み立てる。AI は呼ばない（D-16）。本人の言葉はそのまま入れ、書かれていないことを足さない（D-69②） */
export function buildRequest(kind: FirstRunKind, goal: string, materials: boolean): string {
  const theme = themeOf(kind);
  const say = file.request;
  goal = theme.sample ?? goal;
  return [
    `${say.goal}\n${goal.trim()}`,
    `${say.makes}\n${theme.makes}`,
    theme.asks.length > 0 && `${say.asks}\n${theme.asks.map((a) => `- ${a}`).join('\n')}`,
    // 見本は資料の話をしない
    !theme.sample && (materials ? say.materials : say.noMaterials),
    say.honest,
    say.save,
  ].filter(Boolean).join('\n\n');
}

/** 資料を足した・外したとき、本人が直した文は残して、資料の1行だけを入れ替える */
export function withMaterials(request: string, materials: boolean): string {
  const [from, to] = materials ? [file.request.noMaterials, file.request.materials] : [file.request.materials, file.request.noMaterials];
  if (request.includes(from)) return request.replace(from, () => to);
  return !materials || request.includes(to) ? request : `${request}\n\n${to}`;
}

/**
 * 目的の画面から確認へ進むとき、前の依頼をどうするか。
 * keep：目的が同じなので、直した依頼をそのまま使う／new：目的から作り直す（直していない）／ask：目的も依頼も変わっているので本人が選ぶ
 */
export function draftPlan(run: Pick<FirstRun, 'draft' | 'request'>, kind: FirstRunKind, goal: string): 'keep' | 'new' | 'ask' {
  const { draft, request } = run;
  if (!draft || !request.trim()) return 'new';
  if (draft.kind === kind && draft.goal === goal) return 'keep';
  return withMaterials(request, false) === buildRequest(draft.kind, draft.goal, false) ? 'new' : 'ask';
}

/** 画面に出す段。null は初回の案内を出さない（終わった・飛ばした） */
export type FirstRunStage = 'purpose' | 'request' | 'running' | 'review' | 'retry';
export function firstRunStage(run: Pick<FirstRun, 'step' | 'threadId' | 'continued'> | null, status: ThreadStatus | null): FirstRunStage | null {
  if (!run || run.step === 'done' || run.step === 'skipped') return null;
  if (run.step !== 'started') return run.step;
  switch (run.threadId === null ? null : status) {
    case 'running':
    case 'awaiting_approval':
      return 'running';
    case 'completed':
      return 'review';
    case 'failed':
    case 'stopped':
      return 'retry';
    default:
      // 別の AI に引き継いだだけで、まだ頼んでいない。最初の依頼に戻さず、できたものを見せて続きを書いてもらう
      if (run.threadId !== null && run.continued) return 'review';
      // 会話を消した・作ったが送れていない。書いた依頼から始め直せる
      return 'request';
  }
}
