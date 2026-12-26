/**
 * 横の窓の会話の AI に渡す、決まった道具7つ（FR-62、API-SVC-09、SR-22）。
 * できるのは、右の画面のいまの様子と下書きを読む・下書きに書く・画面を開くまで。決めるボタン（試す・記録する・残す・入れる）に当たる道具は作らない（D-71③）。
 * 引数は道具ごとに決めた形だけを受け、知らない項目・長すぎる値・形の違う ID は、サービスを呼ばずに断る。
 */
import { randomUUID } from 'node:crypto';
import { PANEL_DRAFTS, PANEL_SCREENS, type PanelAsk, type PanelBlock, type PanelDraftKind, type PanelScreen, type PanelStep } from '#contracts/dto';
import { placeOf, type PanelPlace, type PanelSight } from '#contracts/panel-sight';
import { AppError } from '#contracts/errors';
import type { HostTool, HostToolResult, JsonObject, JsonValue } from '#providers/host-tools';
import type { PanelPath } from './service-client.ts';

const DRAFT_KINDS = Object.keys(PANEL_DRAFTS) as PanelDraftKind[];

const ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const FIELDS_MAX = 32 * 1024;
const QUERY_MAX = 60;
const FOUND_MAX = 50;
const ASK_MAX = { question: 60, choice: 30, least: 2, most: 4 } as const;
/** 星図を読むページの数（1ページ100件） */
const STAR_PAGES = 3;

export interface PanelToolDeps {
  call(key: PanelPath, options?: { method?: 'GET' | 'POST' | 'PATCH'; path?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: unknown }>;
  /** 右の画面がいま出しているもの */
  sight(): PanelSight | null;
  /** 右の画面で開く */
  open(screen: PanelScreen, id: string | null): void;
  /** 下書きを書けた */
  wrote(draft: { id: string; kind: PanelDraftKind; version: number }): void;
  /** 書けなかった（窓に1行とボタンを出す） */
  blocked(reason: PanelBlock): void;
  /** 押すだけで答えられる問いを、窓に出す */
  ask(ask: PanelAsk): void;
  /** いましていることが変わった（道具の間と、終わって考えに戻ったとき） */
  doing(step: PanelStep): void;
  /** 道具を呼んだ記録。名前・結果・時間だけ（中身は残さない） */
  log(entry: { tool: string; ok: boolean; ms: number }): void;
}

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Obj) : {});
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value.map(obj) : []);
const say = (value: unknown): HostToolResult => ({ text: typeof value === 'string' ? value : JSON.stringify(value) });
const refuse = (text: string): HostToolResult => ({ text, failed: true });

class BadArgs extends Error {}

/** 引数を読む。知らない項目があれば断る */
class Args {
  readonly #raw: JsonObject;
  constructor(raw: JsonObject, known: readonly string[]) {
    if (Object.keys(raw).some((k) => !known.includes(k))) throw new BadArgs();
    this.#raw = raw;
  }
  #take(name: string): JsonValue | undefined {
    const value = Object.hasOwn(this.#raw, name) ? this.#raw[name] : undefined;
    return value === null ? undefined : value;
  }
  id(name: string): string | undefined {
    const value = this.#take(name);
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !ID.test(value)) throw new BadArgs();
    return value;
  }
  text(name: string, max: number): string | undefined {
    const value = this.#take(name);
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.length > max) throw new BadArgs();
    return value;
  }
  /** 短い文の並び。空・同じもの・長すぎるものがあれば断る */
  texts(name: string, { least, most, max }: { least: number; most: number; max: number }): string[] {
    const value = this.#take(name);
    if (!Array.isArray(value) || value.length < least || value.length > most) throw new BadArgs();
    const texts = value.map((v) => (typeof v === 'string' ? v.trim() : ''));
    if (texts.some((v) => v === '' || [...v].length > max) || new Set(texts).size !== texts.length) throw new BadArgs();
    return texts;
  }
  version(name: string): number {
    const value = this.#take(name);
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new BadArgs();
    return value as number;
  }
  flag(name: string, omitted: boolean): boolean {
    const value = this.#take(name) ?? omitted;
    if (typeof value !== 'boolean') throw new BadArgs();
    return value;
  }
  oneOf<const T extends readonly string[]>(name: string, values: T): T[number] {
    const value = this.#take(name);
    if (typeof value !== 'string' || !values.includes(value)) throw new BadArgs();
    return value;
  }
  fields(name: string): JsonObject | undefined {
    const value = this.#take(name);
    if (value === undefined) return undefined;
    if (typeof value !== 'object' || Array.isArray(value) || value === null || Buffer.byteLength(JSON.stringify(value)) > FIELDS_MAX) throw new BadArgs();
    return value;
  }
  required<T>(value: T | undefined): T {
    if (value === undefined) throw new BadArgs();
    return value;
  }
}

