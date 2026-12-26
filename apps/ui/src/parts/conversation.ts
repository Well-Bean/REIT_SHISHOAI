/** 会話の流れ。AI の文は Markdown を決まった部品に直して出す（HTML としては読まない）。 */
import { UiCollection, type CollectionModel } from '#ui-kit/collection';
import { StickToBottom } from '#ui-kit/controllers';
import { define } from '#ui-kit/element';
import { MARKDOWN_CSS, parseMarkdown, renderMarkdown, type MdBlock } from '#ui-kit/markdown';
import { h, type Child } from '#ui-kit/vdom';
import { errorText } from '../app-store.ts';
import { AppError, ERRORS, type ErrorCode } from '#contracts/errors';
import type { ProviderId } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { PanelProgress } from './panel-progress.ts';
import { serviceUrls, type FoundLink, type ServiceLink } from '../service-urls.ts';
import type { TimelineItem } from '../timeline.ts';

declare global {
  interface UiEvents {
    /** 会話に出たサービスのリンクを、作業空間で開きたい */
    'app-service-link': FoundLink;
    /** 横の窓の会話の1行のボタン（右の画面に書いた・書けなかった、D-71） */
    'app-panel-note': PanelNoteItem;
    /** 横の窓で、AI の問いの答えを押した（D-76③） */
    'app-panel-answer': string;
  }
}

export type PanelNoteItem = Extract<TimelineItem, { type: 'wrote' | 'blocked' }>;

interface ConversationModel extends CollectionModel<TimelineItem> {
  ai: string;
  aiName: (provider: ProviderId) => string;
  /** 同時に動かせる会話の数（MSG-W-010） */
  limit: number;
  /** リンクを作業空間で開けるサービス（D-70③） */
  services: readonly ServiceLink[];
  /** 書いている途中の返事は、リンクもまだ途中なのでボタンを出さない */
  writing: boolean;
  /** 横の窓か。普段の会話の画面では、右の画面に書いた印を文だけで出す */
  beside: boolean;
}

export class Conversation extends UiCollection<TimelineItem, ConversationModel> {
  static readonly tag = 'app-conversation';
  static override readonly css = MARKDOWN_CSS + `
    :host { flex: 1; }
    .item { padding: 8px 4px; line-height: 1.8; overflow-wrap: anywhere; white-space: pre-wrap; }
    .item.assistant { white-space: normal; }
    .user { display: flex; justify-content: flex-end; }
    .user > p { margin: 0; max-width: 80%; padding: 10px 18px; border-radius: var(--radius); background: var(--panel-raised); }
    .links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .name { display: block; font-size: 12px; color: var(--text-muted); }
    .note { color: var(--text-muted); font-size: 13px; }
    .line { margin: 0 0 8px; }
    .item.asked { margin: 4px 0; padding: 14px 16px; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border)); border-radius: var(--radius); }
    .asked > .line { font-weight: 700; }
    .answers { display: flex; flex-wrap: wrap; gap: 8px; }
    .error { color: var(--danger); }
    .empty { height: 100%; display: grid; place-content: center; text-align: center; color: var(--text-muted); white-space: pre-line; line-height: 1.8; }
  `;
  protected override readonly listRole = 'log';

