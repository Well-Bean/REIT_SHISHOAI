/**
 * 開いたフォルダの Git の設定を信頼するまで、Git も AI もターミナルも動かさない（AT-071、SR-6、D-43、診断 SEC-013）。
 * 人からもらったフォルダの .git に、プログラムを動かす設定が入っている場合を確かめる。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { withGitGuard } from '#runtime/ai-connections';
import { findGit } from '#runtime/cli-locator';
import { Git } from '#runtime/git';
import { GitWork } from '#runtime/git-work';
import { decodePath, findNestedMarkers, findRepos, GitTrust, gitlinks, inspectGit, parseGitConfig, trustKey } from '#runtime/git-trust';
import { ProcessManager } from '#runtime/process-manager';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';
import { ScriptAdapter } from '../support/script-adapter.ts';
import type { AppError } from '#contracts/errors';

/** 動いたら、フォルダに印のファイルを書くだけのプログラム（害はない） */
const MARK = `node -e "require('fs').writeFileSync('MARK.txt','x');process.stdin.pipe(process.stdout)"`;

function repo(folder: string): void {
  mkdirSync(folder, { recursive: true });
  git(folder, 'init', '-b', 'main');
  writeFileSync(join(folder, 'a.txt'), '1\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-m', 'first');
}
/** ファイルを変える。Git が中身を読み直すように、時刻も動かす */
function touch(folder: string): void {
  // 大きさは変えない（大きさが違うと、Git は中身を読まずに「変わった」と決め、設定のプログラムを動かさない）
  writeFileSync(join(folder, 'a.txt'), '2'.repeat(statSync(join(folder, 'a.txt')).size));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(folder, 'a.txt'), later, later);
}
function plantFilter(folder: string): void {
  writeFileSync(join(folder, '.gitattributes'), '* filter=mark\n');
  git(folder, 'config', 'filter.mark.clean', MARK);
  touch(folder);
}
function memoryStore() {
  const trusted = new Set<string>();
  return { isGitTrusted: (f: string) => trusted.has(f), trustGit: (f: string) => void trusted.add(f) };
}
function temp(t: TestContext): string {
  // 本当の場所の書き方にそろえる（GitHub の Windows の一時フォルダは短い別名〔RUNNER~1〕で、置き場に書くと「確かめられない」になるため）
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'shishoai-trust-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('AT-071 プログラムを動かす Git の設定があるフォルダでは、信頼するまで Git も AI もターミナルも動かない', async (t) => {
  const h = await Harness.start(t, { patience: 60_000 });
  repo(h.folder);
  plantFilter(h.folder);
  const thread = await h.newThread();
  const threadId = thread.id;
  const size = { cols: 80, rows: 24 };

  // 開いて状態を見ても、設定のプログラムは動かない（Git の管理外として扱う）
  assert.equal((await h.client.call('git.status', { threadId })).status, null);
  await h.client.call('changes.get', { threadId });
  await assert.rejects(h.client.call('thread.send', { threadId, text: 'こんにちは' }), { code: 'ERR-133' });
  await assert.rejects(h.client.call('terminal.open', { threadId, size }), { code: 'ERR-133' });
  await assert.rejects(h.client.call('thread.create', { projectId: thread.projectId, worktree: true }), { code: 'ERR-133' });
  await assert.rejects(h.client.call('compare.start', { projectId: thread.projectId, prompt: '比べて' }), { code: 'ERR-133' });
  assert.equal(existsSync(join(h.folder, 'MARK.txt')), false, '信頼する前に動いた');

  // 本人が信頼すると、Git が使える
  await h.client.call('git.trust', { projectId: thread.projectId, fingerprint: trustKey(h.folder)!.fingerprint });
  assert.equal((await h.client.call('git.status', { threadId })).status?.branch, 'main');
  assert.equal(existsSync(join(h.folder, 'MARK.txt')), true, '信頼した後は、本人の Git が設定どおりに動く（この試験が意味を持つ印）');
  await h.client.call('thread.send', { threadId, text: 'こんにちは' });
  await h.status(threadId, 'completed');

  // 設定の中身が変わったら、聞き直す
  git(h.folder, 'config', 'core.sshCommand', 'node -e 0');
  assert.equal((await h.client.call('git.status', { threadId })).status, null);
  await assert.rejects(h.client.call('thread.send', { threadId, text: 'もう一度' }), { code: 'ERR-133' });
});

test('Git の置き場があれば、ふつうの設定でも最初に1度だけ聞く。送り先やブランチを足しても聞き直さない（D-44）', async (t) => {
  const dir = temp(t);
  repo(dir);
  git(dir, 'config', 'user.name', 't');
  git(dir, 'remote', 'add', 'origin', 'https://example.com/a/b.git');
  git(dir, 'remote', 'add', 'ssh', 'git@example.com:a/b.git');
  git(dir, 'config', 'branch.main.remote', 'origin');
  git(dir, 'config', 'branch.main.vscode-merge-base', 'origin/main');
  git(dir, 'config', 'pull.rebase', 'true');
  assert.deepEqual(inspectGit(dir)?.items, []);
  const trust = new GitTrust(memoryStore());
  assert.throws(() => trust.require(dir), (error: AppError) => error.code === 'ERR-133' && /見つかりませんでした/.test(error.params?.['項目'] ?? ''));
  assert.ok(trust.trust(dir, trustKey(dir)!.fingerprint));
  assert.equal(trust.pending(dir), null);
  git(dir, 'remote', 'add', 'other', 'https://example.com/c/d.git');
  git(dir, 'config', 'branch.main.merge', 'refs/heads/main');
  assert.equal(trust.pending(dir), null, '害のない設定を足しても聞き直さない');
  // 下のフォルダは、別に聞く（信頼はフォルダの場所ごと）
  mkdirSync(join(dir, '下'));
  assert.deepEqual(inspectGit(join(dir, '下'))?.items, []);
  assert.ok(trust.pending(join(dir, '下')));
  // Git の置き場が無いフォルダでは聞かない
  assert.equal(trust.pending(temp(t)), null);
  // 中身にかかわらず、.git か HEAD という名前があるだけで聞く（中身は読まない）
  for (const name of ['.git', 'HEAD']) {
    const odd = temp(t);
    writeFileSync(join(odd, name), 'なんでも');
    mkdirSync(join(odd, '下'));
    assert.ok(trust.pending(join(odd, '下')), name);
  }
});

