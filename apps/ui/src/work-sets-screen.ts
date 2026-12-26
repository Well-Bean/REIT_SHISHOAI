/**
 * SC-07 作業セット（FR-27・FR-28、2.4.5、API-WST-01〜04）。Phase 2（D-56）。
 * いつもの仕事の準備（プロジェクト・関連の画面・よく使う指示）をボタン1つでそろえる。
 * 有料契約が無い・切れたときは消さずに見るだけにして、理由と契約への導線を出す（MSG-W-009）。
 */
import { SERVICE_DEFINITIONS, type ServiceId } from '#contracts/desktop-link';
import type { WorkSet, WorkSetLink, WorkSetList } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Button, Select, TextField } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, type AppState, type AppStore } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';

declare global {
  interface UiEvents {
    /** 作業セットを開いた（会話と関連の画面へ） */
    'app-workset-opened': { links: WorkSetLink[] };
    /** 有料プランを見る（契約画面をブラウザで、FR-20） */
    'app-checkout': ServiceId;
  }
}

interface WorkSetsModel {
  state: AppState | null;
  store: AppStore | null;
}

interface Editing {
  id: string | null;
  version: number;
  name: string;
  projectId: string;
  instructions: string;
  links: WorkSetLink[];
  /** 足しかけの関連 */
  service: ServiceId | '';
  url: string;
  title: string;
}

/** 画面の上限（SC-07 c. 項目定義）。Runtime は少し広く受ける（API-WST-02） */
const NAME_MAX = 40;
const INSTRUCTIONS_MAX = 2000;

export class WorkSetsScreen extends UiScreen<WorkSetsModel> {
  static readonly tag = 'app-work-sets-screen';
  static override readonly css = `
    .lead { margin: 0 0 16px; color: var(--text-muted); line-height: 1.7; }
    .body { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; min-height: 0; overflow: auto; }
    .panel { display: flex; flex-direction: column; gap: 14px; padding: 24px; background: var(--panel); border: 1px solid var(--border); border-radius: 22px; }
    h2 { margin: 0; font-size: 17px; }
    h3 { margin: 0; font-size: 14px; }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
    li.card { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px solid var(--border); border-radius: 16px; }
    li.card b { font-size: 16px; }
    .muted, .note { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.7; }
    .warn { margin: 0; color: var(--danger); line-height: 1.6; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .links li { display: flex; align-items: center; gap: 10px; }
    .links li span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  `;
  readonly #list = this.state<WorkSetList | null>(null);
  readonly #editing = this.state<Editing | null>(null);
  readonly #busy = this.state(false);
  readonly #error = this.state('');
  readonly #failed = this.state(false);
  readonly #removing = this.state<WorkSet | null>(null);
  /** 最後に読んだときのログインと契約の状態 */
  #loaded: string | null = null;

