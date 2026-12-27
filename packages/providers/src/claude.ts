/**
 * Claude Code と、公式の Agent SDK でつなぐ。動かすのは本人が入れた無改変の本体だけ（D-20）。
 * 道具を使う前の PreToolUse で必ず「聞く」に変えるので、本人の設定で許してある道具も、こちらの許可を通る。
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { query, type McpServerConfig, type Options, type Query, type SDKMessage, type SpawnedProcess, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { FileDiff } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { ProviderAdapter, promptOf, rulesSection, toolUse, type ApprovalAsk, type TurnContext } from './adapter.ts';
import { resumeTime, type CliSpec, type Launch, type ModelInfo } from './cli.ts';
import { diffLines, fileDiff } from './diff.ts';
import { answerMcp, isHostTool, type HostTools } from './host-tools.ts';
import type { ChildHandle, ProcessLauncher } from './process.ts';

const NAME = { 'AI 名': 'Claude Code' };
/** 途中で止まった理由（MSG-E-016 の {理由}、文言は reason.*） */
const stopped = (reason: 'ai_exited' | 'ai_start' | 'ai_error' | 'ai_unknown') => ({ ...NAME, reason });

/** 読む・考えるだけの道具 */
const SAFE_TOOLS = ['Read', 'Glob', 'Grep', 'Task', 'Agent', 'Skill', 'ToolSearch', 'TodoWrite', 'TaskStop', 'TaskOutput'];
/** 許可を聞く道具。ここに無い道具（外への送信や予約など）は AI に渡さず、呼ばれても断る */
const ASK_TOOLS = ['Write', 'Edit', 'NotebookEdit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch'];

const REFUSED = 'SHISHOAI の利用者か決まりが断りました。同じことを別の方法で試さず、どうするかを利用者に聞いてください。';