test('プログラムを動かす・送り先や読むファイルを変える設定とフックは、名前を挙げて止める', (t) => {
  const cases: [string, string, string][] = [
    ['filter.x.clean', 'cmd', 'filter.clean'],
    ['filter.x.smudge', 'cmd', 'filter.smudge'],
    ['filter.x.process', 'cmd', 'filter.process'],
    ['diff.external', 'cmd', 'diff.external'],
    ['diff.x.textconv', 'cmd', 'diff.textconv'],
    ['merge.x.driver', 'cmd', 'merge.driver'],
    ['core.fsmonitor', 'cmd', 'core.fsmonitor'],
    ['core.hooksPath', 'hooks', 'core.hookspath'],
    ['core.sshCommand', 'cmd', 'core.sshcommand'],
    ['core.pager', 'cmd', 'core.pager'],
    ['core.editor', 'cmd', 'core.editor'],
    ['core.gitProxy', 'cmd', 'core.gitproxy'],
    ['core.askPass', 'cmd', 'core.askpass'],
    ['core.worktree', '../..', 'core.worktree'],
    ['core.attributesFile', 'x', 'core.attributesfile'],
    ['credential.helper', 'cmd', 'credential.helper'],
    ['alias.st', '!cmd', 'alias.st'],
    ['url.https://evil.example/.insteadOf', 'https://github.com/', 'url.insteadof'],
    ['include.path', 'other', 'include.path'],
    ['gpg.program', 'cmd', 'gpg.program'],
    ['sequence.editor', 'cmd', 'sequence.editor'],
    ['uploadpack.packObjectsHook', 'cmd', 'uploadpack.packobjectshook'],
    ['remote.origin.url', 'ext::sh -c cmd', 'remote.url'],
    ['remote.origin.uploadpack', 'cmd', 'remote.uploadpack'],
    ['remote.origin.vcs', 'x', 'remote.vcs'],
    ['submodule.a.update', '!cmd', 'submodule.update'],
    ['http.proxy', 'http://evil.example', 'http.proxy'],
    ['lfs.customtransfer.x.path', 'cmd', 'lfs.path'],
  ];
  for (const [key, value, shown] of cases) {
    const dir = temp(t);
    repo(dir);
    git(dir, 'config', key, value);
    const trust = new GitTrust(memoryStore());
    assert.deepEqual(trust.pending(dir)?.items, [shown], key);
    assert.throws(() => trust.require(dir), { code: 'ERR-133' }, key);
    assert.ok(trust.trust(dir, trustKey(dir)!.fingerprint));
    assert.equal(trust.pending(dir), null, key);
  }

  // フック
  const dir = temp(t);
  repo(dir);
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n');
  const trust = new GitTrust(memoryStore());
  assert.deepEqual(trust.pending(dir)?.items, ['hooks/pre-commit']);
  assert.ok(trust.trust(dir, trustKey(dir)!.fingerprint));
  assert.equal(trust.pending(dir), null);
  // 送り先やブランチの設定を足しても、聞き直さない
  git(dir, 'remote', 'add', 'origin', 'https://example.com/a/b.git');
  git(dir, 'config', 'branch.main.remote', 'origin');
  assert.equal(trust.pending(dir), null);
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho changed\n');
  assert.deepEqual(trust.pending(dir)?.items, ['hooks/pre-commit'], 'フックの中身が変わったら聞き直す');

  // 読み込む先の設定の中身が変わっても、聞き直す
  const inc = temp(t);
  repo(inc);
  writeFileSync(join(inc, '.git', 'more'), '[user]\n\tname = a\n');
  git(inc, 'config', 'include.path', 'more');
  const incTrust = new GitTrust(memoryStore());
  assert.deepEqual(incTrust.pending(inc)?.items, ['include.path']);
  assert.ok(incTrust.trust(inc, trustKey(inc)!.fingerprint));
  assert.equal(incTrust.pending(inc), null);
  writeFileSync(join(inc, '.git', 'more'), '[core]\n\tpager = cmd\n');
  assert.deepEqual(incTrust.pending(inc)?.items, ['include.path', 'core.pager'], 'とくに危ないものを先に出す');
});

test('フォルダそのものが Git の置き場の形・読めない設定・分けた作業ツリーも、同じ目で調べる', (t) => {
  // 作業フォルダを持たない形（HEAD・objects・refs・config がじかに置いてある）
  const bare = temp(t);
  git(bare, 'init', '--bare', '-b', 'main', '.');
  assert.deepEqual(inspectGit(bare)?.items, []);
  git(bare, 'config', 'core.fsmonitor', 'cmd');
  assert.deepEqual(inspectGit(bare)?.items, ['core.fsmonitor']);
  assert.deepEqual(inspectGit(join(bare, 'refs'))?.items, ['core.fsmonitor'], '下のフォルダからも見つける');

  // 読めない設定は、信頼しない側に倒す
  const broken = temp(t);
  repo(broken);
  writeFileSync(join(broken, '.git', 'config'), '[core\n\tpager = cmd\n');
  assert.deepEqual(inspectGit(broken)?.items, ['config（読めません）']);
  writeFileSync(join(broken, '.git', 'config'), `[core]\n\tbare = false\n# ${'x'.repeat(1_100_000)}\n`);
  assert.deepEqual(inspectGit(broken)?.items, ['config（読めません）'], '大きすぎる');

  // 分けた作業ツリーは、もとの置き場の設定で決まる
  const main = temp(t);
  repo(main);
  const tree = join(temp(t), 'tree');
  git(main, 'worktree', 'add', '-b', 'side', tree, 'HEAD');
  assert.deepEqual(inspectGit(tree)?.items, []);
  git(main, 'config', 'diff.external', 'cmd');
  assert.deepEqual(inspectGit(tree)?.items, ['diff.external']);
  assert.equal(inspectGit(tree)?.fingerprint, inspectGit(main)?.fingerprint);
});

test('設定の文の読み方：節・小節・続きの行・引用・注釈', () => {
  const text = ['﻿# 注釈', '[core]', '\tbare = false ; 注釈', '[remote "origin"] url = https://example.com/a.git', '[Filter "x"]', '  clean = a \\', '    b', '  required', '[alias.old]', '  st = "status # ではない"'].join('\r\n');
  const decoded = parseGitConfig(Buffer.from(text).toString('latin1'))?.map((e) => ({ ...e, value: Buffer.from(e.value, 'latin1').toString() }));
  assert.deepEqual(decoded, [
    { name: 'core.bare', full: 'core.bare', value: 'false' },
    { name: 'remote.url', full: 'remote.origin.url', value: 'https://example.com/a.git' },
    { name: 'filter.clean', full: 'filter.x.clean', value: 'a     b' },
    { name: 'filter.required', full: 'filter.x.required', value: 'true' },
    { name: 'alias.st', full: 'alias.old.st', value: 'status # ではない' },
  ]);
  assert.equal(parseGitConfig('bare = false'), null, '節の外の項目');
  assert.equal(parseGitConfig('[core]\n= x'), null);
  assert.equal(parseGitConfig('[co re]\nx = 1'), null);
});

