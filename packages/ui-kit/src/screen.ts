/** 画面（SC-xx）の基本クラス。「次の1手」を1つだけ示し、読込中・空・失敗の見せ方をそろえる。 */
import { Button } from './components.ts';
import { UiElement } from './element.ts';
import { h, type Child } from './vdom.ts';

export type Phase = 'loading' | 'ready' | 'empty' | 'error';

export interface NextStep {
  text: string;
  /** ボタンの文言。空ならボタンを出さない */
  action: string;
  run: () => void;
  /** 種類のラベル（止まっています・変えました など）。無いときは「次の1手」 */
  label?: string;
}

/** 子画面の左上の戻り先（「← 設定に戻る　設定 > AI をつなぐ」） */
export interface Crumb {
  /** 戻るボタンの文言 */
  back: string;
  /** いまの場所までの道筋（読むだけ） */
  path: readonly string[];
  run: () => void;
}

export abstract class UiScreen<M extends object = object> extends UiElement<M> {
  static override readonly css: string = `
    :host { display: block; height: 100%; min-height: 0; }
    .screen { height: 100%; display: flex; flex-direction: column; min-height: 0; }
    .next {
      display: flex; align-items: center; gap: 16px; margin: 0 0 14px; padding: 6px 6px 6px 24px; min-height: 56px;
      border: 1px solid var(--accent); border-radius: 999px; background: color-mix(in srgb, var(--panel) 85%, transparent);
      box-shadow: 0 0 24px -12px var(--accent);
    }
    .next b { color: var(--accent); font-size: 12px; white-space: nowrap; }
    .next span { flex: 1; min-width: 0; }
    .crumb { display: flex; align-items: center; gap: 14px; margin: 0 0 14px; min-height: 40px; }
    .crumb button {
      min-height: 36px; padding: 0 16px; font: inherit; font-size: 13px; color: var(--text); cursor: pointer;
      background: transparent; border: 1px solid var(--border-strong); border-radius: 999px;
    }
    .crumb button:hover { border-color: var(--accent); }
    .crumb span { font-size: 12px; color: var(--text-muted); letter-spacing: .02em; }
    .title { margin: 0 0 18px; font-size: 28px; font-weight: 800; line-height: 1.3; overflow-wrap: anywhere; }
    .state { flex: 1; display: grid; place-content: center; text-align: center; color: var(--text-muted); white-space: pre-line; }
  `;

  protected abstract phase(): Phase;
  protected abstract renderReady(): Child;
  /** 次の1手。無いときは出さない */
  protected nextStep(): NextStep | null {
    return null;
  }
  /** 子画面の戻り先。無いときは出さない */
  protected crumb(): Crumb | null {
    return null;
  }
  /** 画面の見出し（決定案：戻る・道筋の下、次の1手の上）。無いときは出さず、画面が自分で置く */
  protected heading(): string | null {
    return null;
  }
  /** true にすると、基本クラスは次の1手を上に出さない（画面が renderNextStep() で好きな場所に置く） */
  protected readonly nextStepInline: boolean = false;
  protected stateText(phase: Exclude<Phase, 'ready'>): string {
    return this.t(`screen.${phase}`);
  }

  /** 次の1手カード（CMP-02）。ラベル＋理由1行＋ボタン0〜1つ */
  protected renderNextStep(step: NextStep | null = this.nextStep()): Child {
    return (
      step &&
      h(
        'div',
        { key: 'next', class: 'next' },
        h('b', null, step.label ?? this.t('screen.next')),
        h('span', { attrs: { role: 'status' } }, step.text),
        step.action && h(Button, { model: { label: step.action, look: 'primary' }, on: { 'ui-activate': () => step.run() } }),
      )
    );
  }

  protected override render(): Child {
    const phase = this.phase();
    const crumb = this.crumb();
    const heading = this.heading();
    return h(
      'section',
      { class: 'screen', attrs: { 'aria-busy': phase === 'loading' ? 'true' : null } },
      crumb &&
        h(
          'div',
          { key: 'crumb', class: 'crumb' },
          h('button', { attrs: { type: 'button' }, on: { click: () => crumb.run() } }, `← ${crumb.back}`),
          crumb.path.length > 0 && h('span', null, crumb.path.join('  >  ')),
        ),
      heading && h('h1', { key: 'title', class: 'title' }, heading),
      (!this.nextStepInline || phase !== 'ready') && this.renderNextStep(),
      phase === 'ready'
        ? this.renderReady()
        : h('div', { key: 'state', class: 'state', attrs: { role: phase === 'error' ? 'alert' : null } }, this.stateText(phase)),
    );
  }
}
