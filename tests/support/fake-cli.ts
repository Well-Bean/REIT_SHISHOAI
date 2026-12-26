/** テスト用の AI 本体を、Runtime に「見つかった CLI」として渡す。 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeCli {
  env: Record<string, string | undefined>;
  locate(bin: string): string | null;
  /** 次の起動から効く */
  set(patch: { version?: string; loggedIn?: boolean; model?: string; missing?: boolean; models?: { id: string; efforts: string[] }[] }): void;
  log(): { kind: string; args: string[]; hasKey?: boolean; hasUserKey?: boolean; appendSystemPrompt?: string | null; text?: string; params?: { model?: string; effort?: string; developerInstructions?: string | null; config?: Record<string, unknown>; input?: { text: string }[] } }[];
}

export function fakeCli(initial: Parameters<FakeCli['set']>[0] = {}): FakeCli {
  const file = join(mkdtempSync(join(tmpdir(), 'shishoai-cli-')), 'state.json');
  let state = initial;
  writeFileSync(file, JSON.stringify(state));
  return {
    env: { ...process.env, SHISHOAI_FAKE_STATE: file, OPENAI_API_KEY: 'user-own-key', ANTHROPIC_API_KEY: 'user-own-key' },
    locate: (bin) => (state.missing ? null : join(import.meta.dirname, 'fake-cli', `${bin}.mjs`)),
    set(patch) {
      state = { ...state, ...patch };
      writeFileSync(file, JSON.stringify(state));
    },
    log: () => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

/** installCodex の本体が使う場所 */
export const CODEX_ENV = { FAKE_NODE: process.execPath, FAKE_SCRIPT: join(import.meta.dirname, 'fake-cli', 'codex.mjs') };

/** Codex だけが入っている PC のまねをする。.cmd に日本語のパスを書くと化けるので、環境変数で渡す */
export function installCodex(dir: string): void {
  mkdirSync(dir);
  if (process.platform === 'win32') writeFileSync(join(dir, 'codex.cmd'), `@"%FAKE_NODE%" "%FAKE_SCRIPT%" %*\r\n`);
  else {
    writeFileSync(join(dir, 'codex'), `#!/bin/sh\nexec "$FAKE_NODE" "$FAKE_SCRIPT" "$@"\n`);
    chmodSync(join(dir, 'codex'), 0o755);
  }
}
