/**
 * サイコロの面が回って次の画面が正面に来る演出（2.4.3・2.4.15、NFR-9）。
 * 今の画面と次の画面の絵はブラウザの View Transitions が作り、ここは面の置き方と回し方だけを決める。
 * 動かすのは transform だけ。動かしたくないもの（下の切替）は、文書の CSS で view-transition-name を付けて面から外す（page.css）。
 */

/** 次の面が右から来る（next）か、左から来る（prev）か */
export type CubeDirection = 'next' | 'prev';

/** 回る時間（ms）。切替の全体を 0.5 秒以内（NFR-2）に収めるため、写しを撮る時間を残す */
export const CUBE_MS = 300;

/** キーフレームの数。回る角度と奥行きを別の曲線で動かすので、細かく刻んで間は等速でつなぐ */
const STEPS = 12;
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
/**
 * 面は窓の幅の立方体で、奥へ半分下げた軸で回す。角が手前に来る途中は、立方体が窓からはみ出さないように奥へ下げる
 * （角は幅の 0.21 倍だけ前に出る）
 */
function face(turned: number, deg: number): string {
  const back = (Math.sin(Math.PI * turned) * 24).toFixed(2);
  return `transform: perspective(1800px) translateZ(-${back}vw) translateZ(-50vw) rotateY(${deg.toFixed(2)}deg) translateZ(50vw);`;
}
function keyframes(name: string, from: number, to: number): string {
  const steps = Array.from({ length: STEPS + 1 }, (_, i) => {
    const turned = ease(i / STEPS);
    return `${((i / STEPS) * 100).toFixed(2)}% { ${face(turned, from + (to - from) * turned)} }`;
  });
  return `@keyframes ${name} { ${steps.join(' ')} }`;
}
const CSS = `
  ${keyframes('cube-next-out', 0, -90)}
  ${keyframes('cube-next-in', 90, 0)}
  ${keyframes('cube-prev-out', 0, 90)}
  ${keyframes('cube-prev-in', -90, 0)}
  /* 用意（warmCube）：目に見えない角度だけ傾けて、描画の部品を先に組み立てる */
  @keyframes cube-warm { from, to { transform: perspective(1800px) translateZ(-50vw) rotateY(.02deg) translateZ(50vw); } }
  :root[data-cube-warm]::view-transition { pointer-events: none; }
  :root[data-cube-warm]::view-transition-group(*), :root[data-cube-warm]::view-transition-old(*) { animation: none; }
  :root[data-cube-warm]::view-transition-new(*) { animation: cube-warm 60ms; mix-blend-mode: normal; }
  :root[data-cube]::view-transition { background: var(--bg); pointer-events: none; }
  :root[data-cube]::view-transition-group(root) { animation: none; }
  :root[data-cube]::view-transition-old(root), :root[data-cube]::view-transition-new(root) {
    animation-duration: ${CUBE_MS}ms; animation-timing-function: linear; animation-fill-mode: both;
    mix-blend-mode: normal; backface-visibility: hidden;
  }
  :root[data-cube=next]::view-transition-old(root) { animation-name: cube-next-out; }
  :root[data-cube=next]::view-transition-new(root) { animation-name: cube-next-in; }
  :root[data-cube=prev]::view-transition-old(root) { animation-name: cube-prev-out; }
  :root[data-cube=prev]::view-transition-new(root) { animation-name: cube-prev-in; }
`;

let styled = false;
function addStyle(): void {
  if (styled) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  document.adoptedStyleSheets.push(sheet);
  styled = true;
}
/** いま回しているもの。続けて回したときに、前の後始末で新しい向きを消さない */
let current: ViewTransition | null = null;

/** 面の並びから向きを決める。同じ面なら null */
export function cubeDirection(from: number, to: number): CubeDirection | null {
  return from === to ? null : to > from ? 'next' : 'prev';
}

/**
 * はじめて回すときに引っかからないよう、描画の部品（GPU）を先に組み立てておく。画面は変わらない。
 * 途中で本当に回すことになったら、そちらに譲る
 */
export async function warmCube(): Promise<void> {
  if (current) return;
  addStyle();
  const root = document.documentElement;
  root.dataset['cubeWarm'] = '';
  const warm = document.startViewTransition(() => {});
  warm.ready.catch(() => {});
  await warm.finished.catch(() => {});
  if (!current) delete root.dataset['cubeWarm'];
}

/**
 * 回して切り替える。update で画面を差し替え、描き終わったら解決する約束を返す。
 * 回せないとき（窓が隠れているなど）も update は必ず呼ばれる。回り終わる（または次の回転に譲る）まで待つ。
 * until（performance.now() の時刻）までに回り終わるよう、始まりが遅れたら遅れた分だけ速く回す。間に合わないほど遅れたら回さない。
 * frames には、回っている間のコマの間隔（ms）を渡す
 */
export async function turnCube(direction: CubeDirection, update: () => Promise<void>, until: number, frames: (gaps: number[]) => void = () => {}): Promise<void> {
  addStyle();
  const root = document.documentElement;
  delete root.dataset['cubeWarm'];
  root.dataset['cube'] = direction;
  const turn = (current = document.startViewTransition(update));
  const gaps: number[] = [];
  let last = 0;
  let handle = 0;
  const step = (now: number) => {
    if (last) gaps.push(now - last);
    last = now;
    handle = requestAnimationFrame(step);
  };
  // 回らなかったとき（途中で次に譲った・窓が隠れた）は ready が断られる。切り替えは済んでいるので失敗にしない
  turn.ready.then(
    () => {
      const left = until - performance.now();
      // 混んでいて始まりが大きく遅れたら、回さずに次の画面を出す（遅れたうえに回すと 0.5 秒を超える、NFR-2）
      if (left < CUBE_MS / 4) return turn.skipTransition();
      const rate = CUBE_MS / left;
      if (rate > 1) for (const a of document.getAnimations()) if ((a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')) a.updatePlaybackRate(rate);
      handle = requestAnimationFrame(step);
    },
    () => {},
  );
  try {
    await turn.finished;
  } finally {
    cancelAnimationFrame(handle);
    if (current === turn) {
      current = null;
      delete root.dataset['cube'];
      frames(gaps);
    }
  }
}
