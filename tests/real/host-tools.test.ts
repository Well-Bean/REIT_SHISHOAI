/**
 * OQ-53（D-71）：決まった道具を、本物の Claude Code と Codex の両方に渡せるかを確かめる。利用枠を使う（1つの AI につき2回）。
 * 実行：npm run test:real -- --test-name-pattern OQ-53
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApprovalAsk, AdapterEvent } from '#providers/adapter';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import type { HostTool, JsonObject } from '#providers/host-tools';
import { createLocate } from '#runtime/cli-locator';
import { ProcessManager } from '#runtime/process-manager';
import { ToolPort } from '#runtime/tool-port';

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

for (const Adapter of [CodexAdapter, ClaudeAdapter]) {
  test(`OQ-53 ${Adapter.name}：決まった道具を、許可を聞かずに順に使える。次の依頼でも使える`, { timeout: 300_000 }, async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'shishoai-tools-'));
    const processes = new ProcessManager();
    const port = new ToolPort();
    t.after(async () => {
      await port.close();
      await processes.dispose();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const adapter = new Adapter(processes);
    const file = createLocate(env)(adapter.cli!.bin, adapter.cli!);
    assert.ok(file, '本体が見つかる');

    const calls: [string, JsonObject][] = [];
    const tool = (name: string, description: string, properties: JsonObject, answer: string): HostTool => ({
      name,
      title: name,
      description,
      input: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
      readOnly: name.startsWith('read'),
      call: async (args) => {
        calls.push([name, args]);
        return { text: answer };
      },
    });
    const tools = [
      tool('read_draft', '画面の下書きを読む', {}, '{"name":"","version":1}'),
      tool('edit_draft', '画面の下書きの名前を直す', { name: { type: 'string' }, version: { type: 'integer' } }, '{"version":2}'),
    ];
    const asked: ApprovalAsk[] = [];
    const events: AdapterEvent[] = [];
    let sessionId: string | null = null;
    const run = async (text: string) => {
      const open = await port.open('sodateai_test1234', tools);
      try {
        await adapter.runTurn({
          threadId: 't', workPath: folder, text, launch: { file, env, apiKey: null }, permissionMode: 'ask', model: null, effort: null, ignorePatterns: [], sessionId, tools: open,
          signal: AbortSignal.timeout(140_000),
          setSession: (id) => void (sessionId = id),
          emit: (e) => void events.push(e),
          requestApproval: async (ask) => {
            asked.push(ask);
            return 'deny';
          },
        });
      } finally {
        open.close();
      }
    };
    await run('道具 read_draft で下書きを読み、道具 edit_draft で名前を「返信のたたき台」に直してください。終わったら「はい」とだけ答えてください。');
    assert.deepEqual(calls.map(([name]) => name), ['read_draft', 'edit_draft']);
    assert.equal(calls[1]![1]['name'], '返信のたたき台');
    assert.deepEqual(asked, [], '許可を聞かない');
    await run('もう一度 read_draft で読んで、「はい」とだけ答えてください。');
    assert.equal(calls.length, 3, '続きの依頼でも使える');
    t.diagnostic(JSON.stringify(events.filter((e) => e.kind === 'tool_use').map((e) => e.payload)));
  });
}
