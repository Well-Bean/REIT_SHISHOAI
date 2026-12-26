/** どの画面でも使う部品 */
import { CONTROL_DEFAULTS, UiControl, type ControlModel } from './control.ts';
import { define, UiElement } from './element.ts';
import { UiOverlay } from './overlay.ts';
import { h, type Child } from './vdom.ts';

export interface ButtonModel extends ControlModel {
  look: 'primary' | 'plain' | 'dashed' | 'tool' | 'chip' | 'hero' | 'option';
  /** 押すたびに開閉するボタンの、いまの状態。null なら普通のボタン */
  pressed: boolean | null;
}

export class Button extends UiControl<ButtonModel> {
  static readonly tag = 'ui-button';
  static override readonly css = `
    button {
      width: 100%; padding: 0 22px; border-radius: 999px; border: 1px solid var(--border-strong);
      background: transparent; font-weight: 600; cursor: pointer; white-space: nowrap; transition: transform .12s;
    }
    button:active { transform: scale(.97); }
    button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
    button.tool { padding: 0 14px; font-size: 13px; }
    /* 画面でいちばん大事な1手（今日の段取りの手前の1枚など） */
    button.hero { min-height: 56px; padding: 0 32px; border: 0; background: var(--accent); color: var(--accent-text); font-size: 17px; font-weight: 800; }
    /* 入力欄の下に並べる小さな札（AI・モデル・権限など）。押すとその場で開く */
    button.chip { min-height: 34px; padding: 0 14px; font-size: 13px; font-weight: 400; color: var(--text-muted); border-color: var(--border); }
    button.chip:hover, button.chip[aria-pressed=true] { color: var(--text); border-color: var(--accent); }
    /* 縦に並べて1つ選ぶ行（モデルの一覧など） */
    button.option { min-height: 38px; padding: 0 14px; border-color: transparent; border-radius: 12px; font-size: 14px; font-weight: 400; text-align: left; overflow: hidden; text-overflow: ellipsis; }
    button.option:hover { border-color: var(--border-strong); }
    button[aria-pressed=true] { border-color: var(--accent); background: var(--panel-raised); }
    button.dashed { border-style: dashed; border-radius: var(--radius); color: var(--text-muted); font-weight: 400; }
  `;
  protected defaults(): ButtonModel {
    return { ...CONTROL_DEFAULTS, look: 'plain', pressed: null };
  }
  protected render(): Child {
    const { label, look, pressed } = this.model;
    const attrs = { type: 'button', 'aria-pressed': pressed === null ? null : String(pressed), ...this.controlAttrs() };
    return h('button', { class: look, attrs, on: { click: () => this.activate() } }, label);
  }
}

export interface StepsModel {
  /** 手順全体の名前（読み上げ用） */
  label: string;
  items: readonly string[];
  /** いまの手順の番号（0 から） */
  current: number;
}

/** 手順の表示（CMP-22）。済んだ手順と今の手順に色を付け、今の手順を aria-current="step" で示す。 */
export class Steps extends UiElement<StepsModel> {
  static readonly tag = 'ui-steps';
  static override readonly css = `
    :host { display: block; }
    /* 決定案の段階表示（.steps3）：番号の丸と細い線。済んだ段は ✓ */
    ol { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin: 0; padding: 0; list-style: none; font-size: 13px; color: var(--text-muted); }
    li { display: flex; align-items: center; gap: 8px; }
    li + li::before { content: ''; width: 40px; height: 1px; margin-right: 2px; background: var(--border); }
    i {
      display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; box-sizing: border-box;
      border: 1px solid var(--border); border-radius: 50%; font: normal 12px var(--font-mono);
    }
    i::before { content: attr(data-mark); }
    li.done i { border-color: var(--accent); color: var(--accent); }
    li[aria-current] { color: var(--text); font-weight: 800; }
    li[aria-current] i { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
  `;
  protected defaults(): StepsModel {
    return { label: '', items: [], current: 0 };
  }
  protected render(): Child {
    const { label, items, current } = this.model;
    return h(
      'ol',
      { attrs: { 'aria-label': label } },
      items.map((item, i) =>
        h(
          'li',
          { key: String(i), class: i < current ? 'done' : '', attrs: { 'aria-current': i === current ? 'step' : null } },
          // 番号と ✓ は見た目だけ（読み上げと文字には入れない）
          h('i', { attrs: { 'aria-hidden': 'true', 'data-mark': i < current ? '✓' : String(i + 1) } }),
          item,
        ),
      ),
    );
  }
}

