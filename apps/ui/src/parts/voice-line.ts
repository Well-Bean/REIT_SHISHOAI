/** キャラの一言の見た目（FR-55）。名前と「AI」の印を必ず並べる（AIR-10）。どの画面も、これで出す */
import { h, type Child } from '#ui-kit/vdom';
import type { VoiceLine } from '../voice.ts';

export const VOICE_CSS = `
    .voice { display: flex; gap: 10px; align-items: baseline; width: min(560px, 100%); margin: 0; padding: 12px 16px; border-radius: 16px; background: var(--panel); }
    .voice b { white-space: nowrap; }
    .voice small { padding: 0 6px; font-size: 11px; color: var(--accent-text); background: var(--accent); border-radius: 999px; }
`;

export function voiceView(line: VoiceLine | null): Child {
  return line && h('p', { key: 'voice', class: 'voice' }, h('b', null, line.name), h('small', null, line.mark), h('span', null, line.text));
}
