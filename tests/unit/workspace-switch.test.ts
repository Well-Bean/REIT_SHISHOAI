/** 作業空間の切り替えの決まり（2.4.3、DP-8、AT-048）：キーと、サイコロの面の向き */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceOfKey } from '#contracts/workspace-keys';
import { cubeDirection } from '#ui-kit/cube';

const press = { key: '1', control: true, meta: false, alt: false, shift: false, repeat: false };

test('⌘／Ctrl＋1〜3 は SHISHOAI・SODATEAI・TSUGIMO', () => {
  assert.deepEqual(['1', '2', '3'].map((key) => workspaceOfKey({ ...press, key })), ['shishoai', 'sodateai', 'tsugimo']);
  assert.equal(workspaceOfKey({ ...press, control: false, meta: true }), 'shishoai');
});

test('ほかのキーや組み合わせ・押したままの繰り返しでは移らない', () => {
  for (const other of [{ key: '4' }, { key: '0' }, { key: 'toString' }, { control: false }, { meta: true }, { alt: true }, { shift: true }, { repeat: true }]) {
    assert.equal(workspaceOfKey({ ...press, ...other }), null, JSON.stringify(other));
  }
});

test('面の並びの先へは右から、手前へは左から来る。同じ面では回さない', () => {
  assert.equal(cubeDirection(0, 2), 'next');
  assert.equal(cubeDirection(3, 1), 'prev');
  assert.equal(cubeDirection(1, 1), null);
});
