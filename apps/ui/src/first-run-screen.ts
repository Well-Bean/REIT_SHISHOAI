/**
 * SC-01 はじめる（FR-59、D-69）。やりたいこと → 依頼の確認 → 作業 → 成果の確認 を、1つの画面の中で進める。
 * どの段にいるかは記録と会話の状態から決まる（stageOf）。閉じて開き直しても同じところに戻る。
 */
import type { ProviderId, Thread } from '#contracts/dto';
import { AppError, ERRORS, type ErrorCode } from '#contracts/errors';
import { buildRequest, draftPlan, FIRST_RUN_LIMITS, FIRST_RUN_THEMES, TEXT_FILE, themeOf, withMaterials, type FirstRun, type FirstRunKind, type FirstRunResult, type FirstRunStage } from '#contracts/first-run';
import { Button, Choice, Steps, TextField, type ButtonModel } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { MARKDOWN_CSS, parseMarkdown, renderMarkdown } from '#ui-kit/markdown';
import { UiScreen, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, nextAiStep, shownModes, stageOf, type AppState, type AppStore } from './app-store.ts';
import { Conversation } from './parts/conversation.ts';
import { showInvisible } from './parts/diff-view.ts';
import { toTimeline } from './timeline.ts';

interface FirstRunModel {
  state: AppState | null;
  store: AppStore | null;
  pickFolder: () => Promise<string | null>;
  pickFiles: () => Promise<string[]>;
  copyText: (text: string) => Promise<boolean>;
}

declare global {
  interface UiEvents {
    /** はじめの作業（SC-01）の画面を出したい */
    'app-first-run': void;
  }
}

/** 上に出す手順。止まったときも「作ってもらう」の段 */
const STEPS = ['purpose', 'request', 'running', 'review'] as const;
const STEP_OF: Record<FirstRunStage, number> = { purpose: 0, request: 1, running: 2, retry: 2, review: 3 };
/** 書きかけを残す間隔 */
const KEEP_MS = 400;
const FILES_MAX = 12;
const PAGE = /\.html?$/i;
/** AI のつなぎ方を見直すと直る失敗 */
const AI_CODES: ReadonlySet<string> = new Set(['ERR-101', 'ERR-102', 'ERR-103', 'ERR-104', 'ERR-105', 'ERR-132']);

/** 最後の依頼への返事。途中の短い報告も含めて、1つの文章にする */
export function lastAnswer(state: Pick<AppState, 'events'>): string {
  const items = toTimeline(state.events);
  const from = items.findLastIndex((i) => i.type === 'user');
  return items.slice(from + 1).flatMap((i) => (i.type === 'assistant' ? [i.text.trim()] : [])).filter(Boolean).join('\n\n');
}
/** 最後の依頼で、本人が変更を断ったか */
export function deniedLast(state: Pick<AppState, 'events'>): boolean {
  const items = toTimeline(state.events);
  return items.slice(items.findLastIndex((i) => i.type === 'user') + 1).some((i) => i.type === 'decision' && !i.approved && i.byUser);
}

/** 聞く文の中に入れる、やりたいことの短い形 */
const clip = (text: string) => (text.length > 20 ? `${text.slice(0, 20)}…` : text);

export class FirstRunScreen extends UiScreen<FirstRunModel> {
  static readonly tag = 'app-first-run-screen';
  static override readonly css = MARKDOWN_CSS + `
    .body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 16px; padding: 2px 2px 12px; }
    .body > * { width: min(900px, 100%); box-sizing: border-box; flex: none; }
    .lead { margin: 0; line-height: 1.8; color: var(--text-muted); }
    .card { padding: 20px 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    .card h2 { margin: 0 0 10px; font-size: 16px; }
    .box { border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 6px 4px; }
    .label { display: block; margin: 0 0 6px; font-size: 14px; font-weight: 700; }
    dl { display: grid; grid-template-columns: minmax(120px, max-content) 1fr; gap: 14px 20px; margin: 0; font-size: 14px; line-height: 1.8; }
    dt { color: var(--text-muted); }
    dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
    dd small { display: block; color: var(--text-muted); font-size: 13px; }
    ul { margin: 0; padding-left: 20px; }
    .path { font: 13px/1.7 var(--font-mono); }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 8px; }
    .files { list-style: none; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .files li { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
    .answer { max-height: 46vh; overflow: auto; line-height: 1.8; overflow-wrap: anywhere; }
    .live { height: 46vh; display: flex; }
    .error { margin: 0; color: var(--danger); line-height: 1.8; }
    .text { margin: 0; max-height: 38vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.8; }
    .foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 12px; padding: 12px 0 4px; width: min(900px, 100%); }
    .why { align-self: center; color: var(--text-muted); font-size: 13px; }
    .foot p.quiet { display: block; max-width: 420px; margin: 0 auto 0 0; line-height: 1.7; }
    .foot .quiet { margin-right: auto; display: flex; flex-wrap: wrap; gap: 12px; }
  `;
  readonly #kind = this.state<FirstRunKind | ''>('');
  readonly #goal = this.state('');
  readonly #request = this.state('');
  readonly #reply = this.state('');
  readonly #error = this.state('');
  readonly #busy = this.state(false);
  /** できたもの。value が null なら読めなかった */
  readonly #result = this.state<{ key: string; value: FirstRunResult | null } | null>(null);
  /** 画面の中に出している文章のファイル。text が null なら読めなかった */
  readonly #text = this.state<{ key: string; path: string; text: string | null } | null>(null);
  /** 目的も依頼も変わったので、どちらで進めるか聞いている */
  readonly #asking = this.state(false);
  /** 入力欄に写したときの手順。手順が変わったときだけ写し直す（書いている途中に、保存の返事で上書きしない） */
  #loaded = '';
  /** 書きかけの文を入れた会話と依頼。新しい返事・失敗のたびに入れ直す */
  #replyFor = '';
  /** 前に出していた段。変わったら見出しへ移る */
  #shown: FirstRunStage | null | undefined;
  #keeping: ReturnType<typeof setTimeout> | undefined;
  #loadingFiles = '';
  /** 次に描き終わったら、位置を移す所（その場で聞いたとき・中身を出したとき） */
  #focusNext = '';
  /** 直前の失敗が、作業する場所のせいか */
  #badPlace = false;

