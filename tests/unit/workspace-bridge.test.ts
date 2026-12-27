/** 作業空間の橋渡しの決まり（FR-33、SODATEAI 要件 v2.18 D86）：依頼の ID の形と、続けて頼ませない門 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SERVICE_DEFINITIONS } from '#contracts/desktop-link';
import { sightOf } from '#contracts/panel-sight';
import { RequestGate } from '#contracts/request-gate';
import { draftChangeOf, isRequestId, newsOf, topicOf } from '../../apps/desktop/src/workspace-bridge.ts';

test('依頼の ID は ULID の形だけを受ける', () => {
  assert.equal(isRequestId('01KCX5G7Z8Q9R0S1T2V3W4X5Y6'), true);
  for (const bad of ['', '01KCX5G7Z8Q9R0S1T2V3W4X5Y', '01KCX5G7Z8Q9R0S1T2V3W4X5Y6Z', '01kcx5g7z8q9r0s1t2v3w4x5y6', '01KCX5G7Z8Q9R0S1T2V3W4X5YI', 42, null, undefined, {}]) {
    assert.equal(isRequestId(bad), false, String(bad));
  }
});

test('AT-109 版2の知らせは、決まった名前・ID・1以上の版の数だけを写し、文は通さない', () => {
  const id = '01KCX5G7Z8Q9R0S1T2V3W4X5Y6';
  assert.deepEqual(newsOf({ kind: 'show', screen: 'alchemy', id, text: '中身' }), { kind: 'show', screen: 'alchemy', id });
  assert.deepEqual(newsOf({ kind: 'show', screen: 'home', id: null }), { kind: 'show', screen: 'home', id: null });
  assert.deepEqual(newsOf({ kind: 'draftChanged', draftId: id, version: 3, fields: {} }), { kind: 'draftChanged', draftId: id, version: 3 });
  for (const bad of [null, 'show', { kind: 'show', screen: '/admin', id: null }, { kind: 'show', screen: 'home', id: '../x' }, { kind: 'show', screen: 'home' }, { kind: 'draftChanged', draftId: id, version: 0 }, { kind: 'draftChanged', draftId: id, version: 1.5 }, { kind: 'eval' }]) assert.equal(newsOf(bad), null);
  assert.equal(draftChangeOf({ draftId: 'x', version: 1 }), null);
  assert.deepEqual([topicOf(undefined), topicOf('alchemy'), topicOf('x'), topicOf(null)], ['general', 'alchemy', null, null]);
});

test('同じ依頼は1回だけ（時間が経っても）、続けての依頼は間をあけてから、1時間に決めた数まで受ける', () => {
  const gate = new RequestGate(2_000, 3);
  assert.equal(gate.admit('sodateai:A', 0), true);
  assert.equal(gate.admit('sodateai:A', 5_000), false);
  assert.equal(gate.admit('sodateai:B', 1_000), false);
  assert.equal(gate.admit('sodateai:B', 2_000), true);
  assert.equal(gate.admit('sodateai:C', 4_000), true);
  assert.equal(gate.admit('sodateai:D', 6_000), false, '1時間に3件まで');
  assert.equal(gate.admit('sodateai:D', 3_600_000), true, '1時間たてば受ける');
  assert.equal(gate.admit('sodateai:A', 99 * 3_600_000), false, '同じ依頼は忘れない');
});

test('AI を始める合図は、本人がその画面を見ているときだけ通す。見えているものの知らせは残す（SEC-061）', () => {
  const sight = { screen: 'SC-05', filled: [], cue: 'another', n: 1 };
  assert.deepEqual(sightOf(sight), sight);
  assert.deepEqual(sightOf(sight, false), { screen: 'SC-05', filled: [] });
  assert.equal(sightOf({ ...sight, cue: '本人の文' }, false), null, '形の違うものは、見ていなくても断る');
});

test('橋渡しは SODATEAI の画面だけに渡す（TSUGIMO は使う用意ができるまで渡さない）', () => {
  assert.equal(SERVICE_DEFINITIONS.sodateai.workspaceBridge, true);
  assert.equal(SERVICE_DEFINITIONS.tsugimo.workspaceBridge, false);
  assert.deepEqual([SERVICE_DEFINITIONS.sodateai.sidePanel, SERVICE_DEFINITIONS.tsugimo.sidePanel], [true, false], '横の窓も SODATEAI だけ（OQ-54）');
});
