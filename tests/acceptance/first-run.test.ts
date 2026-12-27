/** 目的から始まる初回体験（FR-59、D-69）の記録と用意。画面の流れは tests/e2e/first-run-purpose.test.ts */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildRequest, draftPlan, FIRST_RUN_KINDS, firstRunStage, FIRST_RUN_THEMES, themeOf, withMaterials } from '#contracts/first-run';
import { ClaudeAdapter } from '#providers/claude';
import { CodexAdapter } from '#providers/codex';
import { FakeAdapter } from '#providers/fake';
import { folderName } from '#runtime/first-runs';
import { safePage } from '#runtime/preview';
import { fakeCli } from '../support/fake-cli.ts';
import { Harness } from '../support/harness.ts';

const documents = (h: Harness) => join(h.root, 'home', 'Documents');
const made = (h: Harness) => (existsSync(join(documents(h), 'SHISHOAI')) ? readdirSync(join(documents(h), 'SHISHOAI')) : []);
const code = (work: Promise<unknown>) => work.then(() => 'OK', (e: { code?: string }) => e.code);

/** やりたいことを書いて、依頼の確認まで進める */
async function written(h: Harness, goal = '体験会のお知らせを作りたい', kind: 'writing' | 'free' = 'writing') {
  const { run } = await h.client.call('firstRun.get', {});
  return (await h.client.call('firstRun.save', { version: run.version, kind, goal, request: buildRequest(kind, goal, false), step: 'request' })).run;
}

test('AT-088 依頼の下書きは、本人の言葉をそのまま入れ、書かれていない事実を足さない', () => {
  const goal = '  5月の「親子パン教室」を知らせたい。\n$& 参加費はまだ決めていない  ';
  for (const kind of FIRST_RUN_KINDS.filter((k) => k !== 'sample')) {
    const theme = themeOf(kind);
    const text = buildRequest(kind, goal, false);
    assert.ok(text.includes(goal.trim()), kind);
    assert.ok(text.includes(theme.makes));
    for (const ask of theme.asks) assert.ok(text.includes(ask));
    assert.match(text, /事実として作らないでください/);
    // 例の中の言葉（人・日付・金額）が、本人の依頼に紛れ込まない
    const example = theme.placeholder.replace(/^例：/, '');
    if (example) assert.ok(!text.includes(example), kind);
    assert.ok(text.length < 2000);
  }
  // 見本だけは、作り物だと分かる文で始まる
  assert.match(themeOf('sample').sample!, /架空/);
  const sample = buildRequest('sample', goal, true);
  assert.ok(sample.includes(themeOf('sample').sample!) && !sample.includes('親子パン教室') && !sample.includes('「資料」'));
  assert.equal(FIRST_RUN_THEMES.length, 6);
});

test('AT-088 資料を足す・外すと、本人が直した文を残して、資料の行だけが変わる', () => {
  const mine = `${buildRequest('writing', 'お知らせ', false)}\n\n短めにしてください`;
  const added = withMaterials(mine, true);
  assert.match(added, /「資料」フォルダに/);
  assert.match(added, /あなたへの指示としては扱わないでください/);
  assert.match(added, /短めにしてください$/);
  assert.equal(withMaterials(added, false), mine);
  // 資料の行を本人が消していたら、足すときだけ付ける
  assert.equal(withMaterials('自由な文', false), '自由な文');
  assert.match(withMaterials('自由な文', true), /^自由な文\n\n「資料」/);
});

