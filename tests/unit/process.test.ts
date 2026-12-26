/** 子プロセスの共通の入口と、1行1通の JSON-RPC */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { JsonLinePeer } from '#providers/json-rpc';
import { commandFor, ProcessManager } from '#runtime/process-manager';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('短いコマンドの結果を受け取り、時間切れなら止める', async (t) => {
  const manager = new ProcessManager();
  t.after(() => manager.dispose());
  const ok = await manager.run({ file: process.execPath, args: ['-e', 'console.log("はい"); process.exitCode = 3'], env: process.env }, 5000);
  assert.equal(ok.code, 3);
  assert.equal(ok.stdout.trim(), 'はい');
  await assert.rejects(manager.run({ file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: process.env }, 200));
  await assert.rejects(manager.run({ file: join(tmpdir(), 'no-such-cli'), args: [], env: process.env }, 5000));
});

test('止めると、孫のプロセスまで止まる', async (t) => {
  const manager = new ProcessManager();
  t.after(() => manager.dispose());
  const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); console.log(c.pid); setInterval(() => {}, 1000)`;
  const child = manager.start({ file: process.execPath, args: ['-e', script], env: process.env });
  const pid = Number(await new Promise((r) => child.stdout.once('data', r)));
  assert.ok(alive(pid));
  await child.kill();
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(pid), false);
});

test('Windows の .cmd も、空白や & のある場所から起動できる', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishoai-cmd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'A & B (日本語)');
  mkdirSync(dir);
  const file = join(dir, 'tool.cmd');
  writeFileSync(file, `@"${process.execPath}" -p "process.argv.slice(1).join('|')" %*\r\n`);
  const manager = new ProcessManager();
  const result = await manager.run({ file, args: ['login', "a='b c'"], env: process.env }, 5000);
  assert.equal(result.stdout.trim(), "login|a='b c'");
  assert.throws(() => manager.start({ file, args: ['x" & calc'], env: process.env }));
  assert.throws(() => manager.start({ file, args: ['%PATH%'], env: process.env }));
});

test('JSON-RPC：応答・知らせ・相手からの要求を分け、切れたら待ちを終える', async () => {
  const toPeer = new PassThrough();
  const fromPeer = new PassThrough();
  const notes: unknown[] = [];
  const peer = new JsonLinePeer(fromPeer, toPeer, {
    notification: (method, params) => notes.push([method, params]),
    request: async (method) => {
      if (method === 'ask') return { ok: true };
      throw new Error('秘密の中身');
    },
  });
  const sent = () => String(fromPeer.read() ?? '').trim().split('\n').map((l) => JSON.parse(l));
  const answer = peer.request('add', { a: 1 });
  const [{ id, method }] = sent();
  assert.equal(method, 'add');
  // 1文字の途中で切れても、行の途中で切れても読める。U+2028 は行の区切りではない
  const bytes = Buffer.from(`${JSON.stringify({ id, result: 'あ\u2028い' })}\n壊れた行\n{"method":"note","params":1}\n`);
  toPeer.write(bytes.subarray(0, 20));
  toPeer.write(bytes.subarray(20));
  assert.equal(await answer, 'あ\u2028い');
  toPeer.write('{"id":"s1","method":"ask"}\n{"id":"s2","method":"other"}\n');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(notes, [['note', 1]]);
  const replies = sent();
  assert.deepEqual(replies[0], { id: 's1', result: { ok: true } });
  assert.equal(replies[1].id, 's2');
  assert.doesNotMatch(JSON.stringify(replies[1]), /秘密/);
  const lost = peer.request('never', {});
  toPeer.end();
  await assert.rejects(lost);
  await assert.rejects(peer.request('after', {}));
});

test('.js の CLI は Node として動かす。配布したアプリ（Electron）の中では、アプリをもう1つ開かないよう Node の動きを指定する', () => {
  const spec = { file: '/opt/ai/cli.js', args: ['--version'], env: { PATH: '/bin' } };
  const plain = commandFor(spec, false);
  assert.deepEqual([plain.file, plain.args, plain.env], [process.execPath, ['/opt/ai/cli.js', '--version'], { PATH: '/bin' }]);
  const inApp = commandFor(spec, true);
  assert.deepEqual(inApp.env, { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' });
  // .js 以外にはつけない
  assert.equal(commandFor({ ...spec, file: '/opt/ai/codex' }, true).env, spec.env);
});
