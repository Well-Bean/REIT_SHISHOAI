/** SC-02 AI をつなぐ。どこが悪いかと直し方を1つだけ示す。 */
import type { AiConnection, AiFix, ProviderId } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define } from '#ui-kit/element';
import { UiScreen, type Crumb, type NextStep, type Phase } from '#ui-kit/screen';
import { h, type Child } from '#ui-kit/vdom';
import type { GuidePage } from '../../desktop/src/bridge.ts';
import { nextAiStep, type AppState, type AppStore } from './app-store.ts';
import { ApiKeyDialog } from './parts/api-key-dialog.ts';
import { ConfirmDialog } from './parts/confirm-dialog.ts';
import { InstallGuideDialog } from './parts/install-guide-dialog.ts';
import { UsageLimitDialog } from './parts/usage-limit-dialog.ts';
import { usd } from './app-store.ts';

interface ConnectModel {
  state: AppState | null;
  store: AppStore | null;
  openGuide: (provider: ProviderId, page?: GuidePage) => Promise<void>;
  /** どこから開いたか。戻る先とパンくずが変わる */
  from: 'settings' | 'chat' | 'start';
}

declare global {
  interface UiEvents {
    /** 普段の画面に戻りたい */
    'app-back': void;
  }
}

export class ConnectScreen extends UiScreen<ConnectModel> {
  static readonly tag = 'app-connect-screen';
  static override readonly css = `
    h2 { flex: 1; margin: 0; font-size: 20px; }
    .cost { margin: 0 0 14px; font-size: 14px; line-height: 1.8; color: var(--text-muted); max-width: 860px; }
    /* 画面の幅に合わせて2枚〜1枚に並べる（1024×640 まで崩れない） */
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap: 18px; overflow: auto; margin-top: 4px; }
    .card { display: flex; flex-direction: column; gap: 4px; padding: 20px 24px 22px; background: color-mix(in srgb, var(--panel) 88%, transparent); border: 1px solid var(--border); border-radius: 22px; }
    .card.usable { border-color: var(--border-strong); }
    .head { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
    .badge { padding: 2px 12px; font-size: 12px; font-weight: 700; border: 1px solid currentColor; border-radius: 999px; color: var(--text-muted); }
    .badge.ok { color: var(--added); }
    .badge.ng { color: var(--danger); }
    .message { margin: 0 0 6px; line-height: 1.7; }
    .message.problem { color: var(--danger); }
    dl { display: grid; grid-template-columns: minmax(110px, 34%) 1fr; margin: 0; font-size: 14px; }
    dt, dd { margin: 0; padding: 12px 0; border-bottom: 1px solid var(--border); }
    dt { color: var(--text-muted); }
    dd { overflow-wrap: anywhere; }
    dd.mono { font-family: var(--font-mono, monospace); font-size: 13px; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
  `;
  readonly #busy = this.state(false);
  readonly #dialog = this.state<{ kind: 'key' | 'release' | 'limit' | 'install'; provider: ProviderId; from?: string | null; fromStatus?: AiConnection['versionStatus'] } | null>(null);

