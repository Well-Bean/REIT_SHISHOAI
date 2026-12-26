/**
 * SODATEAI の「一緒に直す下書き」（API-COD-01〜04、SODATEAI D170・D171）と、材料の一覧（API-WS-01・API-GRW-01）、途中のクエスト（API-DSK-11）の偽物。
 * 版の合わせ方・断り方の状態番号は本物と同じにする。
 */
import type { IncomingMessage } from 'node:http';

type Author = 'ai' | 'person';
interface Draft {
  id: string;
  kind: string;
  targetId: string | null;
  status: 'open' | 'used';
  version: number;
  fields: Record<string, { value: unknown; author: Author }>;
}
type Send = (status: number, body?: unknown) => void;

export const SKILL_ID = '01JAAAAAAAAAAAAAAAAAAAAAA1';
export const PROGRESS_ID = '01JAAAAAAAAAAAAAAAAAAAAAA2';
export const QUEST_ID = '01JAAAAAAAAAAAAAAAAAAAAAA5';

export class FakeCoDrafts {
  readonly drafts: Draft[] = [];
  /** 受けた書き込み。見出しは鍵を除いて残す */
  readonly writes: { method: string; path: string; body: unknown; idempotencyKey: string | undefined; ifMatch: string | undefined }[] = [];
  /** Free の会員として断る */
  free = false;
  /** 次の書き込みに、この状態で答える */
  failWrite: { status: number; code: string } | null = null;

  /** 右の画面で本人が直した */
  personEdits(id: string, fields: Record<string, unknown>): number {
    const draft = this.drafts.find((d) => d.id === id)!;
    this.#write(draft, fields, 'person');
    return draft.version;
  }
  #write(draft: Draft, fields: Record<string, unknown>, author: Author): void {
    for (const [name, value] of Object.entries(fields)) {
      if (value === null) delete draft.fields[name];
      else draft.fields[name] = { value, author };
    }
    draft.version++;
  }
  #view(d: Draft): object {
    return { ...d, updatedAt: '2026-12-25T00:00:00.000Z', expiresAt: '2027-01-24T00:00:00.000Z', ready: { ok: 'name' in d.fields, missing: 'name' in d.fields ? [] : ['name'] } };
  }

  async handle(req: IncomingMessage, path: string, send: Send): Promise<void> {
    if (path.endsWith('/star-map')) return send(200, { items: [{ skillId: SKILL_ID, name: '募集文の書き方' }, { skillId: '01JAAAAAAAAAAAAAAAAAAAAAA3', name: 'まだの星' }], nextCursor: null });
    if (path.endsWith('/workshop')) {
      return send(200, {
        mySkills: [{ skillId: SKILL_ID, name: '募集文の書き方' }],
        ownSkills: [],
        items: [{ id: '01JAAAAAAAAAAAAAAAAAAAAAA4', name: '確認リスト' }],
        artifacts: [],
        making: [{ name: '予習つき講座づくり', progressId: PROGRESS_ID, stage: 'make' }],
        inProgress: null,
      });
    }
    if (path.includes('/desktop/quests/')) {
      if (!path.endsWith(`/${QUEST_ID}`)) return send(404, { code: 'ERR-007' });
      const question = { key: 'who', label: '使う相手', ask: 'だれが読みますか？', note: '1人に決めます。', hint: null, example: 'はじめて来る人', choices: ['はじめてのお客さま'], need: true, max: 60, answer: null };
      return send(200, { quest: { progressId: PROGRESS_ID, title: '来店案内', makes: '案内の文', status: 'in_progress', questions: [question], text: 'あ'.repeat(5000), checks: [] } });
    }
    const id = path.split('/co-drafts/')[1];
    const draft = this.drafts.find((d) => d.id === id);
    if (req.method === 'GET') {
      if (id) return draft ? send(200, this.#view(draft)) : send(404, { code: 'ERR-007' });
      return send(200, { items: this.drafts.filter((d) => d.status === 'open').map((d) => ({ id: d.id, kind: d.kind, version: d.version, name: d.fields['name']?.value ?? null })).reverse() });
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { kind?: string; targetId?: string; fields?: Record<string, unknown> };
    const header = (name: string) => req.headers[name] as string | undefined;
    this.writes.push({ method: req.method!, path, body, idempotencyKey: header('idempotency-key'), ifMatch: header('if-match') });
    if (this.failWrite) {
      const { status, code } = this.failWrite;
      this.failWrite = null;
      return send(status, { code });
    }
    if (req.method === 'POST') {
      // 本物と同じく、UUID だけを受ける
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(header('idempotency-key') ?? '')) return send(400, { code: 'ERR-011' });
      if (this.free && body.kind === 'alchemy') return send(403, { code: 'ERR-102' });
      const known = this.drafts.find((d) => d.kind === body.kind && d.targetId === (body.targetId ?? null) && d.status === 'open');
      if (known) return send(200, this.#view(known));
      const made: Draft = { id: `01JB${String(this.drafts.length).padStart(22, '0')}`, kind: body.kind!, targetId: body.targetId ?? null, status: 'open', version: 0, fields: {} };
      this.#write(made, body.fields ?? {}, 'ai');
      this.drafts.push(made);
      return send(201, this.#view(made));
    }
    if (!draft) return send(404, { code: 'ERR-007' });
    if (draft.status !== 'open') return send(409, { code: 'ERR-009' });
    if (header('if-match') !== `"${draft.version}"`) return send(412, { code: 'ERR-008' });
    const long = Object.entries(body.fields ?? {}).find(([, v]) => typeof v === 'string' && v.length > 300);
    if (long) return send(422, { code: 'ERR-010', errors: [{ field: `fields.${long[0]}`, code: 'ERR-010' }] });
    this.#write(draft, body.fields ?? {}, 'ai');
    send(200, this.#view(draft));
  }
}
