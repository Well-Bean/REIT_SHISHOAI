/** SC-09 設定。縦の一覧から1つ選び、その場で下に開いて変える（1段だけ）。変えたら次の1手に「元に戻す」を出す。 */
import { SERVICE_DEFINITIONS, type ServiceId } from '#contracts/desktop-link';
import { CHARACTERS, VOICE_LEVELS, type CharacterId, type ConsentStatus, type SentRecord, type Settings, type SkinOption, type UsageMode } from '#contracts/dto';
import { PARALLEL, type DataSummary, type DataTarget } from '#contracts/methods';
import { CHANNELS } from '#contracts/service';
import { Button, Checkbox, Choice, Select } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import { errorText, phase2Shown, shownModes, tripsFor, type AppState, type AppStore } from './app-store.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { SkinSample } from './parts/skin-sample.ts';
import { voiceSample } from './voice.ts';

interface SettingsModel {
  state: AppState | null;
  store: AppStore | null;
  /** 開いたときに広げておく行 */
  open: Row | null;
}
type Row = 'skin' | 'character' | 'update' | 'telemetry' | 'parallel' | 'data' | 'account' | 'links';
interface SettingRow {
  id: string;
  name: string;
  value: string;
  /** その場で開く中身。null なら開かない */
  body: (() => Child) | null;
  /** 別の画面へ行く行 */
  go?: () => void;
}
interface Undo {
  text: string;
  run: () => Promise<void>;
}

declare global {
  interface UiEvents {
    'app-connect': void;
    'app-skills': void;
    'app-usage': void;
  }
}

export class SettingsScreen extends UiScreen<SettingsModel> {
  static readonly tag = 'app-settings-screen';
  static override readonly css = `
    .card {
      flex: 0 1 auto; min-height: 0; overflow: auto;
      padding: 10px 24px; background: color-mix(in srgb, var(--panel) 85%, transparent); border: 1px solid var(--border); border-radius: 22px;
    }
    .card.detail { flex: 0 1 auto; padding: 22px 24px 26px; display: flex; flex-direction: column; gap: 16px; }
    /* 画面の幅に合わせて1列〜2列に並べる（1024×640 まで崩れない） */
    .list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); column-gap: 40px; }
    .head {
      display: grid; grid-template-columns: minmax(120px, 34%) minmax(0, 1fr) auto; align-items: center; gap: 16px;
      width: 100%; min-height: 52px; padding: 6px 4px; border: 0; border-bottom: 1px solid var(--border);
      font: inherit; font-size: 14px; color: inherit; text-align: left; background: none; cursor: pointer;
    }
    .head:hover { background: color-mix(in srgb, var(--panel-raised) 60%, transparent); }
    .head b { font-weight: 400; color: var(--text-muted); }
    .head span { min-width: 0; }
    .head::after { content: '›'; color: var(--text-muted); }
    .static { cursor: default; }
    .static::after { content: ''; }
    .static:hover { background: none; }
    h2 { margin: 0; font-size: 18px; }
    .skins { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 16px; margin: 0; padding: 0; border: 0; }
    .skins legend { margin-bottom: 8px; color: var(--text-muted); font-size: 13px; }
    .skin { display: flex; flex-direction: column; gap: 10px; padding: 16px; border: 1px solid var(--border-strong); border-radius: var(--radius); cursor: pointer; }
    .skin:has(:checked) { border-color: var(--accent); box-shadow: 0 0 24px -10px var(--accent); }
    .skin span { display: flex; align-items: center; gap: 8px; font-weight: 700; }
    .skin input { margin: 0; accent-color: var(--accent); }
    .new { padding: 1px 8px; font-size: 12px; color: var(--accent); border: 1px solid var(--accent); border-radius: 999px; }
    .note { margin: 0; line-height: 1.7; color: var(--text-muted); }
    .data { display: flex; align-items: center; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--border); }
    .data span { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .data small { color: var(--text-muted); }
  `;
  readonly #open = this.state<Row | null>(null);
  readonly #undo = this.state<Undo | null>(null);
  /** 計測の記録を消す前の確認（MSG-C-015） */
  readonly #forgetting = this.state(false);
  /** データの件数と大きさ（⑬を開いたときに読む）と、消す前の確認（MSG-C-012） */
  readonly #data = this.state<DataSummary | null>(null);
  /** 連携の同意（FR-30）。開いたときに読む */
  readonly #links = this.state<{ status: ConsentStatus | null; sent: SentRecord[]; error: string; loggedIn: boolean } | null>(null);
  /** 読み直しの順番（古い読み込みの結果で上書きしない） */
  #linksSeq = 0;
  readonly #deleting = this.state<DataTarget | null>(null);
  /** AI から使うサービスとして選んでいるもの（FR-54） */
  readonly #grantChoice = this.state<readonly ServiceId[]>([]);
  /** 開いたときの印。見たことは保存するが、この画面にいる間は印を出したままにする */
  #skins: readonly SkinOption[] = [];

