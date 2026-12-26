/** コミットとブランチの確認。push は確かめるだけなので ConfirmDialog を使う（SR-15） */
import type { GitStatus } from '#contracts/dto';
import { COMMIT_MESSAGE_MAX } from '#contracts/methods';
import { Button, Select, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';

interface GitDialogModel {
  git: GitStatus | null;
  /** うまくいったら true。だめなら入力を残す */
  run: (text: string, create: boolean) => Promise<boolean>;
  /** コミットのメッセージ案。作れなければ空 */
  suggest: () => Promise<string>;
}

abstract class GitDialog extends UiOverlay<GitDialogModel> {
  static override readonly css: string = `
    p { margin: 0 0 12px; line-height: 1.7; overflow-wrap: anywhere; }
    .box { border: 1px solid var(--border-strong); border-radius: var(--radius); }
    .row { display: flex; gap: 12px; align-items: end; margin-top: 16px; }
    .row > :first-child { flex: 1; min-width: 0; }
  `;
  protected readonly text = this.state('');
  protected readonly busy = this.state(false);

  protected defaults(): GitDialogModel {
    return { git: null, run: async () => false, suggest: async () => '' };
  }
  protected async submit(text: string, create = false): Promise<void> {
    if (this.busy.value || !text.trim()) return;
    this.busy.value = true;
    const done = await this.model.run(text.trim(), create);
    this.busy.value = false;
    if (done) this.emit('ui-dismiss');
  }
  protected cancelButton(): Child {
    return h(Button, { key: 'cancel', model: { label: this.t('project.cancel') }, on: { 'ui-activate': () => this.emit('ui-dismiss') } });
  }
}

export class CommitDialog extends GitDialog {
  static readonly tag = 'app-commit-dialog';
  readonly #thinking = this.state(true);

  protected override connected(): void {
    super.connected();
    void this.model.suggest().then((message) => {
      this.#thinking.value = false;
      // 先に書き始めていたら、上書きしない
      if (!this.text.value) this.text.value = message;
    });
  }
  protected renderTitle(): string {
    return this.t('git.commit');
  }
  protected renderBody(): Child {
    const { git } = this.model;
    return [
      h('p', null, this.t('MSG-C-004', { 件数: git?.files ?? 0, ブランチ: git?.branch ?? '' })),
      h('p', { attrs: { role: 'status' } }, this.t(this.#thinking.value ? 'git.thinking' : 'git.checkMessage')),
      h(
        'div',
        { class: 'box' },
        h(TextField, {
          model: { label: this.t('git.message'), placeholder: this.t('git.message'), multiline: true, maxLength: COMMIT_MESSAGE_MAX, value: this.text.value },
          on: { 'ui-change': (e) => (this.text.value = String(e.detail)), 'ui-activate': () => void this.submit(this.text.value) },
        }),
      ),
    ];
  }
  protected override renderActions(): Child {
    return [
      this.cancelButton(),
      h(Button, {
        key: 'run',
        model: { label: this.t('git.commitYes'), look: 'primary', busy: this.busy.value, disabled: !this.text.value.trim() },
        on: { 'ui-activate': () => void this.submit(this.text.value) },
      }),
    ];
  }
}

export class BranchDialog extends GitDialog {
  static readonly tag = 'app-branch-dialog';
  readonly #chosen = this.state('');

  protected renderTitle(): string {
    return this.t('git.branches');
  }
  protected renderBody(): Child {
    const { branch, branches = [] } = this.model.git ?? {};
    const others = branches.filter((b) => b !== branch);
    const chosen = this.#chosen.value || (others[0] ?? '');
    const busy = this.busy.value;
    return [
      h('p', null, this.t('git.branchNow', { ブランチ: branch ?? this.t('git.noBranch') })),
      others.length > 0 &&
        h(
          'div',
          { key: 'switch', class: 'row' },
          h(Select, {
            model: { label: this.t('git.branchOther'), value: chosen, options: others.map((b) => ({ value: b, label: b })) },
            on: { 'ui-change': (e) => (this.#chosen.value = String(e.detail)) },
          }),
          h(Button, { model: { label: this.t('git.switch'), busy }, on: { 'ui-activate': () => void this.submit(chosen) } }),
        ),
      h(
        'div',
        { key: 'create', class: 'row' },
        h(TextField, {
          model: { label: this.t('git.branchNew'), maxLength: 200, value: this.text.value },
          on: { 'ui-change': (e) => (this.text.value = String(e.detail)), 'ui-activate': () => void this.submit(this.text.value, true) },
        }),
        h(Button, {
          model: { label: this.t('git.create'), busy, disabled: !this.text.value.trim() },
          on: { 'ui-activate': () => void this.submit(this.text.value, true) },
        }),
      ),
    ];
  }
  protected override renderActions(): Child {
    return this.cancelButton();
  }
}
define(CommitDialog, BranchDialog);
