/**
 * 運営が配る Skills を、運営の PC の中で作り・確かめ・署名して、配布の置き場へ送る（D-54、FR-57、SR-21、AT-073）。
 * - 署名の秘密鍵（Ed25519）は OS の資格情報ストアにだけ置く。画面・ログ・ファイル・置き場には出さない。
 * - 鍵の控えは、パスワードで包んだ PKCS#8（AES-256）。なくすと新しい Skills に署名できないので、作るときに書き出させる。
 * - 署名する前に、本人の個人情報・実名・秘密らしい文字列を探し、見つかれば止める（SR-21、AIR-10 ⑥）。実名の一覧はリポジトリに入れず、運営が PC に置く。
 * - zip は圧縮せず日時も固定にして、同じ中身ならいつも同じバイト列にする。
 * アプリ（運営の設定）と、つなぎの道具（scripts/skill-sign.ts）が同じものを使う。
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { hasToolSets, type SkillAudience } from '#contracts/desktop-link';
import { AppError } from '#contracts/errors';
import type { SkillUpload, SkillUploaded } from '#contracts/service';
import { readBytes, upload } from './http.ts';
import { SECRETS } from './rules.ts';
import type { SecretStore } from './secret-store.ts';
import { readPack, type PackFile } from './skill-pack.ts';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseFrontmatter, SKILL_LIMITS } from '#core/skill-format';
import { readPreset } from './service-presets.ts';
import { readZip, writeZip } from './zip.ts';

/** 資格情報ストアでの名前（置き場の名前の頭は operator） */
export const OPERATOR_SECRETS = {
  /** 署名の秘密鍵（PKCS#8 の DER を base64） */
  signingKey: 'skills-signing-key',
  /** Cloudflare Access の通行証（サービス用のトークン） */
  accessId: 'access-client-id',
  accessSecret: 'access-client-secret',
  /** 照合する実名の一覧（改行区切り）。リポジトリには入れない */
  names: 'screen-names',
} as const;

/** 控えのパスワードの長さ */
export const BACKUP_PASSWORD = { min: 12, max: 200 } as const;
const BACKUP_MAX = 16 * 1024;

export interface SigningKey {
  /** SPKI の DER を base64（アプリの SKILLS_DIST.publicKey と置き場の SKILLS_PUBLIC_KEY に入れる値） */
  publicKey: string;
  /** PKCS#8 の DER を base64（資格情報ストアにだけ置く） */
  privateKey: string;
}

function checkPassword(password: string): void {
  if (password.length < BACKUP_PASSWORD.min || password.length > BACKUP_PASSWORD.max) {
    throw new AppError('ERR-003', { issues: [{ field: 'password', code: 'ERR-003' }] });
  }
}

function toSigningKey(key: KeyObject): SigningKey {
  if (key.asymmetricKeyType !== 'ed25519') throw new AppError('ERR-167');
  return {
    publicKey: createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: key.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

/** 鍵の組を作る。控え（パスワードで包んだ PEM）も返す */
export function createSigningKey(password: string): SigningKey & { backup: string } {
  checkPassword(password);
  const { privateKey } = generateKeyPairSync('ed25519');
  const backup = privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: password }).toString();
  return { ...toSigningKey(privateKey), backup };
}

/** 控えから鍵を戻す。パスワードが違う・形が違うときは ERR-167 */
export function restoreSigningKey(backup: string, password: string): SigningKey {
  // パスワードで包んだ形（PKCS#8 の ENCRYPTED PRIVATE KEY）だけを受ける
  if (backup.length > BACKUP_MAX || !/^-{5}BEGIN ENCRYPTED PRIVATE KEY-{5}$/m.test(backup)) throw new AppError('ERR-167');
  try {
    return toSigningKey(createPrivateKey({ key: backup, format: 'pem', passphrase: password }));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('ERR-167');
  }
}

/** 資格情報ストアにある鍵。無ければ null */
export function loadSigningKey(secrets: SecretStore): SigningKey | null {
  const stored = secrets.get(OPERATOR_SECRETS.signingKey);
  if (!stored) return null;
  try {
    return toSigningKey(createPrivateKey({ key: Buffer.from(stored, 'base64'), format: 'der', type: 'pkcs8' }));
  } catch {
    return null;
  }
}

export interface PackedSkill {
  name: string;
  displayName: string | null;
  description: string;
  files: PackFile[];
  /** 配る zip（<名前>/SKILL.md の形） */
  data: Buffer;
}

