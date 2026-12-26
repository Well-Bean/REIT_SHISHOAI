/** 変更点の面（CMP-15）。会話全体か依頼ごとに、変えたファイルと中身を見て、元に戻せる。 */
import type { FileChange } from '#contracts/dto';
import { UiCollection, type CollectionModel } from '#ui-kit/collection';
import { Button, Select } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import { DiffView, showInvisible, type DiffRow } from './diff-view.ts';

export class FileList extends UiCollection<FileChange> {
  static readonly tag = 'app-file-list';
  static override readonly css = `
    :host { max-height: 34%; flex: none; display: flex; }
    .list { flex: 1; height: auto; }
    .list.auto > .item { display: flex; gap: 8px; align-items: center; min-height: 36px; padding: 4px 10px; border-radius: 10px; cursor: pointer; font-size: 13px; contain-intrinsic-size: auto 36px; }
    .item[aria-selected=true] { background: var(--panel-raised); }
    .item.active { outline: 2px solid var(--accent); outline-offset: -2px; }
    .path { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .added { color: var(--added); }
    .removed { color: var(--removed); }
  `;
  protected override readonly selectable = true;

  protected defaults(): CollectionModel<FileChange> {
    return { items: [], label: this.t('changes.files'), selectedKey: null };
  }
  protected keyOf(file: FileChange): string {
    return file.path;
  }
  protected renderItem(file: FileChange): Child {
    return [
      h('span', { class: 'path' }, showInvisible(this.t(`diff.${file.change}`, { ファイル: file.path }))),
      !file.hidden && h('span', { class: 'added' }, `+${file.added}`),
      !file.hidden && h('span', { class: 'removed' }, `−${file.removed}`),
    ];
  }
}

const LINE_MAX = 2000;

/** 見えている行だけを作る、長い差分のための見せ方。行は折り返さず、横に送る */
export class LongDiffView extends DiffView {
  static override readonly tag: string = 'app-long-diff-view';
  static override readonly css: string = `
    :host { flex: 1; }
    .list { padding: 0; }
    .list.rows > .item { right: auto; min-width: 100%; width: max-content; overflow: visible; padding: 0 12px; white-space: pre; }
    .gap { color: var(--text-muted); }
  `;
  protected override readonly rowHeight = 22;

  protected override renderItem(row: DiffRow): Child {
    return super.renderItem(row.text.length > LINE_MAX ? { ...row, text: `${row.text.slice(0, LINE_MAX)}…` } : row);
  }
}

export interface ChangesModel {
  /** null は読込中 */
  files: readonly FileChange[] | null;
  /** 記録のある依頼 */
  turns: readonly { turnNo: number; text: string }[];
  /** null は会話全体 */
  turnNo: number | null;
  /** AI が動いている間は戻せない */
  busy: boolean;
}

declare global {
  interface UiEvents {
    /** 見る範囲を変えたい（null は会話全体） */
    'app-turn': number | null;
    /** この依頼の前まで戻したい */
    'app-revert': number;
    /** ファイルを既定のアプリで開きたい */
    'app-open-file': string;
  }
}

export class ChangesPane extends UiElement<ChangesModel> {
  static readonly tag = 'app-changes-pane';
  static override readonly css = `
    :host { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 10px; }
    h2 { margin: 0; font-size: 16px; }
    p { margin: 0; font-size: 13px; color: var(--text-muted); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  `;
  readonly #path = this.state<string | null>(null);

  protected defaults(): ChangesModel {
    return { files: null, turns: [], turnNo: null, busy: false };
  }
  protected render(): Child {
    const { files, turns, turnNo, busy } = this.model;
    const file = files?.find((f) => f.path === this.#path.value) ?? files?.[0];
    const back = turnNo ?? turns[0]?.turnNo;
    return [
      h('h2', null, this.t('changes.title')),
      h(Select, {
        key: 'range',
        model: {
          label: this.t('changes.range'),
          value: String(turnNo ?? ''),
          options: [{ value: '', label: this.t('changes.all') }, ...turns.map((x) => ({ value: String(x.turnNo), label: `${x.turnNo}. ${x.text}` }))],
        },
        on: { 'ui-change': (e) => this.emit('app-turn', e.detail ? Number(e.detail) : null) },
      }),
      !files?.length && h('p', { key: 'none', attrs: { role: 'status' } }, this.t(files ? 'changes.none' : 'screen.loading')),
      files && file && h(FileList, { key: 'files', model: { items: files, selectedKey: file.path }, on: { 'ui-select': (e) => (this.#path.value = e.detail) } }),
      file && (file.hidden ? h('p', { key: 'hidden' }, this.t('changes.hidden')) : h(LongDiffView, { key: `diff-${file.path}`, model: { items: rowsOf(file) } })),
      h(
        'div',
        { key: 'actions', class: 'actions' },
        file &&
          file.change !== 'delete' &&
          h(Button, { key: 'open', model: { label: this.t('changes.open'), look: 'tool' }, on: { 'ui-activate': () => this.emit('app-open-file', file.path) } }),
        back !== undefined &&
          h(Button, {
            key: 'revert',
            model: { label: this.t(turnNo === null ? 'changes.revertAll' : 'changes.revertTurn'), look: 'tool', disabled: busy || !file },
            on: { 'ui-activate': () => this.emit('app-revert', back) },
          }),
      ),
    ];
  }
}
define(FileList, LongDiffView, ChangesPane);

const known = new WeakMap<FileChange, DiffRow[]>();
/** 1万行を、描くたびに作り直さない */
function rowsOf(file: FileChange): DiffRow[] {
  const rows = known.get(file) ?? DiffView.rows([file], () => '').slice(1);
  known.set(file, rows);
  return rows;
}
