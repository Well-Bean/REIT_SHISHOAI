/** ULID（DBP-4）。画面・Runtime の両方で使うため、Web Crypto だけに頼る。 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

let lastTime = -1;
let lastRandom: number[] = [];

/** 同じミリ秒の中でも、作った順に並ぶ。 */
export function ulid(now: number = Date.now()): string {
  if (now > lastTime) {
    lastTime = now;
    lastRandom = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b & 31);
  } else {
    let i = lastRandom.length - 1;
    while (i >= 0 && lastRandom[i] === 31) lastRandom[i--] = 0;
    if (i >= 0) lastRandom[i] = lastRandom[i]! + 1;
    else lastTime += 1;
  }
  let time = '';
  for (let i = 0, t = lastTime; i < 10; i++, t = Math.floor(t / 32)) time = ALPHABET[t % 32] + time;
  return time + lastRandom.map((n) => ALPHABET[n]).join('');
}

/**
 * ULID と同じ形の、時刻を含まない ID。匿名の端末 ID のように、作った時刻を外に出したくないものに使う。
 * 並び順には意味がない。
 */
export function randomId(): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => b & 31);
  // 先頭は 0〜7（ULID の形の決まり）
  random[0] = random[0]! & 7;
  return random.map((n) => ALPHABET[n]).join('');
}

export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && PATTERN.test(value);
}
