/** 使い方と専用モード（FR-40・41、2.4.10、AT-038 のうち Runtime の分、API-SET-05・06） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError, type ErrorCode } from '#contracts/errors';
import { Harness } from '../support/harness.ts';

const code = (expected: ErrorCode) => (e: unknown) => e instanceof AppError && e.code === expected;

test('入口が分からない初回は決めずに残し（SC-14）、選んだら次からは聞かない', async (t) => {
  const h = await Harness.start(t);
  const first = (await h.client.call('usage.init', { entry: 'unknown' })).settings.usage;
  assert.deepEqual(first, { entry: 'unknown', modes: ['shishoai'], dedicatedMode: false, needsChoice: true, version: 1 });
  const chosen = (await h.client.call('usage.set', { version: first.version, modes: ['sodateai', 'shishoai'] })).settings.usage;
  assert.deepEqual(chosen.modes, ['shishoai', 'sodateai']);
  assert.equal(chosen.needsChoice, false);
  assert.equal(chosen.dedicatedMode, false);
  await h.shutdown();
  await h.boot();
  // 入口の印があとから来ても、決めた使い方は変えない
  const again = (await h.client.call('usage.init', { entry: 'tsugimo' })).settings.usage;
  assert.deepEqual(again.modes, ['shishoai', 'sodateai']);
  assert.equal(again.needsChoice, false);
});

test('入口が TSUGIMO のサイトなら TSUGIMO の専用モード、SHISHOAI のサイトなら3つすべて', async (t) => {
  const tsugimo = await Harness.start(t);
  const dedicated = (await tsugimo.client.call('usage.init', { entry: 'tsugimo' })).settings.usage;
  assert.deepEqual(dedicated, { entry: 'tsugimo', modes: ['tsugimo'], dedicatedMode: true, needsChoice: false, version: 2 });
  const all = await Harness.start(t);
  const usage = (await all.client.call('usage.init', { entry: 'shishoai' })).settings.usage;
  assert.deepEqual(usage.modes, ['shishoai', 'sodateai', 'tsugimo']);
  assert.equal(usage.dedicatedMode, false);
});

test('専用モードから普段使いを足すと専用モードでなくなり、減らすと戻る。0件・古い版・知らない使い方は受けない', async (t) => {
  const h = await Harness.start(t);
  let usage = (await h.client.call('usage.init', { entry: 'sodateai' })).settings.usage;
  assert.equal(usage.dedicatedMode, true);
  usage = (await h.client.call('usage.set', { version: usage.version, modes: ['sodateai', 'shishoai'] })).settings.usage;
  assert.equal(usage.dedicatedMode, false);
  await assert.rejects(h.client.call('usage.set', { version: usage.version, modes: [] }), code('ERR-113'));
  await assert.rejects(h.client.call('usage.set', { version: usage.version - 1, modes: ['sodateai'] }), code('ERR-007'));
  await assert.rejects(h.client.call('usage.set', { version: usage.version, modes: ['other' as 'sodateai'] }), code('ERR-002'));
  usage = (await h.client.call('usage.set', { version: usage.version, modes: ['sodateai'] })).settings.usage;
  assert.deepEqual([usage.modes, usage.dedicatedMode, usage.entry], [['sodateai'], true, 'sodateai']);
});
