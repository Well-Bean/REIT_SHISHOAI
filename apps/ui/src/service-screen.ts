/**
 * SC-05 SODATEAI・SC-06 TSUGIMO の作業空間（FR-14、D-51⑤）。サービスの Web 画面は殻が窓の上に重ねて出すので、
 * ここは場所を空けて、その位置と大きさを殻に知らせるだけにする。サービスの名前は定義から受け取り、画面はどちらも同じ。
 * 重ねて出す画面は HTML より手前に来るので、確認の窓を出している間は隠す（covered）。
 * サービスの画面を読み込めないときは、殻が画面を隠すので、空けた場所に案内と「もう一度つなぐ」を出す（MSG-E-031、NFR-1）。
 * 上の細い帯に、体験と契約への導線を出す（FR-18〜20、D-69⑧）：ログインの前は無料の始め方、体験中は残りと「体験を続ける」、
 * 体験の後は「作ったものを見る」。契約の画面を開くのは「プランを見る」だけ。中身と判定は各サービスが返したまま（D-27）。有料契約なら帯は出さない。
 */
import type { ServiceId } from '#contracts/desktop-link';
import type { ServiceSnapshot } from '#contracts/dto';
import { PANEL_WIDTH } from '#contracts/dto';
import { Button } from '#ui-kit/components';
import { define, UiElement } from '#ui-kit/element';
import { h, type Child } from '#ui-kit/vdom';
import { SidePanel, type SidePanelModel } from './side-panel.ts';

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ServiceModel {
  service: ServiceId | null;
  name: string;
  /** 確認の窓などを上に出している */
  covered: boolean;
  /** サイコロの面が回っている（2.4.3）。殻の画面は回せないので、隠して写しを代わりに出す */
  turning: boolean;
  /** 前に出したときの画面の写し。まだ無ければ null */
  picture: ImageBitmap | null;
  show: (service: ServiceId, area: Area) => Promise<boolean>;
  hide: () => Promise<void>;
  /** サービスの画面を読み込めなかった（殻が画面を隠している） */
  failed: boolean;
  /** 画面をもう一度読み込む。読み終わるか、また失敗するまで待つ */
  retry: () => Promise<void>;
  /** RE:IT アカウントにログインしているか。null はまだ分からない */
  loggedIn: boolean | null;
  /** ブラウザでログイン中 */
  signingIn: boolean;
  /** SHISHOAI 本体とこのサービスがつながっているか（D-58②） */
  linked: boolean;
  /** ブラウザで「つなぐ」を待っている確認コード */
  linkCode: string | null;
  /** 前につなげなかった・切れた理由 */
  linkFailed: 'ERR-121' | 'ERR-134' | 'ERR-136' | null;
  /** 本体とサービスをつなぐ（ブラウザで「つなぐ」の画面を開く） */
  link: () => void;
  /** サービスが返した利用状態（つながらなければ前の写し） */
  status: ServiceSnapshot | null;
  /** 最後に確かめたとき、つながらなかった（MSG-E-031） */
  unreachable: boolean;
  login: () => void;
  /** 作業空間を使えるまでにブラウザで確かめる回数（計画 C の第1段。はじめに見せる） */
  trips: number;
  /** つないだあと、この画面のログインを SHISHOAI が自動で始められるか（始められないサービスは、本人が画面で押す） */
  tripsAuto: boolean;
  /** 契約の画面を既定のブラウザで開く（FR-20） */
  checkout: () => Promise<boolean>;
  /** 作ったものを見る画面を作業空間で開く（FR-19） */
  results: () => void;
  /** サービスの最初の画面を作業空間で開く（体験を続ける、D-69⑧） */
  home: () => void;
  /** 状態を確かめ直す（つながらないとき・契約から戻ったとき） */
  refresh: () => void;
  /** 横で AI と話す窓（FR-61）。窓を出さないサービスは null */
  panel: PanelSlot | null;
}