/**
 * SODATEAI の作業環境の包み（D-63、SODATEAI D92）。SODATEAI の npm run pack:env が作った zip を、バイト列を変えずに配る。
 * 変えると SODATEAI が API-DSK-05 で返すチェックサム（SHA-256）と合わなくなるため。名前は zip のファイル名（<name>-<版>.zip）から取る。
 * 中身は .md・.txt・.json だけで、agent は先頭に SKILL.md、preset は preset.json だけ。
 */
export function packEnvironment(path: string): PackedSkill {
  const name = /^([a-z0-9]+(?:-[a-z0-9]+)*)-\d+\.\d+\.\d+\.zip$/.exec(basename(path))?.[1];
  if (!name || name.length > 64) throw new AppError('ERR-161', { params: { reason: 'environment' } });
  const data = readFileSync(path);
  let files: PackFile[];
  try {
    files = readZip(data, SKILL_LIMITS);
  } catch {
    throw new AppError('ERR-161', { params: { reason: 'environment' } });
  }
  if (files.length === 0 || files.some((f) => !/\.(md|txt|json)$/i.test(f.path))) throw new AppError('ERR-161', { params: { reason: 'environment' } });
  const skillMd = files.find((f) => f.path === 'SKILL.md');
  // 種類は SODATEAI と同じ決まりで1つに決まる（agent は preset.json を持たない、preset は preset.json だけ）
  if (skillMd && files.some((f) => f.path === 'preset.json')) throw new AppError('ERR-161', { params: { reason: 'environment' } });
  if (skillMd) {
    const meta = parseFrontmatter(skillMd.data.toString('utf8'));
    if (meta.name !== name || !meta.description) throw new AppError('ERR-160', { params: { reason: 'bad_name' } });
    return { name, displayName: null, description: meta.description, files, data };
  }
  const preset = files.length === 1 && files[0]!.path === 'preset.json' ? readPreset(files[0]!.data) : null;
  if (!preset) throw new AppError('ERR-161', { params: { reason: 'environment' } });
  return { name, displayName: preset.name, description: preset.purpose, files, data };
}

/** Skills のフォルダ（または zip）を、配る zip にする。Skills が1つで、形が正しいものだけ */
export function packSkill(path: string): PackedSkill {
  const pack = readPack(path);
  const skill = pack.skills[0];
  if (pack.skills.length !== 1 || !skill) throw new AppError('ERR-161', { params: { reason: 'no_skill' } });
  if (skill.problems.length > 0 || !skill.name) throw new AppError('ERR-160', { params: { reason: skill.problems[0] ?? 'no_name' } });
  const data = writeZip(skill.files.map((f) => ({ path: `${skill.name}/${f.path}`, data: f.data })));
  return { name: skill.name, displayName: skill.displayName, description: skill.description, files: skill.files, data };
}

export type ScreenKind = 'secret' | 'name' | 'email' | 'phone';
export interface ScreenFinding {
  /** どのファイルか（Skills のフォルダからの相対パス） */
  path: string;
  kind: ScreenKind;
}