type Input = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export class ClaudeAdapter extends ProviderAdapter {
  readonly provider = 'claude_code';
  override readonly readsClaudeMd = true;
  readonly label = 'Claude Code';
  /** 2026-12 時点の公式資料で確かめた置き場 */
  override skillsFolder(home: string): string {
    return join(home, '.claude', 'skills');
  }
  readonly #processes: ProcessLauncher;
  override readonly cli: CliSpec = {
    bin: 'claude',
    resolve(file, exists) {
      if (!/\.cmd$/i.test(file)) return file;
      // npm で入れた Windows 版は、.cmd の隣に本体がある
      const body = join(dirname(file), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      return exists(body) ? body : null;
    },
    statusArgs: ['auth', 'status'],
    loginArgs: ['auth', 'login'],
    // https://code.claude.com/docs/en/setup（2026-12-21 に確かめた公式の入れ方）
    installer: { windows: 'irm https://claude.ai/install.ps1 | iex', unix: 'curl -fsSL https://claude.ai/install.sh | bash' },
    readStatus({ stdout }) {
      try {
        // メールアドレスや組織名は受け取らずに捨てる
        const { loggedIn, subscriptionType: plan } = JSON.parse(stdout) as { loggedIn: boolean; subscriptionType?: string };
        return { loginStatus: loggedIn ? 'logged_in' : 'logged_out', planLabel: plan ? plan[0]!.toUpperCase() + plan.slice(1, 60) : null };
      } catch {
        return { loginStatus: 'unknown', planLabel: null };
      }
    },
    keyVariables: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    keyCheck: (apiKey) => ({ url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } }),
  };

  constructor(processes: ProcessLauncher) {
    super();
    this.#processes = processes;
  }

  override async listModels(launch: Launch): Promise<ModelInfo[]> {
    // 依頼を送らずに、初期化の応答だけを読む
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const silent = (async function* (): AsyncGenerator<never> {
      await held;
    })();
    const { run, kill } = this.#query(silent, launch, { settingSources: [], strictMcpConfig: true, persistSession: false });
    try {
      return (await run.supportedModels()).map((m) => ({ id: m.value, label: m.displayName, description: m.description, isDefault: m.value === 'default', efforts: m.supportedEffortLevels ?? [] }));
    } finally {
      release();
      await kill();
      run.close();
    }
  }

  async runTurn(ctx: TurnContext): Promise<void> {
    try {
      const resumed = await this.#runOnce(ctx, ctx.sessionId);
      if (!resumed) await this.#runOnce(ctx, null);
    } catch (error) {
      ctx.signal.throwIfAborted();
      throw error instanceof AppError ? error : new AppError('ERR-106', { params: stopped('ai_unknown') });
    }
  }

  /** 前の会話の記録が PC から消えていたら false */
  async #runOnce(ctx: TurnContext, resume: string | null): Promise<boolean> {
    const turn = new ClaudeTurn(ctx);
    const { run, kill } = this.#query(promptOf(ctx, resume !== null), ctx.launch, {
      cwd: ctx.workPath,
      ...(resume && { resume }),
      ...(ctx.model && { model: ctx.model }),
      ...(ctx.effort && { effort: ctx.effort }),
      // 渡すのは読ませないファイルの名前だけ。もう1つの渡し方（initialize）は、古い Claude Code では起動できない
      settingsDelivery: 'argv',
      settings: { permissions: { deny: ctx.ignorePatterns.flatMap((p) => [`Read(${p})`, `Edit(${p})`]) } },
      includePartialMessages: true,
      permissionMode: 'default',
      // 作業フォルダの設定（.claude/settings*.json のフック・許可、.mcp.json の MCP サーバー）は読み込まない。
      // 人からもらったフォルダを開いて頼んだだけで、そのフォルダのプログラムが確認なしに動くため（SR-6）。
      // ルールの文（CLAUDE.md・AGENTS.md）だけを、Runtime が読んで ctx.rules で渡す
      settingSources: ['user'],
      systemPrompt: { type: 'preset', preset: 'claude_code', ...appended(ctx) },
      tools: [...SAFE_TOOLS, ...ASK_TOOLS],
      ...(ctx.tools && { mcpServers: { [ctx.tools.server]: inProcess(ctx.tools) } }),
      hooks: { PreToolUse: [{ hooks: [async (input) => (input.hook_event_name === 'PreToolUse' ? gate(input.tool_name) : {})] }] },
      canUseTool: (name, input, { toolUseID }) => turn.canUse(name, input, toolUseID),
    });
    const stop = () => void kill();
    ctx.signal.addEventListener('abort', stop, { once: true });
    try {
      ctx.signal.throwIfAborted();
      for await (const message of run) {
        if (resume && message.type === 'result' && 'errors' in message && message.errors.some((e) => e.includes('No conversation found'))) return false;
        if (turn.receive(message)) return true;
      }
      throw new AppError('ERR-106', { params: stopped('ai_exited') });
    } finally {
      ctx.signal.removeEventListener('abort', stop);
      await kill();
      run.close();
    }
  }

  #query(prompt: Parameters<typeof query>[0]['prompt'], launch: Launch, options: Options): { run: Query; kill: () => Promise<void> } {
    const children: ChildHandle[] = [];
    const { file, env, apiKey } = launch;
    const run = query({
      prompt,
      options: {
        ...options,
        pathToClaudeCodeExecutable: file,
        // AI が動かすコマンドには、キーを見せない
        env: apiKey === null ? env : { ...env, ANTHROPIC_API_KEY: apiKey, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' },
        spawnClaudeCodeProcess: (spec) => {
          const child = this.#spawn(spec, file);
          children.push(child);
          return asSpawned(child);
        },
      },
    });
    return { run, kill: async () => void (await Promise.all(children.map((c) => c.kill()))) };
  }

  /** SDK がどう組み立てても、起動するのは本人の本体だけ（AT-057） */
  #spawn({ command, args, cwd, env }: SpawnOptions, file: string): ChildHandle {
    const own = command === file ? args : args.slice(args.indexOf(file) + 1);
    return this.#processes.start({ file, args: own, cwd, env });
  }
}

/**
 * 決まった道具を、SDK の中のつなぎ（本体の標準入出力）で渡す。口を開かず、鍵も渡さないので、いちばん狭い。
 * SDK が使うのは connect だけ。
 */