/** 横の窓の置き場。中身は SidePanel が描く */
export interface PanelSlot {
  isOpen: boolean;
  width: number;
  /** 開け閉め・幅を覚える */
  change: (change: { isOpen?: boolean; width?: number }) => void;
  model: Omit<SidePanelModel, 'narrow'>;
}

/** これより狭いと並べずに、窓と右の画面を入れ替える */
const BESIDE_MIN = 840;
/** 右の画面に残す幅 */
const AREA_MIN = 480;
const GAP = 12;
/** 矢印キーで動かす幅 */
const STEP = 20;

export class ServiceScreen extends UiElement<ServiceModel> {
  static readonly tag = 'app-service-screen';
  static override readonly css = `
    :host { position: relative; display: flex; flex-direction: column; gap: 10px; flex: 1; min-height: 0; padding-top: 34px; }
    /* 上の余白：右上のヘルプ・設定と、帯のボタンが重ならないように */
    .bar { display: flex; align-items: center; gap: 14px; padding: 10px 16px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; }
    .bar p { flex: 1; margin: 0; line-height: 1.6; }
    .bar .warn { color: var(--danger); }
    .open { position: absolute; top: 0; left: 0; }
    .row { flex: 1; min-height: 0; display: flex; }
    app-side-panel { flex: none; }
    .row.narrow app-side-panel { flex: 1; }
    .row.narrow .area { display: none; }
    .grip { flex: none; width: ${GAP}px; cursor: col-resize; touch-action: none; display: grid; place-content: center; }
    .grip::before { content: ''; width: 3px; height: 44px; border-radius: 3px; background: var(--border-strong); }
    .grip:hover::before, .grip:focus-visible::before { background: var(--accent); }
    .area { flex: 1; min-height: 0; min-width: 0; border-radius: 12px; background: #fff; }
    .area canvas { display: block; width: 100%; height: 100%; object-fit: cover; object-position: left top; border-radius: inherit; }
    .area .cover { display: grid; place-content: center; height: 100%; border-radius: inherit; background: var(--panel); font-size: 32px; font-weight: 800; }
    .area.failed { display: grid; place-content: center; justify-items: center; gap: 16px; padding: 24px; box-sizing: border-box; background: var(--panel); border: 1px solid var(--border); }
    .area.failed p { margin: 0; line-height: 1.8; text-align: center; }
  `;
  #observer: ResizeObserver | null = null;
  /** 最後に知らせた場所（同じなら知らせ直さない） */
  #last = '';
  /** 読み込み直している最中のサービス */
  readonly #retrying = this.state<ServiceId | null>(null);
  /** いま出しているサービス。開き直したときだけ、自分から読み込み直す */
  #opened: ServiceId | null = null;

  /** この場所の幅（並べられるかを決める） */
  readonly #room = this.state(0);
  /** つまんで動かしている途中の幅。離したら覚える */
  readonly #dragging = this.state<number | null>(null);
  /** 前に描いたとき窓が開いていたか（開いた・閉じたときだけフォーカスを移す） */
  #wasOpen: boolean | null = null;

  /** いま面に描いてある写し（同じなら描き直さない） */
  #drawn: ImageBitmap | null = null;

