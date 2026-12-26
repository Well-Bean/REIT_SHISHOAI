import assert from 'node:assert/strict';
import { test } from 'node:test';
import { THREAD_STATUSES, type NewEvent, type ThreadEvent } from '#contracts/dto';
import { ERRORS } from '#contracts/errors';
import { checkSkin, colorsFor, contrast, type Skin } from '#ui-kit/skin';
import messages from '../../resources/messages/ja.json' with { type: 'json' };
import aurora from '../../resources/skins/aurora.json' with { type: 'json' };
import sunrise from '../../resources/skins/sunrise.json' with { type: 'json' };
import { requests, toProgress, toTimeline } from '../../apps/ui/src/timeline.ts';

const events = (...list: NewEvent[]): ThreadEvent[] => list.map((e, i) => ({ ...e, threadId: 't', seq: i + 1, turnNo: 1, createdAt: '' }));

test('会話の流れ：応答をつなぎ、順番が来たら「待っています」を消す', () => {
  const list = events(
    { kind: 'user_message', payload: { text: 'a' } },
    { kind: 'status', payload: { status: 'running', queued: true } },
    { kind: 'status', payload: { status: 'running' } },
    { kind: 'assistant_message', payload: { itemId: '1', delta: 'は' } },
    { kind: 'assistant_message', payload: { itemId: '1', delta: 'い' } },
  );
  assert.deepEqual(toTimeline(list).map((i) => i.type), ['user', 'assistant']);
  assert.deepEqual(toTimeline(list)[1], { key: '4', type: 'assistant', text: 'はい' });
  assert.equal(toTimeline(list.slice(0, 2)).at(-1)?.type, 'queued');
});

test('横の窓の進み具合：いましていることと済んだことだけを言い、考えの中身と印は会話に出さない（SR-22）', () => {
  const doing = (summary: string): NewEvent => ({ kind: 'tool_use', payload: { itemId: summary, name: 'panel:doing', summary } });
  const list = events(
    { kind: 'user_message', payload: { text: '前の依頼' } },
    doing('read'),
    { kind: 'user_message', payload: { text: '組み合わせて' } },
    { kind: 'thinking', payload: { itemId: 't', delta: 'find_materials を呼ぶ' } },
    doing('find'),
    { kind: 'thinking', payload: { itemId: 't2', delta: 'x' } },
    doing('find'),
    doing('think'),
    doing('write'),
    doing('知らない言葉'),
    { kind: 'assistant_message', payload: { itemId: 'a', delta: 'でき' } },
  );
  const at = (n: number) => { const { now, done } = toProgress(list.slice(0, n)); return [now, done]; };
  assert.deepEqual([3, 4, 5, 6, 9, 10, 11].map(at), [['think', []], ['think', []], ['find', []], ['think', ['find']], ['write', ['find']], ['think', ['find']], ['reply', ['find']]]);
  assert.deepEqual(toTimeline(list).map((i) => i.type), ['user', 'user', 'assistant']);
});

test('依頼の一覧：番号と、最初の1行だけを出す', () => {
  const list = events({ kind: 'user_message', payload: { text: ' 直して\n詳しくは…' } }, { kind: 'git_op', payload: { op: 'revert', turnNo: 1, files: 2 } });
  assert.deepEqual(requests(list), [{ turnNo: 1, text: '直して' }]);
  assert.equal(toTimeline(list)[1]?.type, 'git');
});

test('状態とエラーの文言がそろっている', () => {
  for (const s of THREAD_STATUSES) assert.ok(`status.${s}` in messages, s);
  for (const { messageId } of Object.values(ERRORS)) assert.ok(!messageId || messageId in messages, String(messageId));
});

for (const skin of [aurora, sunrise]) {
  test(`スキン ${skin.name}：点検を通り、文字は AA（4.5:1 以上）で読める`, () => {
    assert.deepEqual(checkSkin(skin), []);
    // 取り下げの知らせは、名前を id から作る
    assert.equal(skin.name, skin.id.toUpperCase());
    assert.ok(contrast(skin.tokens.text, skin.tokens.bg) >= 4.5);
  });
}