/** 下書きの中身を、AI が次に直せる形にして返す */
function draftText(draft: Obj): string {
  return JSON.stringify({
    draftId: draft['id'],
    kind: draft['kind'],
    version: draft['version'],
    status: draft['status'],
    fields: Object.fromEntries(Object.entries(obj(draft['fields'])).map(([name, f]) => [name, { value: obj(f)['value'], writtenBy: obj(f)['author'] === 'person' ? '本人' : 'AI', ...(obj(f)['before'] !== undefined && { personWrote: obj(f)['before'] }) }])),
    ...(draft['about'] !== undefined && { about: draft['about'] }),
    missing: obj(draft['ready'])['missing'],
  });
}

/** 右の画面の言い方と、そこで本人が押せるもの（AI が場所を案内するのに使う） */
const PLACES: Record<PanelPlace, { name: string; press: readonly string[] }> = {
  'SC-01': { name: 'はじめる（ログインの前）', press: ['ログイン'] },
  'SC-02': { name: 'はじめの一歩（最初に作るものを決める）', press: [] },
  'SC-03': { name: 'いまの力を知る（質問に答える）', press: [] },
  'SC-04': { name: 'ホーム（次にすること）', press: ['次にすることのボタン', '成長', '工房'] },
  'SC-05': { name: 'クエスト', press: [] },
  'SC-05.answer': { name: 'クエスト：質問に答えて作る', press: ['候補', '自分の言葉で書く', '迷ったら、AI と一緒に決める', '次へ', 'これでよい（AI が書いた答えのとき。「次へ」のかわりに出る）', '別の案にする（AI が書いた答えのとき）', '1枚にまとめる（最後の質問のあと）'] },
  'SC-05.paper': { name: 'クエスト：できあがりの紙（直したい所を押して直す）', press: ['直したい所の行', 'これで完成'] },
  'SC-05.practice': { name: 'クエスト：AI と練習する', press: [] },
  'SC-05.choose': { name: 'クエスト：伝えることをえらぶ', press: [] },
  'SC-05.ask': { name: 'クエスト：AI への頼み方を書く', press: ['指示をコピー', '貼り付ける', 'この下書きを、直しに進む'] },
  'SC-05.edit': { name: 'クエスト：できた文を直す', press: ['AI に整えてもらう', '答えを直して、下書きを作り直す', '直したので、確かめる'] },
  'SC-05.check': { name: 'クエスト：事実や条件を確かめる', press: ['確かめたので、保存する', '文を直す'] },
  'SC-05.made': { name: 'クエスト：作り終えた（まだ使っていない）', press: ['文をコピーする', 'もう使ったので、記録する（実際に使ったあと）'] },
  'SC-05.used': { name: 'クエスト：実際に使って、記録した', press: [] },
  'SC-06': { name: '使ったことを記録する', press: ['候補', '自分の言葉で書く', '迷ったら、AI と一緒に思い出す', 'これで記録する'] },
  'SC-08': { name: '成長（スキルの星図）', press: ['星', '次にすることのボタン'] },
  'SC-09': { name: '星の中身（1つのスキルの記録）', press: [] },
  'SC-10': { name: 'スキルを自分でひらく', press: [] },
  'SC-12': { name: '自分のスキルに名前を付ける', press: ['自分のスキルにする'] },
  'SC-13': { name: 'ひろがり', press: [] },
  'SC-14': { name: '工房（スキルを組み合わせる）', press: [] },
  'SC-14.ideas': { name: '工房：今ある力から、作れるもの', press: ['迷ったら、AI と一緒に選ぶ', 'この案で作る', 'ほかの案', 'あなたのスキル', 'しまってあるもの'] },
  'SC-14.ask': { name: '工房：AI に新しいスキルを考えてもらう', press: ['迷ったら、AI と一緒に選ぶ'] },
  'SC-14.compose': { name: '工房：自分でえらんで作る', press: ['中身を見る・直す', '試してみる'] },
  'SC-15': { name: '組み合わせの中身', press: [] },
  'SC-16': { name: 'クエストを作る', press: [] },
  'SC-17': { name: 'できるようになったこと', press: [] },
  'SC-18': { name: 'AI の見立てを確かめる', press: [] },
  'SC-19': { name: '設定', press: [] },
  'SC-20': { name: 'プラン', press: [] },
  'SC-21': { name: 'AI とのつなぎ方', press: [] },
  'SC-22': { name: 'ヘルプ', press: [] },
};
const TEXT_MAX = 4_000;

