/**
 * Skills のパックを読む（FR-56、要件 2.4.18）。zip とフォルダを同じ形（ファイルの一覧）にしてから、SKILL.md を探す。
 * 受け付ける並び：SKILL.md が一番上／<名前>/SKILL.md／skills/<名前>/SKILL.md（ChatGPT から書き出した形と Claude Code のプラグイン）。
 * どれも外側に1段フォルダがあってもよい。読むだけで、どこにも書かない。
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { AppError } from '#contracts/errors';
import { checkSkill, isGenericName, isPlaceholderDescription, parseFrontmatter, SKILL_LIMITS, toSkillName, type SkillProblem } from '#core/skill-format';
import { readZip, safeEntryPath, ZipError, type ZipEntry } from './zip.ts';

export interface PackFile {
  /** スキルのフォルダからの相対パス（区切りは「/」） */
  path: string;
  data: Buffer;
}

export interface PackSkill {
  /** パックの中での場所。入れるときにどれを選んだかの目印 */
  key: string;
  /** SKILL.md にある名前（無ければ空） */
  name: string;
  description: string;
  /** 書き出し元の表示名（ChatGPT の plugin.json など）。無ければ null */
  displayName: string | null;
  /** 書き出し元の紹介文から作り直した説明。元の説明が中身の無い決まり文句のときだけ */
  betterDescription: string | null;
  /** そのまま入れると、ほかとぶつかりやすい名前 */
  generic: boolean;
  /** 名前を直すときの候補。作れなければ null */
  suggestedName: string | null;
  problems: SkillProblem[];
  files: PackFile[];
}

export interface Pack {
  source: 'zip' | 'folder';
  /** ChatGPT から書き出した形か */
  exported: boolean;
  skills: PackSkill[];
}

/** パックの形が正しくないときの理由（ERR-161 の params） */
export type PackProblem = 'not_found' | 'no_skill' | 'broken' | 'unsafe' | 'too_large';

const fail = (reason: PackProblem, entry?: string) => new AppError('ERR-161', { params: { reason, ...(entry && { entry }) } });

export function readPack(path: string): Pack {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    throw fail('not_found');
  }
  if (stat.isSymbolicLink()) throw fail('unsafe');
  if (stat.isDirectory()) return findSkills(readFolder(path), 'folder', basename(path));
  if (stat.isFile() && extname(path).toLowerCase() === '.zip') {
    if (stat.size > SKILL_LIMITS.totalBytes) throw fail('too_large');
    try {
      return findSkills(readZip(readFileSync(path), SKILL_LIMITS), 'zip', basename(path, extname(path)));
    } catch (error) {
      if (!(error instanceof ZipError)) throw error;
      const reason = error.problem === 'too_large' || error.problem === 'too_many' ? 'too_large' : error.problem === 'broken' || error.problem === 'unsupported' || error.problem === 'encrypted' ? 'broken' : 'unsafe';
      throw fail(reason, error.entry ?? undefined);
    }
  }
  throw fail('no_skill');
}

/** フォルダを zip と同じ形で読む。リンクは断り、隠しの管理用フォルダ（.git など）は読まない */
function readFolder(root: string): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let total = 0;
  const walk = (folder: string, prefix: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      if (item.name === '.git' || item.name === '.DS_Store' || item.name === 'node_modules') continue;
      const full = join(folder, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isSymbolicLink()) throw fail('unsafe', rel);
      if (item.isDirectory()) walk(full, rel);
      else if (item.isFile()) {
        const size = lstatSync(full).size;
        total += size;
        if (size > SKILL_LIMITS.fileBytes || total > SKILL_LIMITS.totalBytes) throw fail('too_large', rel);
        if (entries.length >= SKILL_LIMITS.files) throw fail('too_large');
        if (!safeEntryPath(rel)) throw fail('unsafe', rel);
        entries.push({ path: rel, data: readFileSync(full) });
      } else throw fail('unsafe', rel);
    }
  };
  walk(root, '');
  return entries;
}

function findSkills(entries: ZipEntry[], source: Pack['source'], packName: string): Pack {
  // 外側に1段だけフォルダがある zip（「パック名/…」）は、その中を見る
  let files = entries;
  const tops = new Set(files.map((f) => f.path.split('/')[0]));
  if (tops.size === 1 && files.every((f) => f.path.includes('/'))) {
    const [top] = tops;
    packName = top!;
    files = files.map((f) => ({ path: f.path.slice(top!.length + 1), data: f.data }));
  }
  const exported = files.find((f) => f.path === 'plugin.json' || f.path === '.claude-plugin/plugin.json');
  const plugin = exported ? readPlugin(exported.data) : null;

  // 浅いものを優先し、ほかの Skills の中にある SKILL.md は中身の一部として扱う
  const roots = files
    .filter((f) => f.path === 'SKILL.md' || f.path.endsWith('/SKILL.md'))
    .map((f) => f.path.slice(0, -'SKILL.md'.length).replace(/\/$/, ''))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const chosen: string[] = [];
  for (const root of roots) if (!chosen.some((c) => c === '' || root.startsWith(`${c}/`))) chosen.push(root);
  if (chosen.length === 0) throw fail('no_skill');

  const skills = chosen.map((root): PackSkill => {
    const own = files
      .filter((f) => root === '' || f.path.startsWith(`${root}/`))
      .map((f) => ({ path: root === '' ? f.path : f.path.slice(root.length + 1), data: f.data }))
      // 書き出し元の目印は、スキルの中身に入れない
      .filter((f) => root !== '' || (f.path !== 'plugin.json' && !f.path.startsWith('.claude-plugin/')));
    const meta = parseFrontmatter(own.find((f) => f.path === 'SKILL.md')!.data.toString('utf8'));
    const name = meta.name ?? '';
    const generic = isGenericName(name);
    const folderName = root.split('/').at(-1) ?? '';
    const suggestedName = (generic || !name ? null : name) ?? toSkillName(folderName) ?? toSkillName(packName);
    return {
      key: root || '.',
      name,
      description: meta.description ?? '',
      displayName: chosen.length === 1 ? (plugin?.name ?? null) : null,
      betterDescription: chosen.length === 1 && plugin?.description && isPlaceholderDescription(meta.description ?? '') ? plugin.description : null,
      generic,
      suggestedName,
      problems: checkSkill(meta),
      files: own,
    };
  });
  return { source, exported: Boolean(exported), skills };
}

/** 書き出し元の表示名と、紹介文・話しかけ方の例から作る説明 */
function readPlugin(data: Buffer): { name: string | null; description: string | null } | null {
  try {
    const json = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
    const ui = ((json['extensions'] as Record<string, Record<string, Record<string, unknown>>> | undefined)?.['com.openai']?.['interface'] ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const name = text(ui['displayName']) ?? text(json['displayName']);
    const lead = text(ui['longDescription']) ?? text(ui['shortDescription']) ?? text(json['description']);
    const prompts = Array.isArray(ui['defaultPrompt']) ? ui['defaultPrompt'].map(text).filter((p): p is string => p !== null).slice(0, 5) : [];
    const ask = prompts.length > 0 ? `「${prompts.join('」「')}」と頼まれたときに使う。` : '';
    const description = lead || ask ? `${lead ?? ''}${lead && ask ? ' ' : ''}${ask}` : null;
    return { name: name?.slice(0, 100) ?? null, description };
  } catch {
    return null;
  }
}
