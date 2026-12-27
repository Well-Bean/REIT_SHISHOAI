/**
 * SODATEAI の横で AI と話す窓（FR-61・FR-62、D-71、AT-103〜111）の Runtime の受入。
 * AI は台本のもの、SODATEAI は偽物。画面の動きは e2e、本物の AI は tests/real で確かめる。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { PANEL_NOTE, type ThreadEvent } from '#contracts/dto';
import type { TurnContext } from '#providers/adapter';
import { FakeAdapter } from '#providers/fake';
import type { HostToolResult } from '#providers/host-tools';
import { TALKS_PER_HOUR } from '#runtime/panels';
import { MemorySecretStore } from '#runtime/secret-store';
import { FakeAccount } from '../support/fake-account.ts';
import { PROGRESS_ID, QUEST_ID, SKILL_ID } from '../support/fake-co-drafts.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { Harness } from '../support/harness.ts';
import { linkByRpc } from '../support/links.ts';
import { ScriptAdapter } from '../support/script-adapter.ts';

type Script = Record<string, (folder: string, ctx: TurnContext) => unknown>;
const use = async (ctx: TurnContext, name: string, args: Parameters<NonNullable<TurnContext['tools']>['tools'][number]['call']>[0] = {}): Promise<HostToolResult> => {
  const tool = ctx.tools?.tools.find((x) => x.name === name);
  assert.ok(tool, `${name} が渡っていません`);
  return tool.call(args);
};
const parse = (r: HostToolResult) => JSON.parse(r.text.slice(r.text.indexOf('{'))) as { draftId: string; version: number; fields: Record<string, { value: unknown; writtenBy: string }> };

async function start(t: TestContext, options: { script?: Script; login?: boolean; link?: boolean } = {}) {
  const auth = await FakeAccount.start(t);
  const partner = await FakePartner.start(t, 'sodateai', { accepts: (token) => auth.appKey(token, 'sodateai') });
  const script = new ScriptAdapter(options.script ?? {});
  const h = await Harness.start(t, {
    accountUrl: auth.origin,
    accountSecrets: new MemorySecretStore(),
    serviceOrigins: { sodateai: partner.origin },
    openServices: ['sodateai', 'tsugimo'],
    adapters: () => [options.script ? script : new FakeAdapter('codex'), new FakeAdapter('claude_code')],
  });
  if (options.login ?? true) {
    const { url } = await h.client.call('account.login', { source: 'shishoai' });
    await auth.browse(url);
    for (let i = 0; (await h.client.call('account.status', {})).status !== 'logged_in'; i++) {
      if (i > 100) assert.fail('ログインできませんでした');
      await delay(20);
    }
    if (options.link ?? true) await linkByRpc(h.client, 'sodateai');
  }
  await h.client.call('models.list', { provider: 'codex' });
  /** 窓の会話で依頼を送り、終わるまで待つ */
  const say = async (threadId: string, text: string) => {
    await h.client.call('thread.send', { threadId, text });
    await h.status(threadId, 'completed');
  };
  const pushed = () => ({
    drafts: h.events.flatMap((e) => (e.type === 'panelDraft' ? [e.data] : [])),
    screens: h.events.flatMap((e) => (e.type === 'panelScreen' ? [e.data] : [])),
  });
  return { h, partner, script, say, pushed };
}
const notes = (events: ThreadEvent[]) => events.flatMap((e) => (e.kind === 'tool_use' && e.payload.name !== PANEL_NOTE.doing ? [[e.payload.name, e.payload.summary]] : []));
const service = 'sodateai' as const;