  protected defaults(): ConnectModel {
    return { state: null, store: null, openGuide: async () => {}, from: 'chat' };
  }
  /** サインインを終えて窓に戻ってきたら、確かめ直す（Runtime の待ちが時間切れになっていても、つながったと分かるように） */
  protected override connected(): void {
    super.connected();
    const back = () => {
      if (this.model.state?.signinOpened && !this.#busy.value) void this.#check();
    };
    window.addEventListener('focus', back);
    this.addCleanup(() => window.removeEventListener('focus', back));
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
    const ais = this.model.state?.ais ?? [];
    const next = nextAiStep(ais);
    if (next.kind === 'checking') return { label: this.t('ai.now'), text: this.t('ai.checking'), action: '', run: () => {} };
    const waiting = ais.find((a) => a.provider === this.model.state?.signinOpened);
    if (waiting && next.kind === 'fix') {
      return { text: this.t('ai.signinWait', { 'AI 名': waiting.label }), action: this.t('ai.signinRecheck'), run: () => void this.#check() };
    }
    if (next.kind === 'choose') return { text: this.t('ai.choose'), action: '', run: () => {} };
    if (next.kind === 'fix') {
      const { provider, fix } = next;
      return { text: this.t(fix.messageId, fix.params), action: this.t(`ai.fix.${fix.action}`), run: () => this.#fix(provider, fix) };
    }
    if (next.kind === 'none') return { label: this.t('ai.now'), text: this.t('ai.needOne'), action: '', run: () => {} };
    // 使える AI が1つあれば、それで始めるのが次の1手。残りの AI は任意（D-69④、H-02）
    const names = next.usable.map((a) => a.label).join('・');
    const text = next.usable.length === ais.length ? this.t('ai.allUsable', { 件数: ais.length }) : this.t('ai.someUsable', { 'AI 名': names });
    if (this.model.from === 'settings') return { label: this.t('ai.now'), text, action: '', run: () => {} };
    return { text, action: this.t(next.usable.length === 1 ? 'ai.startWithThis' : 'ai.start'), run: () => this.emit('app-back') };
  }
  protected override crumb(): Crumb {
    const fromSettings = this.model.from === 'settings';
    return {
      back: this.t(fromSettings ? 'device.backList' : this.model.from === 'start' ? 'ai.backStart' : 'ai.back'),
      path: fromSettings ? [this.t('device.title'), this.t('ai.title')] : ['SHISHOAI', this.t('ai.title')],
      run: () => this.emit('app-back'),
    };
  }
  protected override heading(): string {
    return this.t('ai.title');
  }
  protected renderReady(): Child {
    const { state, store } = this.model;
    if (!state || !store) return null;
    const open = this.#dialog.value;
    const ai = state.ais.find((a) => a.provider === open?.provider);
    const close = () => (this.#dialog.value = null);
    return [
      // つなぐ前に、契約と費用のことを先に伝える（D-69④）
      state.ais.every((a) => !a.usable) && h('p', { key: 'cost', class: 'cost' }, this.t('ai.costNote')),
      h('div', { key: 'cards', class: 'cards' }, state.ais.map((a) => this.#renderCard(a))),
      ai &&
        open?.kind === 'install' &&
        h(InstallGuideDialog, {
          key: 'install',
          model: {
            ai,
            from: open.from ?? null,
            fromStatus: open.fromStatus ?? 'not_found',
            install: () => store.installAi(ai.provider),
            openGuide: () => this.model.openGuide(ai.provider),
            next: () => {
              close();
              if (!ai.usable && ai.fix?.action === 'signin') this.#fix(ai.provider, ai.fix);
            },
          },
          on: { 'ui-dismiss': close },
        }),
      ai &&
        open?.kind === 'key' &&
        h(ApiKeyDialog, {
          key: 'key',
          model: {
            ai: ai.label,
            save: async (apiKey) => {
              await store.setApiKey(ai.provider, apiKey);
              close();
            },
          },
          on: { 'ui-dismiss': close },
        }),
      ai &&
        open?.kind === 'limit' &&
        h(UsageLimitDialog, {
          key: 'limit',
          model: {
            ai: ai.label,
            value: ai.usageLimitUsd,
            save: async (limitUsd) => {
              await store.setUsageLimit(ai.provider, limitUsd);
              close();
            },
          },
          on: { 'ui-dismiss': close },
        }),
      ai &&
        open?.kind === 'release' &&
        h(ConfirmDialog, {
          key: 'release',
          model: {
            title: this.t('ai.release'),
            text: this.t('MSG-C-009', { 'AI 名': ai.label, 方式: this.t(`ai.method.${ai.authMethod}`) }),
            action: this.t('ai.releaseYes'),
            run: async () => {
              await store.run(() => store.releaseAi(ai.provider));
              close();
            },
          },
          on: { 'ui-dismiss': close },
        }),
    ];
  }

  #renderCard(ai: AiConnection): Child {
    const { fix, label, provider } = ai;
    const checking = !ai.usable && !ai.checkedAt;
    const row = (name: string, value: Child, mono = false) => [h('dt', null, name), h('dd', mono ? { class: 'mono' } : null, value)];
    // どの AI のボタンかを、読み上げでも分かるようにする
    const button = (id: string, run: () => void, busy = false) =>
      h(Button, { key: id, model: { label: this.t(id, { 'AI 名': label }), busy }, on: { 'ui-activate': run } });
    const badge = checking ? ['', 'ai.checking'] : ai.usable ? ['ok', 'ai.badge.ok'] : ['ng', 'ai.badge.ng'];
    return h(
      'section',
      { key: provider, class: ai.usable ? 'card usable' : 'card', attrs: { 'aria-label': label } },
      h('div', { class: 'head' }, h('h2', null, label), h('span', { class: `badge ${badge[0]}` }, this.t(badge[1]!))),
      fix && h('p', { class: ai.usable ? 'message' : 'message problem' }, this.t(fix.messageId, fix.params)),
      ai.cliPath &&
        h(
          'dl',
          null,
          row(this.t('ai.row.place'), ai.cliPath, true),
          row(this.t('ai.row.version'), ai.cliVersion ?? '－'),
          row(this.t('ai.row.method'), this.#method(ai)),
          row(this.t('ai.row.models'), ai.modelCount === null ? '－' : this.t('ai.models', { 件数: ai.modelCount })),
          // 利用量の目安の上限は、API キー方式のときだけ（FR-34、Phase 2）
          this.#limits(ai) && row(this.t('usage.limit.row'), ai.usageLimitUsd === null ? this.t('usage.limit.none') : usd(ai.usageLimitUsd)),
        ),
      h(
        'div',
        { class: 'actions' },
        fix &&
          (fix.action === 'install' || fix.action === 'update') &&
          h(Button, { key: 'guide', model: { label: this.t(`ai.guide.${fix.action}`, { 'AI 名': label }) }, on: { 'ui-activate': () => this.#fix(provider, fix) } }),
        !ai.usable && button('ai.plans', () => void this.model.openGuide(provider, 'plans')),
        button('ai.checkButton', () => void this.#check(), this.#busy.value),
        ai.cliPath && ai.authMethod !== 'signin' && !ai.signinDisabled && button('ai.signinButton', () => this.#fix(provider, { action: 'signin' })),
        ai.cliPath && button('ai.keyButton', () => (this.#dialog.value = { kind: 'key', provider })),
        this.#limits(ai) && button('usage.limit.button', () => (this.#dialog.value = { kind: 'limit', provider })),
        ai.cliPath && ai.authMethod !== 'none' && button('ai.releaseButton', () => (this.#dialog.value = { kind: 'release', provider })),
      ),
    );
  }
  #limits(ai: AiConnection): boolean {
    return !!this.model.state?.launch.phase2 && ai.authMethod === 'api_key';
  }
  #method(ai: AiConnection): string {
    const name = this.t(`ai.method.${ai.authMethod}`);
    const detail = ai.authMethod === 'api_key' ? this.t('ai.last4', { 末尾: ai.apiKeyLast4 ?? '' }) : ai.authMethod === 'signin' ? ai.planLabel : null;
    return detail ? `${name}（${detail}）` : name;
  }
  #fix(provider: ProviderId, { action }: Pick<AiFix, 'action'>): void {
    const { store } = this.model;
    if (action === 'api_key') this.#dialog.value = { kind: 'key', provider };
    // 入れる・更新は、公式のページを開くだけにせず、手順と公式の1行を見せて本人が押して動かす（計画 B）
    else if (action === 'install' || action === 'update') {
      const ai = this.model.state?.ais.find((a) => a.provider === provider);
      this.#dialog.value = { kind: 'install', provider, from: ai?.cliVersion ?? null, fromStatus: ai?.versionStatus ?? 'not_found' };
    } else void store?.run(() => store.signIn(provider));
  }
  async #check(): Promise<void> {
    const { store } = this.model;
    this.#busy.value = true;
    await store?.run(() => store.checkAis());
    this.#busy.value = false;
  }
}
define(ConnectScreen);
