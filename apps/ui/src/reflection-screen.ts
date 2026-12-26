/**
 * SC-11 ふりかえりの問い（FR-31、AT-025、約束11）。Phase 2（D-56）、SODATEAI を開けたときだけ。
 * 体験の完了時と月1回まで。選ぶ形だけで、自由記述は無い。答えなくてよい（「今回は答えない」でその月はもう出さない）。
 */
import { REFLECTION_CHOICES, type ReflectionAnswer, type ReflectionPrompt } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Button, Choice } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, type AppState, type AppStore } from './app-store.ts';

declare global {
  interface UiEvents {
    /** ふりかえりの問い（SC-11）を開く */
    'app-reflection': ReflectionPrompt;
    /** 答えた・答えなかったので戻る */
    'app-reflection-done': void;
  }
}

interface ReflectionModel {
  state: AppState | null;
  store: AppStore | null;
  prompt: ReflectionPrompt | null;
}

export class ReflectionScreen extends UiScreen<ReflectionModel> {
  static readonly tag = 'app-reflection-screen';
  static override readonly css = `
    .panel { display: flex; flex-direction: column; gap: 20px; max-width: 720px; padding: 28px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    .lead, .note { margin: 0; color: var(--text-muted); line-height: 1.7; }
    .warn { margin: 0; color: var(--danger); line-height: 1.6; }
    .row { display: flex; gap: 10px; }
  `;
  readonly #answers = this.state<Partial<Record<ReflectionAnswer['questionId'], ReflectionAnswer['answer']>>>({});
  readonly #busy = this.state(false);
  readonly #error = this.state('');

  protected defaults(): ReflectionModel {
    return { state: null, store: null, prompt: null };
  }
  protected phase(): Phase {
    return this.model.prompt ? 'ready' : 'loading';
  }
  protected override heading(): string {
    return this.t('reflection.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('reflection.back'), path: ['SHISHOAI', this.t('reflection.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    if (this.#busy.value) return { text: this.t('reflection.sending'), action: '', run: () => {} };
    if (this.#chosen().length === 0) return { text: this.t('reflection.next.pick'), action: '', run: () => {} };
    return { text: this.t('reflection.next.send'), action: this.t('reflection.send'), run: () => void this.#send() };
  }

  protected renderReady(): Child {
    const prompt = this.model.prompt!;
    const answers = this.#answers.value;
    return h(
      'section',
      { key: 'panel', class: 'panel', attrs: { 'aria-label': this.t('reflection.title') } },
      h('p', { key: 'lead', class: 'lead' }, this.t(prompt.trigger === 'trial_completed' ? 'reflection.lead.trial' : 'reflection.lead.monthly')),
      prompt.questions.map((id) =>
        h(Choice, {
          key: id,
          model: {
            label: this.t(`reflection.q.${id}`),
            value: answers[id] ?? '',
            look: 'pills',
            options: REFLECTION_CHOICES.map((value) => ({ value, label: this.t(`reflection.a.${value}`) })),
          },
          on: { 'ui-change': (e) => (this.#answers.value = { ...this.#answers.value, [id]: e.detail as ReflectionAnswer['answer'] }) },
        }),
      ),
      h('p', { key: 'note', class: 'note' }, this.t('reflection.note')),
      this.#error.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
      h('div', { key: 'skip', class: 'row' }, h(Button, { model: { label: this.t('reflection.skip'), look: 'plain', disabled: this.#busy.value }, on: { 'ui-activate': () => void this.#skip() } })),
    );
  }

  #chosen(): ReflectionAnswer[] {
    const prompt = this.model.prompt;
    if (!prompt) return [];
    return prompt.questions.flatMap((questionId) => {
      const answer = this.#answers.value[questionId];
      return answer ? [{ questionId, answer }] : [];
    });
  }
  async #send(): Promise<void> {
    const { store, prompt } = this.model;
    const answers = this.#chosen();
    if (!store || !prompt || answers.length === 0 || this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    try {
      await store.answerReflection(prompt.month, answers);
      this.emit('app-reflection-done');
    } catch (error) {
      // もう出していない（月が変わったなど）なら閉じる
      if (AppError.from(error).code === 'ERR-006') return this.emit('app-reflection-done');
      // 選んだものは残す。もう一度押せる
      this.#error.value = errorText(error, { サービス名: 'SODATEAI' });
    } finally {
      this.#busy.value = false;
    }
  }
  async #skip(): Promise<void> {
    const { store, prompt } = this.model;
    if (!store || !prompt || this.#busy.value) return;
    this.#busy.value = true;
    try {
      await store.skipReflection(prompt.month);
      this.emit('app-reflection-done');
    } catch (error) {
      if (AppError.from(error).code === 'ERR-006') this.emit('app-reflection-done');
      else this.#error.value = errorText(error);
    } finally {
      this.#busy.value = false;
    }
  }
}
define(ReflectionScreen);
