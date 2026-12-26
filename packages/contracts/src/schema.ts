/** 入力検証（API設計書「入力検証」）。1つの定義から検証と TypeScript の型の両方を作る。 */
export interface FieldIssue {
  field: string;
  code: 'ERR-001' | 'ERR-002' | 'ERR-003';
}
export interface Schema<T> {
  /** 問題があれば issues に足す。戻り値は issues が空のときだけ使う。 */
  parse(value: unknown, field: string, issues: FieldIssue[]): T;
  readonly optional?: boolean;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Shape = Record<string, Schema<unknown>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: undefined extends Infer<S[K]> ? K : never }[keyof S];
type ObjectOf<S extends Shape> = { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
  [K in OptionalKeys<S>]?: Infer<S[K]>;
};

function fail<T>(issues: FieldIssue[], field: string, code: FieldIssue['code']): T {
  issues.push({ field, code });
  return undefined as T;
}

export const s = {
  /** min を決めると、空白だけの値は断る。blank なら通す */
  string(opt: { min?: number; max?: number; pattern?: RegExp; trim?: boolean; blank?: boolean } = {}): Schema<string> {
    return {
      parse(value, field, issues) {
        if (typeof value !== 'string') return fail(issues, field, 'ERR-002');
        const text = opt.trim ? value.trim() : value;
        if ((opt.min ?? 0) > 0 && (opt.blank ? text : text.trim()) === '') return fail(issues, field, 'ERR-001');
        if (text.length < (opt.min ?? 0) || text.length > (opt.max ?? Infinity)) return fail(issues, field, 'ERR-003');
        if (opt.pattern && !opt.pattern.test(text)) return fail(issues, field, 'ERR-002');
        return text;
      },
    };
  },
  ulid(): Schema<string> {
    return s.string({ pattern: /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/ });
  },
  int(opt: { min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(value, field, issues) {
        if (!Number.isSafeInteger(value)) return fail(issues, field, 'ERR-002');
        const n = value as number;
        return n < (opt.min ?? -Infinity) || n > (opt.max ?? Infinity) ? fail(issues, field, 'ERR-003') : n;
      },
    };
  },
  /** 小数も受ける数（金額の目安など） */
  number(opt: { min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(value, field, issues) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return fail(issues, field, 'ERR-002');
        return value < (opt.min ?? -Infinity) || value > (opt.max ?? Infinity) ? fail(issues, field, 'ERR-003') : value;
      },
    };
  },
  bool(): Schema<boolean> {
    return { parse: (v, f, issues) => (typeof v === 'boolean' ? v : fail(issues, f, 'ERR-002')) };
  },
  oneOf<const T extends readonly string[]>(values: T): Schema<T[number]> {
    return {
      parse: (v, f, issues) => (typeof v === 'string' && values.includes(v) ? v : fail(issues, f, 'ERR-002')),
    };
  },
  array<T>(item: Schema<T>, opt: { max?: number } = {}): Schema<T[]> {
    return {
      parse(value, field, issues) {
        if (!Array.isArray(value)) return fail(issues, field, 'ERR-002');
        if (value.length > (opt.max ?? Infinity)) return fail(issues, field, 'ERR-003');
        return value.map((v, i) => item.parse(v, `${field}[${i}]`, issues));
      },
    };
  },
  optional<T>(inner: Schema<T>): Schema<T | undefined> {
    return {
      optional: true,
      parse: (v, f, issues) => (v === undefined || v === null ? undefined : inner.parse(v, f, issues)),
    };
  },
  /** 知らない項目は捨てる。 */
  object<S extends Shape>(shape: S): Schema<ObjectOf<S>> {
    return {
      parse(value, field, issues) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(issues, field, 'ERR-002');
        const out: Record<string, unknown> = {};
        for (const [key, schema] of Object.entries(shape)) {
          const raw = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
          const path = field ? `${field}.${key}` : key;
          if ((raw === undefined || raw === null) && !schema.optional) issues.push({ field: path, code: 'ERR-001' });
          else {
            const parsed = schema.parse(raw, path, issues);
            if (parsed !== undefined) out[key] = parsed;
          }
        }
        return out as ObjectOf<S>;
      },
    };
  },
};
