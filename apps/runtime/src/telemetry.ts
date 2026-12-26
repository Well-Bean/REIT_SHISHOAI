/**
 * 匿名の利用計測（FR-25、JOB-06）。
 * - 同意するまで何も数えず、何も送らない（AT-021・062）
 * - 数えるのは contracts/service.ts の機能の名前と回数だけ。会話・ファイル名・フォルダ名を入れる口が無い
 * - 送れなかった分は捨てる（あとで送り直さない）
 */
import type { PushEvent } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { TELEMETRY_FEATURES, type TelemetryBody, type TelemetryFeature } from '#contracts/service';
import type { Logger } from '#core/logger';
import { randomId } from '#core/ulid';
import type { EventBus } from './event-bus.ts';
import { send } from './http.ts';
import type { Store } from './store.ts';
import { localDate } from './today.ts';

/** KPI-2：初めて起動してから最初の答えが届くまで */
const FIRST_CHAT_LIMIT_MS = 15 * 60 * 1000;
const BATCH = 200;

export interface TelemetryDeps {
  store: Store;
  bus: EventBus;
  log: Logger;
  version: string;
  /** SHISHOAI サービスの API（無ければ送らない） */
  apiUrl: string | null;
  now: () => number;
}

export class Telemetry {
  readonly #deps: TelemetryDeps;
  #picked = false;
  #reviewed = false;
  #sending: Promise<void> = Promise.resolve();
  readonly #unsubscribe: () => void;

  constructor(deps: TelemetryDeps) {
    this.#deps = deps;
    this.#unsubscribe = deps.bus.subscribe((event) => this.#watch(event));
  }

  /** 起動したとき */
  launched(): void {
    this.#count('app.launch');
    this.#count(`character.${this.#deps.store.getSettings().characterId}`);
  }
  /** 会話の依頼を送ったとき（KPI-13） */
  chatSent(): void {
    this.#count('chat.turn');
  }
  /** SODATEAI にログインした状態で週のふりかえりを開いたとき。1回の起動で1回まで（KPI-15 の分母） */
  reviewOpened(): void {
    if (this.#reviewed) return;
    this.#reviewed = this.#count('review.open');
  }
  /** 週のふりかえりから SODATEAI に送れたとき（KPI-15 の分子）。送った中身は数えない */
  reviewSent(): void {
    this.#count('review.sent');
  }
  /** 今日の段取りのカードから始めたとき。1回の起動で1回まで（KPI-14） */
  todayPicked(): void {
    if (this.#picked) return;
    this.#picked = this.#count('today.pick');
  }

  /** API-SET-03。初めて聞いたときに匿名端末 ID を作る。やめたら、たまった分は捨て、送った分は消す依頼を出す */
  async setConsent(consent: boolean): Promise<void> {
    const { store, now } = this.#deps;
    const state = store.getTelemetryState();
    const first = state.consent === null;
    if (consent) {
      store.patchTelemetryState({ consent, askedAt: now(), anonDeviceId: state.anonDeviceId ?? randomId() });
      if (first) this.#count('onboarding.start');
      return;
    }
    store.clearTelemetry();
    store.patchTelemetryState({ consent, askedAt: now() });
    if (state.consent === true && state.anonDeviceId) {
      // 送れなくても、やめたことは先に決まる。消す依頼は次の機会にやり直す
      await this.#forget(state.anonDeviceId).catch(() => this.#deps.log.info('telemetry.delete.deferred'));
    }
  }

  /** API-TEL-02。運営の記録を消し、匿名端末 ID を新しくする。つながらなければ ERR-121 */
  async requestDelete(): Promise<void> {
    const state = this.#deps.store.getTelemetryState();
    if (!state.anonDeviceId) return;
    this.#deps.store.clearTelemetry();
    await this.#forget(state.anonDeviceId);
  }

  /** たまった分を送る（JOB-06）。同時に2回は走らせない */
  flush(signal?: AbortSignal): Promise<void> {
    this.#sending = this.#sending.then(() => this.#flush(signal)).catch(() => this.#deps.log.info('telemetry.send.failed'));
    return this.#sending;
  }

  dispose(): void {
    this.#unsubscribe();
  }

  async #flush(signal?: AbortSignal): Promise<void> {
    const { store, apiUrl, version } = this.#deps;
    const state = store.getTelemetryState();
    if (state.deletePending) await this.#forget(state.deletePending, signal).catch(() => {});
    if (!apiUrl || state.consent !== true || !state.anonDeviceId) return;
    for (;;) {
      const events = store.listTelemetry(BATCH);
      if (events.length === 0) return;
      const body: TelemetryBody = {
        anonDeviceId: state.anonDeviceId,
        appVersion: version,
        os: process.platform === 'darwin' ? 'mac' : 'windows',
        events: events.map((e) => ({ ...e, feature: e.feature as TelemetryFeature })),
      };
      // 送れても送れなくても、この分は PC から消す（送り直さない）
      store.takeTelemetry(events);
      const response = await send(`${apiUrl}/telemetry`, 'POST', body, signal);
      if (!response.ok) throw new Error(`telemetry ${response.status}`);
    }
  }

  async #forget(anonDeviceId: string, signal?: AbortSignal): Promise<void> {
    const { store, apiUrl, now } = this.#deps;
    let ok = false;
    try {
      ok = apiUrl !== null && (await send(`${apiUrl}/telemetry/${anonDeviceId}`, 'DELETE', undefined, signal)).ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      store.patchTelemetryState({ deletePending: anonDeviceId });
      throw new AppError('ERR-121', { params: { サービス名: 'SHISHOAI サービス' } });
    }
    const current = store.getTelemetryState();
    store.patchTelemetryState({
      deletePending: null,
      // 消したあとは別の端末として数える
      ...(current.anonDeviceId === anonDeviceId && { anonDeviceId: current.consent === true ? randomId() : null }),
    });
  }

  /** 最初の会話の答えが届いたら、15分以内だったかを1回だけ数える（KPI-2） */
  #watch(event: PushEvent): void {
    if (event.type !== 'thread' || event.data.status !== 'completed') return;
    const { store, now } = this.#deps;
    const state = store.getTelemetryState();
    if (state.firstChatAt !== null) return;
    const at = now();
    store.patchTelemetryState({ firstChatAt: at });
    this.#count('onboarding.first_chat', at - state.firstLaunchAt <= FIRST_CHAT_LIMIT_MS);
  }

  /** 数えたら true。同意が無いなどで数えなかったら false（1回だけの印はこのときに付けない） */
  #count(feature: TelemetryFeature, success = true): boolean {
    if (!TELEMETRY_FEATURES.includes(feature)) return false;
    const { store, now } = this.#deps;
    if (store.getTelemetryState().consent !== true) return false;
    store.countTelemetry(localDate(now()), feature, success);
    return true;
  }
}
