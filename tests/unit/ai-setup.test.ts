/** AI を探す場所・運営のスイッチ・ログインの窓 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { ClaudeAdapter } from '#providers/claude';
import type { ApprovalAsk, TurnContext } from '#providers/adapter';
import { CodexAdapter, CodexTurn, withoutShell } from '#providers/codex';
import { compareVersions, createLocate, parseVersion } from '#runtime/cli-locator';
import { installerSpec, ProcessManager, terminalCommand } from '#runtime/process-manager';
import { KeyringSecretStore } from '#runtime/secret-store';

test('PATH の順に探し、相対パスの場所は見ない', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-locate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const name = process.platform === 'win32' ? 'codex.cmd' : 'codex';
  const { cli } = new CodexAdapter(new ProcessManager());
  for (const dir of ['a', 'b']) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, name), '');
  }
  const find = (...dirs: string[]) => createLocate({ PATH: dirs.join(delimiter) })(cli.bin, cli);
  assert.equal(find(join(root, 'b'), join(root, 'a')), join(root, 'b', name));
  assert.notEqual(find('.'), name);
  assert.equal(createLocate({ PATH: join(root, 'a') }, join(root, 'b'))(cli.bin, cli), join(root, 'b', name));
  assert.equal(createLocate({ PATH: join(root, 'a') }, root)(cli.bin, cli), null);
});

test('公式の入れ方で入れた本体は、PATH に残った古い本体より先に使う（更新が効く）', { skip: process.platform !== 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-locate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { cli } = new CodexAdapter(new ProcessManager());
  const npm = join(root, 'npm');
  const official = join(root, 'Programs', 'OpenAI', 'Codex', 'bin');
  mkdirSync(npm);
  writeFileSync(join(npm, 'codex.cmd'), '');
  const locate = createLocate({ PATH: npm, LOCALAPPDATA: root });
  assert.equal(locate(cli.bin, cli), join(npm, 'codex.cmd'));
  mkdirSync(official, { recursive: true });
  writeFileSync(join(official, 'codex.exe'), '');
  assert.equal(locate(cli.bin, cli), join(official, 'codex.exe'));
});

test('npm で入れた Claude Code は、.cmd の隣の本体を使う', () => {
  const { cli } = new ClaudeAdapter(new ProcessManager());
  const body = join('x', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  assert.equal(cli.resolve!(join('x', 'claude.cmd'), (p) => p === body), body);
  assert.equal(cli.resolve!(join('x', 'claude.cmd'), () => false), null);
});

test('版の読み取りと比べ方', () => {
  assert.equal(parseVersion('codex-cli 0.147.0'), '0.147.0');
  assert.equal(parseVersion('?'), null);
  assert.ok(compareVersions('2.1.10', '2.1.9') > 0);
  assert.ok(compareVersions('0.99.9', '1.0.0') < 0);
});

test('ログインの窓：空白や引用符のある場所でも、命令が増えない', () => {
  const [, mac] = terminalCommand({ file: `/a b/it's "x"`, args: ['login'], env: {} }, 'darwin');
  assert.equal(mac[1], `tell application "Terminal" to do script "'/a b/it'\\\\''s \\"x\\"' 'login'"`);
  assert.throws(() => terminalCommand({ file: 'C:/a" & calc & "', args: [], env: {} }, 'win32'));
  // 引用符が無くても、入れ子の start の外側で効く記号は断る
  assert.throws(() => terminalCommand({ file: 'C:/x/cli.exe', args: ['a | calc'], env: {} }, 'win32'));
  assert.throws(() => terminalCommand({ file: 'C:/a & b/cli.exe', args: [], env: {} }, 'win32'));
});

test('入れ方の1行は Windows の窓で命令が増えずに渡り、Mac では sh の1行になる（計画 B）', () => {
  for (const adapter of [new ClaudeAdapter(new ProcessManager()), new CodexAdapter(new ProcessManager())]) {
    const win = installerSpec(adapter.cli.installer, 'win32', {});
    const [, args] = terminalCommand(win, 'win32');
    const line = args.at(-1)!;
    // cmd の窓を通る行に、つなぐ・送る記号が無い（| で2つの命令に分かれない）
    assert.doesNotMatch(line, /[|&<>^]/);
    const encoded = win.args.at(-1)!;
    assert.equal(win.args.at(-2), '-EncodedCommand');
    assert.match(encoded, /^[A-Za-z0-9+/=]+$/);
    assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), adapter.cli.installer.windows);
    assert.ok(line.includes(`"${encoded}"`));
    assert.match(adapter.cli.installer.windows, /^irm https:\/\/(claude\.ai|chatgpt\.com\/codex)\/install\.ps1 \| iex$/);
    assert.match(adapter.cli.installer.unix, /^curl -fsSL https:\/\/(claude\.ai|chatgpt\.com\/codex)\/install\.sh \| (ba)?sh$/);
    assert.deepEqual(installerSpec(adapter.cli.installer, 'darwin', {}).args, ['-c', adapter.cli.installer.unix]);
  }
});

test('OS のシェルの包みだけを外して、中身を判定に使う', () => {
  assert.equal(withoutShell(`/bin/zsh -lc 'npm test'`), 'npm test');
  assert.equal(withoutShell(`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'Get-Date'`), 'Get-Date');
  assert.equal(withoutShell('npm test'), 'npm test');
  assert.equal(withoutShell(`bash -lc 'a' && rm -rf 'b'`), `bash -lc 'a' && rm -rf 'b'`);
  assert.equal(withoutShell(`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'Get-Date'`), 'Get-Date');
  // OS の置き場でない同じ名前のものは、シェルと見なさない
  for (const fake of [`./bash -lc 'npm test'`, `/work/bin/bash -lc 'npm test'`, `"C:\\work\\powershell.exe" -Command 'Get-Date'`, `"C:\\Windows\\..\\work\\powershell.exe" -Command 'Get-Date'`]) assert.equal(withoutShell(fake), fake);
});

test('Codex のコマンドの許可では全文を見せ、見せられない頼みには応じない（AT-007、G-1）', async () => {
  const asks: ApprovalAsk[] = [];
  const ctx = { workPath: 'C:\\work', requestApproval: async (ask: ApprovalAsk) => (asks.push(ask), 'approve') } as unknown as TurnContext;
  const turn = new CodexTurn(ctx);
  const ask = (params: object) => turn.request('item/commandExecution/requestApproval', { itemId: 'c1', cwd: 'C:\\work', ...params });
  const command = `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'Get-Date'`;
  assert.deepEqual(await ask({ command }), { decision: 'accept' });
  assert.deepEqual([asks[0]!.detail.command, asks[0]!.inner], [command, 'Get-Date']);
  for (const hidden of [{ command: null }, { command: ' ' }, { command, kind: 'writeStdin' }, { command, additionalPermissions: { network: {} } }]) assert.deepEqual(await ask(hidden), { decision: 'decline' });
  assert.equal(asks.length, 1);
});

// Mac の自動テストでは、キーチェーンが確認の窓を出して止まることがある
test('資格情報ストアに書いて、読んで、消せる', { skip: process.platform !== 'win32' }, () => {
  const store = new KeyringSecretStore();
  const name = `test-${process.pid}`;
  assert.equal(store.get(name), null);
  store.set(name, 'dummy');
  assert.equal(store.get(name), 'dummy');
  store.delete(name);
  assert.equal(store.get(name), null);
  store.delete(name);
});
