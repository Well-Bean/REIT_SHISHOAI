import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { ERRORS, rpcCode, type ErrorCode } from '#contracts/errors';
import { s, type FieldIssue } from '#contracts/schema';
import { Logger } from '#core/logger';
import { untrusted } from '#providers/codex';
import { isUlid, randomId, ulid } from '#core/ulid';
import { readText } from '#runtime/http';
import { Database } from '#runtime/database';
import { isInside } from '#runtime/paths';
import { canRemember, judge, outsideOf, riskOf } from '#runtime/permission';
import { placeOf } from '#runtime/tool-places';
import { PRESETS } from '#runtime/presets';
import { rulesForPrompt } from '#runtime/rules';
import { Store } from '#runtime/store';

test('ULID は形が正しく、作った順に並び、重ならない', () => {
  const ids = Array.from({ length: 5000 }, () => ulid());
  assert.ok(ids.every(isUlid));
  assert.deepEqual([...ids].sort(), ids);
  assert.equal(new Set(ids).size, ids.length);
});

test('ログは秘密を伏せる', () => {
  const lines: string[] = [];
  new Logger((l) => lines.push(l)).info('x', { apiKey: 'abcd', note: 'key sk-ant-abcdefgh12345678 です' });
  assert.doesNotMatch(lines[0]!, /abcd/);
});

test('検証は境界値と項目名を返し、知らない項目を捨てる', () => {
  const schema = s.object({ name: s.string({ min: 1, max: 3, trim: true }), n: s.optional(s.int({ min: 1 })) });
  const parse = (v: unknown) => {
    const issues: FieldIssue[] = [];
    const value = schema.parse(v, '', issues);
    return issues.length ? issues : value;
  };
  assert.deepEqual(parse({ name: ' abc ', extra: 1 }), { name: 'abc' });
  assert.deepEqual(parse({ name: 'abcd' }), [{ field: 'name', code: 'ERR-003' }]);
  assert.deepEqual(parse({ name: '  ' }), [{ field: 'name', code: 'ERR-001' }]);
  assert.deepEqual(parse({ name: 'a', n: 0 }), [{ field: 'n', code: 'ERR-003' }]);
});

test('JSON-RPC のエラー番号は範囲内で重ならない', () => {
  const codes = (Object.keys(ERRORS) as ErrorCode[]).map(rpcCode);
  assert.ok(codes.every((c) => c <= -32000 && c >= -32099));
  assert.equal(new Set(codes).size, codes.length);
});

test('作業フォルダの中かどうかは、リンクをたどって決める', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'work');
  mkdirSync(work);
  mkdirSync(join(root, 'work2'));
  symlinkSync(join(root, 'work2'), join(work, 'link'), 'junction');
  assert.ok(isInside(work, 'new/deep/a.txt'));
  assert.ok(isInside(work, '..foo'));
  assert.ok(!isInside(work, '../work2/a.txt'));
  assert.ok(!isInside(work, join(root, 'work2', 'a.txt')));
  assert.ok(!isInside(work, 'link/a.txt'));
});

test('許可の判定：読むだけは断り、任せるでも危険なものとネットは聞く', () => {
  const workPath = tmpdir();
  const command = (c: string) => ({ kind: 'command' as const, sandboxed: true, detail: { cwd: workPath, command: c } });
  const mode = (permissionMode: 'read_only' | 'ask' | 'auto') => ({ workPath, permissionMode, autoAllowKinds: [] });
  assert.equal(judge(command('npm test'), mode('read_only')), 'deny');
  assert.equal(judge(command('npm test'), mode('ask')), 'ask');
  assert.equal(judge(command('npm test'), mode('auto')), 'allow');
  assert.equal(judge({ kind: 'network', detail: { cwd: workPath, host: 'example.com' } }, mode('auto')), 'ask');
  for (const c of ['rm -rf x', 'Remove-Item x', 'git push', 'git -C a push --force', 'git commit --amend', 'npm publish', 'curl -d @a b', 'a && git reset --hard', `bash -lc 'rm x'`, `powershell.exe -Command "Remove-Item 'x'"`, '']) {
    assert.equal(riskOf(command(c)), 'dangerous', c);
    assert.equal(judge(command(c), mode('auto')), 'ask', c);
  }
  for (const c of ['npm run format', 'git status', 'git commit -m a', 'node a.js', 'npm test', 'ls src', 'cat README.md']) assert.equal(riskOf(command(c)), 'normal', c);
});