  protected defaults(): WorkSetsModel {
    return { state: null, store: null };
  }
  protected override updated(): void {
    // ログイン・つなぐサービス・契約が変わったら読み直す（使えるか・理由が変わる）
    const account = this.model.state?.account;
    const key = [account?.state?.status ?? '', ...(account?.links?.linked ?? []), ...Object.values(account?.services ?? {}).map((x) => x?.planStatus ?? '')].join(',');
    if (this.model.store && this.#loaded !== key) {
      this.#loaded = key;
      void this.#load();
    }
  }
  protected phase(): Phase {
    if (this.#failed.value || this.model.state?.connection === 'lost') return 'error';
    return this.#list.value ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('MSG-E-007', { 問い合わせ番号: '' }) : super.stateText(phase);
  }
  protected override heading(): string {
    return this.t('worksets.title');
  }
  protected override crumb(): Crumb {
    return { back: this.t('worksets.back'), path: ['SHISHOAI', this.t('worksets.title')], run: () => this.emit('app-back') };
  }
  protected override nextStep(): NextStep | null {
    const list = this.#list.value;
    if (!list) return null;
    const editing = this.#editing.value;
    // 書いている間に使えなくなったら、使えるようにする案内を先に出す（書いたものは残る）
    if (editing && list.canOpen) {
      if (this.#busy.value) return { text: this.t('worksets.saving'), action: '', run: () => {} };
      if (!editing.name.trim() || !editing.projectId) return { text: this.t('worksets.next.fill'), action: '', run: () => {} };
      return { text: this.t('worksets.next.save'), action: this.t('worksets.save'), run: () => void this.#save() };
    }
    if (!list.canOpen) {
      if (list.reason === 'no_login') return { text: this.t('worksets.next.login'), action: this.t('grow.login'), run: () => void this.model.store?.run(() => this.model.store!.login()) };
      // どのサービスとつなぐかは本人が選ぶ（D-69⑦）。選ぶボタンは下の欄に出す
      if (list.reason === 'no_link') return { text: this.t('worksets.next.link'), action: '', run: () => {} };
      // 契約を確かめられなかった：無料とも有料とも決めず、確かめ直してもらう（初回体験の改善指示書 H1）
      if (list.reason === 'unknown') return { text: this.t('worksets.next.unknown'), action: this.t('worksets.recheck'), run: () => void this.#load() };
      const service = list.services[0];
      return { text: this.t('MSG-W-009'), action: service ? this.t('worksets.plans') : '', run: () => service && this.emit('app-checkout', service) };
    }
    const first = list.items[0];
    // 開くと新しい会話を作るので、AI がつながっていなければ先につなぐ
    if (!this.model.state?.ais.some((a) => a.usable)) return { text: this.t('ai.needOne'), action: this.t('ai.title'), run: () => this.emit('app-connect') };
    if (!first) return { text: this.t('MSG-I-018'), action: this.t('worksets.create'), run: () => this.#create() };
    return { text: this.t('worksets.next.open', { 名前: first.name }), action: this.t('worksets.open'), run: () => void this.#open(first) };
  }

  protected renderReady(): Child {
    const list = this.#list.value!;
    const removing = this.#removing.value;
    return [
      h('p', { key: 'lead', class: 'lead' }, this.t('worksets.lead')),
      h(
        'div',
        { key: 'body', class: 'body' },
        h(
          'section',
          { class: 'panel', attrs: { 'aria-label': this.t('worksets.list') } },
          h('h2', null, this.t('worksets.list')),
          list.items.length === 0
            ? h('p', { key: 'empty', class: 'muted' }, this.t('MSG-I-018'))
            : h('ul', { key: 'items' }, list.items.map((w) => this.#renderCard(w, list.canOpen))),
          this.#error.value && !this.#editing.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
          list.canOpen && !this.#editing.value && h('div', { key: 'create', class: 'row' }, h(Button, { model: { label: this.t('worksets.create') }, on: { 'ui-activate': () => this.#create() } })),
        ),
        list.reason === 'no_link' ? this.#renderLinks(list) : this.#editing.value ? this.#renderEditor(this.#editing.value, list) : h('section', { key: 'about', class: 'panel' }, h('h2', null, this.t('worksets.about')), h('p', { class: 'note' }, this.t('worksets.about.text'))),
      ),
      removing &&
        h(ConfirmDialog, {
          key: 'remove',
          model: {
            title: this.t('worksets.remove.title'),
            text: this.t('worksets.remove.text', { 名前: removing.name }),
            action: this.t('worksets.remove'),
            run: async () => {
              const store = this.model.store!;
              if (await store.run(() => store.deleteWorkSet(removing.id, removing.version))) await this.#load();
              this.#removing.value = null;
            },
          },
          on: { 'ui-dismiss': () => (this.#removing.value = null) },
        }),
    ];
  }

  /** つなぐサービスを本人が選ぶ。つながっているが有料でないサービスは、プランを見られるようにする */
  #renderLinks(list: WorkSetList): Child {
    const links = this.model.state?.account.links;
    return h(
      'section',
      { key: 'links', class: 'panel', attrs: { 'aria-label': this.t('worksets.linkTitle') } },
      h('h2', null, this.t('worksets.linkTitle')),
      h('p', { class: 'note' }, this.t('worksets.linkNote')),
      list.services.map((id) => {
        const name = SERVICE_DEFINITIONS[id].name;
        const code = links?.codes[id];
        const linked = links?.linked.includes(id) ?? false;
        return h(
          'div',
          { key: id, class: 'row' },
          code
            ? h('p', { class: 'note', attrs: { role: 'status' } }, `${name}：${this.t('service.link.pending', { コード: code })}`)
            : linked
              ? h(Button, { model: { label: this.t('worksets.linkPlans', { サービス名: name }) }, on: { 'ui-activate': () => this.emit('app-checkout', id) } })
              : h(Button, { model: { label: this.t('service.link.start', { サービス名: name }) }, on: { 'ui-activate': () => void this.model.store!.run(() => this.model.store!.linkService(id)) } }),
        );
      }),
    );
  }

  #renderCard(w: WorkSet, canOpen: boolean): Child {
    return h(
      'li',
      { key: w.id, class: 'card' },
      h('b', null, w.name),
      h('span', { class: 'muted' }, this.t('worksets.card.detail', { プロジェクト名: w.projectName || '－', 件数: w.links.length })),
      w.instructions && h('span', { class: 'muted' }, w.instructions.length > 60 ? `${w.instructions.slice(0, 60)}…` : w.instructions),
      h(
        'div',
        { class: 'row' },
        h(Button, { model: { label: this.t('worksets.open'), look: 'tool', disabled: !canOpen || this.#busy.value }, on: { 'ui-activate': () => void this.#open(w) } }),
        canOpen && h(Button, { key: 'edit', model: { label: this.t('worksets.edit'), look: 'tool' }, on: { 'ui-activate': () => this.#edit(w) } }),
        h(Button, { model: { label: this.t('worksets.remove'), look: 'tool' }, on: { 'ui-activate': () => (this.#removing.value = w) } }),
      ),
    );
  }

  #renderEditor(editing: Editing, list: WorkSetList): Child {
    const projects = this.model.state?.projects ?? [];
    const set = (patch: Partial<Editing>) => (this.#editing.value = { ...this.#editing.value!, ...patch });
    const linkError = editing.url && !this.#linkOk(editing) ? this.t('worksets.link.bad') : '';
    const free = list.services.filter((id) => !editing.links.some((l) => l.service === id));
    return h(
      'section',
      { key: 'editor', class: 'panel', attrs: { 'aria-label': this.t(editing.id ? 'worksets.edit' : 'worksets.create') } },
      h('h2', null, this.t(editing.id ? 'worksets.edit' : 'worksets.create')),
      h(TextField, { key: 'name', model: { label: this.t('worksets.name'), value: editing.name, maxLength: NAME_MAX }, on: { 'ui-change': (e) => set({ name: String(e.detail) }) } }),
      h(Select, {
        key: 'project',
        model: { label: this.t('worksets.project'), value: editing.projectId, options: [{ value: '', label: this.t('worksets.project.pick') }, ...projects.map((p) => ({ value: p.id, label: p.name }))] },
        on: { 'ui-change': (e) => set({ projectId: String(e.detail) }) },
      }),
      h('h3', null, this.t('worksets.instructions')),
      h(TextField, {
        key: 'instructions',
        model: { label: this.t('worksets.instructions'), value: editing.instructions, multiline: true, maxLength: INSTRUCTIONS_MAX, placeholder: this.t('worksets.instructions.example') },
        on: { 'ui-change': (e) => set({ instructions: String(e.detail) }) },
      }),
      h('h3', null, this.t('worksets.links')),
      editing.links.length === 0
        ? h('p', { key: 'nolinks', class: 'muted' }, this.t('worksets.links.none'))
        : h(
            'ul',
            { key: 'links', class: 'links' },
            editing.links.map((l, i) =>
              h(
                'li',
                { key: `${i}:${l.url}` },
                h('span', null, `${SERVICE_DEFINITIONS[l.service].name}：${l.title}`),
                h(Button, { model: { label: this.t('worksets.link.remove'), look: 'tool' }, on: { 'ui-activate': () => set({ links: editing.links.filter((_, j) => j !== i) }) } }),
              ),
            ),
          ),
      // 関連の画面はサービスごとに1つ（作業空間はサービスごとに1枚）
      free.length > 0 &&
        h(
          'div',
          { key: 'add', class: 'row' },
          h(Select, {
            model: { label: this.t('worksets.link.service'), value: editing.service, options: [{ value: '', label: this.t('worksets.link.pick') }, ...free.map((id) => ({ value: id, label: SERVICE_DEFINITIONS[id].name }))] },
            on: { 'ui-change': (e) => set({ service: String(e.detail) as ServiceId | '' }) },
          }),
          h(TextField, { model: { label: this.t('worksets.link.url'), value: editing.url, maxLength: 2000, placeholder: 'https://', error: linkError }, on: { 'ui-change': (e) => set({ url: String(e.detail).trim() }) } }),
          h(TextField, { model: { label: this.t('worksets.link.title'), value: editing.title, maxLength: 100 }, on: { 'ui-change': (e) => set({ title: String(e.detail) }) } }),
          h(Button, {
            model: { label: this.t('worksets.link.add'), disabled: !editing.service || !editing.title.trim() || !this.#linkOk(editing) },
            on: { 'ui-activate': () => set({ links: [...editing.links, { service: editing.service as ServiceId, url: editing.url, title: editing.title.trim() }], service: '', url: '', title: '' }) },
          }),
        ),
      h('p', { class: 'note' }, this.t('worksets.links.note')),
      this.#error.value && h('p', { key: 'error', class: 'warn', attrs: { role: 'alert' } }, this.#error.value),
      h('div', { class: 'row' }, h(Button, { model: { label: this.t('worksets.cancel') }, on: { 'ui-activate': () => ((this.#editing.value = null), (this.#error.value = '')) } })),
    );
  }

  /** 選んだサービスの画面のリンクか（Runtime でも確かめる） */
  #linkOk(editing: Editing): boolean {
    if (!editing.service) return false;
    try {
      const url = new URL(editing.url);
      const origin = this.#list.value?.origins[editing.service];
      return !!origin && url.origin === origin && !url.username && !url.password;
    } catch {
      return false;
    }
  }

  async #load(): Promise<void> {
    this.#failed.value = false;
    try {
      this.#list.value = await this.model.store!.workSets();
    } catch {
      this.#failed.value = true;
    }
  }
  #create(): void {
    const projectId = this.model.state?.selection?.projectId ?? this.model.state?.projects[0]?.id ?? '';
    this.#error.value = '';
    this.#editing.value = { id: null, version: 0, name: '', projectId, instructions: '', links: [], service: '', url: '', title: '' };
  }
  #edit(w: WorkSet): void {
    this.#error.value = '';
    this.#editing.value = { id: w.id, version: w.version, name: w.name, projectId: w.projectId, instructions: w.instructions, links: w.links, service: '', url: '', title: '' };
  }
  async #save(): Promise<void> {
    const store = this.model.store;
    const editing = this.#editing.value;
    if (!store || !editing || this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    try {
      await store.saveWorkSet({
        ...(editing.id && { id: editing.id, version: editing.version }),
        name: editing.name,
        projectId: editing.projectId,
        instructions: editing.instructions,
        links: editing.links,
      });
      this.#editing.value = null;
      await this.#load();
    } catch (error) {
      // 入力は残す。版が違えば読み直す（CMP-11）。使えなくなっていたら、次の1手をその理由の案内に替える（FR-28）
      const code = AppError.from(error).code;
      if (code === 'ERR-007' || code === 'ERR-127') await this.#load();
      this.#error.value = this.#failureText(error);
    } finally {
      this.#busy.value = false;
    }
  }
  async #open(w: WorkSet): Promise<void> {
    const store = this.model.store;
    if (!store || this.#busy.value) return;
    this.#busy.value = true;
    this.#error.value = '';
    try {
      const { links } = await store.openWorkSet(w.id);
      this.emit('app-workset-opened', { links });
    } catch (error) {
      const code = AppError.from(error).code;
      if (code === 'ERR-127' || code === 'ERR-006') await this.#load();
      this.#error.value = this.#failureText(error);
    } finally {
      this.#busy.value = false;
    }
  }
  /** 使えない理由（ログイン・つなぐ・契約）は次の1手に出る。読み直したら使えたときだけ、もう一度試すよう伝える */
  #failureText(error: unknown): string {
    if (AppError.from(error).code !== 'ERR-127') return errorText(error);
    return this.#list.value?.canOpen ? this.t('worksets.next.unknown') : '';
  }
}
define(WorkSetsScreen);