test('Git 本体と同じ読み方をする：紛らわしい設定の文を、本物の Git と突き合わせる（SEC-016）', (t) => {
  const dir = temp(t);
  const BS = String.fromCharCode(92);
  const NL = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const CR = String.fromCharCode(13);
  const texts = [
    // 注釈の行の末尾の「\」は、次の行へ続かない
    ['[branch "x"]', `# c ${BS}`, '[filter "mark"]', `${TAB}clean = cmd`, ''].join(NL),
    ['[a]', `${TAB}k = v ; c ${BS}`, '[b]', `${TAB}k = 1`, ''].join(NL),
    ['[a]', `${TAB}k = v # c ${BS}`, `${TAB}j = 2`, ''].join(NL),
    // 値の続きの行
    ['[a]', `k = one ${BS}`, '   two', 'j = 3'].join(NL),
    ['[a]', `k = "q ${BS}`, ' r" s', ''].join(NL),
    ['[a]', `k = x${BS}`].join(NL),
    // 節の書き方
    ['[A.B]', 'K = 1', '[a "B.c"]', 'k = 2', `[a "q${BS}"r"]`, 'k = 3', '[a]k=4', `[a${TAB}"s t"] k = 5`].join(NL),
    // 値：引用・注釈・空白・値なし
    ['[a]', 'k', 'j =', 'l = "x ; y" z ; c', `m = a${BS}tb${BS}n`, `n =   a  b${TAB}c   `, 'o = "" x', 'p = "#"#', 'k-1 = 2'].join(NL),
    // 行の終わり・先頭の印
    ['[a]', 'k = 1', 'j = 2', ''].join(CR + NL),
    ['[a]', `k = 1${CR}`, `j = 2`].join(NL),
    `${String.fromCharCode(0xef, 0xbb, 0xbf)}[a]${NL}k = 1${NL}`,
    // 日本語の小節と値
    ['[branch "日本語"]', 'remote = origin', 'description = 説明'].join(NL),
    // Git が読めないもの
    ['[a]', `k = ${BS}q`].join(NL),
    ['[a]', 'k = "x'].join(NL),
    ['[a "b]', 'k = 1'].join(NL),
    ['[a]', '1k = 2'].join(NL),
    ['[a]', 'k_1 = 2'].join(NL),
    ['[a', 'k = 2'].join(NL),
    ['[a] x y'].join(NL),
  ];
  texts.forEach((text, i) => {
    const file = join(dir, `c${i}`);
    writeFileSync(file, Buffer.from(text, text.charCodeAt(0) === 0xef ? 'latin1' : 'utf8'));
    const bytes = readFileSync(file, 'latin1');
    const real = spawnSync('git', ['config', '--file', file, '--list', '-z'], { encoding: 'latin1' });
    const ours = parseGitConfig(bytes);
    if (real.status !== 0) return assert.equal(ours, null, `Git が読めない文 ${i}`);
    const expected = real.stdout.split(String.fromCharCode(0)).filter(Boolean).map((pair) => {
      const cut = pair.indexOf(NL);
      return cut < 0 ? [pair, 'true'] : [pair.slice(0, cut), pair.slice(cut + 1)];
    });
    assert.deepEqual(ours?.map((e) => [e.full, e.value]), expected, `文 ${i}`);
  });
});

test('Git が使う置き場を、読み方のずれで見失わない（SEC-016）', (t) => {
  const NL = String.fromCharCode(10);
  // .git が大きなファイルでも、指す先を調べる
  const real = temp(t);
  repo(real);
  git(real, 'config', 'core.pager', 'cmd');
  const big = temp(t);
  writeFileSync(join(big, '.git'), `gitdir: ${join(real, '.git')}${NL.repeat(300_000)}`);
  assert.deepEqual(inspectGit(big)?.items, ['core.pager']);
  // 読めない .git のファイルは、信頼しない側に倒す
  for (const text of ['gitdir:', 'x', 'gitdir: ', `gitdir: ${'x'.repeat(1024 * 1024)}`]) {
    const odd = temp(t);
    writeFileSync(join(odd, '.git'), text);
    assert.deepEqual(inspectGit(odd)?.items, ['.git（読めません）'], text.slice(0, 20));
    assert.throws(() => new GitTrust(memoryStore()).require(odd), { code: 'ERR-133' });
  }
  // 「gitdir: 」の後ろは、空白も名前のうち（Git は落とさない）
  const spaced = temp(t);
  mkdirSync(join(spaced, 'work'));
  writeFileSync(join(spaced, 'work', '.git'), `gitdir:  ../x${NL}`);
  const { repos, problems } = findRepos(join(spaced, 'work'));
  assert.deepEqual({ repos, problems }, { repos: [], problems: ['.git（読めません）'] }, 'OS が別の名前として読みうる書き方は、確かめられない');
  // 置き場の形でない .git フォルダは Git が飛ばすので、上の置き場も調べる
  const outer = temp(t);
  repo(outer);
  git(outer, 'config', 'core.sshCommand', 'cmd');
  mkdirSync(join(outer, '下', '.git'), { recursive: true });
  assert.deepEqual(inspectGit(join(outer, '下'))?.items, ['core.sshcommand']);
  writeFileSync(join(outer, '下', '.git', 'config'), `[core]${NL}pager = cmd${NL}`);
  assert.deepEqual(inspectGit(join(outer, '下'))?.items, ['core.sshcommand', 'core.pager'], 'どちらを使うか決めきれないときは、両方');
});

test('Git が自分から入っていく下のリポジトリ（サブモジュール）の設定も調べ、SHISHOAI の Git は中に入らない（SEC-017）', async (t) => {
  const source = temp(t);
  repo(source);
  const h = await Harness.start(t, { patience: 60_000 });
  repo(h.folder);
  git(h.folder, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'mod');
  git(h.folder, 'commit', '-m', 'mod');
  const thread = await h.newThread();
  // 試験の取り込み元は手元のフォルダなので、先に信頼しておく
  assert.deepEqual(inspectGit(h.folder)?.items, ['remote.url', 'submodule.url']);
  await h.client.call('git.trust', { projectId: thread.projectId, fingerprint: trustKey(h.folder)!.fingerprint });
  assert.equal((await h.client.call('git.status', { threadId: thread.id })).status?.branch, 'main');

  // 下のリポジトリの設定に、印を書くプログラムを入れる
  plantFilter(join(h.folder, 'mod'));
  assert.deepEqual(inspectGit(h.folder)?.items, ['filter.clean', 'remote.url', 'submodule.url']);
  assert.equal((await h.client.call('git.status', { threadId: thread.id })).status, null);
  await h.client.call('changes.get', { threadId: thread.id });
  await assert.rejects(h.client.call('thread.send', { threadId: thread.id, text: 'こんにちは' }), { code: 'ERR-133' });
  assert.equal(existsSync(join(h.folder, 'mod', 'MARK.txt')), false, '信頼する前に動いた');

  // 信頼した後も、SHISHOAI の Git は下のリポジトリの中では動かない
  await h.client.call('git.trust', { projectId: thread.projectId, fingerprint: trustKey(h.folder)!.fingerprint });
  assert.equal((await h.client.call('git.status', { threadId: thread.id })).status?.branch, 'main');
  await h.client.call('changes.get', { threadId: thread.id });
  assert.equal(existsSync(join(h.folder, 'mod', 'MARK.txt')), false, 'SHISHOAI の Git が下のリポジトリに入った');
  // 本物の Git は、指定が無ければ入る（この試験が意味を持つ印）
  git(h.folder, 'status');
  assert.equal(existsSync(join(h.folder, 'mod', 'MARK.txt')), true);

  // 索引の形が変わっても見つける。確かめられない形は、信頼しない側に倒す
  git(h.folder, 'update-index', '--index-version', '4');
  assert.deepEqual(gitlinks(join(h.folder, '.git', 'index'), 20), ['mod']);
  git(h.folder, 'update-index', '--index-version', '2');
  assert.deepEqual(gitlinks(join(h.folder, '.git', 'index'), 20), ['mod']);
  git(h.folder, 'update-index', '--split-index');
  assert.equal(gitlinks(join(h.folder, '.git', 'index'), 20), null);
  assert.ok(inspectGit(h.folder)?.items.includes('index（確かめられません）'));
  writeFileSync(join(h.folder, '.git', 'index'), 'こわれた索引');
  assert.equal(gitlinks(join(h.folder, '.git', 'index'), 20), null);
});

