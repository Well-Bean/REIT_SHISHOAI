/**
 * ししょー版の話し方が、本物の AI の返事に効くか（D-40、AT-068）。利用枠を使うので、毎日の自動テストには入れない。
 * 実行：node --test tests/real/persona.test.ts（1つの AI につき1回頼む）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness, replyText } from '../support/harness.ts';

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

for (const Adapter of [ClaudeAdapter, CodexAdapter]) {
  test(`${Adapter.name}：ししょー版では、返事がししょーの話し方になる`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new Adapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: 'あなたは誰ですか？ 2文で答えてください。ファイルは読まなくてよいです。' });
    await h.status(thread.id, 'completed');
    const reply = replyText(await h.history(thread.id));
    t.diagnostic(reply);
    assert.match(reply, /ししょー/);
  });

  test(`${Adapter.name}：ししょーの記録に基づくところを、分けて答える`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new Adapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: '設計の案が2つあって迷っています。ししょーなら何を大事にして選びますか？ 3文で。ファイルは読まなくてよいです。' });
    await h.status(thread.id, 'completed');
    const reply = replyText(await h.history(thread.id));
    t.diagnostic(reply);
    assert.match(reply, /ししょーの記録から/);
  });
  test(`${Adapter.name}：声の強さが「しっかり」なら、関西弁で寄り添って答える（D-49）`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new Adapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    const { settings } = await h.client.call('settings.get', {});
    await h.client.call('settings.update', { version: settings.version, voiceLevel: 'strong' });
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: '新しい仕事の段取りが決められず、手が止まっています。3文で声をかけてください。ファイルは読まなくてよいです。' });
    await h.status(thread.id, 'completed');
    const reply = replyText(await h.history(thread.id));
    t.diagnostic(reply);
    assert.match(reply, /やね|やん|やで|しよか|せや|ほな|やろ|へん|してこ|いこか|るで|みよか/);
  });
}
