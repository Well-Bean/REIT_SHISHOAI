/**
 * 約束2（利用状態）を、提供側が本物の処理で返した応答そのもので確かめる（初回体験の改善指示書 H1・H01・H02、AT-078）。
 * 受け手の定義（paidField）から入力を作らない。写しは tests/fixtures/ にあり、提供側のリポジトリの試験が同じ値を確かめている。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ServiceRegistry } from '#contracts/desktop-link';
import { toPlanStatus } from '../../apps/runtime/src/service-client.ts';
import shared from '../fixtures/desktop-status-fixtures.json' with { type: 'json' };

const load = (name: string) => {
  const { _note, ...states } = JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
  assert.equal(typeof _note, 'string');
  return states;
};
const tsugimo = load('tsugimo-dsk-03.json');
const sodateai = load('sodateai-dsk-04.json');

test('H01：TSUGIMO の実際の応答を、所属なし・Free（目標の前・後）・成果あり・有料・切れた・停止中で区別する。残りの数は作らない', () => {
  const registry = new ServiceRegistry();
  const read = (state: string) => {
    const parsed = registry.parseStatus('tsugimo', tsugimo[state]);
    assert.ok(parsed.ok, `${state}: ${JSON.stringify(parsed)}`);
    return { ...parsed.value, planStatus: toPlanStatus(parsed.value) };
  };
  assert.deepEqual(read('noTenant'), { service: 'tsugimo', paid: false, started: false, contract: 'no_tenant', planStatus: 'none' });
  assert.deepEqual(read('freeBeforeGoal'), { service: 'tsugimo', paid: false, started: true, trial: { goalCreated: false, hasResult: false }, contract: 'free', planStatus: 'free' });
  assert.deepEqual(read('freeWithGoal'), { service: 'tsugimo', paid: false, started: true, trial: { goalCreated: true, hasResult: false }, contract: 'free', planStatus: 'free' });
  assert.deepEqual(read('freeDone'), { service: 'tsugimo', paid: false, started: true, trial: { goalCreated: true, hasResult: true }, contract: 'free_result', planStatus: 'free' });
  assert.deepEqual(read('paid'), { service: 'tsugimo', paid: true, started: true, contract: 'paid', planStatus: 'paid' });
  assert.deepEqual(read('twoTenantsOnePaid'), { service: 'tsugimo', paid: true, started: true, contract: 'paid', planStatus: 'paid' });
  // 解約済み・停止中は無料の体験と取り違えない（H-R03）
  assert.deepEqual(read('canceled'), { service: 'tsugimo', paid: false, started: true, contract: 'canceled', planStatus: 'expired' });
  assert.deepEqual(read('suspended'), { service: 'tsugimo', paid: false, started: true, contract: 'suspended', planStatus: 'expired' });
  // 支払いの遅れ：猶予中は有料、猶予が切れた・unpaid は「支払いの確かめ中」
  assert.deepEqual(read('pastDueInGrace'), { service: 'tsugimo', paid: true, started: true, contract: 'paid', planStatus: 'paid' });
  assert.deepEqual(read('pastDueEnded'), { service: 'tsugimo', paid: false, started: true, contract: 'payment_issue', planStatus: 'expired' });
  assert.deepEqual(read('unpaid'), { service: 'tsugimo', paid: false, started: true, contract: 'payment_issue', planStatus: 'expired' });
  for (const state of Object.keys(tsugimo)) {
    const parsed = registry.parseStatus('tsugimo', tsugimo[state]);
    assert.ok(parsed.ok && parsed.value.trial?.questsLeft === undefined, `${state} で残りの数を作らない`);
  }
});

test('H01：SODATEAI の実際の応答（API-DSK-04）も同じ読み方で区別する', () => {
  const registry = new ServiceRegistry();
  const read = (state: string) => {
    const parsed = registry.parseStatus('sodateai', sodateai[state]);
    assert.ok(parsed.ok, state);
    return { ...parsed.value, planStatus: toPlanStatus(parsed.value) };
  };
  assert.deepEqual(read('freeBeforeStart'), { service: 'sodateai', paid: false, started: false, trial: { questsLeft: 1, hasResult: false }, contract: 'not_started', planStatus: 'none' });
  assert.deepEqual(read('freeCleared'), { service: 'sodateai', paid: false, started: true, trial: { questsLeft: 0, hasResult: true }, contract: 'free_result', planStatus: 'free' });
  assert.deepEqual(read('growth'), { service: 'sodateai', paid: true, started: false, trial: { hasResult: false }, contract: 'paid', planStatus: 'paid' });
});

test('H02：欠けた・型の違う応答は読めない（無料にも有料にも決め打ちせず、取り直しにする）', () => {
  const registry = new ServiceRegistry();
  // 共通の名前（status.paid）を足す前の TSUGIMO の応答
  const before = { paid: false, status: { started: true, plan: 'free', paidActive: false, free: { goalCreated: false, hasResult: false } } };
  for (const bad of [before, {}, { status: null }, { status: { paid: 'false' } }, { status: { paid: false, trial: { hasResult: 'no' } } }, { status: { paid: false, trial: { hasResult: false, goalCreated: 1 } } }]) {
    assert.equal(registry.parseStatus('tsugimo', bad).ok, false, JSON.stringify(bad));
  }
});

// 写しが提供側の正とずれていないか（REIT_TSUGIMO_DIR に TSUGIMO の作業ツリーを渡したときだけ。本物どうしの試験 AT-078 と同じ渡し方）
test('H01：TSUGIMO の写しが、TSUGIMO の試験が確かめている応答と同じ', { skip: !process.env['REIT_TSUGIMO_DIR'] }, () => {
  const source = JSON.parse(readFileSync(`${process.env['REIT_TSUGIMO_DIR']}/backend/workers/api/test/fixtures/desktop-status.json`, 'utf8')) as Record<string, unknown>;
  delete source['_note'];
  assert.deepEqual(tsugimo, source);
});

// 連携契約 v0.5 約束2 の共通の応答例（SODATEAI の docs/contracts/desktop-status-fixtures.json と同じファイル。旧 shishoai PR #69 の足し直し、R0）
test('約束2：共通の応答例を読むと expect になる。status.paid を先に読み、plan から契約の状態を見分ける（H-R03）', () => {
  const registry = new ServiceRegistry();
  assert.ok(shared.cases.length >= 12);
  for (const c of shared.cases) {
    assert.deepEqual(registry.parseStatus(c.service as 'sodateai' | 'tsugimo', c.body), { ok: true, value: c.expect }, c.name);
  }
  // 無料の体験・有料・解約済み・停止中・支払いの確かめ中・事業者なしを、少なくとも1つずつ持つ
  const seen = new Set(shared.cases.map((c) => c.expect.contract));
  for (const state of ['not_started', 'free', 'free_result', 'paid', 'payment_issue', 'canceled', 'suspended', 'no_tenant']) assert.ok(seen.has(state), state);
});

test('H-R03：知らない plan・食い違い・plan の無い応答は「確かめられない」にし、有料にも無料にもしない', () => {
  const registry = new ServiceRegistry();
  const read = (service: 'sodateai' | 'tsugimo', status: Record<string, unknown>) => {
    const parsed = registry.parseStatus(service, { status });
    assert.ok(parsed.ok, JSON.stringify(status));
    return [parsed.value.contract, toPlanStatus(parsed.value)];
  };
  // TSUGIMO：猶予中の支払い遅れは有料、猶予が切れた・unpaid は支払いの確かめ中（TSUGIMO の isPaid と同じ）
  assert.deepEqual(read('tsugimo', { paid: true, started: true, plan: 'past_due', trial: null }), ['paid', 'paid']);
  assert.deepEqual(read('tsugimo', { paid: false, started: true, plan: 'past_due', trial: null }), ['payment_issue', 'expired']);
  assert.deepEqual(read('tsugimo', { paid: false, started: true, plan: 'unpaid', trial: null }), ['payment_issue', 'expired']);
  // 知らない値
  assert.deepEqual(read('tsugimo', { paid: false, started: true, plan: 'trialing' }), ['unknown', 'none']);
  assert.deepEqual(read('sodateai', { paid: true, started: true, plan: 'pro' }), ['unknown', 'none']);
  // 食い違い：無料のプランなのに paid が true、事業者なしなのに paid が true
  assert.deepEqual(read('sodateai', { paid: true, started: true, plan: 'free' }), ['unknown', 'none']);
  assert.deepEqual(read('tsugimo', { paid: true, started: false, plan: null }), ['unknown', 'none']);
  // SODATEAI は plan が null になることが無いので、null は確かめられない
  assert.deepEqual(read('sodateai', { paid: false, started: false, plan: null }), ['unknown', 'none']);
  // free_done は体験の成果の有無を返さなくても「体験を終えた」
  assert.deepEqual(read('tsugimo', { paid: false, started: true, plan: 'free_done', trial: null }), ['free_result', 'free']);
  // 長い plan も「確かめられない」（つながらないにはしない）
  assert.deepEqual(read('sodateai', { paid: false, started: true, plan: 'x'.repeat(100) }), ['unknown', 'none']);
  // plan の項目が無い応答
  assert.deepEqual(read('sodateai', { paid: true, started: true }), ['unknown', 'none']);
  // 定義の外の名前（Object の持ち物）を plan として受けない
  assert.deepEqual(read('sodateai', { paid: false, started: true, plan: 'constructor' }), ['unknown', 'none']);
});

// SODATEAI の写しとずれていないか（REIT_SODATEAI_DIR に SODATEAI の作業ツリーを渡したときだけ）
test('約束2：共通の応答例が SODATEAI の写しと同じ', { skip: !process.env['REIT_SODATEAI_DIR'] }, () => {
  const source = JSON.parse(readFileSync(`${process.env['REIT_SODATEAI_DIR']}/docs/contracts/desktop-status-fixtures.json`, 'utf8')) as unknown;
  assert.deepEqual(shared, source);
});