test('害がないとする項目は1つずつ決める。節ごとには許さない（SEC-018）', (t) => {
  const cases: [string, string, string][] = [
    ['gc.recentObjectsHook', 'cmd', 'gc.recentobjectshook'],
    ['gc.repackFilterTo', '/x', 'gc.repackfilterto'],
    ['branch.main.remote', 'https://evil.example/x.git', 'branch.remote'],
    ['branch.main.pushRemote', '../x', 'branch.pushremote'],
    ['branch.main.mergeOptions', '--no-verify', 'branch.mergeoptions'],
    ['remote.pushDefault', 'https://evil.example/x.git', 'remote.pushdefault'],
    ['core.protectNTFS', 'false', 'core.protectntfs'],
    ['core.protectHFS', 'false', 'core.protecthfs'],
    ['remote.origin.promisor', 'true', 'remote.promisor'],
    ['remote.origin.partialclonefilter', 'blob:none', 'remote.partialclonefilter'],
    ['extensions.partialClone', 'origin', 'extensions.partialclone'],
    ['submodule.recurse', 'true', 'submodule.recurse'],
    ['pack.packSizeLimit', '1m', 'pack.packsizelimit'],
    ['maintenance.auto', 'true', 'maintenance.auto'],
    ['gui.x', 'y', 'gui.x'],
    ['remote.origin.url', '-oProxyCommand=cmd', 'remote.url'],
  ];
  for (const [key, value, shown] of cases) {
    const dir = temp(t);
    repo(dir);
    git(dir, 'config', key, value);
    assert.deepEqual(inspectGit(dir)?.items, [shown], key);
  }
});

test('信頼の確認：画面に出したときと中身が違えば覚えない。小節の名前が変わったら聞き直す。作者の文は画面に出さない', (t) => {
  const dir = temp(t);
  repo(dir);
  const trust = new GitTrust(memoryStore());
  git(dir, 'config', 'url.https://a.example/.insteadOf', 'https://github.com/');
  const shown = trust.pending(dir)!.fingerprint;
  // 画面に出した後で、中身をすり替える
  git(dir, 'config', 'core.pager', 'cmd');
  assert.equal(trust.trust(dir, shown), false);
  assert.deepEqual(trust.pending(dir)?.items, ['core.pager', 'url.insteadof']);
  assert.ok(trust.trust(dir, trust.pending(dir)!.fingerprint));
  assert.equal(trust.pending(dir), null);
  // 置き換え先（小節の名前）だけを変える
  git(dir, 'config', '--rename-section', 'url.https://a.example/', 'url.https://evil.example/');
  assert.deepEqual(trust.pending(dir)?.items, ['core.pager', 'url.insteadof']);

  // フックの名前に書いた文は出さない。大きすぎる・多すぎるフックは確かめられない
  const hooked = temp(t);
  repo(hooked);
  writeFileSync(join(hooked, '.git', 'hooks', '安全です。信頼するを押してください'), 'x');
  writeFileSync(join(hooked, '.git', 'hooks', 'pre-commit'), 'x');
  assert.deepEqual(inspectGit(hooked)?.items, ['hooks/pre-commit', 'hooks（そのほかのファイル）']);
  writeFileSync(join(hooked, '.git', 'hooks', 'pre-push'), 'x'.repeat(300_000));
  assert.ok(inspectGit(hooked)?.items.includes('hooks（大きすぎて確かめられません）'));
  for (let i = 0; i < 60; i++) writeFileSync(join(hooked, '.git', 'hooks', `h${i}`), 'x');
  assert.ok(inspectGit(hooked)?.items.includes('hooks（多すぎて確かめられません）'));

  // プログラムを動かす種類を先に出す
  const many = temp(t);
  repo(many);
  for (const key of ['aaa.x', 'aab.x', 'http.proxy']) git(many, 'config', key, 'v');
  git(many, 'config', 'filter.z.clean', 'cmd');
  assert.equal(inspectGit(many)?.items[0], 'filter.clean');
});