test('許可の判定：AI の設定・ルール・後で勝手に動くものへの変更は、任せるでも覚えていても毎回聞く（SEC-002）', () => {
  const workPath = tmpdir();
  const change = (path: string) => ({ kind: 'file_change' as const, detail: { cwd: workPath, files: [{ path, change: 'update' as const, lines: [] }] } });
  const command = (c: string) => ({ kind: 'command' as const, sandboxed: true, detail: { cwd: workPath, command: c } });
  const auto = { workPath, permissionMode: 'auto' as const, autoAllowKinds: ['file_change', 'command', 'network'] as const };
  for (const path of [
    '.claude/settings.json', '.claude/settings.local.json', '.claude\\hooks\\a.sh', '.CLAUDE/settings.json', '.mcp.json', '.codex/config.toml', '.agents/skills/a/SKILL.md',
    'AGENTS.md', 'CLAUDE.md', 'sub/CLAUDE.md', '.git/hooks/pre-commit', '.github/workflows/ci.yml', '.vscode/tasks.json', '.husky/pre-commit', '.envrc', '.npmrc', '.devcontainer/devcontainer.json',
  ]) {
    assert.equal(riskOf(change(path)), 'dangerous', path);
    assert.equal(judge(change(path), auto), 'ask', path);
  }
  for (const path of ['src/a.ts', 'docs/claude.md.txt', 'my.github.io/index.html', 'agents.md.bak', 'a/.gitignore', '.gitignore']) assert.equal(riskOf(change(path)), 'normal', path);
  for (const c of ['echo x > .claude/settings.json', 'cp a .mcp.json', 'tee AGENTS.md', 'Set-Content .codex\\config.toml x', 'printf x >>.envrc', 'sed -i s/a/b/ .github/workflows/ci.yml']) {
    assert.equal(riskOf(command(c)), 'dangerous', c);
    assert.equal(judge(command(c), auto), 'ask', c);
  }
});

test('許可の判定：言葉の一覧に無い消し方・送り方・取り込みも危険として聞き、コマンドとネットの許可は覚えない（SEC-003）', () => {
  const workPath = tmpdir();
  const command = (c: string, sandboxed = true) => ({ kind: 'command' as const, sandboxed, detail: { cwd: workPath, command: c } });
  for (const c of [
    `python -c "import os; os.remove('a')"`, `python3 -c "import shutil"`, `node -e "require('fs').rmSync('a')"`, `perl -e 'unlink "a"'`, `ruby -e 'File.delete("a")'`, 'php -r "unlink(1);"',
    'cmd /c erase a', 'mv a b', 'Move-Item a b', 'cp -f a b', 'npm install left-pad', 'npx some-tool', 'pip install x', 'git pull', 'git clone https://example.com/a', 'git fetch origin',
  ]) assert.equal(riskOf(command(c)), 'dangerous', c);
  const remembered = { workPath, permissionMode: 'ask' as const, autoAllowKinds: ['file_change', 'command', 'network'] as const };
  // 覚えていても、囲いの無いコマンドとネット接続は毎回聞く
  assert.equal(judge(command('npm test', false), remembered), 'ask');
  assert.equal(judge(command('npm test', true), remembered), 'ask');
  assert.equal(judge({ kind: 'network', detail: { cwd: workPath, host: 'example.com' } }, remembered), 'ask');
  assert.equal(judge({ kind: 'file_change', detail: { cwd: workPath, files: [{ path: 'src/a.ts', change: 'update', lines: [] }] } }, remembered), 'allow');
  assert.ok(canRemember('file_change') && !canRemember('command') && !canRemember('network'));
});