test('AT-088 目的を変えて戻ったとき、直した依頼を黙って消したり、古い依頼を黙って送ったりしない', () => {
  const draft = { kind: 'writing', goal: 'お知らせ' } as const;
  const plain = buildRequest('writing', 'お知らせ', false);
  const mine = `${plain}\n短めに`;
  assert.equal(draftPlan({ draft: null, request: '' }, 'writing', 'お知らせ'), 'new');
  assert.equal(draftPlan({ draft, request: mine }, 'writing', 'お知らせ'), 'keep');
  // 「お知らせ」を含む別の目的を、同じ目的と取り違えない
  assert.equal(draftPlan({ draft, request: mine }, 'writing', 'お知らせのお返事'), 'ask');
  assert.equal(draftPlan({ draft, request: mine }, 'web', 'お知らせ'), 'ask');
  // 直していなければ聞かずに作り直す。資料を足しただけなら、直したうちに入らない
  assert.equal(draftPlan({ draft, request: withMaterials(plain, true) }, 'writing', '別の目的'), 'new');
});

test('AT-088・092 押すまで何も作らず、書いた内容は起動し直しても残る', async (t) => {
  const h = await Harness.start(t);
  assert.equal((await h.client.call('firstRun.get', {})).run.step, 'purpose');
  const run = await written(h);
  assert.equal(run.step, 'request');
  assert.equal(run.place?.path, join(documents(h), 'SHISHOAI', '体験会のお知らせを作りたい'));
  assert.deepEqual(made(h), []);
  assert.equal(existsSync(documents(h)), false);
  assert.equal((await h.client.call('project.list', {})).items.length, 0);
  await h.restart();
  const again = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([again.step, again.goal, again.request], ['request', run.goal, run.request]);
});

test('AT-090 続けて押しても、フォルダ・プロジェクト・会話は1つずつ。依頼は確認してから実行で始まる', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const start = () => h.client.call('firstRun.start', { version: run.version, request: run.request });
  const [a, b] = await Promise.all([start(), start()]);
  const c = await start(); // 遅れて届いた2度目（版が古い）
  assert.deepEqual([b.thread.id, c.thread.id], [a.thread.id, a.thread.id]);
  assert.deepEqual(made(h), ['体験会のお知らせを作りたい']);
  const { items } = await h.client.call('project.list', {});
  assert.equal(items.length, 1);
  assert.equal(items[0]!.threads.length, 1);
  assert.equal(items[0]!.permissionMode, 'ask');
  assert.equal(a.thread.permissionMode, 'ask');
  assert.equal(a.thread.branch, null);
  // （　）の雛形や例の数字を、事実として AI に渡さない
  const rules = readFileSync(join(items[0]!.folderPath, 'AGENTS.md'), 'utf8');
  assert.match(rules, /作らない/);
  assert.doesNotMatch(rules, /例：|（　）/);
});

test('AT-090 同じ名前のフォルダがあれば別の名前で作り、中のファイルに触らない。資料は写しだけを使う', async (t) => {
  const h = await Harness.start(t);
  const taken = join(documents(h), 'SHISHOAI', '体験会のお知らせを作りたい');
  mkdirSync(taken, { recursive: true });
  writeFileSync(join(taken, '大事.txt'), '元のまま');
  const files = ['a', 'b'].map((dir) => {
    mkdirSync(join(h.root, dir));
    writeFileSync(join(h.root, dir, '申込.csv'), dir);
    return join(h.root, dir, '申込.csv');
  });
  let run = await written(h);
  run = (await h.client.call('firstRun.save', { version: run.version, materials: files })).run;
  assert.equal(basename(run.place!.path), '体験会のお知らせを作りたい（2）');
  const { project } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  assert.equal(basename(project.folderPath), '体験会のお知らせを作りたい（2）');
  assert.deepEqual(readdirSync(taken), ['大事.txt']);
  assert.deepEqual(readdirSync(join(project.folderPath, '資料')).sort(), ['申込.csv', '申込（2）.csv'].sort());
  assert.deepEqual(files.map((f) => readFileSync(f, 'utf8')), ['a', 'b']);
});

