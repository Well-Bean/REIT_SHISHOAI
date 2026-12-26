/**
 * Skills を AI の置き場に入れる・更新する・外す（FR-56、要件 2.4.18、SR-20）。
 * 置き場は Provider Adapter が決める。ここは「どこへ」を知らず、「安全に・同じ中身で・自分が入れたものだけ」を受け持つ。
 * 運営の配布（FR-57）と つく～る（FR-58）も、パックを作ってからここを通す。
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { InstalledSkill, ProviderId, SkillConflict, SkillPreview, SkillSource, SkillTarget } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import { checkName, describeSkill, renameSkill, type SkillProblem } from '#core/skill-format';
import { ulid } from '#core/ulid';
import type { ProviderRegistry } from '#providers/adapter';
import { isInside } from './paths.ts';
import { readPack, type PackFile, type PackSkill } from './skill-pack.ts';
import type { Store } from './store.ts';

export interface SkillChoice {
  /** readPack の PackSkill.key */
  key: string;
  /** 入れるときの名前（SKILL.md の name もこれに直す） */
  name: string;
}

/** 名前に関わる問題は、名前を直せば消えるので入れる前の確認から外す */
const NAME_PROBLEMS: readonly SkillProblem[] = ['no_name', 'bad_name'];

export class Skills {
  readonly #store: Store;
  readonly #providers: ProviderRegistry;
  readonly #home: string;
  readonly #log: Logger;
  readonly #detected: (provider: ProviderId) => boolean;

  constructor(deps: { store: Store; providers: ProviderRegistry; home: string; log: Logger; detected: (provider: ProviderId) => boolean }) {
    this.#store = deps.store;
    this.#providers = deps.providers;
    this.#home = deps.home;
    this.#log = deps.log;
    this.#detected = deps.detected;
  }

  list(): InstalledSkill[] {
    return this.#store.listSkills();
  }

