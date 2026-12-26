/**
 * ししょーAIスキルつく～る（FR-58、D-37、2.4.18、SC-20、AT-067）。Phase 2（D-56）。
 * 3つの問い（何を任せたいか・いつ使うか・守ってほしいこと）から、本人の AI に読むだけで SKILL.md の下書きを作らせる。
 * 下書きは形の検証（name・description・大きさ）を通ったものだけ保存でき、FR-56 と同じ仕組み（Skills.installFiles、source=maker）で入れる。
 * 秘密（API キーなど）・個人情報らしい文字列があれば保存の前に知らせ、本人が確かめたときだけ保存する。作ったものは PC の中だけに置く（OQ-46）。
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KeptSkillDraft, ProviderId, SkillDraft, SkillDraftWarning } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import { checkSkill, parseFrontmatter, SKILL_LIMITS } from '#core/skill-format';
import type { ProviderRegistry } from '#providers/adapter';
import type { AiConnections } from './ai-connections.ts';
import { SECRETS } from './rules.ts';
import type { Skills } from './skills.ts';

/** SKILL.md 1つの上限。大きすぎる下書きは保存しない */
export const DRAFT_MAX = 50_000;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+81[-\s]?|0)\d{1,4}[-\s]?\d{1,4}[-\s]?\d{3,4}\b/;

/** 下書きの形と、知らせること。どこにも書かない */
export function checkDraft(text: string): SkillDraft {
  const meta = parseFrontmatter(text);
  const problems: SkillDraft['problems'] = [...checkSkill(meta)];
  if (Buffer.byteLength(text) > Math.min(DRAFT_MAX, SKILL_LIMITS.fileBytes)) problems.push('too_large');
  const warnings: SkillDraftWarning[] = [];
  if (SECRETS.some((re) => re.test(text)) || /(password|passwd|パスワード)\s*[:=：]\s*\S+/i.test(text)) warnings.push('secret');
  if (EMAIL.test(text) || PHONE.test(text)) warnings.push('personal');
  return { text, name: meta.name ?? '', description: meta.description ?? '', problems, warnings };
}

/** AI の返事から SKILL.md だけを取り出す（```で囲まれていれば中身） */
export function extractSkillMd(answer: string): string {
  const fenced = /```(?:markdown|md)?\s*\n([\s\S]*?)\n```/.exec(answer);
  const body = (fenced ? fenced[1]! : answer).trim();
  const start = body.indexOf('---');
  return `${start > 0 ? body.slice(start) : body}\n`;
}

export class SkillMaker {
  readonly #skills: Skills;
  readonly #connections: AiConnections;
  readonly #providers: ProviderRegistry;
  /** AI に頼むときの空のフォルダ（作業フォルダの中身を読ませない） */
  readonly #room: string;
  /** 書きかけ（DM-23）。AI に見せるフォルダの外に置く */
  readonly #file: string;
  readonly #now: () => number;

  constructor(deps: { skills: Skills; connections: AiConnections; providers: ProviderRegistry; home: string; now?: () => number }) {
    this.#skills = deps.skills;
    this.#connections = deps.connections;
    this.#providers = deps.providers;
    this.#room = join(deps.home, 'skill-maker');
    this.#file = join(deps.home, 'skill-maker-draft.json');
    this.#now = deps.now ?? Date.now;
  }