function inProcess({ server, tools }: HostTools): McpServerConfig {
  interface Transport {
    onmessage?: (message: unknown) => void;
    start(): Promise<void>;
    send(message: unknown): Promise<void>;
  }
  const instance = {
    async connect(transport: Transport): Promise<void> {
      transport.onmessage = (message) => {
        void answerMcp(tools, message)
          .then((reply) => reply && transport.send(reply))
          .catch(() => {});
      };
      await transport.start();
    },
    async close(): Promise<void> {},
  };
  return { type: 'sdk', name: server, instance: instance as never };
}

/** mcp__<口>__<道具> を分ける */
function mcpName(tool: string): [server?: string, name?: string] {
  if (!tool.startsWith('mcp__')) return [];
  const at = tool.lastIndexOf('__');
  return [tool.slice(5, at), tool.slice(at + 2)];
}

/** SDK が求める形に合わせる。 */
function asSpawned(child: ChildHandle): SpawnedProcess {
  type Listener = (code: number | null, signal: null) => void;
  const listeners = new Set<Listener>();
  let killed = false;
  void child.exited.then((code) => listeners.forEach((f) => f(code, null)));
  const add = (event: string, f: unknown) => {
    if (event === 'exit') listeners.add(f as Listener);
  };
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    get killed() {
      return killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    kill() {
      killed = true;
      void child.kill();
      return true;
    },
    on: add,
    once: add,
    off: (_event: string, f: unknown) => void listeners.delete(f as Listener),
  };
}

/** システム側の指示に足す文：作業フォルダのルールと、話し方の決まり */
function appended({ rules, style }: Pick<TurnContext, 'rules' | 'style'>): { append?: string } {
  const parts = [rulesSection(rules), style].filter(Boolean);
  return parts.length > 0 ? { append: parts.join('\n\n') } : {};
}

function gate(tool: string) {
  if (SAFE_TOOLS.includes(tool)) return {};
  const permissionDecision = ASK_TOOLS.includes(tool) || tool.startsWith('mcp__') ? ('ask' as const) : ('deny' as const);
  return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision, permissionDecisionReason: 'SHISHOAI' } };
}

/** 1回の依頼の間に届くものを、共通のイベントと許可の要求に直す。 */
class ClaudeTurn {
  readonly #ctx: TurnContext;
  readonly #changes = new Map<string, FileDiff>();
  #messageId = '';
  #resetsAt: number | undefined;
  #error: string | undefined;

  constructor(ctx: TurnContext) {
    this.#ctx = ctx;
  }

