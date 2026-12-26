/**
 * 作業セット（FR-27・FR-28、AT-023、API-WST-01〜04、TBL-010）と、Phase 2 の開け閉め（D-56、AT-072）。
 * 有料契約者は作業セットを保存して開け、フォルダ（プロジェクト）・AI・指示・関連画面が揃う。
 * 契約が無い・切れると見るだけになり、理由が出る。
 */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { Harness } from '../support/harness.ts';
import { linkByRpc } from '../support/links.ts';

async function start(t: TestContext, options: { phase2?: boolean; open?: ServiceId[]; login?: boolean; link?: boolean; paid?: boolean; readStatus?: boolean } = {}) {
  const auth = await FakeAccount.start(t);
  const sodateai: FakePartner = await FakePartner.start(t, 'sodateai', { paid: options.paid ?? true, accepts: (token) => auth.appKey(token, 'sodateai') });
  const h = await Harness.start(t, {
    openPhase2: options.phase2 ?? true,
    accountUrl: auth.origin,
    accountSecrets: new MemorySecretStore(),
    serviceOrigins: { sodateai: sodateai.origin, tsugimo: 'http://127.0.0.1:9' },
    openServices: options.open ?? ['sodateai'],
  });
  if (options.login ?? true) {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
    // SHISHOAI 本体とサービスをつなぐ（D-58②。偽の認証サービスはすぐ許可する）
    if (options.link ?? true) await linkByRpc(h.client, ...(options.open ?? ['sodateai']));
    // 契約の写しを取る（画面は起動のときに読む）
    if ((options.link ?? true) && (options.readStatus ?? true)) await h.client.call('service.status', { service: 'sodateai' });
  }
  const thread = await h.newThread();
  return { h, sodateai, projectId: thread.projectId };
}

const ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

