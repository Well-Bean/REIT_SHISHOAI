/**
 * 今日の段取りに SODATEAI・TSUGIMO の今日を足す（FR-44、2.4.12、約束3、AT-041）。
 * 偽の認証サービスと偽のサービスで、PC の中の会話がなくても並び方とつながらないときを確かめる。
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry, type ServiceId } from '#contracts/desktop-link';
import { Logger } from '#core/logger';
import { Account } from '#runtime/account';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { ServiceClient } from '#runtime/service-client';
import { Store } from '#runtime/store';
import { Today } from '#runtime/today';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { link, makeLinks } from '../support/links.ts';

async function setup(t: TestContext, login = true, open: readonly ServiceId[] = SERVICE_IDS) {
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of SERVICE_IDS) {
    partners[id] = await FakePartner.start(t, id, { started: true, accepts: (token) => auth.appKey(token, id) });
  }
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = new Store(db);
  const log = new Logger(() => {});
  const account = new Account({ origin: auth.origin, secrets: new MemorySecretStore(), log, publish: () => {} });
  t.after(() => account.dispose());
  const registry = new ServiceRegistry(Object.fromEntries(SERVICE_IDS.map((id) => [id, partners[id].origin])), open);
  const links = makeLinks(account, registry);
  const services = new ServiceClient({ account, links, registry, store, log });
  const today = new Today({ store, now: Date.now, services, registry, log });
  if (login) {
    const { url, done } = await account.begin('shishoai');
    await auth.browse(url);
    await done;
    await link(links, ...registry.openIds());
  }
  return { partners, today };
}

test('サービスの今日は TSUGIMO を前、SODATEAI を後ろに並べ、題名・期限・リンクだけを出す', async (t) => {
  const { partners, today } = await setup(t);
  partners.tsugimo.state.today = [{ title: '募集の下書きを見る', dueOn: '2026-12-12', path: '/jobs/1' }];
  partners.sodateai.state.today = [{ title: '今日のクエスト', path: '/quests/7' }];
  const plan = await today.get(['sodateai', 'tsugimo']);
  assert.deepEqual(plan.cards, [
    { kind: 'tsugimo', service: 'tsugimo', title: '募集の下書きを見る', dueOn: '2026-12-12', url: `${partners.tsugimo.origin}/jobs/1` },
    { kind: 'sodateai', service: 'sodateai', title: '今日のクエスト', dueOn: null, url: `${partners.sodateai.origin}/quests/7` },
  ]);
  // 頼まなかったサービスは問い合わせない
  assert.deepEqual((await today.get([])).cards, []);
});

test('ログインしていない・始めていなければ「無料で1つ作ってみる」を奥に1枚だけ。つながらないサービスは省く', async (t) => {
  const out = await setup(t, false);
  assert.deepEqual((await out.today.get(['sodateai', 'tsugimo'])).cards, [{ kind: 'try_free', service: 'sodateai', title: 'SODATEAI' }]);

  const notStarted = await setup(t);
  notStarted.partners.tsugimo.state.started = false;
  notStarted.partners.sodateai.state.today = [{ title: 'クエスト', path: '/q' }];
  assert.deepEqual((await notStarted.today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['sodateai', 'try_free']);

  const down = await setup(t);
  down.partners.tsugimo.state.today = [{ title: '仕事', path: '/j' }];
  down.partners.sodateai.state.failNext = 10;
  // 一度も確かめていないサービスがつながらないときは、始めたかも分からないので出さず、「試す」も勧めない
  assert.deepEqual((await down.today.get(['sodateai', 'tsugimo'])).cards.map((c) => c.kind), ['tsugimo']);
  // 始めたと分かっているサービスが読めないときは、0 件にせず「読めなかった」1枚にする（H-R02）
  down.partners.sodateai.state.failNext = 0;
  await down.today.get(['sodateai']);
  down.partners.sodateai.state.failNext = 10;
  const cards = (await down.today.get(['sodateai', 'tsugimo'])).cards;
  assert.deepEqual(cards.map((c) => c.kind), ['tsugimo', 'sodateai']);
  assert.equal(cards[1] && 'unreachable' in cards[1] && cards[1].unreachable, true);
});

test('閉じたサービス（D-53）は、頼まれても今日に出さず、「無料で1つ作ってみる」も出さない', async (t) => {
  const { partners, today } = await setup(t, true, ['sodateai']);
  partners.tsugimo.state.today = [{ title: '募集の下書きを見る', path: '/jobs/1' }];
  partners.sodateai.state.today = [{ title: '今日のクエスト', path: '/quests/7' }];
  const plan = await today.get(['sodateai', 'tsugimo']);
  assert.deepEqual(plan.cards.map((c) => c.kind), ['sodateai']);
  assert.deepEqual(partners.tsugimo.requests, []);
  const closed = await setup(t, false, []);
  assert.deepEqual((await closed.today.get(['sodateai', 'tsugimo'])).cards, []);
});

test('H03：TSUGIMO の今日の分がまだ無い（generated:false）ときは「今日はここまで」にせず、開いて今日の分を出す1枚にする', async (t) => {
  const { partners, today } = await setup(t);
  partners.tsugimo.state.generated = false;
  const cards = (await today.get(['tsugimo'])).cards;
  assert.deepEqual(cards, [
    { kind: 'tsugimo', service: 'tsugimo', title: 'TSUGIMO', dueOn: null, url: `${partners.tsugimo.origin}/`, notGenerated: true },
  ]);
  // 作ったあとに全部片づいた 0 件は、何も出さない（今日はここまで）
  partners.tsugimo.state.generated = true;
  assert.deepEqual((await today.get(['tsugimo'])).cards, []);
  // generated を返すはずの TSUGIMO が返さない 0 件は、片づいたとは言わず「確かめられない」1枚にする（H-R02）
  partners.tsugimo.state.generated = undefined;
  assert.deepEqual((await today.get(['tsugimo'])).cards, [
    { kind: 'tsugimo', service: 'tsugimo', title: 'TSUGIMO', dueOn: null, url: `${partners.tsugimo.origin}/`, unconfirmed: true },
  ]);
  // 件数があれば generated が無くてもそのまま出す
  partners.tsugimo.state.today = [{ title: '仕事', path: '/j' }];
  assert.deepEqual((await today.get(['tsugimo'])).cards.map((c) => ('title' in c ? c.title : '')), ['仕事']);
});

test('H-R02：今日の分の状態を見分ける（まだ作っていない・作って 0 件・全部片づいた・休みの日・事業者なし・読めない）', async (t) => {
  const { partners, today } = await setup(t);
  const tsugimo = async () => (await today.get(['tsugimo'])).cards;
  // 作って 0 件（休みの日・全部片づいた）は、サービスの判定のまま何も出さない（今日はここまで）
  partners.tsugimo.state.generated = true;
  assert.deepEqual(await tsugimo(), []);
  // まだ作っていない
  partners.tsugimo.state.generated = false;
  assert.deepEqual((await tsugimo()).map((c) => 'notGenerated' in c && c.notGenerated), [true]);
  // 読めない（5xx）：0 件や「今日はここまで」と取り違えない
  partners.tsugimo.state.failNext = 10;
  assert.deepEqual(await tsugimo(), [{ kind: 'tsugimo', service: 'tsugimo', title: 'TSUGIMO', dueOn: null, url: `${partners.tsugimo.origin}/`, unreachable: true }]);
  partners.tsugimo.state.failNext = 0;
  // 形の違う応答も読めない
  partners.tsugimo.state.garbleNext = true;
  assert.deepEqual((await tsugimo()).map((c) => 'unreachable' in c && c.unreachable), [true]);
  // 事業者なし（TSUGIMO の API-DSK-03 が started:false・plan:null）は、今日ではなく「無料で1つ作ってみる」
  const none = await setup(t);
  none.partners.tsugimo.state.started = false;
  none.partners.tsugimo.state.plan = null;
  assert.deepEqual((await none.today.get(['tsugimo'])).cards.map((c) => c.kind), ['try_free']);
  // SODATEAI は generated を返さないサービスなので、0 件は 0 件
  const sodateai = await setup(t);
  assert.deepEqual((await sodateai.today.get(['sodateai'])).cards, []);
});

test('AT-095：無料の体験を始めたが目標が無い TSUGIMO は「今日はここまで」ではなく「目標を決める」。決めたら、そのとおりに変わる', async (t) => {
  const { partners, today } = await setup(t);
  const { state } = partners.tsugimo;
  const flags = async () => (await today.get(['tsugimo'])).cards.map((c) => ('noGoal' in c && c.noGoal ? 'noGoal' : 'notGenerated' in c && c.notGenerated ? 'notGenerated' : 'other'));
  state.trial = { hasResult: false, goalCreated: false };
  state.generated = true;
  assert.deepEqual(await flags(), ['noGoal']);
  // サービスの Web で目標を決めた。写しは古いが、いまの状態を聞き直すので案内しない
  state.trial = { hasResult: false, goalCreated: true };
  assert.deepEqual(await flags(), []);
  state.generated = false;
  assert.deepEqual(await flags(), ['notGenerated']);
  // 件数があれば、目標の有無に関係なくそのまま出す
  state.trial = { hasResult: false, goalCreated: false };
  state.today = [{ title: '仕事', path: '/j' }];
  assert.deepEqual(await flags(), ['other']);
});
