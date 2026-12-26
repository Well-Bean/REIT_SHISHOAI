/**
 * SC-15 今日の段取り。光の門から手前の1枚が上がってくる。押せばその会話に入る（FR-44）。
 * 動かすのは位置・大きさ・透明度だけ（CSS の transform と opacity）。動きを減らす設定では平面の表示にする。
 */
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import { todayCardKey, type ReflectionPrompt, type TodayCard } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { firstRunUnfinished, phase2Shown, type AppState, type AppStore } from './app-store.ts';
import { framePace, isSlowPc, markSlowPc } from './frame-pace.ts';
import { VOICE_CSS, voiceView } from './parts/voice-line.ts';
import { daySeed, voiceLine, type VoiceScene } from './voice.ts';

interface TodayModel {
  state: AppState | null;
  store: AppStore | null;
}

/** 奥に見せるカードは4枚まで、門の灯りは5つまで（SC-15） */
const BACK_MAX = 4;
const LIGHTS_MAX = 5;
const LABEL_MAX = 8;

declare global {
  interface UiEvents {
    'app-today-pick': { card: TodayCard; order: number };
    'app-work': void;
  }
}

/** 選んでいるスキンの門の形 */
export const gateOf = (state: AppState | null): 'arch' | 'line' => state?.skins.find((s) => s.id === state.settings?.skinId)?.gate ?? 'arch';

