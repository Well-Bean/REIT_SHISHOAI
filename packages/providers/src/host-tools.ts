/**
 * SHISHOAI が会話の AI に渡す、決まった道具（FR-62、API-SVC-09）。
 * 道具の中身は Runtime が決め、ここは MCP（JSON-RPC）の受け答えだけをする。AI ごとの渡し方の差は各 Adapter に閉じ込める。
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface HostTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** 引数の形（JSON Schema）。知らない項目を断るのは道具の側 */
  readonly input: JsonObject;
  readonly readOnly: boolean;
  /** 失敗も、AI が読める短い文で返す。例外の中身は AI に渡さない */
  call(args: JsonObject): Promise<HostToolResult>;
}
export interface HostToolResult {
  text: string;
  failed?: boolean;
}

/** 1つの会話の、1回の依頼の間だけ使える道具の組 */
export interface HostTools {
  /** 道具の口の名前。会話ごとに違い、本人の設定にある口とは重ならない */
  readonly server: string;
  readonly tools: readonly HostTool[];
  /** HTTP でつなぐ AI のための口。127.0.0.1 だけで待ち、token はこの依頼の間だけ使える */
  readonly url: string;
  readonly token: string;
}

/** この口の、決まった名前の道具か（許可を省いてよいのはこれだけ、SR-22④） */
export function isHostTool(tools: HostTools | null | undefined, server: string | undefined, tool: string | undefined): boolean {
  return !!tools && server === tools.server && tools.tools.some((t) => t.name === tool);
}

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

interface Reply {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: JsonValue;
  error?: { code: number; message: string };
}

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** MCP の1通に答える。返事の要らないもの（知らせ）は null */
export async function answerMcp(tools: readonly HostTool[], message: unknown): Promise<Reply | null> {
  if (!isObject(message) || typeof message['method'] !== 'string') return null;
  const id = message['id'];
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  const params = isObject(message['params']) ? message['params'] : {};
  const reply = (result: JsonValue): Reply => ({ jsonrpc: '2.0', id, result });
  switch (message['method']) {
    case 'initialize': {
      const wanted = params['protocolVersion'];
      return reply({ protocolVersion: typeof wanted === 'string' && VERSIONS.includes(wanted) ? wanted : VERSIONS[1]!, capabilities: { tools: {} }, serverInfo: { name: 'shishoai', version: '1' } });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false } })),
      });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params['name']);
      if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } };
      const result = await tool.call(isObject(params['arguments']) ? params['arguments'] : {}).catch((): HostToolResult => ({ text: 'うまくいきませんでした。利用者に伝えてください。', failed: true }));
      return reply({ content: [{ type: 'text', text: result.text }], isError: result.failed === true });
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'not found' } };
  }
}