test('許可の判定：作業フォルダの外の道具は聞き、覚えた置き場だけ続けて使う。鍵の置き場と読むだけでは断る（D-79）', (t) => {
  // Windows の短い名前（RUNNER~1）の場所は、別名で読み切れないので聞く側に倒れる。ふつうの名前にそろえて確かめる
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shishoai-tools-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [workPath, kit, other] = [join(root, 'work'), join(root, 'kit', 'scripts'), join(root, 'other', 'x')];
  for (const dir of [workPath, kit, other]) mkdirSync(dir, { recursive: true });
  for (const file of [join(kit, 'env.py'), join(kit, 'tool.exe'), join(other, 'a.py'), join(workPath, 'build.py')]) writeFileSync(file, '');
  // シェルに書くときは、どの OS でも「/」の形にする
  const at = (...parts: string[]) => join(...parts).replaceAll('\\', '/');
  const command = (c: string, sandboxed = false) => ({ kind: 'command' as const, sandboxed, detail: { cwd: workPath, command: c } });
  const thread = (toolPlaces: string[], permissionMode: 'read_only' | 'ask' | 'auto' = 'ask') => ({ workPath, permissionMode, autoAllowKinds: [], toolPlaces });
  const run = `python -B '${at(kit, 'env.py')}' --run 'build.py'`;
  const start = `& '${at(kit, 'tool.exe')}' -b --python build.py --log '${at(kit, 'log.txt')}'`;

  for (const mode of ['ask', 'auto'] as const) assert.equal(judge(command(run, true), thread([], mode)), 'ask', mode);
  assert.equal(judge(command(run), thread([kit], 'read_only')), 'deny');
  assert.equal(judge(command(run), { ...thread([kit]), panelService: 'sodateai' }), 'deny');
  assert.deepEqual(outsideOf(command(run), workPath), { paths: [join(kit, 'env.py')], places: [kit] });
  assert.equal(outsideOf(command('npm test'), workPath), null);

  for (const c of [run, start, `Get-Content -Encoding UTF8 ${at(kit, 'env.py')}`, `cat "${at(kit, 'env.py')}"`]) {
    assert.equal(judge(command(c), thread([])), 'ask', c);
    assert.equal(judge(command(c), thread([kit])), 'allow', c);
  }
  // 外のプログラムを、中のファイルだけで動かす形も覚えられる
  const app = `& '${at(kit, 'tool.exe')}' -b --python build.py`;
  assert.deepEqual(outsideOf(command(app), workPath), { paths: [join(kit, 'tool.exe')], places: [kit] });
  assert.equal(judge(command(app), thread([])), 'ask');
  assert.equal(judge(command(app), thread([kit])), 'allow');
  assert.equal(judge(command(`${app}; rm x`), thread([kit])), 'ask');
  assert.equal(judge(command(`python '${at(kit, 'ENV~1.PY')}'`), thread([kit])), 'ask');
  // 読み切れない形・ほかの場所も使う形・危険な言葉があるものは、覚えていても聞く
  for (const c of [
    `${run}; rm -rf x`, `${run} && npm test`, `${run} > out.txt`, `${run}\nwhoami`, `python '${at(kit, 'env.py')}' $(whoami)`, `python '${at(kit, 'env.py')}' “x”`,
    `python -c "print(1)" '${at(kit, 'env.py')}'`, `python build.py '${at(kit, 'env.py')}'`, `python -m http.server '${at(kit)}'`, `python.exe -c 'x' '${at(kit, 'env.py')}'`,
    `python '${at(kit, 'env.py')}' '${at(other, 'a.py')}'`, `'${at(other, 'a.py')}' '${at(kit, 'env.py')}'`, `python '${at(other, 'a.py')}'`, `python '${at(kit)}/../../other/x/a.py'`,
    `python '${at(kit, 'env.py')}' --out .claude/settings.json`, `python '${at(kit, 'env.py')}' --then 'git push'`,
    `cat build.py '${at(kit, 'env.py')}'`, `cat '${at(kit, 'env.py')}' $HOME/a`, `powershell -File '${at(kit, 'env.py')}'`, `cat '${at(kit)}/*'`, `cat file:${at(kit, 'env.py')} '${at(kit, 'env.py')}'`,
  ]) assert.equal(judge(command(c, true), thread([kit], 'auto')), 'ask', c);
  // 覚えても次に聞くことになる形では、「続けて使う」を選ばせない
  assert.deepEqual(outsideOf(command(`${run}; npm test`), workPath)?.places, []);
  assert.deepEqual(outsideOf(command(`cat $HOME/a`), workPath), { paths: [], places: [] });
  // 鍵・パスワードの置き場は、覚えた置き場の中でも断る
  for (const c of [`cat '${at(kit, '.env')}'`, `cat ~/.ssh/id_rsa`, `Get-Content ${at(root, '.codex', 'auth.json')}`, `type "${at(kit, 'server.pem')}"`, `python '${at(kit, 'env.py')}' '${at(root, '.aws', 'credentials')}'`])
    assert.equal(judge(command(c), thread([kit])), 'deny', c);
  for (const c of [`Set-Content '${at(kit, 'env.py')}' x`, `cp build.py '${at(kit, 'env.py')}'`, `${run} > '${at(kit, 'out.txt')}'`]) assert.equal(judge(command(c), thread([kit])), 'deny', c);
  // 外のファイルの変更は、覚えた置き場でも断る
  assert.equal(judge({ kind: 'file_change', detail: { cwd: workPath, files: [{ path: join(kit, 'env.py'), change: 'update', lines: [] }] } }, thread([kit], 'auto')), 'deny');
  // 作業フォルダからのリンクで、覚えた置き場の外に出られない
  symlinkSync(other, join(kit, 'link'), 'junction');
  assert.equal(judge(command(`python '${at(kit, 'link', 'a.py')}'`), thread([kit])), 'ask');
});

