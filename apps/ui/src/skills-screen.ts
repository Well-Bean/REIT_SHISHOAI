/**
 * Skills を入れる・外す（FR-56、SC-09 の「Skills」）。設定画面ができるまでは「AI をつなぐ」から開く。
 * 流れは3手：ファイルを置く（選ぶ）→ 名前と入れる先を確かめる → 入れる。次の1手で「話しかけてみる」を示す。
 */
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import type { InstalledSkill, ProviderId, SkillCandidate, SkillOffer, SkillPreview } from '#contracts/dto';
import { checkName } from '#core/skill-format';
import { Button, Checkbox, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, phase2Shown, type AppState, type AppStore } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { OperatorDialog, toolSetPackage, type OperatorDialogKind, type OperatorValues } from './parts/operator-dialog.ts';

declare global {
  interface UiEvents {
    /** 会話の画面へ行きたい */
    'app-chat': void;
    /** Skills をつくる（SC-20、Phase 2） */
    'app-skill-maker': void;
  }
}

interface SkillsModel {
  state: AppState | null;
  store: AppStore | null;
  pickFile: () => Promise<string | null>;
  pickFolder: () => Promise<string | null>;
  /** 運営の鍵の控えの場所を選ぶ（D-54） */
  pickKeyBackup: (mode: 'save' | 'open') => Promise<string | null>;
  pathOf: (file: File) => string;
}

interface Draft {
  path: string;
  preview: SkillPreview;
  /** key → 入れるときの名前 */
  names: Record<string, string>;
  providers: ProviderId[];
}

export class SkillsScreen extends UiScreen<SkillsModel> {
  static readonly tag = 'app-skills-screen';
  static override readonly css = `
    h2 { margin: 0 0 12px; font-size: 18px; }
    .lead { margin: 0 0 16px; color: var(--text-muted); line-height: 1.7; }
    .body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; min-height: 0; overflow: auto; }
    .panel { display: flex; flex-direction: column; gap: 14px; padding: 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    .drop { display: grid; place-items: center; gap: 12px; min-height: 160px; padding: 24px; border: 1px dashed var(--border-strong); border-radius: 18px; text-align: center; }
    .drop.over { border-color: var(--accent); }
    .row { display: flex; flex-wrap: wrap; gap: 10px; }
    .targets { border: 0; padding: 0; margin: 0; }
    .skill { display: flex; flex-direction: column; gap: 10px; padding: 16px 0; border-top: 1px solid var(--border); }
    .skill b { font-size: 16px; }
    .muted { color: var(--text-muted); font-size: 13px; }
    .warn { margin: 0; color: var(--danger); line-height: 1.6; }
    .note { margin: 0; line-height: 1.6; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-top: 1px solid var(--border); }
    li div { flex: 1; min-width: 0; }
    li p { margin: 4px 0 0; overflow-wrap: anywhere; }
    .operator { grid-column: 1 / -1; }
    .operator dl { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; gap: 10px 16px; align-items: center; margin: 0; }
    .operator dt { color: var(--text-muted); font-size: 13px; }
    .operator dd { margin: 0; overflow-wrap: anywhere; }
    .operator code { font-size: 12px; }
  `;
  readonly #draft = this.state<Draft | null>(null);
  readonly #busy = this.state(false);
  readonly #over = this.state(false);
  readonly #removing = this.state<InstalledSkill | null>(null);
  /** 入れ終わったものの名前。次の1手で使い方を示す */
  readonly #justInstalled = this.state('');
  /** 運営の入力の窓（D-54） */
  readonly #operatorDialog = this.state<{ kind: OperatorDialogKind; skill: string } | null>(null);

