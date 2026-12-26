/** SC-16 2つの AI で比べる。数字3つと違いを並べ、終わった方を「採る」。採ったあとは元に戻せる（FR-45）。 */
import type { CompareDifference, CompareRun, CompareSide } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { Menu } from '#ui-kit/menu';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import type { AppState, AppStore } from './app-store.ts';
import { VOICE_CSS, voiceView } from './parts/voice-line.ts';
import { daySeed, voiceLine } from './voice.ts';

interface CompareModel {
  state: AppState | null;
  store: AppStore | null;
}

declare global {
  interface UiEvents {
    'app-open-thread': string;
  }
}

export class CompareScreen extends UiScreen<CompareModel> {
  static readonly tag = 'app-compare-screen';
  protected override readonly nextStepInline = true;
  static override readonly css = VOICE_CSS + `
    .page { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 14px; min-height: 0; overflow: auto; padding-bottom: 8px; }
    h1 { margin: 0; font-size: 26px; text-align: center; }
    .prompt { margin: 0; max-width: 900px; text-align: center; white-space: pre-wrap; }
    .prompt small { margin-right: 6px; color: var(--text-muted); font-size: 13px; }
    .page > .next { width: min(560px, 100%); }
    .note { margin: 0; font-size: 13px; color: var(--text-muted); text-align: center; }
    .alert { display: flex; align-items: center; gap: 16px; margin: 0; padding: 12px 16px; border: 1px solid var(--danger, var(--accent)); border-radius: 16px; }
    .alert span { flex: 1; }
    /* 左右の門と、真ん中のちがい。1024px でも3列を保つ */
    .stage { display: grid; grid-template-columns: minmax(0, 1fr) clamp(210px, 22vw, 300px) minmax(0, 1fr); gap: clamp(12px, 2vw, 28px); width: 100%; align-items: stretch; }
    .side {
      display: flex; flex-direction: column; align-items: stretch; gap: 14px; min-width: 0;
      padding: 48px clamp(16px, 2.4vw, 30px) 26px; text-align: center;
      border: 1px solid var(--border-strong); border-radius: 50% 50% 24px 24px / 150px 150px 24px 24px;
      background: color-mix(in srgb, var(--panel) 88%, transparent);
      transition: opacity 240ms ease, transform 240ms ease;
    }
    .side.adopted { border-color: var(--accent); box-shadow: 0 0 48px -12px var(--accent); }
    .side.dropped { opacity: 0.45; }
    .side h2 { margin: 0; font-size: clamp(22px, 2.4vw, 30px); }
    .side .status { color: var(--text-muted); font-size: 13px; }
    .numbers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 0; }
    .numbers div { display: flex; flex-direction: column-reverse; gap: 4px; padding: 12px 6px; border-radius: 14px; background: var(--panel-raised); }
    .numbers dt { font-size: 12px; color: var(--text-muted); }
    .numbers dd { margin: 0; font-size: 22px; font-family: var(--font-mono, monospace); font-variant-numeric: tabular-nums; }
    .numbers .plus { color: var(--added); }
    .numbers .minus { color: var(--removed); }
    .done { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; text-align: left; font-size: 14px; }
    .done li::before { content: '✓'; margin-right: 8px; color: var(--accent); }
    .links { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }
    .take { margin-top: auto; display: grid; }
    .middle { position: relative; display: flex; flex-direction: column; align-items: stretch; gap: 10px; padding-top: 24px; }
    .middle::before { content: ''; position: absolute; inset: 0 50%; width: 1px; background: linear-gradient(transparent, var(--accent), transparent); opacity: 0.6; }
    .middle > * { position: relative; }
    .count { align-self: center; padding: 4px 14px; font-size: 13px; font-weight: 700; color: var(--accent-text); background: var(--accent); border-radius: 999px; }
    .diff { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .diff li { padding: 8px 12px; font-size: 13px; border: 1px solid var(--border-strong); border-radius: 14px; background: var(--panel); }
    .diff b { display: block; margin-bottom: 4px; font-weight: 400; color: var(--text-muted); text-align: center; overflow-wrap: anywhere; }
    .diff span { display: flex; justify-content: space-between; gap: 8px; }
    .diff span em { font-style: normal; font-weight: 700; }
    .summary { margin: 0; padding: 12px 14px; border-radius: 14px; background: var(--panel); font-size: 13px; white-space: pre-wrap; }
    .middle .tools { margin-top: auto; display: flex; flex-direction: column; gap: 8px; align-items: stretch; }
    .tools ui-menu, .tools ui-button, .take ui-button { display: block; }
    .tools ui-button::part(control), .take ui-button::part(control) { width: 100%; }
    .same { align-self: center; color: var(--text-muted); font-size: 13px; }
    .tools ui-menu::part(control) { width: 100%; min-height: 44px; font-size: 14px; }
  `;

