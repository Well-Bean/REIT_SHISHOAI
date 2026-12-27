/** 許可の判定。どの AI の要求も必ずここを通る（FR-8・SR-6・SR-15・AIR-5）。 */
import type { ApprovalKind, PermissionMode, Risk } from '#contracts/dto';
import type { ApprovalAsk } from '#providers/adapter';
import { isInside, mentionsOutside, realSegments } from './paths.ts';
import { mentionsSecret, outsideUse, staysIn, usablePlaces, writesOutside, type OutsideUse } from './tool-places.ts';

/**
 * 後で確認なしに動くものの置き場。ここへの変更は「任せる」でも毎回人が確かめ、覚えさせない（SR-6）。
 * - Git の中（コミットのときに動くプログラムを仕込める）
 * - AI の設定とルール（フック・MCP サーバー・許可・指示を書き換えると、以後の確認をすり抜けられる）
 * - 開いた・コミットした・フォルダに入っただけで動くもの（エディタの作業・CI・コミット前の処理・環境変数・パッケージの設定）
 * 置き場を足すときは、ここに1つ足す。
 */
const GUARDED_NAMES: readonly string[] = [
  '.git', '.claude', '.codex', '.agents', '.cursor', '.gemini', '.mcp.json', 'AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md',
  '.github', '.gitlab-ci.yml', '.vscode', '.idea', '.devcontainer', '.husky', '.githooks', '.envrc', '.npmrc', '.yarnrc.yml',
  // ほかの AI ツールのルールと設定
  'AGENTS.override.md', 'GEMINI.md', '.cursorrules', '.windsurf', '.windsurfrules', '.clinerules', '.roo', '.aider.conf.yml', '.continue',
  // Git の補助（取り込み先・ファイルの変換の指定）
  '.gitmodules', '.gitattributes',
  // 入った・入れた・コミットしたときに動くもの
  '.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yml', '.mise.toml', 'mise.toml', '.tool-versions', '.yarnrc', '.pnpmfile.cjs', 'bunfig.toml',
  // CI
  '.circleci', 'Jenkinsfile', 'azure-pipelines.yml', 'bitbucket-pipelines.yml', '.buildkite', '.woodpecker.yml', '.drone.yml',
];
/** 名前の終わりで決まるもの（エディタの作業フォルダの設定） */
const GUARDED_SUFFIXES: readonly string[] = ['.code-workspace'];
const GUARDED_SET = new Set(GUARDED_NAMES.map((name) => name.toLowerCase()));
/** コマンドの文は、これより長いと言葉の照らし合わせに時間がかかるので、読まずに「危険」にする */
const COMMAND_MAX = 10_000;
const NAMES = GUARDED_NAMES.map((name) => name.replaceAll('.', '\\.')).join('|');
/** パスのどこかの区切りが、守る名前（Windows と Mac は大文字・小文字を区別しないので、こちらも区別しない） */
const GUARDED_PATH = new RegExp(`(^|[\\\\/])(${NAMES})([\\\\/]|$)`, 'i');
/** コマンドの文に、守る名前が言葉として出てくる */
const GUARDED_IN_COMMAND = new RegExp(`(^|[\\s"'\`\\\\/=<>|;&(,:])(${NAMES})([\\\\/\\s"'\`;|&<>),:]|$)`, 'i');

/**
 * 区切り1つが守る名前か。Windows が同じ場所として扱う別の書き方も当てる：
 * 末尾の点・空白は落として比べ、「:」（別のデータの流れ）・「~数字」（短い名前）を含むものは、確かめられないので守る側に倒す。
 */