test('スキンの点検：CSS・スクリプト・外部 URL・読めない色を通さない（AT-040）', () => {
  const bad = (patch: Record<string, string>) => checkSkin({ ...aurora, tokens: { ...aurora.tokens, ...patch } });
  assert.match(bad({ bg: 'url(https://example.com/a.png)' }).join(), /bg/);
  assert.match(bad({ core: 'red; } body { display: none' }).join(), /core/);
  assert.match(bad({ font: 'x" onload="alert(1)' }).join(), /font/);
  assert.match(bad({ bg: 'expression(alert(1))' }).join(), /bg/);
  assert.match(bad({ text: '#20203a' }).join(), /4\.5/);
  assert.notDeepEqual(checkSkin({ ...aurora, id: '../x' }), []);
  assert.notDeepEqual(checkSkin({ ...aurora, script: 'x' }), []);
  const { radius: _, ...missing } = aurora.tokens;
  assert.match(checkSkin({ ...aurora, tokens: missing }).join(), /radius/);
  // OS のライト／ダークの組も同じ点検を通す
  assert.match(checkSkin({ ...aurora, alt: { scheme: 'light', tokens: { ...aurora.tokens, text: '#ffffff', bg: '#ffffff' } } }).join(), /4\.5/);
});

test('OS のライト／ダークに合わせるのは、組を持つスキンで、合わせる設定のときだけ', () => {
  const dark = aurora as unknown as Skin;
  const pair: Skin = { ...dark, alt: { scheme: 'light', tokens: (sunrise as unknown as Skin).tokens } };
  assert.equal(colorsFor(dark, 'light', true), dark);
  assert.equal(colorsFor(pair, 'light', true), pair.alt);
  assert.equal(colorsFor(pair, 'light', false), pair);
  assert.equal(colorsFor(pair, 'dark', true), pair);
});

test('裏側の問題には問い合わせ番号を出し、AI が途中で止まったときは理由を出す（MSG-E-007・MSG-E-016）', async () => {
  const { errorText } = await import('../../apps/ui/src/app-store.ts');
  const { AppError } = await import('#contracts/errors');
  const { setMessages } = await import('#ui-kit/messages');
  setMessages(messages);
  assert.equal(errorText(new AppError('ERR-900', { requestId: '01JEXAMPLE0000000000000000' })), 'アプリの裏側で問題が起きました。自動でつなぎ直しています（問い合わせ番号：01JEXAMPLE0000000000000000）');
  // 番号の無いもの（画面の側で切れたと分かった）は番号を出さない
  assert.equal(errorText(new AppError('ERR-013')), 'アプリの裏側で問題が起きました。自動でつなぎ直しています');
  assert.equal(errorText(new AppError('ERR-106', { params: { 'AI 名': 'Codex', reason: 'ai_exited' } })), 'Codexが途中で止まりました（AI の本体が途中で終わりました）。もう一度頼んでください');
  assert.equal(errorText(new AppError('ERR-106'), { 'AI 名': 'Codex' }), 'Codexが途中で止まりました（思わぬ問題が起きました）。もう一度頼んでください');
});

test('どの失敗でも、知らない理由の目印が付いていても、知らせの文を必ず出す', async () => {
  const { errorText } = await import('../../apps/ui/src/app-store.ts');
  const { AppError, ERRORS } = await import('#contracts/errors');
  const { setMessages } = await import('#ui-kit/messages');
  setMessages(messages);
  for (const code of Object.keys(ERRORS) as (keyof typeof ERRORS)[]) {
    assert.ok(errorText(new AppError(code, { params: { reason: 'まだ文言の無い目印' } })).length > 0, code);
  }
  // つながらない相手の名前と、理由の欄を空にしない。もう入っている理由は替えない
  assert.equal(errorText(new AppError('ERR-121', { params: { service: 'RE:IT アカウント', reason: 'invalid_target' } })), 'RE:IT アカウントにつながりません。時間をおいてもう一度お試しください');
  assert.equal(errorText(new AppError('ERR-122', { params: { reason: 'timeout' } })), 'ログインできませんでした（思わぬ問題が起きました）');
  assert.equal(errorText(new AppError('ERR-126', { params: { 理由: '大きすぎます' } })), 'このファイルは開けません（大きすぎます）');
});