/** 依頼に毎回添える、いまの画面の1行 */
export function sightText(sight: PanelSight): string | null {
  const place = placeOf(sight);
  return place && `いま右に出ているのは「${PLACES[place].name}」${sight.at && sight.total ? `の ${sight.at} / ${sight.total} 問目` : ''}。中身は read_screen で読める。`;
}

const FIELDS_HELP = [
  'alchemy の項目：materials（材料 2〜5。find_materials で得た {type,id}。道具の名前や困りごとは {type:"tool"か"challenge",name}。スキルを1つ以上入れる）、name（40字まで）、',
  'purpose（ability=できるようになる / asset=くり返し使えるものを作る / solution=困りごとを解く）、outputKind（skill / item / artifact）、task（試しにやること、300字まで）、criteria（できたと言える条件の配列、5つまで・1つ100字まで）、',
  'questions（「試してみる」のあとに本人へ聞くこと。作るものに合わせて3つまで、聞く順に。{label:短い名前20字まで, ask:やさしい問いかけ60字まで, example:そのまま使える答えの例60字まで, choices:押すと答えになる候補 3つまで・1つ40字まで} の配列。1つの問いで1つだけ聞く。日時・場所・名前など事実を聞く問いには choices を付けない）。',
  'quest_answers の項目：read_draft か start_draft が返す about.questions の key ごとに {state:"filled",text}。本人がまだ決めていなければ {state:"unknown"}、無いなら {state:"none"}。',
  'usage_report の項目：scene（どこで使ったか、100字まで）、reaction（渡して・使ってどうなったか、200字まで）。本人が答えたことだけを書く。targetId はスキルの ID。',
  '個人の名前・連絡先・鍵は書かない。',
].join('');

const STEPS: Record<string, PanelStep> = { read_screen: 'read', read_draft: 'read', find_materials: 'find', start_draft: 'write', edit_draft: 'write', open_screen: 'open' };

