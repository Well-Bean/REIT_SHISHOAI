/** Codex と Claude Code の Adapter を、約束どおりに話すテスト用の本体で確かめる。 */
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROVIDERS, type ProviderId } from '#contracts/dto';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { diffLines } from '#providers/diff';
import { ProcessManager } from '#runtime/process-manager';
import { adapterContract } from '../support/adapter-contract.ts';
import { fakeCli } from '../support/fake-cli.ts';
import { Harness, kinds, replyText } from '../support/harness.ts';

const prompts = { reply: '調子はどう', writeHello: '書いて', writeOutside: '外へ', endless: '長い処理' };

/**
 * AI の提供元ごとの Adapter（H2）。提供元（CD-003）を足すと、ここに足すまで型の検査が通らない。
 * 足した Adapter も、下の共通の境界の試験（許可・断る・外へ書けない・読むだけ・止める）を必ず通す。
 */
const ADAPTERS = {
  codex: ['codex', CodexAdapter],
  claude_code: ['claude', ClaudeAdapter],
} as const satisfies Record<ProviderId, readonly [string, typeof CodexAdapter | typeof ClaudeAdapter]>;

test('すべての AI の提供元に Adapter があり、共通の境界の試験を通す', () => {
  assert.deepEqual(Object.keys(ADAPTERS).sort(), [...PROVIDERS].sort());
});

for (const [bin, Adapter] of PROVIDERS.map((p) => ADAPTERS[p])) {
  const options = () => ({ adapters: (p: ConstructorParameters<typeof Adapter>[0]) => [new Adapter(p)], cli: fakeCli() });
  adapterContract({ name: bin, prompts, options });

  const ask = async (h: Harness, text: string, status: 'completed' | 'failed' = 'completed') => {
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text });
    await h.status(thread.id, status);
    return h.history(thread.id);
  };

  test(`${bin}：作業フォルダの外に書くコマンドは、人に聞かずに断る（SR-6）`, async (t) => {
    const h = await Harness.start(t, options());
    const events = await ask(h, '実行 echo x > ../outside.txt');
    assert.doesNotMatch(replyText(events), /accept|allow/);
    assert.ok(!kinds(events).includes('approval_request'));
  });

  const failures = [['落ちて', 'ERR-106'], ['上限', 'ERR-105'], ['ログイン切れ', 'ERR-103'], ...(bin === 'codex' ? [['キー切れ', 'ERR-103']] : [])] as [string, string][];
  for (const [text, code] of failures) {
    test(`${bin}：「${text}」は ${code} で知らせる`, async (t) => {
      const h = await Harness.start(t, options());
      const error = (await ask(h, text, 'failed')).find((e) => e.kind === 'error');
      assert.equal(error?.kind === 'error' && error.payload.code, code);
    });
  }

  test(`${bin}：止めた会話も、次の依頼で続きから始まる（AT-009）`, async (t) => {
    const setup = options();
    const h = await Harness.start(t, setup);
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: '長い処理' });
    await h.waitFor(() => h.events.some((e) => e.type === 'threadEvent' && e.data.kind === 'assistant_message'), '返事');
    await h.client.call('thread.stop', { threadId: thread.id });
    await h.restart();
    await h.client.call('events.subscribe', { threadIds: [thread.id] });
    await h.client.call('thread.send', { threadId: thread.id, text: '続き' });
    await h.status(thread.id, 'completed');
    const log = JSON.stringify(setup.cli.log());
    assert.match(log, bin === 'codex' ? /thread\/resume/ : /--resume/);
  });
}

test('codex：本人の設定のモデルが使えないときは、AI の既定のモデルで頼む', async (t) => {
  const cli = fakeCli({ model: 'gone' });
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p)], cli });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  const turn = cli.log().find((l) => l.kind === 'turn/start');
  assert.equal(turn?.params?.model, 'model-a');
  const start = cli.log().find((l) => l.kind === 'thread/start');
  assert.partialDeepStrictEqual(start?.params, { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' });
});

test('codex：決まった道具を渡す会話でだけ、本人が入れたプラグイン・Skills・MCP の道具を見せない', async (t) => {
  const cli = fakeCli();
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p)], cli });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'やあ' });
  await h.status(thread.id, 'completed');
  const started = () => cli.log().filter((l) => l.kind === 'thread/start').at(-1)?.params?.config ?? {};
  assert.deepEqual(Object.keys(started()), ['projects', 'mcp_servers'], '普段の会話では、本人の設定のまま');
  // 「読むだけ」と名のる道具・本人の設定で許してある道具も、必ず聞かせる（D-79）
  assert.deepEqual(started()['mcp_servers'], { mine: { default_tools_approval_mode: 'prompt', tools: { js: { approval_mode: 'prompt' } } } });

  const processes = new ProcessManager();
  t.after(() => processes.dispose());
  const adapter = new CodexAdapter(processes);
  await adapter.runTurn({
    threadId: 't', workPath: thread.workPath, text: 'やあ', launch: { file: cli.locate('codex')!, env: cli.env, apiKey: null }, permissionMode: 'ask', model: null, effort: null, ignorePatterns: [], sessionId: null,
    tools: { server: 'panel', url: 'http://127.0.0.1:1/mcp', token: 'x', tools: [] },
    signal: AbortSignal.timeout(20_000), setSession: () => {}, emit: () => {}, requestApproval: async () => 'deny',
  });
  assert.partialDeepStrictEqual(started(), { features: { plugins: false, apps: false }, skills: { include_instructions: false }, mcp_servers: { mine: { enabled: false }, panel: { url: 'http://127.0.0.1:1/mcp' } } });
});

