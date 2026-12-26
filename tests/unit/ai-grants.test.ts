/**
 * AI とサービスをつなぐ（FR-54、API-SVC-04・05、AT-061、SR-19）。
 * 偽の認証サービスで、サービスごとに確認コード方式（RFC 8628）で別の鍵を取り、ホームの下の置き場に本人だけが読める形で置く。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry, type ServiceId } from '#contracts/desktop-link';
import type { GrantsState } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { AiGrants, type AiKeyFile } from '#runtime/ai-grants';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { Store } from '#runtime/store';
import { FakeAccount } from '../support/fake-account.ts';

const ORIGINS: Record<ServiceId, string> = { sodateai: 'https://sodateai.example', tsugimo: 'https://tsugimo.example' };

async function setup(t: TestContext, options: { login?: boolean; started?: ServiceId[]; open?: ServiceId[] } = {}) {
  const auth = await FakeAccount.start(t);
  const home = mkdtempSync(join(tmpdir(), 'shishoai-grants-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = new Store(db);
  for (const service of options.started ?? SERVICE_IDS) {
    store.putServiceStatus({ service, started: true, planStatus: 'free', contract: 'free', trial: null, checkedAt: new Date().toISOString() });
  }
  const lines: string[] = [];
  const log = new Logger((line) => lines.push(line));
  const account = new Account({ origin: auth.origin, secrets: new MemorySecretStore(), log, publish: () => {} });
  t.after(() => account.dispose());
  const states: GrantsState[] = [];
  const secrets = new MemorySecretStore();
  const grants = new AiGrants({ account, registry: new ServiceRegistry(ORIGINS, options.open), store, secrets, home, deviceName: () => 'わたしの PC', log, publish: (s) => states.push(s) });
  if (options.login !== false) {
    const { url, done } = await account.begin('shishoai');
    await auth.browse(url);
    await done;
  }
  /** 本人がブラウザで許可するのを待って、置き場に置かれるまで待つ */
  const approve = async (userCode: string, ok = true) => {
    auth.decide(userCode, ok);
    const before = states.length;
    for (let i = 0; i < 100 && states.length === before; i++) await new Promise((r) => setTimeout(r, 20));
  };
  const file = (service: ServiceId) => JSON.parse(readFileSync(grants.fileOf(service), 'utf8')) as AiKeyFile;
  return { auth, home, store, lines, states, secrets, grants, approve, file };
}

test('閉じたサービス（D-53）には鍵を渡さず、どれも始めない', async (t) => {
  const { auth, grants, home } = await setup(t, { open: ['sodateai'] });
  await assert.rejects(grants.begin(['sodateai', 'tsugimo'], ['codex']), (e) => e instanceof AppError && e.code === 'ERR-003');
  assert.deepEqual(grants.state().pending, []);
  assert.equal(auth.aiKeys.size, 0);
  assert.equal(existsSync(join(home, '.reit')), false);
});