  /** 書きかけ。無い・読めなければ null */
  kept(): KeptSkillDraft | null {
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as Omit<KeptSkillDraft, 'draft'> & { text: string };
      const { text, ...rest } = raw;
      return { ...rest, draft: checkDraft(text) };
    } catch {
      return null;
    }
  }
  /** 直した下書きを残す */
  keep(text: string): SkillDraft {
    const kept = this.kept();
    this.#write({ task: kept?.task ?? '', when: kept?.when ?? '', rules: kept?.rules ?? '', text, triedAt: kept?.triedAt ?? null });
    return checkDraft(text);
  }
  discard(): void {
    rmSync(this.#file, { force: true });
  }
  #write(value: Omit<KeptSkillDraft, 'draft' | 'updatedAt'> & { text: string }): void {
    mkdirSync(join(this.#file, '..'), { recursive: true });
    writeFileSync(this.#file, JSON.stringify({ ...value, updatedAt: new Date(this.#now()).toISOString() }), { mode: 0o600 });
  }

  /** 3つの問いから下書きを作る。押したときだけ AI に頼む */
  async draft({ task, when, rules, provider }: ParamsOf<'skills.draft'>): Promise<SkillDraft> {
    const answer = await this.#ask(provider, draftPrompt(task, when, rules ?? ''));
    const text = extractSkillMd(answer);
    this.#write({ task, when, rules: rules ?? '', text, triedAt: null });
    return checkDraft(text);
  }

  /** 試す：下書きの決まりに沿って、例の依頼に AI がどう答えるかを見る（ファイルは変えない） */
  async tryDraft({ text, prompt, provider }: ParamsOf<'skills.tryDraft'>): Promise<string> {
    const answer = await this.#ask(provider, tryPrompt(text, prompt));
    const kept = this.kept();
    this.#write({ task: kept?.task ?? '', when: kept?.when ?? '', rules: kept?.rules ?? '', text, triedAt: new Date(this.#now()).toISOString() });
    return answer.trim().slice(0, 20_000);
  }

  /** 保存して入れる。形が通らなければ ERR-002、知らせることを確かめていなければ ERR-008 */
  save({ text, providers, confirmWarnings }: ParamsOf<'skills.saveDraft'>) {
    const draft = checkDraft(text);
    if (draft.problems.length > 0) throw new AppError('ERR-002', { issues: [{ field: 'text', code: 'ERR-002' }] });
    if (draft.warnings.length > 0 && !confirmWarnings) throw new AppError('ERR-008');
    const chosen = providers ?? this.#skills.targets().filter((t) => t.detected).map((t) => t.provider);
    const items = this.#skills.installFiles([{ name: draft.name, displayName: null, description: draft.description, files: [{ path: 'SKILL.md', data: Buffer.from(text) }] }], chosen, 'maker');
    // 保存したら書きかけは消す（DM-23）
    this.discard();
    return items;
  }

  /** 本人の AI に、空のフォルダで読むだけで頼む。許可は求めない（何かしようとしたら断る） */
  async #ask(wanted: ProviderId | undefined, text: string): Promise<string> {
    const provider = this.#connections.choose(wanted ?? 'claude_code');
    const adapter = this.#providers.get(provider);
    if (!adapter) throw new AppError('ERR-132', { params: { 'AI 名': provider } });
    const launch = this.#connections.launch(provider);
    mkdirSync(this.#room, { recursive: true });
    let answer = '';
    try {
      await adapter.runTurn({
        threadId: 'skill-maker',
        workPath: this.#room,
        text,
        launch,
        permissionMode: 'read_only',
        model: null,
        effort: null,
        ignorePatterns: [],
        sessionId: null,
        signal: new AbortController().signal,
        setSession: () => {},
        emit: (event) => {
          if (event.kind === 'assistant_message') answer += event.payload.delta;
        },
        requestApproval: async () => 'deny',
      });
    } catch (error) {
      throw error instanceof AppError ? error : new AppError('ERR-106');
    }
    if (!answer.trim()) throw new AppError('ERR-106');
    return answer;
  }
}

function draftPrompt(task: string, when: string, rules: string): string {
  return [
    'Claude Code と Codex の両方で使える Skill の SKILL.md を1つ書いてください。',
    '',
    `任せたいこと：${task}`,
    `使う場面：${when}`,
    `守ってほしいこと：${rules || '（特になし）'}`,
    '',
    '形の決まり：',
    '- 先頭に --- で囲んだ front matter を置き、name と description だけを書く',
    '- name は英小文字・数字・ハイフンだけで64字以内（例：weekly-report）',
    '- description は1024字以内。何をする Skill か、どんなときに使うかを日本語で書く',
    '- 本文には、手順・守ること・出力の形を、やさしい日本語で書く',
    '- パスワード・API キー・個人の名前や連絡先は書かない',
    '',
    '返事は SKILL.md の中身だけにしてください。ファイルを作ったり、コマンドを動かしたりはしないでください。',
  ].join('\n');
}

function tryPrompt(skill: string, prompt: string): string {
  return [
    '次の Skill の決まりに沿って、最後の依頼に答えてください。ファイルを変えたり、コマンドを動かしたりはしないでください。',
    '',
    '--- Skill ここから ---',
    skill.trim(),
    '--- Skill ここまで ---',
    '',
    `依頼：${prompt}`,
  ].join('\n');
}
