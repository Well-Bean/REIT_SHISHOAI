/**
 * 作業空間の横で AI と話す窓（FR-61・FR-62、D-71）の画面側の状態。
 * 選んでいる普段の会話とは別に、窓の会話の記録を持つ。書きかけ・許可・モデルの一覧は AppStore のものをそのまま使う。
 */
import type { PanelInfo, PanelService, PanelTalk, PanelTopic, PushEvent, ThreadEvent } from '#contracts/dto';
import type { ParamsOf } from '#contracts/methods';
import { lookOf, type PanelSight } from '#contracts/panel-sight';
import type { RpcClient } from './rpc-client.ts';

export interface PanelView {
  service: PanelService;
  /** null は読込中 */
  info: PanelInfo | null;
  events: readonly ThreadEvent[];
  /** 本人が右の画面で下書きを直した。次に送るまで MSG-I-049 を出す */
  edited: boolean;
  /** 送った文。会話の記録に入って届くまで、画面の側で見せる */
  sending: { text: string; at: number } | null;
  /** 右の画面がいま出しているもの。知らせてこない画面なら null */
  sight: PanelSight | null;
  /** 右の「迷ったら、AI と一緒に…」で呼ばれた回数。変わったら、窓を光らせて移る */
  invited?: number;
}

/** 右の画面への知らせ（開く画面・書いた下書き） */
export type PanelNews = Extract<PushEvent, { type: 'panelScreen' | 'panelDraft' }>;

export interface PanelStoreDeps {
  rpc: () => RpcClient;
  set: (view: PanelView) => void;
  /** 窓の会話が替わった。記録を届けてもらう会話を決め直す */
  follow: () => Promise<unknown>;
  /** AI が返事をしている途中か */
  busy: () => boolean;
  /** 本人が窓に書きかけているか */
  typing: () => boolean;
}

const FRAME_MS = 16;
/** 本人が続けて直したときの知らせをまとめる */
const EDITED_MS = 300;
/** 右の画面が変わってから、AI が話しかけるまで。続けて移ったら、最後の所でだけ話す */
const LOOK_MS = 1200;
/** AI が自分で開いた画面とみなす間 */
const MOVED_MS = 3000;

export class PanelStore {
  readonly #deps: PanelStoreDeps;
  #view: PanelView | null = null;
  #incoming: ThreadEvent[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #editTimer: ReturnType<typeof setTimeout> | undefined;
  #tellEdit: (() => Promise<void>) | null = null;
  /** 窓を読み込む前に届くこともあるので、窓の状態とは別に覚える */
  readonly #sights = new Map<PanelService, PanelSight>();
  /** AI のほうから話しかけた所（1つの会話で1度だけ、D-76②） */
  readonly #looked = new Set<string>();
  #place = '';
  #lookTimer: ReturnType<typeof setTimeout> | undefined;
  #movedAt = 0;
  #cued = '';
  /** 返事の途中に来た話しかけ。終わったら、最後の1つだけを始める */
  #waiting: PanelTalk | null = null;
  /** 次に始める会話で、右に開いていたもの */
  #topic: PanelTopic = 'general';
  #setting: Promise<unknown> = Promise.resolve();

  constructor(deps: PanelStoreDeps) {
    this.#deps = deps;
  }
  get threadId(): string | null {
    return this.#view?.info?.threadId ?? null;
  }
  get lastSeq(): number {
    return this.#view?.events.at(-1)?.seq ?? 0;
  }