  constructor() {
    super();
    this.addController(this.#stick);
  }
  readonly #stick = new StickToBottom(() => this.viewport);
  #sending = false;
  /** 自分が送ったら、上を読んでいても、送った文と進み具合が見える所へ戻す */
  protected override updated(): void {
    super.updated();
    const last = this.model.items.at(-1);
    const sending = last?.type === 'progress' && last.progress.now === 'send';
    if (sending && !this.#sending) this.#stick.stick();
    this.#sending = sending;
  }
  /** 書いている途中は文が伸びるだけなので、同じ文なら読み直さない */
  readonly #parsed = new Map<string, { text: string; blocks: MdBlock[] }>();
  #markdown(key: string, text: string): MdBlock[] {
    const known = this.#parsed.get(key);
    if (known?.text === text) return known.blocks;
    const blocks = parseMarkdown(text);
    this.#parsed.set(key, { text, blocks });
    if (this.#parsed.size > 500) this.#parsed.delete(this.#parsed.keys().next().value!);
    return blocks;
  }
  protected defaults(): ConversationModel {
    return { items: [], label: this.t('thread.log'), selectedKey: null, ai: '', aiName: () => 'AI', limit: 3, services: [], writing: false, beside: false };
  }
  protected keyOf(item: TimelineItem): string {
    return item.key;
  }
  protected override itemClass(item: TimelineItem): string {
    if (item.type === 'user' || item.type === 'assistant' || item.type === 'error' || item.type === 'asked') return item.type;
    return 'note';
  }
  protected override renderEmpty(): Child {
    return h('div', { class: 'empty' }, this.t('thread.empty'));
  }
  /** 返事に出たサービスのリンク。押したときだけ、その作業空間の画面を開く。同じサービスが並ぶときは道も見せる */
  #links(item: TimelineItem & { type: 'assistant' }): Child {
    const { services, writing, items } = this.model;
    if (writing && items.findLast((x) => x.type !== 'progress') === item) return null;
    const links = serviceUrls(item.text, services);
    if (links.length === 0) return null;
    return h(
      'div',
      { class: 'links' },
      links.map((link) => {
        const { pathname } = new URL(link.url);
        const several = links.some((x) => x !== link && x.service === link.service);
        const label = this.t('conversation.open', { サービス名: link.name }) + (several ? `（${pathname.slice(0, 40)}）` : '');
        return h(Button, { key: link.url, model: { label, look: 'chip' }, on: { 'ui-activate': () => this.emit('app-service-link', link) } });
      }),
    );
  }
  /** 右の画面に書いた・書けなかった（FR-62）。道具の名前と ID は出さない */
  #panelNote(item: PanelNoteItem): Child {
    const { beside, writing, items } = this.model;
    const button = (label: string, look: 'chip' | 'tool' = 'chip') => beside && h(Button, { model: { label, look }, on: { 'ui-activate': () => this.emit('app-panel-note', item) } });
    if (item.type === 'wrote') {
      const text = this.t('panel.wrote', { 種類: this.t(`panel.draft.${item.kind}`) });
      return beside ? button(text) : text;
    }
    if (item.reason === 'growth') return [h('p', { class: 'line' }, this.t('MSG-I-048')), button(this.t('panel.growth'))];
    if (item.reason === 'not_linked') return this.t('panel.unlinked');
    // 返事の途中と、もう次の話をしたあとは「もう一度書く」を出さない
    const after = items.slice(items.indexOf(item) + 1).some((x) => x.type === 'user');
    return [h('p', { class: 'line' }, this.t('MSG-E-051')), !writing && !after && button(this.t('panel.writeAgain'))];
  }
  protected renderItem(item: TimelineItem): Child {
    switch (item.type) {
      case 'wrote':
      case 'blocked':
        return this.#panelNote(item);
      case 'asked': {
        const { ask, open } = item;
        const { beside, writing } = this.model;
        return [
          h('p', { class: 'line' }, ask.question),
          h(
            'div',
            { class: 'answers', attrs: { role: 'group', 'aria-label': ask.question } },
            ask.choices.map((text) => h(Button, { key: text, model: { label: text, look: 'chip', disabled: !beside || !open || writing }, on: { 'ui-activate': () => this.emit('app-panel-answer', text) } })),
          ),
        ];
      }
      case 'user':
        return h('p', { attrs: { 'aria-label': this.t('thread.you') } }, item.text);
      case 'assistant':
        return [h('span', { class: 'name' }, this.model.ai), h('div', { class: 'md' }, renderMarkdown(this.#markdown(item.key, item.text))), this.#links(item)];
      case 'tool':
        return `${item.name}：${item.summary}`;
      case 'changed':
        return this.t('thread.changed', { 件数: item.count });
      case 'decision':
        return this.t(`thread.${item.approved ? 'approved' : 'denied'}${item.byUser ? '' : 'ByPolicy'}`);
      case 'model':
        if (item.gone) return this.t('MSG-W-006', { モデル: item.gone, 'AI 名': this.model.ai });
        return this.t('model.changed', { モデル: item.model ?? this.t('model.default'), 深さ: this.t(`effort.${item.effort}`) });
      case 'handoff':
        return this.t('handoff.from', { 'AI 名': this.model.aiName(item.from), 題名: item.title });
      case 'git': {
        const { done } = item;
        if (done.op === 'revert') return this.t('MSG-I-011', { 件数: done.files });
        if (done.op === 'commit') return this.t('MSG-I-013', { 短いハッシュ: done.commit });
        if (done.op === 'push') return this.t('git.pushed', { 送り先: done.remote, ブランチ: done.branch });
        return this.t(done.create ? 'git.created' : 'git.switched', { ブランチ: done.branch });
      }
      case 'progress':
        return h(PanelProgress, { model: { progress: item.progress, ai: this.model.ai } });
      case 'queued':
        return this.t('MSG-W-010', { 上限: this.model.limit });
      case 'stopped':
        return this.t(item.byUser ? 'thread.stoppedByUser' : 'thread.stoppedByRestart');
      case 'error': {
        const code: ErrorCode = Object.hasOwn(ERRORS, item.code) ? (item.code as ErrorCode) : 'ERR-900';
        return errorText(new AppError(code), { 'AI 名': this.model.ai, ...item.params });
      }
    }
  }
}
define(Conversation);
