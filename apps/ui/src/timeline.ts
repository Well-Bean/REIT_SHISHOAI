/** 会話のイベントを、画面に並べる形にまとめる。表示に関わらない純粋な計算だけを置く。 */
import { PANEL_DRAFTS, PANEL_NOTE, PANEL_STEPS, type PanelAsk, type PanelBlock, type PanelDraftKind, type PanelStep } from '#contracts/dto';
import type { ApprovalKind, EffortChoice, EventPayloads, ProviderId, ThreadEvent } from '#contracts/dto';

/** 返事ができるまでの進み具合（FR-61）。since は、待ち始めたときの時刻（ミリ秒） */
export interface Progress {
  now: PanelStep | 'send' | 'reply';
  done: readonly DoneStep[];
  since: number;
}
/** 済んだこととして残すもの。書いたことは、会話の「右の画面に書きました」の行で分かる */
const DONE_STEPS = ['read', 'find', 'open'] as const satisfies readonly PanelStep[];
type DoneStep = (typeof DONE_STEPS)[number];
const isDoneStep = (step: string): step is DoneStep => (DONE_STEPS as readonly string[]).includes(step);

export type TimelineItem = { key: string } & (
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
  | { type: 'tool'; name: string; summary: string }
  | { type: 'wrote'; kind: PanelDraftKind; draftId: string }
  | { type: 'blocked'; reason: PanelBlock }
  /** 押すだけで答えられる問い（D-76③）。open は、まだ答えていない */
  | { type: 'asked'; ask: PanelAsk; open: boolean }
  | { type: 'changed'; count: number }
  | { type: 'decision'; kind: ApprovalKind; approved: boolean; byUser: boolean }
  | { type: 'model'; model: string | null; effort: EffortChoice; gone?: string }
  | { type: 'handoff'; from: ProviderId; title: string }
  | { type: 'git'; done: EventPayloads['git_op'] }
  | { type: 'progress'; progress: Progress }
  | { type: 'queued' }
  | { type: 'stopped'; byUser: boolean }
  | { type: 'error'; code: string; messageId: string | null; params?: Record<string, string> }
);

export function toTimeline(events: readonly ThreadEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  /** 横の窓の AI が右の画面に書いた印。1つの返事で同じ下書きは1行にまとめる（FR-62） */
  const marks = new Set<string>();
  const replies = new Map<string, TimelineItem & { type: 'assistant' }>();
  for (const event of events) {
    const key = String(event.seq);
    switch (event.kind) {
      case 'user_message':
        // 答えたあと・次の話に進んだあとの問いは、もう押せない
        for (const item of items) if (item.type === 'asked') item.open = false;
        // AI のほうから話しかけるきっかけは、本人の文ではないので出さない
        if (!event.payload.auto) items.push({ key, type: 'user', text: event.payload.text });
        break;
      case 'assistant_message': {
        const known = replies.get(event.payload.itemId);
        if (known) known.text += event.payload.delta;
        else {
          const item = { key, type: 'assistant' as const, text: event.payload.delta };
          replies.set(event.payload.itemId, item);
          items.push(item);
        }
        break;
      }
      case 'tool_use': {
        const { name, summary } = event.payload;
        if (name === PANEL_NOTE.doing) break;
        if (name === PANEL_NOTE.asked) {
          for (const item of items) if (item.type === 'asked') item.open = false;
          items.push({ key, type: 'asked', ask: JSON.parse(summary) as PanelAsk, open: true });
          break;
        }
        if (name !== PANEL_NOTE.wrote && name !== PANEL_NOTE.blocked) {
          items.push({ key, type: 'tool', name, summary });
          break;
        }
        const mark = `${event.turnNo} ${name} ${summary}`;
        if (marks.has(mark)) break;
        marks.add(mark);
        const [kind, draftId] = summary.split(':');
        if (name === PANEL_NOTE.blocked) items.push({ key, type: 'blocked', reason: summary as PanelBlock });
        else if (Object.hasOwn(PANEL_DRAFTS, kind!) && draftId) items.push({ key, type: 'wrote', kind: kind as PanelDraftKind, draftId });
        break;
      }
      case 'diff':
        items.push({ key, type: 'changed', count: event.payload.files.length });
        break;
      case 'approval_decision': {
        const { kind, decision, by } = event.payload;
        items.push({ key, type: 'decision', kind, approved: decision === 'approve', byUser: by === 'user' });
        break;
      }
      case 'model_change': {
        const { model, reasoningEffort: effort, gone } = event.payload;
        // 続けて選び直したら、最後の1つだけを出す
        if (items.at(-1)?.type === 'model' && !gone) items.pop();
        items.push({ key, type: 'model', model, effort, ...(gone && { gone }) });
        break;
      }
      case 'git_op':
        items.push({ key, type: 'git', done: event.payload });
        break;
      case 'handoff':
        items.push({ key, type: 'handoff', from: event.payload.fromProvider, title: event.payload.fromTitle });
        break;
      case 'status':
        // 順番が来たら「待っています」を消す
        if (items.at(-1)?.type === 'queued') items.pop();
        if (event.payload.queued) items.push({ key, type: 'queued' });
        break;
      case 'stop':
        if (items.at(-1)?.type === 'queued') items.pop();
        items.push({ key, type: 'stopped', byUser: event.payload.reason === 'user' });
        break;
      case 'error':
        items.push({ key, type: 'error', ...event.payload });
        break;
      case 'thinking':
      case 'approval_request':
        break;
    }
  }
  return items;
}

/** いまの依頼で、AI がしていることと、もう済んだこと。考えの中身そのものは出さない（道具の名前や ID が混ざるため、SR-22） */
export function toProgress(events: readonly ThreadEvent[]): Progress {
  const from = events.findLastIndex((e) => e.kind === 'user_message');
  let now: Progress['now'] = 'think';
  const done = new Set<DoneStep>();
  const move = (next: Progress['now']) => {
    if (next !== now && isDoneStep(now)) done.add(now);
    now = next;
  };
  for (const event of events.slice(from + 1)) {
    if (event.kind === 'assistant_message') move('reply');
    else if (event.kind === 'thinking') move('think');
    else if (event.kind === 'tool_use') move((event.payload.name === PANEL_NOTE.doing && PANEL_STEPS.find((s) => s === event.payload.summary)) || 'think');
  }
  return { now, done: [...done], since: Date.parse(events[from]?.createdAt ?? '') || Date.now() };
}

/** 依頼の番号と、最初の1行 */
export function requests(events: readonly ThreadEvent[]): { turnNo: number; text: string }[] {
  return events.flatMap((e) => (e.kind === 'user_message' && !e.payload.auto ? [{ turnNo: e.turnNo, text: e.payload.text.trim().split('\n')[0]!.slice(0, 40) }] : []));
}
