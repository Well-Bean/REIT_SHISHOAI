/** モデルの選択と、別の AI で続ける（AT-054・056・059） */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import type { ProviderId } from '#contracts/dto';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import bundled from '../../resources/model-manifest.json' with { type: 'json' };
import { fakeCli, type FakeCli } from '../support/fake-cli.ts';
import { Harness, kinds, type HarnessOptions } from '../support/harness.ts';

const code = (expected: string) => (e: unknown) => (e as { code: string }).code === expected;
const A = { id: 'model-a', efforts: ['low', 'medium', 'high'] };
const B = { id: 'model-b', efforts: ['low', 'medium'] };

async function start(t: TestContext, cli: FakeCli, options: HarnessOptions = {}): Promise<Harness> {
  const h = await Harness.start(t, { ...options, cli, secrets: new MemorySecretStore(), adapters: (p) => [new ClaudeAdapter(p), new CodexAdapter(p)] });
  for (const provider of ['codex', 'claude_code'] as const) await h.client.call('models.refresh', { provider });
  return h;
}
const ids = async (h: Harness, provider: ProviderId = 'codex') => (await h.client.call('models.list', { provider })).items.map((m) => m.modelId);
async function codexThread(h: Harness) {
  const { project } = await h.client.call('project.create', { presetId: 'PS-4', folderPath: h.folder, name: 'a' });
  return { project, thread: await h.addThread(project.id) };
}
const ask = async (h: Harness, threadId: string, text = 'やあ') => {
  h.events.length = 0;
  await h.client.call('thread.send', { threadId, text });
  await h.status(threadId, 'completed');
};

test('モデルと深さを途中で変えると次の依頼から効き、別の会話は変わらない（AT-054）', async (t) => {
  const cli = fakeCli({ models: [A, B] });
  const h = await start(t, cli);
  const { project, thread } = await codexThread(h);
  const other = await h.addThread(project.id);
  const turns = () => cli.log().filter((l) => l.kind === 'turn/start').map((l) => [l.params!.model, l.params!.effort]);
  await h.client.call('events.subscribe', { threadIds: [thread.id, other.id] });
  await ask(h, thread.id);
  const { thread: changed } = await h.client.call('thread.setModel', { threadId: thread.id, model: 'model-b', reasoningEffort: 'high' });
  assert.deepEqual([changed.model, changed.reasoningEffort], ['model-b', 'high']);
  await ask(h, thread.id);
  await ask(h, other.id);
  // model-b で選べる一番近い深さは medium
  assert.deepEqual(turns(), [['model-a', 'medium'], ['model-b', 'medium'], ['model-a', 'medium']]);
  assert.ok(kinds(await h.history(thread.id)).includes('model_change'));
  await assert.rejects(h.client.call('thread.setModel', { threadId: thread.id, model: '--x y' }), code('ERR-002'));
});

test('Claude Code にも、選んだモデルと深さが渡る（AT-054）', async (t) => {
  const cli = fakeCli({ models: [A, B] });
  const h = await start(t, cli);
  const { project } = await h.client.call('project.create', { presetId: 'PS-1', folderPath: h.folder, name: 'a' });
  const thread = await h.addThread(project.id);
  await h.client.call('thread.setModel', { threadId: thread.id, model: 'model-a', reasoningEffort: 'high' });
  await ask(h, thread.id);
  const args = cli.log().findLast((l) => l.kind === 'query')!.args.join(' ');
  assert.match(args, /--model=model-a\b/);
  assert.match(args, /--effort=high\b/);
});

test('既定の AI が使えないときは、使える AI で始まる（AT-054）', async (t) => {
  const h = await start(t, fakeCli({ models: [A] }));
  const { project } = await codexThread(h);
  await h.client.call('ai.setMethod', { provider: 'codex', authMethod: 'none' });
  assert.equal((await h.addThread(project.id)).provider, 'claude_code');
});

test('別の AI で続けると、要点を持った新しい会話になる（AT-054）', async (t) => {
  const h = await start(t, fakeCli({ models: [A] }));
  const { thread } = await codexThread(h);
  await ask(h, thread.id, '合言葉はみかん');
  await assert.rejects(h.client.call('thread.handoff', { threadId: thread.id, provider: 'codex' }), code('ERR-008'));
  const { thread: next } = await h.client.call('thread.handoff', { threadId: thread.id, provider: 'claude_code' });
  assert.deepEqual([next.provider, next.workPath, next.model], ['claude_code', thread.workPath, null]);
  await h.client.call('events.subscribe', { threadIds: [next.id] });
  await ask(h, next.id, '続き');
  const events = await h.history(next.id);
  assert.equal(events[0]!.kind, 'handoff');
  const user = events.find((e) => e.kind === 'user_message');
  assert.ok(user?.kind === 'user_message' && user.payload.text === '続き');
  // テスト用の AI は、受け取った文をそのまま返す
  assert.match(events.map((e) => (e.kind === 'assistant_message' ? e.payload.delta : '')).join(''), /合言葉はみかん[\s\S]*続き/);
});

