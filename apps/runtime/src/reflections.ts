/**
 * 振り返りの問い（FR-31、AT-025、SC-11、約束11）。Phase 2（D-56）。
 * 体験の完了時と月1回まで、決めた問いを出す。答えなくてよい（今回は答えないを押せば、その月はもう出さない）。
 * 答えは SODATEAI の受け口（POST /api/v1/desktop/reflections、SODATEAI D81）に、問いの ID と選んだ答えだけで送る。
 * 自由記述は受けない・送らない。PC には「その月に答えた・答えなかった」の印だけを残す（答えの中身は残さない）。
 * KPI-7 は SODATEAI が自分の記録で測る（D-56⑦）。ここで送る applied_skill は SODATEAI の参考値。
 * 連携に価値があるか（link_value、KPI-9）は、SODATEAI と TSUGIMO の両方を始めた人にだけ聞く。
 */
import type { ServiceId, ServiceRegistry } from '#contracts/desktop-link';
import type { ReflectionAnswer, ReflectionPrompt, ReflectionQuestion } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { ParamsOf } from '#contracts/methods';
import type { ServiceClient } from './service-client.ts';
import type { Store } from './store.ts';

const JST_MS = 9 * 60 * 60 * 1000;

/** その時刻の、日本時間の年月（'YYYY-MM'） */
export function jstMonth(at: number): string {
  return new Date(at + JST_MS).toISOString().slice(0, 7);
}

export class Reflections {
  readonly #store: Store;
  readonly #registry: ServiceRegistry;
  readonly #services: Pick<ServiceClient, 'cached' | 'sendReflection'>;
  readonly #loggedIn: () => boolean;
  readonly #now: () => number;

  constructor(deps: { store: Store; registry: ServiceRegistry; services: Pick<ServiceClient, 'cached' | 'sendReflection'>; loggedIn: () => boolean; now: () => number }) {
    this.#store = deps.store;
    this.#registry = deps.registry;
    this.#services = deps.services;
    this.#loggedIn = deps.loggedIn;
    this.#now = deps.now;
  }

  /**
   * API-RFL-01（仮）。いま出す問い。出さないときは null：SODATEAI を開けていない・受け口が無い・ログインしていない・
   * SODATEAI をまだ始めていない・今月はもう答えた（答えなかった）
   */
  current(): ReflectionPrompt | null {
    const service: ServiceId = 'sodateai';
    if (!this.#registry.isOpen(service) || !this.#registry.hasPath(service, 'reflections') || !this.#loggedIn()) return null;
    const sodateai = this.#services.cached(service);
    if (!sodateai?.started) return null;
    const month = jstMonth(this.#now());
    if (this.#store.getReflectionMark(month)) return null;
    const both = this.#registry.isOpen('tsugimo') && this.#services.cached('tsugimo')?.started === true;
    const questions: ReflectionQuestion[] = both ? ['applied_skill', 'link_value'] : ['applied_skill'];
    // 体験を終えたときの問いは1回だけ。その後は月1回の問い
    const trigger = sodateai.trial?.hasResult && !this.#store.hasTrialReflection() ? 'trial_completed' : 'monthly';
    return { month, trigger, questions };
  }

  /**
   * API-RFL-02（仮）。本人が選んだ答えだけを送る。出していない問いは ERR-002。送れたら今月の印を付ける。
   * もう出していない（月が変わった・答えた・ログアウトした）なら ERR-006（画面は閉じて今日の段取りに戻る）
   */
  async answer(params: ParamsOf<'reflection.answer'>): Promise<void> {
    const prompt = this.current();
    if (!prompt || prompt.month !== params.month) throw new AppError('ERR-006');
    const answers: ReflectionAnswer[] = params.answers;
    // 1つも選んでいなければ送らない（答えないなら「今回は答えない」）
    if (answers.length === 0) throw new AppError('ERR-001', { issues: [{ field: 'answers', code: 'ERR-001' }] });
    answers.forEach((a, i) => {
      if (!prompt.questions.includes(a.questionId) || answers.findIndex((b) => b.questionId === a.questionId) !== i) {
        throw new AppError('ERR-002', { issues: [{ field: `answers[${i}].questionId`, code: 'ERR-002' }] });
      }
    });
    const now = this.#now();
    await this.#services.sendReflection('sodateai', {
      // 同じ月の答えは SODATEAI で1件（送り直しても増えない。2台目の PC で答えても、先に届いた答えが残る＝本人ごとに月1件、D81）
      eventId: `shishoai-reflection-${prompt.month}`,
      answeredAt: new Date(now).toISOString(),
      trigger: prompt.trigger,
      answers: answers.map((a) => ({ questionId: a.questionId, answer: a.answer })),
    });
    this.#store.markReflection(prompt.month, prompt.trigger, 'answered', now);
  }

  /** API-RFL-03（仮）。今回は答えない。今月はもう出さない（何も送らない）。もう出していなければ ERR-006 */
  skip(month: string): void {
    const prompt = this.current();
    if (!prompt || prompt.month !== month) throw new AppError('ERR-006');
    this.#store.markReflection(prompt.month, prompt.trigger, 'skipped', this.#now());
  }
}