  protected defaults(): SettingsModel {
    return { state: null, store: null, open: null };
  }
  protected override connected(): void {
    if (this.model.open) this.#toggle(this.model.open);
  }
  protected phase(): Phase {
    const { state } = this.model;
    if (state?.connection === 'lost') return 'error';
    return state?.loaded && state.settings ? 'ready' : 'loading';
  }
  protected override stateText(phase: Exclude<Phase, 'ready'>): string {
    return phase === 'error' ? this.t('app.lost') : super.stateText(phase);
  }
  protected override crumb(): Crumb {
    const open = this.#open.value;
    // 戻る先は普段使い。出していなければ最初のサービス（専用モード）
    const modes: readonly UsageMode[] = this.model.state ? shownModes(this.model.state) : ['shishoai'];
    const home = modes.includes('shishoai') ? 'shishoai' : modes[0];
    const service = home && home !== 'shishoai' ? SERVICE_DEFINITIONS[home].name : null;
    const here = [service ?? 'SHISHOAI', this.t('device.title')];
    if (!open) return { back: service ? this.t('device.backTo', { 名前: service }) : this.t('device.back'), path: here, run: () => this.emit('app-back') };
    return { back: this.t('device.backList'), path: [...here, this.#name(open)], run: () => (this.#open.value = null) };
  }
  protected override nextStep(): NextStep | null {
    const undo = this.#undo.value;
    if (!undo) return null;
    return {
      label: this.t('device.changed'),
      text: undo.text,
      action: this.t('device.undo'),
      run: () => {
        this.#undo.value = null;
        void this.model.store?.run(undo.run);
      },
    };
  }

  protected override heading(): string {
    return this.t('device.title');
  }
  protected renderReady(): Child {
    const { state, store } = this.model;
    const settings = state?.settings;
    if (!state || !store || !settings) return null;
    const rows = this.#rows(state, store, settings);
    const open = rows.find((r) => r.id === this.#open.value && r.body);
    return [
      open
        ? h('section', { key: `detail-${open.id}`, class: 'card detail', attrs: { 'aria-labelledby': 'detail' } }, h('h2', { attrs: { id: 'detail' } }, open.name), open.body!())
        : h('div', { key: 'list', class: 'card' }, h('div', { class: 'list' }, rows.map((r) => this.#row(r)))),
      this.#forgetting.value &&
        h(ConfirmDialog, {
          key: 'forget',
          model: {
            title: this.t('device.telemetry.forget'),
            text: this.t('MSG-C-015'),
            action: this.t('device.telemetry.forgetAction'),
            run: async () => {
              await store.run(() => store.requestTelemetryDelete());
              this.#forgetting.value = false;
            },
          },
          on: { 'ui-dismiss': () => (this.#forgetting.value = false) },
        }),
      this.#deleting.value && this.#confirmDelete(this.#deleting.value, store),
    ];
  }

  /** 一覧の行（SC-09 ②〜⑭）。左の列は見た目・AI・Skills、右の列は更新・計測・キャラ・同時に動かす数 */
  #rows(state: AppState, store: AppStore, settings: Settings): SettingRow[] {
    const skin = state.skins.find((s) => s.id === settings.skinId);
    const counts = Array.from({ length: PARALLEL.max - PARALLEL.min + 1 }, (_, i) => String(PARALLEL.min + i));
    const usable = state.ais.filter((a) => a.usable).map((a) => a.label);
    // 使い方（SC-09 → SC-14、FR-41）。Phase 1b の前は出さない（AT-058）
    const usage: SettingRow[] = state.launch.phase1b
      ? [
          { id: 'usage', name: this.t('usage.title'), value: shownModes(state).map((mode) => this.t(`usage.mode.${mode}`)).join('・'), body: null, go: () => this.emit('app-usage') },
          {
            id: 'account',
            name: this.t('account.title'),
            value: this.t(state.account.state?.status === 'logged_in' ? 'account.in' : 'account.out'),
            body: () => this.#renderAccount(state, store),
          },
          // 連携の同意と送った記録（SC-09 ⑩⑲、FR-30）。Phase 2 で、SODATEAI を開けているときだけ
          ...(phase2Shown(state.launch, ['sodateai'])
            ? [{ id: 'links', name: this.t('links.title'), value: this.t('links.value'), body: () => this.#renderLinks(state, store) }]
            : []),
        ]
      : [];
    return [
      ...usage,
      { id: 'language', name: this.t('device.language'), value: this.t('device.language.ja'), body: null },
      { id: 'skin', name: this.t('device.skin'), value: skin?.name ?? '', body: () => this.#renderSkins(settings, store) },
      {
        id: 'ai',
        name: this.t('ai.title'),
        value: usable.length ? this.t('device.ai.connected', { 'AI 名': usable.join('・') }) : this.t('device.ai.none'),
        body: null,
        go: () => this.emit('app-connect'),
      },
      { id: 'skills', name: this.t('skills.open'), value: this.t('device.skills.count', { 件数: state.skills.length }), body: null, go: () => this.emit('app-skills') },
      {
        id: 'update',
        name: this.t('device.update'),
        value: `${this.t(`device.channel.${settings.updateChannel}`)} ・ ${this.t('device.version', { 版: state.appVersion })}`,
        body: () => [
          h(Choice, {
            key: 'channel',
            model: {
              label: this.t('device.channel'),
              value: settings.updateChannel,
              options: CHANNELS.map((id) => ({ value: id, label: this.t(`device.channel.${id}`) })),
            },
            on: { 'ui-change': (e) => void store.run(() => store.updateSettings({ updateChannel: e.detail as Settings['updateChannel'] })) },
          }),
          h('p', { key: 'version', class: 'note' }, this.t('device.version', { 版: state.appVersion })),
          h(Checkbox, {
            key: 'refresh',
            model: { label: this.t('settings.refresh'), checked: settings.modelRefreshEnabled },
            on: { 'ui-change': (e) => void store.run(() => store.updateSettings({ modelRefreshEnabled: e.detail === true })) },
          }),
        ],
      },
      {
        id: 'telemetry',
        name: this.t('device.telemetry'),
        value: this.t(settings.telemetryConsent ? 'device.telemetry.on' : 'device.telemetry.off'),
        body: () => [
          h('p', { key: 'note', class: 'note' }, this.t('device.telemetry.note')),
          h(Choice, {
            key: 'consent',
            model: {
              label: this.t('device.telemetry'),
              value: settings.telemetryConsent ? 'yes' : 'no',
              options: [
                { value: 'yes', label: this.t('consent.yes') },
                { value: 'no', label: this.t('consent.no') },
              ],
            },
            on: { 'ui-change': (e) => void store.run(() => store.setConsent(e.detail === 'yes')) },
          }),
          h(Button, { key: 'forget', model: { label: this.t('device.telemetry.forget') }, on: { 'ui-activate': () => (this.#forgetting.value = true) } }),
        ],
      },
      { id: 'character', name: this.t('device.character'), value: this.#characterName(settings), body: () => this.#renderCharacter(settings, store) },
      {
        id: 'parallel',
        name: this.t('settings.parallel'),
        value: this.t('device.parallel.value', { 件数: settings.maxParallel }),
        body: () =>
          h(Select, {
            model: { label: this.t('settings.parallel'), value: String(settings.maxParallel), options: counts.map((value) => ({ value, label: value })) },
            on: { 'ui-change': (e) => void store.run(() => store.updateSettings({ maxParallel: Number(e.detail) })) },
          }),
      },
      {
        id: 'data',
        name: this.t('device.data'),
        value: this.t('device.data.value', { 件数: this.#threadCount(state) }),
        body: () => this.#renderData(),
      },
    ];
  }
  /** SC-09 RE:IT アカウント（ログイン・ログアウト）と、AI からサービスを使う許可（FR-13・54） */
  #renderAccount(state: AppState, store: AppStore): Child {
    const account = state.account;
    if (account.state?.status !== 'logged_in') {
      return [
        h('p', { key: 'note', class: 'note' }, this.t(account.state?.status === 'expired' ? 'MSG-E-030' : 'account.note')),
        // ブラウザへ出る回数を先に知らせる（計画 C の第1段）。サービスを開いていなければログインの1回だけ
        state.launch.services.length > 0 && h('p', { key: 'trips', class: 'note' }, this.t('account.trips', { 回数: tripsFor(state) })),
        account.signingIn
          ? h('p', { key: 'signing', class: 'note', attrs: { role: 'status' } }, this.t('MSG-I-019'))
          : h(Button, { key: 'login', model: { label: this.t('account.login'), look: 'primary' }, on: { 'ui-activate': () => void store.run(() => store.login()) } }),
        account.state?.code === 'ERR-122' && h('p', { key: 'failed', class: 'note', attrs: { role: 'alert' } }, this.t('MSG-E-032', { 理由: this.t('account.failed') })),
      ];
    }
    const granted = new Set(account.grants?.items.map((g) => g.service));
    const pending = new Set(account.grants?.pending);
    const choice = this.#grantChoice.value;
    const name = (service: ServiceId) => SERVICE_DEFINITIONS[service].name;
    const line = (service: ServiceId): Child => {
      const grant = account.grants?.items.find((g) => g.service === service);
      const failed = account.grants?.failed.find((f) => f.service === service);
      if (grant)
        return h(
          'div',
          { key: service, class: 'data' },
          h('span', null, h('b', null, name(service)), h('small', null, this.t('account.ai.granted', { 末尾: grant.keyLast4 }))),
          h(Button, { model: { label: this.t('account.ai.revoke'), look: 'plain' }, on: { 'ui-activate': () => void store.run(() => store.revokeAi(service)) } }),
        );
      if (pending.has(service))
        return h('div', { key: service, class: 'data' }, h('span', { attrs: { role: 'status' } }, h('b', null, name(service)), h('small', null, this.t('account.ai.pending', { コード: account.codes[service] ?? '' }))));
      // 本体とサービスの接続（D-58②）が無ければ、先につなぐ（利用状態を読めないので、始めたかも分からない）
      if (!account.links?.linked.includes(service)) {
        const code = account.links?.codes[service];
        const lost = account.links?.failed.find((f) => f.service === service);
        return h(
          'div',
          { key: service, class: 'data' },
          h('span', { attrs: { role: 'status' } }, h('b', null, name(service)), h('small', null, code ? this.t('service.link.pending', { コード: code }) : this.t(lost?.code === 'ERR-136' ? 'service.link.lost' : lost ? 'service.link.failed' : 'service.link.intro', { サービス名: name(service) }))),
          !code && h(Button, { model: { label: this.t('service.link.start', { サービス名: name(service) }), look: 'plain' }, on: { 'ui-activate': () => void store.run(() => store.linkService(service)) } }),
        );
      }
      const started = account.services[service]?.started === true;
      return h(
        'div',
        { key: service, class: 'data' },
        h(
          'span',
          null,
          h(Checkbox, {
            model: { label: name(service), checked: started && choice.includes(service), disabled: !started },
            on: { 'ui-change': (e) => (this.#grantChoice.value = e.detail === true ? [...choice, service] : choice.filter((s) => s !== service)) },
          }),
          !started && h('small', null, this.t('MSG-E-040', { サービス名: name(service) })),
          failed && h('small', { attrs: { role: 'alert' } }, failed.code === 'ERR-121' ? this.t('MSG-E-031', { サービス名: 'RE:IT アカウント' }) : this.t('MSG-E-039', { 理由: this.t('account.ai.failed') })),
        ),
      );
    };
    const ready = choice.filter((s) => !granted.has(s) && !pending.has(s) && account.services[s]?.started === true);
    return [
      h('p', { key: 'note', class: 'note' }, this.t('account.ai.note')),
      state.launch.services.map(line),
      h(Button, {
        key: 'grant',
        model: { label: this.t('account.ai.grant'), look: 'primary', disabled: ready.length === 0 },
        on: {
          'ui-activate': () =>
            void store.run(async () => {
              await store.grantAi(ready);
              this.#grantChoice.value = [];
            }),
        },
      }),
      h(Button, { key: 'logout', model: { label: this.t('account.logout'), look: 'plain' }, on: { 'ui-activate': () => void store.run(() => store.logout()) } }),
    ];
  }
  /**
   * SC-09 ⑩⑲ 連携の同意（FR-30、D-56⑤）。正は RE:IT アカウントなので、ここでは状態を見せるだけにし、
   * 変えるときは RE:IT アカウントの「サービスの連携」の画面を既定のブラウザで開く。同意の連携は TSUGIMO を開けたときだけ出す
   */
  #renderLinks(state: AppState, store: AppStore): Child {
    const links = this.#links.value;
    if (!links) return h('p', { key: 'loading', class: 'note' }, this.t('device.data.loading'));
    // ほかの行でログイン・ログアウトしたら読み直す
    if (links.loggedIn !== (state.account.state?.status === 'logged_in')) queueMicrotask(() => void this.#loadLinks());
    const { status, sent, error } = links;
    const pair = status?.links.find((l) => l.pair === 'sodateai-tsugimo');
    const showPair = state.launch.services.includes('tsugimo');
    return [
      error && h('p', { key: 'error', class: 'note', attrs: { role: 'alert' } }, error),
      showPair && status && !status.loggedIn && h('p', { key: 'login', class: 'note' }, this.t('links.login')),
      showPair &&
        status?.loggedIn &&
        h(
          'div',
          { key: 'pair', class: 'data' },
          h('span', null, h('b', null, this.t('links.pair')), h('small', { attrs: { role: 'status' } }, this.t(!pair ? 'links.unknown' : pair.on ? 'links.on' : pair.usable ? 'links.off' : 'links.notYet'))),
          h(Button, { model: { label: this.t('links.change'), look: 'plain' }, on: { 'ui-activate': () => void store.run(() => store.openLinksPage(status.manageUrl)) } }),
        ),
      showPair && status?.loggedIn && h('p', { key: 'about', class: 'note' }, this.t('links.about')),
      h('h3', { key: 'sent-title' }, this.t('links.sent')),
      sent.length === 0
        ? h('p', { key: 'none', class: 'note' }, this.t('links.sent.none'))
        : sent.map((r) => h('div', { key: `${r.weekStart}:${r.threadId}`, class: 'data' }, h('span', null, h('b', null, r.title), h('small', null, this.t('links.sent.item', { 週: r.weekStart, プロジェクト名: r.projectName }))))),
      h(Button, { key: 'reload', model: { label: this.t('links.reload'), look: 'plain' }, on: { 'ui-activate': () => void this.#loadLinks() } }),
    ];
  }
  async #loadLinks(): Promise<void> {
    const store = this.model.store;
    if (!store) return;
    const seq = ++this.#linksSeq;
    const loggedIn = store.state.account.state?.status === 'logged_in';
    if (this.#links.value) this.#links.value = { ...this.#links.value, loggedIn };
    // 送った記録は PC の中なので、RE:IT アカウントにつながらなくても出す
    const [status, sent] = await Promise.allSettled([store.consentStatus(), store.sentRecords()]);
    if (seq !== this.#linksSeq) return;
    const name = { サービス名: 'RE:IT アカウント' };
    this.#links.value = {
      status: status.status === 'fulfilled' ? status.value : null,
      sent: sent.status === 'fulfilled' ? sent.value : [],
      error: status.status === 'rejected' ? errorText(status.reason, name) : sent.status === 'rejected' ? errorText(sent.reason, name) : '',
      loggedIn,
    };
  }
  #threadCount(state: AppState): number {
    return state.projects.reduce((n, p) => n + p.threads.length, 0);
  }

  /** SC-09 ⑬ データ：件数・大きさ・消す（会話・今日の段取りの記録）と、設定を初めに戻す（F-SET-07） */
  #renderData(): Child {
    const data = this.#data.value;
    const item = (target: DataTarget, detail: string) =>
      h(
        'div',
        { key: target, class: 'data' },
        h('span', null, h('b', null, this.t(`device.data.${target}`)), h('small', null, detail)),
        h(Button, { model: { label: this.t(`device.data.${target}.action`), look: 'plain' }, on: { 'ui-activate': () => (this.#deleting.value = target) } }),
      );
    if (!data) return h('p', { key: 'loading', class: 'note' }, this.t('device.data.loading'));
    return [
      h('p', { key: 'note', class: 'note' }, this.t('device.data.note')),
      item('threads', this.t('device.data.size', { 件数: data.threads.count, 容量: formatBytes(data.threads.bytes) })),
      item('today', this.t('device.data.size', { 件数: data.today.count, 容量: formatBytes(data.today.bytes) })),
      // 週のふりかえりは Phase 2（D-56）。開けていなくても残っていれば消せるようにする
      (this.model.state?.launch.phase2 || data.reviews.count > 0) &&
        item('reviews', this.t('device.data.size', { 件数: data.reviews.count, 容量: formatBytes(data.reviews.bytes) })),
      // 作業セットも Phase 2。閉じていても残っていれば消せる
      (this.model.state?.launch.phase2 || data.worksets.count > 0) &&
        item('worksets', this.t('device.data.size', { 件数: data.worksets.count, 容量: formatBytes(data.worksets.bytes) })),
      item('settings', this.t('device.data.settings.detail')),
    ];
  }
  #confirmDelete(target: DataTarget, store: AppStore): Child {
    const data = this.#data.value;
    const counted = target !== 'settings' && data ? data[target] : null;
    return h(ConfirmDialog, {
      key: `delete-${target}`,
      model: {
        title: this.t(`device.data.${target}.action`),
        text: counted
          ? this.t('MSG-C-012', { 対象: this.t(`device.data.${target}`), 件数: counted.count, 容量: formatBytes(counted.bytes) })
          : this.t('device.data.settings.confirm'),
        action: this.t(`device.data.${target}.action`),
        run: async () => {
          if (await store.run(() => store.deleteData(target))) await this.#loadData();
          this.#deleting.value = null;
        },
      },
      on: { 'ui-dismiss': () => (this.#deleting.value = null) },
    });
  }
  async #loadData(): Promise<void> {
    const store = this.model.store;
    if (store) await store.run(async () => (this.#data.value = await store.dataSummary()));
  }
  #name(id: string): string {
    const { state, store } = this.model;
    const settings = state?.settings;
    return (state && store && settings && this.#rows(state, store, settings).find((r) => r.id === id)?.name) || '';
  }

  /** 1つの行。押すと、その項目だけを開く（go があれば別の画面へ）。開けない行は読むだけ */
  #row(row: SettingRow): Child {
    const run = row.go ?? (row.body ? () => this.#toggle(row.id as Row) : null);
    return h(
      'button',
      {
        key: row.id,
        class: run ? 'head' : 'head static',
        attrs: { type: 'button', 'aria-disabled': run ? null : 'true' },
        on: { click: () => run?.() },
      },
      h('b', null, row.name),
      h('span', null, row.value),
    );
  }
  #toggle(id: Row): void {
    const opening = this.#open.value !== id;
    this.#open.value = opening ? id : null;
    const store = this.model.store;
    if (opening && id === 'data') void this.#loadData();
    if (opening && id === 'links') void this.#loadLinks();
    // 始めたサービスだけを AI に許可できる（3.1.3）。開いたときに利用状態を読み直す
    if (opening && id === 'account' && store?.state.account.state?.status === 'logged_in') void store.run(() => store.loadServices());
    if (opening && id === 'skin' && store) {
      this.#skins = store.state.skins;
      void store.run(() => store.markSkinsSeen());
    }
  }

  #renderSkins(settings: Settings, store: AppStore): Child {
    const skins = this.#skins.length > 0 ? this.#skins : store.state.skins;
    return [
      h('p', { key: 'note', class: 'note' }, this.t('device.skin.note')),
      h(
        'fieldset',
        { key: 'skins', class: 'skins' },
        h('legend', null, this.t('device.skin.list')),
        skins.map((skin) =>
          h(
            'label',
            { key: skin.id, class: 'skin' },
            h(SkinSample, { model: { colors: skin } }),
            h(
              'span',
              null,
              h('input', {
                attrs: { type: 'radio', name: 'skin' },
                props: { checked: skin.id === settings.skinId },
                on: { change: () => void this.#pickSkin(skin, settings.skinId) },
              }),
              skin.name,
              skin.isNew && h('small', { class: 'new' }, this.t('device.skin.new')),
            ),
          ),
        ),
      ),
      h(Checkbox, {
        key: 'follow',
        model: { label: this.t('device.skin.follow'), checked: settings.followOsTheme },
        on: { 'ui-change': (e) => void store.run(() => store.updateSettings({ followOsTheme: e.detail === true })) },
      }),
    ];
  }
  async #pickSkin(skin: SkinOption, before: string): Promise<void> {
    const store = this.model.store!;
    if (!(await store.run(() => store.setSkin(skin.id)))) return;
    this.#undo.value = { text: this.t('MSG-I-009', { スキン名: skin.name }), run: () => store.setSkin(before) };
  }

  #renderCharacter(settings: Settings, store: AppStore): Child {
    const sample = voiceSample('shisho');
    return [
      h('p', { key: 'note', class: 'note' }, this.t('device.character.note')),
      h(Choice, {
        key: 'character',
        model: {
          label: this.t('device.character.list'),
          value: settings.characterId,
          look: 'cards',
          options: CHARACTERS.map((id) => ({
            value: id,
            label: this.t(`device.character.${id}`),
            detail: id === 'shisho' && sample ? `${sample.name}（${sample.mark}）「${sample.text}」` : this.t(`device.character.${id}.detail`),
          })),
        },
        on: { 'ui-change': (e) => void this.#pickCharacter(e.detail as CharacterId, settings.characterId) },
      }),
      h(Choice, {
        key: 'voice',
        model: {
          label: this.t('device.voice'),
          value: settings.voiceLevel,
          options: VOICE_LEVELS.map((id) => ({ value: id, label: this.t(`device.voice.${id}`) })),
        },
        on: { 'ui-change': (e) => void store.run(() => store.updateSettings({ voiceLevel: e.detail as Settings['voiceLevel'] })) },
      }),
    ];
  }
  async #pickCharacter(characterId: CharacterId, before: CharacterId): Promise<void> {
    const store = this.model.store!;
    if (!(await store.run(() => store.updateSettings({ characterId })))) return;
    this.#undo.value = {
      text: this.t('MSG-I-032', { キャラ名: this.t(`device.character.${characterId}`) }),
      run: () => store.updateSettings({ characterId: before }),
    };
  }
  #characterName(settings: Settings): string {
    return `${this.t(`device.character.${settings.characterId}`)}・${this.t(`device.voice.${settings.voiceLevel}`)}`;
  }
}
define(SettingsScreen);

/** 大きさを、読みやすい単位にする（1 KB 未満は「1 KB 未満」） */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes === 0 ? '0 KB' : '1 KB 未満';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