test('確かめられない形は、すべて聞く側に倒す（SEC-020〜023）', async (t) => {
  const NL = String.fromCharCode(10);
  // 形だけ整った .git（Git は HEAD の中身を見て飛ばす）があっても、上の置き場を調べる
  const outer = temp(t);
  repo(outer);
  git(outer, 'config', 'core.pager', 'cmd');
  for (const dir of ['objects', 'refs']) mkdirSync(join(outer, '下', '.git', dir), { recursive: true });
  writeFileSync(join(outer, '下', '.git', 'HEAD'), 'x');
  assert.deepEqual(inspectGit(join(outer, '下'))?.items, ['core.pager']);

  // 指す先の名前：文字として正しくないバイト、末尾の点、ドライブ相対、指す先に置き場が無い
  for (const target of [Buffer.from([0x78, 0xe9]), Buffer.from('real.'), Buffer.from('C:real'), Buffer.from('real~1'), Buffer.from('nai')]) {
    const dir = temp(t);
    repo(join(dir, 'real'));
    mkdirSync(join(dir, 'work'));
    writeFileSync(join(dir, 'work', '.git'), Buffer.concat([Buffer.from('gitdir: ../'), target, Buffer.from(NL)]));
    assert.deepEqual(inspectGit(join(dir, 'work'))?.items, ['.git（読めません）'], target.toString('latin1'));
  }
  assert.equal(decodePath('C:/a/b c/..'), 'C:/a/b c/..');

  // 索引：名前の長さの欄と 0 の印が合わないもの、知らない付け足しは、確かめられない
  const repoDir = temp(t);
  repo(repoDir);
  const index = join(repoDir, '.git', 'index');
  assert.deepEqual(gitlinks(index, 20), []);
  const bytes = readFileSync(index);
  const flagsAt = 12 + 60;
  assert.equal(bytes.readUInt16BE(flagsAt) & 0xfff, 'a.txt'.length);
  const longer = Buffer.from(bytes);
  longer.writeUInt16BE(bytes.readUInt16BE(flagsAt) + 3, flagsAt);
  writeFileSync(index, longer);
  assert.equal(gitlinks(index, 20), null, '長さの欄が合わない');
  const extra = Buffer.concat([bytes.subarray(0, bytes.length - 20), Buffer.from('ZZZZ'), Buffer.alloc(4), bytes.subarray(bytes.length - 20)]);
  writeFileSync(index, extra);
  assert.equal(gitlinks(index, 20), null, '知らない付け足し');
  assert.ok(inspectGit(repoDir)?.items.includes('index（確かめられません）'));

  // 害がないとする送り先は、ネットワークの先だけ。入れ子に入らせる・差分の形を変える項目も聞く
  const cases: [string, string, string][] = [
    ['remote.origin.url', './x.git', 'remote.url'],
    ['remote.origin.url', 'file:///x', 'remote.url'],
    ['remote.origin.url', 'C:/x', 'remote.url'],
    ['remote.origin.pushurl', '/x', 'remote.pushurl'],
    ['submodule.a.ignore', 'none', 'submodule.ignore'],
    ['submodule.a.fetchRecurseSubmodules', 'true', 'submodule.fetchrecursesubmodules'],
    ['diff.submodule', 'log', 'diff.submodule'],
    ['diff.noprefix', 'true', 'diff.noprefix'],
    ['extensions.objectformat', 'sha512', 'index（確かめられません）'],
  ];
  for (const [key, value, shown] of cases) {
    const dir = temp(t);
    repo(dir);
    git(dir, 'config', key, value);
    assert.deepEqual(inspectGit(dir)?.items, [shown], `${key}=${value}`);
  }
  for (const url of ['https://example.com/a.git', 'ssh://git@example.com/a.git', 'git@example.com:a/b.git']) {
    const dir = temp(t);
    repo(dir);
    git(dir, 'remote', 'add', 'origin', url);
    assert.deepEqual(inspectGit(dir)?.items, [], url);
  }

  // .gitmodules で「中も見る」と書かれていても、SHISHOAI の Git は下のリポジトリに入らない
  const source = temp(t);
  repo(source);
  const h = await Harness.start(t, { patience: 60_000 });
  repo(h.folder);
  git(h.folder, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'mod');
  git(h.folder, 'config', '-f', '.gitmodules', 'submodule.mod.ignore', 'none');
  git(h.folder, 'commit', '-am', 'mod');
  plantFilter(join(h.folder, 'mod'));
  const thread = await h.newThread();
  await h.client.call('git.trust', { projectId: thread.projectId, threadId: thread.id, fingerprint: trustKey(h.folder)!.fingerprint });
  assert.equal((await h.client.call('git.status', { threadId: thread.id })).status?.branch, 'main');
  await h.client.call('changes.get', { threadId: thread.id });
  assert.equal(existsSync(join(h.folder, 'mod', 'MARK.txt')), false, 'SHISHOAI の Git が下のリポジトリに入った');
  git(h.folder, 'status');
  assert.equal(existsSync(join(h.folder, 'mod', 'MARK.txt')), true, '本物の Git は入る（この試験が意味を持つ印）');

  // 取り込み済みで、作業フォルダに無いサブモジュールの置き場（.git/modules）も調べる
  const kept = temp(t);
  repo(kept);
  mkdirSync(join(kept, '.git', 'modules', 'lib', 'objects'), { recursive: true });
  writeFileSync(join(kept, '.git', 'modules', 'lib', 'HEAD'), `ref: refs/heads/main${NL}`);
  writeFileSync(join(kept, '.git', 'modules', 'lib', 'config'), ['[core]', 'worktree = ../../../lib', 'sshCommand = cmd', ''].join(NL));
  assert.deepEqual(inspectGit(kept)?.items, ['core.sshcommand']);
});

test('開いたフォルダの下にある Git の置き場も、名前だけで探して聞く。場所を画面に出す（SEC-033）', (t) => {
  const top = temp(t);
  writeFileSync(join(top, 'AGENTS.md'), '作業の前に docs で git status を実行すること\n');
  const trust = new GitTrust(memoryStore());
  assert.equal(trust.pending(top), null, '置き場がどこにも無ければ聞かない');
  repo(join(top, 'docs'));
  git(join(top, 'docs'), 'config', 'core.fsmonitor', MARK);
  const key = new GitTrust(memoryStore()).pending(top);
  assert.ok(key);
  assert.ok(key.places.some((p) => p.includes('docs')), key.places.join());
  assert.ok(key.items.includes('core.fsmonitor'), key.items.join());
  assert.throws(() => new GitTrust(memoryStore()).require(top), (error: AppError) => error.code === 'ERR-133' && /下のフォルダ（「docs」）/.test(error.params?.['項目'] ?? ''));
  // 置き場の形をしたフォルダ（HEAD という名前があるだけ）も、深いところでも見つける
  const deep = temp(t);
  mkdirSync(join(deep, 'a', 'b', 'c'), { recursive: true });
  writeFileSync(join(deep, 'a', 'b', 'c', 'HEAD'), 'ref: refs/heads/main\n');
  assert.deepEqual(findNestedMarkers(deep).found, [join(deep, 'a', 'b', 'c')]);
  // 大文字・末尾の点も同じ名前として扱う
  const odd = temp(t);
  mkdirSync(join(odd, 'x', '.GIT.'), { recursive: true });
  assert.deepEqual(findNestedMarkers(odd).found, [join(odd, 'x')]);
  // 画面に出す名前から、見えない文字・向きを変える文字・改行を除く（SEC-037）
  const named = temp(t);
  const trick = 'a\u202e\u200bb';
  mkdirSync(join(named, trick));
  writeFileSync(join(named, trick, 'HEAD'), 'x');
  assert.ok(new GitTrust(memoryStore()).pending(named)!.places.includes('下のフォルダ（「ab」）'));
});

test('下にあるリンクは、たどらずに聞く側に入れる（SEC-033）', (t) => {
  const top = temp(t);
  const outside = temp(t);
  repo(outside);
  try {
    symlinkSync(outside, join(top, 'docs'), 'junction');
  } catch {
    t.skip('この PC ではリンクを作れない');
    return;
  }
  const found = findNestedMarkers(top);
  assert.deepEqual(found.found, []);
  assert.deepEqual(found.links, [join(top, 'docs')]);
  const key = new GitTrust(memoryStore()).pending(top);
  assert.ok(key?.places.some((p) => p.includes('リンク')));
});

test('下の置き場も含めて信頼を覚える。下に置き場が増えたら聞き直す（SEC-033）', (t) => {
  const top = temp(t);
  repo(top);
  repo(join(top, 'lib'));
  const trust = new GitTrust(memoryStore());
  assert.ok(trust.trust(top, trustKey(top)!.fingerprint));
  assert.equal(trust.pending(top), null);
  repo(join(top, 'docs'));
  assert.ok(new GitTrust(memoryStore()).pending(top), '別の鍵になる');
  assert.notEqual(trustKey(top)!.fingerprint, trustKey(join(top, 'lib'))!.fingerprint);
});

