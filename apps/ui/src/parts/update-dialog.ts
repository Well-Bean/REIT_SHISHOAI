/** 新しい版のお知らせ（MSG-I-008、FR-1、D-19）。自動では入れ替えず、公式のダウンロードページへ案内するだけ */
import type { UpdateInfo } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';

interface UpdateModel {
  update: UpdateInfo | null;
  open: () => Promise<void>;
  later: () => Promise<void>;
}

export class UpdateDialog extends UiOverlay<UpdateModel> {
  static readonly tag = 'app-update-dialog';
  static override readonly css = `
    ul { margin: 0; padding-left: 20px; line-height: 1.8; }
    p { margin: 12px 0 0; color: var(--text-muted); line-height: 1.7; }
  `;

  protected defaults(): UpdateModel {
    return { update: null, open: async () => {}, later: async () => {} };
  }
  protected renderTitle(): string {
    return this.t('MSG-I-008', { 版: this.model.update?.version ?? '' });
  }
  protected renderBody(): Child {
    const update = this.model.update;
    if (!update) return null;
    return [
      update.notes.length > 0 && h('ul', { key: 'notes' }, update.notes.map((note, i) => h('li', { key: String(i) }, note))),
      h('p', { key: 'how' }, this.t(update.critical ? 'update.critical' : 'update.how')),
    ];
  }
  protected override renderActions(): Child {
    return [
      h(Button, { key: 'later', model: { label: this.t('update.later') }, on: { 'ui-activate': () => void this.model.later() } }),
      h(Button, { key: 'open', model: { label: this.t('update.open'), look: 'primary' }, on: { 'ui-activate': () => void this.model.open() } }),
    ];
  }
}
define(UpdateDialog);
