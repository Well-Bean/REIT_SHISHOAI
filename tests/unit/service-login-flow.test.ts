/**
 * H-R01：サービスとつないだ後、作業空間の画面のログインへ止まらずに進む道（計画 C の第1段、D-66 案）。
 * 画面の状態（AppStore）を偽の Runtime でまわし、行き先を開く回数とタイミングだけを確かめる。
 * - 作業空間から始めたら、つながった1回だけ、そのサービスの画面のログインを開く
 * - もうつながっていれば、つなぐ画面を出さずにすぐ開く
 * - 本人が選んでいないサービスの「つなぐ」は、始めない（D-69⑦、AT-093）
 * - もう一方のサービスがあとでつながっても、勝手にそちらへ移らない
 * - 途中で取り消した・時間切れ・ログアウト・ログインが切れたら、あとでつながっても開かない
 * - 「もう一度つなぐ」（接続が切れた後）でも、つながったらそのまま開く
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServiceId } from '#contracts/desktop-link';
import type { PushEvent, ServiceLinksState } from '#contracts/dto';
import { AppStore } from '../../apps/ui/src/app-store.ts';
import type { RpcClient } from '../../apps/ui/src/rpc-client.ts';

function setup(linked: ServiceId[] = []) {
  const calls: string[] = [];
  const pages: string[] = [];
  const opened: ServiceId[] = [];
  const runtime = { linked: [...linked] };
  const rpc = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push(params['service'] ? `${method}:${String(params['service'])}` : method);
      switch (method) {
        case 'account.login':
          return { url: 'https://account.test/login' };
        case 'service.links':
          return { linked: [...runtime.linked] };
        case 'service.link':
          return { url: runtime.linked.includes(params['service'] as ServiceId) ? null : `https://account.test/link/${String(params['service'])}` };
        case 'service.status':
          return { status: null };
        default:
          return {};
      }
    },
  } as unknown as RpcClient;
  const store = new AppStore();
  store.attach(rpc);
  store.setLaunch({ phase1b: true, origins: {}, phase2: false, services: ['sodateai', 'tsugimo'], entry: 'sodateai' });
  store.useAccountPage(async (url) => {
    pages.push(url);
    return true;
  });
  store.useWorkspaceOpener((service) => opened.push(service));
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const links = async (state: Partial<ServiceLinksState>) => {
    store.receive({ type: 'serviceLinks', data: { linked: [], pending: [], codes: {}, failed: [], ...state } } as PushEvent);
    await settle();
  };
  const account = async (status: 'logged_in' | 'logged_out' | 'expired') => {
    store.receive({ type: 'account', data: { status } } as PushEvent);
    await settle();
  };
  return { store, calls, pages, opened, runtime, links, account, settle };
}

test('H-R01：作業空間から始めると、ログイン→つなぐ→つながった1回だけ、その画面のログインを開く。もう一方がつながっても移らない', async () => {
  const { store, pages, opened, links, account } = setup();
  await store.login('sodateai');
  await account('logged_in');
  // ログインのあと、始めたサービスだけをつなぐ画面を出す（作業空間の画面はまだ開かない）
  assert.deepEqual(pages, ['https://account.test/login', 'https://account.test/link/sodateai']);
  assert.deepEqual(opened, []);
  await links({ linked: ['sodateai'] });
  assert.deepEqual(opened, ['sodateai']);
  // 同じ知らせがもう一度来ても、もう一方がつながっても、もう開かない
  await links({ linked: ['sodateai'] });
  await links({ linked: ['sodateai', 'tsugimo'] });
  assert.deepEqual(opened, ['sodateai']);
});

test('H-R01：もうつながっていれば、つなぐ画面を出さずに、すぐその画面のログインを開く', async () => {
  const { store, pages, opened, account } = setup(['sodateai']);
  await store.login('sodateai');
  await account('logged_in');
  assert.deepEqual(opened, ['sodateai']);
  // つなぐ画面は、つながっている方も、選んでいないもう一方も出さない
  assert.deepEqual(pages, ['https://account.test/login']);
});

test('H-R01・AT-093：ふだん使いから始めた（行き先なし）ときは、どのサービスもつなぎ始めず、つながっても作業空間へ移らない', async () => {
  const { store, calls, pages, opened, links, account } = setup();
  await store.login();
  await account('logged_in');
  assert.deepEqual(pages, ['https://account.test/login']);
  assert.equal(calls.some((c) => c.startsWith('service.link:')), false);
  await links({ linked: ['sodateai', 'tsugimo'] });
  assert.deepEqual(opened, []);
});

test('H-R01：つなぐのを途中で取り消した・時間切れなら、あとでつながっても勝手に開かない', async () => {
  const { store, opened, links, account } = setup();
  await store.login('sodateai');
  await account('logged_in');
  await links({ failed: [{ service: 'sodateai', code: 'ERR-134' }] });
  await links({ linked: ['sodateai'] });
  assert.deepEqual(opened, []);
});

test('H-R01：途中でログアウトした・ログインが切れたら、あとでつながっても開かない', async () => {
  const out = setup();
  await out.store.login('sodateai');
  await out.account('logged_in');
  await out.store.logout();
  await out.links({ linked: ['sodateai'] });
  assert.deepEqual(out.opened, []);

  const expired = setup();
  await expired.store.login('sodateai');
  await expired.account('logged_in');
  await expired.account('expired');
  await expired.links({ linked: ['sodateai'] });
  assert.deepEqual(expired.opened, []);
});

test('H-R01：接続が切れた後の「もう一度つなぐ」も、つながったらそのまま画面のログインを開く。つながっていればすぐ開く', async () => {
  const { store, pages, opened, links, runtime } = setup();
  await store.linkService('tsugimo', true);
  assert.deepEqual(pages, ['https://account.test/link/tsugimo']);
  assert.deepEqual(opened, []);
  runtime.linked.push('tsugimo');
  await links({ linked: ['tsugimo'] });
  assert.deepEqual(opened, ['tsugimo']);
  // もうつながっている状態で押したら、つなぐ画面を出さずに開く
  await store.linkService('tsugimo', true);
  assert.deepEqual(opened, ['tsugimo', 'tsugimo']);
  assert.equal(pages.length, 1);
});

test('AT-093：SODATEAI を使う画面から始めたログインは、SODATEAI だけをつなぎ、つながっても今の画面に残る', async () => {
  const { store, pages, opened, links, account } = setup();
  await store.login('sodateai', true);
  await account('logged_in');
  assert.deepEqual(pages, ['https://account.test/login', 'https://account.test/link/sodateai']);
  await links({ linked: ['sodateai'] });
  assert.deepEqual(opened, []);
  // 次のふつうのログインに、前の予定を持ち越さない
  const again = setup();
  await again.store.login('sodateai', true);
  await again.store.logout();
  await again.store.login();
  await again.account('logged_in');
  assert.equal(again.calls.some((c) => c.startsWith('service.link:')), false);
});

test('AT-094：利用状態の読み直しが重なっても、先に読み始めた古い答えで上書きしない', async () => {
  const waiting: ((value: unknown) => void)[] = [];
  const store = new AppStore();
  store.attach({ call: (method: string) => (method === 'service.status' ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve({})) } as unknown as RpcClient);
  store.setLaunch({ phase1b: true, origins: {}, phase2: false, services: ['tsugimo'], entry: 'unknown' });
  const [first, second] = [store.loadServices(), store.loadServices()];
  // 契約して窓に戻ったときの答えが先に届き、その前に出した問い合わせの答えがあとから届く
  waiting[1]!({ status: { contract: 'paid' } });
  await second;
  waiting[0]!({ status: { contract: 'free' } });
  await first;
  assert.equal(store.state.account.services.tsugimo?.contract, 'paid');
});
