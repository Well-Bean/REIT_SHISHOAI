/**
 * Skills（SKILL.md）の形の決まり（要件 2.4.18・SR-20）。Claude Code と Codex の両方で使える形だけを通す。
 * 文字列だけを扱い、ファイルには触らない。画面・Runtime・つく～る（FR-58）が同じ決まりを使う。
 */

/** 英小文字・数字・ハイフン。先頭と末尾にハイフンを置かず、続けない */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
/** 取り込める大きさ（SR-20、暫定） */
export const SKILL_LIMITS = { totalBytes: 20 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, files: 500 } as const;
/** 書き出した形でよく使われる、ほかとぶつかりやすい名前 */
const GENERIC_NAMES = new Set(['instructions', 'skill', 'skills', 'default', 'main', 'index', 'readme']);

export type SkillProblem = 'no_frontmatter' | 'no_name' | 'bad_name' | 'no_description' | 'long_description';

export interface SkillFrontmatter {
  name: string | null;
  description: string | null;
  /** 先頭の --- から閉じる --- まで（無ければ空） */
  raw: string;
  body: string;
}

const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** 先頭の YAML から name と description だけを読む。続きの行（字下げ）と引用符に対応する */
export function parseFrontmatter(text: string): SkillFrontmatter {
  const source = text.replace(/^﻿/, '');
  const fence = FENCE.exec(source);
  if (!fence) return { name: null, description: null, raw: '', body: source };
  const fields = new Map<string, string>();
  let current: string | null = null;
  for (const line of fence[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (field) {
      current = field[1]!;
      fields.set(current, field[2]!.trim());
    } else if (current && /^[ \t]+\S/.test(line)) {
      fields.set(current, `${fields.get(current)} ${line.trim()}`.trim());
    } else current = null;
  }
  const value = (key: string): string | null => {
    const raw = fields.get(key);
    if (raw === undefined) return null;
    const text = raw.replace(/^[>|][+-]?\s*/, '');
    const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
    const unquoted = quoted ? (quoted[1] === "'" ? quoted[2]!.replaceAll("''", "'") : quoted[2]!.replaceAll('\\"', '"')) : text;
    return unquoted.trim() || null;
  };
  return { name: value('name'), description: value('description'), raw: fence[0], body: source.slice(fence[0].length) };
}

export function checkName(name: string): SkillProblem | null {
  if (name === '') return 'no_name';
  return name.length <= SKILL_NAME_MAX && SKILL_NAME.test(name) ? null : 'bad_name';
}

/** 問題が無ければ空。並びは直してほしい順 */
export function checkSkill(meta: Pick<SkillFrontmatter, 'name' | 'description' | 'raw'>): SkillProblem[] {
  if (!meta.raw) return ['no_frontmatter'];
  const problems: SkillProblem[] = [];
  const name = checkName(meta.name ?? '');
  if (name) problems.push(name);
  if (!meta.description) problems.push('no_description');
  else if (meta.description.length > SKILL_DESCRIPTION_MAX) problems.push('long_description');
  return problems;
}

export function isGenericName(name: string): boolean {
  return GENERIC_NAMES.has(name);
}

/** 英数字だけを残して名前の候補にする。作れなければ null */
export function toSkillName(text: string): string | null {
  const name = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_NAME_MAX)
    .replace(/-+$/, '');
  return name && !isGenericName(name) && SKILL_NAME.test(name) ? name : null;
}

/** SKILL.md の name だけを書き換える。ほかの行と本文はそのまま残す */
export function renameSkill(text: string, name: string): string {
  if (checkName(name)) throw new Error(`bad skill name: ${name}`);
  return setField(text, 'name', name);
}

/** SKILL.md の description を書き換える。改行と引用符は YAML の二重引用符で包む */
export function describeSkill(text: string, description: string): string {
  const value = description.replace(/\s+/g, ' ').trim().slice(0, SKILL_DESCRIPTION_MAX);
  return setField(text, 'description', JSON.stringify(value));
}

/** 先頭の YAML の1項目だけを置き換える（続きの行も含めて）。無ければ先頭に足す */
function setField(text: string, key: string, value: string): string {
  const source = text.replace(/^\uFEFF/, '');
  const fence = FENCE.exec(source);
  if (!fence) return `---\n${key}: ${value}\n---\n${source}`;
  const lines = fence[1]!.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (at >= 0) {
    let end = at + 1;
    while (end < lines.length && /^[ \t]+\S/.test(lines[end]!)) end++;
    lines.splice(at, end - at, `${key}: ${value}`);
  } else lines.unshift(`${key}: ${value}`);
  const eol = fence[0].includes('\r\n') ? '\r\n' : '\n';
  return `---${eol}${lines.join(eol)}${eol}---${eol}${source.slice(fence[0].length)}`;
}

/** ChatGPT から書き出したときに入る、中身の無い説明か（AI がいつ使うか判断できない） */
export function isPlaceholderDescription(description: string): boolean {
  return /^Default instructions for the\b.*\bplugin\./i.test(description.trim());
}