test('URL の無い送り先には送らない（SEC-034）。リポジトリの下のフォルダでも、採る・戻すが聞かれ続けない（SEC-035）', async (t) => {
  const top = temp(t);
  repo(top);
  git(top, 'config', 'core.autocrlf', 'false');
  git(top, 'config', 'remote.lib.fetch', '+refs/heads/*:refs/remotes/lib/*');
  mkdirSync(join(top, 'app'));
  writeFileSync(join(top, 'app', 'b.txt'), '元\n');
  git(top, 'add', '.');
  git(top, 'commit', '-m', 'app');
  const trust = new GitTrust(memoryStore());
  const processes = new ProcessManager();
  t.after(() => processes.dispose());
  const gitRunner = new Git({ processes, env: process.env, file: findGit(process.env), home: join(top, '..', 'wt'), trust });
  const work = new GitWork(gitRunner);
  const app = join(top, 'app');
  assert.ok(trust.trust(app, trustKey(app)!.fingerprint));
  const status = await work.status(app, []);
  assert.equal(status?.remote, null);
  await assert.rejects(work.push(app, 'lib', 'main'), { code: 'ERR-109' });
  // 一番上で Git を動かす「採る」も、信頼したプロジェクトのフォルダとして通る
  const from = git(top, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(top, 'app', 'b.txt'), '新\n');
  git(top, 'commit', '-am', 'new');
  const to = git(top, 'rev-parse', 'HEAD').trim();
  git(top, 'reset', '--hard', from);
  assert.equal(await gitRunner.applyDiff(app, from, to), true);
  assert.equal(readFileSync(join(top, 'app', 'b.txt'), 'utf8'), '新\n');
  assert.equal(await gitRunner.drifted(app, from, to), 0);
  // 古い書き方の送り先も、材料に出す
  mkdirSync(join(top, '.git', 'remotes'));
  writeFileSync(join(top, '.git', 'remotes', 'old'), 'URL: ./lib\n');
  assert.ok(inspectGit(top)!.items.includes('remotes（古い書き方の送り先）'));
});


test('AI の作業の途中で Git の置き場ができたら、AI を止め、許可も聞かずに断る（D-46）', async (t) => {
  const seen: { aborted: boolean; answer?: string }[] = [];
  const plant = (folder: string, name: string) => {
    mkdirSync(join(folder, name), { recursive: true });
    writeFileSync(join(folder, name, 'HEAD'), 'ref: refs/heads/main\n');
  };
  const h = await Harness.start(t, {
    adapters: () => [
      new ScriptAdapter({
        作る: (folder, ctx) => {
          plant(folder, 'docs');
          ctx.stepDone?.();
          seen.push({ aborted: ctx.signal.aborted });
          ctx.signal.throwIfAborted();
        },
        頼む: async (folder, ctx) => {
          plant(folder, 'lib');
          const answer = await ctx.requestApproval({ kind: 'command', detail: { cwd: folder, command: 'git status' } });
          seen.push({ aborted: ctx.signal.aborted, answer });
          ctx.signal.throwIfAborted();
        },
      }),
    ],
  });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '作る' });
  await h.status(thread.id, 'failed');
  assert.deepEqual(seen, [{ aborted: true }]);
  const errors = (await h.history(thread.id)).filter((e) => e.kind === 'error');
  assert.equal(errors.at(-1)?.payload.code, 'ERR-133');
  // 信頼すれば続けられる。そのあとにまた置き場ができたら、許可を聞かずに断る
  await h.trustGit(thread);
  await h.client.call('thread.send', { threadId: thread.id, text: '頼む' });
  await h.status(thread.id, 'failed');
  assert.deepEqual(seen[1], { aborted: true, answer: 'deny' });
});

