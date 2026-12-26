/**
 * SC-05 の横の窓「AI と一緒に」（CMP-23・CMP-24、FR-61・FR-62、D-71）。
 * 会話・入力欄・モデルの選び方・許可の札は、普段の会話（SC-03）と同じ部品を使い、ここは並べ方と状態ごとの案内だけを持つ。
 * 鍵・下書きの ID・版・道具の名前・エラーの番号は出さない（SR-22）。
 */
import type { PanelScreen, ProviderId } from '#contracts/dto';
import { PANEL_DRAFTS } from '#contracts/dto';
import { placeOf, type PanelSight } from '#contracts/panel-sight';
import { Button, Choice } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import { linkServices, type AppState, type AppStore } from './app-store.ts';
import { ApprovalCard } from './parts/approval-dialog.ts';
import { Composer } from './parts/composer.ts';
import { Conversation, type PanelNoteItem } from './parts/conversation.ts';
import { ModelPicker } from './parts/model-picker.ts';
import { toProgress, toTimeline, type TimelineItem } from './timeline.ts';

declare global {
  interface UiEvents {
    /** 右の画面で開いてほしい */
    'app-panel-show': { screen: PanelScreen; id: string | null };
    /** 本人がサービスの契約を見たい */
    'app-panel-plans': void;
  }
}

export interface SidePanelModel {
  state: AppState | null;
  store: AppStore | null;
  /** サービスの名前（SODATEAI） */
  name: string;
  /** 右の画面と並べられないほど狭い */
  narrow: boolean;
  login: () => void;
  link: () => void;
}

const EXAMPLES = ['1', '2', '3'] as const;
/** 右に出ているものに合わせた、頼み方の例の組（D-74） */
type ExampleSet = 'answer' | 'work' | 'alchemy' | 'record' | 'growth' | 'general';
/** まだつながっていなくて AI から話しかけられないとき、「迷ったら…」で欄に入れる頼み方 */
const INVITES = { answer: '2', work: '1', alchemy: '2', record: '1', growth: '1', general: '2' } as const satisfies Record<ExampleSet, (typeof EXAMPLES)[number]>;
function examplesFor(sight: PanelSight | null): ExampleSet {
  if (sight?.screen === 'SC-05') return sight.step === 'answer' ? 'answer' : 'work';
  if (sight?.screen === 'SC-06') return 'record';
  if (sight?.screen === 'SC-08') return 'growth';
  return sight?.screen === 'SC-14' ? 'alchemy' : 'general';
}

export class SidePanel extends UiElement<SidePanelModel> {
  static readonly tag = 'app-side-panel';
  static override readonly css = `
    :host { display: flex; flex-direction: column; gap: 10px; min-height: 0; min-width: 0; padding: 12px 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; }
    :host([data-invited]) { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 45%, transparent); }
    header { display: flex; align-items: center; gap: 8px; flex: none; }
    h2 { flex: 1; min-width: 0; margin: 0; font-size: 16px; }
    .choose { display: flex; flex-wrap: wrap; gap: 6px; flex: none; }
    .note { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; padding: 10px 12px; font-size: 13px; line-height: 1.7; border: 1px solid var(--border); border-radius: 12px; }
    .note p { flex: 1 1 200px; margin: 0; }
    .seen { flex: none; margin: 0; font-size: 12px; color: var(--text-muted); }
    .first { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
    .first p { margin: 0 0 4px; font-size: 17px; font-weight: 700; }
    .first button { width: 100%; padding: 10px 14px; font: inherit; font-size: 13px; line-height: 1.6; text-align: left; color: var(--text); background: none; border: 1px solid var(--border-strong); border-radius: 12px; cursor: pointer; }
    .first button:hover { border-color: var(--accent); }
    .right { flex: none; margin: 0; font-size: 12px; line-height: 1.6; color: var(--text-muted); }
    .right b { color: var(--accent); font-weight: 700; }
    .asks { flex: none; display: flex; flex-wrap: wrap; gap: 6px; }
    .stop { flex: 1; display: grid; place-content: center; justify-items: center; gap: 14px; text-align: center; line-height: 1.8; }
    .stop p { margin: 0; }
    app-conversation { flex: 1; }
    app-composer { flex: none; }
  `;
  /** AI とモデルの一覧を開いているか（CMP-24） */
  readonly #choosing = this.state(false);
  readonly #busy = this.state(false);
  #invited = 0;

