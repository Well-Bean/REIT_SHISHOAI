/**
 * 初めて「今日の段取り」を開くときに止まらないよう、同じ見た目の下書きを先に一度だけ描いておく（NFR-2・NFR-9）。
 * GPU の描画の部品（角丸・光・円など）は、その形を初めて描くときに組み立てられ、まとめて来ると 0.1〜0.4 秒止まる（Windows の実機の記録、docs/release-ga.md）。
 * - 部品は大きさでも変わるので、縮めずに実寸で描く。ほぼ透明なので見えない
 * - 一度に描くと止まりも一度に来るので、門・光の芯とスクロール・奥のカード・手前の1枚に分けて足していく
 * - 読み上げと操作からは外す。文は形だけの1文字にし、中身は持たない
 */
import { Button } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import { TodayScreen } from './today-screen.ts';

const LETTER = 'あ';
/** 段ごとに描いておく長さ（ms）。手前の1枚は、上がる動きの途中の大きさも描く */
const STEP_MS = [120, 120, 120, 300] as const;

class TodaySketch extends UiElement<{ gate: 'arch' | 'line'; step: number }> {
  static readonly tag = 'app-today-sketch';
  static override readonly css = `${TodayScreen.css}
    /* 何かの後ろに隠れると描かれないので、いちばん手前に置く */
    :host { position: fixed; inset: 0; z-index: 100; display: flex; padding: 14px 20px 84px; opacity: .01; pointer-events: none; }
    /* 光の芯（page.css の body::after）。今日の段取りでは透明度が動くので、別の部品で描かれる */
    .core { position: absolute; left: 50%; top: var(--vy); width: 260px; height: 260px; translate: -50% -50%; border-radius: 50%; background: var(--core); animation: breath 5s ease-in-out infinite; }
    @keyframes breath { from, to { opacity: .75; } 50% { opacity: 1; } }
    /* 窓が低いと今日の段取りはスクロールする。つまみと矢印も別の部品で描かれる */
    .tall { flex: none; width: 1px; height: 200vh; }
  `;
  protected defaults(): { gate: 'arch' | 'line'; step: number } {
    return { gate: 'arch', step: 0 };
  }
  protected render(): Child {
    const { gate, step } = this.model;
    return h(
      'section',
      { class: 'stage' },
      step >= 1 && h('div', { key: 'core', class: 'core' }),
      h('header', null, h('time', null, LETTER), h('h1', null, LETTER), h('p', null, LETTER, h('b', null, LETTER))),
      h(
        'div',
        { class: `gate ${gate}` },
        h('ul', { class: `lights ${gate}` }, ['done', 'current', ''].map((kind) => h('li', { key: kind || 'waiting', class: kind }, h('i'), h('span', null, LETTER)))),
      ),
      h(
        'div',
        { class: 'deck' },
        step >= 2 && [4, 3, 2, 1].map((depth) => h('div', { key: `back-${depth}`, class: `back d${depth}` }, h('p', null, LETTER))),
        step >= 3 &&
          h(
            'article',
            { key: 'front', class: 'front' },
            h('small', null, LETTER),
            h('strong', null, LETTER),
            h('span', null, LETTER),
            h('div', { class: 'actions' }, h(Button, { model: { label: LETTER, look: 'hero' } }), h(Button, { model: { label: LETTER } })),
          ),
      ),
      step >= 1 && h('div', { key: 'tall', class: 'tall' }),
    );
  }
}
define(TodaySketch);

/** 下書きを描いて片づける。wanted が false になったら（本当に切り替えた・画面が閉じた）そこでやめる */
export async function warmToday(gate: 'arch' | 'line', wanted: () => boolean): Promise<void> {
  // 日付の書き方の用意も、初回だけ 10ms ほどかかる
  new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
  const sketch = new TodaySketch();
  sketch.setAttribute('aria-hidden', 'true');
  sketch.inert = true;
  try {
    for (const [step, ms] of STEP_MS.entries()) {
      if (!wanted()) return;
      sketch.model = { gate, step };
      if (!sketch.isConnected) document.body.append(sketch);
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  } finally {
    sketch.remove();
  }
}
