/**
 * 決まった道具の口（API-SVC-09）。HTTP でつなぐ AI（Codex）のための、127.0.0.1 だけで待つ MCP の口。
 * 鍵は依頼ごとに作って終わったら捨て、その依頼の道具だけに届く。ブラウザからの呼び出しと、ほかの名前での呼び出しは断る。
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answerMcp, type HostTool, type HostTools } from '#providers/host-tools';

const MAX_BYTES = 128 * 1024;
const PATH = '/mcp';

export interface OpenTools extends HostTools {
  /** 依頼が終わったら呼ぶ。この鍵では、もう呼べない */
  close(): void;
}

export class ToolPort {
  readonly #open = new Map<string, readonly HostTool[]>();
  #server: Server | null = null;
  #listening: Promise<void> | null = null;

  /** 1回の依頼の間だけ、道具を使えるようにする。口は初めて使うときに開く */
  async open(server: string, tools: readonly HostTool[]): Promise<OpenTools> {
    await (this.#listening ??= this.#listen());
    const token = randomBytes(32).toString('base64url');
    this.#open.set(token, tools);
    return { server, tools, token, url: `http://127.0.0.1:${this.#port}${PATH}`, close: () => void this.#open.delete(token) };
  }

  async close(): Promise<void> {
    this.#open.clear();
    const server = this.#server;
    this.#server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  get #port(): number {
    return (this.#server!.address() as AddressInfo).port;
  }

  #listen(): Promise<void> {
    const server = createServer((req, res) => void this.#serve(req, res).catch(() => res.destroy()));
    this.#server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  }

  async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const end = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.headers.host !== `127.0.0.1:${this.#port}` || req.headers.origin !== undefined || req.url !== PATH) return end(403);
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const tools = token === undefined ? undefined : this.#open.get(token);
    // 403 にして、ログインの案内（401）を AI に出させない
    if (!tools) return end(403);
    // 知らせを送る流れ（GET）は持たない
    if (req.method !== 'POST') return end(405);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      if ((size += chunk.length) > MAX_BYTES) return end(413);
      chunks.push(chunk);
    }
    let message: unknown;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return end(400);
    }
    const reply = await answerMcp(tools, message);
    return reply ? end(200, reply) : end(202);
  }
}
