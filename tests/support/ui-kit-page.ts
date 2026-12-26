/** 空の窓に読み込む、基本クラスの試験用の部品 */
import { UiCollection, type CollectionModel } from '#ui-kit/collection';
import { Button, Checkbox, Choice, Select, TextField, Toast } from '#ui-kit/components';
import { Dock } from '#ui-kit/dock';
import { Menu } from '#ui-kit/menu';
import { define, UiElement } from '#ui-kit/element';
import { setMessages } from '#ui-kit/messages';
import { UiOverlay } from '#ui-kit/overlay';
import { h, patch, type Child } from '#ui-kit/vdom';

setMessages({});

class Probe extends UiElement<{ a: number; b: number }> {
  static readonly tag = 'test-probe';
  renders = 0;
  clicks = 0;
  protected defaults() {
    return { a: 0, b: 0 };
  }
  protected override connected(): void {
    this.listen(document, 'click', () => this.clicks++);
  }
  protected render(): Child {
    this.renders++;
    return `${this.model.a},${this.model.b}`;
  }
}

class Rows extends UiCollection<string> {
  static readonly tag = 'test-rows';
  static override readonly css = ':host { height: 300px; }';
  protected override readonly rowHeight = 20;
  protected override readonly selectable = true;
  protected defaults(): CollectionModel<string> {
    return { items: [], label: '行', selectedKey: null };
  }
  protected keyOf(item: string): string {
    return item;
  }
  protected renderItem(item: string): Child {
    return item;
  }
}

class Dialog extends UiOverlay {
  static readonly tag = 'test-dialog';
  protected defaults() {
    return {};
  }
  protected renderTitle(): string {
    return '確認';
  }
  protected renderBody(): Child {
    return h(Button, { model: { label: '中のボタン' } });
  }
}
define(Probe, Rows, Dialog);

Object.assign(window, { kit: { h, patch, Button, TextField, Checkbox, Choice, Select, Toast, Probe, Rows, Dialog, Dock, Menu } });
export type Kit = { h: typeof h; patch: typeof patch; Button: typeof Button; TextField: typeof TextField; Checkbox: typeof Checkbox; Choice: typeof Choice; Select: typeof Select; Toast: typeof Toast; Probe: typeof Probe; Rows: typeof Rows; Dialog: typeof Dialog; Dock: typeof Dock; Menu: typeof Menu };