test('はじめるの手順（SC-01）：記録と会話の状態から、いまの段が1つに決まる。終わった・飛ばした・読む前は出さない（D-69、AT-091・092）', async () => {
  const { firstRunUnfinished, stageOf } = await import('../../apps/ui/src/app-store.ts');
  const state = (run: object | null, status?: string) => ({ firstRun: run && { threadId: null, ...run }, projects: status ? [{ threads: [{ id: 'x', status }] }] : [] }) as unknown as Parameters<typeof stageOf>[0];
  assert.equal(stageOf(state(null)), null);
  assert.equal(stageOf(state({ step: 'purpose' })), 'purpose');
  assert.equal(stageOf(state({ step: 'request' })), 'request');
  const started = { step: 'started', threadId: 'x' };
  for (const [status, stage] of [['idle', 'request'], ['running', 'running'], ['awaiting_approval', 'running'], ['completed', 'review'], ['failed', 'retry'], ['stopped', 'retry']] as const) {
    assert.equal(stageOf(state(started, status)), stage, status);
  }
  // 会話を消しても、書いた依頼から始め直せる
  assert.equal(stageOf(state({ step: 'started' })), 'request');
  assert.equal(stageOf(state(started)), 'request');
  // AI の作業が終わっただけでは終わらない。本人が終えたときだけ
  assert.equal(stageOf(state({ step: 'done', threadId: 'x' }, 'completed')), null);
  assert.equal(stageOf(state({ step: 'skipped' })), null);
  // もうプロジェクトがある人には、何も書いていないうちは起動のときに出さない
  assert.equal(firstRunUnfinished(state({ step: 'purpose', goal: '' })), true);
  assert.equal(firstRunUnfinished(state({ step: 'purpose', goal: ' ' }, 'completed')), false);
  assert.equal(firstRunUnfinished(state({ step: 'purpose', goal: '案内文' }, 'completed')), true);
  assert.equal(firstRunUnfinished(state(started, 'failed')), true);
});

test('スキンの色は決定案（案C-1 AURORA・案C-2 SUNRISE）と同じ', () => {
  const pick = (s: typeof aurora) => [s.scheme, s.gate, s.tokens.bg, s.tokens.glow, s.tokens['glow-mid'], s.tokens.ring, s.tokens.accent, s.tokens.panel, s.tokens.border];
  assert.deepEqual(pick(aurora), ['dark', 'arch', '#0a0618', '#4a2596', '#22124f', '#7cf5ff', '#7cf5ff', '#17103a', '#43348a']);
  assert.deepEqual(pick(sunrise), ['dark', 'line', '#0b0a22', '#c2416b', '#3a1b5e', '#ffc24b', '#ffc24b', '#1a1436', '#4a3a78']);
});

test('AT-089：使える AI が1つでもあれば「始める」。無いときだけ、近いものから1つ直す。どれも入っていなければ本人が選ぶ', async () => {
  const { nextAiStep } = await import('../../apps/ui/src/app-store.ts');
  type Ais = Parameters<typeof nextAiStep>[0];
  const ai = (provider: string, state: 'ok' | 'install' | 'login' | 'update' | 'checking') =>
    ({ provider, usable: state === 'ok', checkedAt: state === 'checking' ? null : 1, fix: state === 'ok' || state === 'checking' ? null : { action: state, messageId: 'x', params: {} } }) as unknown as Ais[number];
  const next = (...ais: Ais[number][]) => {
    const step = nextAiStep(ais);
    return step.kind === 'fix' ? `fix:${step.provider}` : step.kind;
  };
  for (const other of ['install', 'login', 'update', 'checking', 'ok'] as const) {
    assert.equal(next(ai('codex', 'ok'), ai('claude_code', other)), 'start', other);
    assert.equal(next(ai('codex', other), ai('claude_code', 'ok')), 'start', other);
  }
  assert.equal(next(ai('claude_code', 'install'), ai('codex', 'login')), 'fix:codex');
  assert.equal(next(ai('claude_code', 'install'), ai('codex', 'install')), 'choose');
  assert.equal(next(ai('codex', 'install')), 'fix:codex');
  assert.equal(next(ai('claude_code', 'install'), ai('codex', 'checking')), 'checking');
});

test('AT-093：ブラウザで確かめる回数は、選んだサービスの分だけを数える', async () => {
  const { tripsFor } = await import('../../apps/ui/src/app-store.ts');
  const state = (linked: string[]) => ({ account: { links: { linked } } }) as unknown as Parameters<typeof tripsFor>[0];
  assert.equal(tripsFor(state([])), 1);
  assert.equal(tripsFor(state([]), 'sodateai'), 3);
  assert.equal(tripsFor(state(['tsugimo']), 'sodateai'), 3);
  assert.equal(tripsFor(state(['sodateai']), 'sodateai'), 2);
});