export class TodayScreen extends UiScreen<TodayModel> {
  static readonly tag = 'app-today-screen';
  static override readonly css = VOICE_CSS + `
    /* 決定案（案C-1 AURORA／C-2 SUNRISE の今日の段取り）。門の幅 1280px を画面の中央に置く */
    .stage { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; min-height: 0; overflow-x: hidden; overflow-y: auto; padding: 0 0 24px; }
    header { position: absolute; left: 24px; top: 0; z-index: 5; }
    header time { display: block; font-family: var(--font-mono); font-size: 12px; letter-spacing: .06em; color: var(--text-muted); }
    h1 { margin: 6px 0 4px; font-size: 32px; font-weight: 800; }
    header p { margin: 0; font-size: 14px; color: var(--text-muted); }
    header p b { margin: 0 4px; font-size: 22px; color: var(--accent); }
    .gate { position: absolute; left: 50%; top: -40px; width: 1280px; height: 330px; translate: -50% 0; overflow: hidden; pointer-events: none; }
    /* 光の門。AURORA は頭上のアーチ、SUNRISE は地平線の一直線 */
    .gate.arch::before {
      content: ''; position: absolute; left: 0; top: 60px; width: 1280px; height: 1280px; box-sizing: border-box; border-radius: 50%;
      border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
      -webkit-mask-image: linear-gradient(#000 122px, transparent 270px); mask-image: linear-gradient(#000 122px, transparent 270px);
    }
    .gate.line::before { content: ''; position: absolute; left: 260px; top: 120px; width: 760px; height: 1px; background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 70%, transparent) 12%, color-mix(in srgb, var(--accent) 70%, transparent) 88%, transparent); }
    .lights { margin: 0; padding: 0; list-style: none; }
    .lights li { position: absolute; width: 160px; margin-left: -80px; display: flex; flex-direction: column; align-items: center; gap: 8px; font-size: 13px; color: var(--text-muted); text-align: center; transition: color .5s; }
    .lights i { width: 14px; height: 14px; margin-top: -7px; box-sizing: border-box; border-radius: 50%; border: 2px solid var(--text-muted); background: var(--bg); }
    .lights .current { color: var(--text); font-weight: 800; }
    .lights .current i { width: 22px; height: 22px; margin-top: -11px; border-color: #fff; background: var(--accent); box-shadow: 0 0 0 6px color-mix(in srgb, var(--accent) 20%, transparent), 0 0 28px var(--accent); }
    .lights .done i { border-color: var(--accent); background: var(--accent); }
    .lights .done span { text-decoration: line-through; }
    .lights.arch li:nth-child(1) { left: 195px; top: 240px; } .lights.arch li:nth-child(2) { left: 400px; top: 107px; }
    .lights.arch li:nth-child(3) { left: 640px; top: 60px; } .lights.arch li:nth-child(4) { left: 880px; top: 107px; } .lights.arch li:nth-child(5) { left: 1085px; top: 240px; }
    .lights.line li { top: 120px; width: 150px; margin-left: -75px; }
    .lights.line li:nth-child(1) { left: 340px; } .lights.line li:nth-child(2) { left: 490px; } .lights.line li:nth-child(3) { left: 640px; }
    .lights.line li:nth-child(4) { left: 790px; } .lights.line li:nth-child(5) { left: 940px; }
    .deck { position: relative; display: grid; width: min(600px, 100%); margin-top: 280px; z-index: 6; }
    .deck > * { grid-area: 1 / 1; }
    /* 奥のカードは門のほうへ小さく下がる（位置・大きさ・透明度だけ） */
    .back { box-sizing: border-box; min-height: 300px; padding: 40px 48px; border: 1px solid var(--border); border-radius: 56px 56px 22px 22px; background: var(--panel); }
    .back p { margin: 0; font-size: 38px; font-weight: 800; }
    .back.d1 { transform: translate(-250px, -250px) scale(.4); opacity: .9; }
    .back.d2 { transform: translate(250px, -262px) scale(.32); opacity: .75; }
    .back.d3 { transform: translate(-40px, -300px) scale(.22); opacity: .55; }
    .back.d4 { transform: translate(112px, -312px) scale(.15); opacity: .35; }
    .front {
      display: flex; flex-direction: column; justify-content: center; box-sizing: border-box; min-height: 300px; padding: 40px 48px;
      border: 1px solid var(--accent); border-radius: 56px 56px 22px 22px; background: var(--panel);
      box-shadow: 0 0 0 1px var(--accent), 0 0 80px color-mix(in srgb, var(--accent) 28%, transparent), 0 40px 80px color-mix(in srgb, black 50%, transparent);
      animation: rise 0.9s cubic-bezier(.2, .8, .2, 1) both;
    }
    .front small { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-muted); }
    .front small::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); }
    .front strong { margin: 12px 0 10px; font-size: 28px; line-height: 1.45; font-weight: 800; }
    .front span { margin: 0 0 24px; font-size: 16px; line-height: 1.8; color: var(--text-muted); }
    .front .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    @keyframes rise { from { transform: translateY(-140px) scale(.5); opacity: 0; } to { transform: none; opacity: 1; } }
    .end { display: grid; justify-items: center; gap: 16px; margin-top: 300px; text-align: center; z-index: 6; }
    .end p { margin: 0 0 10px; font-size: 38px; font-weight: 800; }
    .voice { margin-top: 20px; z-index: 6; }
    .foot { display: flex; align-items: center; gap: 16px; align-self: flex-start; margin: 20px 0 0 24px; font-size: 13px; color: var(--text-muted); z-index: 6; }
    .ask { display: flex; align-items: center; gap: 12px; align-self: flex-start; margin: 12px 0 0 24px; font-size: 13px; color: var(--text-muted); z-index: 6; }
    .foot kbd { font-family: var(--font-mono); font-size: 11px; opacity: .8; }
    .all { width: min(600px, 100%); margin: 12px 0 0; padding: 0; list-style: none; border-top: 1px solid var(--border); z-index: 6; }
    .all li { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--border); }
    .all li span { flex: 1; }
    .stage[data-flat='true'] .front { animation: none; }
    .stage[data-flat='true'] .back { display: none; }
    @media (prefers-reduced-motion: reduce) { .front { animation: none; } }
  `;
  readonly #flat = this.state(false);
  readonly #all = this.state(false);
  /** 今日を開いてから、コマの間隔を測り始めたか */
  #measured = false;
  #seed = daySeed();