  /** その作業空間を開いたとき・状態が変わったかもしれないときに読む */
  async load(service: PanelService): Promise<void> {
    if (this.#view?.service !== service) this.#patch({ service, info: null, events: [], edited: false, sending: null, sight: this.#sights.get(service) ?? null });
    await this.#take((await this.#deps.rpc().call('panel.get', { service })).panel);
  }
  async reload(): Promise<void> {
    if (this.#view) await this.load(this.#view.service);
  }
  /** 変えたものを順に覚える（続けて押しても、後のものが残る） */
  set(change: Omit<ParamsOf<'panel.set'>, 'service'>): Promise<void> {
    const service = this.#view!.service;
    const work = this.#setting.then(async () => this.#take((await this.#deps.rpc().call('panel.set', { service, ...change })).panel));
    this.#setting = work.catch(() => {});
    return work;
  }
  about(topic: PanelTopic): void {
    this.#topic = topic;
  }
  /** 右の画面の「迷ったら、AI と一緒に…」が押された。窓を開き、AI がすぐ話しかける（D-76④） */
  async invite(): Promise<void> {
    if (!this.#view) return;
    if (!this.#view.info?.isOpen) await this.set({ isOpen: true });
    this.#patch({ invited: (this.#view.invited ?? 0) + 1 });
    await this.#talk('help');
  }
  /** AI が、自分で右の画面を開いた。その画面では、あらためて話しかけない */
  moved(): void {
    this.#movedAt = Date.now();
  }
  /** 返事が終わった。待っていた話しかけがあれば始める */
  async idle(): Promise<void> {
    const talk = this.#waiting;
    if (!talk || this.#deps.busy()) return;
    this.#waiting = null;
    if (talk === 'look') this.#lookSoon();
    else await this.#talk(talk);
  }
  /** いまの会話。まだ無ければ始める */
  async thread(): Promise<string> {
    if (this.threadId) return this.threadId;
    const { service } = this.#view!;
    await this.#deps.rpc().call('panel.start', { service, topic: this.#topic });
    await this.load(service);
    return this.threadId!;
  }
  /** 新しく話す。いまの会話は一覧に残る */
  async leave(): Promise<void> {
    await this.#take((await this.#deps.rpc().call('panel.leave', { service: this.#view!.service })).panel);
  }
  /** 押した瞬間に、送った文と「送っています」を出す。送れなかったら取り下げる */
  async sending(text: string, send: () => Promise<void>): Promise<void> {
    this.#patch({ sending: { text, at: Date.now() } });
    try {
      await send();
    } catch (error) {
      this.#patch({ sending: null });
      throw error;
    }
  }
  /** 送る直前。直した知らせがまだなら、先に届ける */
  async beforeSend(): Promise<void> {
    await this.#tellEdit?.();
    if (this.#view?.edited) this.#patch({ edited: false });
    // 途中で Runtime が立ち直っていても、いまの画面を知っているようにする
    if (this.#view?.sight) await this.#tellSight(this.#view.service, this.#view.sight);
  }
  /** 右の画面で、出ているものが変わった */
  async screen(service: PanelService, sight: PanelSight): Promise<void> {
    this.#sights.set(service, sight);
    if (this.#view?.service === service) this.#patch({ sight });
    const told = this.#tellSight(service, sight);
    if (this.#view?.service !== service) return;
    const cued = sight.cue ? `${sight.cue} ${sight.n} ${sight.item}` : '';
    if (sight.cue && cued !== this.#cued) {
      this.#cued = cued;
      await told;
      // 本人が押したものは、窓を開いてでも応える。整えるのは、窓が開いているときだけ
      if (!this.#view.info?.isOpen) {
        if (sight.cue === 'tidy') return;
        await this.set({ isOpen: true });
      }
      await this.#talk(sight.cue);
      return;
    }
    const place = this.#placeKey();
    if (place === this.#place) return;
    this.#place = place;
    if (this.#waiting === 'look') this.#waiting = null;
    if (Date.now() - this.#movedAt < MOVED_MS) this.#looked.add(place);
    this.#movedAt = 0;
    this.#lookSoon();
  }
  #placeKey(): string {
    const sight = this.#view?.sight;
    return sight ? [sight.screen, sight.step, sight.id, sight.item].join(' ') : '';
  }
  /** 少し待って、同じ所にいれば、AI のほうから話しかける（D-76②） */
  #lookSoon(): void {
    clearTimeout(this.#lookTimer);
    const place = this.#placeKey();
    const sight = this.#view?.sight;
    if (!sight || !lookOf(sight) || this.#looked.has(place)) return;
    this.#lookTimer = setTimeout(() => {
      if (place === this.#placeKey() && !this.#deps.typing()) void this.#talk('look').catch(() => {});
    }, LOOK_MS);
  }
  async #talk(talk: PanelTalk): Promise<void> {
    const info = this.#view?.info;
    if (!info?.isOpen || info.state !== 'ok') return;
    if (this.#deps.busy()) {
      // 本人が押したものを、画面が変わっただけの話しかけで消さない
      if (talk !== 'look' || !this.#waiting) this.#waiting = talk;
      return;
    }
    clearTimeout(this.#lookTimer);
    this.#looked.add(this.#placeKey());
    await this.thread();
    await this.beforeSend();
    try {
      await this.#deps.rpc().call('panel.talk', { service: this.#view!.service, talk });
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR-008') throw error;
      this.#waiting = talk;
    }
  }
  async #tellSight(service: PanelService, sight: PanelSight): Promise<void> {
    await this.#deps.rpc().call('panel.screen', { service, sight }).catch(() => {});
  }
  /** 本人が右の画面で直した。AI は動かさず、次に送ったときに読み直させる */
  draftSaved(service: PanelService, draftId: string, version: number): void {
    if (this.threadId && this.#view!.events.length > 0) this.#patch({ edited: true });
    clearTimeout(this.#editTimer);
    this.#tellEdit = async () => {
      this.#tellEdit = null;
      clearTimeout(this.#editTimer);
      await this.#deps.rpc().call('panel.draftSaved', { service, draftId, version }).catch(() => {});
    };
    this.#editTimer = setTimeout(() => void this.#tellEdit?.(), EDITED_MS);
  }
  receive(event: ThreadEvent): void {
    if (event.threadId !== this.threadId) return;
    this.#incoming.push(event);
    this.#timer ??= setTimeout(() => this.#flush(), FRAME_MS);
  }

  #flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const incoming = this.#incoming;
    this.#incoming = [];
    let last = this.lastSeq;
    const fresh = incoming.filter((e) => e.threadId === this.threadId && e.seq > last && ((last = e.seq), true));
    if (fresh.length > 0) this.#patch({ events: [...this.#view!.events, ...fresh], ...(fresh.some((e) => e.kind === 'user_message' && !e.payload.auto) && { sending: null }) });
  }
  async #take(info: PanelInfo): Promise<void> {
    this.#flush();
    const moved = info.threadId !== this.threadId;
    const ready = info.isOpen && info.state === 'ok';
    const wasReady = this.#view?.info?.isOpen === true && this.#view.info.state === 'ok';
    if (moved && info.threadId === null) this.#looked.clear();
    this.#patch({ info, ...(moved && { events: [], edited: false }) });
    if (ready && (!wasReady || (moved && info.threadId === null))) this.#lookSoon();
    if (moved) await this.#deps.follow();
  }
  #patch(change: Partial<PanelView>): void {
    this.#view = { ...this.#view!, ...change };
    this.#deps.set(this.#view);
  }
}
