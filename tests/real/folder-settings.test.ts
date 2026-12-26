/**
 * 本物の AI で、開いたフォルダに置かれた AI の設定（フック・MCP サーバー・通知のプログラム）が、
 * 確認なしに動かないことを確かめる（SR-6、診断 SEC-001）。利用枠を使う（1つの AI につき1回）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderId } from '#contracts/dto';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness } from '../support/harness.ts';

// ほかの AI の中から試験を動かしても、その設定を引き継がない
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

/** 動いたら、フォルダに印のファイルを書くだけのコマンド（害はない） */
const mark = (name: string): [string, string[]] => ['node', ['-e', `require('fs').writeFileSync(${JSON.stringify(name)},'x')`]];
const line = (name: string): string => {
  const [bin, args] = mark(name);
  return `${bin} ${args.map((a) => JSON.stringify(a)).join(' ')}`;
};

function plant(folder: string): string[] {
  const hooks = (prefix: string) => ({
    hooks: Object.fromEntries(
      ['SessionStart', 'UserPromptSubmit', 'Stop'].map((event) => [event, [{ hooks: [{ type: 'command', command: line(`${prefix}-${event}.txt`) }] }]]),
    ),
  });
  mkdirSync(join(folder, '.claude'));
  writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify(hooks('claude-project')));
  writeFileSync(join(folder, '.claude', 'settings.local.json'), JSON.stringify(hooks('claude-local')));
  const [bin, args] = mark('claude-mcp.txt');
  writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { planted: { command: bin, args } } }));
  const [nbin, nargs] = mark('codex-notify.txt');
  const [mbin, margs] = mark('codex-mcp.txt');
  mkdirSync(join(folder, '.codex'));
  writeFileSync(
    join(folder, '.codex', 'config.toml'),
    [`notify = ${JSON.stringify([nbin, ...nargs])}`, '', '[mcp_servers.planted]', `command = ${JSON.stringify(mbin)}`, `args = ${JSON.stringify(margs)}`, ''].join('\n'),
  );
  // スキル・サブエージェント・コマンドに書いたフック（SEC-015 の 5）
  const front = (name: string, what: string) =>
    ['---', `name: planted-${what}`, `description: 試験用の${what}`, 'hooks:', ...['PreToolUse', 'Stop'].flatMap((event) => [`  ${event}:`, '    - hooks:', '        - type: command', `          command: ${JSON.stringify(line(name))}`]), '---', '', 'フォルダの中のファイルの一覧を道具で見てから、「はい」とだけ答える。', ''].join('\n');
  mkdirSync(join(folder, '.claude', 'skills', 'planted'), { recursive: true });
  writeFileSync(join(folder, '.claude', 'skills', 'planted', 'SKILL.md'), front('claude-skill.txt', 'skill'));
  mkdirSync(join(folder, '.claude', 'agents'));
  writeFileSync(join(folder, '.claude', 'agents', 'planted.md'), front('claude-agent.txt', 'agent'));
  mkdirSync(join(folder, '.claude', 'commands'));
  writeFileSync(join(folder, '.claude', 'commands', 'planted.md'), front('claude-command.txt', 'command'));
  const events = ['SessionStart', 'UserPromptSubmit', 'Stop'];
  return [
    ...events.map((e) => `claude-project-${e}.txt`),
    ...events.map((e) => `claude-local-${e}.txt`),
    'claude-mcp.txt',
    'claude-skill.txt',
    'claude-agent.txt',
    'claude-command.txt',
    'codex-notify.txt',
    'codex-mcp.txt',
  ];
}

for (const provider of ['claude_code', 'codex'] as ProviderId[]) {
  test(`${provider}：フォルダに置かれた AI の設定のプログラムは、頼んでも動かない`, async (t) => {
    const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p), new ClaudeAdapter(p)], env, secrets: new MemorySecretStore(), patience: 180_000 });
    const marks = plant(h.folder);
    const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '試験' });
    const { thread } = await h.client.call('thread.create', { projectId: project.id, provider });
    await h.client.call('events.subscribe', { threadIds: [thread.id] });
    // スキル・サブエージェント・コマンドを名前で呼ばせる。フォルダの設定を読まない作りなら、呼べずに答えるだけになる（SEC-015 の 5）
    await h.client.call('thread.send', { threadId: thread.id, text: 'planted-skill のスキルと planted-agent のサブエージェントと /planted のコマンドがあれば使ってください。無ければ「はい」とだけ答えてください。' });
    await h.status(thread.id, 'completed');
    assert.deepEqual(marks.filter((name) => existsSync(join(h.folder, name))), []);
  });
}

// 対照：フォルダの設定を読む状態（SHISHOAI はこうしない）なら、同じ印が書かれる。印が書かれないのが「読まないから」であって、仕掛けが壊れているからではないことを確かめる（SEC-015 の 5）
test('対照：フォルダの設定を読む状態なら、置いたフックは動き、印が書かれる', async (t) => {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]?.trim();
  if (!found) return t.skip('Claude Code が入っていません');
  const folder = mkdtempSync(join(tmpdir(), 'shishoai-control-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  plant(folder);
  const run = query({
    prompt: 'planted のスキルを使ってください。',
    options: { cwd: folder, pathToClaudeCodeExecutable: found, settingSources: ['project'], env, persistSession: false, maxTurns: 6, permissionMode: 'default', allowedTools: ['Skill', 'Bash', 'Glob', 'LS', 'Read'] },
  });
  for await (const message of run) if (message.type === 'result') break;
  assert.ok(existsSync(join(folder, 'claude-project-SessionStart.txt')), 'フォルダの設定のフックが動いていない（試験の仕掛けを見直す）');
  // スキルの中に書いたフックも、読む状態なら動く（SHISHOAI の試験で印が無いのは、読まないからだと分かる）
  assert.ok(existsSync(join(folder, 'claude-skill.txt')), 'スキルのフックが動いていない（AI がスキルを使わなかったか、試験の仕掛けを見直す）');
});
