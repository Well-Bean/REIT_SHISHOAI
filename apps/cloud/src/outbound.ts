/** サービスから外へつなぐ唯一の入口（メール：EXT-09）。 */
import { AppError } from '#contracts/errors';
import type { InquiryBody } from '#contracts/service';
import type { Deps, Env } from './app.ts';

const TRIES = 3;

/** 問い合わせを運営の窓口に届ける。中身は保存しない。3回送れなければ ERR-129 */
export async function sendMail(env: Env, deps: Deps, inquiry: InquiryBody): Promise<void> {
  if (!env.RESEND_API_KEY) throw new AppError('ERR-129');
  const lines = (inquiry.diagnostics ?? []).map((d) => `${d.label}：${d.value}`);
  const text = [inquiry.body, '', '---', `返事の宛先：${inquiry.email}`, ...lines].join('\n');
  const mail = { from: env.MAIL_FROM, to: [env.INQUIRY_TO], reply_to: inquiry.email, subject: 'SHISHOAI への問い合わせ', text };
  for (let i = 0; i < TRIES; i++) {
    try {
      const response = await deps.fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify(mail),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return;
      // 送り先の形の誤りなどは、やり直しても同じ
      if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
    } catch {
      // つながらない・時間切れはやり直す
    }
  }
  throw new AppError('ERR-129');
}