  targets(): SkillTarget[] {
    return this.#providers.list().flatMap((a) => {
      const folder = a.skillsFolder(this.#home);
      return folder ? [{ provider: a.provider, label: a.label, detected: this.#detected(a.provider), folder }] : [];
    });
  }

  /** 入れる前に見せる中身（画面の確認用）。どこにも書かない */
  inspect(path: string): SkillPreview {
    const pack = readPack(path);
    const targets = this.targets();
    return {
      exported: pack.exported,
      targets,
      skills: pack.skills.map((skill) => {
        const needsName = skill.generic || checkName(skill.name) !== null;
        const name = needsName ? skill.suggestedName : skill.name;
        return {
          key: skill.key,
          name: skill.name,
          description: skill.betterDescription ?? skill.description,
          displayName: skill.displayName,
          needsName,
          suggestedName: skill.suggestedName,
          problems: skill.problems.filter((p) => !NAME_PROBLEMS.includes(p)),
          fileCount: skill.files.length,
          conflicts: name ? targets.map((t) => ({ provider: t.provider, state: this.conflict(name, t.provider) })) : [],
        };
      }),
    };
  }

  /** 同じ名前のものが置き場にあるか。自分が入れて、そのままのものだけを「ours」とする */
  conflict(name: string, provider: ProviderId): SkillConflict {
    const folder = this.#folder(provider, name);
    if (!existsSync(folder)) return 'none';
    const row = this.#store.listSkillRows(name).find((r) => r.provider === provider);
    if (!row) return 'foreign';
    return hashFolder(folder) === row.contentHash ? 'ours' : 'changed';
  }

  /** パックから選んだ Skills を入れる。ぶつかるものが1つでもあれば、何も書かずに断る */
  install(params: { path: string; items: readonly SkillChoice[]; providers: readonly ProviderId[]; source?: SkillSource }): InstalledSkill[] {
    const pack = readPack(params.path);
    const prepared = params.items.map((item) => {
      const skill = pack.skills.find((s) => s.key === item.key);
      if (!skill) throw new AppError('ERR-006');
      return { skill, name: item.name, files: this.#prepare(skill, item.name) };
    });
    const names = prepared.map((p) => p.name);
    if (new Set(names).size !== names.length) throw new AppError('ERR-160', { params: { reason: 'duplicate' } });
    return this.installFiles(prepared.map((p) => ({ name: p.name, displayName: p.skill.displayName, description: p.skill.betterDescription ?? p.skill.description, files: p.files })), params.providers, params.source ?? 'file');
  }

  /** 中身を用意済みの Skills を入れる（配布・つく～るからも使う共通メソッド） */
  installFiles(
    skills: readonly { name: string; displayName: string | null; description: string; files: readonly PackFile[] }[],
    providers: readonly ProviderId[],
    source: SkillSource,
    release: string | null = null,
  ): InstalledSkill[] {
    const targets = this.targets().filter((t) => providers.includes(t.provider));
    if (targets.length === 0) throw new AppError('ERR-132');
    // 先に全部を確かめる。途中まで入った状態を作らない
    for (const skill of skills) {
      for (const target of targets) {
        const state = this.conflict(skill.name, target.provider);
        if (state === 'foreign') throw new AppError('ERR-162', { params: { 名前: skill.name, 'AI 名': target.label } });
        if (state === 'changed') throw new AppError('ERR-163', { params: { 名前: skill.name, 'AI 名': target.label } });
      }
    }
    for (const skill of skills) {
      const contentHash = hashFiles(skill.files);
      for (const target of targets) {
        const folder = this.#folder(target.provider, skill.name);
        writeSkill(target.folder, folder, skill.files);
        this.#store.saveSkillRow({ name: skill.name, provider: target.provider, folderPath: folder, displayName: skill.displayName, description: skill.description, contentHash, source, release });
        this.#log.info('skills.installed', { provider: target.provider, files: skill.files.length });
      }
    }
    return this.list();
  }

  /** 自分が入れたものだけを外す。ほかで変わっていたら、消さずに断る */
  remove(name: string, providers?: readonly ProviderId[]): InstalledSkill[] {
    const rows = this.#store.listSkillRows(name).filter((r) => !providers || providers.includes(r.provider));
    if (rows.length === 0) throw new AppError('ERR-006');
    for (const row of rows) {
      if (existsSync(row.folderPath) && hashFolder(row.folderPath) !== row.contentHash) {
        throw new AppError('ERR-163', { params: { 名前: name, 'AI 名': this.#providers.get(row.provider)?.label ?? 'AI' } });
      }
    }
    for (const row of rows) {
      rmSync(row.folderPath, { recursive: true, force: true });
      this.#store.deleteSkillRow(name, row.provider);
      this.#log.info('skills.removed', { provider: row.provider });
    }
    return this.list();
  }

  #folder(provider: ProviderId, name: string): string {
    const base = this.#providers.get(provider)?.skillsFolder(this.#home);
    if (!base || checkName(name)) throw new AppError('ERR-160', { params: { reason: 'bad_name' } });
    return join(base, name);
  }

  /** 名前を直した SKILL.md を含む、入れる中身 */
  #prepare(skill: PackSkill, name: string): PackFile[] {
    const nameProblem = checkName(name);
    if (nameProblem) throw new AppError('ERR-160', { params: { reason: nameProblem } });
    const rest = skill.problems.filter((p) => !NAME_PROBLEMS.includes(p));
    if (rest.length > 0) throw new AppError('ERR-160', { params: { reason: rest[0]! } });
    if (name === skill.name && !skill.betterDescription) return skill.files;
    const edit = (text: string) => {
      const renamed = name === skill.name ? text : renameSkill(text, name);
      // 書き出し元の決まり文句のままだと、AI がいつ使うか判断できない
      return skill.betterDescription ? describeSkill(renamed, skill.betterDescription) : renamed;
    };
    return skill.files.map((f) => (f.path === 'SKILL.md' ? { path: f.path, data: Buffer.from(edit(f.data.toString('utf8')), 'utf8') } : f));
  }
}

/** 中身の印。並び順と改行の違いに左右されないよう、パス順に「パス・長さ・中身」をつなぐ */
export function hashFiles(files: readonly PackFile[]): string {
  const hash = createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${f.path}\0${f.data.length}\0`);
    hash.update(f.data);
  }
  return hash.digest('hex');
}

/** 置き場にあるフォルダの印。リンクがあれば必ず「変わった」になるよう、印に混ぜる */
function hashFolder(root: string): string {
  const files: PackFile[] = [];
  const walk = (folder: string, prefix: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) walk(full, rel);
      else if (item.isFile()) files.push({ path: rel, data: readFileSync(full) });
      else files.push({ path: `${rel}\0link`, data: Buffer.alloc(0) });
    }
  };
  if (lstatSync(root).isDirectory()) walk(root, '');
  return hashFiles(files);
}

/** 一時フォルダに書いてから入れ替える。置き場の外には書かない */
function writeSkill(base: string, folder: string, files: readonly PackFile[]): void {
  mkdirSync(base, { recursive: true });
  const temp = join(base, `.shishoai-${ulid()}.tmp`);
  const old = join(base, `.shishoai-${ulid()}.old`);
  try {
    mkdirSync(temp);
    for (const file of files) {
      const target = join(temp, ...file.path.split('/'));
      if (!isInside(temp, target)) throw new AppError('ERR-161', { params: { reason: 'unsafe' } });
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.data, { flag: 'wx' });
    }
    const replacing = existsSync(folder);
    if (replacing) renameSync(folder, old);
    try {
      renameSync(temp, folder);
    } catch (error) {
      // 前の版に戻す
      if (replacing) renameSync(old, folder);
      throw error;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
  }
}
