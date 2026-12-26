/**
 * SC-08 SODATEAI に残す（FR-29・FR-48、API-REV-03、約束10。仮置き OQ-50）。Phase 2（D-56）、SODATEAI を開けたときだけ。
 * 先週のふりかえり（SC-17）の「自分で手を入れたもの」から1つ選んで開く。前・後・理由を本人が書いて確かめてから送る。
 * 送るのは前・後・理由だけ。ファイルの本文・作業フォルダの中身・プロジェクト名・会話の題名・顧客の個人情報は送らない（AT-046）。
 */
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import type { OwnEdit } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, type AppState, type AppStore } from './app-store.ts';

declare global {
  interface UiEvents {
    /** SODATEAI に残す（SC-08）を開く */
    'app-send-grow': { weekStart: string; threadId: string };
    /** SODATEAI の作業空間へ */
    'app-sodateai': void;
  }
}

interface GrowSendModel {
  state: AppState | null;
  store: AppStore | null;
  weekStart: string;
  threadId: string;
}

/** 画面の上限（SC-08 c. 項目定義）。Runtime はもう少し広く受ける（API-REV-03） */
const LIMIT = { before: 200, after: 200, reason: 400 } as const;
type Field = keyof typeof LIMIT;

export class GrowSendScreen extends UiScreen<GrowSendModel> {
  static readonly tag = 'app-grow-send-screen';
  static override readonly css = `
    .body { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; min-height: 0; overflow: auto; }
    .panel { position: relative; display: flex; flex-direction: column; gap: 14px; padding: 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    h2 { margin: 0; font-size: 17px; }
    h3 { margin: 0; font-size: 14px; }
    .note, .muted { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.7; }
    .warn { margin: 0; color: var(--danger); line-height: 1.6; }
    ul { margin: 0; padding-left: 1.2em; line-height: 1.8; }
    .done { margin: 0; font-size: 16px; }
    .stamp {
      position: absolute; top: 18px; right: 22px; display: grid; place-items: center; width: 64px; height: 64px;
      border: 3px solid var(--accent); border-radius: 50%; color: var(--accent); font-size: 26px; font-weight: 700; transform: rotate(-12deg);
    }
  `;
  readonly #edit = this.state<OwnEdit | null>(null);
  /** 送っていない残りの候補（次の候補へ） */
  readonly #rest = this.state<OwnEdit[]>([]);
  readonly #text = this.state<Record<Field, string>>({ before: '', after: '', reason: '' });
  readonly #busy = this.state(false);
  readonly #error = this.state('');
  readonly #reasonError = this.state('');
  readonly #sent = this.state(false);
  readonly #failed = this.state(false);
  readonly #empty = this.state(false);
  #loading = '';