test('AT-103 窓は閉じて始まり、開け閉め・幅・モデルを AI ごとに覚える。一覧に無いモデルと、窓の無いサービスは断る', async (t) => {
  const { h } = await start(t);
  const { panel } = await h.client.call('panel.get', { service });
  const none = { model: null, reasoningEffort: 'default' };
  assert.deepEqual([panel.isOpen, panel.width, panel.threadId, panel.state, panel.choices], [false, 390, null, 'ok', { claude_code: none, codex: none }]);

  const set = async (change: object) => (await h.client.call('panel.set', { service, ...change })).panel;
  assert.equal((await set({ isOpen: true, width: 5000 })).width, 520);
  assert.equal((await set({ width: 10 })).width, 360);
  await set({ agent: 'codex' });
  await set({ model: 'model-b', reasoningEffort: 'high' });
  await assert.rejects(set({ model: 'no-such-model' }), { code: 'ERR-002' });
  await set({ agent: 'claude_code' });
  await h.restart();
  const kept = (await h.client.call('panel.get', { service })).panel;
  assert.deepEqual([kept.isOpen, kept.width, kept.agent, kept.choices.codex, kept.choices.claude_code], [true, 360, 'claude_code', { model: 'model-b', reasoningEffort: 'high' }, none]);
  assert.equal((await set({ agent: 'claude_code', model: '' })).choices.claude_code.model, null);
  await assert.rejects(h.client.call('panel.get', { service: 'tsugimo' as never }), { code: 'ERR-002' });
});

test('AT-104 窓のモデルは普段の会話の既定に影響せず、返事の途中は AI とモデルを変えられない。AI を変えると要点を引き継ぐ', async (t) => {
  const { h, say } = await start(t);
  await h.client.call('panel.set', { service, agent: 'codex', model: 'model-b', reasoningEffort: 'high' });
  const { thread } = await h.client.call('panel.start', { service, topic: 'alchemy' });
  assert.deepEqual([thread.model, thread.reasoningEffort, thread.permissionMode, thread.panelService, thread.provider], ['model-b', 'high', 'ask', 'sodateai', 'codex']);
  assert.ok(thread.workPath.startsWith(dirname(h.dbFile)) && existsSync(thread.workPath));
  const normal = await h.newThread();
  assert.deepEqual([normal.model, normal.panelService], [null, null]);

  await h.client.call('thread.send', { threadId: thread.id, text: '長い処理' });
  await h.status(thread.id, 'running');
  await assert.rejects(h.client.call('panel.set', { service, model: 'model-a' }), { code: 'ERR-008' });
  await assert.rejects(h.client.call('panel.set', { service, agent: 'claude_code' }), { code: 'ERR-008' });
  assert.equal((await h.client.call('panel.set', { service, isOpen: false })).panel.isOpen, false, '閉じても AI は止まらない');
  assert.equal((await h.client.call('thread.open', { threadId: thread.id, limit: 1 })).thread.status, 'running');
  await h.client.call('thread.stop', { threadId: thread.id });
  await h.status(thread.id, 'stopped');

  await h.client.call('panel.set', { service, model: 'model-a' });
  assert.equal((await h.client.call('thread.open', { threadId: thread.id, limit: 1 })).thread.model, 'model-a');
  const moved = (await h.client.call('panel.set', { service, agent: 'claude_code' })).panel;
  assert.notEqual(moved.threadId, thread.id);
  const next = (await h.client.call('thread.open', { threadId: moved.threadId!, limit: 1 })).thread;
  assert.deepEqual([next.provider, next.panelService, next.permissionMode], ['claude_code', 'sodateai', 'ask']);
  await say(next.id, 'つづき');

  // 「新しい会話」は、いまの会話を残して離れるだけ
  assert.equal((await h.client.call('panel.leave', { service })).panel.threadId, null);
  await h.client.call('thread.open', { threadId: next.id, limit: 1 });
  // 会話を消すと、窓は選んだ AI とモデルを残して空になる
  const again = (await h.client.call('panel.start', { service })).thread;
  await h.client.call('thread.delete', { threadId: again.id, removeWorktree: false });
  const empty = (await h.client.call('panel.get', { service })).panel;
  assert.deepEqual([empty.threadId, empty.choices.codex.model], [null, 'model-a']);
});