export function panelTools(deps: PanelToolDeps): HostTool[] {
  /** 断られた理由を、AI が次にどうするか分かる文にする */
  const explain = (status: number, body: unknown): HostToolResult => {
    const problem = obj(body);
    if (problem['code'] === 'ERR-102') {
      deps.blocked('growth');
      return refuse('この人のプランでは、右の画面に作れません（Growth でできます）。相談には答え、文は会話に書いてください。');
    }
    switch (status) {
      case 403:
        return refuse('これは本人が右の画面で行うことです。押す場所を案内してください。');
      case 404:
        return refuse('見つかりません。find_materials か read_draft で確かめ直してください。');
      case 409:
        return refuse('この下書きは、もう直せません（本人が使った・捨てた・作り終えた）。本人に確かめてください。');
      case 429:
        return refuse('続けて書きすぎました。少し待ってから、もう一度書いてください。');
      default: {
        const fields = list(problem['errors']).flatMap((e) => (typeof e['field'] === 'string' ? [e['field'].replace(/^fields\./, '')] : []));
        return refuse(`書けませんでした。長さと形を確かめてください${fields.length > 0 ? `（${[...new Set(fields)].join('、')}）` : ''}。`);
      }
    }
  };

  const allStars = async () => {
    const items: Obj[] = [];
    let cursor = '';
    for (let page = 0; page < STAR_PAGES; page++) {
      const { status, body } = await deps.call('starMap', { path: `?limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}` });
      if (status !== 200) return { status, body, items };
      items.push(...list(obj(body)['items']));
      const next = obj(body)['nextCursor'];
      if (typeof next !== 'string') break;
      cursor = next;
    }
    return { status: 200, body: null, items };
  };
  /** 本人の右の画面に、その下書きを出す。1回の依頼で1度だけ（そのあと本人が別の画面へ移ったら、引き戻さない） */
  const shown = new Set<string>();
  /** 問いは、1回の依頼で1つだけ */
  let asked = false;
  const show = (draft: Obj) => {
    const id = String(draft['id']);
    const kind = DRAFT_KINDS.find((k) => k === draft['kind']);
    if (!kind || shown.has(id)) return;
    shown.add(id);
    deps.open(PANEL_DRAFTS[kind], id);
  };
  const read = async (id: string) => deps.call('coDrafts', { path: `/${id}` });
  const written = (body: unknown): HostToolResult => {
    const draft = obj(body);
    show(draft);
    deps.wrote({ id: String(draft['id']), kind: draft['kind'] as PanelDraftKind, version: Number(draft['version']) });
    return say(draftText(draft));
  };

  const tool = (
    name: string,
    title: string,
    description: string,
    properties: JsonObject,
    required: string[],
    readOnly: boolean,
    run: (args: Args) => Promise<HostToolResult>,
  ): HostTool => ({
    name,
    title,
    description,
    input: { type: 'object', properties, required, additionalProperties: false },
    readOnly,
    async call(raw) {
      const started = Date.now();
      deps.doing(STEPS[name] ?? 'think');
      let result: HostToolResult;
      try {
        result = await run(new Args(raw, Object.keys(properties)));
      } catch (error) {
        if (error instanceof BadArgs) result = refuse('頼み方の形が違います。道具の説明のとおりに、もう一度呼んでください。');
        else {
          const { code } = AppError.from(error);
          const unlinked = code === 'ERR-136' || code === 'ERR-120';
          deps.blocked(unlinked ? 'not_linked' : 'unreachable');
          result = refuse(unlinked ? 'SODATEAI とのつながりが切れました。文は会話に書いてください。' : '右の画面に書けませんでした。書こうとした文を、会話にそのまま書いてください。');
        }
      }
      deps.doing('think');
      deps.log({ tool: name, ok: !result.failed, ms: Date.now() - started });
      return result;
    },
  });

  const id: JsonObject = { type: 'string', description: '26文字の ID' };
  const fields: JsonObject = { type: 'object', description: FIELDS_HELP };

  return [
    tool('read_screen', 'いまの画面を読む', '本人の右の画面が、いま何を出しているか（画面・段階・何問目か・聞かれていること・本人の答え・本人が押せるもの）を読む。右の画面を変えることはない。「この画面」「何を入れればいい」「次は」の話のときは、先にこれを呼ぶ。', {}, [], true, async () => {
      const sight = deps.sight();
      const place = sight && placeOf(sight);
      if (!sight || !place) return say('右の画面がいま何を出しているかは、分かりません。どの画面かを本人に聞くか、open_screen で開いてください。');
      const now = { screen: PLACES[place].name, canPress: PLACES[place].press, ...(sight.at && sight.total && { question: `${sight.at} / ${sight.total}` }), filledOnScreen: sight.filled };
      const { id: shownId } = sight;
      if (shownId && sight.screen === 'SC-05') {
        const { status, body } = await deps.call('quests', { path: `/${shownId}` });
        if (status !== 200) return say({ ...now, note: 'まだ始めていないので、中身は読めません。' });
        const quest = obj(obj(body)['quest']);
        const text = typeof quest['text'] === 'string' ? quest['text'] : null;
        return say({
          ...now,
          ...(sight.item && { askingNow: sight.item }),
          quest: { ...quest, text: text && text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text },
          help: '答えを右に書くときは、start_draft を kind=quest_answers・targetId=quest.progressId で呼び、questions の key ごとに書く。',
        });
      }
      if (shownId && sight.screen === 'SC-06') return say({ ...now, skillId: shownId, help: '記録の文を右に書くときは、start_draft を kind=usage_report・targetId=skillId で呼ぶ。本人が答えたことだけを書く。' });
      if (shownId && sight.screen === 'SC-14') {
        const { status, body } = await read(shownId);
        if (status === 200) return say({ ...now, draft: JSON.parse(draftText(obj(body))) as unknown });
      }
      return say(now);
    }),
    tool('read_draft', '下書きを読む', '右の画面の下書きを読む。draftId を省くと、作りかけの一覧（新しい順）と、いちばん新しい1つの中身を返す。show は、その下書きを本人の右の画面に出すか。本人の頼みが、作る・直す・続ける・見るなら true。ほかの相談のために調べるだけなら false。', { draftId: id, show: { type: 'boolean' } }, ['show'], true, async (args) => {
      const given = args.id('draftId');
      const visible = args.flag('show', true);
      if (given) {
        const { status, body } = await read(given);
        if (status !== 200) return explain(status, body);
        if (visible) show(obj(body));
        return say(draftText(obj(body)));
      }
      const { status, body } = await deps.call('coDrafts');
      if (status !== 200) return explain(status, body);
      const items = list(obj(body)['items']);
      const latest = items[0] && (await read(String(items[0]['id'])));
      if (visible && latest?.status === 200) show(obj(latest.body));
      return say({
        drafts: items.map((d) => ({ draftId: d['id'], kind: d['kind'], name: d['name'], version: d['version'] })),
        ...(latest?.status === 200 && { latest: JSON.parse(draftText(obj(latest.body))) as unknown }),
      });
    }),
    tool('find_materials', '材料を探す', `本人のスキル・道具・作ったもの・作っている途中のものを、名前で探す。query を省くと全部（${FOUND_MAX}件まで）。`, { query: { type: 'string', maxLength: QUERY_MAX, description: '名前の一部' } }, [], true, async (args) => {
      const query = (args.text('query', QUERY_MAX) ?? '').trim().toLowerCase();
      const [stars, shop] = await Promise.all([allStars(), deps.call('workshop')]);
      if (stars.status !== 200) return explain(stars.status, stars.body);
      if (shop.status !== 200) return explain(shop.status, shop.body);
      const s = obj(shop.body);
      const mine = new Set(list(s['mySkills']).map((k) => k['skillId']));
      const materials = [
        ...list(s['mySkills']).map((k) => ({ type: 'skill', id: k['skillId'], name: k['name'], note: '作ったことがある' })),
        ...list(s['ownSkills']).filter((k) => !mine.has(k['id'])).map((k) => ({ type: 'skill', id: k['id'], name: k['name'], note: '自分のスキル' })),
        ...list(s['items']).map((k) => ({ type: 'item', id: k['id'], name: k['name'], note: '前に作ったもの。もう一度使える' })),
        ...list(s['artifacts']).map((k) => ({ type: 'artifact', id: k['id'], name: k['title'], note: '作ったもの' })),
        ...stars.items.filter((k) => !mine.has(k['skillId'])).map((k) => ({ type: 'skill', id: k['skillId'], name: k['name'], note: 'まだ作っていない' })),
      ].filter((m) => typeof m.id === 'string' && typeof m.name === 'string' && m.name.toLowerCase().includes(query));
      const open = obj(s['inProgress']);
      const making = [
        ...list(s['making']).map((m) => ({ name: m['name'], progressId: m['progressId'], stage: m['stage'] })),
        ...(open['progressId'] === undefined ? [] : [{ name: open['title'], progressId: open['progressId'], stage: 'make' }]),
      ].filter((m, i, all) => typeof m.progressId === 'string' && all.findIndex((x) => x.progressId === m.progressId) === i);
      return say({ materials: materials.slice(0, FOUND_MAX), more: Math.max(0, materials.length - FOUND_MAX), making, makingHelp: 'making の progressId は、quest_answers の targetId に使う' });
    }),
    tool(
      'start_draft',
      '下書きを始める',
      `右の画面に下書きを開く。同じものの作りかけがあれば、それを返す。kind は alchemy（スキルを組み合わせる。targetId は要らない）・quest_answers（質問に答えて作る。targetId は find_materials の making の progressId）・usage_report（使ったことの記録の文。targetId はスキルの ID）。${FIELDS_HELP}`,
      { kind: { type: 'string', enum: [...DRAFT_KINDS] }, targetId: id, fields },
      ['kind'],
      false,
      async (args) => {
        const kind = args.oneOf('kind', DRAFT_KINDS);
        const targetId = args.id('targetId');
        const { status, body } = await deps.call('coDrafts', { method: 'POST', body: { kind, ...(targetId && { targetId }), ...(args.fields('fields') && { fields: args.fields('fields') }) }, headers: { 'idempotency-key': randomUUID() } });
        if (status !== 200 && status !== 201) return explain(status, body);
        const result = written(body);
        // 作りかけがあったときは、渡した項目はまだ入っていない
        return status === 200 ? { text: `作りかけがありました。直すときは edit_draft を使ってください。\n${result.text}` } : result;
      },
    ),
    tool('edit_draft', '下書きを直す', `下書きの項目を直す。渡した項目だけが変わり、null で空に戻る。version は、最後に受け取った版。1つ決まるたびに、その項目だけを書く。${FIELDS_HELP}`, { draftId: id, version: { type: 'integer', minimum: 1 }, fields }, ['draftId', 'version', 'fields'], false, async (args) => {
      const draftId = args.required(args.id('draftId'));
      const version = args.version('version');
      const { status, body } = await deps.call('coDrafts', { method: 'PATCH', path: `/${draftId}`, body: { fields: args.required(args.fields('fields')) }, headers: { 'if-match': `"${version}"` } });
      if (status === 200) return written(body);
      if (status !== 412) return explain(status, body);
      const now = await read(draftId);
      return refuse(`本人が直しました。上書きせず、いまの中身を読み直して、同じ項目なら本人に聞いてください。\n${now.status === 200 ? draftText(obj(now.body)) : ''}`);
    }),
    tool('open_screen', '画面を開く', '右の画面を開く。変えることはない。screen は home / growth / workshop / alchemy / quest / skill / record。record は使ったことを記録する画面。alchemy・quest・record には下書きの ID、skill にはスキルの ID、workshop には find_materials の道具（type が item）の ID を渡せる。前に作ったものをもう一度使いたいと言われたら、workshop にその道具の ID を渡して開く。始めるボタンは本人が押し、変わる所だけを聞かれる。', { screen: { type: 'string', enum: [...PANEL_SCREENS] }, id }, ['screen'], true, async (args) => {
      deps.open(args.oneOf('screen', PANEL_SCREENS), args.id('id') ?? null);
      return say('開きました。');
    }),
    tool(
      'ask_choices',
      '押すだけで答えられる問いを出す',
      `窓に、問い1つと答えのボタンを出す。本人が押すと、その言葉が返事として届く。自分の言葉で答えることもできる。1回の返事で1度だけ使い、出したら返事を終える。question は ${ASK_MAX.question}字まで、choices は ${ASK_MAX.least}〜${ASK_MAX.most}つ・1つ ${ASK_MAX.choice}字まで。`,
      { question: { type: 'string', maxLength: ASK_MAX.question }, choices: { type: 'array', minItems: ASK_MAX.least, maxItems: ASK_MAX.most, items: { type: 'string', maxLength: ASK_MAX.choice } } },
      ['question', 'choices'],
      true,
      async (args) => {
        const question = args.required(args.text('question', ASK_MAX.question)).trim();
        if (!question) throw new BadArgs();
        const choices = args.texts('choices', { least: ASK_MAX.least, most: ASK_MAX.most, max: ASK_MAX.choice });
        if (asked) return refuse('この返事では、もう問いを出しました。本人の答えを待ってください。');
        asked = true;
        deps.ask({ question, choices });
        return say('窓に出しました。ここで返事を終えて、本人の答えを待ってください。');
      },
    ),
  ];
}
