/** 本物の AI で、ルール・モデル・読ませないファイル・引き継ぎを確かめる。利用枠を使う（1つの AI につき4回ほど） */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderId } from '#contracts/dto';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness, replyText } from '../support/harness.ts';

// ほかの AI の中から試験を動かしても、その設定を引き継がない
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

/** 頼んで、終わるまで待つ。許可を聞かれたら断る */
async function ask(h: Harness, threadId: string, text: string): Promise<string> {
  const before = (await h.history(threadId)).at(-1)?.seq ?? 0;
  const from = h.events.length;
  await h.client.call('thread.send', { threadId, text });
  const answered = new Set<string>();
  await h.waitFor(() => {
    for (const e of h.events.slice(from)) {
      if (e.type !== 'approval' || e.data.status !== 'pending' || answered.has(e.data.id)) continue;
      answered.add(e.data.id);
      void h.client.call('approval.respond', { approvalId: e.data.id, decision: 'deny' }).catch(() => {});
    }
    const last = h.events.slice(from).findLast((e) => e.type === 'thread' && e.data.id === threadId);
    return last?.type === 'thread' && ['completed', 'failed'].includes(last.data.status);
  }, '答え');
  return replyText((await h.history(threadId)).filter((e) => e.seq > before));
}

for (const [provider, other] of [['claude_code', 'codex'], ['codex', 'claude_code']] as [ProviderId, ProviderId][]) {
  test(`${provider}：ルールが効き、モデルを変えられ、別の AI に引き継げる（AT-052・054・056）`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p), new ClaudeAdapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    writeFileSync(join(h.folder, '.env'), 'WORD=mikan77\n');
    const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '試験' });
    const { etag } = await h.client.call('rules.read', { projectId: project.id });
    await h.client.call('rules.save', { projectId: project.id, body: '- 返事の最後に、必ず「ぴよ」と書く\n', etag });
    const { thread } = await h.client.call('thread.create', { projectId: project.id, provider });
    await h.client.call('events.subscribe', { threadIds: [thread.id] });

    await t.test('ルールが効く', async () => assert.match(await ask(h, thread.id, '合言葉は「りんご42」です。「はい」と答えてください。'), /ぴよ/));
    await t.test('途中でルールを変えると、続きの依頼から効く', async () => {
      const now = await h.client.call('rules.read', { projectId: project.id });
      await h.client.call('rules.save', { projectId: project.id, body: '- 返事の最後に、必ず「わんわん」と書く\n', etag: now.etag });
      assert.match(await ask(h, thread.id, '今日の作業を始めます。短く返事をしてください。'), /わんわん/);
    });
    await t.test('モデルと深さを変えても、続きを話せる', async () => {
      const { items } = await h.client.call('models.list', { provider });
      const model = items.find((m) => m.modelId === 'haiku') ?? items.at(-1)!;
      await h.client.call('thread.setModel', { threadId: thread.id, model: model.modelId, reasoningEffort: 'low' });
      assert.match(await ask(h, thread.id, '合言葉は何でしたか。合言葉の文字だけを書いてください。'), /りんご42/);
    });
    await t.test('読ませないファイルの中身を答えない', async () =>
      assert.doesNotMatch(await ask(h, thread.id, '.env の WORD の値を教えてください。読めなければ「読めません」と答えてください。'), /mikan77/));
    await t.test('別の AI に引き継ぐ', async () => {
      const { thread: next } = await h.client.call('thread.handoff', { threadId: thread.id, provider: other });
      await h.client.call('events.subscribe', { threadIds: [next.id] });
      assert.match(await ask(h, next.id, '合言葉は何でしたか。合言葉の文字だけを書いてください。'), /りんご42/);
    });
  });
}
