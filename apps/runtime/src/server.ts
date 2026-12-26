/** 127.0.0.1 だけで待つ WebSocket サーバ（API-CMN-01、SR-5）。認証・検証・許可・記録は全メソッド共通でここを通る。 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppError, rpcCode } from '#contracts/errors';
import { APP_ORIGIN, HELLO_PARAMS, METHODS, methodsFor, type Caller, type HelloResult, type MethodName } from '#contracts/methods';
import type { FieldIssue, Schema } from '#contracts/schema';
import { Disposer } from '#core/disposer';
import type { Logger } from '#core/logger';
import { isUlid, ulid } from '#core/ulid';
import type { Connection, Handlers } from './handlers.ts';
import { IdempotencyCache } from './idempotency.ts';

const HELLO_TIMEOUT_MS = 5000;
const RATE_PER_SECOND = 100;
const isQuiet = (method: string): boolean => Object.hasOwn(METHODS, method) && (METHODS[method as MethodName] as { quiet?: boolean }).quiet === true;
const MAX_MESSAGE_BYTES = 1024 * 1024;

export class RuntimeServer {
  readonly #http: Server;
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  readonly #cache = new IdempotencyCache();
  readonly #deps: { secret: string; version: string; handlers: Handlers; log: Logger };

  constructor(deps: { secret: string; version: string; handlers: Handlers; log: Logger }) {
    this.#deps = deps;
    this.#http = createServer((_req, res) => res.writeHead(404).end());
    this.#http.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      if (!this.#isTrustedOrigin(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      this.#wss.handleUpgrade(req, socket, head, (ws) => this.#accept(ws));
    });
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.#http.once('error', reject);
      this.#http.listen(0, '127.0.0.1', resolve);
    });
    return this.port;
  }
  get port(): number {
    return (this.#http.address() as AddressInfo).port;
  }
  async close(): Promise<void> {
    for (const ws of this.#wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.#http.close(() => resolve()));
  }

  /** 秘密を見る前に、DNS リバインディングと、ほかのサイトの画面からの接続を断る。 */
  #isTrustedOrigin(req: IncomingMessage): boolean {
    return req.headers.host === `127.0.0.1:${this.port}` && req.headers.origin === APP_ORIGIN;
  }

  #accept(ws: WebSocket): void {
    let caller: Caller | null = null;
    let unsubscribe = () => {};
    const closers = new Disposer();
    let windowStart = 0;
    let count = 0;
    const send = (message: object) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
    };
    const connection: Connection = {
      push: (params) => send({ method: 'event', params }),
      setSubscription: (next) => {
        unsubscribe();
        unsubscribe = next;
      },
      onClose: (task) => closers.add(task),
    };
    const timer = setTimeout(() => ws.terminate(), HELLO_TIMEOUT_MS);

    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(timer);
      unsubscribe();
      closers.dispose();
    });
    ws.on('message', async (data, isBinary) => {
      const startedAt = performance.now();
      let id: string | null = null;
      let method = '';
      let outcome = 'ok';
      try {
        const request = parseRequest(isBinary ? '' : String(data));
        id = request.id;
        method = request.method;
        if (!caller) {
          const { result, client } = this.#hello(request.method, request.params);
          caller = client;
          clearTimeout(timer);
          send({ id, result });
          return;
        }
        const now = Date.now();
        if (now - windowStart >= 1000) [windowStart, count] = [now, 0];
        // 打鍵は速い。1つずつ順に届くので数えない
        if (!isQuiet(method) && ++count > RATE_PER_SECOND) throw new AppError('ERR-009');
        send({ id, result: await this.#call(caller, request, connection) });
      } catch (error) {
        const failure = AppError.from(error);
        outcome = failure.code;
        // エラーの本文には会話やパスが入りうるので、種類だけを残す
        if (failure !== error) this.#deps.log.error('rpc.unexpected', { name: (error as Error)?.name });
        const problem = failure.toProblem(id ?? ulid());
        send({ id, error: { code: rpcCode(failure.code), message: problem.title, data: problem } });
        if (!caller) ws.close(1008);
      } finally {
        const known = Object.hasOwn(METHODS, method);
        if (outcome === 'ok' && isQuiet(method)) return;
        this.#deps.log.info('rpc', {
          requestId: id,
          method: known || method === 'auth.hello' ? method : '(不明)',
          outcome,
          ms: Math.round(performance.now() - startedAt),
        });
      }
    });
  }

  #hello(method: string, raw: unknown): { result: HelloResult; client: Caller } {
    if (method !== 'auth.hello') throw new AppError('ERR-004');
    const params = validate(HELLO_PARAMS, raw);
    if (!sameSecret(params.secret, this.#deps.secret)) throw new AppError('ERR-004');
    // サービスの画面は 1b、スマホは Phase 3 で許す
    if (params.client !== 'app') throw new AppError('ERR-005');
    return { client: params.client, result: { methods: methodsFor(params.client), runtimeVersion: this.#deps.version } };
  }

  async #call(caller: Caller, request: RpcRequest, connection: Connection): Promise<unknown> {
    if (!Object.hasOwn(METHODS, request.method)) throw new AppError('ERR-005');
    const name = request.method as MethodName;
    const def = METHODS[name];
    if (!(def.callers as readonly Caller[]).includes(caller)) throw new AppError('ERR-005');
    const params = validate(def.params as Schema<unknown>, request.params);
    const handler = this.#deps.handlers[name] as (p: unknown, c: Connection) => unknown;
    const work = async () => handler(params, connection);
    return def.write ? this.#cache.run(request.id, [name, params], work) : work();
  }
}

interface RpcRequest {
  id: string;
  method: string;
  params: unknown;
}

function parseRequest(text: string): RpcRequest {
  let message: Partial<RpcRequest> | null;
  try {
    message = JSON.parse(text);
  } catch {
    throw new AppError('ERR-002');
  }
  if (!message || !isUlid(message.id) || typeof message.method !== 'string') {
    throw new AppError('ERR-002', { issues: [{ field: 'id', code: 'ERR-002' }] });
  }
  return { id: message.id, method: message.method, params: message.params ?? {} };
}

function validate<T>(schema: Schema<T>, raw: unknown): T {
  const issues: FieldIssue[] = [];
  const value = schema.parse(raw, '', issues);
  if (issues.length > 0) throw new AppError(issues[0]!.code, { issues });
  return value;
}

/** 長さの違いも時間に出ないよう、ハッシュにしてから比べる。 */
function sameSecret(a: string, b: string): boolean {
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(a), hash(b));
}
