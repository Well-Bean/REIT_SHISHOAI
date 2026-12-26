/** 見た目とキャラの設定（AT-039・040・063 のうち Runtime の分） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import aurora from '../../resources/skins/aurora.json' with { type: 'json' };
import sunrise from '../../resources/skins/sunrise.json' with { type: 'json' };
import { Harness } from '../support/harness.ts';

const dawn = { ...sunrise, id: 'dawn', name: 'DAWN' };

test('最初は AURORA・OS に合わせる・ししょー版・控えめ', async (t) => {
  const h = await Harness.start(t);
  const { settings } = await h.client.call('settings.get', {});
  assert.equal(settings.skinId, 'aurora');
  assert.equal(settings.followOsTheme, true);
  assert.equal(settings.characterId, 'shisho');
  assert.equal(settings.voiceLevel, 'soft');
  const { items, withdrawn } = await h.client.call('skins.list', {});
  assert.deepEqual(items.map((s) => [s.id, s.gate, s.isNew]), [['aurora', 'arch', false], ['sunrise', 'line', false]]);
  assert.equal(withdrawn, null);
});

test('スキンを選ぶと残り、元に戻せる。無いスキンは選べない', async (t) => {
  const h = await Harness.start(t);
  const { settings } = await h.client.call('settings.get', {});
  const next = (await h.client.call('skin.set', { version: settings.version, skinId: 'sunrise' })).settings;
  assert.equal(next.skinId, 'sunrise');
  await assert.rejects(h.client.call('skin.set', { version: next.version, skinId: 'nothing' }), /ERR-/);
  await h.shutdown();
  await h.boot();
  const back = (await h.client.call('settings.get', {})).settings;
  assert.equal(back.skinId, 'sunrise');
  assert.equal((await h.client.call('skin.set', { version: back.version, skinId: 'aurora' })).settings.skinId, 'aurora');
});

test('更新で足したスキンに「新しい」の印が付き、見たら消える', async (t) => {
  const h = await Harness.start(t, { skins: [aurora, sunrise, dawn] });
  const { items } = await h.client.call('skins.list', {});
  assert.deepEqual(items.filter((s) => s.isNew).map((s) => s.id), ['dawn']);
  await h.client.call('skins.seen', {});
  assert.deepEqual((await h.client.call('skins.list', {})).items.filter((s) => s.isNew), []);
});

test('取り下げたスキンを選んでいた人は AURORA に戻り、1度だけ知らせる', async (t) => {
  const h = await Harness.start(t, { skins: [aurora, sunrise, dawn] });
  const { settings } = await h.client.call('settings.get', {});
  await h.client.call('skin.set', { version: settings.version, skinId: 'dawn' });
  await h.restart({ skins: [aurora, sunrise] });
  assert.equal((await h.client.call('settings.get', {})).settings.skinId, 'aurora');
  assert.equal((await h.client.call('skins.list', {})).withdrawn, 'DAWN');
  await h.client.call('skins.seen', {});
  assert.equal((await h.client.call('skins.list', {})).withdrawn, null);
  await h.restart({ skins: [aurora, sunrise] });
  assert.equal((await h.client.call('skins.list', {})).withdrawn, null);
});

test('点検を通らないスキンは一覧に出さない', async (t) => {
  const h = await Harness.start(t, { skins: [aurora, sunrise, { ...dawn, tokens: { ...dawn.tokens, bg: 'url(https://example.com/x)' } }] });
  assert.deepEqual((await h.client.call('skins.list', {})).items.map((s) => s.id), ['aurora', 'sunrise']);
  assert.ok(h.logs.some((line) => line.includes('skin.rejected')));
});

test('キャラと声の強さを変えられる。決まった値だけ', async (t) => {
  const h = await Harness.start(t);
  const { settings } = await h.client.call('settings.get', {});
  const next = (await h.client.call('settings.update', { version: settings.version, characterId: 'plain', voiceLevel: 'off', followOsTheme: false })).settings;
  assert.deepEqual([next.characterId, next.voiceLevel, next.followOsTheme], ['plain', 'off', false]);
  // @ts-expect-error 決まっていない値
  await assert.rejects(h.client.call('settings.update', { version: next.version, voiceLevel: 'loud' }), /ERR-/);
});
