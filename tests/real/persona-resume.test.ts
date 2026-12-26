/** 途中でししょー版に変えた会話でも、次の依頼からししょーの話し方になるか（D-40）。利用枠を使う */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness, replyText } from '../support/harness.ts';

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

for (const Adapter of [ClaudeAdapter, CodexAdapter]) {
test(`${Adapter.name}：通常版で始めた会話を、ししょー版で続ける`, async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new Adapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
  const { settings } = await h.client.call('settings.get', {});
  const plain = (await h.client.call('settings.update', { version: settings.version, characterId: 'plain' })).settings;
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: 'ししょーのキャラで話せますか？ 1文で答えてください。ファイルは読まなくてよいです。' });
  await h.status(thread.id, 'completed');
  const first = replyText(await h.history(thread.id));
  t.diagnostic(`1回目：${first}`);
  await h.client.call('settings.update', { version: plain.version, characterId: 'shisho' });
  await h.client.call('thread.send', { threadId: thread.id, text: 'いまはししょーのキャラになっていますか？ 2文で答えてください。' });
  await h.status(thread.id, 'completed');
  const second = replyText(await h.history(thread.id)).slice(first.length);
  t.diagnostic(`2回目：${second}`);
  assert.match(second, /ししょー/);
});
}