test('選んだサービスだけ、そのサービスを対象にした別の鍵を置く。あとから足すときはログインを求めない（AT-061）', async (t) => {
  const { auth, home, lines, secrets, grants, approve, file } = await setup(t);
  const { pending } = await grants.begin(['sodateai'], ['codex']);
  assert.equal(pending.length, 1);
  assert.equal(new URL(pending[0]!.url).origin, auth.origin, '許可の画面は認証サービスのもの');
  assert.deepEqual(grants.state().pending, ['sodateai']);
  await approve(pending[0]!.userCode);
  const sodateai = file('sodateai');
  const grant = auth.aiKeys.get(sodateai.refreshToken)!;
  assert.equal(grant.clientId, 'sodateai-ai', 'SODATEAI の AI の登録名で取った鍵（D-58③）');
  assert.deepEqual(grant.scopes, ['read', 'write', 'job', 'assess'], 'SODATEAI の Skills の範囲');
  assert.equal(grant.aiKind, 'codex');
  assert.equal(grant.deviceName, 'わたしの PC');
  assert.equal(sodateai.clientId, 'sodateai-ai', '道具と Skills が取り直す登録名');
  assert.equal(sodateai.origin, ORIGINS.sodateai);
  assert.equal(existsSync(grants.fileOf('tsugimo')), false, 'TSUGIMO の鍵は置かない');
  assert.ok(grants.fileOf('sodateai').startsWith(join(home, '.reit', 'credentials')), 'ホームの下の置き場');
  if (process.platform !== 'win32') assert.equal(statSync(grants.fileOf('sodateai')).mode & 0o777, 0o600, '本人だけが読める');
  assert.equal(secrets.get('sodateai'), sodateai.refreshToken, '取り消しに使う写しを資格情報ストアに');
  assert.deepEqual(grants.state().items.map((g) => [g.service, g.providers, g.keyLast4]), [['sodateai', ['codex'], sodateai.refreshToken.slice(-4)]]);

  // あとから TSUGIMO を足す：ログインし直さずに許可の画面だけ
  const calls = auth.calls.authorization_code;
  const more = await grants.begin(['tsugimo'], ['codex']);
  await approve(more.pending[0]!.userCode);
  assert.equal(auth.calls.authorization_code, calls);
  const tsugimo = file('tsugimo');
  assert.notEqual(tsugimo.refreshToken, sodateai.refreshToken, 'サービスごとに別の鍵');
  assert.equal(auth.aiKeys.get(tsugimo.refreshToken)?.clientId, 'tsugimo-ai');
  // TSUGIMO の Skills が使う範囲（TSUGIMO に登録した範囲。中継の agent は渡さない、初回体験の改善指示書 H1）
  assert.deepEqual(auth.aiKeys.get(tsugimo.refreshToken)?.scopes, ['read', 'write', 'job', 'approve', 'customers:read', 'customers:write']);
  // 鍵の本体を知らせ・ログに出さない
  const said = JSON.stringify(grants.state()) + lines.join('\n');
  assert.equal(said.includes(sodateai.refreshToken) || said.includes(tsugimo.refreshToken), false);
});

test('取り消すと、そのサービスの鍵だけを認証サービスで無効にして PC から消す', async (t) => {
  const { auth, secrets, grants, approve, file } = await setup(t);
  const { pending } = await grants.begin(['sodateai', 'tsugimo'], ['claude_code']);
  for (const p of pending) await approve(p.userCode);
  const sodateai = file('sodateai').refreshToken;
  const tsugimo = file('tsugimo').refreshToken;
  // AI が1つならその種類で取る
  assert.equal(auth.aiKeys.get(sodateai)?.aiKind, 'claude-code');
  await grants.revoke('sodateai');
  assert.deepEqual(auth.revoked, [sodateai]);
  assert.equal(existsSync(grants.fileOf('sodateai')), false);
  assert.equal(secrets.get('sodateai'), null);
  assert.equal(file('tsugimo').refreshToken, tsugimo, 'TSUGIMO の鍵はそのまま');
  assert.deepEqual(grants.state().items.map((g) => g.service), ['tsugimo']);
  await assert.rejects(grants.revoke('sodateai'), (e) => AppError.from(e).code === 'ERR-006');
});

test('始めていないサービス・ログインしていない・断られた・つながらないときは鍵を置かない', async (t) => {
  const notStarted = await setup(t, { started: ['sodateai'] });
  await assert.rejects(notStarted.grants.begin(['sodateai', 'tsugimo'], ['codex']), (e) => AppError.from(e).code === 'ERR-135');
  assert.equal(notStarted.auth.devices.size, 0, 'どれも始めない');

  const loggedOut = await setup(t, { login: false });
  await assert.rejects(loggedOut.grants.begin(['sodateai'], ['codex']), (e) => AppError.from(e).code === 'ERR-120');

  const denied = await setup(t);
  const { pending } = await denied.grants.begin(['tsugimo'], ['codex']);
  await denied.approve(pending[0]!.userCode, false);
  assert.deepEqual(denied.grants.state(), { items: [], pending: [], failed: [{ service: 'tsugimo', code: 'ERR-134' }] });
  assert.equal(existsSync(denied.grants.fileOf('tsugimo')), false);

  const down = await setup(t);
  down.auth.deviceDown = true;
  await assert.rejects(down.grants.begin(['tsugimo'], ['codex']), (e) => AppError.from(e).code === 'ERR-121');
  await assert.rejects(down.grants.begin([], ['codex']), (e) => AppError.from(e).code === 'ERR-003');
});

test('両方の AI に渡すときは種類を other で取る（OQ-51 仮置き）', async (t) => {
  const { auth, grants, approve, file } = await setup(t);
  const { pending } = await grants.begin(['sodateai'], ['claude_code', 'codex']);
  await approve(pending[0]!.userCode);
  assert.equal(auth.aiKeys.get(file('sodateai').refreshToken)?.aiKind, 'other');
});