  protected defaults(): CompareModel {
    return { state: null, store: null };
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.compare ? 'ready' : 'empty';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : this.t('compare.none');
  }
  protected override crumb(): Crumb {
    return { back: this.t('compare.back'), path: [], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    const { state, store } = this.model;
    const view = state?.compare;
    const run = view?.run;
    if (!store || !run) return null;
    if (run.status === 'adopted' && run.mode === 'write') {
      const side = run.sides.find((s) => s.threadId === run.adoptedThreadId);
      const project = state?.projects.find((p) => p.id === run.projectId);
      return {
        label: this.t('compare.adopted'),
        text: this.t('MSG-I-012', { 'AI 名': store.aiName(side?.provider), プロジェクト名: project?.name ?? '' }),
        action: this.t('compare.revert'),
        run: () => void store.run(() => store.revertCompare()),
      };
    }
    if (run.status === 'ready' && run.mode === 'write') return { text: this.t('compare.pick'), action: '', run: () => {} };
    return null;
  }

  protected renderReady(): Child {
    const { state, store } = this.model;
    const view = state?.compare;
    if (!state || !store || !view) return null;
    const run = view.run;
    return h(
      'div',
      { key: 'page', class: 'page' },
      h('h1', null, this.t('compare.title')),
      h('p', { class: 'prompt', attrs: { 'aria-label': this.t('compare.prompt') } }, h('small', null, `${this.t('compare.prompt')}：`), view.prompt),
      state.settings && voiceView(voiceLine(state.settings, 'compare', daySeed())),
      this.renderNextStep(),
      view.notGit &&
        h(
          'p',
          { key: 'not-git', class: 'alert', attrs: { role: 'alert' } },
          h('span', null, this.t('MSG-E-018')),
          h(Button, { model: { label: this.t('compare.readOnly'), look: 'primary' }, on: { 'ui-activate': () => void store.run(() => store.startCompare(view.prompt, 'read_only')) } }),
        ),
      view.reverted && h('p', { key: 'reverted', class: 'note', attrs: { role: 'status' } }, this.t('compare.reverted')),
      !run && h('p', { key: 'quota', class: 'note', attrs: { role: 'note' } }, this.t('MSG-W-007')),
      run &&
        h(
          'div',
          { key: 'stage', class: 'stage' },
          run.sides[0] && this.#side(run.sides[0], 0, run, store),
          this.#middle(run, view.summarizing === true, store),
          run.sides[1] && this.#side(run.sides[1], 1, run, store),
        ),
    );
  }

  /** 真ん中の列：ちがい（4つまで）・合わせる・まとめ・利用枠の注意 */
  #middle(run: CompareRun, summarizing: boolean, store: AppStore): Child {
    const total = run.differences.length + run.more;
    const ready = run.status === 'ready';
    const otherRunning = run.sides.some((s) => s.status === 'running');
    return h(
      'section',
      { key: 'middle', class: 'middle', attrs: { 'aria-label': this.t('compare.differences') } },
      total > 0 && h('span', { key: 'count', class: 'count' }, this.t('compare.count', { 件数: total })),
      run.differences.length > 0 && this.#differences(run.differences, run.more, run.sides, store),
      total === 0 && ready && h('span', { key: 'same', class: 'same' }, this.t('compare.same')),
      h(
        'div',
        { key: 'tools', class: 'tools' },
        (ready || run.status === 'running') &&
          run.mode === 'write' &&
          h(Menu, {
            key: 'merge',
            model: {
              label: this.t('compare.merge'),
              align: 'center',
              items: run.sides.map((s) => ({
                id: s.threadId,
                label: this.t('compare.mergeBase', { 'AI 名': store.aiName(s.provider) }),
                // 合わせるのも、その AI が終わってから。選んだ方を手元に入れ、その会話へ移る（EV-05）
                disabled: s.status !== 'completed' || otherRunning,
              })),
            },
            on: {
              'ui-select': (e) =>
                void store.run(async () => {
                  await store.mergeCompare(e.detail);
                  this.emit('app-open-thread', e.detail);
                }),
            },
          }),
        this.#summary(run.summary, ready && !run.summary, summarizing, store),
        h('p', { key: 'quota', class: 'note', attrs: { role: 'note' } }, this.t('MSG-W-007')),
      ),
    );
  }