export interface TextFieldModel extends ControlModel {
  value: string;
  placeholder: string;
  maxLength: number;
  multiline: boolean;
  /** 複数行の欄を、置いた場所いっぱいに広げる */
  fill: boolean;
  /** 入れた文字を伏せる */
  secret: boolean;
  /** 入力の下に出す誤り */
  error: string;
}

/** 文字を入れる欄。変換中の Enter では送らない。複数行では Ctrl／⌘＋Enter で送る。 */
export class TextField extends UiControl<TextFieldModel> {
  static readonly tag = 'ui-text-field';
  static override readonly css = `
    :host { display: block; }
    label { display: block; font-size: 13px; color: var(--text-muted); margin-bottom: 6px; }
    label.hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    input, textarea {
      width: 100%; padding: 10px 14px; background: transparent; resize: none;
      border: 1px solid var(--border-strong); border-radius: var(--radius);
    }
    textarea { display: block; border: 0; field-sizing: content; min-height: 64px; max-height: 220px; line-height: 1.6; }
    textarea.fill { flex: 1; field-sizing: fixed; max-height: none; border: 1px solid var(--border-strong); font-family: var(--font-mono); font-size: 14px; line-height: 1.8; }
    ::placeholder { color: var(--text-muted); opacity: 1; }
    .error { color: var(--danger); font-size: 13px; margin: 6px 0 0; }
  `;
  protected defaults(): TextFieldModel {
    return { ...CONTROL_DEFAULTS, value: '', placeholder: '', maxLength: 20000, multiline: false, fill: false, secret: false, error: '' };
  }
  protected render(): Child {
    const { label, value, placeholder, maxLength, multiline, fill, secret, error } = this.model;
    return [
      h('label', { class: multiline ? 'hidden' : '', attrs: { for: 'field' } }, label),
      h(multiline ? 'textarea' : 'input', {
        class: fill ? 'fill' : '',
        attrs: {
          ...this.controlAttrs(),
          id: 'field',
          ...(secret && { type: 'password', autocomplete: 'off' }),
          placeholder,
          maxlength: maxLength,
          'aria-invalid': error ? 'true' : null,
          'aria-describedby': error ? 'error' : null,
        },
        props: { value },
        on: {
          input: (e) => this.emit('ui-change', (e.currentTarget as HTMLInputElement).value),
          keydown: (e) => {
            if (e.key !== 'Enter' || e.isComposing || (multiline && !e.ctrlKey && !e.metaKey)) return;
            e.preventDefault();
            this.activate();
          },
        },
      }),
      error && h('p', { class: 'error', attrs: { id: 'error', role: 'alert' } }, error),
    ];
  }
}

export interface CheckboxModel extends ControlModel {
  checked: boolean;
}

export class Checkbox extends UiControl<CheckboxModel> {
  static readonly tag = 'ui-checkbox';
  static override readonly css = `
    label { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
    input { width: 18px; height: 18px; min-height: 18px; accent-color: var(--accent); }
  `;
  protected defaults(): CheckboxModel {
    return { ...CONTROL_DEFAULTS, checked: false };
  }
  protected render(): Child {
    return h(
      'label',
      null,
      h('input', {
        attrs: { type: 'checkbox', ...this.controlAttrs() },
        props: { checked: this.model.checked },
        on: { change: (e) => this.emit('ui-change', (e.currentTarget as HTMLInputElement).checked) },
      }),
      this.model.label,
    );
  }
}

export interface Option {
  value: string;
  label: string;
}

export interface SelectModel extends ControlModel {
  value: string;
  options: readonly Option[];
}

/** 多い選択肢から1つを選ぶ。見えている値はいつも model に従うので、断られた変更は元に戻る。 */
export class Select extends UiControl<SelectModel> {
  static readonly tag = 'ui-select';
  static override readonly css = `
    label { display: block; font-size: 13px; color: var(--text-muted); margin-bottom: 6px; }
    select { width: 100%; padding: 0 12px; background: var(--panel); border: 1px solid var(--border-strong); border-radius: var(--radius); cursor: pointer; text-overflow: ellipsis; }
  `;
  protected defaults(): SelectModel {
    return { ...CONTROL_DEFAULTS, value: '', options: [] };
  }
  protected render(): Child {
    return [
      h('label', { attrs: { for: 'field' } }, this.model.label),
      h(
        'select',
        {
          attrs: { ...this.controlAttrs(), id: 'field' },
          on: {
            mousedown: (e) => this.inactive && e.preventDefault(),
            keydown: (e) => this.inactive && e.key !== 'Tab' && e.preventDefault(),
            change: (e) => {
              const { value } = e.currentTarget as HTMLSelectElement;
              this.updated();
              if (!this.inactive) this.emit('ui-change', value);
            },
          },
        },
        this.model.options.map((o) => h('option', { key: o.value, attrs: { value: o.value } }, o.label)),
      ),
    ];
  }
  protected override updated(): void {
    this.find<HTMLSelectElement>('select')!.value = this.model.value;
  }
}