function isGuardedSegment(segment: string): boolean {
  const name = segment.replace(/[. ]+$/, '').toLowerCase();
  if (/:|~\d/.test(name)) return true;
  return GUARDED_SET.has(name) || GUARDED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * 守る場所か。書かれたとおりのパスと、リンクをたどった本当の場所（root を渡したとき）の両方で確かめる。
 */
export function isGuardedPath(path: string, root?: string): boolean {
  if (GUARDED_PATH.test(path) || path.split(/[\\/]+/).some(isGuardedSegment)) return true;
  if (root === undefined) return false;
  // フォルダの外は judge が別に断る。ここでは守る側に倒しておく
  return realSegments(root, path)?.some(isGuardedSegment) ?? true;
}

/**
 * 「任せる」でも毎回確かめるコマンド（OQ-9：削除・push・履歴の書き換え・公開・送信・支払い）。
 * 言葉の一覧には必ず抜けがあるので、これだけには頼らない：囲いの無いコマンドは毎回聞き、コマンドの許可は覚えない（canRemember）。
 */
const DANGEROUS_COMMANDS: readonly RegExp[] = [
  /\b(rm|rmdir|rd|del|erase|unlink|shred|remove-item|ri|clear-content|mkfs\S*|dd|truncate)\b/i,
  /\bformat(\.com)?\s+[a-z]:/i,
  /\bfind\b.*\s-(delete|exec)\b/i,
  /\bgit\b.*\b(push|reset|rebase|clean|filter-branch|filter-repo|reflog|update-ref|gc|config)\b/i,
  GUARDED_IN_COMMAND,
  /\bgit\b.*\b(commit\b.*--amend|branch\b.*\s-(d|D|-delete)|checkout\b.*\s--(\s|$)|restore|stash\s+(drop|clear))/i,
  /\b(npm|pnpm|yarn|bun|cargo|gem|twine|docker|vsce)\b.*\b(publish|push|upload|unpublish)\b/i,
  /\b(deploy|wrangler|vercel|netlify|firebase|gh|aws|gcloud|az|terraform|kubectl|stripe)\b/i,
  /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|scp|sftp|ftp|rsync|ssh|nc|ncat|sendmail|mail|send-mailmessage)\b/i,
  /\b(sudo|su|runas|eval|iex|invoke-expression)\b|-enc(odedcommand)?\b/i,
  // その場で書いたプログラムは、中で何を消す・送るかを文から確かめられない
  /\b(python[\d.]*|py|node|deno|bun|perl|ruby|php|lua|osascript|pwsh|powershell|cmd|bash|sh|zsh)(\.exe)?["']?\s+(\S+\s+)*?-{1,2}(c|e|r|p|command|eval|exec|print)\b|\bcmd(\.exe)?\s+\/[ck]\b/i,
  // 上書き・移動で、もとの中身がなくなる
  /\b(mv|move|move-item|ren|rename|rename-item|robocopy|xcopy)\b|\bcp\b.*\s-\S*f|\b(copy-item|set-content|out-file)\b.*-force\b/i,
  // 外から取ってきたものを入れる・動かす
  /\b(npm|pnpm|yarn|bun)\b\s+(\S+\s+)*?(i|install|add|ci|dlx|create|exec|x)\b|\b(npx|pnpx|bunx|uvx|pipx)\b|\b(pip[\d.]*|uv|gem|cargo|go|brew|winget|choco|scoop|apt|apt-get)\b\s+(\S+\s+)*?(install|add|get)\b/i,
  /\bgit\b.*\b(pull|fetch|clone|submodule|remote)\b/i,
];

/** 判定に使うコマンドの文 */
const commandOf = (ask: ApprovalAsk): string => ask.inner ?? ask.detail.command ?? '';

/** workPath を渡すと、ファイルの変更を本当の場所でも確かめる（許可の判定では必ず渡す） */
export function riskOf(ask: ApprovalAsk, workPath?: string): Risk {
  if (ask.kind === 'command') {
    const command = commandOf(ask);
    return command === '' || command.length > COMMAND_MAX || DANGEROUS_COMMANDS.some((re) => re.test(command)) ? 'dangerous' : 'normal';
  }
  if (ask.kind === 'file_change') return ask.detail.files?.some((f) => f.change === 'delete' || isGuardedPath(f.path, workPath)) ? 'dangerous' : 'normal';
  return 'normal';
}

/**
 * 「この会話では続けて許可する」を使える種類。作業フォルダの中のファイルの変更だけ。
 * コマンドとネット接続は、1つを許しても次が同じ中身とは限らないので、覚えない。
 */
export const canRemember = (kind: ApprovalKind): boolean => kind === 'file_change';

export type Verdict = 'allow' | 'deny' | 'ask';

export interface JudgedThread {
  workPath: string;
  permissionMode: PermissionMode;
  autoAllowKinds: readonly ApprovalKind[];
  /** 本人がプロジェクトごとに許した、作業フォルダの外の道具の置き場（D-79） */
  toolPlaces?: readonly string[];
  /** 横の窓の会話では、外の道具を使わせない */
  panelService?: string | null;
}

export function judge(ask: ApprovalAsk, thread: JudgedThread): Verdict {
  if (thread.permissionMode === 'read_only') return 'deny';
  // 作業フォルダの外のファイルを直接変えるものは、どのモードでも、人に聞くまでもなく断る
  if (!isInside(thread.workPath, ask.detail.cwd)) return 'deny';
  if (ask.kind === 'file_change') {
    const files = ask.detail.files ?? [];
    if (files.length === 0 || files.some((f) => !isInside(thread.workPath, f.path))) return 'deny';
  }
  if (ask.kind === 'command') {
    const command = commandOf(ask);
    // 長すぎる文は読まずに聞く。ただし横の窓では、外を使わないと確かめられないので断る
    if (command.length > COMMAND_MAX) return thread.panelService ? 'deny' : 'ask';
    if (mentionsOutside(thread.workPath, ask.detail.cwd, command)) {
      if (thread.panelService || mentionsSecret(command) || writesOutside(thread.workPath, ask.detail.cwd, command)) return 'deny';
      return usesOnlyKept(command, ask.detail.cwd, thread) ? 'allow' : 'ask';
    }
    // 覚えた置き場のプログラムを、作業フォルダの中のものだけで動かす
    if (!thread.panelService && !mentionsSecret(command) && usesOnlyKept(command, ask.detail.cwd, thread)) return 'allow';
  }
  if (riskOf(ask, thread.workPath) === 'dangerous') return 'ask';
  // 前の版で覚えた「コマンド」「ネット接続」は使わない
  if (canRemember(ask.kind) && thread.autoAllowKinds.includes(ask.kind)) return 'allow';
  // 囲いの無いコマンドは、中で何に書くかを確かめられない
  const contained = ask.kind === 'file_change' || (ask.kind === 'command' && ask.sandboxed === true);
  return thread.permissionMode === 'auto' && contained ? 'allow' : 'ask';
}

/** 覚えた置き場の道具を1つ動かすだけか、置き場のファイルを読むだけ。渡す指定に危険な言葉があれば聞く */
function usesOnlyKept(command: string, cwd: string, { workPath, toolPlaces = [] }: JudgedThread): boolean {
  const use = staysIn(usablePlaces(toolPlaces, workPath), workPath, cwd, command);
  if (!use) return false;
  return use.kind === 'read' || !DANGEROUS_COMMANDS.some((re) => re.test(`tool ${use.rest}`));
}

/**
 * 許可の画面に出す、作業フォルダの外の使い方。外を使わなければ null。
 * places が空でなければ、許すときに「続けて使う」を選べる。
 */
export function outsideOf(ask: ApprovalAsk, workPath: string): OutsideUse | null {
  const command = commandOf(ask);
  if (ask.kind !== 'command' || command.length > COMMAND_MAX) return null;
  const use = outsideUse(workPath, ask.detail.cwd, command);
  if (!use || use.places.length === 0) return use;
  // 覚えても次に聞くことになる形なら、選ばせない
  return usesOnlyKept(command, ask.detail.cwd, { workPath, permissionMode: 'ask', autoAllowKinds: [], toolPlaces: use.places }) ? use : { ...use, places: [] };
}