test('別の AI で続けるとき、そのモデルと深さも一緒に決められる（AT-054、D-75）', async (t) => {
  const h = await start(t, fakeCli({ models: [A, B] }));
  const { thread } = await codexThread(h);
  await ask(h, thread.id, '合言葉はみかん');
  const { thread: next } = await h.client.call('thread.handoff', { threadId: thread.id, provider: 'claude_code', model: 'model-b', reasoningEffort: 'low' });
  assert.deepEqual([next.provider, next.model, next.reasoningEffort], ['claude_code', 'model-b', 'low']);
  // もとの会話は変わらない。モデルの空は AI の既定
  const { thread: plain } = await h.client.call('thread.handoff', { threadId: thread.id, provider: 'claude_code', model: '' });
  assert.deepEqual([plain.model, plain.reasoningEffort], [null, thread.reasoningEffort]);
  await assert.rejects(h.client.call('thread.handoff', { threadId: thread.id, provider: 'claude_code', model: '--x y' }), code('ERR-002'));
});

test('消えたモデルを選んでいた会話は、次の依頼で既定に戻り、1度だけ知らせる（AT-056）', async (t) => {
  const cli = fakeCli({ models: [A, B] });
  const h = await start(t, cli);
  const { project, thread } = await codexThread(h);
  await h.client.call('thread.setModel', { threadId: thread.id, model: 'model-b' });
  await h.client.call('project.update', { projectId: project.id, version: 1, defaultModel: 'model-b' });
  cli.set({ models: [A] });
  await h.client.call('models.refresh', { provider: 'codex' });
  await ask(h, thread.id);
  await ask(h, thread.id);
  const gone = (await h.history(thread.id)).filter((e) => e.kind === 'model_change' && e.payload.gone);
  assert.equal(gone.length, 1);
  const fresh = await h.addThread(project.id);
  assert.equal(fresh.model, null);
  assert.equal((await h.history(fresh.id)).filter((e) => e.kind === 'model_change').length, 1);
  assert.equal((await h.client.call('project.list', {})).items[0]!.defaultModel, null);
});

test('取れないときは前回の一覧を日付つきで出し、手で入れたモデルはそのまま使う（AT-056）', async (t) => {
  const cli = fakeCli({ models: [A, B] });
  const h = await start(t, cli);
  cli.set({ models: [] });
  const list = await h.client.call('models.refresh', { provider: 'codex' });
  assert.equal(list.stale, true);
  assert.ok(list.fetchedAt);
  assert.deepEqual(list.items.map((m) => m.modelId), ['model-a', 'model-b']);
  const { thread } = await codexThread(h);
  await h.client.call('thread.setModel', { threadId: thread.id, model: 'hand-made' });
  await ask(h, thread.id);
  assert.equal(cli.log().findLast((l) => l.kind === 'turn/start')!.params!.model, 'hand-made');
});

test('一覧が1度も取れていないときは、一覧ファイルの現行のモデルを出す（AT-056）', async (t) => {
  const h = await start(t, fakeCli({ models: [] }));
  const list = await h.client.call('models.list', { provider: 'claude_code' });
  assert.equal(list.fetchedAt, null);
  assert.deepEqual(list.items.map((m) => m.modelId), bundled.providers.claude_code.models.filter((m) => m.status === 'current').map((m) => m.id));
});

test('公開場所の一覧ファイルを更新すると効き、取り直しを止めると読みに行かない（AT-059）', async (t) => {
  let file: unknown = null;
  let reads = 0;
  const server = createServer((_req, res) => {
    reads++;
    if (file) res.end(JSON.stringify(file));
    else res.writeHead(500).end();
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const cli = fakeCli({ models: [A, B, { id: 'model-c', efforts: [] }] });
  const manifestUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model-manifest.json`;
  const h = await start(t, cli, { manifestUrl, refreshMs: 50 });
  // 公開場所が壊れていても、同梱の版で動く
  assert.deepEqual(await ids(h), ['model-a', 'model-b', 'model-c']);

  const now = new Date().toISOString();
  file = {
    version: 1000,
    updatedAt: now,
    providers: {
      claude_code: { cli: { min: '1000.0.0', recommended: '1000.0.0' }, models: [] },
      codex: {
        cli: { min: '1.0.0', recommended: '1.0.0' },
        models: [
          { id: 'model-a', label: 'A', status: 'legacy' },
          { id: 'model-b', label: 'B の名前', status: 'current', addedAt: now },
          { id: 'model-c', label: 'C', status: 'current', minCli: '1000.0.0' },
          { id: 'model-d', label: 'D', status: 'current' },
        ],
      },
    },
  };
  await h.waitFor(() => h.events.some((e) => e.type === 'ai' && e.data.provider === 'claude_code' && e.data.versionStatus === 'unsupported'), '版の範囲が変わる');
  const { items } = await h.client.call('models.list', { provider: 'codex' });
  assert.deepEqual(items.map((m) => [m.modelId, m.displayName, m.isNew]), [['model-b', 'B の名前', true]]);

  const { settings } = await h.client.call('settings.get', {});
  await h.client.call('settings.update', { version: settings.version, modelRefreshEnabled: false });
  await new Promise((r) => setTimeout(r, 150));
  const before = reads;
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(reads, before);
  // 次の起動でも、保存した版を使い、読みに行かない
  await h.restart();
  assert.deepEqual(await ids(h), ['model-b']);
  assert.equal(reads, before);
});
