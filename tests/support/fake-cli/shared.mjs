/** テスト用の AI 本体の共通部品。ネットも利用枠も使わない。状態は SHISHOAI_FAKE_STATE のファイルで変える。 */
import { appendFileSync, readFileSync } from 'node:fs';

const file = process.env.SHISHOAI_FAKE_STATE;
export const state = {
  version: '999.0.0',
  loggedIn: true,
  models: ['a', 'b'].map((x) => ({ id: `model-${x}`, efforts: ['low', 'medium', 'high'] })),
  ...(file ? JSON.parse(readFileSync(file, 'utf8')) : {}),
};

/** 何で起動されたかを試験に伝える。鍵は有無だけを書く */
export function record(kind, extra = {}) {
  if (file) appendFileSync(`${file}.log`, `${JSON.stringify({ kind, args: process.argv.slice(2), ...extra })}\n`);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function lines(onMessage) {
  let rest = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop();
    for (const p of parts) if (p.trim()) onMessage(JSON.parse(p));
  });
  process.stdin.on('end', () => process.exit(0));
}
export const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
