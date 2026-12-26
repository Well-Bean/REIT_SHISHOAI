/** 別の AI に渡す要点（FR-51）。利用枠を使わないよう、AI に頼まずに記録から作る。 */
import { PANEL_NOTE, type PanelAsk, type ThreadEvent } from '#contracts/dto';

const TOTAL = 12_000;
const ONE = 2_000;
const cut = (text: string): string => (text.length > ONE ? `${text.slice(0, ONE)}…（略）` : text);

export function summarize(events: readonly ThreadEvent[]): string {
  const parts: { who: string; id: string; text: string }[] = [];
  const files = new Set<string>();
  for (const e of events) {
    if (e.kind === 'handoff') parts.push({ who: 'それより前', id: '', text: e.payload.summary });
    if (e.kind === 'user_message' && !e.payload.auto) parts.push({ who: '利用者', id: '', text: e.payload.text });
    if (e.kind === 'assistant_message') {
      const last = parts.at(-1);
      if (last?.id === e.payload.itemId) last.text += e.payload.delta;
      else parts.push({ who: 'AI', id: e.payload.itemId, text: e.payload.delta });
    }
    if (e.kind === 'tool_use' && e.payload.name === PANEL_NOTE.asked) {
      const { question, choices } = JSON.parse(e.payload.summary) as PanelAsk;
      parts.push({ who: 'AI', id: '', text: `${question}（${choices.join('／')}）` });
    }
    if (e.kind === 'diff') for (const f of e.payload.files) files.add(f.path);
  }
  // 新しいものから、入るだけ入れる
  const lines: string[] = [];
  let size = 0;
  for (const p of parts.reverse()) {
    const line = `${p.who}：${cut(p.text.trim())}`;
    if ((size += line.length) > TOTAL) break;
    lines.unshift(line);
  }
  const changed = [...files].slice(-50);
  return [...lines, ...(changed.length > 0 ? [`変えたファイル：${changed.join('、')}`] : [])].join('\n\n');
}

export function withHandoff(summary: string, text: string): string {
  return `これは、別の AI との会話の続きです。次の記録を踏まえて、最後の頼みに応えてください。\n\n<これまでの記録>\n${summary}\n</これまでの記録>\n\n頼み：${text}`;
}

/** AI は自分の変更が残っていると思っているので、伝える。 */
export function withRevert(text: string): string {
  return `（利用者が、これまでの変更の一部を元に戻しました。ファイルのいまの中身を確かめてから進めてください。）\n\n${text}`;
}