export interface ChoiceModel extends ControlModel {
  value: string;
  look: 'pills' | 'cards';
  options: readonly (Option & { detail?: string })[];
}

/** 少ない選択肢から1つを選ぶ。矢印キーの動きはブラウザのラジオボタンに任せる。 */
export class Choice extends UiControl<ChoiceModel> {
  static readonly tag = 'ui-choice';
  static override readonly css = `
    fieldset { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; border: 0; }
    legend { float: left; padding: 0; margin-right: 6px; font-size: 13px; color: var(--text-muted); }
    label { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 18px; border: 1px solid var(--border-strong); border-radius: 999px; cursor: pointer; }
    label:has(:checked) { border-color: var(--accent); }
    input { margin: 0; accent-color: var(--accent); }
    /* 決定案の選ぶカード（.opt）：選んだカードは差し色の縁と光、右上に ✓ */
    .cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
    .cards legend { float: none; margin-bottom: 12px; }
    .cards label {
      position: relative; align-items: start; padding: 18px 44px 18px 20px; min-height: 120px; box-sizing: border-box;
      border-color: var(--border); border-radius: 18px; background: var(--panel); line-height: 1.7;
    }
    .cards label:has(:checked) { box-shadow: 0 0 0 1px var(--accent), 0 0 40px color-mix(in srgb, var(--accent) 16%, transparent); }
    .cards label:has(:checked)::after {
      content: '✓'; position: absolute; right: 16px; top: 14px; width: 24px; height: 24px; border-radius: 50%;
      display: flex; align-items: center; justify-content: center; background: var(--accent); color: var(--accent-text); font-size: 13px; font-weight: 800;
    }
    .cards label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
    .cards input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
    .cards b { font-size: 16px; }
    b { display: block; }
    small { color: var(--text-muted); font-size: 13px; }
  `;
  protected defaults(): ChoiceModel {
    return { ...CONTROL_DEFAULTS, value: '', look: 'pills', options: [] };
  }
  protected render(): Child {
    const { label, value, look, options } = this.model;
    return h(
      'fieldset',
      { class: look, attrs: this.controlAttrs() },
      h('legend', null, label),
      options.map((o) =>
        h(
          'label',
          { key: o.value },
          h('input', {
            attrs: { type: 'radio', name: 'choice' },
            props: { checked: o.value === value },
            on: { change: () => this.emit('ui-change', o.value) },
          }),
          o.detail ? h('span', null, h('b', null, o.label), h('small', null, o.detail)) : o.label,
        ),
      ),
    );
  }
}

/** 短い知らせ。6秒たつと閉じたい知らせを出す。出した所の下の端を ui-placed で伝える（手前に出る画面が、知らせを隠さないように）。 */
export class Toast extends UiOverlay<{ text: string }> {
  static readonly tag = 'ui-toast';
  static override readonly modal = false;
  static override readonly css = `
    dialog {
      inset: 8px 0 auto; margin: 0 auto; width: fit-content; max-width: min(560px, calc(100vw - 40px)); overflow-wrap: anywhere;
      padding: 14px 20px; border-width: 1px; border-radius: var(--radius); pointer-events: none;
    }
    dialog::backdrop { display: none; }
  `;
  protected defaults(): { text: string } {
    return { text: '' };
  }
  protected renderTitle(): string {
    return '';
  }
  protected renderBody(): Child {
    return this.model.text;
  }
  protected override updated(): void {
    super.updated();
    this.emit('ui-placed', Math.ceil(this.find('dialog')!.getBoundingClientRect().bottom));
  }
  protected override connected(): void {
    super.connected();
    const timer = setTimeout(() => this.emit('ui-dismiss'), 6000);
    this.addCleanup(() => clearTimeout(timer));
  }
}

define(Button, Steps, TextField, Checkbox, Select, Choice, Toast);
