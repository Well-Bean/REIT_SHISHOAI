/**
 * 運営が配る Skills に署名して置き場へ載せる、つなぎの道具（D-54⑦）。アプリの「運営として配る」と同じ部品・同じ鍵の置き場を使う。
 * 秘密鍵は OS の資格情報ストア（Keychain／Windows 資格情報マネージャー）にだけ置き、画面にもファイルにも出さない。
 *
 * 使い方（手順は docs/skills-distribution.md）：
 *   node scripts/skill-sign.ts key-create <控えのファイル>   鍵の組を作り、パスワードで包んだ控えを書き出す。公開鍵を表示する
 *   node scripts/skill-sign.ts key-restore <控えのファイル>  控えから鍵を戻す（PC を替えたとき）
 *   node scripts/skill-sign.ts key-show                     公開鍵を表示する
 *   node scripts/skill-sign.ts access-set                   Cloudflare Access のサービス用の通行証（ID と秘密）を置く
 *   node scripts/skill-sign.ts names-set <ファイル>          照合する実名の一覧（1行に1つ）を置く。ファイルは置いたあと消してよい
 *   node scripts/skill-sign.ts publish <Skills のフォルダか zip> --audience all|sodateai|tsugimo --release <版> [--tool-set <SODATEAI の Skills の ID>] [--environment] [--dry-run]
 *   --environment：SODATEAI の npm run pack:env が作った作業環境の zip を、そのまま配る（--tool-set に SODATEAI の包みの ID が要る、D-63）
 * パスワードは、SHISHOAI_SIGNING_PASSWORD があればそれを使い、無ければ尋ねる（入力は画面に出さない）。
 * 載せる先は既定で SKILLS_DIST.adminOrigin（Access の内側）。試すときだけ SHISHOAI_SKILLS_ADMIN_URL で替える。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { hasToolSets, SKILL_AUDIENCES, SKILL_PACKAGE_ID, SKILLS_DIST, skillsDistOrigin, type SkillAudience } from '../packages/contracts/src/desktop-link.ts';
import { AppError } from '../packages/contracts/src/errors.ts';
import { SKILL_RELEASE } from '../packages/contracts/src/service.ts';
import { KeyringSecretStore } from '../apps/runtime/src/secret-store.ts';
import {
  BACKUP_PASSWORD,
  createSigningKey,
  loadSigningKey,
  OPERATOR_SECRETS,
  prepareSkill,
  publishSkill,
  restoreSigningKey,
} from '../apps/runtime/src/skill-publish.ts';

const secrets = new KeyringSecretStore('operator');
const say = (text: string) => stdout.write(`${text}\n`);

/** 入力を画面に出さずに1行読む */
function ask(question: string, hidden = true): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput.bind(rl);
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => write(hidden && !s.startsWith(question) ? '' : s);
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function password(twice: boolean): Promise<string> {
  const fromEnv = process.env['SHISHOAI_SIGNING_PASSWORD'];
  if (fromEnv) return fromEnv;
  const first = await ask(`控えのパスワード（${BACKUP_PASSWORD.min}文字以上）：`);
  if (twice && (await ask('もう一度：')) !== first) throw new Error('パスワードが一致しません');
  return first;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { audience: { type: 'string', default: 'all' }, release: { type: 'string' }, 'tool-set': { type: 'string' }, environment: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } },
  });
  const [command, target] = positionals;
  switch (command) {
    case 'key-create': {
      if (!target) throw new Error('控えを書き出すファイルを指定してください');
      if (existsSync(target)) throw new Error('そのファイルはもうあります。上書きしないので、別の名前にしてください');
      if (loadSigningKey(secrets)) throw new Error('この PC にはもう鍵があります。替えるときは docs/skills-distribution.md の「鍵を替える」を読んでください');
      const key = createSigningKey(await password(true));
      writeFileSync(target, key.backup, { mode: 0o600, flag: 'wx' });
      secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
      say(`鍵を作り、控えを ${target} に書き出しました。控えはパスワードと別の場所に、2か所に保管してください。`);
      say(`公開鍵（アプリの SKILLS_DIST.publicKey と、置き場の SKILLS_PUBLIC_KEY に入れる値）：\n${key.publicKey}`);
      return;
    }
    case 'key-restore': {
      if (!target) throw new Error('控えのファイルを指定してください');
      const key = restoreSigningKey(readFileSync(target, 'utf8'), await password(false));
      secrets.set(OPERATOR_SECRETS.signingKey, key.privateKey);
      say(`控えから鍵を戻しました。公開鍵：\n${key.publicKey}`);
      return;
    }
    case 'key-show': {
      const key = loadSigningKey(secrets);
      say(key ? key.publicKey : 'この PC には鍵がありません（key-create か key-restore）');
      return;
    }
    case 'access-set': {
      const id = await ask('通行証の ID（CF-Access-Client-Id）：', false);
      const secret = await ask('通行証の秘密（CF-Access-Client-Secret）：');
      if (!id || !secret) throw new Error('ID と秘密の両方が要ります');
      secrets.set(OPERATOR_SECRETS.accessId, id);
      secrets.set(OPERATOR_SECRETS.accessSecret, secret);
      say('通行証を置きました。');
      return;
    }
    case 'names-set': {
      if (!target) throw new Error('実名の一覧のファイルを指定してください');
      const names = readFileSync(target, 'utf8').split(/\r?\n/).map((n) => n.trim()).filter(Boolean);
      secrets.set(OPERATOR_SECRETS.names, names.join('\n'));
      say(`照合する名前を ${names.length} 件置きました（中身は表示しません）。`);
      return;
    }
    case 'publish': {
      if (!target) throw new Error('Skills のフォルダか zip を指定してください');
      const audience = values.audience as SkillAudience;
      if (!(SKILL_AUDIENCES as readonly string[]).includes(audience)) throw new Error(`--audience は ${SKILL_AUDIENCES.join('・')} のどれか`);
      const release = values.release ?? '';
      if (!SKILL_RELEASE.test(release)) throw new Error('--release に版を指定してください（英数字と . _ -、40文字まで。例：2026.12.12）');
      const toolSetPackage = values['tool-set'];
      if (toolSetPackage !== undefined && (!SKILL_PACKAGE_ID.test(toolSetPackage) || toolSetPackage.length > 64 || !hasToolSets(audience))) {
        throw new Error('--tool-set は道具の組を持つサービス向け（--audience sodateai）のときだけ、英数字と _ - で64文字まで');
      }
      const input = { path: target, audience, release, toolSetPackage: toolSetPackage ?? null, environment: values.environment };
      if (values['dry-run']) {
        const { body } = prepareSkill(input, secrets);
        say(`確かめと署名ができました（送っていません）：${body.name} ${body.release}・${body.audience}・${Math.ceil(Buffer.from(body.data, 'base64').length / 1024)}KB`);
        return;
      }
      const custom = process.env['SHISHOAI_SKILLS_ADMIN_URL'];
      const origin = custom ? skillsDistOrigin(custom) : SKILLS_DIST.adminOrigin;
      const done = await publishSkill(input, { secrets, origin });
      say(`置き場に載せました：${done.name} ${done.release}・${done.audience}${done.toolSetPackage ? `・道具の組 ${done.toolSetPackage}` : ''}（${done.id}）`);
      return;
    }
    default:
      say('使い方は scripts/skill-sign.ts の先頭を見てください');
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const app = error instanceof AppError ? error : null;
  process.stderr.write(`${app ? `${app.message}${app.params ? `（${Object.values(app.params).join('、')}）` : ''}` : String((error as Error).message ?? error)}\n`);
  process.exitCode = 1;
});
