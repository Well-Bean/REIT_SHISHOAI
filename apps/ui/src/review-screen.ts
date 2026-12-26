/**
 * SC-17 先週のふりかえり（FR-47、2.4.14）。Phase 2（D-56）。
 * 数字は PC の中の会話の記録から数えたもの。文章のまとめは本人が押したときだけ自分の AI に頼む（API-REV-02）。
 * 「自分で手を入れたもの」は、本人が元に戻したか「自分で直した」と選んだ会話だけ（AIR-9、D-70⑤）。SODATEAI を開けていれば、1つずつ SC-08 で残せる（FR-48）。
 */
import type { WeeklyReview } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { phase2Shown, type AppState, type AppStore } from './app-store.ts';

interface ReviewModel {
  state: AppState | null;
  store: AppStore | null;
  /** 開く週（月曜、YYYY-MM-DD）。空なら先週 */
  weekStart: string;
}

/** 「自分で直した」の候補を最初に見せる数 */
const CANDIDATES = 3;

export class ReviewScreen extends UiScreen<ReviewModel> {
  static readonly tag = 'app-review-screen';
  static override readonly css = `
    .body { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 20px; align-items: start; min-height: 0; overflow: auto; }
    .panel { display: flex; flex-direction: column; gap: 12px; padding: 20px 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    h2 { margin: 0; font-size: 17px; }
    .numbers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 0; }
    .numbers div { display: flex; flex-direction: column-reverse; gap: 4px; }
    .numbers dt { color: var(--text-muted); font-size: 13px; }
    .numbers dd { margin: 0; font-size: 28px; font-weight: 700; }
    ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }
    li { display: flex; flex-direction: column; gap: 2px; padding: 10px 0; border-top: 1px solid var(--border); }
    li:first-child { border-top: 0; }
    li small, .note { color: var(--text-muted); line-height: 1.7; margin: 0; }
    li .row { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
    .sent { color: var(--accent); font-size: 13px; }
    .summary { margin: 0; white-space: pre-line; line-height: 1.8; }
    .error { margin: 0; color: var(--danger); }
  `;
  readonly #review = this.state<WeeklyReview | null>(null);
  readonly #failed = this.state(false);
  readonly #busy = this.state(false);
  readonly #error = this.state('');
  /** 候補を全部見せるか */
  readonly #more = this.state(false);
  #loading = '';

