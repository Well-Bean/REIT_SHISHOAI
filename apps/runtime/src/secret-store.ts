/** API キーの置き場所。OS の資格情報ストアだけに書く（SR-2）。 */
import { createRequire } from 'node:module';

export interface SecretStore {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): void;
}

const SERVICE = 'SHISHOAI';

/** Mac は Keychain、Windows は資格情報マネージャー */
export class KeyringSecretStore implements SecretStore {
  readonly #kind: string;
  readonly #service: string;
  /** kind は置き場の名前の頭（API キーは api-key、RE:IT アカウントは reit-account）。service は、画面の試験が本人の鍵に触らないための別の置き場 */
  constructor(kind = 'api-key', service = SERVICE) {
    this.#kind = kind;
    this.#service = service;
  }
  #entry(name: string) {
    // 使うときまで読み込まない
    const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as typeof import('@napi-rs/keyring');
    return new Entry(this.#service, `${this.#kind}:${name}`);
  }
  get(name: string): string | null {
    return this.#entry(name).getPassword();
  }
  set(name: string, value: string): void {
    this.#entry(name).setPassword(value);
  }
  delete(name: string): void {
    const entry = this.#entry(name);
    if (entry.getPassword() !== null) entry.deletePassword();
  }
}

/** テスト用 */
export class MemorySecretStore implements SecretStore {
  readonly #values = new Map<string, string>();
  get(name: string): string | null {
    return this.#values.get(name) ?? null;
  }
  set(name: string, value: string): void {
    this.#values.set(name, value);
  }
  delete(name: string): void {
    this.#values.delete(name);
  }
}
