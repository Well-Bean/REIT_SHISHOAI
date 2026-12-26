/**
 * すべての画面部品の基本クラス。
 * 派生クラスが書くのは tag・css・defaults()・render() だけ。更新のまとめ・後始末・知らせ・スタイルはここが受け持つ。
 */
import { Disposer } from '#core/disposer';
import { t } from './messages.ts';
import { patch, type Child } from './vdom.ts';

/** 部品に後から足す動き（スクロールの追従、ショートカットなど）。継承を深くしないために使う。 */
export interface Controller {
  hostConnected?(): void;
  hostDisconnected?(): void;
  hostUpdated?(): void;
}

export interface State<T> {
  value: T;
}

const BASE_CSS = `
  :host { box-sizing: border-box; color: var(--text); font-family: var(--font); }
  :host([hidden]) { display: none !important; }
  *, *::before, *::after { box-sizing: border-box; }
  * { scrollbar-width: thin; scrollbar-color: var(--border-strong) transparent; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`;

type Styled = Function & { readonly css?: string; readonly shadow?: Partial<ShadowRootInit> };
const sheets = new Map<Function, CSSStyleSheet[]>();

/** 親クラスの css から順に重ねる。1つのクラスにつき1度だけ作る。 */
function sheetsOf(ctor: Styled): CSSStyleSheet[] {
  const known = sheets.get(ctor);
  if (known) return known;
  const isBase = ctor === UiElement;
  const list = isBase ? [] : [...sheetsOf(Object.getPrototypeOf(ctor) as Styled)];
  const css = isBase ? BASE_CSS : Object.hasOwn(ctor, 'css') ? ctor.css : undefined;
  if (css) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    list.push(sheet);
  }
  sheets.set(ctor, list);
  return list;
}

export abstract class UiElement<M extends object = object> extends HTMLElement {
  static readonly css?: string;
  static readonly shadow?: Partial<ShadowRootInit>;

  protected readonly root: ShadowRoot;
  readonly #disposer = new Disposer();
  readonly #controllers: Controller[] = [];
  #model: M | null = null;
  #scheduled = false;

  constructor() {
    super();
    const ctor = this.constructor as Styled;
    this.root = this.attachShadow({ mode: 'open', ...ctor.shadow });
    this.root.adoptedStyleSheets = sheetsOf(ctor);
  }

  /** 入力の初期値。渡されなかった項目はこの値になる。 */
  protected abstract defaults(): M;
  protected abstract render(): Child;
  /** 画面に入ったとき。listen() や addCleanup() はここで使う。 */
  protected connected(): void {}
  protected disconnected(): void {}
  /** DOM に反映したあと */
  protected updated(): void {}

  get model(): M {
    return (this.#model ??= this.defaults());
  }
  set model(value: Partial<M>) {
    const before = this.model;
    const next = { ...this.defaults(), ...value };
    this.#model = next;
    const keys = Object.keys({ ...before, ...next }) as (keyof M)[];
    if (keys.some((key) => !Object.is(before[key], next[key]))) this.requestUpdate();
  }

  /** 部品の中だけで持つ状態。value を変えると描き直す。 */
  protected state<T>(initial: T): State<T> {
    let current = initial;
    const changed = () => this.requestUpdate();
    return {
      get value() {
        return current;
      },
      set value(next: T) {
        if (Object.is(current, next)) return;
        current = next;
        changed();
      },
    };
  }

  /** 同じ区切りの中の変更を1回の描画にまとめる。 */
  requestUpdate(): void {
    if (this.#scheduled || !this.isConnected) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) this.#update();
    });
  }

  addController<C extends Controller>(controller: C): C {
    this.#controllers.push(controller);
    if (this.isConnected) controller.hostConnected?.();
    return controller;
  }

  /** 画面から外れたときに自動で外れる購読 */
  protected listen<K extends keyof DocumentEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: DocumentEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler as EventListener, options);
    this.addCleanup(() => target.removeEventListener(type, handler as EventListener, options));
  }
  protected addCleanup(task: () => void): void {
    this.#disposer.add(task);
  }

  /** 部品の外への知らせ。使う名前は UiEvents に足す。 */
  protected emit<K extends keyof UiEvents>(type: K, ...[detail]: UiEvents[K] extends void ? [] : [UiEvents[K]]): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  protected t(id: string, params?: Readonly<Record<string, string | number>>): string {
    return t(id, params);
  }
  protected find<T extends HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  connectedCallback(): void {
    for (const c of this.#controllers) c.hostConnected?.();
    this.connected();
    this.#update();
  }
  disconnectedCallback(): void {
    this.#disposer.dispose();
    for (const c of this.#controllers) c.hostDisconnected?.();
    this.disconnected();
  }
  /** 並べ替え（moveBefore）では後始末をしない */
  connectedMoveCallback(): void {}

  #update(): void {
    patch(this.root, this.render());
    this.updated();
    for (const c of this.#controllers) c.hostUpdated?.();
  }
}

export function define(...classes: (CustomElementConstructor & { readonly tag: string })[]): void {
  for (const c of classes) if (!customElements.get(c.tag)) customElements.define(c.tag, c);
}

declare global {
  /** 部品が出す知らせと、その中身。アプリ側でも宣言を足せる。 */
  interface UiEvents {
    /** 押された */
    'ui-activate': void;
    /** 値が変わった */
    'ui-change': string | boolean;
    /** 一覧で選ばれた（項目の key） */
    'ui-select': string;
    /** 閉じたい（閉じるかどうかは親が決める） */
    'ui-dismiss': void;
    /** 出した所の下の端（px） */
    'ui-placed': number;
  }
  type UiEventMap = { [K in keyof UiEvents]: CustomEvent<UiEvents[K]> };
  interface HTMLElementEventMap extends UiEventMap {}
}