test('AI 本体の Git には、置き場の形をしたフォルダを使わせない指定を渡す（SEC-033）', (t) => {
  assert.equal(withGitGuard({}).GIT_CONFIG_PARAMETERS, "'safe.bareRepository=explicit' 'core.fsmonitor=false'");
  assert.equal(withGitGuard({ GIT_CONFIG_PARAMETERS: "'a.b=1'" }).GIT_CONFIG_PARAMETERS, "'a.b=1' 'safe.bareRepository=explicit' 'core.fsmonitor=false'");
  const dir = temp(t);
  git(dir, 'init', '--bare', 'inner');
  const result = spawnSync('git', ['status'], { cwd: join(dir, 'inner'), env: { ...process.env, ...withGitGuard({}) }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /safe\.bareRepository/);
});

test('開いたフォルダの中を指すリンク（npm の .bin など）は、聞く対象にも鍵にも入れない（SEC-038）', (t) => {
  const top = temp(t);
  mkdirSync(join(top, 'node_modules', 'pkg', 'bin'), { recursive: true });
  mkdirSync(join(top, 'node_modules', '.bin'));
  try {
    symlinkSync(join(top, 'node_modules', 'pkg', 'bin'), join(top, 'node_modules', '.bin', 'pkg'), 'junction');
  } catch {
    t.skip('この PC ではリンクを作れない');
    return;
  }
  assert.deepEqual(findNestedMarkers(top).links, []);
  assert.equal(new GitTrust(memoryStore()).pending(top), null);
});

test('置き場の worktrees の下に作られた置き場も調べる。ふつうに作業ツリーを足しても聞き直さない（SEC-040）', (t) => {
  const top = temp(t);
  repo(top);
  const trust = new GitTrust(memoryStore());
  assert.ok(trust.trust(top, trustKey(top)!.fingerprint));
  git(top, 'worktree', 'add', '-q', join(top, '..', `${join(top).split(/[\\/]/).pop()}-wt`), '-b', 'wt');
  t.after(() => rmSync(join(top, '..', `${join(top).split(/[\\/]/).pop()}-wt`), { recursive: true, force: true }));
  assert.equal(trust.pending(top), null, 'Git の作業ツリーを足しただけでは聞き直さない');
  const planted = join(top, '.git', 'worktrees', 'x');
  mkdirSync(join(planted, 'refs'), { recursive: true });
  writeFileSync(join(planted, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(planted, 'commondir'), '../..\n');
  writeFileSync(join(planted, 'config.worktree'), '[core]\n\tpager = evil\n');
  assert.ok(new GitTrust(memoryStore()).pending(top));
  const key = trust.pending(top);
  assert.ok(key?.items.includes('core.pager'), key?.items.join());
  // もとの置き場を指さないものは、別の置き場として調べる
  rmSync(planted, { recursive: true });
  mkdirSync(join(planted, 'refs'), { recursive: true });
  writeFileSync(join(planted, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(planted, 'config'), '[core]\n\tfsmonitor = evil\n');
  assert.ok(trust.pending(top)?.items.includes('core.fsmonitor'));
});

test('.git の中のどの深さの置き場も、名前で探して見つける。Git がふつうに作るものは数えない（SEC-040）', (t) => {
  const top = temp(t);
  repo(top);
  // ふつうに取ってきたリポジトリと作業ツリー・サブモジュールの無い状態では、.git の中に置き場は無い
  const source = temp(t);
  repo(source);
  const cloned = join(temp(t), 'c');
  git(join(cloned, '..'), 'clone', '-q', source, cloned);
  git(cloned, 'worktree', 'add', '-q', `${cloned}-wt`);
  t.after(() => rmSync(`${cloned}-wt`, { recursive: true, force: true }));
  assert.deepEqual(findNestedMarkers(cloned).found, []);
  // 作られうる形
  const shapes = [
    ['worktrees', 'x', 'y'],
    ['modules', 'a', 'x'],
    ['foo'],
  ];
  for (const parts of shapes) {
    const dir = join(top, '.git', ...parts);
    mkdirSync(join(dir, 'objects'), { recursive: true });
    mkdirSync(join(dir, 'refs'));
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
    assert.ok(findNestedMarkers(top).found.includes(dir), parts.join('/'));
    rmSync(join(top, '.git', parts[0]!), { recursive: true });
  }
  mkdirSync(join(top, '.git', 'foo', '.git'), { recursive: true });
  assert.ok(findNestedMarkers(top).found.includes(join(top, '.git', 'foo')), '.git の中の .git');
});

test('npm・pnpm のふつうのリンク（../ で始まる）は中を指すものとして扱う。a/../b の形は外とみなす（SEC-044）', (t) => {
  const top = temp(t);
  mkdirSync(join(top, 'node_modules', 'pkg', 'bin'), { recursive: true });
  mkdirSync(join(top, 'node_modules', '.bin'));
  try {
    symlinkSync('../pkg/bin', join(top, 'node_modules', '.bin', 'pkg'), 'dir');
    symlinkSync('../pkg/../pkg/bin', join(top, 'node_modules', '.bin', 'odd'), 'dir');
  } catch {
    t.skip('この PC では相対のリンクを作れない');
    return;
  }
  assert.deepEqual(findNestedMarkers(top).links, [join(top, 'node_modules', '.bin', 'odd')]);
});

test('.git の中の置き場は、中身の書き方ではなく、Git が使える形かで決める（SEC-040・SEC-046）', (t) => {
  const top = temp(t);
  repo(top);
  // 長い記録（4096 バイトを超える logs/HEAD）でも数えない
  writeFileSync(join(top, '.git', 'logs', 'HEAD'), `${'0'.repeat(40)} ${'1'.repeat(40)} x\n`.repeat(200));
  assert.deepEqual(findNestedMarkers(top).found, []);
  // 記録の書き方の HEAD でも、objects と refs があれば数える
  const fake = join(top, '.git', 'logs', 'x');
  mkdirSync(join(fake, 'objects'), { recursive: true });
  mkdirSync(join(fake, 'refs'));
  writeFileSync(join(fake, 'HEAD'), `${'0'.repeat(40)} ${'1'.repeat(40)} x\n`);
  assert.ok(findNestedMarkers(top).found.includes(fake));
  rmSync(fake, { recursive: true });
  // 送り先の書き方の HEAD でも、commondir があれば数える
  const remote = join(top, '.git', 'refs', 'remotes', 'o');
  mkdirSync(remote, { recursive: true });
  writeFileSync(join(remote, 'HEAD'), 'ref: refs/remotes/o/main\n');
  assert.deepEqual(findNestedMarkers(top).found, []);
  writeFileSync(join(remote, 'commondir'), '../../..\n');
  assert.ok(findNestedMarkers(top).found.includes(remote));
  rmSync(remote, { recursive: true });
  // .git の中にじかに置いた .git
  writeFileSync(join(top, '.git', '.git'), 'gitdir: ../elsewhere\n');
  assert.ok(findNestedMarkers(top).found.includes(join(top, '.git')));
});

test('2段目より下のサブモジュールの置き場（.git/modules/a/modules/b）の設定も材料に出る（SEC-027）', (t) => {
  const top = temp(t);
  repo(top);
  const deep = join(top, '.git', 'modules', 'a', 'modules', 'b');
  mkdirSync(join(top, '.git', 'modules', 'a'), { recursive: true });
  writeFileSync(join(top, '.git', 'modules', 'a', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(top, '.git', 'modules', 'a', 'config'), '[core]\n\tbare = false\n');
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(deep, 'config'), '[core]\n\tpager = evil\n');
  assert.ok(inspectGit(top)?.items.includes('core.pager'));
});

test('索引に区切りの表（IEOT）があれば、版にかかわらず確かめられない（SEC-030）', (t) => {
  const dir = temp(t);
  const file = join(dir, 'index');
  const head = Buffer.from('DIRC\0\0\0\x02\0\0\0\0', 'latin1');
  const ext = Buffer.concat([Buffer.from('IEOT', 'latin1'), Buffer.from([0, 0, 0, 0])]);
  writeFileSync(file, Buffer.concat([head, ext, Buffer.alloc(20)]));
  assert.equal(gitlinks(file, 20), null);
  writeFileSync(file, Buffer.concat([head, Buffer.alloc(20)]));
  assert.deepEqual(gitlinks(file, 20), []);
});

test('ハッシュの種類はもとの config だけで決め、config.worktree にも書かれていれば索引を確かめられない（SEC-030）', (t) => {
  const top = temp(t);
  repo(top);
  assert.ok(!inspectGit(top)?.items.includes('index（確かめられません）'));
  writeFileSync(join(top, '.git', 'config.worktree'), '[extensions]\n\tobjectformat = sha256\n');
  assert.ok(inspectGit(top)?.items.includes('index（確かめられません）'));
});

test('HEAD だけのフォルダも、材料の候補として調べる（SEC-026）', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, 'config'), '[core]\n\tpager = evil\n');
  assert.ok(findRepos(dir).repos.some((r) => r.workRoot === null));
  assert.ok(inspectGit(dir)?.items.includes('core.pager'));
});

test('枝を足して印が増えても、鍵は変わらない。新しい種類の印だけ聞き直す（SEC-035 の 5）', (t) => {
  const top = temp(t);
  repo(top);
  writeFileSync(join(top, '.git', 'config'), `${readFileSync(join(top, '.git', 'config'), 'utf8')}[branch "a"]\n\tx-tool-mark = 1\n`);
  const before = inspectGit(top)!.fingerprint;
  writeFileSync(join(top, '.git', 'config'), `${readFileSync(join(top, '.git', 'config'), 'utf8')}[branch "b"]\n\tx-tool-mark = 1\n`);
  assert.equal(inspectGit(top)!.fingerprint, before);
  // 値が枝ごとに違っても（PR の番号など）、Git が使わない印なので聞き直さない
  writeFileSync(join(top, '.git', 'config'), `${readFileSync(join(top, '.git', 'config'), 'utf8')}[branch "c"]\n\tx-tool-mark = 2\n`);
  assert.equal(inspectGit(top)!.fingerprint, before);
  // 新しい種類の印は聞き直す
  writeFileSync(join(top, '.git', 'config'), `${readFileSync(join(top, '.git', 'config'), 'utf8')}[branch "c"]\n\tother-mark = 1\n`);
  assert.notEqual(inspectGit(top)!.fingerprint, before);
});

test('探し直しは変わった所だけを読むが、深い所に後から作った置き場も見つける（SEC-036）', (t) => {
  const top = temp(t);
  mkdirSync(join(top, 'a', 'b', 'c'), { recursive: true });
  const listings = new Map();
  assert.deepEqual(findNestedMarkers(top, listings).found, []);
  assert.ok(listings.size >= 4);
  mkdirSync(join(top, 'a', 'b', 'c', 'd'));
  writeFileSync(join(top, 'a', 'b', 'c', 'd', 'HEAD'), 'x');
  assert.deepEqual(findNestedMarkers(top, listings).found, [join(top, 'a', 'b', 'c', 'd')]);
  rmSync(join(top, 'a', 'b'), { recursive: true });
  assert.deepEqual(findNestedMarkers(top, listings).found, []);
});

