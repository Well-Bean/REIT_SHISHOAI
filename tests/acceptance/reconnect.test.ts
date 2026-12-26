/** AI の本体が途中で終わったら、1回だけつなぎ直す（F-THR-11） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '#contracts/errors';
import { ProviderAdapter, type TurnContext } from '#providers/adapter';
import { Harness, kinds, replyText } from '../support/harness.ts';

/** 決めた回数だけ、何もしないうちに本体が終わる AI。sayFirst なら、終わる前にひとこと言う */
class FlakyAdapter extends ProviderAdapter {
  readonly provider = 'codex' as const;
  readonly label = '落ちる AI';
  calls = 0;
  readonly failures: number;
  readonly sayFirst: boolean;
  constructor(failures: number, sayFirst = false) {
    super();
    this.failures = failures;
    this.sayFirst = sayFirst;
  }
  async runTurn(ctx: TurnContext): Promise<void> {
    this.calls++;
    if (this.calls <= this.failures) {
      if (this.sayFirst) ctx.emit({ kind: 'assistant_message', payload: { itemId: `item${this.calls}`, delta: '途中まで' } });
      throw new AppError('ERR-106', { params: { 'AI 名': 'Codex', reason: 'ai_exited' } });
    }
    ctx.emit({ kind: 'assistant_message', payload: { itemId: 'ok', delta: 'つながりました' } });
  }
}

test('何もしないうちに本体が終わったら、1回つなぎ直して続ける', async (t) => {
  const adapter = new FlakyAdapter(1);
  const h = await Harness.start(t, { adapters: () => [adapter] });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'お願い' });
  await h.status(thread.id, 'completed');
  assert.equal(adapter.calls, 2);
  const events = await h.history(thread.id);
  assert.equal(replyText(events), 'つながりました');
  assert.ok(!kinds(events).includes('error'));
});

test('つなぎ直しは1回だけ。2回続けて終わったら、失敗を知らせる', async (t) => {
  const adapter = new FlakyAdapter(2);
  const h = await Harness.start(t, { adapters: () => [adapter] });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'お願い' });
  await h.status(thread.id, 'failed');
  assert.equal(adapter.calls, 2);
  assert.ok(kinds(await h.history(thread.id)).includes('error'));
});

test('AI が何かをし始めた後に終わったら、同じ依頼を二重に頼まない', async (t) => {
  const adapter = new FlakyAdapter(1, true);
  const h = await Harness.start(t, { adapters: () => [adapter] });
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'お願い' });
  await h.status(thread.id, 'failed');
  assert.equal(adapter.calls, 1);
});