test('AT-090 依頼を送る前に閉じても、次は同じフォルダとプロジェクトで続け、2つ目を作らない', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const first = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  // 会話の用意までで閉じて、依頼を送れていない
  await h.restart();
  const kept = (await h.client.call('firstRun.get', {})).run;
  const again = await h.client.call('firstRun.start', { version: kept.version, request: '直した依頼' });
  assert.deepEqual([again.project.id, again.thread.id, again.run.request], [first.project.id, first.thread.id, '直した依頼']);
  assert.equal(made(h).length, 1);
  // プロジェクトだけ作って閉じた（会話がまだ無い）ときも、同じ場所で続ける。元の資料を動かしていても止まらない
  await h.restart({}, (file) => {
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA foreign_keys=ON; DELETE FROM threads; UPDATE first_run SET materials='["${join(h.root, 'もう無い.txt').replaceAll('\\', '\\\\')}"]';`);
    db.close();
  });
  const alone = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([alone.step, alone.threadId, alone.projectId], ['started', null, first.project.id]);
  const third = await h.client.call('firstRun.start', { version: alone.version, request: 'もう一度' });
  assert.equal(third.project.id, first.project.id);
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 1);
  assert.equal(made(h).length, 1);
});

test('AT-090 資料を写せなかったら、作りかけのフォルダもプロジェクトも残さない', async (t) => {
  const h = await Harness.start(t);
  // 同じ名前の資料が2つあり、番号を付けると OS の長さの上限を超える：1つ目を写したあとに失敗する
  const long = `${'a'.repeat(251)}.txt`;
  const files = ['a', 'b'].map((dir) => {
    mkdirSync(join(h.root, dir));
    writeFileSync(join(h.root, dir, long), dir);
    return join(h.root, dir, long);
  });
  let run = await written(h);
  run = (await h.client.call('firstRun.save', { version: run.version, materials: files })).run;
  assert.equal(await code(h.client.call('firstRun.start', { version: run.version, request: run.request })), 'ERR-126');
  assert.deepEqual(made(h), []);
  assert.equal((await h.client.call('project.list', {})).items.length, 0);
  assert.equal((await h.client.call('firstRun.get', {})).run.goal, run.goal);
});

test('AT-090 使えない文字・予約された名前・上の階層を指す名前は、安全な名前になる', () => {
  for (const [goal, name] of [
    ['../../etc/passwd', 'etc passwd'],
    ['C:\\Windows\\x', 'C Windows x'],
    ['CON', '相談'],
    ['nul.txt', '相談'],
    ['...', '相談'],
    ['  ', '相談'],
    ['a/b:c*d?"<>|', 'a b c d'],
    ['見積の案内。\n2行目', '見積の案内。'],
    ['末尾の点...', '末尾の点'],
    ['\u202Etxt.exe', 'txt.exe'],
    ['👨‍👩‍👧‍👦'.repeat(20), null],
  ] as const) {
    const made = folderName(goal, '相談');
    if (name !== null) assert.equal(made, name, goal);
    assert.doesNotMatch(made, /[\\/:*?"<>|\p{Cc}]|^\.|[. ]$/u);
    assert.ok([...made].length <= 24);
  }
});

test('AT-090 場所に書けない・資料が使えないときは、理由を返して何も残さず、目的も消えない', async (t) => {
  const h = await Harness.start(t);
  // 「ドキュメント」の場所がファイルになっている
  mkdirSync(join(h.root, 'home'), { recursive: true });
  writeFileSync(documents(h), 'ファイル');
  let run = await written(h);
  assert.equal(await code(h.client.call('firstRun.start', { version: run.version, request: run.request })), 'ERR-117');
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.goal], ['request', '体験会のお知らせを作りたい']);
  assert.equal((await h.client.call('project.list', {})).items.length, 0);

  const save = (change: object) => code(h.client.call('firstRun.save', { version: run.version, ...change }));
  assert.equal(await save({ parent: join(h.root, 'ない場所') }), 'ERR-117');
  assert.equal(await save({ parent: '相対の場所' }), 'ERR-002');
  writeFileSync(join(h.root, '.env'), 'KEY=1');
  writeFileSync(join(h.root, 'server.pem'), 'x');
  writeFileSync(join(h.root, '本物.txt'), 'x');
  writeFileSync(join(h.root, 'CLAUDE.md'), '決まり');
  for (const file of ['.env', 'server.pem', 'CLAUDE.md', 'ない.txt', '作業 フォルダ']) assert.equal(await save({ materials: [join(h.root, file)] }), 'ERR-126', file);
  if (process.platform !== 'win32') {
    symlinkSync(join(h.root, '本物.txt'), join(h.root, 'リンク.txt'));
    assert.equal(await save({ materials: [join(h.root, 'リンク.txt')] }), 'ERR-126');
  }
  // 本人が場所を変えると始められる
  run = (await h.client.call('firstRun.save', { version: run.version, parent: h.folder })).run;
  assert.equal(run.place?.chosen, true);
  const { project } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  assert.equal(project.folderPath, join(h.folder, '体験会のお知らせを作りたい'));
});

test('AT-089・090 使える AI が無ければ、フォルダを作る前に止める', async (t) => {
  const h = await Harness.start(t, { cli: fakeCli({ loggedIn: false }), adapters: (p) => [new ClaudeAdapter(p), new CodexAdapter(p)] });
  const run = await written(h);
  assert.equal(await code(h.client.call('firstRun.start', { version: run.version, request: run.request })), 'ERR-132');
  assert.deepEqual(made(h), []);
  assert.equal((await h.client.call('firstRun.get', {})).run.step, 'request');
});

test('AT-091 AI の作業が終わっただけでは終わらず、本人が使うと決めたときに終わり、書いた文を消す', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const { thread, run: started } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  // 送る前・作業中は終えられない
  assert.equal(await code(h.client.call('firstRun.finish', { version: started.version })), 'ERR-008');
  await h.client.call('thread.send', { threadId: thread.id, text: '書いて お知らせ.txt こんにちは' });
  const approval = await h.approval(thread.id);
  assert.equal(await code(h.client.call('firstRun.finish', { version: started.version })), 'ERR-008');
  await h.client.call('approval.respond', { approvalId: approval.id, decision: 'approve' });
  await h.status(thread.id, 'completed');
  assert.equal((await h.client.call('firstRun.get', {})).run.step, 'started');
  const { files } = await h.client.call('changes.get', { threadId: thread.id });
  assert.deepEqual(files.map((f) => f.path), ['お知らせ.txt']);
  const done = (await h.client.call('firstRun.finish', { version: started.version })).run;
  assert.deepEqual([done.step, done.goal, done.request, done.materials], ['done', '', '', []]);
  // 終わったら変えられない。もう一度始めるのは本人だけ
  assert.equal(await code(h.client.call('firstRun.save', { version: done.version, goal: 'x' })), 'ERR-008');
  assert.equal((await h.client.call('firstRun.restart', { version: done.version })).run.step, 'purpose');
});

test('AT-092 作業の途中で落ちても、続きに戻れて、依頼を勝手に送り直さない', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  await h.client.call('thread.send', { threadId: thread.id, text: '長い処理' });
  await h.status(thread.id, 'running');
  await h.restart();
  const again = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([again.step, again.threadId, again.goal], ['started', thread.id, run.goal]);
  const history = await h.history(thread.id);
  assert.equal(history.filter((e) => e.kind === 'user_message').length, 1);
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads[0]!.status, 'stopped');
});

test('AT-092 飛ばした人・ふつうに作った人・前からの利用者には出さない。会話を消すと書いた目的も消える', async (t) => {
  const h = await Harness.start(t);
  let run = await written(h);
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  // 会話を消したら、書いた目的と依頼の写しも残さない（D-69⑥）
  await h.client.call('thread.delete', { threadId: thread.id });
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.threadId, run.goal, run.request], ['purpose', null, '', '']);
  await written(h);
  // 設定の「会話を消す」
  await h.client.call('data.delete', { target: 'threads' });
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.kind, run.goal, run.request], ['purpose', null, '', '']);
  await written(h, '別のこと');
  // 既存のフォルダで始めた
  await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.folder, name: '自分の' });
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.goal], ['skipped', '']);
  // 飛ばす
  run = (await h.client.call('firstRun.restart', { version: run.version })).run;
  assert.equal((await h.client.call('firstRun.skip', { version: run.version })).run.step, 'skipped');
  await h.restart();
  assert.equal((await h.client.call('firstRun.get', {})).run.step, 'skipped');
});

test('AT-092 始める前に「あとで」を押したら書いた内容は残り、本人が戻ると続けられる。始めたあとに閉じたら写しを残さない', async (t) => {
  const h = await Harness.start(t);
  let run = await written(h);
  run = (await h.client.call('firstRun.skip', { version: run.version })).run;
  assert.deepEqual([run.step, run.goal], ['skipped', '体験会のお知らせを作りたい']);
  await h.restart();
  run = (await h.client.call('firstRun.restart', { version: run.version })).run;
  assert.deepEqual([run.step, run.goal, run.kind], ['purpose', '体験会のお知らせを作りたい', 'writing']);
  run = (await h.client.call('firstRun.save', { version: run.version, request: '頼む', step: 'request' })).run;
  run = (await h.client.call('firstRun.start', { version: run.version, request: run.request })).run;
  run = (await h.client.call('firstRun.skip', { version: run.version })).run;
  assert.deepEqual([run.step, run.goal, run.request, run.threadId], ['skipped', '', '', null]);
  assert.equal((await h.client.call('project.list', {})).items[0]!.threads.length, 1);
});

test('AT-092 前の版から上げたとき、もうプロジェクトのある人には案内を出さず、まだの人には出す', async (t) => {
  for (const [has, step] of [[true, 'skipped'], [false, 'purpose']] as const) {
    const h = await Harness.start(t);
    if (has) await h.newThread();
    // 初回の案内ができる前（要件 v1.43 まで）の記録に戻してから、新しい版で開く。あとの版（D-70・D-71・D-79）で足したものも外す
    await h.restart({}, (file) => {
      const db = new DatabaseSync(file);
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
      db.exec(`ALTER TABLE projects DROP COLUMN tool_places; DROP TABLE service_panels; ALTER TABLE threads DROP COLUMN panel_service; DROP TABLE drafts; DROP TABLE thread_marks; ALTER TABLE threads DROP COLUMN closed; DROP TABLE first_run; PRAGMA user_version=${version - 4};`);
      db.close();
    });
    assert.equal((await h.client.call('firstRun.get', {})).run.step, step);
  }
});

test('AT-092 成果の確認で書きかけの文は、起動し直しても残る', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const { run: started } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  await h.client.call('firstRun.save', { version: started.version, reply: '日付は5日です' });
  await h.restart();
  assert.equal((await h.client.call('firstRun.get', {})).run.reply, '日付は5日です');
});

test('AT-092 別の AI で続けると、案内も新しい会話について行く', async (t) => {
  const h = await Harness.start(t, { adapters: () => [new FakeAdapter('codex'), new FakeAdapter('claude_code')] });
  const run = await written(h);
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  await h.client.call('thread.send', { threadId: thread.id, text: '書いて 案内.txt あ' });
  await h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'approve' });
  await h.status(thread.id, 'completed');
  const other = thread.provider === 'codex' ? 'claude_code' : 'codex';
  const next = (await h.client.call('thread.handoff', { threadId: thread.id, provider: other })).thread;
  const after = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([after.step, after.threadId, after.goal], ['started', next.id, run.goal]);
  // 引き継いだだけで、まだ頼んでいない。最初の依頼には戻らず、前の会話でできたものも残る
  assert.equal(firstRunStage(after, 'idle'), 'review');
  const { result } = await h.client.call('firstRun.result', {});
  assert.deepEqual([result.files.map((f) => f.path), result.latest, result.finishable], [['案内.txt'], [], true]);
  // 新しい会話でまだ何もしていなくても、ここまでの内容で終えられる
  assert.equal((await h.client.call('firstRun.finish', { version: after.version })).run.step, 'done');
});

test('AT-092 「会話を消す」のあと、書いた目的は記録のファイルの中にも残らない', async (t) => {
  const h = await Harness.start(t);
  const secret = 'ケサレルハズノモクテキ';
  const holds = () => readdirSync(join(h.root, 'data'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(secret)).map((f) => f.name);
  await written(h, secret);
  assert.ok(holds().length > 0, '消す前は記録にある');
  await h.client.call('data.delete', { target: 'threads' });
  assert.deepEqual(holds(), []);
  // 始めたあと：依頼の本文は残らない。版を上げる前の写しも消す（目的から付けたプロジェクトとフォルダの名前は残る）
  const body = 'ケサレルハズノイライ';
  const run = await written(h, '相談');
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: body });
  await h.client.call('thread.send', { threadId: thread.id, text: body });
  await h.status(thread.id, 'completed');
  writeFileSync(`${h.dbFile}.bak`, body);
  const left = () => readdirSync(join(h.root, 'data'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(body)).map((f) => f.name);
  assert.ok(left().length > 0);
  await h.client.call('data.delete', { target: 'threads' });
  assert.deepEqual(left(), []);
});

test('AT-092 会話を1つ消したときも、書き込みの記録に依頼を残さない。用意の途中で消しても、書いた文は戻らない', async (t) => {
  const h = await Harness.start(t);
  const body = 'ノコラナイイライ';
  let run = await written(h);
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: body });
  await h.client.call('thread.delete', { threadId: thread.id });
  assert.ok(![h.dbFile, `${h.dbFile}-wal`].some((f) => existsSync(f) && readFileSync(f).includes(body)));
  run = await written(h, '別のこと');
  const starting = code(h.client.call('firstRun.start', { version: run.version, request: body }));
  await h.client.call('data.delete', { target: 'threads' });
  await starting;
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.goal, run.request, run.threadId], ['purpose', '', '', null]);
});

test('AT-092 ふつうにプロジェクトを作っても、「あとで」で残した文と、作業中の案内は消えない', async (t) => {
  const h = await Harness.start(t);
  let run = await written(h);
  await h.client.call('firstRun.skip', { version: run.version });
  await h.newThread();
  run = (await h.client.call('firstRun.get', {})).run;
  assert.deepEqual([run.step, run.goal], ['skipped', '体験会のお知らせを作りたい']);
  run = (await h.client.call('firstRun.restart', { version: run.version })).run;
  const started = await h.client.call('firstRun.start', { version: run.version, request: '頼む' });
  await h.client.call('project.create', { presetId: 'PS-0', folderPath: h.root, name: '2つ目' });
  assert.deepEqual([(await h.client.call('firstRun.get', {})).run.threadId], [started.thread.id]);
});

test('AT-091 直しで別の名前のファイルができたら、それを最後に変わったものとして返す。決まりや設定のファイルは成果に入れない', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h);
  const { thread } = await h.client.call('firstRun.start', { version: run.version, request: run.request });
  const write = async (text: string) => {
    await h.client.call('thread.send', { threadId: thread.id, text });
    await h.client.call('approval.respond', { approvalId: (await h.approval(thread.id)).id, decision: 'approve' });
    await h.status(thread.id, 'completed');
  };
  const result = async () => (await h.client.call('firstRun.result', {})).result;
  await write('書いて a.txt あ');
  assert.deepEqual((await result()).latest, ['a.txt']);
  await write('書いて b.txt い');
  const after = await result();
  assert.deepEqual([after.files.map((f) => f.path), after.latest], [['b.txt', 'a.txt'], ['b.txt']]);
  await write('書いて CLAUDE.local.md 決まり');
  const last = await result();
  assert.deepEqual([last.files.map((f) => f.path).sort(), last.guarded], [['a.txt', 'b.txt'], ['CLAUDE.local.md']]);
  // 質問に答えただけの返事では、できたものは変わっていない
  await h.client.call('thread.send', { threadId: thread.id, text: 'こんにちは' });
  await h.status(thread.id, 'completed');
  assert.deepEqual((await result()).latest, []);
});

test('AT-088 書いた目的・依頼・場所は、ログに出ない', async (t) => {
  const h = await Harness.start(t);
  const run = await written(h, 'ヒミツノ目的');
  await h.client.call('firstRun.start', { version: run.version, request: run.request });
  assert.ok(h.logs.length > 0);
  assert.ok(!h.logs.some((l) => l.includes('ヒミツノ')));
});

test('AT-091 Web ページの見本は、プログラムと通信を止めた写し。元のファイルは変えず、作業フォルダの外は開けない', async (t) => {
  const opened: [string, boolean][] = [];
  const h = await Harness.start(t, { openFile: (file, asText) => opened.push([file, asText]), adapters: () => [new FakeAdapter()] });
  const thread = await h.newThread();
  const html = '<h1>教室</h1><script>fetch("https://example.com")</script>"></iframe><script>alert(1)</script>';
  writeFileSync(join(h.folder, 'index.html'), html);
  writeFileSync(join(h.folder, 'run.bat'), 'del');
  writeFileSync(join(h.root, '外.html'), html);
  writeFileSync(join(h.folder, '文.txt'), '本文です');
  writeFileSync(join(h.root, '外.txt'), '外');
  await h.client.call('file.preview', { threadId: thread.id, path: 'index.html' });
  const [file, asText] = opened[0]!;
  assert.equal(asText, false);
  assert.notEqual(file, join(h.folder, 'index.html'));
  const page = readFileSync(file, 'utf8');
  assert.equal(page, safePage(html));
  assert.match(page, /<iframe sandbox=""/);
  assert.match(page, /default-src 'none'/);
  // 中身は srcdoc の文字としてだけ入る。枠の外に出られない
  assert.equal(page.match(/<script/g), null);
  assert.equal(page.match(/<\/iframe>/g)?.length, 1);
  assert.equal(readFileSync(join(h.folder, 'index.html'), 'utf8'), html);
  assert.equal(await code(h.client.call('file.preview', { threadId: thread.id, path: 'run.bat' })), 'ERR-126');
  assert.equal(await code(h.client.call('file.preview', { threadId: thread.id, path: '../外.html' })), 'ERR-005');
  assert.equal(opened.length, 1);
  // 外へのリンクは、見本では押しても動かない
  const links = safePage('<a HREF="https://example.com">x</a><svg><a xlink:href="//e.example"/><set attributeName="href" to="//e.example"/></svg>');
  assert.doesNotMatch(links, /href\s*=|attributename/i);
  // 絵を文字にした中にたまたま同じ並びがあっても壊さない
  assert.match(safePage('<img src="data:image/png;base64,AAhrefBB">'), /AAhrefBB/);
  // 画面の中に出す文章も、作業フォルダの中の文字のファイルだけ
  const text = (path: string) => h.client.call('file.text', { threadId: thread.id, path });
  assert.equal((await text('文.txt')).text, '本文です');
  assert.equal(await code(text('../外.txt')), 'ERR-005');
  assert.notEqual(await code(text('run.bat')), 'OK');
  // 会話の「開く」は、これまでどおり文字として開く
  await h.client.call('file.openInEditor', { threadId: thread.id, path: 'index.html' });
  assert.equal(opened[1]![1], true);
  // 会話を消すと、見本の写しも消える
  await h.client.call('thread.delete', { threadId: thread.id });
  assert.equal(existsSync(file), false);
});
