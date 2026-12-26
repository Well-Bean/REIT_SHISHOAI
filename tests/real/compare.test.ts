/** 本物の2つの AI で比べて、採って、元に戻す（AT-044）。利用枠を使う（1つの AI につき1回） */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CompareRun } from '#contracts/dto';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { MemorySecretStore } from '#runtime/secret-store';
import { Harness } from '../support/harness.ts';

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AI_AGENT)/i.test(name)));

test('Codex と Claude Code に同じ依頼をし、別々の作業ツリーの変更を数えて、片方を採って戻せる', async (t) => {
  const h = await Harness.start(t, { adapters: (p) => [new CodexAdapter(p), new ClaudeAdapter(p)], env, secrets: new MemorySecretStore(), patience: 300_000 });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: h.folder, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.com');
  git('config', 'core.autocrlf', 'false');
  const file = join(h.folder, 'aisatsu.txt');
  writeFileSync(file, 'おはよう\n');
  git('add', '.');
  git('commit', '-m', 'first');
  const { project } = await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '試験' });
  await h.trustFolder(project.id);

  const { compare } = await h.client.call('compare.start', {
    projectId: project.id,
    prompt: 'aisatsu.txt の中身を「こんにちは」の1行に変えてください。ほかのファイルは変えないでください。',
  });
  await h.client.call('events.subscribe', { threadIds: compare.sides.map((s) => s.threadId) });
  const answered = new Set<string>();
  let run: CompareRun = compare;
  await h.waitFor(() => {
    for (const e of h.events) {
      if (e.type !== 'approval' || e.data.status !== 'pending' || answered.has(e.data.id)) continue;
      answered.add(e.data.id);
      void h.client.call('approval.respond', { approvalId: e.data.id, decision: 'approve' }).catch(() => {});
    }
    void h.client.call('compare.get', { compareId: compare.id }).then((r) => (run = r.compare)).catch(() => {});
    return run.status === 'ready';
  }, '両方が終わる');
  t.diagnostic(JSON.stringify(run.sides.map((s) => [s.provider, s.status, s.files, s.added, s.removed])));
  assert.ok(run.sides.every((s) => s.status === 'completed' && s.files === 1));
  assert.equal(readFileSync(file, 'utf8'), 'おはよう\n');

  const claude = run.sides.find((s) => s.provider === 'claude_code')!;
  const { compare: adopted } = await h.client.call('compare.adopt', { compareId: run.id, version: run.version, threadId: claude.threadId });
  assert.match(readFileSync(file, 'utf8'), /こんにちは/);
  await h.client.call('compare.revert', { compareId: run.id, version: adopted.version });
  assert.equal(readFileSync(file, 'utf8'), 'おはよう\n');
});
