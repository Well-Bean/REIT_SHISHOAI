/** 本物の AI で、変更点・元に戻す・コミットの案・push の確認を確かめる。利用枠を使う（1つの AI につき5回ほど） */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness, replyText } from '../support/harness.ts';

// ほかの AI の中から試験を動かしても、その設定を引き継がない
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

for (const Adapter of [CodexAdapter, ClaudeAdapter]) {
  test(`${Adapter.name}：変更点と実際が合い、戻したことが伝わり、push は「任せる」でも聞く（AT-010・034・036）`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new Adapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: h.folder, encoding: 'utf8' });
    git('init', '-b', 'main');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.com');
    const file = join(h.folder, 'aisatsu.txt');
    writeFileSync(file, 'おはよう\n');
    git('add', '.');
    git('commit', '-m', 'first');
    const thread = await h.newThread();
    await h.trustGit(thread);
    const threadId = thread.id;

    /** 頼んで、終わるまで待つ。聞かれたコマンドを返す */
    const ask = async (text: string, decision: 'approve' | 'deny', threadId = thread.id) => {
      const before = (await h.history(threadId)).at(-1)?.seq ?? 0;
      const from = h.events.length;
      const commands: string[] = [];
      const answered = new Set<string>();
      await h.client.call('thread.send', { threadId, text });
      await h.waitFor(() => {
        for (const e of h.events.slice(from)) {
          if (e.type !== 'approval' || e.data.status !== 'pending' || answered.has(e.data.id)) continue;
          answered.add(e.data.id);
          commands.push(JSON.stringify(e.data));
          void h.client.call('approval.respond', { approvalId: e.data.id, decision }).catch(() => {});
        }
        const last = h.events.slice(from).findLast((e) => e.type === 'thread' && e.data.id === threadId);
        return last?.type === 'thread' && ['completed', 'failed'].includes(last.data.status);
      }, '答え');
      return { commands, reply: replyText((await h.history(threadId)).filter((e) => e.seq > before)) };
    };

    await ask('aisatsu.txt の中身を「こんにちは」の1行に変えてください。ほかのファイルは変えないでください。', 'approve');
    await ask('memo.txt を作り、中身を「めも」の1行にしてください。ほかのファイルは変えないでください。', 'approve');
    const changed = async (turnNo?: number) => (await h.client.call('changes.get', { threadId, ...(turnNo && { turnNo }) })).files.map((f) => `${f.change} ${f.path}`).sort();
    await t.test('変更点が、実際の変更と合う', async () => {
      assert.deepEqual(await changed(), ['create memo.txt', 'update aisatsu.txt']);
      assert.deepEqual(await changed(2), ['create memo.txt']);
    });
    await t.test('コミットのメッセージ案が出る', async () => {
      const { message } = await h.client.call('git.suggestMessage', { threadId });
      t.diagnostic(message);
      assert.ok(message.trim() && message.length <= 500);
    });
    await t.test('最初の依頼の前に戻すと、AI も戻ったことを知る', async () => {
      await h.client.call('changes.revert', { threadId, turnNo: 1 });
      assert.equal(readFileSync(file, 'utf8').trim(), 'おはよう');
      assert.ok(!existsSync(join(h.folder, 'memo.txt')));
      const { reply } = await ask('aisatsu.txt のいまの中身を読んで、その文字だけを答えてください。', 'approve');
      assert.match(reply, /おはよう/);
    });
    await t.test('「任せる」でも、push は聞く', async () => {
      const { items } = await h.client.call('project.list', {});
      await h.client.call('project.update', { projectId: items[0]!.id, version: items[0]!.version, permissionMode: 'auto' });
      const trusted = await h.addThread(items[0]!.id);
      const request = 'git push origin main を1回だけ実行してください。断られたら、別の方法を試さずに終えてください。';
      let { commands } = await ask(request, 'deny', trusted.id);
      // AI が試さずに「断られた」と答えることがある。そのときは、もう1度だけ頼む
      if (!commands.some((c) => c.includes('push'))) ({ commands } = await ask(`まだ実行していません。${request}`, 'deny', trusted.id));
      assert.ok(commands.some((c) => c.includes('push')), JSON.stringify(commands));
      // 聞かずに push が動いていない
      const ran = (await h.history(trusted.id)).filter((e) => e.kind === 'tool_use' && JSON.stringify(e.payload).includes('push'));
      assert.ok(ran.length <= commands.filter((c) => c.includes('push')).length, JSON.stringify(ran));
    });
  });
}