  protected defaults(): FirstRunModel {
    return { state: null, store: null, pickFolder: async () => null, pickFiles: async () => [], copyText: async () => false };
  }
  protected override connected(): void {
    super.connected();
    // 画面を離れるとき・窓を閉じるときは、待たずに残す
    const leave = () => void this.#keepNow();
    window.addEventListener('pagehide', leave);
    this.root.addEventListener('focusout', leave);
    this.addCleanup(() => {
      window.removeEventListener('pagehide', leave);
      leave();
    });
  }
  get #run(): FirstRun | null {
    return this.model.state?.firstRun ?? null;
  }
  get #stage(): FirstRunStage | null {
    return this.model.state ? stageOf(this.model.state) : null;
  }
  /** 起動した直後で、AI が使えるかをまだ確かめている */
  get #checkingAi(): boolean {
    return nextAiStep(this.model.state!.ais).kind === 'checking';
  }
  get #thread(): Thread | undefined {
    return this.model.store?.thread(this.#run?.threadId);
  }

  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.loaded && state.firstRun ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override heading(): string | null {
    if (this.phase() !== 'ready') return null;
    const stage = this.#stage;
    if (!stage) return this.t(this.#listed && this.#made.length === 0 ? 'first.done.endTitle' : 'first.done.title');
    if (stage === 'review' && this.#listed && !this.#fresh) {
      if (this.#handed) return this.t('first.review.handedTitle');
      if (deniedLast(this.model.state!)) return this.t(this.#made.length > 0 ? 'first.review.keptTitle' : 'first.review.deniedTitle');
      return this.t('first.review.answerTitle');
    }
    return this.t(`first.${stage}.title`);
  }
  /** 許可を待っているあいだだけ、上に次の1手を出す（ほかの段は下の主ボタンが次の1手） */
  protected override nextStep(): NextStep | null {
    const approval = this.#stage === 'running' && this.model.state?.approvals.find((a) => a.threadId === this.#run?.threadId);
    return approval ? { text: this.t('first.running.waiting'), action: this.t('thread.review'), run: () => this.emit('app-review', approval.id) } : null;
  }

  protected override updated(): void {
    const { store, state } = this.model;
    const run = this.#run;
    if (!store || !state?.loaded || !run) return;
    this.#take(run);
    // 作業中と成果の確認では、その会話を選んでおく（会話の記録と許可が届くように）
    if (run.projectId && run.threadId && this.#thread && state.selection?.threadId !== run.threadId) void store.run(() => store.select(run.projectId!, run.threadId!));
    const stage = this.#stage;
    if (run.threadId && (stage === 'review' || stage === 'retry' || run.step === 'done')) this.#loadFiles(run.threadId);
    if (stage === 'review' || stage === 'retry') this.#prefill(run, stage);
    this.#follow(stage);
    const target = this.#focusNext && this.root.querySelector<HTMLElement>(this.#focusNext);
    if (target) {
      this.#focusNext = '';
      target.tabIndex = -1;
      this.#reveal(target);
      target.focus({ preventScroll: true });
    }
  }
  /**
   * 段が変わると下のボタンが入れ替わり、キーボードの位置が失われる。見出しへ移して、読み上げにも変わったことを伝える。
   * ほかの場所を使っているあいだ（入力欄・許可の窓・ほかのボタン）は奪わない
   */
  #follow(stage: FirstRunStage | null): void {
    const before = this.#shown;
    this.#shown = stage;
    if (before === undefined || before === stage || this.root.activeElement) return;
    const elsewhere = document.activeElement?.shadowRoot?.activeElement;
    if (elsewhere && elsewhere !== this) return;
    const title = this.root.querySelector<HTMLElement>('h1');
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  /** 記録の内容を入力欄に写す。自分で書いている途中のものは上書きしない */
  #take(run: FirstRun): void {
    if (run.step === this.#loaded) return;
    this.#loaded = run.step;
    this.#kind.value = run.kind ?? '';
    this.#goal.value = run.goal;
    this.#request.value = run.request;
  }
  #loadFiles(threadId: string): void {
    const { store } = this.model;
    // 直しを頼むたびに読み直す
    const key = this.#filesKey(threadId);
    if (this.#loadingFiles === key) return;
    this.#loadingFiles = key;
    void store!.firstRunResult().then(
      (value) => {
        if (this.#loadingFiles !== key) return;
        this.#result.value = { key, value };
        // 直しを別の名前で保存することがある。最後に変わった文章を見せる（files は新しい順）
        const first = value.files.find((f) => TEXT_FILE.test(f.path));
        if (first) this.#showText(threadId, first.path);
        else this.#text.value = null;
      },
      () => (this.#result.value = { key, value: null }),
    );
  }
  #filesKey(threadId: string): string {
    return `${threadId}:${this.model.state!.events.findLast((e) => e.kind === 'status' && e.payload.status !== 'running' && e.payload.status !== 'awaiting_approval')?.seq ?? 0}`;
  }
  #showText(threadId: string, path: string): void {
    const key = this.#loadingFiles;
    const put = (text: string | null) => {
      if (key === this.#loadingFiles) this.#text.value = { key, path, text };
    };
    void this.model.store!.readText(threadId, path).then(put, () => put(null));
  }
  /** 書きかけの文を戻す。止まったときは、書きかけが無ければ前の依頼を入れておく */
  #prefill(run: FirstRun, stage: 'review' | 'retry'): void {
    const { events } = this.model.state!;
    const asked = events.findLast((e) => e.kind === 'user_message');
    const mine = asked?.kind === 'user_message' && asked.threadId === run.threadId ? asked : null;
    // 引き継いだばかりの会話には、まだ依頼が無い
    if (!mine && !run.continued) return;
    const key = `${stage}:${run.threadId}:${mine?.seq ?? 0}`;
    if (this.#replyFor === key) return;
    this.#replyFor = key;
    this.#reply.value = run.reply || (stage === 'retry' && mine ? mine.payload.text : '');
  }
  /** できたファイルの一覧を読み終えたか（失敗も含む）。読む前に「ファイルなし」と見せない */
  get #listed(): boolean {
    const id = this.#run?.threadId;
    return id !== null && id !== undefined && this.#result.value?.key === this.#filesKey(id);
  }
  get #made(): FirstRunResult['files'] {
    return this.#listed ? (this.#result.value?.value?.files ?? []) : [];
  }
  /** 最後の依頼で、できたものが変わったか。変わっていなければ、AI の返事のほうを先に見せる */
  get #fresh(): boolean {
    const { latest = [] } = this.#result.value?.value ?? {};
    return this.#made.some((f) => latest.includes(f.path));
  }
  /** 別の AI に引き継いだだけで、まだ頼んでいない */
  get #handed(): boolean {
    return this.#run?.continued === true && !this.model.state!.events.some((e) => e.kind === 'user_message' && e.threadId === this.#run!.threadId);
  }
  /** AI の質問に答えているあいだや断ったあとは、まだ「作ってもらう」の段 */
  #stepOf(stage: FirstRunStage): number {
    return stage === 'review' && this.#listed && this.#made.length === 0 ? STEP_OF.running : STEP_OF[stage];
  }

  protected renderReady(): Child {
    const stage = this.#stage;
    const steps = stage && h(Steps, { key: 'steps', model: { label: this.t('first.steps'), items: STEPS.map((id) => this.t(`first.step.${id}`)), current: this.#stepOf(stage) } });
    const [body, foot] = !stage
      ? this.#renderDone()
      : stage === 'purpose'
        ? this.#renderPurpose()
        : stage === 'request'
          ? this.#renderRequest(this.#run!)
          : stage === 'running'
            ? this.#renderRunning()
            : stage === 'review'
              ? this.#renderReview()
              : this.#renderRetry();
    return [
      h('div', { key: `body-${stage}`, class: 'body' }, steps, body),
      // 押したボタンのすぐ上に出す（本文の中では、スクロールしないと見えない）
      this.#error.value &&
        h(
          'div',
          { key: 'error', class: 'row' },
          h('p', { class: 'error', attrs: { role: 'alert' } }, this.#error.value),
          stage === 'request' && !this.#run!.projectId && this.#badPlace && this.#button('first.request.changePlace', () => void this.#pickPlace(), { look: 'chip' }),
        ),
      h('div', { key: `foot-${stage}`, class: 'foot' }, foot),
    ];
  }

  #button(id: string, run: () => void, model: Partial<ButtonModel> = {}): Child {
    return h(Button, { key: id, model: { label: this.t(id), ...model }, on: { 'ui-activate': run } });
  }
  #box(id: string, value: string, change: (text: string) => void, send: () => void, placeholder = '', maxLength: number = FIRST_RUN_LIMITS.request): Child {
    return h(
      'section',
      { key: `box-${id}`, class: id === 'first.review.box' ? 'reply-box' : '' },
      h('b', { class: 'label', attrs: { 'aria-hidden': 'true' } }, this.t(id)),
      h('div', { class: 'box' }, h(TextField, { key: 'field', model: { label: this.t(id), value, multiline: true, maxLength, placeholder }, on: { 'ui-change': (e) => change(String(e.detail)), 'ui-activate': send } })),
    );
  }
  #lead(id: string): Child {
    return h('p', { key: 'lead', class: 'lead' }, this.t(id));
  }

  // ── やりたいこと
  #renderPurpose(): [Child, Child] {
    const kind = this.#kind.value;
    const theme = kind ? themeOf(kind) : null;
    const { state } = this.model;
    const noAi = nextAiStep(state!.ais).kind !== 'start' && !this.#checkingAi;
    return [
      [
        this.#lead('first.purpose.lead'),
        h(Choice, {
          key: 'kinds',
          model: { label: this.t('first.purpose.kinds'), look: 'cards', value: kind, options: FIRST_RUN_THEMES.map((x) => ({ value: x.id, label: x.label, detail: x.detail })) },
          on: {
            'ui-change': (e) => {
              this.#kind.value = e.detail as FirstRunKind;
              this.#asking.value = false;
              this.#keep();
            },
          },
        }),
        theme?.sample
          ? this.#lead('first.purpose.sample')
          : this.#box('first.purpose.goal', this.#goal.value, (text) => ((this.#goal.value = text), (this.#asking.value = false), this.#keep()), () => void this.#toRequest(), theme?.placeholder ?? themeOf('free').placeholder, FIRST_RUN_LIMITS.goal),
        noAi && h('p', { key: 'no-ai', class: 'lead' }, this.t('first.purpose.noAi')),
      ],
      // 押したボタンのあった所で聞く（本文に出すと、小さい窓では下に隠れる）
      this.#asking.value ? [
        h('p', { key: 'asking', class: 'quiet asking', attrs: { role: 'alert' } }, showInvisible(this.t('first.purpose.changed', { 前: clip(this.#run!.draft?.goal ?? ''), 今: clip(this.#goal.value) }))),
        this.#button('first.purpose.useOld', () => void this.#toRequest('keep')),
        this.#button('first.purpose.useNew', () => void this.#toRequest('new'), { look: 'primary', busy: this.#busy.value }),
      ] : [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button('first.later', () => void this.#skip()), this.#button('first.existing', () => void this.#toExisting())),
        // 押せない理由を、押す場所の横に出す
        !theme && this.#goal.value.trim() !== '' && h('span', { key: 'why', class: 'why' }, this.t('first.purpose.pickOne')),
        this.#button('first.next', () => void this.#toRequest(), { look: 'primary', busy: this.#busy.value, disabled: !theme || (!theme.sample && !this.#goal.value.trim()) }),
      ],
    ];
  }
  /** 目的から依頼の下書きを作って、確認へ */
  async #toRequest(chosen?: 'new' | 'keep'): Promise<void> {
    const before = this.#run!;
    if (chosen === 'keep' && before.draft) {
      // 前の依頼に戻すなら、やりたいこと（フォルダの名前になる）も一緒に戻す
      this.#kind.value = before.draft.kind;
      this.#goal.value = before.draft.goal;
    }
    const kind = this.#kind.value;
    if (!kind) return;
    const sample = themeOf(kind).sample !== undefined;
    const goal = sample ? '' : this.#goal.value.trim();
    if (!goal && !sample) return;
    const plan = chosen ?? draftPlan(before, kind, goal);
    // 目的も依頼も変わっている。黙って古い依頼を送ったり、直した文を消したりしない
    if (plan === 'ask') {
      this.#asking.value = true;
      this.#focusNext = '.asking';
      return;
    }
    const request = plan === 'keep' ? before.request : buildRequest(kind, goal, before.materials.length > 0);
    await this.#during(async () => {
      this.#cancelKeep();
      await this.model.store!.saveFirstRun({ kind, goal, request, step: 'request' });
      this.#asking.value = false;
    });
  }
  // ── 依頼の確認
  #renderRequest(run: FirstRun): [Child, Child] {
    const { state, store } = this.model;
    const theme = themeOf(run.kind!);
    const usable = state!.ais.filter((a) => a.usable);
    // 用意まで済んだ（送る前に閉じた・会話を消した）ときは、その場所で続ける
    const made = run.projectId ? state!.projects.find((p) => p.id === run.projectId)?.folderPath : undefined;
    const row = (id: string, ...value: Child[]) => [h('dt', null, this.t(id)), h('dd', null, ...value)];
    const note = (id: string) => h('small', null, this.t(id));
    return [
      [
        this.#lead(usable.length > 0 || this.#checkingAi ? 'first.request.lead' : 'first.request.leadNoAi'),
        // 送る文がいちばん大事なので、先に見せる
        this.#box('first.request.text', this.#request.value, (text) => ((this.#request.value = text), this.#keep()), () => {}),
        h(
          'section',
          { key: 'facts', class: 'card' },
          h(
            'dl',
            null,
            row('first.request.makes', theme.makes),
            row('first.request.asks', theme.asks.length > 0 ? h('ul', null, theme.asks.map((a) => h('li', { key: a }, a))) : this.t('first.request.noAsks')),
            row(
              'first.request.place',
              h('span', { class: 'path' }, showInvisible(made ?? run.place?.path ?? '')),
              note(made ? 'first.request.placeMade' : 'first.request.placeNote'),
              !made &&
                h(
                  'div',
                  { class: 'row' },
                  this.#button('first.request.changePlace', () => void this.#pickPlace(), { look: 'chip' }),
                  run.place?.chosen && this.#button('first.request.defaultPlace', () => void this.#save({ parent: '' }), { look: 'chip' }),
                ),
            ),
            !theme.sample &&
              !made &&
              row(
                'first.request.materials',
                run.materials.length > 0 && h('ul', null, run.materials.map((m) => h('li', { key: m }, showInvisible(m.split(/[\\/]/).at(-1)!)))),
                note('first.request.materialsNote'),
                h(
                  'div',
                  { class: 'row' },
                  this.#button('first.request.addMaterials', () => void this.#pickMaterials(run), { look: 'chip' }),
                  run.materials.length > 0 && this.#button('first.request.removeMaterials', () => void this.#setMaterials([]), { look: 'chip' }),
                ),
              ),
            row('first.request.ai', usable.length > 0 ? store!.aiName((usable.find((a) => a.provider === 'claude_code') ?? usable[0])!.provider) : this.t(this.#checkingAi ? 'first.request.checkingAi' : 'first.request.noAi'), note(usable.length > 0 ? 'first.request.aiNote' : 'ai.costNote')),
            row('first.request.approval', this.t('first.request.approvalNote')),
          ),
        ),
      ],
      [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button('first.later', () => void this.#skip()), run.step === 'request' && this.#button('first.back', () => void this.#save({ step: 'purpose' }))),
        usable.length > 0 || this.#checkingAi
          ? this.#button('first.request.start', () => void this.#start(), { look: 'primary', busy: this.#busy.value, disabled: usable.length === 0 || !this.#request.value.trim() })
          : this.#button('first.request.connect', () => (this.#keepNow(), this.emit('app-connect')), { look: 'primary' }),
      ],
    ];
  }
  async #pickPlace(): Promise<void> {
    const parent = await this.model.pickFolder();
    if (parent) await this.#save({ parent });
  }
  async #pickMaterials(run: FirstRun): Promise<void> {
    const picked = await this.model.pickFiles();
    if (picked.length === 0) return;
    const all = [...new Set([...run.materials, ...picked])];
    if (all.length <= FIRST_RUN_LIMITS.materials) await this.#setMaterials(all);
    else this.#error.value = this.t('first.request.tooMany', { 件数: FIRST_RUN_LIMITS.materials });
  }
  async #setMaterials(materials: string[]): Promise<void> {
    const request = withMaterials(this.#request.value, materials.length > 0);
    if (await this.#save({ materials, request })) this.#request.value = request;
  }
  #start(): Promise<unknown> {
    this.#cancelKeep();
    return this.#during(async () => {
      const text = this.#request.value.trim();
      // 用意できなかったとき（場所・資料）の理由は、この画面に残す
      await this.model.store!.saveFirstRun({ request: text });
      await this.model.store!.startFirstRun(text);
    });
  }

  // ── 作業
  #renderRunning(): [Child, Child] {
    const { state, store } = this.model;
    const thread = this.#thread;
    return [
      [
        this.#lead('first.running.lead'),
        h('section', { key: 'live', class: 'card live' }, h(Conversation, { key: 'log', model: { items: toTimeline(state!.events), label: this.t('thread.log'), selectedKey: null, ai: store!.aiName(thread?.provider), aiName: (p) => store!.aiName(p), limit: state!.settings?.maxParallel ?? 3 } })),
      ],
      [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button('first.detail', () => this.emit('app-back'))),
        this.#button('first.running.stop', () => void this.#during(() => store!.stop(thread!.id)), { busy: this.#busy.value }),
      ],
    ];
  }

  // ── 成果の確認
  #renderReview(): [Child, Child] {
    const { state, store } = this.model;
    const thread = this.#thread!;
    const files = this.#made;
    const listed = this.#listed;
    const guarded = (listed && this.#result.value?.value?.guarded) || [];
    const fresh = this.#fresh;
    const denied = deniedLast(state!);
    const answer = lastAnswer(state!);
    const writing = this.#reply.value.trim() !== '';
    // 答えや直しを書いているか、いまの依頼で何もできていないうちは、送るほうが次の1手
    const sendFirst = writing || !fresh;
    const lead = !listed ? 'loading' : fresh ? 'lead' : this.#handed ? 'handedLead' : denied ? (files.length > 0 ? 'keptLead' : 'deniedLead') : files.length > 0 ? 'answerKeptLead' : 'answerLead';
    const reply = [
      h(
        'section',
        { key: 'answer', class: 'card' },
        h('h2', null, this.t('first.review.reply')),
        answer ? h('div', { class: 'answer md' }, renderMarkdown(parseMarkdown(answer))) : h('p', { class: 'lead' }, this.t('first.review.empty')),
        answer && h('div', { class: 'row' }, this.#button('first.review.copyReply', () => void this.#copy(answer))),
      ),
      this.#box('first.review.box', this.#reply.value, (text) => ((this.#reply.value = text), this.#keep()), () => void this.#send(), this.t('first.review.placeholder')),
    ];
    const made = [this.#textCard(), this.#filesCard(thread)];
    return [
      [
        this.#lead(`first.review.${lead}`),
        listed && this.#result.value!.value === null && h('p', { key: 'files-failed', class: 'error', attrs: { role: 'alert' } }, this.t('first.review.filesFailed'), ' ', this.#folderButton(thread.id)),
        guarded.length > 0 && h('p', { key: 'guarded', class: 'error', attrs: { role: 'alert' } }, showInvisible(this.t('first.review.guarded', { ファイル: guarded.join('、') }))),
        fresh ? [...made, ...reply] : [...reply, ...made],
      ],
      [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button('first.detail', () => this.emit('app-back')), this.#button('first.close', () => void this.#close())),
        listed && files.length === 0 && this.#result.value!.value?.finishable && this.#button('first.review.end', () => void this.#finish()),
        // 何も書いていないときは、押せないボタンを置かずに、書く所へ案内する（欄が画面の外にあることがある）
        writing
          ? this.#button('first.review.send', () => void this.#send(), { look: 'primary', busy: this.#busy.value })
          : this.#button(fresh ? 'first.review.ask' : 'first.review.write', () => this.#toBox(), { look: sendFirst ? 'primary' : 'plain' }),
        (!listed || files.length > 0) && this.#button('first.review.use', () => void this.#finish(), { look: sendFirst ? 'plain' : 'primary', busy: this.#busy.value, disabled: !listed }),
      ],
    ];
  }
  /** 本文の中だけを動かして見せる（scrollIntoView は、窓の枠ごと動かしてしまう） */
  #reveal(target: HTMLElement): void {
    const body = this.root.querySelector<HTMLElement>('.body');
    if (!body?.contains(target)) return;
    const [view, at] = [body.getBoundingClientRect(), target.getBoundingClientRect()];
    if (at.top < view.top || at.bottom > view.bottom) body.scrollTop += at.top - view.top - 40;
  }
  /** 返事を書く欄へ移る */
  #toBox(): void {
    const field = this.root.querySelector<HTMLElement>('.reply-box ui-text-field');
    if (!field) return;
    this.#reveal(field);
    field.shadowRoot?.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true });
  }
  /** できた文章。画面の中で読めて、コピーできる */
  #textCard(): Child {
    const shown = this.#listed && this.#text.value?.key === this.#result.value?.key ? this.#text.value : null;
    return (
      shown &&
      h(
        'section',
        { key: 'text', class: 'card shown' },
        h('h2', null, showInvisible(this.t('first.review.text', { ファイル: shown.path }))),
        shown.text === null ? h('p', { class: 'lead' }, this.t('first.review.unread')) : h('p', { class: 'text', attrs: { tabindex: 0 } }, shown.text),
        shown.text && h('div', { class: 'row' }, this.#button('first.review.copy', () => void this.#copy(shown.text!))),
      )
    );
  }
  #filesCard(thread: Thread): Child {
    const files = this.#made;
    return (
      files.length > 0 &&
      h(
        'section',
        { key: 'files', class: 'card' },
        h('h2', null, this.t('first.review.files')),
        h(
          'ul',
          { class: 'files' },
          files.slice(0, FILES_MAX).map((f) => h('li', { key: f.path }, h('span', { class: 'path' }, showInvisible(f.path)), this.#openButton(thread, f.path))),
        ),
        files.length > FILES_MAX && h('p', { class: 'lead' }, this.t('first.review.more', { 件数: files.length - FILES_MAX })),
        files.some((f) => PAGE.test(f.path)) && h('p', { class: 'lead' }, this.t('first.review.previewNote')),
        h('p', { class: 'lead path' }, showInvisible(this.t('first.review.where', { 場所: thread.workPath }))),
        h('div', { class: 'row' }, this.#folderButton(thread.id)),
      )
    );
  }
  #openButton(thread: Thread, path: string): Child {
    const { store } = this.model;
    const page = PAGE.test(path);
    const name = showInvisible(path.split('/').at(-1)!);
    // 文章はこの画面で見せる（.md などを開けるアプリが無い PC でも確かめられる）
    if (TEXT_FILE.test(path) && this.#text.value?.path !== path) return h(Button, { model: { label: this.t('first.review.show', { ファイル: name }), look: 'chip' }, on: { 'ui-activate': () => ((this.#focusNext = '.shown h2'), this.#showText(thread.id, path)) } });
    const run = () => void store!.run(() => (page ? store!.previewFile(thread.id, path) : store!.openFile(thread.id, path)));
    return h(Button, { model: { label: this.t(page ? 'first.review.preview' : 'first.review.open', { ファイル: name }), look: 'chip' }, on: { 'ui-activate': run } });
  }
  #folderButton(threadId: string): Child {
    return this.#button('first.review.folder', () => void this.model.store!.run(() => this.model.store!.openFolder(threadId)), { look: 'chip' });
  }
  async #copy(text: string): Promise<void> {
    const copied = await this.model.copyText(text).catch(() => false);
    this.model.store!.notify(this.t(copied ? 'first.review.copied' : 'first.review.copyFailed'));
  }
  #send(): Promise<unknown> {
    const text = this.#reply.value.trim();
    if (!text) return Promise.resolve();
    return this.#during(async () => {
      this.#cancelKeep();
      // 控えを先に空にする。送ったあとに空にすると、すぐ返事が来たとき、次に書き始めた文を消してしまう。欄は次の段で入れ直す
      await this.model.store!.saveFirstRun({ reply: '' });
      try {
        await this.model.store!.send(text);
      } catch (error) {
        this.#keep();
        throw error;
      }
    });
  }
  #finish(): Promise<unknown> {
    return this.#during(() => this.model.store!.finishFirstRun());
  }

  /** 案内だけを閉じる。会話は残る */
  async #close(): Promise<void> {
    this.#cancelKeep();
    if (!(await this.#during(() => this.model.store!.skipFirstRun()))) return;
    this.model.store!.notify(this.t('first.closed'));
    this.emit('app-back');
  }
  /** 止まった AI の代わりに、つながっている別の AI で続ける。要点は引き継ぎ、送るのは画面に出ている依頼 */
  async #switchTo(provider: ProviderId): Promise<void> {
    const text = this.#reply.value.trim();
    // 引き継ぎと送るのを分ける。送るほうだけ失敗しても、書いた文が残り、引き継ぎをやり直さない
    const handed = await this.#during(async () => {
      this.#cancelKeep();
      await this.model.store!.saveFirstRun({ reply: text });
      await this.model.store!.handoff(this.#thread!.id, provider);
    });
    if (!handed) return;
    this.#reply.value = text;
    await this.#send();
  }

  // ── 失敗・中断
  #renderRetry(): [Child, Child] {
    const { state, store } = this.model;
    const thread = this.#thread!;
    const last = toTimeline(state!.events).findLast((i) => i.type === 'error' || i.type === 'stopped');
    const ai = store!.aiName(thread.provider);
    const failed = thread.status === 'failed' && last?.type === 'error' ? last : null;
    const code: ErrorCode = failed && Object.hasOwn(ERRORS, failed.code) ? (failed.code as ErrorCode) : 'ERR-900';
    const reason = failed ? errorText(new AppError(code), { 'AI 名': ai, ...failed.params }) : last?.type === 'stopped' ? this.t(last.byUser ? 'thread.stoppedByUser' : 'thread.stoppedByRestart') : '';
    const usable = state!.ais.some((a) => a.provider === thread.provider && a.usable);
    const fixAi = !usable || (failed !== null && AI_CODES.has(failed.code));
    const other = state!.ais.find((a) => a.provider !== thread.provider && a.usable);
    // 前の依頼では一度できあがっている
    const useful = this.#listed && this.#result.value!.value?.finishable === true;
    return [
      [
        reason && h('p', { key: 'reason', class: failed ? 'error' : 'lead', attrs: { role: 'status' } }, reason),
        this.#lead('first.retry.lead'),
        this.#box('first.retry.box', this.#reply.value, (text) => ((this.#reply.value = text), this.#keep()), () => {}),
        this.#textCard(),
        this.#filesCard(thread),
      ],
      [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button('first.detail', () => this.emit('app-back')), this.#button('first.close', () => void this.#close()), useful && this.#button('first.review.useSoFar', () => void this.#finish())),
        fixAi && this.#button('first.retry.connect', () => (this.#keepNow(), this.emit('app-connect')), { look: usable || other ? 'plain' : 'primary' }),
        other && h(Button, { key: 'other', model: { label: this.t('first.retry.other', { 'AI 名': other.label }), look: usable ? 'plain' : 'primary', busy: this.#busy.value, disabled: !this.#reply.value.trim() }, on: { 'ui-activate': () => void this.#switchTo(other.provider) } }),
        this.#button('first.retry.again', () => void this.#send(), { look: usable ? 'primary' : 'plain', busy: this.#busy.value, disabled: !usable || !this.#reply.value.trim() }),
      ],
    ];
  }

  // ── 終わり。次の提案は1つだけ（ほかのサービスは任意の案内）
  #renderDone(): [Child, Child] {
    const { state, store } = this.model;
    const id = this.#run!.threadId;
    const files = this.#made.length > 0;
    const others = state!.launch.services.filter((s) => !shownModes(state!).includes(s));
    return [
      [
        this.#lead(files ? 'first.done.lead' : 'first.done.noFiles'),
        this.#textCard(),
        id && h('div', { key: 'folder', class: 'row' }, this.#folderButton(id)),
        // 開いていて、まだ出していないサービスだけを、任意のものとして1度だけ知らせる
        others.length > 0 && h('p', { key: 'services', class: 'lead' }, this.t('first.done.services', { 案内: others.map((s) => this.t(`first.done.service.${s}`)).join('、') })),
      ],
      [
        h('div', { key: 'quiet', class: 'quiet' }, this.#button(files ? 'first.done.close' : 'first.done.closeNoFiles', () => this.emit('app-back')), id && this.#button('first.done.reuse', () => void this.#reuse(id))),
        this.#button('first.done.next', () => void this.#during(() => store!.restartFirstRun()), { look: 'primary', busy: this.#busy.value }),
      ],
    ];
  }

  /** 同じ仕事を、条件を変えて頼む（D-70②）。新しい会話の欄に入れて、会話の画面へ */
  async #reuse(threadId: string): Promise<void> {
    if (await this.#during(() => this.model.store!.reuseRequest(threadId))) this.emit('app-back');
  }

  // ── 共通
  async #skip(): Promise<void> {
    this.#cancelKeep();
    if (await this.#during(() => this.model.store!.skipFirstRun())) this.emit('app-back');
  }
  async #toExisting(): Promise<void> {
    await this.#keepNow();
    this.emit('app-new-project');
  }
  #save(change: Parameters<AppStore['saveFirstRun']>[0]): Promise<boolean> {
    return this.#during(async () => {
      await this.#keepNow();
      await this.model.store!.saveFirstRun(change);
    });
  }
  /** 書きかけを、少し待ってから残す */
  #keep(): void {
    clearTimeout(this.#keeping);
    this.#keeping = setTimeout(() => void this.#keepNow(), KEEP_MS);
  }
  #cancelKeep(): void {
    clearTimeout(this.#keeping);
    this.#keeping = undefined;
  }
  async #keepNow(): Promise<void> {
    if (this.#keeping === undefined) return;
    this.#cancelKeep();
    const stage = this.#stage;
    const change = stage === 'purpose' ? { goal: this.#goal.value, ...(this.#kind.value && { kind: this.#kind.value }) } : stage === 'request' ? { request: this.#request.value } : stage === 'review' || stage === 'retry' ? { reply: this.#reply.value } : null;
    // 残せなくても書いている途中なので止めない。次に進むときにもう一度残す
    if (change) await this.model.store!.saveFirstRun(change).catch(() => {});
  }
  /** 失敗はこの画面に残す（知らせは数秒で消えるため）。Git の信頼の確認は共通の入口に任せる */
  async #during(work: () => Promise<unknown>): Promise<boolean> {
    if (this.#busy.value) return false;
    this.#busy.value = true;
    this.#error.value = '';
    this.#badPlace = false;
    let failed = false;
    try {
      const done = await this.model.store!.run(async () => {
        failed = false;
        try {
          await work();
        } catch (error) {
          const failure = AppError.from(error);
          if (failure.code === 'ERR-133') throw error;
          // ここに出すので、上の知らせには重ねて出さない
          this.#error.value = errorText(error);
          this.#badPlace = failure.code === 'ERR-117';
          failed = true;
        }
      });
      return done && !failed;
    } finally {
      this.#busy.value = false;
    }
  }
}
define(FirstRunScreen);
