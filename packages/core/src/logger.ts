/** ログの唯一の入口。値を書く前に秘密を必ず伏せる（SR-2・SR-8）。 */
export type LogFields = Record<string, string | number | boolean | null | undefined>;
export type LogSink = (line: string) => void;

const SECRET_KEY = /secret|token|password|api[-_]?key|authorization|cookie/i;
const SECRET_VALUE = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

export function redactText(text: string): string {
  return SECRET_VALUE.reduce((t, re) => t.replace(re, '[伏せ字]'), text);
}

export class Logger {
  readonly #sink: LogSink;
  constructor(sink: LogSink) {
    this.#sink = sink;
  }
  info(event: string, fields: LogFields = {}): void {
    this.#write('info', event, fields);
  }
  error(event: string, fields: LogFields = {}): void {
    this.#write('error', event, fields);
  }
  #write(level: string, event: string, fields: LogFields): void {
    const safe: LogFields = {};
    for (const [key, value] of Object.entries(fields)) {
      safe[key] = SECRET_KEY.test(key) ? '[伏せ字]' : typeof value === 'string' ? redactText(value) : value;
    }
    this.#sink(JSON.stringify({ at: new Date().toISOString(), level, event, ...safe }));
  }
}