test('覚える道具の置き場は、広すぎる場所を断り、スキルと道具のフォルダは上でまとめる（D-79）', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'shishoai-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const work = join(home, 'Documents', 'work');
  for (const dir of [work, join(home, '.agents', 'skills', 'a'), join(home, '.kit', 'scripts', 'b'), join(home, '.cache', 'py'), join(home, 'Downloads')]) mkdirSync(dir, { recursive: true });
  const place = (...parts: string[]) => placeOf(join(home, ...parts), work, home);
  assert.equal(place('.agents', 'skills', 'a', 'SKILL.md'), join(home, '.agents', 'skills'));
  assert.equal(place('.kit', 'scripts', 'b', 'c.py'), join(home, '.kit'));
  assert.equal(place('.cache', 'py', 'python.exe'), join(home, '.cache', 'py'));
  for (const wide of [[], ['a.txt'], ['Documents'], ['Downloads', 'a.py'], ['.cache'], ['.config', 'a'], ['Documents', 'a.py']]) assert.equal(place(...wide), null, wide.join('/'));
  assert.equal(placeOf(parse(home).root, work, home), null);
  assert.equal(placeOf(process.platform === 'win32' ? 'C:\\Windows\\System32\\a.exe' : '/usr/bin/a', work, home), null);
});

test('会話のイベントは書き換えられない', () => {
  const db = new Database(':memory:');
  const store = new Store(db);
  const project = store.createProject({ name: 'a', folderPath: '/a', preset: PRESETS[0]!, presetVersion: '1', provider: 'codex' });
  const thread = store.createThread(project.id, { id: ulid(), title: 't', provider: 'codex', model: null, reasoningEffort: 'default', permissionMode: 'ask', workPath: '/a', branch: null });
  store.appendEvent(thread.id, 1, { kind: 'user_message', payload: { text: 'a' } });
  assert.throws(() => db.run(`UPDATE thread_events SET payload='{}'`), /append only/);
  db.close();
});

test('AI に渡すルールの文：CLAUDE.md の「@AGENTS.md」は中身に置き換え、無ければ AGENTS.md（SEC-001）', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-rules-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'work');
  mkdirSync(work);
  assert.equal(rulesForPrompt(work, true), null);
  writeFileSync(join(work, 'AGENTS.md'), '- 敬語で書く\n');
  assert.equal(rulesForPrompt(work, true), '- 敬語で書く');
  writeFileSync(join(work, 'CLAUDE.md'), '# メモ\n@AGENTS.md\n');
  assert.equal(rulesForPrompt(work, true), '# メモ\n- 敬語で書く');
  writeFileSync(join(work, 'CLAUDE.md'), '自分用のメモ\n');
  assert.equal(rulesForPrompt(work, true), '自分用のメモ');
  assert.equal(rulesForPrompt(work, false), '- 敬語で書く', 'Codex には AGENTS.md だけ');
});