test('codex：本人が入れた道具は、名前と渡す中身を見せて聞き、断れば動かさない（D-79）', async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p)], cli: fakeCli() });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '道具を使って' });
  const approval = await h.approval(thread.id);
  assert.equal(approval.kind, 'network');
  assert.deepEqual(approval.detail.tool, { name: 'mine / js', input: 'code: read("a")\nrun()' });
  await h.client.call('approval.respond', { approvalId: approval.id, decision: 'deny' });
  await h.status(thread.id, 'completed');
  assert.match(replyText(await h.history(thread.id)), /decline/);
});

test('作業フォルダの外の道具：聞いて許すと動き、「続けて使う」はプロジェクトに残り、取り消すとまた聞く（D-79）', async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p)], cli: fakeCli() });
  const kit = join(realpathSync.native(h.root), 'kit', 'scripts');
  mkdirSync(kit, { recursive: true });
  writeFileSync(join(kit, 'env.py'), '');
  const thread = await h.newThread();
  const text = `実行 python '${join(kit, 'env.py').replaceAll('\\', '/')}' --run build.py`;
  const ask = async (threadId: string) => {
    const seen = h.events.length;
    await h.client.call('thread.send', { threadId, text });
    await h.waitFor(() => h.events.slice(seen).some((e) => (e.type === 'approval' && e.data.status === 'pending') || (e.type === 'thread' && e.data.status === 'completed')), '許可か完了');
    const last = h.events.slice(seen).find((e) => e.type === 'approval');
    return last?.type === 'approval' ? last.data : null;
  };
  const answer = async (approvalId: string, rememberInThread: boolean) => {
    await h.client.call('approval.respond', { approvalId, decision: 'approve', rememberInThread });
    await h.status(thread.id, 'completed');
  };
  const project = async () => (await h.client.call('project.list', {})).items[0]!;

  const first = await ask(thread.id);
  assert.deepEqual(first?.detail.outside, { paths: [join(kit, 'env.py')], keep: [kit] });
  await answer(first!.id, false);
  assert.match(replyText(await h.history(thread.id)), /accept/);
  assert.deepEqual((await project()).toolPlaces, [], '選ばなければ覚えない');

  await answer((await ask(thread.id))!.id, true);
  assert.deepEqual((await project()).toolPlaces, [kit]);
  assert.equal(await ask(thread.id), null, '次からは聞かない');
  const other = await h.addThread(thread.projectId);
  assert.equal(await ask(other.id), null, '同じプロジェクトの別の会話でも聞かない');

  const { id: projectId, version } = await project();
  // 画面からは足せない
  const { project: same } = await h.client.call('project.update', { projectId, version, toolPlaces: [kit, h.root] });
  assert.deepEqual(same.toolPlaces, [kit]);
  await h.client.call('project.update', { projectId, version: same.version, toolPlaces: [] });
  assert.ok(await ask(other.id), '取り消すと、また聞く');
});

test('codex：知らない種類の要求には応じない', async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p)], cli: fakeCli() });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '知らない要求' });
  await h.status(thread.id, 'completed');
  assert.match(replyText(await h.history(thread.id)), /error/);
});

test('claude：読む道具は通し、知らない道具は断る', async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new ClaudeAdapter(p)], cli: fakeCli() });
  const { projectId } = await h.newThread();
  for (const [tool, expected, shown] of [['Read', 'allow', 1], ['RemoteTrigger', 'deny', 1], ['ToolSearch', 'allow', 0]] as const) {
    const thread = await h.addThread(projectId);
    await h.client.call('thread.send', { threadId: thread.id, text: `道具 ${tool}` });
    await h.status(thread.id, 'completed');
    const history = await h.history(thread.id);
    assert.equal(replyText(history), `結果：${expected}`);
    // 道具の説明を読み込むだけの内側の手順（ToolSearch）は、会話に出さない
    assert.equal(history.filter((e) => e.kind === 'tool_use').length, shown, tool);
  }
});

test('差分は、変わった行と前後だけを出す', () => {
  assert.deepEqual(diffLines(null, 'a\nb\n'), ['+a', '+b']);
  assert.deepEqual(diffLines('1\n2\n3\n4\n5\n6\n', '1\n2\n3\n4\nX\n6\n'), [' 2', ' 3', ' 4', '-5', '+X', ' 6']);
  assert.deepEqual(diffLines('a\na\n', 'a\n'), [' a', '-a']);
  assert.deepEqual(diffLines('a', null), ['-a']);
});