  protected defaults(): SidePanelModel {
    return { state: null, store: null, name: '', narrow: false, login: () => {}, link: () => {} };
  }
  protected override connected(): void {
    this.listen(this, 'keydown', (e) => {
      if (e.key !== 'Escape' || !this.#choosing.value) return;
      e.stopPropagation();
      this.#choosing.value = false;
      this.find('.choose ui-button')?.focus();
    });
  }
  /** 右の画面の「迷ったら、AI と一緒に…」に応えて、窓を光らせて移る。話しかけるのは PanelStore がする */
  protected override updated(): void {
    const { state, store } = this.model;
    const view = state?.panel;
    const invited = view?.invited ?? 0;
    if (invited === this.#invited) return;
    this.#invited = invited;
    if (!invited || !store || !view) return;
    const set = examplesFor(view.sight);
    if (view.info?.state === 'not_linked' && !store.panelDraft.trim()) store.writePanelDraft(this.t(`panel.example.${set}.${INVITES[set]}`));
    this.setAttribute('data-invited', '');
    setTimeout(() => this.removeAttribute('data-invited'), 1600);
    setTimeout(() => this.focus());
  }
  /** 開いたら、すぐ書けるようにする */
  override focus(): void {
    (this.find('app-composer') ?? this.find('.stop ui-button') ?? this.find('header ui-button'))?.focus();
  }

  protected render(): Child {
    const { state, store, name, narrow } = this.model;
    const view = state?.panel;
    if (!state || !store) return null;
    const info = view?.info ?? null;
    const thread = store.thread(info?.threadId);
    const active = !!view?.sending || thread?.status === 'running' || thread?.status === 'awaiting_approval';
    return [
      h(
        'header',
        { key: 'header' },
        h('h2', null, this.t('panel.title')),
        thread && !active && h(Button, { key: 'fresh', model: { label: this.t('panel.fresh'), look: 'tool', disabled: state.connection !== 'ready' }, on: { 'ui-activate': () => void store.run(() => store.panel.leave()) } }),
        h(Button, { key: 'close', model: { label: this.t(narrow ? 'panel.back' : 'panel.close'), look: 'tool' }, on: { 'ui-activate': () => this.emit('ui-dismiss') } }),
      ),
      info && view && this.#renderBody(state, store, name, active),
    ];
  }

  #renderBody(state: AppState, store: AppStore, name: string, active: boolean): Child {
    const { info, events, edited, sending, sight } = state.panel!;
    if (!info) return null;
    const blocked = (text: string, label: string, run: () => void, busy = false) =>
      h('div', { key: 'stop', class: 'stop' }, h('p', null, text), h(Button, { model: { label, look: 'primary', busy }, on: { 'ui-activate': run } }));
    if (state.connection === 'lost') return h('div', { key: 'stop', class: 'stop' }, h('p', { attrs: { role: 'alert' } }, this.t('app.lost')));
    if (info.state === 'not_signed_in') return blocked(this.t(state.account.signingIn ? 'MSG-I-019' : 'MSG-I-045'), this.t('panel.login', { サービス名: name }), this.model.login);
    // 選んだ AI が使えなくても、ほかの AI が使えれば選び直せるように、選ぶところは残す
    const usable = state.ais.filter((a) => a.usable);
    if (info.state === 'no_ai' && usable.length === 0) return blocked(this.t('MSG-I-046'), this.t('panel.ai'), () => this.emit('app-connect'));
    const ready = info.state !== 'no_ai';
    const off = state.connection !== 'ready';
    const approval = state.approvals.find((a) => a.threadId === info.threadId);
    const items: TimelineItem[] = toTimeline(events);
    if (sending) items.push({ key: 'sending', type: 'user', text: sending.text }, { key: 'progress', type: 'progress', progress: { now: 'send', done: [], since: sending.at } });
    // 記録に入ってから「進行中」が届くまでの間も、切れ目なく出す。許可を待つ間と順番待ちは、別の案内がある
    else if ((active || events.at(-1)?.kind === 'user_message') && !approval && items.at(-1)?.type !== 'queued') items.push({ key: 'progress', type: 'progress', progress: toProgress(events) });
    const ai = store.aiName(info.agent);
    const linkCode = state.account.links?.codes[state.panel!.service];
    const place = sight && placeOf(sight);
    const set = examplesFor(sight);
    return [
      this.#renderChoose(state, store, usable.map((a) => a.provider), active || off),
      info.state === 'not_linked' &&
        h(
          'div',
          { key: 'link', class: 'note', attrs: { role: 'status' } },
          h('p', null, linkCode ? this.t('service.link.pending', { コード: linkCode }) : this.t('MSG-I-047')),
          !linkCode && h(Button, { model: { label: this.t('panel.link'), look: 'tool', disabled: off }, on: { 'ui-activate': this.model.link } }),
        ),
      place &&
        h(
          'p',
          { key: 'right', class: 'right' },
          this.t('panel.right'),
          h('b', null, this.t(`panel.place.${place}`), sight.at && sight.total ? ` ${sight.at} / ${sight.total}` : ''),
        ),
      items.length === 0
        ? h(
            'div',
            { key: 'first', class: 'first' },
            h('p', null, this.t(`panel.first.${set}`)),
            // 押すと欄に入るだけ。送るのは本人
            EXAMPLES.map((n) => {
              const text = this.t(`panel.example.${set}.${n}`);
              return h('button', { key: n, attrs: { type: 'button' }, on: { click: () => this.#suggest(store, text) } }, text);
            }),
          )
        : h(Conversation, {
            key: `log-${info.threadId}`,
            model: { items, label: this.t('thread.log'), selectedKey: null, ai, aiName: (p) => store.aiName(p), limit: state.settings?.maxParallel ?? 3, services: linkServices(state), writing: active, beside: true },
            on: { 'app-panel-note': (e) => this.#onNote(store, e.detail), 'app-panel-answer': (e) => void store.run(() => store.answerPanel(e.detail)) },
          }),
      approval && h(ApprovalCard, { key: approval.id, model: { approval, ai, decide: (decision, remember) => store.run(() => store.respond(approval.id, decision, remember)) } }),
      edited && h('p', { key: 'seen', class: 'seen', attrs: { role: 'status' } }, this.t('MSG-I-049')),
      // 話し始めたあとも、右に出ているものに合わせて、次に頼めることを短く出す。押すと欄に入るだけ
      items.length > 0 &&
        !active &&
        !approval &&
        ready &&
        // 押して答える問いが出ているあいだは、答えだけを見せる
        !items.some((i) => i.type === 'asked' && i.open) &&
        set !== 'general' &&
        h(
          'div',
          { key: 'asks', class: 'asks', attrs: { role: 'group', 'aria-label': this.t('panel.asks') } },
          EXAMPLES.map((n) => {
            const text = this.t(`panel.example.${set}.${n}`);
            return h(Button, { key: `${set}${n}`, model: { label: text, look: 'chip' }, on: { 'ui-activate': () => this.#suggest(store, text) } });
          }),
        ),
      h(Composer, {
        key: 'composer',
        model: {
          active,
          disabled: off || !ready,
          send: (text) => store.run(() => store.sendPanel(text)),
          stop: () => (info.threadId ? store.run(() => store.stop(info.threadId!)) : Promise.resolve(false)),
          text: store.panelDraft,
          change: (text) => store.writePanelDraft(text),
          placeholder: this.t('panel.placeholder', { サービス名: name }),
        },
      }),
    ];
  }

  /** 使う AI・モデル・考える深さ。いつも見えていて、押すとその場で一覧が開く。返事の途中は変えられない */
  #renderChoose(state: AppState, store: AppStore, usable: readonly ProviderId[], locked: boolean): Child {
    const info = state.panel!.info!;
    const { model, reasoningEffort } = info.choices[info.agent];
    const list = state.models[info.agent];
    const label = list?.items.find((m) => m.modelId === model)?.displayName ?? model ?? this.t('model.default');
    const open = this.#choosing.value && !locked;
    const change = (what: Parameters<AppStore['panel']['set']>[0]) => {
      if (this.#busy.value) return;
      this.#busy.value = true;
      void store.run(() => store.panel.set(what)).then(() => (this.#busy.value = false));
    };
    const chip = (key: string, text: string) =>
      h(Button, { key, model: { label: text, look: 'chip', pressed: open, disabled: locked }, on: { 'ui-activate': () => (this.#choosing.value = !this.#choosing.value) } });
    return [
      h(
        'div',
        { key: 'choose', class: 'choose' },
        chip('ai', store.aiName(info.agent)),
        chip('model', this.t('panel.model', { モデル: label })),
        chip('effort', this.t('panel.effort', { 深さ: this.t(`effort.${reasoningEffort}`) })),
      ),
      open &&
        h(
          'div',
          { key: 'list', class: 'note' },
          (usable.length > 1 || !usable.includes(info.agent)) &&
            h(Choice, {
              key: 'agent',
              model: { label: this.t('ai.use'), value: info.agent, options: usable.map((p) => ({ value: p, label: store.aiName(p) })) },
              on: { 'ui-change': (e) => change({ agent: e.detail as ProviderId }) },
            }),
          h(ModelPicker, { key: `model-${info.agent}`, model: { list, model, effort: reasoningEffort, disabled: locked || this.#busy.value, listOnly: true }, on: { 'app-model': (e) => change(e.detail) } }),
        ),
    ];
  }
  #suggest(store: AppStore, text: string): void {
    const now = store.panelDraft;
    store.writePanelDraft(now.trim() ? `${now.trimEnd()}\n\n${text}` : text);
    this.find('app-composer')?.focus();
  }
  #onNote(store: AppStore, item: PanelNoteItem): void {
    if (item.type === 'wrote') this.emit('app-panel-show', { screen: PANEL_DRAFTS[item.kind], id: item.draftId });
    else if (item.reason === 'growth') this.emit('app-panel-plans');
    else void store.run(() => store.sendPanel(this.t('panel.writeAgain.text')));
  }
}
define(SidePanel);
