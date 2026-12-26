/**
 * SC-12 ヘルプ（FR-24）。同梱のヘルプから近い答えを探し、見つからなければ問い合わせを次の1手にする。
 * 問い合わせの診断情報は、本人が中身を見て選んだものだけを添える（会話の内容は選べない）。
 */
import type { DiagnosticKey } from '#contracts/service';
import { EMAIL } from '#contracts/service';
import { AppError } from '#contracts/errors';
import { Button, Checkbox, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import topics from '../../../resources/help/ja.json' with { type: 'json' };
import type { AppState, AppStore, Diagnostic } from './app-store.ts';

interface HelpModel {
  state: AppState | null;
  store: AppStore | null;
}
interface Topic {
  id: string;
  title: string;
  body: string;
}
/** 最初からオンにしておく診断情報（SC-12 ⑧） */
const ON_BY_DEFAULT: readonly DiagnosticKey[] = ['app', 'os', 'ai', 'errors'];
const BODY_MAX = 2000;

export class HelpScreen extends UiScreen<HelpModel> {
  static readonly tag = 'app-help-screen';
  static override readonly css = `
    .body { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 20px; align-items: start; min-height: 0; overflow: auto; }
    .panel { display: flex; flex-direction: column; gap: 12px; padding: 20px 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    h2 { margin: 0; font-size: 17px; }
    details { border-top: 1px solid var(--border); padding: 10px 0; }
    details:first-of-type { border-top: 0; }
    summary { cursor: pointer; font-weight: 600; }
    details p, .note { margin: 8px 0 0; line-height: 1.7; color: var(--text-muted); }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
    dt { color: var(--text-muted); } dd { margin: 0; overflow-wrap: anywhere; }
    .diag { display: flex; flex-direction: column; gap: 0; }
    .diag small { margin: -8px 0 4px 28px; color: var(--text-muted); overflow-wrap: anywhere; }
    .error { margin: 0; color: var(--danger); }
    .actions { display: flex; justify-content: flex-end; }
  `;
  readonly #query = this.state('');
  readonly #asking = this.state(false);
  readonly #text = this.state('');
  readonly #email = this.state('');
  readonly #chosen = this.state<readonly DiagnosticKey[]>(ON_BY_DEFAULT);
  readonly #diagnostics = this.state<readonly Diagnostic[]>([]);
  readonly #errors = this.state<{ text?: string; email?: string; send?: string }>({});
  readonly #busy = this.state(false);

  protected defaults(): HelpModel {
    return { state: null, store: null };
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.loaded ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override heading(): string {
    return this.t('help.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('device.back'), path: ['SHISHOAI', this.t('help.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    if (this.#asking.value) return null;
    const none = this.#found().length === 0;
    return {
      text: none ? this.t('MSG-I-023') : this.t('help.next'),
      action: this.t('help.ask'),
      run: () => void this.#ask(),
    };
  }

  #found(): Topic[] {
    const words = this.#query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (topics as Topic[]).filter((topic) => words.every((w) => `${topic.title} ${topic.body}`.toLowerCase().includes(w)));
  }

  protected renderReady(): Child {
    const { state } = this.model;
    const ai = state?.ais.map((a) => `${a.label} ${a.cliVersion ?? this.t('help.none')}`).join(' / ') ?? '';
    return [
      h(
        'div',
        { key: 'body', class: 'body' },
        h(
          'section',
          { class: 'panel' },
          h(TextField, {
            key: 'search',
            model: { label: this.t('help.search'), placeholder: this.t('help.search'), value: this.#query.value, maxLength: 100 },
            on: { 'ui-change': (e) => (this.#query.value = String(e.detail)) },
          }),
          this.#found().map((topic) => h('details', { key: topic.id }, h('summary', null, topic.title), h('p', null, topic.body))),
        ),
        this.#asking.value
          ? this.#renderInquiry()
          : h(
              'section',
              { class: 'panel' },
              h('h2', null, this.t('help.pc')),
              h(
                'dl',
                null,
                h('dt', null, this.t('help.version')),
                h('dd', null, state?.appVersion || '—'),
                h('dt', null, this.t('help.ai')),
                h('dd', null, ai || this.t('help.none')),
              ),
            ),
      ),
    ];
  }

  #renderInquiry(): Child {
    const errors = this.#errors.value;
    const chosen = new Set(this.#chosen.value);
    return h(
      'section',
      { class: 'panel', attrs: { 'aria-label': this.t('help.ask') } },
      h('h2', null, this.t('help.ask')),
      h(TextField, {
        key: 'text',
        model: { label: this.t('help.text'), placeholder: this.t('help.text'), value: this.#text.value, multiline: true, maxLength: BODY_MAX, error: errors.text ?? '' },
        on: {
          'ui-change': (e) => {
            this.#text.value = String(e.detail);
            if (errors.text) this.#errors.value = { ...this.#errors.value, text: undefined };
          },
        },
      }),
      h(TextField, {
        key: 'email',
        model: { label: this.t('help.email'), placeholder: this.t('help.email'), value: this.#email.value, maxLength: 254, error: errors.email ?? '' },
        on: {
          'ui-change': (e) => {
            this.#email.value = String(e.detail);
            if (errors.email) this.#errors.value = { ...this.#errors.value, email: undefined };
          },
        },
      }),
      h('p', { key: 'diag-note', class: 'note' }, this.t('help.diagnostics')),
      h(
        'div',
        { key: 'diag', class: 'diag' },
        this.#diagnostics.value.map((d) => [
          h(Checkbox, {
            key: d.key,
            model: { label: d.label, checked: chosen.has(d.key) },
            on: { 'ui-change': (e) => this.#choose(d.key, e.detail === true) },
          }),
          h('small', { key: `${d.key}-value` }, d.value),
        ]),
      ),
      h('p', { key: 'never', class: 'note' }, this.t('help.never')),
      h('p', { key: 'other', class: 'note' }, this.t('help.other')),
      errors.send && h('p', { key: 'send-error', class: 'error', attrs: { role: 'alert' } }, errors.send),
      h(
        'div',
        { key: 'actions', class: 'actions' },
        h(Button, { model: { label: this.t('help.send'), look: 'primary', busy: this.#busy.value }, on: { 'ui-activate': () => void this.#send() } }),
      ),
    );
  }

  async #ask(): Promise<void> {
    const store = this.model.store;
    if (!store) return;
    this.#asking.value = true;
    this.#diagnostics.value = await store.diagnostics().catch(() => []);
  }
  #choose(key: DiagnosticKey, on: boolean): void {
    const rest = this.#chosen.value.filter((k) => k !== key);
    this.#chosen.value = on ? [...rest, key] : rest;
  }
  async #send(): Promise<void> {
    const store = this.model.store;
    if (!store || this.#busy.value) return;
    const text = this.#text.value;
    const email = this.#email.value.trim();
    const errors: { text?: string; email?: string } = {};
    if (!text.trim()) errors.text = this.t('MSG-E-001', { 項目名: this.t('help.text') });
    if (!EMAIL.test(email)) errors.email = this.t('MSG-E-002', { 項目名: this.t('help.email') });
    this.#errors.value = errors;
    if (errors.text || errors.email) return;
    this.#busy.value = true;
    try {
      await store.sendInquiry(text, email, this.#chosen.value);
      // 送れたら入力を空にして、検索に戻る
      this.#text.value = '';
      this.#asking.value = false;
    } catch (error) {
      // 入力は残す（MSG-E-029）
      const code = AppError.from(error).code;
      this.#errors.value = code === 'ERR-002' ? { email: this.t('MSG-E-002', { 項目名: this.t('help.email') }) } : { send: this.t('MSG-E-029') };
    } finally {
      this.#busy.value = false;
    }
  }
}
define(HelpScreen);
