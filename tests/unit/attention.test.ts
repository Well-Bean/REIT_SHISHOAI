/** 本人の目が離れているときの OS の通知（F-APV-04、MSG-W-012・MSG-I-007・MSG-E-024） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Approval, Thread } from '#contracts/dto';
import { setMessages } from '#ui-kit/messages';
import messages from '../../resources/messages/ja.json' with { type: 'json' };
import { APPROVAL_WAIT_MS, Attention, NOTICE_NAME_MAX } from '../../apps/ui/src/attention.ts';

setMessages(messages);

const approval = (status: Approval['status']) => ({ id: 'a1', threadId: 't1', status }) as Approval;
const thread = (status: Thread['status'], more: Partial<Thread> = {}) => ({ id: 't1', provider: 'codex', title: 'ページを直す', status, panelService: null, ...more }) as Thread;

const settled = () => new Promise((r) => setTimeout(r, 0));

function setup(options: { shown?: boolean; watching?: boolean } = {}) {
  const notices: string[] = [];
  const toasts: string[] = [];
  const attention = new Attention({
    notify: async (title, body) => {
      notices.push(`${title}｜${body}`);
      return options.shown ?? true;
    },
    toast: (text) => toasts.push(text),
    watching: async () => options.watching ?? false,
    aiName: () => 'Codex',
  });
  return { attention, notices, toasts };
}

test('許可待ちが10分続いたら OS の通知を出す。その前に答えたら出さない', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { attention, notices } = setup();
  attention.approval(approval('pending'));
  t.mock.timers.tick(APPROVAL_WAIT_MS - 1);
  assert.deepEqual(notices, []);
  t.mock.timers.tick(1);
  assert.deepEqual(notices, ['SHISHOAI｜許可を待っています（10分）']);

  const second = setup();
  second.attention.approval(approval('pending'));
  t.mock.timers.tick(60_000);
  second.attention.approval(approval('approved'));
  t.mock.timers.tick(APPROVAL_WAIT_MS);
  assert.deepEqual(second.notices, []);
});

test('アプリが裏にあるときに会話が終わったら知らせる。見ているとき・止めたときは出さない', async () => {
  const away = setup();
  away.attention.thread(thread('running'), thread('completed'));
  await settled();
  assert.deepEqual(away.notices, ['Codexの処理が終わりました｜ページを直す']);
  assert.deepEqual(away.toasts, ['Codexの処理が終わりました：ページを直す']);

  const here = setup({ watching: true });
  here.attention.thread(thread('running'), thread('completed'));
  const stopped = setup();
  stopped.attention.thread(thread('running'), thread('stopped'));
  const idle = setup();
  idle.attention.thread(thread('completed'), thread('completed'));
  await settled();
  assert.deepEqual([...here.notices, ...stopped.notices, ...idle.notices], []);
});

test('通知を出せないときは、1度だけ「通知が許可されていません」を出す', async () => {
  const { attention, toasts } = setup({ shown: false });
  attention.thread(thread('running'), thread('failed'));
  attention.thread(thread('awaiting_approval'), thread('completed'));
  await settled();
  assert.equal(toasts.filter((x) => x.startsWith('通知が許可されていません')).length, 1);
});

test('長い題名は短くして「…」を付ける。横の窓の会話は、最初の頼みごとではなく場所を伝える', async () => {
  const { attention, notices } = setup();
  attention.thread(thread('running'), thread('completed', { title: `講座の\n${'あ'.repeat(80)}` }));
  attention.thread(thread('running'), thread('completed', { title: 'スキルを2つ組み合わせて', panelService: 'sodateai' }));
  await settled();
  const [long = '', panel] = notices.map((x) => x.split('｜')[1]!);
  assert.equal([...long].length, NOTICE_NAME_MAX);
  assert.match(long, /^講座の あ+…$/);
  assert.equal(panel, 'SODATEAI の横の窓で、返事を見られます');
});
