/** 左の一覧。プロジェクトと、その会話を1列に並べる。 */
import type { Thread } from '#contracts/dto';
import { UiCollection, type CollectionModel } from '#ui-kit/collection';
import { define } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';

export type ThreadListItem = { type: 'project'; id: string; name: string } | { type: 'thread'; thread: Thread; ai: string };

export class ThreadList extends UiCollection<ThreadListItem> {
  static readonly tag = 'app-thread-list';
  static override readonly css = `
    :host { flex: 1; }
    .item { border-radius: 12px; padding: 0 14px; cursor: pointer; display: flex; flex-direction: column; justify-content: center; gap: 2px; }
    .item.active { outline: 2px solid var(--accent); outline-offset: -2px; }
    .list:not(:focus-visible) .item.active { outline: none; }
    .item[aria-selected=true] { background: var(--panel-raised); }
    .project { color: var(--text-muted); font-size: 13px; }
    .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .thread { padding-left: 26px; }
    .thread.unread::before { content: ''; position: absolute; left: 10px; top: 22px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
    .meta { font-size: 12px; color: var(--text-muted); }
  `;
  protected override readonly rowHeight = 56;
  protected override readonly selectable = true;

  protected defaults(): CollectionModel<ThreadListItem> {
    return { items: [], label: this.t('list.label'), selectedKey: null };
  }
  protected keyOf(item: ThreadListItem): string {
    return item.type === 'project' ? item.id : item.thread.id;
  }
  protected override itemClass(item: ThreadListItem): string {
    return item.type === 'project' ? 'project' : item.thread.unread ? 'thread unread' : 'thread';
  }
  protected renderItem(item: ThreadListItem): Child {
    if (item.type === 'project') return h('span', { class: 'title' }, item.name);
    const { title, status } = item.thread;
    return [h('span', { class: 'title' }, title), h('span', { class: 'meta' }, `${item.ai} ・ ${this.t(`status.${status}`)}`)];
  }
}
define(ThreadList);