  protected defaults(): GrowSendModel {
    return { state: null, store: null, weekStart: '', threadId: '' };
  }
  protected override updated(): void {
    const key = `${this.model.weekStart}:${this.model.threadId}`;
    if (this.model.store && this.#loading !== key) {
      this.#loading = key;
      void this.#load(this.model.threadId);
    }
  }
  protected phase(): Phase {
    if (this.#failed.value || this.model.state?.connection === 'lost') return 'error';
    if (this.#empty.value) return 'empty';
    return this.#edit.value ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    if (phase === 'empty') return this.t('MSG-I-016');
    return phase === 'error' ? this.t('MSG-E-007', { 問い合わせ番号: '' }) : super.stateText(phase);
  }
  protected override heading(): string {
    return this.t('grow.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('grow.back'), path: [this.t('review.title'), this.t('grow.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    const wait = (text: string): NextStep => ({ text, action: '', run: () => {} });
    if (this.#sent.value) {
      const next = this.#rest.value[0];
      if (next) return { text: this.t('grow.next.more', { 件数: this.#rest.value.length }), action: this.t('grow.toNext'), run: () => this.#show(next) };
      return { text: this.t('MSG-I-015'), action: this.t('grow.open'), run: () => this.emit('app-sodateai') };
    }
    if (this.model.state?.account.state?.status !== 'logged_in') {
      return { text: this.t('grow.next.login'), action: this.t('grow.login'), run: () => void this.model.store?.run(() => this.model.store!.login('sodateai', true)) };
    }
    // ログインだけでは SODATEAI につながらない（D-69⑦）。書いてから断られないよう、先につなぐ
    const { links } = this.model.state.account;
    if (links && !links.linked.includes('sodateai')) {
      const code = links.codes['sodateai'];
      const name = SERVICE_DEFINITIONS.sodateai.name;
      if (code) return wait(this.t('service.link.pending', { コード: code }));
      return { text: this.t('grow.next.link'), action: this.t('service.link.start', { サービス名: name }), run: () => void this.model.store?.run(() => this.model.store!.linkService('sodateai')) };
    }
    if (this.#busy.value) return wait(this.t('grow.sending'));
    const { before, after } = this.#text.value;
    if (!before.trim() || !after.trim()) return wait(this.t('grow.next.fill'));
    return { text: this.t('grow.next.send'), action: this.t('grow.send'), run: () => void this.#send() };
  }

  protected renderReady(): Child {
    const edit = this.#edit.value!;
    const text = this.#text.value;
    const sent = this.#sent.value;
    const field = (key: Field, multiline = false) =>
      h(TextField, {
        key,
        model: {
          label: this.t(`grow.${key}`),
          value: text[key],
          placeholder: this.t(`grow.${key}.example`),
          maxLength: LIMIT[key],
          multiline,
          disabled: sent || this.#busy.value,
          error: key === 'reason' ? this.#reasonError.value : '',
        },
        on: {
          'ui-change': (e) => {
            this.#text.value = { ...this.#text.value, [key]: String(e.detail) };
            if (key === 'reason') this.#reasonError.value = '';
          },
        },
      });
    return h(
      'div',
      { key: 'body', class: 'body' },
      h(
        'section',
        { class: 'panel', attrs: { 'aria-label': this.t('grow.edit') } },
        sent && h('span', { key: 'stamp', class: 'stamp', attrs: { role: 'img', 'aria-label': this.t('grow.stamp') } }, this.t('grow.stamp.mark')),
        h('h2', null, this.t('grow.edit')),
        h('p', { class: 'note' }, this.t('grow.edit.detail', { プロジェクト名: edit.projectName, 題名: edit.title, コミット: edit.commits, 戻す: edit.reverts })),
        field('before'),
        field('after'),
        // 複数行の欄は見出しが隠れるので、見出しを置く
        h('h3', null, this.t('grow.reason')),
        field('reason', true),
        sent && h('p', { key: 'done', class: 'done', attrs: { role: 'status' } }, this.t('MSG-I-015')),
        this.#error.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
      ),
      h(
        'section',
        { class: 'panel', attrs: { 'aria-label': this.t('grow.what') } },
        h('h2', null, this.t('grow.what')),
        h('h3', null, this.t('grow.sends')),
        h('ul', null, h('li', null, this.t('grow.sends.items'))),
        h('h3', null, this.t('grow.keeps')),
        h('ul', null, h('li', null, this.t('grow.keeps.files')), h('li', null, this.t('grow.keeps.names')), h('li', null, this.t('grow.keeps.people'))),
        h('p', { class: 'note' }, this.t('grow.afterSend')),
      ),
    );
  }

  async #load(threadId: string): Promise<void> {
    this.#failed.value = false;
    try {
      const review = await this.model.store!.weeklyReview(this.model.weekStart);
      // AI だけで終わった会話はもともと入っていない（AIR-9）
      const open = review.ownEdits.filter((e) => !e.sentToSodateai);
      const chosen = review.ownEdits.find((e) => e.threadId === threadId) ?? open[0];
      if (!chosen) {
        this.#empty.value = true;
        return;
      }
      this.#rest.value = open.filter((e) => e.threadId !== chosen.threadId);
      this.#show(chosen);
    } catch {
      this.#failed.value = true;
    }
  }
  #show(edit: OwnEdit): void {
    this.#edit.value = edit;
    this.#rest.value = this.#rest.value.filter((e) => e.threadId !== edit.threadId);
    this.#text.value = { before: '', after: '', reason: '' };
    this.#sent.value = edit.sentToSodateai;
    this.#error.value = '';
    this.#reasonError.value = '';
  }
  async #send(): Promise<void> {
    const store = this.model.store;
    const edit = this.#edit.value;
    if (!store || !edit || this.#busy.value) return;
    const { before, after, reason } = this.#text.value;
    if (!reason.trim()) {
      this.#reasonError.value = this.t('MSG-E-027');
      return;
    }
    this.#busy.value = true;
    this.#error.value = '';
    try {
      await store.sendToGrow({ weekStart: this.model.weekStart, threadId: edit.threadId, before, after, reason });
      this.#sent.value = true;
      this.#edit.value = { ...edit, sentToSodateai: true };
    } catch (error) {
      // 入力は残す。ログインが切れたら次の1手でログインを示す（PT-04・05）
      const failure = AppError.from(error);
      this.#error.value = errorText(failure, { サービス名: 'SODATEAI' });
    } finally {
      this.#busy.value = false;
    }
  }
}
define(GrowSendScreen);