/** 例に使うだけの宛先（RFC 2606）は個人情報として数えない */
const EMAIL = /[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g;
const EXAMPLE_DOMAIN = /(^|\.)(example\.(com|org|net|jp)|example|test|invalid|localhost)$/i;
/** 日本の電話番号（ハイフンあり・なし）と、+81 から始まるもの */
const PHONE = /(?<![\d-])(?:0\d{1,4}-\d{1,4}-\d{3,4}|0[789]0\d{8}|\+81[\s-]?\d{1,4}[\s-]?\d{1,4}[\s-]?\d{3,4})(?![\d-])/;

/**
 * 配る前の確かめ（SR-21）。見つけた場所と種類だけを返し、見つけた文字列そのものは返さない（ログや画面に実名や秘密を出さない）。
 * names は運営が PC に置いた実名の一覧（大文字・小文字を区別しない）。
 */
export function screenSkill(files: readonly PackFile[], names: readonly string[]): ScreenFinding[] {
  const findings: ScreenFinding[] = [];
  const wanted = names.map((n) => n.trim().toLowerCase()).filter((n) => n.length >= 2);
  for (const file of files) {
    const text = file.data.toString('utf8');
    const lower = `${file.path}\n${text}`.toLowerCase();
    const add = (kind: ScreenKind) => findings.push({ path: file.path, kind });
    if (SECRETS.some((re) => re.test(text))) add('secret');
    if (wanted.some((n) => lower.includes(n))) add('name');
    if ([...text.matchAll(EMAIL)].some((m) => !EXAMPLE_DOMAIN.test(m[1]!))) add('email');
    if (PHONE.test(text)) add('phone');
  }
  return findings;
}

/** 実名の一覧（改行区切り）を読む */
export function screenNames(secrets: SecretStore): string[] {
  return (secrets.get(OPERATOR_SECRETS.names) ?? '').split('\n').map((n) => n.trim()).filter(Boolean);
}

/** zip に署名する。返すのはハッシュ（SHA-512）と署名（base64） */
export function signSkill(data: Buffer, key: SigningKey): { sha512: string; signature: string } {
  const privateKey = createPrivateKey({ key: Buffer.from(key.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  return { sha512: createHash('sha512').update(data).digest('hex'), signature: sign(null, data, privateKey).toString('base64') };
}

export interface PublishInput {
  /** Skills のフォルダか zip */
  path: string;
  audience: SkillAudience;
  release: string;
  displayName?: string | null;
  /** 道具の組の印（D-55）。SODATEAI の Skills の ID。道具の組を持つサービス向けのときだけ */
  toolSetPackage?: string | null;
  /** SODATEAI の作業環境の zip をそのまま配る（D-63）。道具の組の印が要る */
  environment?: boolean;
}
export interface PublishDeps {
  secrets: SecretStore;
  /** 運営の受け口（SKILLS_DIST.adminOrigin。開発と試験だけ替える） */
  origin: string;
  /** Cloudflare Access の通行証。無ければ資格情報ストアから */
  access?: { id: string; secret: string };
}

/** 作る → 確かめる → 署名する（ここまでは送らない） */
export function prepareSkill(input: PublishInput, secrets: SecretStore): { body: SkillUpload; packed: PackedSkill } {
  if (input.toolSetPackage && !hasToolSets(input.audience)) throw new AppError('ERR-002', { issues: [{ field: 'toolSetPackage', code: 'ERR-002' }] });
  const key = loadSigningKey(secrets);
  if (!key) throw new AppError('ERR-166');
  if (input.environment && !input.toolSetPackage) throw new AppError('ERR-002', { issues: [{ field: 'toolSetPackage', code: 'ERR-001' }] });
  const packed = input.environment ? packEnvironment(input.path) : packSkill(input.path);
  const findings = screenSkill(packed.files, screenNames(secrets));
  if (findings.length > 0) {
    throw new AppError('ERR-168', { params: { 場所: [...new Set(findings.map((f) => `${f.path}（${f.kind}）`))].slice(0, 5).join('、') } });
  }
  const { sha512, signature } = signSkill(packed.data, key);
  const displayName = input.displayName ?? packed.displayName;
  return {
    packed,
    body: {
      name: packed.name,
      release: input.release,
      audience: input.audience,
      ...(displayName ? { displayName } : {}),
      description: packed.description,
      sha512,
      signature,
      data: packed.data.toString('base64'),
      ...(input.toolSetPackage ? { toolSetPackage: input.toolSetPackage } : {}),
    },
  };
}

/** 置き場（運営の受け口）へ送る。置き場は公開鍵で確かめてから載せる */
export async function publishSkill(input: PublishInput, deps: PublishDeps): Promise<SkillUploaded> {
  const { body } = prepareSkill(input, deps.secrets);
  const id = deps.access?.id ?? deps.secrets.get(OPERATOR_SECRETS.accessId);
  const secret = deps.access?.secret ?? deps.secrets.get(OPERATOR_SECRETS.accessSecret);
  if (!id || !secret) throw new AppError('ERR-004');
  let response: Response;
  try {
    response = await upload(new URL('/v1/admin/skills', deps.origin).href, body, { 'cf-access-client-id': id, 'cf-access-client-secret': secret });
  } catch {
    throw new AppError('ERR-169');
  }
  const text = (await readBytes(response, 64 * 1024, true))?.toString('utf8') ?? '';
  if (response.status === 401 || response.status === 403) throw new AppError('ERR-004');
  if (response.status === 409) throw new AppError('ERR-007');
  if (response.status === 422 && text.includes('ERR-165')) throw new AppError('ERR-165');
  if (!response.ok) throw new AppError('ERR-169');
  try {
    return JSON.parse(text) as SkillUploaded;
  } catch {
    throw new AppError('ERR-169');
  }
}
