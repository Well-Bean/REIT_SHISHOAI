/**
 * ししょー版の会話で、本人の依頼に添える話し方の決まり（D-40・D-49・FR-55）。
 * 中身は、話し方の決まり（shisho.json の style と、声の強さごとの speech）と、本人が公開してよいと確かめた記録の写し（shisho-records.json）。
 * アプリから AI を呼ぶのではなく、本人が頼むときに添えるだけ（D-16）。通常版では何も添えない。
 * コミットのメッセージ・比べるのまとめなど、アプリが作らせる文には添えない（呼ぶ側が渡さない）。
 */
import type { CharacterId, VoiceLevel } from '#contracts/dto';
import records from '../../../resources/persona/shisho-records.json' with { type: 'json' };
import shisho from '../../../resources/persona/shisho.json' with { type: 'json' };

interface PersonaRecord {
  title: string;
  statement: string;
  when: string;
  caution?: string;
}

function recordLine(r: PersonaRecord): string {
  return `- ${r.title}：${r.statement}（場面：${r.when}${r.caution ? `。気をつけること：${r.caution}` : ''}）`;
}

const RECORDS = [...shisho.recordsIntro, '', ...(records.records as PersonaRecord[]).map(recordLine)];

/** 声の強さごとの話し方を、決まりの {speech} の場所に入れる（D-49） */
function shishoStyle(level: VoiceLevel): string {
  const style = shisho.style.flatMap((line) => (line === '{speech}' ? shisho.speech[level] : [line]));
  return [...style, '', ...RECORDS].join('\n');
}

const SHISHO: Record<VoiceLevel, string> = { strong: shishoStyle('strong'), soft: shishoStyle('soft'), off: shishoStyle('off') };

export function styleFor(characterId: CharacterId, voiceLevel: VoiceLevel): string | null {
  return characterId === 'shisho' ? SHISHO[voiceLevel] : null;
}