test('Phase 2 を開けていなければ作業セットは使えない。消すことはできる（AT-072）', async (t) => {
  const { h, projectId } = await start(t, { phase2: false, login: false });
  await assert.rejects(h.client.call('workset.list', {}), { code: 'ERR-005' });
  await assert.rejects(h.client.call('workset.save', { name: 'a', projectId }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('workset.open', { workSetId: ID }), { code: 'ERR-005' });
  await assert.rejects(h.client.call('workset.delete', { workSetId: ID, version: 1 }), { code: 'ERR-006' });
});

test('ログインしていない・有料契約が無いときは、理由つきで見るだけ（FR-28）', async (t) => {
  const anon = await start(t, { login: false });
  assert.deepEqual(await anon.h.client.call('workset.list', {}), { items: [], canOpen: false, reason: 'no_login', services: ['sodateai'], origins: { sodateai: anon.sodateai.origin } });
  await assert.rejects(anon.h.client.call('workset.save', { name: '講座募集', projectId: anon.projectId }), { code: 'ERR-127' });

  const free = await start(t, { paid: false });
  const list = await free.h.client.call('workset.list', {});
  assert.deepEqual([list.canOpen, list.reason], [false, 'no_paid']);
  await assert.rejects(free.h.client.call('workset.save', { name: '講座募集', projectId: free.projectId }), { code: 'ERR-127' });
});

test('AT-023 有料契約者は保存して開け、プロジェクト・指示・関連画面が揃う。契約が切れると見るだけになる', async (t) => {
  const { h, sodateai, projectId } = await start(t);
  const link = { service: 'sodateai' as const, url: `${sodateai.origin}/quests/01`, title: '講座のクエスト' };

  // 関連はそのサービスの画面だけ（ほかのオリジン・閉じたサービスは受けない、SR-4・D-53）
  await assert.rejects(h.client.call('workset.save', { name: '講座募集', projectId, links: [{ ...link, url: 'https://evil.example/quests/01' }] }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('workset.save', { name: '講座募集', projectId, links: [{ service: 'tsugimo', url: 'http://127.0.0.1:9/jobs/1', title: '仕事' }] }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('workset.save', { name: '講座募集', projectId, links: [{ ...link, url: `${sodateai.origin.replace('http://', 'http://user:pw@')}/q` }] }), { code: 'ERR-002' });
  await assert.rejects(h.client.call('workset.save', { name: '  ', projectId }), (e: { code?: string }) => e.code === 'ERR-001' || e.code === 'ERR-003');

  const { workSet } = await h.client.call('workset.save', { name: '講座募集', projectId, instructions: '募集文を先週の形で直して', links: [link] });
  assert.deepEqual([workSet.name, workSet.projectName, workSet.instructions, workSet.links, workSet.lastOpenedAt, workSet.version], ['講座募集', '試験', '募集文を先週の形で直して', [link], null, 1]);

  // 開くと、そのプロジェクトの新しい会話と、指示と関連画面が返る
  const opened = await h.client.call('workset.open', { workSetId: workSet.id });
  assert.equal(opened.thread.projectId, projectId);
  assert.equal(opened.instructions, '募集文を先週の形で直して');
  assert.deepEqual(opened.links, [link]);
  const listed = await h.client.call('workset.list', {});
  assert.equal(listed.canOpen, true);
  assert.ok(listed.items[0]!.lastOpenedAt);

  // 直す（版が違えば ERR-007）
  await assert.rejects(h.client.call('workset.save', { id: workSet.id, version: 9, name: '講座募集2', projectId }), { code: 'ERR-007' });
  const { workSet: renamed } = await h.client.call('workset.save', { id: workSet.id, version: workSet.version, name: '講座募集2', projectId, links: [link] });
  assert.equal(renamed.version, 2);

  // 契約が切れると、消さずに見るだけ。開けない
  sodateai.state.paid = false;
  await h.client.call('service.status', { service: 'sodateai' });
  const after = await h.client.call('workset.list', {});
  assert.deepEqual([after.canOpen, after.reason, after.items.map((w) => w.name)], [false, 'no_paid', ['講座募集2']]);
  await assert.rejects(h.client.call('workset.open', { workSetId: workSet.id }), { code: 'ERR-127' });

  // 再契約で戻る
  sodateai.state.paid = true;
  await h.client.call('service.status', { service: 'sodateai' });
  await h.client.call('workset.open', { workSetId: workSet.id });

  // 消す（関連先は消さない）。契約が無くても消せる
  sodateai.state.paid = false;
  await h.client.call('service.status', { service: 'sodateai' });
  await h.client.call('workset.delete', { workSetId: workSet.id, version: renamed.version });
  assert.deepEqual((await h.client.call('workset.list', {})).items, []);
});

test('契約の写しがまだ無ければ読みに行く（ログインし直した直後でも有料なら使える）', async (t) => {
  const { h } = await start(t, { readStatus: false });
  const list = await h.client.call('workset.list', {});
  assert.deepEqual([list.canOpen, list.reason], [true, null]);
});

test('権限は写しでなくそのたび確かめる。契約が分からなければ開けず、確かめ直してもらう（初回体験の改善指示書 H1・H02）', async (t) => {
  const { h, sodateai, projectId } = await start(t);
  const { workSet } = await h.client.call('workset.save', { name: '講座募集', projectId });
  // 写しは有料のまま、サービスでは契約が切れた：写しで開けてはいけない
  sodateai.state.paid = false;
  assert.deepEqual(await h.client.call('service.cached', { service: 'sodateai' }).then((r) => r.status?.planStatus), 'paid');
  await assert.rejects(h.client.call('workset.open', { workSetId: workSet.id }), { code: 'ERR-127' });
  // 有料に戻っても、つながらない・形が違うときは決め打ちしない（unknown）。次に確かめ直せば開ける
  sodateai.state.paid = true;
  sodateai.state.failNext = 1;
  assert.deepEqual(await h.client.call('workset.list', {}).then((l) => [l.canOpen, l.reason]), [false, 'unknown']);
  sodateai.state.garbleNext = true;
  await assert.rejects(h.client.call('workset.open', { workSetId: workSet.id }), (e: { code?: string; params?: { reason?: string } }) => e.code === 'ERR-127' && e.params?.reason === 'unknown');
  await h.client.call('workset.open', { workSetId: workSet.id });
});

test('サービスとつないでいなければ、買う案内でなくつなぐ案内（初回体験の改善指示書 H02）', async (t) => {
  const { h } = await start(t, { link: false });
  assert.deepEqual(await h.client.call('workset.list', {}).then((l) => [l.canOpen, l.reason]), [false, 'no_link']);
});

test('関連の画面はサービスごとに1つ。設定の「データ」から全部消せる（F-SET-07）', async (t) => {
  const { h, sodateai, projectId } = await start(t);
  const link = { service: 'sodateai' as const, url: `${sodateai.origin}/quests/01`, title: 'A' };
  await assert.rejects(h.client.call('workset.save', { name: '二つ', projectId, links: [link, { ...link, url: `${sodateai.origin}/quests/02`, title: 'B' }] }), { code: 'ERR-002' });
  await h.client.call('workset.save', { name: '一つ', projectId, instructions: '指示', links: [link] });
  const summary = await h.client.call('data.summary', {});
  assert.equal(summary.worksets.count, 1);
  assert.ok(summary.worksets.bytes > 0);
  await h.client.call('data.delete', { target: 'worksets' });
  assert.deepEqual((await h.client.call('workset.list', {})).items, []);
});