test('AT-105 話した内容が1つずつ下書きに書かれ、書くたびに右の画面へ1度ずつ知らせる。会話に道具の名前は出ない', async (t) => {
  const waits: number[] = [];
  const { h, partner, say, pushed } = await start(t, {
    script: {
      '講座を作りたい': async (_, ctx) => {
        assert.deepEqual(ctx.tools!.tools.map((x) => x.name), ['read_screen', 'read_draft', 'find_materials', 'start_draft', 'edit_draft', 'open_screen', 'ask_choices']);
        const found = JSON.parse((await use(ctx, 'find_materials', { query: '募集' })).text) as { materials: { id: string }[]; making: { progressId: string }[] };
        assert.deepEqual([found.materials.map((m) => m.id), found.making.map((m) => m.progressId)], [[SKILL_ID], [PROGRESS_ID]]);
        let draft = parse(await use(ctx, 'start_draft', { kind: 'alchemy' }));
        const answers: Record<string, string | string[]>[] = [{ name: '予習つき講座づくり' }, { task: '1回分の予習を作る' }, { criteria: ['10分で読める'] }, { purpose: 'ability' }];
        for (const fields of answers) {
          const at = performance.now();
          draft = parse(await use(ctx, 'edit_draft', { draftId: draft.draftId, version: draft.version, fields }));
          waits.push(performance.now() - at);
        }
      },
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '講座を作りたい');
  const draft = partner.coDrafts.drafts[0]!;
  assert.deepEqual([draft.version, draft.fields['name']], [5, { value: '予習つき講座づくり', author: 'ai' }]);
  assert.deepEqual(pushed().drafts.map((d) => [d.draftId, d.version]), [1, 2, 3, 4, 5].map((v) => [draft.id, v]));
  assert.deepEqual(pushed().screens, [{ service, screen: 'alchemy', id: draft.id }]);
  assert.ok(Math.max(...waits) < 1000, 'NFR-10 1秒以内');
  assert.ok(partner.coDrafts.writes.every((w) => (w.method === 'POST' ? w.idempotencyKey : w.ifMatch)));
  const shown = JSON.stringify(await h.history(thread.id));
  assert.ok(!/edit_draft|start_draft|shishoai_/.test(shown));
  assert.deepEqual(new Set(notes(await h.history(thread.id)).map(([n]) => n)), new Set([PANEL_NOTE.wrote]));
  // 待っている間に見せる、いましていること
  const steps = (await h.history(thread.id)).flatMap((e) => (e.kind === 'tool_use' && e.payload.name === PANEL_NOTE.doing ? [e.payload.summary] : []));
  assert.deepEqual(steps, ['find', 'think', ...Array.from({ length: 5 }, () => ['write', 'think']).flat()]);
});

test('AT-113 前に作ったものをもう一度使いたいと言われたら、工房でそれを開いて見せるだけで、始めない', async (t) => {
  const { h, partner, say, pushed } = await start(t, {
    script: { 前の予習を使いたい: async (_, ctx) => void (await use(ctx, 'open_screen', { screen: 'workshop', id: SKILL_ID })) },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '前の予習を使いたい');
  assert.deepEqual(pushed().screens, [{ service, screen: 'workshop', id: SKILL_ID }]);
  assert.equal(partner.coDrafts.writes.length, 0);
});

test('AT-113 前からある下書きを読む・直すときも、右の画面に出す。1回の依頼で1度だけで、調べるだけなら動かさない', async (t) => {
  const edit = (ctx: TurnContext, draft: { draftId: string; version: number }, name: string) => use(ctx, 'edit_draft', { draftId: draft.draftId, version: draft.version, fields: { name } });
  const { h, partner, say, pushed } = await start(t, {
    script: {
      始める: async (_, ctx) => void (await use(ctx, 'start_draft', { kind: 'alchemy' })),
      見せて: async (_, ctx) => {
        await use(ctx, 'read_draft', { show: true });
        await use(ctx, 'read_draft', { draftId: partner.coDrafts.drafts[0]!.id, show: true });
      },
      相談だけ: async (_, ctx) => void (await use(ctx, 'read_draft', { show: false })),
      直して: async (_, ctx) => {
        const { id, version } = partner.coDrafts.drafts[0]!;
        await edit(ctx, parse(await edit(ctx, { draftId: id, version }, '一')), '二');
      },
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  for (const [text, times] of [['始める', 1], ['見せて', 2], ['相談だけ', 2], ['直して', 3]] as const) {
    await say(thread.id, text);
    const { id } = partner.coDrafts.drafts[0]!;
    assert.deepEqual(pushed().screens, Array.from({ length: times }, () => ({ service, screen: 'alchemy', id })), text);
  }
});

test('AT-114 右に出ているものを毎回の依頼に1行で添え、AI は中身を読める。画面の知らせに、本人の文は入れられない', async (t) => {
  const read: Record<string, unknown>[] = [];
  const { h, partner, script, say } = await start(t, { script: { 何を入れる: async (_, ctx) => void read.push(JSON.parse((await use(ctx, 'read_screen')).text.replace(/^[^{]*$/, '{}')) as Record<string, unknown>) } });
  const see = (sight: object) => h.client.call('panel.screen', { service, sight: { filled: [], ...sight } as never });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '何を入れる');
  assert.deepEqual(read.pop(), {}, '知らせが無ければ、分からないと答える');

  await see({ screen: 'SC-05', id: QUEST_ID, step: 'answer', item: 'who', at: 1, total: 5 });
  await say(thread.id, '何を入れる');
  assert.match(script.texts.at(-1)!, /質問に答えて作る」の 1 \/ 5 問目/);
  const quest = read.pop()! as { askingNow: string; canPress: string[]; question: string; quest: { progressId: string; text: string; questions: { ask: string }[] } };
  assert.deepEqual([quest.askingNow, quest.question, quest.quest.progressId, quest.quest.questions[0]!.ask], ['who', '1 / 5', PROGRESS_ID, 'だれが読みますか？']);
  assert.ok(quest.canPress.includes('次へ') && quest.quest.text.length < 4100);

  await see({ screen: 'SC-05', id: SKILL_ID, step: 'answer' });
  await say(thread.id, '何を入れる');
  assert.ok('note' in read.pop()!, '始めていないクエストは、読めないと伝える');
  await see({ screen: 'SC-04' });
  const calls = partner.requests.length;
  await say(thread.id, '何を入れる');
  assert.match(String(read.pop()!['screen']), /ホーム/);
  assert.equal(partner.requests.length, calls);

  for (const bad of [{ screen: 'ホーム' }, { screen: 'SC-05', step: '本人の文' }, { screen: 'SC-05', id: '../me' }, { screen: 'SC-05', filled: ['本人の答え'] }, { screen: 'SC-05', at: 0 }]) await assert.rejects(see(bad), JSON.stringify(bad));
  assert.doesNotMatch(JSON.stringify(await h.history(thread.id)), /read_screen|SC-05/);
});

test('AT-116 AI は、押すだけで答えられる問いを1回の依頼で1つ出せる。別の AI に替えても、問いは引き継ぐ', async (t) => {
  const failed: (boolean | undefined)[] = [];
  const { h, say } = await start(t, {
    script: {
      聞いて: async (_, ctx) => {
        for (const question of ['だれに見せますか？', 'もう1つ']) failed.push((await use(ctx, 'ask_choices', { question, choices: ['はじめての人', ' いつもの人 '] })).failed);
      },
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '聞いて');
  assert.deepEqual(failed.map(Boolean), [false, true]);
  const asked = (await h.history(thread.id)).flatMap((e) => (e.kind === 'tool_use' && e.payload.name === PANEL_NOTE.asked ? [JSON.parse(e.payload.summary)] : []));
  assert.deepEqual(asked, [{ question: 'だれに見せますか？', choices: ['はじめての人', 'いつもの人'] }]);
  const { panel } = await h.client.call('panel.set', { service, agent: 'claude_code' });
  const handoff = (await h.history(panel.threadId!)).find((e) => e.kind === 'handoff');
  assert.match(handoff?.kind === 'handoff' ? handoff.payload.summary : '', /だれに見せますか？（はじめての人／いつもの人）/);
});

test('AT-117・118 AI のほうから話しかける依頼は、右の画面に合わせて作り、本人の文としては残さない。つながっていなければ始めない', async (t) => {
  const { h, script, say } = await start(t, { script: {} });
  const see = (sight: object) => h.client.call('panel.screen', { service, sight: { filled: [], ...sight } as never });
  const talk = async (kind: 'look' | 'help' | 'tidy') => {
    const { started } = await h.client.call('panel.talk', { service, talk: kind });
    if (started) await h.status((await h.client.call('panel.get', { service })).panel.threadId!, 'completed');
    return started;
  };
  assert.equal(await talk('help'), false, '会話が無ければ始めない');
  const { thread } = await h.client.call('panel.start', { service });
  assert.equal(await talk('look'), false, '何が出ているか分からなければ話しかけない');
  await see({ screen: 'SC-18' });
  assert.equal(await talk('look'), false, '話しかけない画面');
  await see({ screen: 'SC-05', id: QUEST_ID, step: 'answer', item: 'who', at: 1, total: 3 });
  assert.equal(await talk('look'), true);
  assert.match(script.texts.at(-1)!, /1 \/ 3 問目[\s\S]*新しい質問が出た/);
  assert.equal(await talk('help'), true);
  assert.match(script.texts.at(-1)!, /迷っている[\s\S]*ask_choices/);
  assert.equal(await talk('tidy'), true);
  assert.match(script.texts.at(-1)!, /意味を変えずに/);
  const mine = (await h.history(thread.id)).filter((e) => e.kind === 'user_message');
  assert.ok(mine.length === 3 && mine.every((e) => e.kind === 'user_message' && e.payload.auto === true));
  const title = async () => (await h.client.call('project.list', {})).items.flatMap((p) => p.threads).find((x) => x.id === thread.id)?.title;
  const before = await title();
  await say(thread.id, '来店案内を作りたい');
  assert.notEqual(before, '来店案内を作りたい');
  assert.equal(await title(), '来店案内を作りたい', '会話の名前は、本人の最初の文から付ける');
  await assert.rejects(see({ screen: 'SC-05', cue: '本人の文', n: 1 }));

  const off = await start(t, { script: {}, link: false });
  await off.h.client.call('panel.start', { service });
  await off.h.client.call('panel.screen', { service, sight: { screen: 'SC-04', filled: [] } as never });
  assert.equal((await off.h.client.call('panel.talk', { service, talk: 'look' })).started, false);
});

test('AT-106 本人が右で直すと、次の依頼で読み直しを頼む。古い版では上書きせず、いまの中身を返す', async (t) => {
  let stale: HostToolResult | undefined;
  const { h, partner, script, say } = await start(t, {
    script: {
      始める: async (_, ctx) => void (await use(ctx, 'start_draft', { kind: 'alchemy', fields: { name: 'AI の名前' } })),
      つづけて: async (_, ctx) => void (stale = await use(ctx, 'edit_draft', { draftId: partner.coDrafts.drafts[0]!.id, version: 1, fields: { name: 'また AI の名前' } })),
      もう一度: () => {},
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '始める');
  const { id: draftId } = partner.coDrafts.drafts[0]!;
  const version = partner.coDrafts.personEdits(draftId, { name: '本人の名前' });
  const before = script.texts.length;
  await h.client.call('panel.draftSaved', { service, draftId, version });
  await delay(50);
  assert.equal(script.texts.length, before, '直しただけでは AI を動かさない');
  await say(thread.id, 'つづけて');
  assert.match(script.texts.at(-1)!, /read_draft で読み直す/);
  assert.ok(stale?.failed && stale.text.includes('本人が直しました') && stale.text.includes('本人の名前'));
  assert.deepEqual(partner.coDrafts.drafts[0]!.fields['name'], { value: '本人の名前', author: 'person' });
  await say(thread.id, 'もう一度');
  assert.doesNotMatch(script.texts.at(-1)!, /読み直す/);
  // 会話に残る本人の文は、書いたまま
  assert.deepEqual((await h.history(thread.id)).flatMap((e) => (e.kind === 'user_message' ? [e.payload.text] : [])), ['始める', 'つづけて', 'もう一度']);
});

test('AT-107 形の違う引数は、サービスを呼ばずに断る。記録・削除に当たる道具は無い', async (t) => {
  const { h, partner, say } = await start(t, {
    script: {
      試す: async (_, ctx) => {
        const calls = partner.requests.length;
        const bad: [string, Parameters<typeof use>[2]][] = [
          ['read_screen', { url: 'https://example.com' }],
          ['read_draft', { draftId: '../me' }],
          ['read_draft', { other: 1 }],
          ['read_draft', { show: 'yes' }],
          ['find_materials', { query: 'あ'.repeat(61) }],
          ['start_draft', { kind: 'record' }],
          ['start_draft', {}],
          ['edit_draft', { draftId: SKILL_ID, version: 0, fields: {} }],
          ['edit_draft', { draftId: SKILL_ID, version: 1, fields: 'x' }],
          ['edit_draft', { draftId: SKILL_ID, version: 1, fields: { task: 'あ'.repeat(12_000) } }],
          ['open_screen', { screen: 'https://example.com' }],
          ['ask_choices', { question: 'どれ？', choices: ['1つだけ'] }],
          ['ask_choices', { question: 'どれ？', choices: ['同じ', '同じ'] }],
          ['ask_choices', { question: 'あ'.repeat(61), choices: ['a', 'b'] }],
          ['ask_choices', { question: 'どれ？', choices: ['a', 'あ'.repeat(31)] }],
          ['ask_choices', { question: 'どれ？', choices: ['a', 'b'], url: 'x' }],
        ];
        for (const [name, args] of bad) assert.equal((await use(ctx, name, args)).failed, true, `${name} ${JSON.stringify(args).slice(0, 60)}`);
        assert.equal(partner.requests.length, calls);
        assert.ok(ctx.tools!.tools.every((x) => !/record|delete|adopt|carve|install|confirm/.test(x.name)));
      },
    },
  });
  await say((await h.client.call('panel.start', { service })).thread.id, '試す');
});

test('AT-108 普段の会話には道具を渡さない。終わった依頼の鍵では、もう呼べない', async (t) => {
  const seen: (TurnContext['tools'] | undefined)[] = [];
  const { h, say } = await start(t, { script: { 見せて: (_, ctx) => void seen.push(ctx.tools) } });
  const normal = await h.newThread();
  await say(normal.id, '見せて');
  await say((await h.client.call('panel.start', { service })).thread.id, '見せて');
  assert.ok(!seen[0] && seen[1]);
  const { url, token } = seen[1]!;
  const late = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status, () => 0);
  assert.notEqual(late, 200);
});

test('AT-109 鍵と下書きの文は、AI に渡す文・会話・ログ・記録のどこにも出ない', async (t) => {
  const TEXT = '秘密の講座名';
  const passed: string[] = [];
  const { h, partner, say } = await start(t, {
    script: {
      書いて: async (_, ctx) => {
        const r = await use(ctx, 'start_draft', { kind: 'alchemy', fields: { name: TEXT } });
        passed.push(ctx.text, ctx.style ?? '', r.text, JSON.stringify(process.env));
      },
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '書いて');
  const key = partner.lastToken;
  assert.ok(key.length > 10 && partner.coDrafts.drafts.length === 1);
  const history = JSON.stringify(await h.history(thread.id));
  for (const [where, text] of [['AI に渡す文', passed.join('\n')], ['会話', history], ['ログ', h.logs.join('\n')], ['知らせ', JSON.stringify(h.events)]] as const) assert.ok(!text.includes(key), `${where}に鍵がある`);
  for (const [where, text] of [['会話', history], ['ログ', h.logs.join('\n')]] as const) assert.ok(!text.includes(TEXT), `${where}に下書きの文がある`);
  assert.ok(h.logs.some((l) => l.includes('panel.tool')));
});

test('AT-110 断られた理由ごとに、AI に次の手を伝え、窓に出す印を残す', async (t) => {
  const results: Record<string, HostToolResult> = {};
  const { h, partner, say } = await start(t, {
    script: {
      理由: async (_, ctx) => {
        const { coDrafts } = partner;
        const draft = parse(await use(ctx, 'start_draft', { kind: 'alchemy', fields: { name: '名前' } }));
        const edit = (fields: Record<string, string>) => use(ctx, 'edit_draft', { draftId: draft.draftId, version: draft.version, fields });
        for (const [name, status, code] of [['403', 403, 'ERR-101'], ['404', 404, 'ERR-007'], ['409', 409, 'ERR-009'], ['429', 429, 'ERR-020'], ['503', 503, 'ERR-900']] as const) {
          coDrafts.failWrite = { status, code };
          results[name] = await edit({ name: 'x' });
        }
        results['422'] = await edit({ task: 'あ'.repeat(301) });
        coDrafts.free = true;
        coDrafts.drafts.length = 0;
        results['free'] = await use(ctx, 'start_draft', { kind: 'alchemy' });
      },
    },
  });
  const { thread } = await h.client.call('panel.start', { service });
  await say(thread.id, '理由');
  for (const [name, expected] of [['403', /本人が右の画面で/], ['404', /見つかりません/], ['409', /もう直せません/], ['429', /少し待って/], ['503', /書けませんでした/], ['422', /task/], ['free', /Growth/]] as const) {
    assert.ok(results[name]!.failed && expected.test(results[name]!.text), `${name}: ${results[name]!.text}`);
    assert.doesNotMatch(results[name]!.text, /ERR-/);
  }
  assert.deepEqual(notes(await h.history(thread.id)).slice(1), [[PANEL_NOTE.blocked, 'unreachable'], [PANEL_NOTE.blocked, 'growth']]);
});

test('AT-111 ログインしていない・つないでいないときの状態。つないでいなくても相談はでき、道具は渡らない', async (t) => {
  const out = await start(t, { login: false });
  assert.equal((await out.h.client.call('panel.get', { service })).panel.state, 'not_signed_in');
  const seen: unknown[] = [];
  const { h, script, say } = await start(t, { link: false, script: { 相談: (_, ctx) => void seen.push(ctx.tools) } });
  assert.equal((await h.client.call('panel.get', { service })).panel.state, 'not_linked');
  await say((await h.client.call('panel.start', { service })).thread.id, '相談');
  assert.deepEqual([seen, /右の画面に書けない/.test(script.texts[0]!)], [[null], true]);
});

test('SEC-061 AI のほうから始まる依頼は、1時間の上限で止まる。本人が送る文は止めない', async (t) => {
  const { h, script, say } = await start(t, { script: {} });
  const { thread } = await h.client.call('panel.start', { service });
  await h.client.call('panel.screen', { service, sight: { screen: 'SC-05', id: QUEST_ID, step: 'answer', item: 'who', at: 1, total: 3, filled: [] } });
  // RPC の1秒あたりの上限に当たらないように、1つずつ終わるのを待つ
  for (let i = 0; i < TALKS_PER_HOUR; i++) {
    assert.equal((await h.client.call('panel.talk', { service, talk: 'another' })).started, true);
    await h.status(thread.id, 'completed');
  }
  await assert.rejects(h.client.call('panel.talk', { service, talk: 'another' }), { code: 'ERR-009' });
  assert.equal(script.texts.length, TALKS_PER_HOUR);
  await say(thread.id, '続けたい');
  assert.equal(script.texts.length, TALKS_PER_HOUR + 1);
});

test('AT-096 一度も話していない窓の書きかけは、プロジェクトを作らずに残る。「会話を消す」で消え、ログに出ない', async (t) => {
  const { h } = await start(t);
  const text = '山田商店様への値引きのお願い\n二行目';
  const kept = async () => (await h.client.call('draft.list', {})).panels;
  assert.deepEqual(await kept(), []);
  await h.client.call('panel.keepDraft', { service, text: '途中' });
  await h.client.call('panel.keepDraft', { service, text });
  await h.restart();
  assert.deepEqual(await kept(), [{ service, text }]);
  assert.deepEqual((await h.client.call('project.list', {})).items, [], '書いただけでプロジェクトを増やさない');
  assert.equal((await h.client.call('panel.get', { service })).panel.projectId, null);
  assert.ok((await h.client.call('data.summary', {})).threads.bytes > 0, '設定から消せるように、大きさに入れる');

  await h.client.call('data.delete', { target: 'settings' });
  assert.equal((await kept()).length, 1, '設定の初期化では消さない');
  await h.client.call('data.delete', { target: 'threads' });
  assert.deepEqual(await kept(), []);
  assert.equal((await h.client.call('data.summary', {})).threads.bytes, 0);

  await h.client.call('panel.keepDraft', { service, text });
  await h.client.call('panel.keepDraft', { service, text: '' });
  assert.deepEqual(await kept(), []);
  await assert.rejects(h.client.call('panel.keepDraft', { service: 'tsugimo' as never, text }), { code: 'ERR-002' });
  assert.ok(!h.logs.join('\n').includes('山田商店'));
});
