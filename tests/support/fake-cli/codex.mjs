/** app-server の約束どおりに話す、テスト用の Codex */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lines, record, send, sleep, state } from './shared.mjs';

const args = process.argv.slice(2);
if (args[0] === '--version') console.log(`codex-cli ${state.version}`);
else if (args[0] === 'login' && args[1] === 'status') {
  console.error(state.loggedIn ? 'Logged in using ChatGPT' : 'Not logged in');
  process.exitCode = state.loggedIn ? 0 : 1;
} else {
  record('app-server', { hasKey: Boolean(process.env.SHISHOAI_CODEX_KEY), hasUserKey: Boolean(process.env.OPENAI_API_KEY) });
  const waiting = new Map();
  let nextId = 0;
  let cwd = '';
  const threadId = 't1';
  const ask = (method, params) => {
    const id = nextId++;
    send({ id, method, params: { threadId, turnId: 'u1', startedAtMs: 0, ...params } });
    return new Promise((r) => waiting.set(id, r));
  };
  const note = (method, params) => send({ method, params: { threadId, turnId: 'u1', ...params } });
  const say = async (text) => {
    note('item/started', { item: { type: 'agentMessage', id: 'm1', text: '' } });
    for (const delta of text) note('item/agentMessage/delta', { itemId: 'm1', delta });
    note('item/completed', { item: { type: 'agentMessage', id: 'm1', text } });
  };
  const finish = (status = 'completed', error = null) => note('turn/completed', { turn: { id: 'u1', items: [], status, error } });
  const patch = async (path, content) => {
    const item = { type: 'fileChange', id: 'f1', changes: [{ path, kind: { type: 'add' }, diff: content }] };
    note('item/started', { item: { ...item, status: 'inProgress' } });
    const { decision } = await ask('item/fileChange/requestApproval', { itemId: 'f1', reason: null, grantRoot: null });
    if (decision === 'accept') writeFileSync(path, content);
    note('item/completed', { item: { ...item, status: decision === 'accept' ? 'completed' : 'declined' } });
    return decision;
  };
  const turn = async (text) => {
    if (text.startsWith('書いて')) await say(`結果：${await patch(join(cwd, 'hello.txt'), 'こんにちは\n')}`);
    else if (text.startsWith('外へ')) await say(`結果：${await patch(join(cwd, '..', 'outside.txt'), 'x\n')}`);
    else if (text.startsWith('実行 ')) {
      const answer = await ask('item/commandExecution/requestApproval', { itemId: 'c1', command: text.slice(3), cwd, reason: null });
      await say(`結果：${answer.decision}`);
    } else if (text === '道具を使って') {
      const answer = await ask('mcpServer/elicitation/request', { serverName: 'mine', mode: 'form', message: 'x', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'js', tool_params: { code: 'read("a")\nrun()' } }, requestedSchema: { type: 'object', properties: {} } });
      await say(`結果：${answer.action}`);
    } else if (text === '知らない要求') {
      await say(`結果：${JSON.stringify(await ask('item/unknown/requestApproval', {}))}`);
    } else if (text === '長い処理') for (;;) {
      note('item/agentMessage/delta', { itemId: 'm2', delta: '続けています。' });
      await sleep(20);
    } else if (text === '落ちて') process.exit(1);
    else if (text === 'キー切れ') return finish('failed', { message: 'unexpected status 401 Unauthorized', codexErrorInfo: 'other' });
    else if (text === '上限') return finish('failed', { message: 'x', codexErrorInfo: 'usageLimitExceeded' });
    else if (text === 'ログイン切れ') return finish('failed', { message: 'x', codexErrorInfo: 'unauthorized' });
    else await say(`「${text}」を受け取りました。`);
    finish();
  };
  lines(async ({ id, method, params, result, error }) => {
    if (method === undefined) return waiting.get(id)?.(result ?? { error });
    if (id === undefined) return;
    if (method === 'initialize') send({ id, result: { userAgent: 'fake' } });
    else if (method === 'model/list')
      send({ id, result: { data: state.models.map((m, i) => ({ id: m.id, model: m.id, displayName: m.id, description: '', hidden: false, isDefault: i === 0, defaultReasoningEffort: 'medium', supportedReasoningEfforts: m.efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' })) })), nextCursor: null } });
    else if (method === 'config/read') send({ id, result: { config: { model: state.model ?? null, model_reasoning_effort: null, mcp_servers: { mine: { command: 'x', tools: { js: { approval_mode: 'approve' } } } } } } });
    else if (method === 'thread/start' || method === 'thread/resume') {
      record(method, { params });
      if (params.threadId === 'lost') return send({ id, error: { code: -32600, message: 'no rollout found' } });
      cwd = params.cwd;
      send({ id, result: { thread: { id: threadId }, model: state.model ?? 'model-a' } });
    } else if (method === 'turn/start') {
      record(method, { params });
      send({ id, result: { turn: { id: 'u1' } } });
      // 本物と同じく、添えた決まりの後ろに本人の依頼がある
      await turn(params.input[0].text.replace(/^<話し方の決まり>[\s\S]*?<\/話し方の決まり>\n\n/, ''));
    } else send({ id, result: {} });
  });
}
