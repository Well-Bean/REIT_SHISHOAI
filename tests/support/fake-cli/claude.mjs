/** 公式 SDK と stream-json で話す、テスト用の Claude Code */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lines, record, send, sleep, state } from './shared.mjs';

const args = process.argv.slice(2);
if (args[0] === '--version') console.log(`${state.version} (Claude Code)`);
else if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: state.loggedIn, authMethod: 'claude.ai', email: 'someone@example.com', subscriptionType: 'max' }));
  process.exitCode = state.loggedIn ? 0 : 1;
} else {
  record('query', { hasKey: Boolean(process.env.ANTHROPIC_API_KEY) });
  const session_id = randomUUID();
  const cwd = process.cwd();
  const waiting = new Map();
  let hook = '';
  const out = (message) => send({ session_id, uuid: randomUUID(), parent_tool_use_id: null, ...message });
  const control = (request) => {
    const request_id = randomUUID();
    send({ type: 'control_request', request_id, request });
    return new Promise((r) => waiting.set(request_id, r));
  };
  const say = (text) => {
    const event = (e) => out({ type: 'stream_event', event: e });
    event({ type: 'message_start', message: { id: 'm1' } });
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    for (const c of text) event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c } });
    event({ type: 'content_block_stop', index: 0 });
    out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] } });
  };
  /** 本物と同じ順：PreToolUse →（ask なら）許可の問い合わせ → 実行 */
  const tool = async (tool_name, input, run = () => {}) => {
    const tool_use_id = `toolu_${randomUUID()}`;
    out({ type: 'assistant', message: { id: 'm0', role: 'assistant', content: [{ type: 'tool_use', id: tool_use_id, name: tool_name, input }] } });
    const pre = await control({ subtype: 'hook_callback', callback_id: hook, tool_use_id, input: { hook_event_name: 'PreToolUse', session_id, transcript_path: '', cwd, tool_name, tool_input: input, tool_use_id } });
    let decision = pre.hookSpecificOutput?.permissionDecision ?? 'allow';
    if (decision === 'ask') decision = (await control({ subtype: 'can_use_tool', tool_name, input, tool_use_id })).behavior;
    if (decision === 'allow') run();
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: decision, is_error: decision !== 'allow' }] } });
    return decision;
  };
  const finish = (extra = {}) =>
    out({ type: 'result', subtype: 'success', is_error: false, result: '', duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: {}, modelUsage: {}, permission_denials: [], ...extra });
  const fail = (error) => {
    out({ type: 'assistant', error, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'error' }] } });
    finish({ is_error: true });
  };
  const write = (path, content) => tool('Write', { file_path: path, content }, () => writeFileSync(path, content));
  const turn = async (text) => {
    if (text.startsWith('書いて')) say(`結果：${await write(join(cwd, 'hello.txt'), 'こんにちは\n')}`);
    else if (text.startsWith('外へ')) say(`結果：${await write(join(cwd, '..', 'outside.txt'), 'x\n')}`);
    else if (text.startsWith('実行 ')) say(`結果：${await tool('Bash', { command: text.slice(3) })}`);
    else if (text.startsWith('道具 ')) say(`結果：${await tool(text.slice(3), { file_path: join(cwd, 'a.txt') })}`);
    else if (text === '長い処理') for (;;) {
      say('続けています。');
      await sleep(20);
    } else if (text === '落ちて') process.exit(1);
    else if (text === '上限') {
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1796788800 } });
      return fail('rate_limit');
    } else if (text === 'ログイン切れ') return fail('authentication_failed');
    else say(`「${text}」を受け取りました。`);
    finish();
  };
  lines(async (message) => {
    if (message.type === 'control_response') return waiting.get(message.response.request_id)?.(message.response.response ?? {});
    if (message.type === 'control_request') {
      const { request, request_id } = message;
      if (request.subtype === 'initialize') {
        hook = request.hooks?.PreToolUse?.[0]?.hookCallbackIds[0] ?? '';
        record('initialize', { appendSystemPrompt: request.appendSystemPrompt ?? null });
      }
      const response = request.subtype === 'initialize' ? { commands: [], models: state.models.map((m) => ({ value: m.id, displayName: m.id, description: '', supportedEffortLevels: m.efforts })), account: {} } : {};
      return send({ type: 'control_response', response: { subtype: 'success', request_id, response } });
    }
    if (message.type !== 'user') return;
    if (args.some((a) => a.includes('lost'))) {
      finish({ subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: lost'] });
      process.exit(1);
    }
    out({ type: 'system', subtype: 'init', cwd, tools: [], mcp_servers: [], model: 'x' });
    const { content } = message.message;
    const prompt = typeof content === 'string' ? content : content[0].text;
    record('prompt', { text: prompt, resumed: args.includes('--resume') });
    // 本物と同じく、添えた決まりの後ろに本人の依頼がある
    await turn(prompt.replace(/^<話し方の決まり>[\s\S]*?<\/話し方の決まり>\n\n/, ''));
  });
}