  protected defaults(): SkillsModel {
    return { state: null, store: null, pickFile: async () => null, pickFolder: async () => null, pickKeyBackup: async () => null, pathOf: () => '' };
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.loaded ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override nextStep(): NextStep | null {
    if (this.#draft.value) return null;
    const name = this.#justInstalled.value;
    if (name) return { text: this.t('skills.next.try', { 名前: name }), action: this.t('skills.next.chat'), run: () => this.emit('app-chat') };
    // 届いた Skills があれば、それを入れるのが次の1手（MSG-I-027）。
    // 作業環境は使う権限を見てから入れるので、次の1手からは入れない（D-63③）
    const offers = (this.model.state?.skillOffers.offers ?? []).filter((o) => o.environment === null && o.made === null);
    if (offers.length > 0) {
      const updates = offers.filter((o) => o.kind === 'update').length;
      return {
        text: updates > 0 ? this.t('skills.offers.next', { 件数: updates }) : this.t('skills.offers.nextNew', { 件数: offers.length }),
        action: this.t('skills.offers.nextAction'),
        run: () => void this.#receive(offers.find((o) => o.kind === 'update') ?? offers[0]!),
      };
    }
    if ((this.model.state?.skills.length ?? 0) === 0) return { text: this.t('skills.next.pick'), action: this.t('skills.pickFile'), run: () => void this.#pick('file') };
    return null;
  }

  protected override heading(): string {
    return this.t('skills.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('skills.back'), path: [this.t('device.title'), this.t('skills.title')], run: () => this.emit('app-back') };
  }
  protected renderReady(): Child {
    const { state } = this.model;
    if (!state) return null;
    const removing = this.#removing.value;
    return [
      h('p', { key: 'lead', class: 'lead' }, this.t('skills.lead')),
      h('div', { key: 'body', class: 'body' }, this.#renderAdd(), this.#renderInstalled(state.skills), this.#renderOperator()),
      this.#operatorDialog.value &&
        h(OperatorDialog, {
          key: 'operator',
          model: { kind: this.#operatorDialog.value.kind, skill: this.#operatorDialog.value.skill, run: (values) => this.#runOperator(values) },
          on: { 'ui-dismiss': () => (this.#operatorDialog.value = null) },
        }),
      removing &&
        h(ConfirmDialog, {
          key: 'remove',
          model: {
            title: this.t('skills.removeTitle'),
            text: this.t('skills.removeText', { 名前: removing.displayName ?? removing.name }),
            action: this.t('skills.removeYes'),
            run: async () => {
              const store = this.model.store!;
              if (await store.run(() => store.removeSkill(removing.name))) store.notify(this.t('skills.removed', { 名前: removing.name }));
              this.#removing.value = null;
            },
          },
          on: { 'ui-dismiss': () => (this.#removing.value = null) },
        }),
    ];
  }

  #renderAdd(): Child {
    const draft = this.#draft.value;
    return h(
      'section',
      { key: 'add', class: 'panel', attrs: { 'aria-label': this.t('skills.pickFile') } },
      draft ? this.#renderDraft(draft) : this.#renderDrop(),
    );
  }

  #renderDrop(): Child {
    return h(
      'div',
      {
        class: this.#over.value ? 'drop over' : 'drop',
        on: {
          dragover: (e) => {
            e.preventDefault();
            this.#over.value = true;
          },
          dragleave: () => (this.#over.value = false),
          drop: (e) => {
            e.preventDefault();
            this.#over.value = false;
            const file = (e as DragEvent).dataTransfer?.files[0];
            const path = file ? this.model.pathOf(file) : '';
            if (path) void this.#open(path);
          },
        },
      },
      h('span', null, this.#busy.value ? this.t('skills.checking') : this.t('skills.drop')),
      h(
        'div',
        { class: 'row' },
        h(Button, { model: { label: this.t('skills.pickFile'), busy: this.#busy.value }, on: { 'ui-activate': () => void this.#pick('file') } }),
        h(Button, { model: { label: this.t('skills.pickFolder'), busy: this.#busy.value }, on: { 'ui-activate': () => void this.#pick('folder') } }),
        // つく～る（FR-58）。運営が Phase 2 を開けたときだけ（D-56）
        this.model.state?.launch && phase2Shown(this.model.state.launch) && h(Button, { key: 'make', model: { label: this.t('maker.open') }, on: { 'ui-activate': () => this.emit('app-skill-maker') } }),
      ),
    );
  }

  #renderDraft(draft: Draft): Child {
    const { preview } = draft;
    const blocked = this.#blocked(draft);
    const updating = preview.skills.some((s) => s.conflicts.some((c) => c.state === 'ours'));
    return [
      h('h2', { key: 'title' }, this.t('skills.found', { 件数: preview.skills.length })),
      ...preview.skills.map((skill) => this.#renderCandidate(draft, skill)),
      h(
        'fieldset',
        { key: 'targets', class: 'row targets' },
        h('legend', { class: 'muted' }, this.t('skills.targets')),
        preview.targets.map((target) =>
          h(Checkbox, {
            key: target.provider,
            model: { label: target.detected ? target.label : `${target.label}（${this.t('skills.notFound')}）`, checked: draft.providers.includes(target.provider) },
            on: {
              'ui-change': (e) => {
                const providers = e.detail === true ? [...draft.providers, target.provider] : draft.providers.filter((p) => p !== target.provider);
                this.#draft.value = { ...draft, providers };
              },
            },
          }),
        ),
      ),
      h(
        'div',
        { key: 'actions', class: 'row' },
        h(Button, {
          model: { label: this.t(updating ? 'skills.update' : 'skills.install'), look: 'primary', disabled: blocked, busy: this.#busy.value },
          on: { 'ui-activate': () => void this.#install(draft) },
        }),
        h(Button, { model: { label: this.t('skills.cancel') }, on: { 'ui-activate': () => (this.#draft.value = null) } }),
      ),
    ];
  }

  #renderCandidate(draft: Draft, skill: SkillCandidate): Child {
    const name = draft.names[skill.key] ?? '';
    const nameError = name && checkName(name) ? this.t('reason.bad_name') : '';
    const label = (provider: ProviderId) => draft.preview.targets.find((t) => t.provider === provider)?.label ?? 'AI';
    const conflicts = skill.conflicts.filter((c) => draft.providers.includes(c.provider) && c.state !== 'none');
    return h(
      'div',
      { key: skill.key, class: 'skill' },
      h('b', null, skill.displayName ?? (skill.name || name)),
      h('span', { class: 'muted' }, `${skill.description || '－'}（${this.t('skills.files', { 件数: skill.fileCount })}）`),
      skill.needsName && h('p', { class: 'note' }, this.t('skills.needsName')),
      skill.needsName &&
        h(TextField, {
          model: { label: this.t('skills.name'), value: name, maxLength: 64, error: nameError },
          on: { 'ui-change': (e) => (this.#draft.value = { ...draft, names: { ...draft.names, [skill.key]: String(e.detail).trim() } }) },
        }),
      skill.problems.map((p) => h('p', { key: p, class: 'warn' }, this.t(`skills.problem.${p}`))),
      // 名前を変えたら、ぶつかりは入れるときに Runtime が確かめ直す
      name === (skill.needsName ? skill.suggestedName : skill.name) &&
        conflicts.map((c) =>
          h('p', { key: c.provider, class: c.state === 'ours' ? 'note' : 'warn' }, this.t(`skills.conflict.${c.state}`, { 'AI 名': label(c.provider), 名前: name })),
        ),
    );
  }

  #blocked(draft: Draft): boolean {
    if (draft.providers.length === 0) return true;
    return draft.preview.skills.some((skill) => {
      const name = draft.names[skill.key] ?? '';
      const sameName = name === (skill.needsName ? skill.suggestedName : skill.name);
      return skill.problems.length > 0 || checkName(name) !== null || (sameName && skill.conflicts.some((c) => draft.providers.includes(c.provider) && (c.state === 'foreign' || c.state === 'changed')));
    });
  }

  #renderInstalled(skills: readonly InstalledSkill[]): Child {
    const label = (provider: ProviderId) => this.model.state?.ais.find((a) => a.provider === provider)?.label ?? provider;
    return h(
      'section',
      { key: 'installed', class: 'panel', attrs: { 'aria-label': this.t('skills.installed') } },
      this.#renderOffers(this.model.state?.skillOffers.offers ?? []),
      h('h2', null, this.t('skills.installed')),
      skills.length === 0
        ? h('p', { class: 'muted' }, this.t('skills.none'))
        : h(
            'ul',
            null,
            skills.map((skill) =>
              h(
                'li',
                { key: skill.name },
                h(
                  'div',
                  null,
                  h('b', null, skill.displayName ?? skill.name),
                  h('p', { class: 'muted' }, `${skill.name}・${skill.providers.map(label).join('・')}・${this.t(`skills.source.${skill.source}`)}`),
                ),
                // 運営の PC で、鍵があるときだけ（D-54）
                this.model.state?.operator?.enabled &&
                  this.model.state.operator.hasKey &&
                  h(Button, { model: { label: this.t('operator.publishOne', { 名前: skill.name }) }, on: { 'ui-activate': () => (this.#operatorDialog.value = { kind: 'publish', skill: skill.name }) } }),
                // どれを外すボタンかを、読み上げでも分かるようにする
                h(Button, { model: { label: this.t('skills.removeOne', { 名前: skill.name }) }, on: { 'ui-activate': () => (this.#removing.value = skill) } }),
              ),
            ),
          ),
    );
  }

  /** 届いた Skills（FR-17・FR-57）。無ければ何も出さない */
  #renderOffers(offers: readonly SkillOffer[]): Child {
    if (offers.length === 0) return null;
    const from = (offer: SkillOffer) =>
      offer.made !== null
        ? this.t('skills.offers.made', { 版: offer.made.skillVersion })
        : offer.toolSet !== null && offer.audience !== 'all'
          ? this.t('skills.offers.toolSet', { サービス名: SERVICE_DEFINITIONS[offer.audience].name, 道具の組: offer.toolSet })
          : offer.service
            ? this.t('skills.offers.public', { サービス名: SERVICE_DEFINITIONS[offer.service].name })
            : this.t(`skills.offers.from.${offer.audience}`);
    return [
      h('h2', { key: 'offers-title' }, this.t('skills.offers.title')),
      h(
        'ul',
        { key: 'offers', attrs: { 'aria-label': this.t('skills.offers.title') } },
        offers.map((offer) =>
          h(
            'li',
            { key: offer.id },
            h(
              'div',
              null,
              h('b', null, offer.displayName ?? offer.name),
              h('p', { class: 'muted' }, `${offer.description || offer.name}・${from(offer)}`),
              // 作業環境は種類と使う権限を、入れる前に示す（D-63③）。権限は申告で、AI に守らせる仕組みではない
              offer.environment &&
                h(
                  'p',
                  { class: 'muted', attrs: { 'data-environment': offer.environment.kind } },
                  this.t(`skills.offers.environment.${offer.environment.kind}`, {
                    権限: offer.environment.permissions.map((x) => this.t(`skills.offers.permission.${x}`)).join('・'),
                  }),
                ),
              // SODATEAI で作った手順も、使う権限を入れる前に示す（D-63⑤）
              offer.made &&
                h(
                  'p',
                  { class: 'muted', attrs: { 'data-made': String(offer.made.skillVersion) } },
                  this.t('skills.offers.madePermissions', {
                    権限: offer.made.permissions.map((x) => this.t(`skills.offers.permission.${x}`)).join('・'),
                  }),
                ),
            ),
            h(Button, {
              model: { label: this.t(offer.kind === 'update' ? 'skills.offers.update' : 'skills.offers.receive', { 名前: offer.name }), look: 'primary', busy: this.#busy.value },
              on: { 'ui-activate': () => void this.#receive(offer) },
            }),
          ),
        ),
      ),
    ];
  }

  /** 運営として配る（D-54）。運営の PC でだけ出る。秘密は出さず、有無と公開鍵だけ */
  #renderOperator(): Child {
    const operator = this.model.state?.operator;
    if (!operator?.enabled) return null;
    const open = (kind: OperatorDialogKind) => () => (this.#operatorDialog.value = { kind, skill: '' });
    const button = (label: string, kind: OperatorDialogKind) => h(Button, { model: { label: this.t(label) }, on: { 'ui-activate': open(kind) } });
    return h(
      'section',
      { key: 'operator', class: 'panel operator', attrs: { 'aria-label': this.t('operator.title') } },
      h('h2', null, this.t('operator.title')),
      h('p', { class: 'lead' }, this.t('operator.lead')),
      h(
        'dl',
        null,
        h('dt', null, this.t('operator.key')),
        h(
          'dd',
          null,
          operator.hasKey
            ? [h('span', { key: 'state' }, this.t(operator.matchesApp ? 'operator.keyReady' : 'operator.keyNotInApp')), h('br', { key: 'br' }), h('code', { key: 'key' }, operator.publicKey ?? '')]
            : this.t('operator.keyNone'),
        ),
        h('dd', null, operator.hasKey ? null : [button('operator.createKey.title', 'createKey'), ' ', button('operator.restoreKey.title', 'restoreKey')]),
        h('dt', null, this.t('operator.access')),
        h('dd', null, this.t(operator.hasAccess ? 'operator.accessReady' : 'operator.accessNone')),
        h('dd', null, button('operator.access.title', 'access')),
        h('dt', null, this.t('operator.names')),
        h('dd', null, this.t('operator.namesCount', { 件数: operator.names })),
        h('dd', null, button('operator.names.title', 'names')),
      ),
    );
  }

  async #runOperator(values: OperatorValues): Promise<void> {
    const store = this.model.store!;
    const dialog = this.#operatorDialog.value;
    if (!dialog) return;
    switch (dialog.kind) {
      case 'createKey': {
        const path = await this.model.pickKeyBackup('save');
        if (!path) return;
        await store.createOperatorKey(values.password, path);
        store.notify(this.t('operator.createKey.done'));
        break;
      }
      case 'restoreKey': {
        const path = await this.model.pickKeyBackup('open');
        if (!path) return;
        await store.restoreOperatorKey(values.password, path);
        store.notify(this.t('operator.restoreKey.done'));
        break;
      }
      case 'access':
        await store.setOperatorAccess(values.clientId.trim(), values.clientSecret.trim());
        store.notify(this.t('operator.access.done'));
        break;
      case 'names': {
        const names = values.names.split(/\r?\n/).map((n) => n.trim()).filter(Boolean);
        await store.setOperatorNames(names);
        store.notify(this.t('operator.names.done', { 件数: names.length }));
        break;
      }
      case 'publish': {
        const done = await store.publishSkill({
          name: dialog.skill,
          audience: values.audience,
          release: values.release,
          ...(toolSetPackage(values) ? { toolSetPackage: toolSetPackage(values) } : {}),
        });
        store.notify(this.t('operator.publish.done', { 名前: done.name, 版: done.release }));
        break;
      }
    }
    this.#operatorDialog.value = null;
  }

  async #receive(offer: SkillOffer): Promise<void> {
    const store = this.model.store!;
    this.#busy.value = true;
    const ok = await store.run(() => store.receiveSkill(offer.id));
    this.#busy.value = false;
    if (!ok) return;
    this.#justInstalled.value = offer.name;
    store.notify(this.t('skills.offers.done', { 名前: offer.name }));
  }

  async #pick(kind: 'file' | 'folder'): Promise<void> {
    const path = await (kind === 'file' ? this.model.pickFile() : this.model.pickFolder());
    if (path) await this.#open(path);
  }

  async #open(path: string): Promise<void> {
    const store = this.model.store!;
    this.#busy.value = true;
    this.#justInstalled.value = '';
    try {
      const preview = await store.inspectSkills(path);
      const names = Object.fromEntries(preview.skills.map((s) => [s.key, (s.needsName ? s.suggestedName : s.name) ?? '']));
      const detected = preview.targets.filter((t) => t.detected).map((t) => t.provider);
      // 1つも見つかっていなければ、全部に印を付けておく（あとで AI を入れたときに使える）
      this.#draft.value = { path, preview, names, providers: detected.length > 0 ? detected : preview.targets.map((t) => t.provider) };
    } catch (error) {
      store.notify(errorText(error));
    } finally {
      this.#busy.value = false;
    }
  }

  async #install(draft: Draft): Promise<void> {
    const store = this.model.store!;
    this.#busy.value = true;
    const items = draft.preview.skills.map((s) => ({ key: s.key, name: draft.names[s.key] ?? '' }));
    const ok = await store.run(() => store.installSkills({ path: draft.path, items, providers: draft.providers }));
    this.#busy.value = false;
    if (!ok) return;
    const first = items[0]!.name;
    this.#draft.value = null;
    this.#justInstalled.value = first;
    store.notify(this.t('skills.done', { 名前: items.map((i) => i.name).join('・') }));
  }
}
define(SkillsScreen);