  protected defaults(): ReviewModel {
    return { state: null, store: null, weekStart: '' };
  }
  protected override updated(): void {
    const key = this.model.weekStart || 'last';
    if (this.model.store && this.#loading !== key) {
      this.#loading = key;
      void this.#load();
    }
  }
  protected phase(): Phase {
    if (this.#failed.value || this.model.state?.connection === 'lost') return 'error';
    const review = this.#review.value;
    if (!review) return 'loading';
    return review.doneCount === 0 && review.closedCount === 0 && review.ownEdits.length === 0 ? 'empty' : 'ready';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    if (phase === 'empty') return this.t('MSG-I-017');
    return phase === 'error' ? this.t('MSG-E-007', { 問い合わせ番号: '' }) : super.stateText(phase);
  }
  protected override heading(): string {
    return this.t('review.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('review.back'), path: ['SHISHOAI', this.t('review.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    // 次の1手は1つだけ：まとめがまだなら「AI でまとめる」、あれば普段使いへ
    const review = this.#review.value;
    if (!review || review.doneCount === 0) return { text: this.t('MSG-I-017'), action: this.t('review.toWork'), run: () => this.emit('app-work') };
    // 主ボタンは1つだけ（DP）。まとめは次の1手から頼む。頼んでいる間は押せない
    if (!review.summary) return this.#busy.value ? { text: this.t('review.summary.busy'), action: '', run: () => {} } : { text: this.t('review.next.summarize'), action: this.t('review.summarize'), run: () => void this.#summarize() };
    return { text: this.t('review.next.work'), action: this.t('review.toWork'), run: () => this.emit('app-work') };
  }

  protected renderReady(): Child {
    const review = this.#review.value!;
    return [
      h(
        'div',
        { key: 'body', class: 'body' },
        h(
          'section',
          { class: 'panel', attrs: { 'aria-label': this.t('review.numbers') } },
          h('p', { class: 'note' }, this.t('review.week', { 始め: review.weekStart, 終わり: review.weekEnd })),
          h(
            'dl',
            { class: 'numbers' },
            h('div', null, h('dt', null, this.t('review.done')), h('dd', null, String(review.doneCount))),
            h('div', null, h('dt', null, this.t('review.closed')), h('dd', null, String(review.closedCount))),
            h('div', null, h('dt', null, this.t('review.own')), h('dd', null, String(review.ownEdits.length))),
          ),
          h('h2', null, this.t('review.own.title')),
          review.ownEdits.length === 0
            ? h('p', { class: 'note' }, this.t('MSG-I-016'))
            : h(
                'ul',
                null,
                review.ownEdits.map((e) =>
                  h(
                    'li',
                    { key: e.threadId },
                    h('b', null, e.title),
                    h('small', null, this.t('review.own.detail', { プロジェクト名: e.projectName, コミット: e.commits, 戻す: e.reverts })),
                    // SODATEAI に残す（FR-48）。SODATEAI を開けたときだけ（D-56）
                    (this.#canSend() || e.marked) &&
                      h(
                        'div',
                        { class: 'row' },
                        this.#canSend() && (e.sentToSodateai
                          ? h('span', { class: 'sent' }, this.t('review.sent'))
                          : h(Button, { model: { label: this.t('review.toGrow'), look: 'tool' }, on: { 'ui-activate': () => this.emit('app-send-grow', { weekStart: review.weekStart, threadId: e.threadId }) } })),
                        e.marked && !e.sentToSodateai && h(Button, { key: 'unmark', model: { label: this.t('review.unmark'), look: 'chip', disabled: this.#busy.value }, on: { 'ui-activate': () => void this.#mark(e.threadId, false) } }),
                      ),
                  ),
                ),
              ),
          h('p', { class: 'note' }, this.t('review.own.note')),
          // Git を使わない人も、本人が選べる（D-70⑤）。選ぶまでは数えない
          review.candidates.length > 0 && [
            h('h2', { key: 'pick' }, this.t('review.pick.title')),
            h('p', { key: 'pick-note', class: 'note' }, this.t('review.pick.note')),
            h(
              'ul',
              { key: 'candidates', attrs: { 'aria-label': this.t('review.pick.title') } },
              (this.#more.value ? review.candidates : review.candidates.slice(0, CANDIDATES)).map((c) =>
                h(
                  'li',
                  { key: c.threadId },
                  h('b', null, c.title),
                  h('small', null, c.projectName),
                  h('div', { class: 'row' }, h(Button, { model: { label: this.t('review.mark'), look: 'tool', disabled: this.#busy.value }, on: { 'ui-activate': () => void this.#mark(c.threadId, true) } })),
                ),
              ),
            ),
            !this.#more.value && review.candidates.length > CANDIDATES && h(Button, { key: 'more', model: { label: this.t('review.pick.more', { 件数: review.candidates.length - CANDIDATES }), look: 'chip' }, on: { 'ui-activate': () => (this.#more.value = true) } }),
          ],
        ),
        h(
          'section',
          { class: 'panel', attrs: { 'aria-label': this.t('review.summary') } },
          h('h2', null, this.t('review.summary')),
          review.summary ? h('p', { class: 'summary' }, review.summary) : h('p', { class: 'note' }, this.t('review.summary.note')),
          this.#busy.value && h('p', { key: 'busy', class: 'note', attrs: { role: 'status' } }, this.t('review.summary.busy')),
          this.#error.value && h('p', { key: 'error', class: 'error', attrs: { role: 'alert' } }, this.#error.value),
        ),
      ),
    ];
  }

  #canSend(): boolean {
    const launch = this.model.state?.launch;
    return !!launch && phase2Shown(launch, ['sodateai']);
  }

  async #mark(threadId: string, own: boolean): Promise<void> {
    const store = this.model.store;
    const review = this.#review.value;
    if (!store || !review || this.#busy.value) return;
    await store.run(async () => {
      this.#review.value = await store.markOwnEdit(review.weekStart, threadId, own);
    });
  }
  async #load(): Promise<void> {
    const store = this.model.store!;
    this.#failed.value = false;
    try {
      this.#review.value = await store.weeklyReview(this.model.weekStart || undefined, true);
    } catch {
      this.#failed.value = true;
    }
  }
  async #summarize(): Promise<void> {
    const store = this.model.store;
    const review = this.#review.value;
    if (!store || !review || this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    try {
      await store.summarizeWeek(review.weekStart, review.version);
    } catch (error) {
      // 数字はそのまま。まとめは後で頼める（PT-04）
      const code = AppError.from(error).code;
      this.#error.value = code === 'ERR-105' ? this.t('review.summary.limit') : this.t('review.summary.failed');
    } finally {
      this.#busy.value = false;
    }
    // 版が進んでいるので読み直す（ERR-007 のときも最新を出す）
    try {
      this.#review.value = await store.weeklyReview(review.weekStart);
    } catch {
      // 読み直せなくても、今の表示は残す
    }
  }
}
define(ReviewScreen);
