/**
 * SC-04 許可の確認。Esc では決めず、待ったままにする。
 * 中身（何を許可するか）は、横の窓の中に出す札（ApprovalCard、FR-61）と同じものを使う。
 */
import type { Approval } from '#contracts/dto';
import { Button, Checkbox } from '#ui-kit/components';
import { define, UiElement, type State } from '#ui-kit/element';
import { t } from '#ui-kit/messages';
import { UiOverlay } from '#ui-kit/overlay';
import { h, type Child } from '#ui-kit/vdom';
import { DiffView, showInvisible } from './diff-view.ts';

interface ApprovalModel {
  approval: Approval | null;
  ai: string;
  decide: (decision: 'approve' | 'deny', remember: boolean) => Promise<boolean>;
}

const APPROVAL_CSS = `
  p { margin: 0 0 12px; font-size: 14px; line-height: 1.8; color: var(--text-muted); }
  .diff { max-height: 320px; }
  pre {
    margin: 0 0 12px; padding: 14px 16px; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
    font: 13px/1.9 var(--font-mono); background: var(--code-bg); border: 1px solid var(--border); border-radius: 14px;
  }
  .where { margin: 12px 0 0; font: 13px/1.7 var(--font-mono); color: var(--text-muted); overflow-wrap: anywhere; }
  .places { margin: 0 0 12px; padding-left: 20px; font: 13px/1.7 var(--font-mono); overflow-wrap: anywhere; }
  .outside { margin-top: 12px; }
  .warning { color: var(--danger); }
`;

/** 新しく作るだけで、いまあるファイルは変えない */
function onlyNew({ kind, detail }: Approval): boolean {
  const files = detail.files ?? [];
  return kind === 'file_change' && files.length > 0 && files.every((f) => f.change === 'create');
}
function approvalTitle(approval: Approval | null): string {
  if (approval && onlyNew(approval)) return t('approval.titleCreate');
  if (approval?.detail.tool) return t('approval.titleTool');
  return t(approval?.kind === 'command' ? 'approval.titleCommand' : approval?.kind === 'network' ? 'approval.titleNetwork' : 'approval.title');
}
const placeList = (paths: readonly string[]): Child => h('ul', { class: 'places' }, paths.map((path) => h('li', { key: path }, showInvisible(path))));
function approvalBody(approval: Approval, ai: string, remember: State<boolean>): Child {
  const { kind, risk, detail } = approval;
  const files = detail.files ?? [];
  const { outside } = detail;
  return [
    detail.tool
      ? h('p', null, t('approval.tool', { 'AI 名': ai, 道具: showInvisible(detail.tool.name) }))
      : h('p', null, t(onlyNew(approval) ? 'approval.file_create' : `approval.${kind}`, { 'AI 名': ai, 件数: files.length })),
    risk === 'dangerous' && h('p', { class: 'warning', attrs: { role: 'alert' } }, t('MSG-W-001')),
    kind === 'command' && h('p', null, t('approval.commandNote')),
    kind === 'file_change'
      ? h(DiffView, { class: 'diff', model: { items: DiffView.rows(files, (f) => t(`diff.${f.change}`, { ファイル: f.path })) } })
      : h('pre', { attrs: { tabindex: 0 } }, showInvisible(detail.command ?? (detail.tool?.input || detail.host) ?? '')),
    h('p', { class: 'where' }, t('approval.folder', { フォルダ: detail.cwd })),
    outside && h('p', { class: 'outside' }, t(outside.paths.length > 0 ? 'approval.outside' : 'approval.outsideUnknown')),
    outside && outside.paths.length > 0 && placeList(outside.paths),
    // この会話で続けて許可できるのは、作業フォルダの中のファイルの変更だけ。ネット接続は毎回確かめる
    risk === 'normal' &&
      kind === 'file_change' &&
      h(Checkbox, {
        model: { label: t('approval.remember'), checked: remember.value },
        on: { 'ui-change': (e) => (remember.value = e.detail === true) },
      }),
    // 作業フォルダの外の道具は、置き場を見せて選んでもらい、プロジェクトごとに覚える（D-79）
    outside !== undefined &&
      outside.keep.length > 0 && [
        h(Checkbox, {
          key: 'keep',
          model: { label: t('approval.keepPlaces'), checked: remember.value },
          on: { 'ui-change': (e) => (remember.value = e.detail === true) },
        }),
        placeList(outside.keep),
        h('p', { class: 'note' }, t('approval.keepNote')),
      ],
  ];
}

export class ApprovalDialog extends UiOverlay<ApprovalModel> {
  static readonly tag = 'app-approval-dialog';
  static override readonly css = APPROVAL_CSS;
  readonly #remember = this.state(false);
  readonly #busy = this.state(false);

  protected defaults(): ApprovalModel {
    return { approval: null, ai: '', decide: async () => false };
  }
  protected renderTitle(): string {
    return approvalTitle(this.model.approval);
  }
  protected renderBody(): Child {
    const { approval, ai } = this.model;
    return approval && approvalBody(approval, ai, this.#remember);
  }
  protected override renderActions(): Child {
    const busy = this.#busy.value;
    return [
      h(Button, { model: { label: this.t('approval.deny'), busy }, on: { 'ui-activate': () => this.#decide('deny') } }),
      h(Button, { model: { label: this.t('approval.approve'), look: 'primary', busy }, on: { 'ui-activate': () => this.#decide('approve') } }),
    ];
  }
  protected override keydown(event: KeyboardEvent): void {
    // 依頼を送ったときの押しっぱなしで許可しないよう、繰り返しは受けない
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.repeat) {
      event.preventDefault();
      void this.#decide('approve');
    }
  }
  async #decide(decision: 'approve' | 'deny'): Promise<void> {
    if (this.#busy.value) return;
    this.#busy.value = true;
    await this.model.decide(decision, this.#remember.value);
    this.#busy.value = false;
  }
}

/** 横の窓の中に出す許可の札（FR-61）。右の画面を隠さずに確かめられる */
export class ApprovalCard extends UiElement<ApprovalModel> {
  static readonly tag = 'app-approval-card';
  static override readonly css = `${APPROVAL_CSS}
    :host { display: block; padding: 14px 16px; border: 1px solid var(--accent); border-radius: var(--radius); background: var(--panel-raised); max-height: 60%; overflow: auto; }
    h3 { margin: 0 0 8px; font-size: 15px; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 12px; }
  `;
  readonly #remember = this.state(false);
  readonly #busy = this.state(false);
  protected defaults(): ApprovalModel {
    return { approval: null, ai: '', decide: async () => false };
  }
  protected render(): Child {
    const { approval, ai } = this.model;
    if (!approval) return null;
    const busy = this.#busy.value;
    return h(
      'section',
      { attrs: { role: 'alertdialog', 'aria-labelledby': 'title' } },
      h('h3', { attrs: { id: 'title' } }, approvalTitle(approval)),
      approvalBody(approval, ai, this.#remember),
      h(
        'div',
        { class: 'actions' },
        h(Button, { key: 'deny', model: { label: this.t('approval.deny'), busy }, on: { 'ui-activate': () => this.#decide('deny') } }),
        h(Button, { key: 'approve', model: { label: this.t('approval.approve'), look: 'primary', busy }, on: { 'ui-activate': () => this.#decide('approve') } }),
      ),
    );
  }
  async #decide(decision: 'approve' | 'deny'): Promise<void> {
    if (this.#busy.value) return;
    this.#busy.value = true;
    await this.model.decide(decision, this.#remember.value);
    this.#busy.value = false;
  }
}
define(ApprovalDialog, ApprovalCard);
