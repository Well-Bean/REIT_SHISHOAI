/**
 * SODATEAI の道具の組から入れるプロジェクトのひな形（D-63②、SR-18、SODATEAI D92 (2)）。
 * preset.json の決まった項目だけを読む。権限モードとモデル名は持たない（作ったプロジェクトは「確認してから実行」で始まる）。
 * 項目と長さは SODATEAI の tools/content/environment.ts と同じ（コードは写さず、決まりを揃える、D15）。
 */
import type { Preset, ProviderId } from '#contracts/dto';

const KEYS = new Set(['name', 'purpose', 'provider', 'reasoningEffort', 'useWorktree', 'rulesTemplate', 'example']);
const chars = (v: string) => [...v].length;
const text = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && chars(v.trim()) >= min && chars(v) <= max;

export type ServicePresetBody = Omit<Preset, 'id' | 'source'>;

/** 形が違えば null（何も入れない） */
export function readPreset(data: Uint8Array): ServicePresetBody | null {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (!Object.keys(p).every((k) => KEYS.has(k))) return null;
  if (!text(p.name, 1, 40) || !text(p.purpose, 1, 80) || !text(p.rulesTemplate, 1, 4000)) return null;
  if (!(p.provider === null || p.provider === 'claude_code' || p.provider === 'codex')) return null;
  if (p.reasoningEffort !== 'high' && p.reasoningEffort !== 'medium') return null;
  if (typeof p.useWorktree !== 'boolean') return null;
  if (!(p.example === null || p.example === undefined || text(p.example, 1, 200))) return null;
  return {
    name: p.name.trim(),
    purpose: p.purpose.trim(),
    provider: p.provider as ProviderId | null,
    reasoningEffort: p.reasoningEffort,
    useWorktree: p.useWorktree,
    rulesTemplate: p.rulesTemplate,
    example: typeof p.example === 'string' ? p.example.trim() : null,
  };
}
