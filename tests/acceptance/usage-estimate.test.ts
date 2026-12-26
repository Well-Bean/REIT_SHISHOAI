/**
 * AI の利用量の目安（FR-34、AT-027、API-AI-07）と Phase 2 の開け閉め（D-56、AT-072）。
 * API キー方式の依頼だけを数え、会話ごと・今月の金額の目安を出し、決めた上限の80%で知らせる。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderManifest } from '#runtime/manifest';
import { Database } from '#runtime/database';
import { Store } from '#runtime/store';
import { Usage } from '#runtime/usage';
import { ulid } from '#core/ulid';
import { Harness } from '../support/harness.ts';

/** 動いていない Runtime の DB を直接書く（試験用の AI には API キーを登録できないため） */
function useApiKey(file: string, provider: 'codex' | 'claude_code'): void {
  const db = new Database(file);
  try {
    db.run("INSERT INTO ai_connections (id, provider, auth_method) VALUES (?, ?, 'api_key') ON CONFLICT (provider) DO UPDATE SET auth_method='api_key'", ulid(), provider);
  } finally {
    db.close();
  }
}

test('Phase 2 を開けていなければ、利用量の目安は呼べない（AT-072）', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await assert.rejects(h.client.call('usage.estimate', { threadId: thread.id }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('usage.setLimit', { provider: 'codex', limitUsd: 10 }), { code: 'ERR-005' });
});

test('サインイン方式では数えない。API キー方式で、会話ごと・今月の目安が出て、上限の80%で知らせる（AT-027）', async (t) => {
  const h = await Harness.start(t, { openPhase2: true });
  const thread = await h.newThread();
  const send = async (text: string) => {
    await h.client.call('thread.send', { threadId: thread.id, text });
    await h.status(thread.id, 'completed');
  };
  await send('一つ目');
  let { estimate } = await h.client.call('usage.estimate', { threadId: thread.id });
  assert.deepEqual(estimate, { provider: thread.provider, apiKey: false, thread: null, month: null, limitUsd: null, nearLimit: false });

  await h.shutdown();
  useApiKey(h.dbFile, thread.provider);
  await h.boot();
  await h.client.call('events.subscribe', { threadIds: [thread.id] });
  await send('二つ目');
  estimate = (await h.client.call('usage.estimate', { threadId: thread.id })).estimate;
  // 試験用の AI は1回 0.25 ドルを返す。サインインのときの1回目は数えない
  assert.deepEqual([estimate.apiKey, estimate.thread, estimate.month, estimate.nearLimit], [true, 0.25, 0.25, false]);

  await h.client.call('usage.setLimit', { provider: thread.provider, limitUsd: 0.5 });
  assert.equal((await h.client.call('usage.estimate', { threadId: thread.id })).estimate.nearLimit, false);
  await send('三つ目');
  estimate = (await h.client.call('usage.estimate', { threadId: thread.id })).estimate;
  // 0.5 ドル＝上限ちょうど（80% の 0.4 を超えた）
  assert.deepEqual([estimate.month, estimate.limitUsd, estimate.nearLimit], [0.5, 0.5, true]);
  // 上限を外すと知らせない。0 や負の上限は受けない
  await h.client.call('usage.setLimit', { provider: thread.provider });
  assert.equal((await h.client.call('usage.estimate', { threadId: thread.id })).estimate.nearLimit, false);
  await assert.rejects(h.client.call('usage.setLimit', { provider: thread.provider, limitUsd: 0 }), { code: 'ERR-003' });
});

function setup(manifest?: Partial<ProviderManifest>) {
  const db = new Database(':memory:');
  const store = new Store(db);
  let now = Date.now();
  const usage = new Usage({
    store,
    now: () => now,
    manifest: { of: () => ({ cli: { min: '1.0.0', recommended: '1.0.0' }, models: [], ...manifest }) },
    defaultModel: () => 'gpt-x',
  });
  store.saveAiConnection('codex', { auth_method: 'api_key' });
  store.saveAiConnection('claude_code', { auth_method: 'api_key' });
  const projectId = ulid();
  db.run("INSERT INTO projects (id, name, folder_path, default_provider) VALUES (?, '試験', '/tmp/試験', 'codex')", projectId);
  const thread = (provider: 'codex' | 'claude_code') => {
    const id = ulid();
    db.run("INSERT INTO threads (id, project_id, title, provider, work_path) VALUES (?, ?, 't', ?, '/tmp/試験')", id, projectId, provider);
    return { id, provider, model: null as string | null };
  };
  return { db, store, usage, thread, setNow: (ms: number) => (now = ms) };
}

test('Claude Code はセッションの合計で返すので、前回との差をその依頼の分にする', (t) => {
  const { db, usage, thread } = setup();
  t.after(() => db.close());
  const th = thread('claude_code');
  const turn = (cost: number) => usage.record(th, { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costUsd: cost, cumulative: true });
  turn(0.1);
  turn(0.35); // 続きから：前の 0.1 を含む
  assert.equal(usage.estimate(th).thread, 0.35);
  turn(0.05); // 減った＝新しいセッション
  assert.equal(usage.estimate(th).thread, 0.4);
});

test('Codex は金額を返さないので、モデル一覧の値段から出す。値段が無ければ「分からない」', (t) => {
  const priced = setup({ models: [{ id: 'gpt-x', label: 'X', status: 'current', price: { input: 1, cachedInput: 0.1, output: 10 } }] });
  t.after(() => priced.db.close());
  const th = priced.thread('codex');
  priced.usage.record({ ...th, model: null }, { inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 100_000, costUsd: null });
  assert.equal(priced.usage.estimate(th).thread, 2.1);

  const unpriced = setup();
  t.after(() => unpriced.db.close());
  const other = unpriced.thread('codex');
  unpriced.usage.record(other, { inputTokens: 10, cachedInputTokens: 0, outputTokens: 10, costUsd: null });
  assert.deepEqual([unpriced.usage.estimate(other).thread, unpriced.usage.estimate(other).month], [null, null]);
});

test('今月の合計は、その PC の日付の月で区切る', (t) => {
  const { db, usage, thread, setNow } = setup();
  t.after(() => db.close());
  const th = thread('claude_code');
  usage.record(th, { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, costUsd: 1 });
  // 記録の時刻は DB の時計（いま）。いまから45日先の月から見ると、今月は0
  setNow(Date.now() + 45 * 24 * 60 * 60 * 1000);
  assert.equal(usage.estimate(th).month, null);
  assert.equal(usage.estimate(th).thread, 1);
});
