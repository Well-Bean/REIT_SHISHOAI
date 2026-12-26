/** 変更の中身。許可の判断に使うので、長い行も折り返して全部見せる。 */
import type { FileDiff } from '#contracts/dto';
import { UiCollection, type CollectionModel } from '#ui-kit/collection';
import { define } from '#ui-kit/element';
import type { Child } from '#ui-kit/vdom';

export interface DiffRow {
  kind: 'file' | 'added' | 'removed' | 'same' | 'gap';
  text: string;
}

const KINDS: Readonly<Record<string, DiffRow['kind']>> = { '+': 'added', '-': 'removed', '@': 'gap' };

export class DiffView extends UiCollection<DiffRow> {
  static readonly tag: string = 'app-diff-view';
  static override readonly css: string = `
    :host { border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-bg); overflow: hidden; display: flex; }
    .list { flex: 1; height: auto; padding: 12px 16px; font: 13px/1.7 var(--font-mono); }
    .list.auto > .item { contain-intrinsic-size: auto 22px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .file { color: var(--text-muted); }
    .added { color: var(--added); }
    .removed { color: var(--removed); }
  `;
  protected override readonly listRole = 'group';

  protected defaults(): CollectionModel<DiffRow> {
    return { items: [], label: this.t('changes.label'), selectedKey: null };
  }
  protected keyOf(_row: DiffRow, index: number): string {
    return String(index);
  }
  protected override itemClass(row: DiffRow): string {
    return row.kind;
  }
  protected renderItem(row: DiffRow): Child {
    return row.kind === 'gap' ? this.t('changes.gap') : showInvisible(row.text) || ' ';
  }
  /** FileDiff から行に直す */
  static rows(files: readonly FileDiff[], title: (file: FileDiff) => string): DiffRow[] {
    return files.flatMap((file) => [
      { kind: 'file' as const, text: title(file) },
      ...file.lines.map((text): DiffRow => ({ kind: KINDS[text[0] ?? ''] ?? 'same', text })),
    ]);
  }
}
define(DiffView);

/** 並びを逆に見せる文字や見えない文字で、許可する中身をごまかせないようにする。 */
export function showInvisible(text: string): string {
  return text.replace(/(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`);
}
