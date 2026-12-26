/**
 * ターミナルの面（FR-38）。xterm を使う唯一の場所。打つのは人だけで、AI の文はここに流れない。
 * 画面の CSP は style 要素と style 属性を断るので、xterm が作るものを同じ働きの安全な形に置き換える。
 */
import { Terminal } from '@xterm/xterm';
import xtermCss from '@xterm/xterm/css/xterm.css';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';
import type { TerminalClient, TerminalSession, TerminalSize } from '../terminal-client.ts';

interface TerminalModel {
  threadId: string;
  client: TerminalClient | null;
}

export class TerminalView extends UiElement<TerminalModel> {
  static readonly tag = 'app-terminal-view';
  static override readonly css = `
    ${xtermCss}
    :host { display: block; min-height: 0; background: var(--code-bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 4px 8px 12px; overflow: hidden; }
    .screen { height: 100%; }
  `;
  #terminal: Terminal | null = null;
  #session: TerminalSession | null = null;
  #started = false;
  #opening = false;

  protected defaults(): TerminalModel {
    return { threadId: '', client: null };
  }
  protected render(): Child {
    return h('div', { class: 'screen', attrs: { role: 'region', 'aria-label': this.t('terminal.title') } });
  }

  protected override updated(): void {
    if (this.#terminal) return;
    const styles = getComputedStyle(this);
    const token = (name: string) => styles.getPropertyValue(`--${name}`).trim();
    const terminal = new Terminal({
      fontFamily: token('font-mono'),
      fontSize: 13,
      scrollback: 5000,
      // スキンの背景が明るくても読めるようにする
      minimumContrastRatio: 4.5,
      theme: { background: token('code-bg'), foreground: token('text'), cursor: token('accent'), selectionBackground: token('panel-raised') },
      // 出力に仕込まれたリンクは開かない
      linkHandler: { activate() {} },
    });
    this.#terminal = terminal;
    withStyleSheets(this.root, () => terminal.open(this.find('.screen')!));
    terminal.textarea?.setAttribute('aria-label', this.t('terminal.input'));
    terminal.attachCustomKeyEventHandler((e) => {
      // Windows の習慣に合わせる。選んでいれば Ctrl+C はコピー、Ctrl+V は貼り付け
      const key = e.ctrlKey && !e.altKey && !e.metaKey ? e.key.toLowerCase() : '';
      return !(key === 'v' || (key === 'c' && terminal.hasSelection()));
    });
    terminal.onData((data) => {
      if (this.#session) this.#session.write(data);
      else if (data === '\r') void this.#open();
    });
    const observer = new ResizeObserver(() => this.#fit());
    observer.observe(this);
    this.addCleanup(() => {
      observer.disconnect();
      this.#session?.close();
      this.#session = null;
      this.#terminal = null;
      this.#started = false;
      terminal.dispose();
    });
  }

  /** 置いた場所に入る文字数に合わせる。隠れている間は変えない */
  #fit(): void {
    const terminal = this.#terminal;
    const cells = this.find('.xterm-screen')?.getBoundingClientRect();
    const box = this.find('.screen')!.getBoundingClientRect();
    if (!terminal || !cells?.width || !box.width) return;
    const size: TerminalSize = {
      cols: Math.max(20, Math.floor((box.width - 14) / (cells.width / terminal.cols))),
      rows: Math.max(2, Math.floor(box.height / (cells.height / terminal.rows))),
    };
    if (size.cols !== terminal.cols || size.rows !== terminal.rows) {
      terminal.resize(size.cols, size.rows);
      this.#session?.resize(size);
    }
    // 最初の大きさが決まってから、シェルを起こす
    if (!this.#started) void this.#open();
  }

  async #open(): Promise<void> {
    const terminal = this.#terminal;
    const { client, threadId } = this.model;
    if (!terminal || !client || this.#opening) return;
    this.#started = this.#opening = true;
    const size = { cols: terminal.cols, rows: terminal.rows };
    let ended = false;
    const tell = (text: string) => this.#terminal === terminal && terminal.write(`\r\n${text}\r\n`);
    try {
      const session = await client.open(threadId, size, {
        output: (text, done) => (this.#terminal === terminal ? terminal.write(text, done) : done()),
        exit: () => {
          ended = true;
          this.#session = null;
          tell(this.t('terminal.ended'));
        },
      });
      // 開くのを待つ間に、面を閉じたか、終わっていた
      if (this.#terminal !== terminal) session.close();
      else if (!ended) {
        this.#session = session;
        if (terminal.cols !== size.cols || terminal.rows !== size.rows) session.resize({ cols: terminal.cols, rows: terminal.rows });
      }
    } catch (error) {
      tell(errorText(error));
      tell(this.t('terminal.ended'));
    } finally {
      this.#opening = false;
    }
  }
}
define(TerminalView);

/** 文字の行の色は style 属性で付けられる。同じ働きで CSP に合う cssText に置き換える */
HTMLSpanElement.prototype.setAttribute = function (name, value) {
  if (name === 'style') this.style.cssText = value;
  else Element.prototype.setAttribute.call(this, name, value);
};

/** xterm は開くとき（同期）に style 要素を作る。その間だけ、adoptedStyleSheets に書く代わりの要素を渡す */
function withStyleSheets(root: ShadowRoot, work: () => void): void {
  const create = document.createElement.bind(document) as (tag: string, options?: ElementCreationOptions) => HTMLElement;
  const replace = (tag: string, options?: ElementCreationOptions): HTMLElement => {
    if (tag !== 'style') return create(tag, options);
    const sheet = new CSSStyleSheet();
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    const stand = create('template');
    Object.defineProperty(stand, 'textContent', { set: (css: string) => sheet.replaceSync(css) });
    stand.remove = () => {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
      Element.prototype.remove.call(stand);
    };
    return stand;
  };
  document.createElement = replace as typeof document.createElement;
  try {
    work();
  } finally {
    delete (document as Partial<Document>).createElement;
  }
}
