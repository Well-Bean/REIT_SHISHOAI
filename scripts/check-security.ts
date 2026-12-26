/**
 * 守ると決めた安全の設定が、コードから外れていないかを見張る（SR-1・2・7、D-1・D-18）。`npm run check` で毎回動く。
 * 設定を変えるときは、要件定義書の決定（D-xx）を足してから、ここも直す。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { SECRET } from './dist-checks.ts';

const problems: string[] = [];
const read = (file: string) => readFileSync(file, 'utf8');
const need = (file: string, pattern: RegExp, why: string) => {
  if (!pattern.test(read(file))) problems.push(`${file} ${why}`);
};
const forbid = (file: string, pattern: RegExp, why: string) => {
  if (pattern.test(read(file))) problems.push(`${file} ${why}`);
};

// 画面（Electron）の安全設定
const main = 'apps/desktop/src/main.ts';
const prefs = /webPreferences:\s*\{([^}]*)\}/g;
// SHISHOAI の窓と、サービスの Web 画面（D-51⑤）の両方
for (const file of [main, 'apps/desktop/src/service-views.ts']) {
  const blocks = [...read(file).matchAll(prefs)].map((m) => m[1]!);
  if (blocks.length === 0) problems.push(`${file} webPreferences が見つかりません`);
  for (const block of blocks) {
    for (const [key, value] of [['sandbox', 'true'], ['contextIsolation', 'true'], ['nodeIntegration', 'false'], ['webviewTag', 'false']] as const) {
      if (!new RegExp(`\\b${key}:\\s*${value}\\b`).test(block)) problems.push(`${file} webPreferences に ${key}: ${value} がありません`);
    }
  }
}
// サービスの画面の許可は、一番上の自分の画面がコピーする（クリップボードへ書く）ことだけに絞る。ほかはすべて断り、決まりどおりにだけ移る
need('apps/desktop/src/service-views.ts', /=>\s*permission === 'clipboard-sanitized-write' && details\.isMainFrame && this\.#isHome\(id, details\.requestingUrl \?\? ''\);\s*s\.setPermissionRequestHandler\(\(_contents, permission, callback, details\) => callback\(allows\(permission, details\)\)\);\s*s\.setPermissionCheckHandler\(\(_contents, permission, _origin, details\) => allows\(permission, details\)\);/, 'サービスの画面の許可を、自分の画面からのコピーだけに絞る設定がありません（D-74）');
forbid('apps/desktop/src/service-views.ts', /callback\(true\)|=> true\b/, 'サービスの画面の許可を、確かめずに通しています');
need('apps/desktop/src/service-views.ts', /registry\.navigation\(/, 'サービスの画面の移動を約束で決めていません');
// サービスの画面の preload は、橋渡しを使うと定義したサービスにだけ、決めた橋渡し（service-preload）を渡す（FR-33、SODATEAI D86）
{
  const views = read('apps/desktop/src/service-views.ts');
  const given = [...views.matchAll(/\bpreload:\s*([^,}\n]+)/g)].map((m) => m[1]!.trim());
  if (given.some((value) => value !== 'this.#bridgePreload')) problems.push('apps/desktop/src/service-views.ts サービスの画面に決めた橋渡し以外の preload を渡しています（FR-33）');
  if (given.length > 0 && !/if \(!this\.#registry\.get\(id\)\.workspaceBridge\) return \{\};/.test(views)) problems.push('apps/desktop/src/service-views.ts 橋渡しを定義で使うサービスに限っていません');
  need(main, /bridgePreload: join\(dist, 'desktop', 'service-preload\.cjs'\)/, 'サービスの画面の preload が決めた橋渡しではありません');
  need(main, /services\?\.bridgeOf\(event\.senderFrame, watched\)/, '作業空間の橋渡しの送り元を確かめていません');
  const servicePreload = read('apps/desktop/src/service-preload.ts');
  const exposed = [...servicePreload.matchAll(/exposeInMainWorld\(\s*'([^']+)'/g)].map((m) => m[1]);
  if (exposed.length !== 1 || exposed[0] !== 'shishoaiWorkspace' || (servicePreload.match(/exposeInMainWorld/g) ?? []).length !== 1) problems.push('service-preload.ts の窓口は shishoaiWorkspace の1つだけにします');
  if (/exposeInMainWorld\([^)]*(ipcRenderer|require|process)\b|ipcRenderer\.(send|sendSync|once|addListener|postMessage)\b/.test(servicePreload)) problems.push('service-preload.ts が Electron・Node の機能をそのまま渡しています');
  // 殻から受け取るのは、決めた形に写した知らせ1つだけ（橋渡しの版2、FR-62）
  const received = servicePreload.match(/ipcRenderer\.on\b/g) ?? [];
  if (received.length > 1 || (received.length === 1 && !/ipcRenderer\.on\(WORKSPACE_CHANNEL\.news, \(_event, raw: unknown\) => \{\s*const news = newsOf\(raw\);/.test(servicePreload))) problems.push('service-preload.ts が決めた知らせ以外を受け取っています');
}
for (const file of ['apps/desktop/src/main.ts', 'apps/desktop/src/runtime-host.ts', 'apps/desktop/src/app-protocol.ts', 'apps/desktop/src/service-views.ts']) {
  forbid(file, /webSecurity:\s*false|allowRunningInsecureContent|experimentalFeatures|enableBlinkFeatures|nodeIntegrationInSubFrames|nodeIntegrationInWorker/, '危ない Electron の設定があります');
}
need(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/, '新しい窓を開かせない設定がありません');
need(main, /'will-navigate', \(event\) => event\.preventDefault\(\)/, '別のページへ移らせない設定がありません');
need(main, /'will-attach-webview', \(event\) => event\.preventDefault\(\)/, 'webview を付けさせない設定がありません');
need(main, /setPermissionRequestHandler\([^)]*\) => callback\(false\)\)/, 'カメラ・通知などの許可を断る設定がありません');
need(main, /frame !== window\?\.webContents\.mainFrame/, 'IPC の送り元を確かめていません');

// CSP（画面に読ませるもの）
const protocol = read('apps/desktop/src/app-protocol.ts');
const csp = /const CSP = \[([\s\S]*?)\]\.join/.exec(protocol)?.[1] ?? '';
for (const rule of ["default-src 'none'", "script-src 'self'", "require-trusted-types-for 'script'", "frame-ancestors 'none'", 'connect-src ws://127.0.0.1:*']) {
  if (!csp.includes(rule)) problems.push(`app-protocol.ts の CSP に ${rule} がありません`);
}
if (/unsafe-(eval|inline)|https?:/.test(csp)) problems.push('app-protocol.ts の CSP に unsafe-* か外のサイトがあります');

// preload は最小限（窓口は1つ、Node の機能をそのまま渡さない）
const preload = read('apps/desktop/src/preload.ts');
if ((preload.match(/exposeInMainWorld/g) ?? []).length !== 1) problems.push('preload.ts の窓口は1つだけにします');
if (/exposeInMainWorld\([^)]*(ipcRenderer|require|process)\b/.test(preload)) problems.push('preload.ts が Electron・Node の機能をそのまま渡しています');

// AI Runtime は 127.0.0.1 だけで待つ
need('apps/runtime/src/server.ts', /\.listen\(0, '127\.0\.0\.1'/, 'Runtime が 127.0.0.1 以外でも待っています');
forbid('apps/runtime/src/server.ts', /\.listen\([^)]*'(0\.0\.0\.0|::)'/, 'Runtime が外から届く宛先で待っています');

// 権限の既定は「確認してから実行」（D-18）
need('apps/runtime/src/migrations.ts', /permission_mode[^,\n]*DEFAULT 'ask'/, '権限の既定が「確認してから実行」ではありません');

// リポジトリに鍵らしい文字を入れない（試験の偽物の鍵は tests の中だけ）
const tracked = existsSync('.git') ? execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean) : [];
for (const file of tracked) {
  if (file.startsWith('tests/') || !/\.(ts|js|cjs|json|toml|yml|yaml|md|html|css|sql|txt)$/.test(file) || file === 'package-lock.json') continue;
  if (!existsSync(file)) continue;
  const text = read(file);
  if (SECRET.some((pattern) => pattern.test(text))) problems.push(`${file} 鍵らしい文字が入っています`);
}

if (problems.length > 0) {
  process.stderr.write(`安全の設定の点検を通りません:\n${problems.map((p) => `- ${p}`).join('\n')}\n`);
  process.exit(1);
}