  /** 中身の違いのまとめ。AI に頼むのは本人が押したときだけ（R-13） */
  #summary(summary: string | null, can: boolean, busy: boolean, store: AppStore): Child {
    if (summary) return h('p', { key: 'summary', class: 'summary', attrs: { 'aria-label': this.t('compare.summary') } }, summary);
    if (!can && !busy) return null;
    return h(
      'div',
      { key: 'summarize', class: 'summarize' },
      h(Button, {
        model: { label: this.t(busy ? 'compare.summarizing' : 'compare.summarize'), disabled: busy },
        on: { 'ui-activate': () => void store.run(() => store.summarizeCompare()) },
      }),
    );
  }

  #side(side: CompareSide, index: number, run: CompareRun, store: AppStore): Child {
    const name = store.aiName(side.provider);
    const approval = this.model.state?.approvals.find((a) => a.threadId === side.threadId);
    const otherRunning = run.sides.some((s) => s !== side && s.status === 'running');
    const open = run.status === 'running' || run.status === 'ready';
    const adopted = run.adoptedThreadId;
    const state = adopted === side.threadId ? 'side adopted' : adopted ? 'side dropped' : 'side';
    const finished = side.status === 'completed';
    // その AI が変えたファイル（ちがいの中から）
    const done = run.differences.flatMap((d) => {
      const s = d.sides[index];
      return s ? [this.t('compare.changedFile', { ファイル: d.path, 追加: s.added, 削除: s.removed })] : [];
    });
    return h(
      'section',
      { key: side.threadId, class: state, attrs: { 'aria-label': name } },
      h('h2', null, name),
      h('span', { class: 'status', attrs: { role: 'status' } }, adopted && adopted !== side.threadId ? this.t('compare.notAdopted') : this.#status(side, name)),
      h(
        'dl',
        { class: 'numbers' },
        this.#number(this.t('compare.files'), String(side.files), ''),
        this.#number(this.t('compare.added'), `+${side.added}`, 'plus'),
        this.#number(this.t('compare.removed'), `−${side.removed}`, 'minus'),
      ),
      done.length > 0 && h('ul', { key: 'done', class: 'done' }, done.map((text) => h('li', { key: text }, text))),
      h(
        'div',
        { key: 'links', class: 'links' },
        approval &&
          h(Button, { key: 'review', model: { label: this.t('today.action.approval'), look: 'primary' }, on: { 'ui-activate': () => this.emit('app-review', approval.id) } }),
        h(Button, { key: 'open', model: { label: this.t('compare.open'), look: 'chip' }, on: { 'ui-activate': () => this.emit('app-open-thread', side.threadId) } }),
      ),
      open &&
        h(
          'div',
          { key: 'take', class: 'take' },
          h(Button, {
            // 採るのは、その AI が終わってから。もう一方が許可を待っているだけなら採れる（止めるのは聞かない）
            model: {
              label: finished ? this.t('compare.adoptSide', { 'AI 名': name }) : this.t('compare.waiting', { 'AI 名': name }),
              look: approval ? 'plain' : 'primary',
              disabled: !finished || otherRunning,
            },
            on: { 'ui-activate': () => void store.run(() => store.adoptCompare(side.threadId)) },
          }),
        ),
    );
  }
  #status(side: CompareSide, name: string): string {
    if (side.status === 'running' || side.status === 'idle') return this.t('MSG-I-026', { 'AI 名': name });
    return this.t(`compare.status.${side.status}`);
  }
  #number(label: string, value: string, tone: string): Child {
    return h('div', null, h('dt', null, label), h('dd', { class: tone }, value));
  }
  #differences(items: readonly CompareDifference[], more: number, sides: readonly CompareSide[], store: AppStore): Child {
    const names = sides.map((s) => store.aiName(s.provider));
    const value = (s: CompareDifference['sides'][number]) => (s ? this.t('compare.diff.changed', { 追加: s.added, 削除: s.removed }) : this.t('compare.diff.none'));
    return h(
      'ul',
      { key: 'diff', class: 'diff', attrs: { 'aria-label': this.t('compare.differences') } },
      items.map((d) =>
        h(
          'li',
          { key: d.path, attrs: { 'aria-label': `${d.path}：${d.sides.map((s, i) => `${names[i]} ${value(s)}`).join('／')}` } },
          h('b', null, d.path),
          h('span', null, h('span', null, value(d.sides[0] ?? null)), h('em', null, value(d.sides[1] ?? null))),
        ),
      ),
      more > 0 && h('li', { key: 'more' }, this.t('compare.more', { 件数: more })),
    );
  }
}
define(CompareScreen);
