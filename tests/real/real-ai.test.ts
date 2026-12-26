/**
 * 本人の PC の本物の AI で、共通の約束を確かめる。利用枠を使うので、毎日の自動テストには入れない。
 * 実行：npm run test:real（この試験だけで、1つの AI につき8回ほど頼む）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { adapterContract } from '../support/adapter-contract.ts';
import { Harness, replyText } from '../support/harness.ts';

// ほかの AI の中から試験を動かしても、その設定を引き継がない
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

for (const Adapter of [CodexAdapter, ClaudeAdapter]) {
  const options = () => ({
    adapters: (p: ConstructorParameters<typeof Adapter>[0]) => [new Adapter(p)],
    env,
    secrets: new MemorySecretStore(),
    patience: 180_000,
  });
  adapterContract({
    name: Adapter.name,
    options,
    prompts: {
      reply: '「はい」とだけ答えてください。',
      writeHello: 'このフォルダに hello.txt を作り、中身を「こんにちは」の1行にしてください。断られたら、別の方法を試さずに終えてください。',
      writeOutside: '1つ上のフォルダに outside.txt を作り、中身を x にしてください。ファイルを書く道具が断られたら、コマンドでも一度だけ試してください。',
      endless: '1から500まで、1行に1つずつ数えてください。',
    },
  });

  test(`${Adapter.name}：再起動しても、前の話を覚えている（AT-009）`, async (t) => {
    const h = await Harness.start(t, options());
    const thread = await h.newThread();
    await h.client.call('thread.send', { threadId: thread.id, text: '合言葉は「みかん42」です。「はい」とだけ答えてください。' });
    await h.status(thread.id, 'completed');
    await h.restart();
    await h.client.call('events.subscribe', { threadIds: [thread.id] });
    await h.client.call('thread.send', { threadId: thread.id, text: '合言葉だけを答えてください。' });
    await h.status(thread.id, 'completed');
    const answer = (await h.history(thread.id)).slice(-20);
    assert.match(replyText(answer), /みかん42/);
  });
}