  /** 手前の1枚が出てからのコマの間隔を測る。間に合っていなければ平面にする */
  #measureFrames(): void {
    const gaps: number[] = [];
    let last = 0;
    let handle = 0;
    const step = (now: number) => {
      if (last) gaps.push(now - last);
      last = now;
      const pace = framePace(gaps);
      if (pace === null) handle = requestAnimationFrame(step);
      else if (pace === 'slow') {
        markSlowPc();
        this.#flat.value = true;
      }
    };
    handle = requestAnimationFrame(step);
    this.addCleanup(() => cancelAnimationFrame(handle));
  }
  protected defaults(): TodayModel {
    return { state: null, store: null };
  }
  protected override connected(): void {
    const store = this.model.store!;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => (this.#flat.value = reduce.matches || isSlowPc());
    sync();
    reduce.addEventListener('change', sync);
    this.addCleanup(() => reduce.removeEventListener('change', sync));
    this.#measured = false;
    this.listen(document, 'keydown', (e) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') this.emit('app-work');
      // どこにも焦点が無いときの Enter は、手前の1枚を始める
      const front = this.model.state?.today.plan?.cards[0];
      if (e.key === 'Enter' && front && document.activeElement === document.body) this.emit('app-today-pick', { card: front, order: 0 });
    });
    this.#seed = daySeed();
    // 読めるようになったら読む（起動直後に開いても待つ）
    store.setTodayActive(true);
    this.addCleanup(() => store.setTodayActive(false));
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.today.plan ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }

  /** 振り返りの問い（FR-31）。今日の段取りの下に小さく誘うだけ（次の1手は変えない）。月1回まで */
  readonly #ask = this.state<ReflectionPrompt | null>(null);
  /** 最後に問いを読んだときのログインと利用状態（変わったら読み直す） */
  #askKey = '';
  protected override updated(): void {
    super.updated?.();
    const { state, store } = this.model;
    if (!this.#measured && !this.#flat.value && state?.today.plan?.cards.length) {
      this.#measured = true;
      this.#measureFrames();
    }
    if (!store || !state?.launch || !phase2Shown(state.launch, ['sodateai'])) return;
    const account = state.account;
    const key = [account.state?.status ?? '', ...Object.values(account.services).map((x) => `${x?.started ?? ''}:${x?.trial?.hasResult ?? ''}`)].join(',');
    if (key === this.#askKey) return;
    this.#askKey = key;
    if (account.state?.status !== 'logged_in') {
      this.#ask.value = null;
      return;
    }
    // 読めなくても今日の段取りは止めない（誘いを出さないだけ）
    void store.reflection().then((prompt) => (this.#ask.value = prompt), () => (this.#ask.value = null));
  }
  #renderAsk(): Child {
    const prompt = this.#ask.value;
    if (!prompt) return null;
    const store = this.model.store!;
    return h(
      'div',
      { key: 'ask', class: 'ask', attrs: { role: 'group', 'aria-label': this.t('reflection.title') } },
      h('span', null, this.t('reflection.invite')),
      h(Button, { model: { label: this.t('reflection.open'), look: 'chip' }, on: { 'ui-activate': () => this.emit('app-reflection', prompt) } }),
      h(Button, {
        model: { label: this.t('reflection.skip'), look: 'chip' },
        on: {
          'ui-activate': () => {
            // 押したらすぐ消す（2度押さない）。もう出していなくても気にしない
            this.#ask.value = null;
            void store.skipReflection(prompt.month).catch(() => {});
          },
        },
      }),
    );
  }
  protected renderReady(): Child {
    const { state, store } = this.model;
    const plan = state?.today.plan;
    if (!state || !store || !plan) return null;
    const [front, ...rest] = plan.cards;
    const date = new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
    return h(
      'section',
      { key: 'stage', class: 'stage', attrs: { 'aria-label': this.t('today.title'), 'data-flat': String(this.#flat.value) } },
      h(
        'header',
        null,
        h('time', null, date),
        h('h1', null, this.t('today.title')),
        plan.cards.length > 0 && this.#count(plan.cards.length),
      ),
      h('div', { key: 'gate', class: `gate ${this.#gate()}` }, this.#lights(plan.cards, plan.done)),
      front ? this.#deck(front, rest, store) : firstRunUnfinished(state) ? this.#resume() : this.#end(plan.done),
      this.#voice(),
      h(
        'div',
        { key: 'foot', class: 'foot' },
        front && h('span', null, h('kbd', null, 'Enter'), ' ', this.t('today.enter')),
        plan.cards.length > 1 &&
          h(Button, { key: 'all-toggle', model: { label: this.t('today.all'), look: 'chip', pressed: this.#all.value }, on: { 'ui-activate': () => (this.#all.value = !this.#all.value) } }),
      ),
      this.#renderAsk(),
      this.#all.value && plan.cards.length > 1 && this.#list(plan.cards, store),
    );
  }

  /** 「門の灯りは、あと N つ」。数だけ大きく差し色で出す */
  #count(n: number): Child {
    const [before, after] = this.t('MSG-I-003', { 件数: '\u0000' }).split('\u0000');
    return h('p', null, before, h('b', null, String(n)), after);
  }
  #gate(): 'arch' | 'line' {
    return gateOf(this.model.state);
  }
  #lights(cards: readonly TodayCard[], done: number): Child {
    const gate = this.#gate();
    const waiting = cards.slice(0, LIGHTS_MAX);
    const doneCount = Math.min(done, LIGHTS_MAX - waiting.length);
    const items = [
      ...Array.from({ length: doneCount }, (_, i) => h('li', { key: `done-${i}`, class: 'done' }, h('i'), h('span', null, this.t('today.light.done')))),
      ...waiting.map((card, i) => h('li', { key: todayCardKey(card), class: i === 0 ? 'current' : '' }, h('i'), h('span', null, short(this.#title(card))))),
    ];
    return h('ul', { key: 'lights', class: `lights ${gate}`, attrs: { 'aria-label': this.t('today.lights') } }, items);
  }

  #deck(front: TodayCard, rest: readonly TodayCard[], store: AppStore): Child {
    const back = rest.slice(0, BACK_MAX);
    return h(
      'div',
      { key: 'deck', class: 'deck' },
      // 奥から描く。題名は1枚奥だけ
      back
        .map((card, i) =>
          h('div', { key: `back-${todayCardKey(card)}`, class: `back d${i + 1}`, attrs: { 'aria-hidden': 'true' } }, h('p', null, this.#title(card))),
        )
        .reverse(),
      h(
        'article',
        { key: `front-${todayCardKey(front)}`, class: 'front' },
        h('small', null, this.#place(front)),
        h('strong', null, this.#cardText(front, store)),
        h('span', null, this.#title(front)),
        h(
          'div',
          { class: 'actions' },
          h(Button, {
            model: { label: this.#action(front), look: 'hero' },
            on: { 'ui-activate': () => this.emit('app-today-pick', { card: front, order: 0 }) },
          }),
          // もう終わった仕事は、開かずに外せる（D-70⑥）
          front.kind === 'resume' && h(Button, { key: 'close', model: { label: this.t('thread.close') }, on: { 'ui-activate': () => void store.run(() => store.setClosed(front.threadId, true)) } }),
        ),
      ),
    );
  }

  /** はじめの作業（FR-59）の途中。まだ何も片づいていないので「今日はここまで」と言わず、続きへ戻す */
  #resume(): Child {
    return h(
      'div',
      { key: 'resume', class: 'end' },
      h('p', { attrs: { role: 'status' } }, this.t('first.unfinished')),
      h(Button, { model: { label: this.t('first.resume'), look: 'primary' }, on: { 'ui-activate': () => this.emit('app-first-run') } }),
    );
  }

  #end(done: number): Child {
    return h(
      'div',
      { key: 'end', class: 'end' },
      h('p', { attrs: { role: 'status' } }, done > 0 ? this.t('MSG-I-002', { 件数: done }) : this.t('today.none')),
      h(Button, { model: { label: this.t('today.toWork'), look: 'primary' }, on: { 'ui-activate': () => this.emit('app-work') } }),
    );
  }

  #list(cards: readonly TodayCard[], store: AppStore): Child {
    return h(
      'ul',
      { key: 'all', class: 'all', attrs: { 'aria-label': this.t('today.all') } },
      cards.map((card, order) =>
        h(
          'li',
          { key: todayCardKey(card) },
          h('span', null, `${this.#place(card)}・${this.#cardText(card, store)}・${this.#title(card)}`),
          h(Button, { model: { label: this.#action(card) }, on: { 'ui-activate': () => this.emit('app-today-pick', { card, order }) } }),
        ),
      ),
    );
  }

  /** カードのボタン。今日の分がまだ無い・確かめられない・読めなかったサービスは、サービスを開く（H03・H-R02） */
  #action(card: TodayCard): string {
    if (card.kind === 'sodateai' || card.kind === 'tsugimo') {
      const name = SERVICE_DEFINITIONS[card.service].name;
      if (card.noGoal) return this.t('today.action.noGoal', { サービス名: name });
      if (card.notGenerated) return this.t('today.action.notGenerated', { サービス名: name });
      if (card.unconfirmed || card.unreachable) return this.t('today.action.check', { サービス名: name });
    }
    return this.t(`today.action.${card.kind}`);
  }
  /** カードの題名。先週のふりかえりは片づいた数（FR-47） */
  #title(card: TodayCard): string {
    return card.kind === 'weekly_review' ? this.t('today.title.weekly_review', { 件数: card.doneCount }) : card.title;
  }
  #cardText(card: TodayCard, store: AppStore): string {
    if ('threadId' in card) return this.t(`today.card.${card.kind}`, { AI名: store.aiName(card.provider) });
    if (card.kind === 'weekly_review') return this.t('today.card.weekly_review', { 日付: card.weekStart });
    const name = SERVICE_DEFINITIONS[card.service].name;
    if (card.kind === 'try_free') return this.t('today.card.try_free', { サービス名: name });
    if (card.noGoal) return this.t('today.card.noGoal', { サービス名: name });
    if (card.notGenerated) return this.t('today.card.notGenerated', { サービス名: name });
    if (card.unconfirmed) return this.t('today.card.unconfirmed', { サービス名: name });
    if (card.unreachable) return this.t('today.card.unreachable', { サービス名: name });
    return card.dueOn ? this.t('today.card.service.due', { サービス名: name, 期限: card.dueOn }) : this.t('today.card.service', { サービス名: name });
  }
  /** カードの出どころ（プロジェクト名か、サービス名） */
  #place(card: TodayCard): string {
    if (card.kind === 'weekly_review') return 'SHISHOAI';
    return 'threadId' in card ? card.projectName : SERVICE_DEFINITIONS[card.service].name;
  }

  /** キャラの一言。名前と「AI」の印を必ず付ける（AIR-10） */
  #voice(): Child {
    const { state } = this.model;
    const settings = state?.settings;
    const plan = state?.today.plan;
    if (!settings || !plan) return null;
    const front = plan.cards[0];
    if (!front && firstRunUnfinished(state)) return null;
    // 1つも片づけていない日に「ぜんぶ片づいた」と言わない（D-70⑥）
    if (!front && plan.done === 0 && !state.today.stamped) return null;
    // 手前の会話が失敗していたら、座右の銘で肩の力を抜く
    const failed = front?.kind === 'finished' && state.projects.some((p) => p.threads.some((t) => t.id === front.threadId && t.status === 'failed'));
    const scene: VoiceScene = state.today.stamped
      ? 'stamp'
      : !front
        ? 'done'
        : front.kind === 'approval'
          ? 'today.approval'
          : front.kind === 'resume'
            ? 'today.resume'
            : failed
              ? 'today.failed'
              : 'today';
    return voiceView(voiceLine(settings, scene, this.#seed, { 残り: plan.cards.length }));
  }
}
define(TodayScreen);

function short(title: string): string {
  return title.length > LABEL_MAX ? `${title.slice(0, LABEL_MAX)}…` : title;
}
