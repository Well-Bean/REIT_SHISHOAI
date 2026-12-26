/**
 * 本人の目が離れているときの知らせ（F-APV-04、3.1.7）。
 * 許可待ちが10分続いたら（MSG-W-012）、アプリが裏にあるときに会話が終わったら（MSG-I-007）、OS の通知を出す。
 * 通知を出せないときは、1度だけ MSG-E-024 で知らせる。中身は AI の名前と、短くした依頼の題名だけにする。
 */
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import type { Approval, Thread, ThreadStatus } from '#contracts/dto';
import { t } from '#ui-kit/messages';

/** 許可を待っている時間がこれを過ぎたら知らせる（10分） */
export const APPROVAL_WAIT_MS = 10 * 60 * 1000;

/** 通知に出す題名の長さ。Windows の通知は長い文を途中で切るので、2行に収まる長さで自分で切る */
export const NOTICE_NAME_MAX = 36;

/** 題名を1行の短い文にする。切ったことが分かるように「…」を付ける */
export function shortName(title: string): string {
  const letters = [...title.replace(/\s+/g, ' ').trim()];
  return letters.length > NOTICE_NAME_MAX ? `${letters.slice(0, NOTICE_NAME_MAX - 1).join('')}…` : letters.join('');
}

export interface AttentionDeps {
  /** OS の通知を出す。出せなければ false */
  notify(title: string, body: string): Promise<boolean>;
  /** アプリの中の知らせ（トースト） */
  toast(text: string): void;
  /** 本人がアプリを見ているか。サービスの画面を触っているときも「見ている」（窓に聞く） */
  watching(): Promise<boolean>;
  aiName(provider: string): string;
  waitMs?: number;
}

const ACTIVE: readonly ThreadStatus[] = ['running', 'awaiting_approval'];

export class Attention {
  readonly #deps: AttentionDeps;
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #warned = false;

  constructor(deps: AttentionDeps) {
    this.#deps = deps;
  }

  /** 許可の要求と、その決着の知らせを受ける */
  approval(approval: Approval): void {
    if (approval.status !== 'pending') {
      clearTimeout(this.#timers.get(approval.id));
      this.#timers.delete(approval.id);
      return;
    }
    if (this.#timers.has(approval.id)) return;
    const waitMs = this.#deps.waitMs ?? APPROVAL_WAIT_MS;
    this.#timers.set(
      approval.id,
      setTimeout(() => {
        this.#timers.delete(approval.id);
        this.#show(t('notice.title'), t('MSG-W-012', { 分: Math.round(waitMs / 60_000) }));
      }, waitMs),
    );
  }

  /** 会話の状態が変わった。動いていた会話が終わり、本人が見ていなければ知らせる */
  thread(before: Thread | undefined, after: Thread): void {
    if (!before || !ACTIVE.includes(before.status)) return;
    if (after.status !== 'completed' && after.status !== 'failed') return;
    void this.#ended(after);
  }

  /** 開いている間の待ちを全部やめる（つなぎ直しで読み直すとき） */
  reset(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  async #ended(thread: Thread): Promise<void> {
    if (await this.#deps.watching().catch(() => false)) return;
    const name = { 'AI 名': this.#deps.aiName(thread.provider) };
    // 横の窓の会話の題名は最初の頼みごとなので、いまの返事を表さない。場所を伝える
    const body = thread.panelService ? t('notice.panel', { サービス名: SERVICE_DEFINITIONS[thread.panelService].name }) : shortName(thread.title);
    this.#show(t('notice.ended', name), body, thread.panelService ? `${t('notice.ended', name)}。${body}` : t('MSG-I-007', { ...name, スレッド名: body }));
  }

  /** OS の通知と、アプリの中の知らせを出す。inside はアプリの中の1つの文 */
  #show(title: string, body: string, inside = body): void {
    this.#deps.toast(inside);
    void this.#deps.notify(title, body).then(
      (shown) => {
        if (shown || this.#warned) return;
        this.#warned = true;
        this.#deps.toast(t('MSG-E-024'));
      },
      () => {},
    );
  }
}
