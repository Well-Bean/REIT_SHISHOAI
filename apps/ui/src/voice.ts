/**
 * キャラの一言（FR-55・AIR-10）。アプリに入れた文言の組から選ぶだけで、AI は呼ばない（D-16）。
 * 一言を出してよい場面はここに並べたものだけ。許可の画面・エラー・AI の成果物には、この関数を使わない。
 */
import type { CharacterId, Settings, VoiceLevel } from '#contracts/dto';
import shisho from '../../../resources/persona/shisho.json' with { type: 'json' };

/**
 * today＝今日の段取りの見出し（.failed は手前の会話が失敗していた）、next＝次の1手カード、stamp＝片づけた手応え（判子）、done＝0件、
 * project＝プロジェクトを作るとき、compare＝2つの AI で比べるとき
 */
export const VOICE_SCENES = ['today', 'today.approval', 'today.resume', 'today.failed', 'next', 'stamp', 'done', 'project', 'compare'] as const;
export type VoiceScene = (typeof VOICE_SCENES)[number];

/** 声の強さごとの出す場面（CD-032）。控えめは今日の段取りと判子だけ */
const LEVELS: Record<VoiceLevel, readonly VoiceScene[]> = {
  strong: VOICE_SCENES,
  soft: ['today', 'today.approval', 'today.resume', 'today.failed', 'stamp', 'done'],
  off: [],
};

interface Persona {
  name: string;
  sample: string;
  lines: Partial<Record<VoiceScene, readonly string[]>>;
}
/** 通常版はキャラなし */
const PERSONAS: Record<CharacterId, Persona | null> = { shisho, plain: null };

export interface VoiceLine {
  name: string;
  /** 本人の発言ではないことを示す印（AIR-10）。常に付ける */
  mark: 'AI';
  text: string;
}

/** seed が同じなら同じ一言（描き直しで変わらないように、日付などを渡す） */
export function voiceLine(
  settings: Pick<Settings, 'characterId' | 'voiceLevel'>,
  scene: VoiceScene,
  seed: number,
  params: Readonly<Record<string, string | number>> = {},
): VoiceLine | null {
  const persona = PERSONAS[settings.characterId];
  if (!persona || !LEVELS[settings.voiceLevel].includes(scene)) return null;
  const lines = persona.lines[scene] ?? persona.lines[scene.split('.')[0] as VoiceScene] ?? [];
  const line = lines[Math.abs(Math.trunc(seed)) % Math.max(lines.length, 1)];
  if (!line) return null;
  return { name: persona.name, mark: 'AI', text: line.replace(/\{([^}]+)\}/g, (_, key: string) => String(params[key] ?? '')) };
}

/** 設定の一覧に出す見本の一言。通常版は null */
export function voiceSample(characterId: CharacterId): VoiceLine | null {
  const persona = PERSONAS[characterId];
  return persona && { name: persona.name, mark: 'AI', text: persona.sample };
}

/** 日ごとに変わる seed（その PC の日付） */
export function daySeed(now = new Date()): number {
  return now.getFullYear() * 400 + now.getMonth() * 32 + now.getDate();
}