  protected defaults(): ServiceModel {
    return {
      service: null, name: '', covered: false, turning: false, picture: null, show: async () => false, hide: async () => {}, failed: false, retry: async () => {},
      loggedIn: null, signingIn: false, linked: false, linkCode: null, linkFailed: null, status: null, unreachable: false,
      login: () => {}, trips: 3, tripsAuto: true, link: () => {}, checkout: async () => false, results: () => {}, home: () => {}, refresh: () => {}, panel: null,
    };
  }
  protected override connected(): void {
    this.#observer = new ResizeObserver(() => {
      this.#room.value = this.clientWidth;
      this.#place();
    });
    this.#observer.observe(this);
    const place = () => this.#place();
    // 窓に戻ってきたら状態を確かめ直す（契約の画面から戻ったとき、FR-20。サービスの Web で体験が進んだとき）
    const back = () => {
      if (this.model.loggedIn) this.model.refresh();
    };
    window.addEventListener('resize', place);
    window.addEventListener('focus', back);
    // ネットが戻ったら、押さなくても読み込み直す
    const online = () => void this.#retry();
    window.addEventListener('online', online);
    this.addCleanup(() => {
      this.#observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('focus', back);
      window.removeEventListener('online', online);
      this.#last = '';
      this.#opened = null;
      void this.model.hide();
    });
  }
  protected override updated(): void {
    if (this.#opened !== this.model.service) {
      this.#opened = this.model.service;
      void this.#retry();
    }
    if (this.model.turning) this.#drawFace();
    else this.#drawn = null;
    // 幅は CSP で style 属性を使えないので、要素に直接入れる
    const panel = this.find('app-side-panel');
    if (panel) panel.style.width = this.#narrow ? '' : `${this.#fit(this.#dragging.value ?? this.model.panel!.width)}px`;
    this.#place();
    this.#moveFocus();
  }
  protected render(): Child {
    const { panel } = this.model;
    const narrow = this.#narrow;
    return [
      panel && !panel.isOpen && h(Button, { key: 'open', class: 'open', model: { label: this.t('panel.title'), look: 'chip' }, on: { 'ui-activate': () => panel.change({ isOpen: true }) } }),
      this.#renderBar(),
      h('div', { key: 'row', class: `row ${narrow ? 'narrow' : ''}` }, panel?.isOpen && this.#renderPanel(panel, narrow), this.#renderArea()),
    ];
  }
  get #narrow(): boolean {
    return this.model.panel?.isOpen === true && this.#room.value > 0 && this.#room.value < BESIDE_MIN;
  }
  /** 右に 480px を残せる幅。覚えた値は変えない */
  #fit(width: number): number {
    return Math.round(Math.min(Math.max(width, PANEL_WIDTH.min), PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, (this.#room.value || Infinity) - AREA_MIN - GAP)));
  }
  #renderPanel(panel: PanelSlot, narrow: boolean): Child {
    const width = this.#fit(this.#dragging.value ?? panel.width);
    return [
      h(SidePanel, { key: 'panel', attrs: { role: 'complementary', 'aria-label': this.t('panel.title') }, model: { ...panel.model, narrow }, on: { 'ui-dismiss': () => panel.change({ isOpen: false }) } }),
      !narrow &&
        h('div', {
          key: 'grip',
          class: 'grip',
          attrs: { role: 'separator', tabindex: 0, 'aria-orientation': 'vertical', 'aria-label': this.t('panel.width'), 'aria-valuenow': width, 'aria-valuemin': PANEL_WIDTH.min, 'aria-valuemax': PANEL_WIDTH.max },
          on: {
            pointerdown: (e) => {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              this.#dragging.value = width;
            },
            pointermove: (e) => {
              if (this.#dragging.value !== null) this.#dragging.value = this.#fit(e.clientX - this.getBoundingClientRect().x - GAP / 2);
            },
            pointerup: () => this.#drop(panel),
            pointercancel: () => this.#drop(panel),
            keydown: (e) => {
              const move = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
              if (!move) return;
              e.preventDefault();
              panel.change({ width: this.#fit(width + move) });
            },
          },
        }),
    ];
  }
  #drop(panel: PanelSlot): void {
    const width = this.#dragging.value;
    if (width === null) return;
    if (width !== panel.width) panel.change({ width });
    this.#dragging.value = null;
  }
  /** 開いたら入力欄へ、閉じたら「AI と一緒に」へ */
  #moveFocus(): void {
    const open = this.model.panel?.isOpen ?? false;
    const before = this.#wasOpen;
    this.#wasOpen = open;
    if (before === null || before === open || !this.model.panel) return;
    // 中身が描けてから移す
    setTimeout(() => this.find(open ? 'app-side-panel' : '.open')?.focus());
  }
  #renderArea(): Child {
    return [
      h('div', { key: 'area', class: `area ${this.model.failed ? 'failed' : ''}`, attrs: { role: 'region', 'aria-label': this.t('service.area', { サービス名: this.model.name }) } }, this.model.failed ? this.#renderFailed() : this.model.turning && this.#renderFace()),
    ];
  }
  /** 回っている間の面。前に出した画面の写し、まだ無ければサービスの名前 */
  #renderFace(): Child {
    if (this.model.picture) return h('canvas', { key: 'face', attrs: { 'aria-hidden': 'true' } });
    return h('div', { key: 'cover', class: 'cover', attrs: { 'aria-hidden': 'true' } }, this.model.name);
  }
  #drawFace(): void {
    const { picture } = this.model;
    const canvas = this.find<HTMLCanvasElement>('canvas');
    if (!canvas || !picture || this.#drawn === picture) return;
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext('2d')!.drawImage(picture, 0, 0);
    this.#drawn = picture;
  }
  #renderFailed(): Child {
    return [
      h('p', { key: 'failed', attrs: { role: 'alert' } }, this.t('MSG-E-031', { サービス名: this.model.name })),
      h(Button, { key: 'retry', model: { label: this.t('service.retry'), look: 'primary', busy: this.#retrying.value === this.model.service }, on: { 'ui-activate': () => void this.#retry() } }),
    ];
  }
  /** 画面と利用状態をいっしょに確かめ直す */
  async #retry(): Promise<void> {
    const { service, failed } = this.model;
    if (!failed || this.#retrying.value === service) return;
    this.#retrying.value = service;
    if (this.model.loggedIn) this.model.refresh();
    await this.model.retry();
    // 待つ間に、もう一方のサービスへ移っていたら触らない
    if (this.#retrying.value === service) this.#retrying.value = null;
  }

  /** 体験と契約への導線（FR-18〜20）。出すものが無ければ帯ごと出さない */
  #renderBar(): Child {
    const { name, loggedIn, signingIn, linked, linkCode, linkFailed, status, unreachable, failed } = this.model;
    const bar = (text: string, button?: { label: string; run: () => void; primary?: boolean; busy?: boolean }, warn = false) =>
      h(
        'div',
        { key: 'bar', class: 'bar', attrs: { role: 'status' } },
        h('p', { class: warn ? 'warn' : '' }, text),
        button && h(Button, { model: { label: button.label, look: button.primary === false ? 'plain' : 'primary', busy: button.busy ?? false }, on: { 'ui-activate': button.run } }),
      );
    if (loggedIn === null) return null;
    if (!loggedIn) {
      if (signingIn) return bar(this.t('MSG-I-019'));
      const intro = `${this.t('service.trial.intro', { サービス名: name })}。${this.t(this.model.tripsAuto ? 'service.trips' : 'service.tripsManual', { 回数: this.model.trips })}`;
      return bar(intro, { label: this.t('service.trial.start'), run: () => this.model.login(), primary: !failed });
    }
    // 本体とサービスの接続（D-58②）。つなぐまでは利用状態を読めない
    if (!linked) {
      if (linkCode) return bar(this.t('service.link.pending', { コード: linkCode }));
      const text = linkFailed === 'ERR-136' ? 'service.link.lost' : linkFailed ? 'service.link.failed' : 'service.link.intro';
      return bar(this.t(text, { サービス名: name }), { label: this.t('service.link.start', { サービス名: name }), run: () => this.model.link(), primary: !failed }, linkFailed !== null);
    }
    // 画面を読み込めないときの案内とボタンは、画面の場所に出す（同じことを2つ並べない）
    const retry = failed ? undefined : { label: this.t('service.retry'), run: () => this.model.refresh(), primary: false };
    if (unreachable && !status) return failed ? null : bar(this.t('MSG-E-031', { サービス名: name }), retry, true);
    if (!status) return null;
    // つながらないときは、前に確かめた状態だと分かるように出す。無料・有料と決め打ちせず、申し込みの案内も出さない（H-R03）
    if (unreachable) return bar(this.t('service.contract.stale', { サービス名: name, 日時: new Date(status.checkedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }), retry, true);
    // 契約の状態ごとの帯（H-R03）。判定はサービスのもので、ここは見せ分けるだけ
    switch (status.contract) {
      case 'paid':
        return null;
      case 'unknown':
        return bar(this.t('service.contract.unknown', { サービス名: name }), retry, true);
      case 'suspended':
        return bar(this.t('service.contract.suspended', { サービス名: name }), undefined, true);
      case 'no_tenant':
        return bar(this.t('service.contract.noTenant', { サービス名: name }));
      case 'payment_issue':
        return bar(this.t('service.contract.payment', { サービス名: name }), { label: this.t('service.contract.plans'), run: () => void this.#checkout() }, true);
      case 'canceled':
        return h(
          'div',
          { key: 'bar', class: 'bar', attrs: { role: 'status' } },
          h('p', null, this.t('service.contract.canceled', { サービス名: name })),
          h(Button, { model: { label: this.t('service.trial.results'), look: 'plain' }, on: { 'ui-activate': () => this.model.results() } }),
          h(Button, { model: { label: this.t('service.contract.plans'), look: 'primary' }, on: { 'ui-activate': () => void this.#checkout() } }),
        );
      default:
        break;
    }
    const trial = status.trial;
    // 体験の後：作ったものへの案内（FR-19）と、契約の画面を開く「プランを見る」（FR-20）
    if (status.contract === 'free_result') {
      const text = this.t('service.trial.after', { サービス名: name });
      return h(
        'div',
        { key: 'bar', class: 'bar', attrs: { role: 'status' } },
        h('p', null, text),
        h(Button, { model: { label: this.t('service.contract.plans'), look: 'plain' }, on: { 'ui-activate': () => void this.#checkout() } }),
        h(Button, { model: { label: this.t('service.trial.results'), look: 'primary' }, on: { 'ui-activate': () => this.model.results() } }),
      );
    }
    // 体験中：残りと「体験を続ける」（サービスの最初の画面）。契約は別の控えめなボタンにする
    if (status.started && trial) {
      if (trial.goalCreated === false) return bar(this.t('service.trial.noGoal', { サービス名: name }), { label: this.t('service.trial.goal'), run: () => this.model.home(), primary: false });
      const text = trial.questsLeft ? this.t('service.trial.left', { 数: trial.questsLeft }) : this.t(trial.questsLeft === 0 ? 'service.trial.used' : 'service.trial.doing');
      return h(
        'div',
        { key: 'bar', class: 'bar', attrs: { role: 'status' } },
        h('p', null, text),
        h(Button, { model: { label: this.t('service.contract.plans'), look: 'plain' }, on: { 'ui-activate': () => void this.#checkout() } }),
        h(Button, { model: { label: this.t('service.trial.continue'), look: 'primary' }, on: { 'ui-activate': () => this.model.home() } }),
      );
    }
    // 始める前：始め方はサービスの画面が出すので、帯は出さない
    return null;
  }

  async #checkout(): Promise<void> {
    await this.model.checkout();
  }

  #place(): void {
    const { service, turning } = this.model;
    const covered = this.model.covered || turning || this.#narrow;
    if (!service || !this.isConnected) return;
    if (covered) {
      if (this.#last !== 'hidden') void this.model.hide();
      this.#last = 'hidden';
      return;
    }
    const rect = (this.root.querySelector('.area') ?? this).getBoundingClientRect();
    const area = { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.round(rect.width), height: Math.round(rect.height) };
    if (area.width < 1 || area.height < 1) return;
    const key = `${service}:${area.x},${area.y},${area.width},${area.height}`;
    if (key === this.#last) return;
    this.#last = key;
    void this.model.show(service, area);
  }
}
define(ServiceScreen);