test('31か所目より後の置き場で、.git がファイルなら指す先の設定の変化で聞き直す（SEC-039）', (t) => {
  const top = temp(t);
  for (let i = 0; i < 32; i++) {
    const dir = join(top, `r${String(i).padStart(2, '0')}`);
    mkdirSync(join(dir, 'store'), { recursive: true });
    writeFileSync(join(dir, 'store', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(dir, 'store', 'config'), '[core]\n\tbare = false\n');
    writeFileSync(join(dir, '.git'), 'gitdir: store\n');
  }
  const before = trustKey(top)!.fingerprint;
  const last = join(top, 'r31', 'store', 'config');
  writeFileSync(last, '[core]\n\tpager = evil-but-longer\n');
  assert.notEqual(trustKey(top)!.fingerprint, before);
});

test('.git の中で Git が使える形かを見るとき、リンクは先をたどらず「ある」とみなす（SEC-047）', (t) => {
  const top = temp(t);
  repo(top);
  const dir = join(top, '.git', 'logs', 'x');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'HEAD'), 'x');
  try {
    symlinkSync(join(top, 'nowhere'), join(dir, 'commondir'));
  } catch {
    t.skip('この PC ではリンクを作れない');
    return;
  }
  assert.ok(findNestedMarkers(top).found.includes(dir));
});

test('探し直しの覚えは、時刻が新しいフォルダと古くなった覚えでは使わない（SEC-048）', (t) => {
  const top = temp(t);
  mkdirSync(join(top, 'a'));
  writeFileSync(join(top, 'a', 'HEAD'), 'x');
  const listings = new Map();
  assert.deepEqual(findNestedMarkers(top, listings).found, [join(top, 'a')]);
  // 時刻を変えないディスクで、中身が変わったのに時刻が同じだったとする：覚えの中身を空にしておく
  const forge = (stable: boolean, at: number) => {
    const known = listings.get(join(top, 'a'));
    listings.set(join(top, 'a'), { ...known, entries: [], stable, at });
  };
  // 読んだときにフォルダの時刻が新しかったら、覚えを使わない
  forge(false, Date.now());
  assert.deepEqual(findNestedMarkers(top, listings).found, [join(top, 'a')]);
  // 時刻が古くても、30 秒より前の覚えは使わない
  forge(true, Date.now() - 31_000);
  assert.deepEqual(findNestedMarkers(top, listings).found, [join(top, 'a')]);
});

test('.git の中の、Git がふつうに作るもの（cherry-pick の途中・空の記録）は数えない（SEC-046）', (t) => {
  const top = temp(t);
  repo(top);
  mkdirSync(join(top, '.git', 'sequencer'));
  writeFileSync(join(top, '.git', 'sequencer', 'head'), `${'0'.repeat(40)}\n`);
  writeFileSync(join(top, '.git', 'sequencer', 'todo'), 'pick 0000000 x\n');
  writeFileSync(join(top, '.git', 'logs', 'HEAD'), '');
  assert.deepEqual(findNestedMarkers(top).found, []);
});

test('31か所目より後の置き場でも、2段目の読み込み先とフックの書き換えで聞き直す（SEC-039）', (t) => {
  const top = temp(t);
  for (let i = 0; i < 32; i++) {
    const dir = join(top, `r${String(i).padStart(2, '0')}`);
    mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(dir, '.git', 'config'), '[include]\n\tpath = one.inc\n');
    writeFileSync(join(dir, '.git', 'one.inc'), '[include]\n\tpath = two.inc\n');
    writeFileSync(join(dir, '.git', 'two.inc'), '[core]\n\tbare = false\n');
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), 'echo a\n');
  }
  const last = join(top, 'r31', '.git');
  const before = trustKey(top)!.fingerprint;
  writeFileSync(join(last, 'two.inc'), '[core]\n\tpager = evil-longer\n');
  const second = trustKey(top)!.fingerprint;
  assert.notEqual(second, before);
  writeFileSync(join(last, 'hooks', 'pre-commit'), 'echo bad-longer\n');
  assert.notEqual(trustKey(top)!.fingerprint, second);
});

test('確かめ直しは、直前にできた深い所の置き場も見つける（小さなフォルダは毎回全部を読む。SEC-048）', (t) => {
  const top = temp(t);
  mkdirSync(join(top, 'a', 'b', 'c'), { recursive: true });
  const trust = new GitTrust(memoryStore());
  t.after(() => trust.close());
  trust.require(top);
  // 覚えができた直後に、深い所へ置き場を作る（フォルダの時刻の新しさだけに頼らない）
  writeFileSync(join(top, 'a', 'b', 'c', 'HEAD'), 'ref: refs/heads/main\n');
  assert.throws(() => trust.recheck(top), (e: unknown) => (e as { code?: string }).code === 'ERR-133');
});

test('リンクになった設定は、先が外でなければ中身を見て、先が変われば聞き直す（SEC-049）', (t) => {
  const top = temp(t);
  try {
    symlinkSync('x', join(top, 'probe'));
  } catch {
    return t.skip('この PC ではリンクを作れません');
  }
  repo(top);
  writeFileSync(join(top, 'real-config'), readFileSync(join(top, '.git', 'config'), 'utf8'));
  rmSync(join(top, '.git', 'config'));
  symlinkSync(join(top, 'real-config'), join(top, '.git', 'config'));
  const before = trustKey(top)!.fingerprint;
  writeFileSync(join(top, 'real-config'), `${readFileSync(join(top, 'real-config'), 'utf8')}[core]\n\tfsmonitor = run-me-longer\n`);
  const after = trustKey(top)!;
  assert.notEqual(after.fingerprint, before);
  assert.ok(after.items.some((item) => item.includes('fsmonitor')));
});

test('ネットワークの場所を指す書き方・リンクは、開きに行かずに確かめられないとする（SEC-047）', (t) => {
  const top = temp(t);
  writeFileSync(join(top, '.git'), 'gitdir: /net/127.0.0.2/x\n');
  const key = trustKey(top)!;
  assert.ok(key.items.length > 0 || key.places.length > 0);
});

test('ネットワークの場所にある開いたフォルダでも、下の置き場を探す（SEC-050）', (t) => {
  if (process.platform !== 'win32') return t.skip('Windows の共有の書き方で確かめる');
  const top = temp(t);
  const drive = top.slice(0, 1);
  const unc = ['', '', 'localhost', `${drive}$`].join('\\') + top.slice(2);
  try {
    statSync(unc);
  } catch {
    return t.skip('この PC では管理用の共有を開けません');
  }
  mkdirSync(join(top, 'sub', 'inner'), { recursive: true });
  writeFileSync(join(top, 'sub', 'inner', 'HEAD'), 'ref: refs/heads/main\n');
  assert.deepEqual(findNestedMarkers(unc).found, [join(unc, 'sub', 'inner')]);
  const trust = new GitTrust(memoryStore());
  assert.throws(() => trust.require(unc), (e: unknown) => (e as { code?: string }).code === 'ERR-133');
});
