/** SHISHOAI サービス（Workers・D1）：計測・問い合わせ・版の情報・ダウンロード・運営ダッシュボード（AT-020・021・022・062） */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectSite, scriptHashes, sha256, SITE_MARKER } from '#cloud/site';
import { ulid } from '#core/ulid';
import { accessToken, memoryLimiter, Service } from '../support/service.ts';

const DAY = 24 * 60 * 60 * 1000;
const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const jst = (ms: number) => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('計測：形の合うものだけを受け、知らない項目は捨てる。消す依頼でその端末の行が消える', async () => {
  const s = new Service();
  const id = ulid();
  const today = jst(s.now);
  const ok = await s.call('/v1/telemetry', json({ anonDeviceId: id, appVersion: '0.2.0', os: 'mac', events: [{ date: today, feature: 'app.launch', success: true, count: 2, folder: 'C:/秘密' }], conversation: 'やあ' }));
  assert.equal(ok.status, 204);
  assert.deepEqual(s.rows('SELECT anon_device_id, event_date, feature, success, count, app_version, os FROM telemetry_events'), [
    { anon_device_id: id, event_date: today, feature: 'app.launch', success: 1, count: 2, app_version: '0.2.0', os: 'mac' },
  ]);
  // 決めていない機能の名前・形の違うもの・多すぎるものは断る
  for (const bad of [
    { anonDeviceId: id, appVersion: '0.2.0', os: 'mac', events: [{ date: today, feature: 'file.open', success: true, count: 1 }] },
    { anonDeviceId: 'x', appVersion: '0.2.0', os: 'mac', events: [] },
    { anonDeviceId: id, appVersion: '0.2.0', os: 'linux', events: [] },
    { anonDeviceId: id, appVersion: '0.2.0', os: 'mac', events: Array.from({ length: 201 }, () => ({ date: today, feature: 'app.launch', success: true, count: 1 })) },
  ]) {
    const response = await s.call('/v1/telemetry', json(bad));
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code.startsWith('ERR-00'), true);
  }
  assert.equal((await s.call('/v1/telemetry', { method: 'POST', body: '{' })).status, 400);

  assert.equal((await s.call(`/v1/telemetry/${id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual(s.rows('SELECT * FROM telemetry_events'), []);
  // 無い ID でも 204（ID の有無を明かさない）
  assert.equal((await s.call(`/v1/telemetry/${ulid()}`, { method: 'DELETE' })).status, 204);
  assert.equal((await s.call('/v1/telemetry/abc', { method: 'DELETE' })).status, 400);
});

test('問い合わせ：運営にメールで届き、何も保存しない。送れなければ 502 で、入力は呼出元に残る', async () => {
  const s = new Service();
  const body = { body: '起動しません', email: ' user@example.com ', diagnostics: [{ key: 'app', label: '版', value: '0.2.0' }] };
  const accepted = await s.call('/v1/inquiries', json(body));
  assert.equal(accepted.status, 202);
  assert.equal(s.mails.length, 1);
  assert.deepEqual(s.mails[0]!.to, ['support@example.com']);
  assert.equal(s.mails[0]!.reply_to, 'user@example.com');
  assert.match(s.mails[0]!.text, /起動しません[\s\S]*版：0\.2\.0/);
  // 残すのは、その日の通数だけ（中身・宛先・送り元は持たない）
  assert.deepEqual(s.rows('SELECT * FROM inquiry_daily'), [{ day: jst(s.now), count: 1 }]);

  // 1回の失敗はやり直す。3回とも失敗したら 502
  s.failMails = 1;
  assert.equal((await s.call('/v1/inquiries', json(body))).status, 202);
  s.failMails = 3;
  const failed = await s.call('/v1/inquiries', json(body));
  assert.equal(failed.status, 502);
  assert.equal(((await failed.json()) as { code: string }).code, 'ERR-129');
  assert.equal((await s.call('/v1/inquiries', json({ ...body, email: 'mail' }))).status, 400);
  assert.equal((await s.call('/v1/inquiries', json({ ...body, body: 'あ'.repeat(4001) }))).status, 400);
});

test('問い合わせの呼び過ぎ：1つの IP からの回数と、全体の1日の通数で止める。制限の設定が無ければ受けない（SEC-005）', async () => {
  const body = { body: '起動しません', email: 'user@example.com' };
  const from = (ip: string) => ({ ...json(body), headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip } });
  // 1つの IP から続けて送ると、決めた回数の次から 429。ほかの IP は通る
  const a = new Service();
  a.env.INQUIRY_LIMITER = memoryLimiter(3);
  for (let i = 0; i < 3; i++) assert.equal((await a.call('/v1/inquiries', from('203.0.113.1'))).status, 202);
  assert.equal((await a.call('/v1/inquiries', from('203.0.113.1'))).status, 429);
  assert.equal((await a.call('/v1/inquiries', from('203.0.113.2'))).status, 202);
  assert.equal(a.mails.length, 4);

  // IP を変えながら送っても、1日の上限でメールは止まる。日が変われば戻る
  const b = new Service();
  b.env.INQUIRY_DAILY_MAX = '2';
  for (let i = 0; i < 2; i++) assert.equal((await b.call('/v1/inquiries', from(`203.0.113.${i}`))).status, 202);
  for (let i = 2; i < 6; i++) assert.equal((await b.call('/v1/inquiries', from(`203.0.113.${i}`))).status, 429);
  assert.equal(b.mails.length, 2);
  // 形の合わないものは、通数に数えない
  const counted = b.rows<{ count: number }>('SELECT count FROM inquiry_daily')[0]!.count;
  assert.equal((await b.call('/v1/inquiries', json({ ...body, email: 'mail' }))).status, 400);
  assert.equal(b.rows<{ count: number }>('SELECT count FROM inquiry_daily')[0]!.count, counted);
  b.now += DAY;
  assert.equal((await b.call('/v1/inquiries', from('203.0.113.9'))).status, 202);

  // 1つの送り元は、1日に5通まで。全体の上限を使い切れない。送り元の IP は残さない（SEC-005）
  const d = new Service();
  for (let i = 0; i < 5; i++) assert.equal((await d.call('/v1/inquiries', from('198.51.100.7'))).status, 202);
  assert.equal((await d.call('/v1/inquiries', from('198.51.100.7'))).status, 429);
  assert.equal((await d.call('/v1/inquiries', from('198.51.100.8'))).status, 202);
  assert.ok(!JSON.stringify(d.rows('SELECT * FROM inquiry_ip_daily')).includes('198.51.100'));
  d.now += DAY;
  assert.equal((await d.call('/v1/inquiries', from('198.51.100.7'))).status, 202);
  // IPv6 は /64 にまとめる。番号を替えても同じ送り元
  const v = new Service();
  for (let i = 1; i <= 5; i++) assert.equal((await v.call('/v1/inquiries', from(`2001:db8:1:2::${i}`))).status, 202);
  assert.equal((await v.call('/v1/inquiries', from('2001:db8:1:2:ffff::9'))).status, 429);
  assert.equal((await v.call('/v1/inquiries', from('2001:db8:1:3::1'))).status, 202);

  // 制限の設定を入れ忘れた環境では、メールを送らない
  const c = new Service();
  delete c.env.INQUIRY_LIMITER;
  const refused = await c.call('/v1/inquiries', json(body));
  assert.equal(refused.status, 502);
  assert.equal(c.mails.length, 0);
  const e = new Service();
  delete e.env.INQUIRY_SECRET;
  assert.equal((await e.call('/v1/inquiries', json(body))).status, 502);
  assert.equal(e.mails.length, 0);
  // 受け先（INQUIRY_TO）は秘密として置く。置き忘れた環境でもメールを送らない
  const r = new Service();
  delete (r.env as Partial<typeof r.env>).INQUIRY_TO;
  assert.equal((await r.call('/v1/inquiries', json(body))).status, 502);
  assert.equal(r.mails.length, 0);
});

test('本文は、長さを付けない送り方でも上限で読むのをやめる（SEC-010）', async () => {
  const s = new Service();
  const big = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('a'.repeat(16 * 1024)));
    },
  });
  const response = await s.call('/v1/telemetry', { method: 'POST', body: big, duplex: 'half' } as RequestInit);
  assert.equal(response.status, 400);
});

test('版の情報・モデル一覧・運営の設定は置いたファイルを返す。無い系統は 404', async () => {
  const s = new Service();
  s.r2.files['releases/stable/latest.json'] = JSON.stringify({ version: '0.2.0', notes: ['速くなりました'], downloadPage: 'https://shishoai.reit-platform.com/' });
  s.r2.files['model-manifest.json'] = '{"version":2}';
  s.r2.files['operator.json'] = '{"disabledSignin":[]}';
  const latest = await s.call('/releases/stable/latest.json');
  assert.equal(latest.status, 200);
  assert.equal(latest.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(((await latest.json()) as { version: string }).version, '0.2.0');
  assert.equal((await s.call('/releases/beta/latest.json')).status, 404);
  assert.equal((await s.call('/model-manifest.json')).status, 200);
  assert.equal((await s.call('/operator.json')).status, 200);
});

test('ダウンロードの部分：置いた OS の分だけ、ボタンと開き方を出す。Mac 版が無いあいだは準備中と出す（D-64、AT-001）', async () => {
  const s = new Service();
  const put = (files: object) => (s.r2.files['releases/stable/latest.json'] = JSON.stringify({ version: '1.0.0', notes: [], downloadPage: 'https://shishoai.reit-platform.com/', files }));
  const windows = { 'windows-x64': { name: 'SHISHOAI-Setup-1.0.0.exe', sha512: 'b'.repeat(128) } };
  put(windows);
  const only = await (await s.call('/download')).text();
  assert.match(only, /初めて開くとき（Windows）/);
  assert.match(only, /Mac 版は準備中です/);
  assert.doesNotMatch(only, /初めて開くとき（Mac）|shasum|href="\/download\/mac/);
  put({ ...windows, 'mac-arm64': { name: 'SHISHOAI-1.0.0-arm64.dmg', sha512: 'a'.repeat(128) } });
  const both = await (await s.call('/download')).text();
  assert.match(both, /初めて開くとき（Mac）[\s\S]*初めて開くとき（Windows）[\s\S]*shasum/);
  assert.doesNotMatch(both, /準備中/);
});

test('AT-099 専用モードの入口：案内から来たときだけ Windows のファイルの名前に印が付き、中身と数え方は変わらない（D-70④）', async () => {
  const s = new Service();
  const name = 'SHISHOAI-Setup-1.0.0.exe';
  s.r2.files['releases/stable/latest.json'] = JSON.stringify({
    version: '1.0.0', notes: [], downloadPage: 'https://shishoai.reit-platform.com/',
    files: { 'windows-x64': { name, sha512: 'b'.repeat(128) }, 'mac-arm64': { name: 'SHISHOAI-1.0.0-arm64.dmg', sha512: 'a'.repeat(128) } },
  });
  s.r2.files[`files/${name}`] = 'exe';
  s.r2.files['files/SHISHOAI-1.0.0-arm64.dmg'] = 'dmg';
  const page = await (await s.call('/download?from=sodateai')).text();
  assert.match(page, /href="\/download\/windows\?arch=x64&amp;from=sodateai">SHISHOAI-Setup-1\.0\.0-sodateai\.exe を/);
  assert.match(page, /href="\/download\/mac\?arch=arm64">SHISHOAI-1\.0\.0-arm64\.dmg を/);
  const moved = await s.call('/download/windows?arch=x64&from=sodateai', { redirect: 'manual' });
  assert.equal(moved.headers.get('location'), `/files/${name}?from=sodateai`);
  const file = async (path: string) => {
    const response = await s.call(path);
    return [response.headers.get('content-disposition'), await response.text()];
  };
  assert.deepEqual(await file(`/files/${name}?from=sodateai`), ['attachment; filename="SHISHOAI-Setup-1.0.0-sodateai.exe"', 'exe']);
  assert.deepEqual(await file(`/files/${name}`), [`attachment; filename="${name}"`, 'exe']);
  // 知らない入口は無いものとして扱い、画面や見出しに出さない
  const evil = encodeURIComponent('"><script>x</script>');
  assert.deepEqual(await file(`/files/${name}?from=${evil}`), [`attachment; filename="${name}"`, 'exe']);
  assert.doesNotMatch(await (await s.call(`/download?from=${evil}`)).text(), /<script>|from=/);
  // Mac は印を読めないので付けない
  assert.equal((await s.call('/download/mac?arch=arm64&from=tsugimo', { redirect: 'manual' })).headers.get('location'), '/files/SHISHOAI-1.0.0-arm64.dmg');
  assert.deepEqual(await file('/files/SHISHOAI-1.0.0-arm64.dmg?from=tsugimo'), ['attachment; filename="SHISHOAI-1.0.0-arm64.dmg"', 'dmg']);
  assert.deepEqual(s.rows('SELECT os, count FROM download_daily ORDER BY os'), [{ os: 'mac', count: 1 }, { os: 'windows', count: 1 }]);
});

test('ダウンロード：日×OS×版×系統で数え、ファイルへ送る。ページにハッシュと開き方が出る（AT-001・020、SR-7）', async () => {
  const s = new Service();
  const sha = 'a'.repeat(128);
  s.r2.files['releases/stable/latest.json'] = JSON.stringify({
    version: '0.2.0',
    notes: ['はじめての版です'],
    downloadPage: 'https://shishoai.reit-platform.com/',
    files: { 'mac-arm64': { name: 'SHISHOAI-0.2.0-arm64.dmg', sha512: sha }, 'windows-x64': { name: 'SHISHOAI-Setup-0.2.0.exe', sha512: 'b'.repeat(128) } },
  });
  s.r2.files['files/SHISHOAI-0.2.0-arm64.dmg'] = 'dmg';
  for (let i = 0; i < 3; i++) {
    const response = await s.call('/download/mac?arch=arm64', { redirect: 'manual', headers: { 'cf-ipcountry': 'JP' } });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/files/SHISHOAI-0.2.0-arm64.dmg');
  }
  assert.equal((await s.call('/download/windows', { redirect: 'manual' })).status, 302);
  // 行き先を確かめるだけの HEAD は、行き先を返すが数えない（SEC-007）
  const head = await s.call('/download/windows', { method: 'HEAD', redirect: 'manual' });
  assert.deepEqual([head.status, head.headers.get('location')], [302, '/files/SHISHOAI-Setup-0.2.0.exe']);
  // 置いていない組み合わせ・知らない OS は数えずに 404
  assert.equal((await s.call('/download/mac?arch=x64', { redirect: 'manual' })).status, 404);
  assert.equal((await s.call('/download/linux', { redirect: 'manual' })).status, 404);
  assert.deepEqual(s.rows('SELECT day, os, app_version, channel, country, count FROM download_daily ORDER BY os'), [
    { day: jst(s.now), os: 'mac', app_version: '0.2.0', channel: 'stable', country: 'JP', count: 3 },
    { day: jst(s.now), os: 'windows', app_version: '0.2.0', channel: 'stable', country: 'XX', count: 1 },
  ]);
  // 数え上げも、1つの IP からの呼び過ぎを止める（SEC-007）
  s.env.LIMITER = memoryLimiter(2);
  const hit = () => s.call('/download/mac?arch=arm64', { redirect: 'manual', headers: { 'cf-connecting-ip': '203.0.113.7' } });
  assert.deepEqual([(await hit()).status, (await hit()).status, (await hit()).status], [302, 302, 429]);
  assert.equal(s.rows<{ count: number }>("SELECT SUM(count) AS count FROM download_daily WHERE os = 'mac'")[0]!.count, 5);
  delete s.env.LIMITER;
  const file = await s.call('/files/SHISHOAI-0.2.0-arm64.dmg');
  assert.equal(await file.text(), 'dmg');
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="SHISHOAI-0.2.0-arm64.dmg"');

  const page = await (await s.call('/')).text();
  assert.match(page, /0\.2\.0/);
  assert.match(page, new RegExp(sha));
  assert.match(page, /詳細情報/);
  assert.match(page, /詳細情報/);
  assert.match(page, /Content-Security-Policy|<meta/);
});

test('運営ダッシュボード：Access を通った運営者だけが見られ、会話は持たない。KPI は同意した端末の分だけ（AT-020・062）', async () => {
  const s = new Service();
  const day = (offset: number) => jst(s.now - offset * DAY);
  const send = (id: string, events: { date: string; feature: string; success?: boolean; count?: number }[]) =>
    s.call('/v1/telemetry', json({ anonDeviceId: id, appVersion: '0.2.0', os: 'windows', events: events.map((e) => ({ success: true, count: 1, ...e })) }));
  // 6台が初めて起動し、5台が15分以内に最初の会話（KPI-2 は 5/6）
  const devices = Array.from({ length: 6 }, () => ulid());
  for (const [i, id] of devices.entries()) {
    await send(id, [{ date: day(30), feature: 'onboarding.start' }, ...(i < 5 ? [{ date: day(30), feature: 'onboarding.first_chat' }] : [])]);
    // 4週目（21〜27日目）にも会話したのは 2台（KPI-13 は 2/6）
    await send(id, [{ date: day(30), feature: 'chat.turn', count: 3 }, ...(i < 2 ? [{ date: day(30 - 22), feature: 'chat.turn' }] : [])]);
  }
  // 起動10回のうち、今日の段取りから始めたのは 7回（KPI-14 は 0.7）
  await send(devices[0]!, [{ date: day(1), feature: 'app.launch', count: 10 }, { date: day(1), feature: 'today.pick', count: 7 }]);
  // 15分を越えた最初の会話は数えない
  await send(devices[5]!, [{ date: day(30), feature: 'onboarding.first_chat', success: false }]);

  const admin = (path: string, token = accessToken('admin@example.com')) => s.call(path, { headers: { 'cf-access-jwt-assertion': token } });
  assert.equal((await s.call('/v1/admin/kpi')).status, 401);
  assert.equal((await admin('/v1/admin/kpi', accessToken('other@example.com'))).status, 403);
  assert.equal((await admin('/v1/admin/kpi', accessToken('admin@example.com', 'other-aud'))).status, 401);
  assert.equal((await admin('/v1/admin/kpi', accessToken('admin@example.com', 'test-aud', 1))).status, 401);
  assert.equal((await admin('/v1/admin/kpi', `${accessToken('admin@example.com').slice(0, -4)}AAAA`)).status, 401);
  // 発行元がほかのチーム・まだ始まっていない署名は断る（SEC-006）。時計のずれは1分まで許す
  const soon = (seconds: number) => Math.floor(s.now / 1000) + seconds;
  assert.equal((await admin('/v1/admin/kpi', accessToken('admin@example.com', 'test-aud', soon(600), { iss: 'https://other.cloudflareaccess.com' }))).status, 401);
  assert.equal((await admin('/v1/admin/kpi', accessToken('admin@example.com', 'test-aud', soon(600), { nbf: soon(300) }))).status, 401);
  assert.equal((await admin('/v1/admin/kpi', accessToken('admin@example.com', 'test-aud', soon(600), { nbf: soon(30) }))).status, 200);
  assert.equal((await admin('/v1/admin/downloads?unit=constructor')).status, 400);
  // 見てよいメール（ADMIN_EMAILS）を置き忘れた環境では、誰にも見せない（500 で落ちない）
  const bare = new Service();
  delete (bare.env as Partial<typeof bare.env>).ADMIN_EMAILS;
  assert.equal((await bare.call('/v1/admin/kpi', { headers: { 'cf-access-jwt-assertion': accessToken('admin@example.com') } })).status, 403);
  assert.equal((await admin('/v1/admin/kpi')).headers.get('cache-control'), 'no-store');

  const kpi = (await (await admin('/v1/admin/kpi?range=90d')).json()) as { items: { id: string; value: number | null; numerator: number; denominator: number; target: number }[] };
  const byId = Object.fromEntries(kpi.items.map((k) => [k.id, k]));
  assert.deepEqual([byId['KPI-2']!.numerator, byId['KPI-2']!.denominator, byId['KPI-2']!.target], [5, 6, 0.8]);
  assert.deepEqual([byId['KPI-13']!.numerator, byId['KPI-13']!.denominator], [2, 6]);
  assert.deepEqual([byId['KPI-14']!.numerator, byId['KPI-14']!.denominator], [7, 10]);
  assert.equal(byId['KPI-14']!.value, 0.7);

  // 同意を取り消した端末（消す依頼）の分は次の集計から消える
  for (const id of devices.slice(0, 2)) await s.call(`/v1/telemetry/${id}`, { method: 'DELETE' });
  const after = (await (await admin('/v1/admin/kpi?range=90d')).json()) as typeof kpi;
  const kpi2 = after.items.find((k) => k.id === 'KPI-2')!;
  assert.deepEqual([kpi2.numerator, kpi2.denominator], [3, 4]);
  // 5件未満は数字を出さない（DBP-16）
  assert.equal(kpi2.value, null);

  // 今日の段取りは別の端末で数え直す
  await send(ulid(), [{ date: day(1), feature: 'app.launch', count: 10 }, { date: day(1), feature: 'today.pick', count: 7 }]);

  // 配布の件数
  s.r2.files['releases/stable/latest.json'] = JSON.stringify({ version: '0.2.0', notes: [], downloadPage: 'https://shishoai.reit-platform.com/', files: { 'windows-x64': { name: 'a.exe', sha512: 'c'.repeat(128) } } });
  for (let i = 0; i < 6; i++) await s.call('/download/windows', { redirect: 'manual' });
  const downloads = (await (await admin('/v1/admin/downloads?unit=month')).json()) as { items: { period: string; os: string; version: string; count: number | null }[] };
  assert.deepEqual(downloads.items, [{ period: jst(s.now).slice(0, 7), os: 'windows', version: '0.2.0', count: 6 }]);
  assert.equal((await admin('/v1/admin/downloads?unit=year')).status, 400);

  const page = await admin('/admin');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /KPI-14/);
  assert.match(html, /70%/);
  assert.match(html, /目標 60%/);
  // 期間（7日・30日・90日）と単位（日・週・月）を画面のリンクで切り替える（FR-22、SC-A1）
  assert.match(html, /href="\/admin\?range=90d&amp;unit=day"/);
  assert.match(html, /href="\/admin\?range=30d&amp;unit=month"/);
  const monthly = await (await admin('/admin?range=90d&unit=month')).text();
  assert.match(monthly, /<th>月<\/th>/);
  assert.match(monthly, new RegExp(`<td>${jst(s.now).slice(0, 7)}</td><td>windows</td>`));
  assert.equal((await admin('/admin?unit=year')).status, 400);
  // 会話・業務データの表は無い
  assert.deepEqual(
    s.rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").map((r) => r.name),
    // skill_catalog は運営が配る Skills の目録（名前・版・相手・ハッシュ・署名だけ。利用者のデータは持たない、D-54）
    ['download_daily', 'inquiry_daily', 'inquiry_ip_daily', 'skill_catalog', 'telemetry_events'],
  );
});

test('古い計測は13か月で消える（DM-10）', async () => {
  const s = new Service();
  const id = ulid();
  await s.call('/v1/telemetry', json({ anonDeviceId: id, appVersion: '0.2.0', os: 'mac', events: [{ date: jst(s.now - 400 * DAY), feature: 'app.launch', success: true, count: 1 }, { date: jst(s.now), feature: 'app.launch', success: true, count: 1 }] }));
  const { scheduled } = await import('#cloud/app');
  await scheduled(s.env, s.deps);
  assert.deepEqual(s.rows<{ event_date: string }>('SELECT event_date FROM telemetry_events').map((r) => r.event_date), [jst(s.now)]);
});

test('トップの LP：置いた LP の中にダウンロードの部分を差し込み、LP が無いとき・/download は今のページ。アプリが読むファイルは変わらない（AT-079、D-59）', async () => {
  const s = new Service();
  const sha = 'd'.repeat(128);
  const release = (version: string) =>
    JSON.stringify({ version, notes: [], downloadPage: 'https://shishoai.reit-platform.com/', files: { 'windows-x64': { name: `SHISHOAI-Setup-${version}.exe`, sha512: sha } } });
  s.r2.files['releases/stable/latest.json'] = release('0.1.0');
  s.r2.files['releases/beta/latest.json'] = release('0.1.1');
  s.r2.files['model-manifest.json'] = '{"version":2}';
  s.r2.files['operator.json'] = '{"disabledSignin":[]}';
  const before = await Promise.all(['/model-manifest.json', '/operator.json'].map(async (p) => (await s.call(p)).text()));

  // LP を置く前はダウンロードページ（スクリプトを許さない）
  const plain = await s.call('/');
  assert.match(await plain.text(), /SHISHOAI 0\.1\.0/);
  assert.match(plain.headers.get('content-security-policy')!, /default-src 'none'; style-src 'unsafe-inline'; base-uri/);

  const script = "document.documentElement.classList.add('js');";
  const lp = `<!doctype html><html lang="ja"><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP"><script>${script}</script></head>
<body><h1>ししょーAI</h1><a class="cta" href="#download">無料でダウンロード（Mac・Windows）</a><img src="images/fv.png" alt="">${SITE_MARKER}<footer>RE:IT Platform</footer></body></html>`;
  assert.deepEqual(inspectSite(lp), []);
  const scripts = await scriptHashes(lp);
  s.r2.files['site/index.html'] = lp;
  s.r2.files['site/images/fv.png'] = 'png';

  // site.json が無い・指紋が合わない（載せている途中・道具を通さずに置いた）あいだは、LP を出さない
  assert.doesNotMatch(await (await s.call('/')).text(), /ししょーAI/);
  s.r2.files['site/site.json'] = JSON.stringify({ html: await sha256(`${lp} `), scripts });
  assert.doesNotMatch(await (await s.call('/')).text(), /ししょーAI/);

  s.r2.files['site/site.json'] = JSON.stringify({ html: await sha256(lp), scripts });
  const top = await s.call('/');
  const page = await top.text();
  assert.match(page, /<h1>ししょーAI<\/h1>/);
  assert.match(page, /<section id="download" class="shishoai-dl"/);
  assert.match(page, /SHISHOAI 0\.1\.0/);
  assert.match(page, new RegExp(sha));
  assert.match(page, /href="\/download\/windows\?arch=x64"/);
  assert.match(page, /詳細情報/);
  assert.ok(!page.includes(SITE_MARKER));
  assert.ok(page.indexOf('id="download"') < page.indexOf('<footer>'));
  const csp = top.headers.get('content-security-policy')!;
  assert.match(csp, new RegExp(`script-src '${scripts[0]!.replace(/[+/]/g, (c) => `\\${c}`)}'`));
  assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*(https?:|'self'|unsafe-inline)/);
  assert.match(csp, /font-src https:\/\/fonts\.gstatic\.com/);
  assert.equal(top.headers.get('x-robots-tag'), 'noindex');

  // 先行版は ?channel=beta で
  const beta = await (await s.call('/?channel=beta')).text();
  assert.match(beta, /SHISHOAI 0\.1\.1/);
  assert.match(beta, /&amp;channel=beta/);
  assert.match(await (await s.call('/?channel=nightly')).text(), /SHISHOAI 0\.1\.0/);

  // /download はいつもダウンロードページ
  const download = await s.call('/download');
  assert.doesNotMatch(await download.text(), /ししょーAI/);
  assert.equal(download.headers.get('x-robots-tag'), null);

  // 一般公開で検索に出す
  s.env.SITE_INDEX = 'yes';
  assert.equal((await s.call('/')).headers.get('x-robots-tag'), null);

  // 写真は名前の形と種類を確かめて返す（API-UPD-07）
  const image = await s.call('/images/fv.png');
  assert.deepEqual([image.status, image.headers.get('content-type'), image.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
  s.r2.files['site/images/a.svg'] = '<svg/>';
  for (const bad of ['/images/a.svg', '/images/..png', '/images/none.png', '/images/%2e%2e%2fsite.json']) assert.equal((await s.call(bad)).status, 404, bad);

  // 置いたファイルの中に版の情報が無いときは、LP の中に準備中を出す
  delete s.r2.files['releases/stable/latest.json'];
  assert.match(await (await s.call('/')).text(), /<h1>ししょーAI<\/h1>[\s\S]*配布の準備中/);

  // アプリが読むファイルは LP を置いても同じ
  const after = await Promise.all(['/model-manifest.json', '/operator.json'].map(async (p) => (await s.call(p)).text()));
  assert.deepEqual(after, before);
});

test('LP を載せる前の確かめ：目印・ボタンの行き先・外のスクリプト・止まる書き方を見つける（AT-079、D-59④）', async () => {
  const ok = `<a href="#download">DL</a>${SITE_MARKER}`;
  assert.deepEqual(inspectSite(ok), []);
  const cases: [string, RegExp][] = [
    ['<a href="#download">DL</a>', /目印/],
    [`<a href="#download">DL</a>${SITE_MARKER}${SITE_MARKER}`, /目印/],
    [`<a href="#">DL</a>${SITE_MARKER}`, /#download/],
    [`${ok}<script src="https://cdn.example.com/gsap.js"></script>`, /外から読むスクリプト/],
    [`${ok}<button onclick="go()">x</button>`, /onclick/],
    [`${ok}<a href="javascript:void(0)">x</a>`, /javascript:/],
    [`${ok}<iframe src="https://example.com"></iframe>`, /iframe/],
    [`${ok}<link rel="stylesheet" href="https://cdn.example.com/a.css">`, /CSS/],
    [`${ok}<img src="https://example.com/a.png">`, /写真/],
    [`${ok}<div id="download"></div>`, /id="download"/],
  ];
  for (const [html, why] of cases) assert.ok(inspectSite(html).some((p) => why.test(p)), `${html} → ${inspectSite(html).join(' / ')}`);
  // Google Fonts の CSS・書体と、images/・data: の写真は使える
  assert.deepEqual(
    inspectSite(`${ok}<link rel="preconnect" href="https://fonts.gstatic.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=A"><img src="images/a.webp"><img src="data:image/png;base64,AA==">`),
    [],
  );
});