  async canUse(tool: string, input: Input, id: string) {
    // SHISHOAI が渡した決まった道具だけは、聞かずに通す（SR-22④）
    if (this.#own(tool)) return { behavior: 'allow' as const, updatedInput: input };
    const ask = await this.#askFor(tool, input);
    if (!ask || (await this.#ctx.requestApproval(ask)) !== 'approve') return { behavior: 'deny' as const, message: REFUSED };
    const file = ask.detail.files?.[0];
    if (file) this.#changes.set(id, file);
    return { behavior: 'allow' as const, updatedInput: input };
  }

  #own(tool: string): boolean {
    const [server, name] = mcpName(tool);
    return isHostTool(this.#ctx.tools, server, name);
  }

  /** 作業フォルダの外を読むなど、ここに無いものは null（断る） */
  async #askFor(tool: string, input: Input): Promise<ApprovalAsk | null> {
    const cwd = this.#ctx.workPath;
    const network = (host: string): ApprovalAsk => ({ kind: 'network', detail: { cwd, host } });
    const [server, name] = mcpName(tool);
    if (server !== undefined) return { kind: 'network', detail: { cwd, host: `${server} / ${name}`, tool: toolUse(server, name, input) } };
    switch (tool) {
      case 'Bash':
      case 'PowerShell':
        return { kind: 'command', sandboxed: false, detail: { cwd, command: text(input['command']) } };
      case 'WebSearch':
        return network(`Web 検索：${text(input['query'])}`);
      case 'WebFetch':
        return network(text(input['url']));
      case 'Write':
      case 'Edit':
      case 'NotebookEdit':
        return { kind: 'file_change', detail: { cwd, files: [await this.#fileChange(tool, input)] } };
      default:
        return null;
    }
  }

  async #fileChange(tool: string, input: Input): Promise<FileDiff> {
    const root = this.#ctx.workPath;
    const path = resolve(root, text(input['file_path'] ?? input['notebook_path']));
    const before = await readFile(path, 'utf8').catch(() => null);
    const change = before === null ? 'create' : 'update';
    if (tool === 'Write') return fileDiff(root, path, change, diffLines(before, text(input['content'])));
    if (tool === 'NotebookEdit') return fileDiff(root, path, change, diffLines(null, text(input['new_source'])));
    const from = text(input['old_string']);
    const to = text(input['new_string']);
    if (!before || !from || !before.includes(from)) return fileDiff(root, path, change, diffLines(from || null, to));
    // 関数で渡すと、$ の入った文字もそのまま入る
    const after = input['replace_all'] ? before.replaceAll(from, () => to) : before.replace(from, () => to);
    return fileDiff(root, path, change, diffLines(before, after));
  }

  /** 終わりまで来たら true */
  receive(message: SDKMessage): boolean {
    const ctx = this.#ctx;
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') ctx.setSession(message.session_id);
        return false;
      case 'rate_limit_event':
        this.#resetsAt = message.rate_limit_info.resetsAt ?? this.#resetsAt;
        return false;
      case 'stream_event': {
        const { event } = message;
        // 下請けの AI の途中経過は出さない
        if (message.parent_tool_use_id !== null) return false;
        if (event.type === 'message_start') this.#messageId = event.message.id;
        if (event.type !== 'content_block_delta') return false;
        const itemId = `${this.#messageId}-${event.index}`;
        if (event.delta.type === 'text_delta') ctx.emit({ kind: 'assistant_message', payload: { itemId, delta: event.delta.text } });
        if (event.delta.type === 'thinking_delta') ctx.emit({ kind: 'thinking', payload: { itemId, delta: event.delta.thinking } });
        return false;
      }
      case 'assistant':
        this.#error = message.error ?? this.#error;
        for (const block of message.message.content) {
          // ToolSearch は、AI が使う道具の説明を読み込むだけの内側の手順。利用者には出さない
          if (block.type === 'tool_use' && block.name !== 'ToolSearch') ctx.emit({ kind: 'tool_use', payload: { itemId: block.id, name: block.name, summary: summaryOf(block.input as Input) } });
        }
        return false;
      case 'user':
        if (typeof message.message.content === 'string') return false;
        for (const block of message.message.content) {
          const file = block.type === 'tool_result' && !block.is_error && this.#changes.get(block.tool_use_id);
          if (file) ctx.emit({ kind: 'diff', payload: { files: [file] } });
        }
        return false;
      case 'result': {
        if (message.is_error) throw this.#failure();
        // 使用量はセッションの始めからの合計で届く（続きから頼むと前の分も入る）。差は Runtime が取る（FR-34）
        const models = Object.values(message.modelUsage ?? {});
        if (models.length > 0) {
          const sum = (pick: (m: (typeof models)[number]) => number) => models.reduce((n, m) => n + (pick(m) || 0), 0);
          ctx.reportUsage?.({
            inputTokens: sum((m) => m.inputTokens + m.cacheCreationInputTokens),
            cachedInputTokens: sum((m) => m.cacheReadInputTokens),
            outputTokens: sum((m) => m.outputTokens),
            costUsd: Number.isFinite(message.total_cost_usd) ? message.total_cost_usd : null,
            cumulative: true,
          });
        }
        return true;
      }
      default:
        return false;
    }
  }

  #failure(): AppError {
    switch (this.#error) {
      case 'rate_limit':
      case 'billing_error':
        return new AppError('ERR-105', { params: { ...NAME, 再開の目安: resumeTime(this.#resetsAt) } });
      case 'authentication_failed':
      case 'oauth_org_not_allowed':
        return new AppError('ERR-103', { params: NAME });
      default:
        return new AppError('ERR-106', { params: stopped('ai_error') });
    }
  }
}

function summaryOf(input: Input): string {
  const keys = ['command', 'file_path', 'notebook_path', 'pattern', 'query', 'url', 'description', 'skill'];
  return (keys.map((k) => text(input[k])).find(Boolean) ?? '').slice(0, 500);
}
