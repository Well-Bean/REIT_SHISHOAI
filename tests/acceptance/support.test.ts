/** ヘルプと問い合わせ（FR-24、AT-022、API-HLP-01・02）：診断情報は本人が中身を見て選んだものだけを添える */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Harness } from '../support/harness.ts';
import { Service } from '../support/service.ts';

test('診断情報は版・OS・AI の状態・直近のエラーで、会話・フォルダ名は入らない', async (t) => {
  const h = await Harness.start(t);
  const thread = await h.newThread();
  await h.client.call('thread.send', { threadId: thread.id, text: '顧客名簿をまとめて' });
  await h.status(thread.id, 'completed');
  await h.client.call('thread.send', { threadId: thread.id, text: '落ちて' });
  await h.status(thread.id, 'failed');
  const { items } = await h.client.call('support.diagnostics', {});
  assert.deepEqual(items.map((i) => i.key), ['app', 'os', 'ai', 'errors']);
  assert.equal(items[0]!.value, '0.0.0-test');
  assert.match(items[3]!.value, /ERR-/);
  const all = JSON.stringify(items);
  for (const word of ['顧客名簿', h.folder, '試験', '作業 フォルダ']) assert.ok(!all.includes(word), word);
});

test('問い合わせ：選んだ診断情報だけが運営に届く。送れなければ ERR-129', async (t) => {
  const service = await Service.start(t);
  const h = await Harness.start(t, { apiUrl: `${service.url}/v1` });
  await h.client.call('support.send', { body: '起動が遅いです', email: 'user@example.com', diagnostics: ['app', 'os'] });
  assert.equal(service.mails.length, 1);
  const text = service.mails[0]!.text;
  assert.match(text, /起動が遅いです/);
  assert.match(text, /0\.0\.0-test/);
  assert.ok(!/AI の状態|直近のエラー/.test(text), text);
  assert.equal(service.mails[0]!.reply_to, 'user@example.com');

  service.failMails = 3;
  await assert.rejects(h.client.call('support.send', { body: 'もう一度', email: 'user@example.com', diagnostics: [] }), (e: { code?: string }) => e.code === 'ERR-129');
  await assert.rejects(h.client.call('support.send', { body: '', email: 'user@example.com', diagnostics: [] }), (e: { code?: string }) => e.code === 'ERR-001');
  await assert.rejects(h.client.call('support.send', { body: 'あ'.repeat(2001), email: 'user@example.com', diagnostics: [] }), (e: { code?: string }) => e.code === 'ERR-003');
  await assert.rejects(h.client.call('support.send', { body: 'あ', email: 'mail', diagnostics: [] }), (e: { code?: string }) => e.code === 'ERR-002');
  await h.restart({ apiUrl: 'http://127.0.0.1:9/v1' });
  await assert.rejects(h.client.call('support.send', { body: 'あ', email: 'user@example.com', diagnostics: [] }), (e: { code?: string }) => e.code === 'ERR-129');
});
