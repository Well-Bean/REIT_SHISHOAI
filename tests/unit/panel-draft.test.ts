/**
 * 横の窓で送った文が、欄に残らないこと（D-70①）。
 * 「送った」の応答より先に会話の記録が届くことがある。その間に閉じても書き足しても、送った文は書きかけに戻らない。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PushEvent } from '#contracts/dto';
import { AppStore } from '../../apps/ui/src/app-store.ts';
import type { RpcClient } from '../../apps/ui/src/rpc-client.ts';

const service = 'sodateai' as const;
const PROJECT = 'P'.repeat(26);
const THREAD = 'T'.repeat(26);

async function setup() {
  let threadId: string | null = null;
  const reply = Promise.withResolvers<{ turnNo: number }>();
  const sent = Promise.withResolvers<void>();
  const rpc = {
    call: async (method: string) => {
      if (method === 'panel.start') threadId = THREAD;
      if (method === 'panel.get') return { panel: { isOpen: true, width: 390, agent: 'codex', choices: {}, threadId, projectId: threadId && PROJECT, state: 'ok' } };
      if (method === 'thread.send') {
        sent.resolve();
        return reply.promise;
      }
      return {};
    },
  } as unknown as RpcClient;
  const store = new AppStore();
  store.attach(rpc);
  await store.panel.load(service);
  store.writePanelDraft('見積の案内文');
  const sending = store.sendPanel('見積の案内文');
  await sent.promise;
  const arrive = async () => {
    store.receive({ type: 'threadEvent', data: { id: 'E'.repeat(26), threadId: THREAD, seq: 1, turnNo: 1, kind: 'user_message', payload: { text: '見積の案内文' }, createdAt: '2026-12-27T00:00:00.000Z' } } as unknown as PushEvent);
    await new Promise((r) => setTimeout(r, 60));
  };
  return { store, sending, reply, arrive };
}

test('AT-096 会話に載ったら、応答を待たずに欄を空ける。そのあと書いた文は、応答が届いても消えない', async () => {
  const { store, sending, reply, arrive } = await setup();
  assert.equal(store.panelDraft, '見積の案内文', '載るまでは残す');
  await arrive();
  assert.equal(store.panelDraft, '');
  store.writePanelDraft('次に頼むこと');
  reply.resolve({ turnNo: 1 });
  await sending;
  assert.equal(store.panelDraft, '次に頼むこと');
});

test('AT-096 送れなかったら、書いた文は欄に残る', async () => {
  const { store, sending, reply } = await setup();
  reply.reject(new Error('送れない'));
  await assert.rejects(sending);
  assert.equal(store.panelDraft, '見積の案内文');
});