test('Codex には、作業フォルダとその上のフォルダを「信頼していない」として開かせる（SEC-001）', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-trust-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, 'main');
  const tree = join(root, 'trees', 'a');
  mkdirSync(join(main, '.git', 'worktrees', 'a'), { recursive: true });
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'a')}\n`);
  const keys = Object.keys(untrusted(tree));
  for (const folder of [tree, dirname(tree), root, main]) assert.ok(keys.includes(folder), folder);
  assert.ok(Object.values(untrusted(tree)).every((v) => v.trust_level === 'untrusted'));
  if (process.platform === 'win32') assert.ok(keys.includes(tree.toLowerCase()));
});

test('時刻を含まない ID は ULID と同じ形で、重ならない。匿名の端末 ID に使う（SEC-012）', () => {
  const ids = Array.from({ length: 2000 }, () => randomId());
  assert.ok(ids.every(isUlid));
  assert.equal(new Set(ids).size, ids.length);
  // 先頭の10文字（ULID では時刻）が、作るたびに違う
  assert.ok(new Set(ids.map((id) => id.slice(0, 10))).size > 1990);
});

test('外から取る応答は、上限まで読んだらやめる（SEC-011）', async () => {
  assert.equal(await readText(new Response('{"a":1}'), 100), '{"a":1}');
  assert.equal(await readText(new Response('x'.repeat(101)), 100), null);
  assert.equal(await readText(new Response('x', { headers: { 'content-length': '999' } }), 100), null);
  assert.equal(await readText(new Response('no', { status: 500 }), 100), null);
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(1024));
    },
  });
  assert.equal(await readText(new Response(endless), 4096), null);
  assert.ok(pulled < 20, '読み続けない');
});

test('許可の判定：守る場所は、リンク越し・別の書き方でも毎回聞く。長すぎるコマンドは読まずに危険にする（SEC-014）', (t) => {
  const workPath = mkdtempSync(join(tmpdir(), 'shishoai-guard-'));
  t.after(() => rmSync(workPath, { recursive: true, force: true }));
  mkdirSync(join(workPath, '.git', 'hooks'), { recursive: true });
  mkdirSync(join(workPath, 'src'));
  const change = (path: string) => ({ kind: 'file_change' as const, detail: { cwd: workPath, files: [{ path, change: 'update' as const, lines: [] }] } });
  const auto = { workPath, permissionMode: 'auto' as const, autoAllowKinds: ['file_change'] as const };
  // 守る場所を指すリンク（Windows は権限の要らないジャンクション）
  symlinkSync(join(workPath, '.git'), join(workPath, 'notes'), 'junction');
  symlinkSync(join(workPath, '.git', 'hooks'), join(workPath, 'src', 'gen'), 'junction');
  for (const path of [
    'notes/config', 'notes/hooks/pre-commit', 'src/gen/pre-commit',
    '.git./config', '.git /config', '.claude./settings.json', 'AGENTS.md.', 'CLAUDE.md::$DATA', '.git::$INDEX_ALLOCATION/config', 'GIT~1/config',
    'AGENTS.override.md', 'GEMINI.md', '.cursorrules', '.gitattributes', '.gitmodules', '.pre-commit-config.yaml', 'lefthook.yml', '.mise.toml', '.circleci/config.yml', 'Jenkinsfile', 'app.code-workspace',
  ]) {
    assert.equal(riskOf(change(path), workPath), 'dangerous', path);
    assert.equal(judge(change(path), auto), 'ask', path);
  }
  for (const path of ['src/a.ts', 'src/new/b.ts', 'README.md']) assert.equal(judge(change(path), auto), 'allow', path);

  const long = { kind: 'command' as const, sandboxed: true, detail: { cwd: workPath, command: `echo ${'a '.repeat(20_000)}` } };
  const started = performance.now();
  assert.equal(riskOf(long), 'dangerous');
  assert.equal(judge(long, auto), 'ask');
  assert.ok(performance.now() - started < 1000);
});

test('ルールの文：リンクになっている AGENTS.md・CLAUDE.md は読まない（SEC-015）', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'shishoai-rules-link-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, '.env'), 'SECRET=1');
  try {
    symlinkSync(join(folder, '.env'), join(folder, 'AGENTS.md'), 'file');
  } catch {
    t.skip('この PC ではファイルのリンクを作れない');
    return;
  }
  assert.equal(rulesForPrompt(folder, true), null);
});
