/**
 * デスクトップ連携の約束（要件 3.1.5.1、D-51）どおりに応答する偽のサービス。
 * サービスの定義を1つ受け取って動くので、SODATEAI と TSUGIMO の両方を同じ部品で試せる（TSUGIMO の口が無くても先に進める、D-51⑦）。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeCoDrafts } from './fake-co-drafts.ts';
import type { TestContext } from 'node:test';
import { SERVICE_DEFINITIONS, type DesktopAgentSkill, type DesktopToolSets, type ServiceId } from '#contracts/desktop-link';

export interface FakePartnerState {
  /** 受け付けるサービスあての鍵 */
  token: string;
  paid: boolean;
  /** 契約の plan（サービスの言葉のまま）。無ければ本物と同じ値（SODATEAI は growth／free、TSUGIMO は active／free） */
  plan?: string | null;
  started?: boolean;
  trial?: { questsLeft?: number | null; hasResult: boolean; goalCreated?: boolean };
  today: { title: string; dueOn?: string; path: string }[];
  /** 今日の分を作ったか（TSUGIMO の API-DSK-02）。省けば返さない */
  generated?: boolean;
  /** 次の応答を 5xx にする（ERR-121 の試験） */
  failNext?: number;
  /** 応答せずにつなぎを切る（つながらないときの試験） */
  down?: boolean;
  /** 鍵の確かめ方を替える（偽の認証サービスが出した鍵を受けるとき）。既定は token と同じか */
  accepts?: (token: string) => boolean;
  /** 次の応答の本文を壊す */
  garbleNext?: boolean;
  /** 約束7の道具の組（D-55）。道具の組を持つサービスだけが返す */
  toolSets?: DesktopToolSets['toolSets'];
  /** 本人が書き出した Agent Skills（D-63⑤、SODATEAI API-DSK-08・09）。zip は受け取りの本文 */
  agentSkills?: { item: DesktopAgentSkill; zip: Buffer }[];
  /** 作業空間に出す Web 画面（道 → body の HTML）。'/' が無ければ見出しだけの画面を返す */
  pages?: Record<string, string>;
  /** 約束10で受け取った経験の記録（本文そのまま）。同じ eventId は1件 */
  experiences: Record<string, unknown>[];
  /** 約束11で受け取った振り返りの回答（本文そのまま）。同じ eventId は1件 */
  reflections?: Record<string, unknown>[];
}

export class FakePartner {
  readonly id: ServiceId;
  readonly state: FakePartnerState;
  readonly #server: Server;
  /** 一緒に直す下書き・工房・星図（FR-62）。横の窓を持つサービスだけが返す */
  readonly coDrafts = new FakeCoDrafts();
  origin = '';
  /** 最後に受けた鍵（どこにも出ていないことの照合に使う） */
  lastToken = '';
  /** 受けた要求（道と鍵の有無）。中身の確かめに使う */
  readonly requests: { path: string; authorized: boolean }[] = [];

  private constructor(id: ServiceId, state: FakePartnerState) {
    this.id = id;
    this.state = state;
    const def = SERVICE_DEFINITIONS[id];
    this.#server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0]!;
      const header = req.headers.authorization ?? '';
      const given = header.startsWith('Bearer ') ? header.slice(7) : '';
      const authorized = this.state.accepts ? this.state.accepts(given) : given === this.state.token;
      this.requests.push({ path, authorized });
      if (authorized) this.lastToken = given;
      if (this.state.down) return void req.socket.destroy();
      const send = (status: number, body?: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (this.state.failNext) {
        this.state.failNext--;
        return send(503, { code: 'unavailable' });
      }
      if (def.sidePanel && [def.paths.coDrafts, def.paths.workshop, def.paths.starMap, def.paths.quests].some((p) => p && (path === p || path.startsWith(`${p}/`)))) {
        if (!authorized) return send(401, { code: 'unauthorized' });
        return void this.coDrafts.handle(req, path, send);
      }
      const api = [def.paths.status, def.paths.today, def.paths.toolSets];
      const agentSkills = def.paths.agentSkills;
      const isAgentSkills = agentSkills !== undefined && (path === agentSkills || path.startsWith(`${agentSkills}/`));
      if (req.method === 'GET' && !api.includes(path) && !isAgentSkills) {
        const body = this.state.pages?.[path] ?? (path === '/' ? `<h1>${def.name}</h1>` : undefined);
        if (body === undefined) return send(404);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${def.name}</title></head><body>${body}</body></html>`);
      }
      if (req.method === 'POST' && def.paths.experiences && path === def.paths.experiences) {
        if (!authorized) return send(401, { code: 'unauthorized' });
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          if (this.state.experiences.some((e) => e['eventId'] === body['eventId'])) return send(409, { code: 'duplicate' });
          this.state.experiences.push(body);
          send(201, { id: `exp-${this.state.experiences.length}` });
        });
        return;
      }
      if (req.method === 'POST' && def.paths.reflections && path === def.paths.reflections) {
        if (!authorized) return send(401, { code: 'unauthorized' });
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          const got = (this.state.reflections ??= []);
          // SODATEAI D81：同じ eventId は 200 で受け取り済み
          if (got.some((e) => e['eventId'] === body['eventId'])) return send(200, { accepted: true });
          got.push(body);
          send(201, { accepted: true });
        });
        return;
      }
      if (req.method !== 'GET') return send(404);
      if (!authorized) return send(401, { code: 'unauthorized' });
      if (this.state.garbleNext) {
        this.state.garbleNext = false;
        return send(200, { unexpected: true });
      }
      if (path === def.paths.status) {
        const plan = this.state.plan !== undefined ? this.state.plan : this.state.paid ? (this.id === 'tsugimo' ? 'active' : 'growth') : 'free';
        return send(200, { status: { paid: this.state.paid, [def.paidField]: this.state.paid, started: this.state.started, plan, trial: this.state.trial } });
      }
      if (path === def.paths.toolSets) {
        return send(200, { toolSets: this.state.toolSets ?? [] });
      }
      if (isAgentSkills) {
        const list = this.state.agentSkills ?? [];
        if (path === agentSkills) return send(200, { items: list.map((a) => a.item) });
        const found = list.find((a) => path === `${agentSkills}/${a.item.id}/download`);
        if (!found) return send(404, { code: 'ERR-007' });
        res.writeHead(200, { 'content-type': 'application/zip' });
        return res.end(found.zip);
      }
      const items = this.state.today.map(({ title, dueOn, path: p }) => ({ title, dueOn, url: p.startsWith('http') ? p : this.origin + p }));
      return send(200, { count: items.length, items, ...(this.state.generated === undefined ? {} : { generated: this.state.generated }) });
    });
  }

  static async start(t: TestContext, id: ServiceId, state: Partial<FakePartnerState> = {}): Promise<FakePartner> {
    const fake = new FakePartner(id, { token: `test-${id}`, paid: false, today: [], experiences: [], ...state });
    await new Promise<void>((resolve) => fake.#server.listen(0, '127.0.0.1', resolve));
    fake.origin = `http://127.0.0.1:${(fake.#server.address() as AddressInfo).port}`;
    t.after(() => new Promise<void>((resolve) => fake.#server.close(() => resolve())));
    return fake;
  }
}
