/** 内蔵ターミナル：人だけが打つ。入出力は残さず、AI の鍵は渡さない（AT-035） */
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { APP_ORIGIN } from '#contracts/methods';
import type { Env } from '#providers/process';
import { RpcClient } from '../../apps/ui/src/rpc-client.ts';
import { git } from '../support/git.ts';
import { Harness } from '../support/harness.ts';

const WINDOWS = process.platform === 'win32';
/** 打った文字と見分けるため、計算した結果を出させる */
const say = (mark: string) => (WINDOWS ? `Write-Output ("${mark}" + (40+2))\r` : `echo "${mark}$((40+2))"\r`);

/** 折り返しと色の指定を取り除いた、これまでの出力 */
function shown(h: Harness, terminalId: string): string {
  const raw = h.events.map((e) => (e.type === 'terminal' && e.data.terminalId === terminalId ? e.data.output : '')).join('');
  return raw.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}
async function open(h: Harness, threadId: string) {
  const { terminalId } = await h.client.call('terminal.open', { threadId, size: { cols: 400, rows: 30 } });
  const type = (data: string) => h.client.call('terminal.write', { terminalId, data });
  const see = (text: string) => h.waitFor(() => shown(h, terminalId).includes(text), `ターミナルに ${text} が出る`);
  return { terminalId, type, see };
}

test('作業フォルダで開き、打ったコマンドが動く。AI の鍵は渡らず、入出力はどこにも残らない', async (t) => {
  const env: Env = { ...process.env, ANTHROPIC_API_KEY: 'himitsu-a', OPENAI_API_KEY: 'himitsu-b', MY_API_KEY: 'himitsu-c', SHISHOAI_X: 'himitsu-d', FUTSUU: 'tsukau' };
  const h = await Harness.start(t, { patience: 30_000, env });
  const thread = await h.newThread();
  const { type, see, terminalId } = await open(h, thread.id);
  // 空白や Enter だけの入力も、そのまま届く
  await type(say('日本').slice(0, -1));
  await type(' ');
  await type('\r');
  await see('日本42');
  // 速く打っても、1秒100回の制限に当たらない
  for (const key of `${'#'.repeat(150)}\r`) await type(key);
  await h.client.call('git.status', { threadId: thread.id });
  await type(WINDOWS ? '"x" > here.txt; Get-ChildItem env: | Out-File -Encoding utf8 env.txt\r' : 'echo x > here.txt; env > env.txt\r');
  await type(say('おわり'));
  await see('おわり42');
  assert.ok(existsSync(join(h.folder, 'here.txt')));
  const seen = readFileSync(join(h.folder, 'env.txt'), 'utf8');
  assert.match(seen, /tsukau/);
  assert.doesNotMatch(seen, /himitsu/);

  // AI のコマンドはターミナルに流れない
  await h.client.call('thread.send', { threadId: thread.id, text: '実行 echo AIKARA' });
  await h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'approve' });
  await h.status(thread.id, 'completed');
  assert.doesNotMatch(shown(h, terminalId), /AIKARA/);

  assert.ok(!h.logs.some((l) => l.includes('日本') || l.includes('terminal.write')));
  assert.ok(!JSON.stringify(await h.history(thread.id)).includes('日本42'));
  await h.shutdown();
  for (const file of globSync(join(h.root, 'data', '*.*'))) assert.ok(!readFileSync(file).includes('日本'), file);
  await h.boot();
});

test('開いた画面だけが打て、閉じる・切れる・会話を消すと終わる', async (t) => {
  const h = await Harness.start(t, { patience: 30_000 });
  git(h.folder, 'init');
  git(h.folder, 'commit', '--allow-empty', '-m', 'first');
  const thread = await h.newThread();
  await h.trustGit(thread);
  const first = await open(h, thread.id);

  const pushed: string[] = [];
  const other = new RpcClient({
    connect: async () => ({ socket: h.socket({ origin: APP_ORIGIN }) as unknown as WebSocket, secret: h.secret }),
    onEvent: (e) => pushed.push(e.type),
  });
  t.after(() => other.close());
  await other.connect();
  await other.call('events.subscribe', { threadIds: [thread.id] });
  await assert.rejects(other.call('terminal.write', { terminalId: first.terminalId, data: 'x' }), { code: 'ERR-006' });
  await first.type(say('A'));
  await first.see('A42');
  assert.ok(!pushed.includes('terminal'), 'ほかの接続には流さない');

  await first.type('exit\r');
  await h.waitFor(() => h.events.some((e) => e.type === 'terminalExit' && e.data.terminalId === first.terminalId), '終わりの知らせ');
  await assert.rejects(first.type('x'), { code: 'ERR-006' });

  // 開いたままでも、分けた作業場所ごと会話を消せる
  const { thread: split } = await h.client.call('thread.create', { projectId: thread.projectId, worktree: true });
  const second = await open(h, split.id);
  await second.type(say('B'));
  await second.see('B42');
  await h.client.call('thread.delete', { threadId: split.id, removeWorktree: true });
  assert.ok(!existsSync(split.workPath));
  await assert.rejects(second.type('x'), { code: 'ERR-006' });
  await assert.rejects(open(h, split.id), { code: 'ERR-006' });
});

test('出力があふれても、画面が受け取るまで止めておく', async (t) => {
  const h = await Harness.start(t, { patience: 60_000 });
  const thread = await h.newThread();
  const { terminalId, type } = await open(h, thread.id);
  await type(WINDOWS ? '$s = "y" * 390; while ($true) { [Console]::WriteLine($s) }\r' : 'yes\r');
  const total = () => h.events.reduce((n, e) => n + (e.type === 'terminal' ? e.data.output.length : 0), 0);
  await h.waitFor(() => total() > 1_000_000, '上限まで出る');
  await new Promise((r) => setTimeout(r, 500));
  const held = total();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(total(), held, '止まっている');
  await h.client.call('terminal.ack', { terminalId, received: held });
  await h.waitFor(() => total() > held, '続きが出る');
  await h.client.call('terminal.close', { terminalId });
});

test('開いた面を会話ごとに覚える', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  assert.deepEqual(thread.pane, { changes: false, terminal: false });
  await h.client.call('thread.setPane', { threadId: thread.id, changes: true });
  await h.restart();
  assert.deepEqual((await h.client.call('thread.open', { threadId: thread.id })).thread.pane, { changes: true, terminal: false });
});
