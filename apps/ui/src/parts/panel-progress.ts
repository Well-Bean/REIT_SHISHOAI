/** 横の窓で、返事ができるまでに AI がしていること（FR-61）。送った瞬間から、返事が終わるまで会話の終わりに出す。 */
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import type { Progress } from '../timeline.ts';

export interface PanelProgressModel {
  progress: Progress;
  ai: string;
}

const TICK_MS = 1000;

export class PanelProgress extends UiElement<PanelProgressModel> {
  static readonly tag = 'app-panel-progress';
  static override readonly css = `
    :host { display: block; padding: 10px 14px; border: 1px solid var(--border); border-radius: 12px; font-size: 13px; line-height: 1.7; color: var(--text-muted); }
    p { margin: 0; }
    .now { display: flex; align-items: center; gap: 10px; color: var(--text); font-weight: 600; }
    .now > span:nth-child(2) { flex: 1; min-width: 0; }
    .time { font-weight: 400; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .dots { display: inline-flex; gap: 4px; }
    .dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); animation: beat 1.2s ease-in-out infinite; }
    .dots i:nth-child(2) { animation-delay: .2s; }
    .dots i:nth-child(3) { animation-delay: .4s; }
    @keyframes beat { 0%, 70%, 100% { opacity: .3; } 35% { opacity: 1; } }
  `;
  readonly #clock = this.state(Date.now());

  protected defaults(): PanelProgressModel {
    return { progress: { now: 'think', done: [], since: Date.now() }, ai: 'AI' };
  }
  protected override connected(): void {
    const timer = setInterval(() => (this.#clock.value = Date.now()), TICK_MS);
    this.addCleanup(() => clearInterval(timer));
  }
  protected render(): Child {
    const { progress, ai } = this.model;
    const seconds = Math.max(0, Math.floor((this.#clock.value - progress.since) / 1000));
    return [
      progress.done.map((step) => h('p', { key: step }, `✓ ${this.t(`panel.done.${step}`)}`)),
      h(
        'p',
        { key: 'now', class: 'now' },
        h('span', { class: 'dots', attrs: { 'aria-hidden': 'true' } }, h('i', null), h('i', null), h('i', null)),
        h('span', null, this.t(`panel.step.${progress.now}`, { 'AI 名': ai })),
        // 1秒ごとに読み上げない
        h('span', { class: 'time', attrs: { 'aria-hidden': 'true' } }, this.t('panel.seconds', { 秒: seconds })),
      ),
    ];
  }
}
define(PanelProgress);
