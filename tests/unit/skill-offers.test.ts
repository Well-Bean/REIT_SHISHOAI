/**
 * 届いた Skills（FR-17・FR-57、約束7、SR-21、AT-066）。
 * 偽の認証サービス・偽のサービス・偽の配布の置き場で、配る相手の判定・署名の確かめ・契約が切れたときを確かめる。
 */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SERVICE_IDS, ServiceRegistry, SKILLS_DIST, type ServiceId, type SkillCatalogItem } from '#contracts/desktop-link';
import type { SkillOffersState } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { Logger } from '#core/logger';
import { ProviderRegistry } from '#providers/adapter';
import { FakeAdapter } from '#providers/fake';
import { Account } from '#runtime/account';
import { Database } from '#runtime/database';
import { MemorySecretStore } from '#runtime/secret-store';
import { ServiceClient } from '#runtime/service-client';
import { SkillOffers } from '#runtime/skill-offers';
import { Skills } from '#runtime/skills';
import { Store } from '#runtime/store';
import { FakeAccount } from '../support/fake-account.ts';
import { FakePartner } from '../support/fake-partner.ts';
import { link, makeLinks } from '../support/links.ts';
import { makeZip } from '../support/zip-writer.ts';

const keys = generateKeyPairSync('ed25519');
const PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function skillZip(name: string, body: string): Buffer {
  return makeZip([{ path: `${name}/SKILL.md`, data: `---\nname: ${name}\ndescription: ${name} を使うときの作法\n---\n${body}\n` }]);
}

/** 偽の配布の置き場。目録は鍵の対象が置き場のものだけに返す */
async function startDist(t: TestContext, accepts: (token: string, origin: string) => boolean) {
  const files = new Map<string, Buffer>();
  const state = { items: [] as SkillCatalogItem[], asked: [] as string[] };
  let origin = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', origin);
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!accepts(token, origin)) {
      res.writeHead(401).end();
      return;
    }
    if (url.pathname === SKILLS_DIST.catalogPath) {
      state.asked.push(url.searchParams.get('audiences') ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items: state.items }));
      return;
    }
    const file = files.get(url.pathname);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/zip' }).end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  /** 目録に載せる。signed=false なら別の鍵で署名する（改ざんの試験） */
  const publish = (item: Omit<SkillCatalogItem, 'url' | 'sha512' | 'signature'>, zip: Buffer, signed = true) => {
    const path = `/files/${item.id}-${item.release}.zip`;
    files.set(path, zip);
    const key = signed ? keys.privateKey : generateKeyPairSync('ed25519').privateKey;
    const entry: SkillCatalogItem = { ...item, url: path, sha512: createHash('sha512').update(zip).digest('hex'), signature: sign(null, zip, key).toString('base64') };
    state.items = [...state.items.filter((i) => i.id !== item.id), entry];
  };
  return { get origin() { return origin; }, state, publish };
}

async function setup(t: TestContext, options: { publicKey?: string } = {}) {
  const auth = await FakeAccount.start(t);
  const partners = {} as Record<ServiceId, FakePartner>;
  for (const id of SERVICE_IDS) {
    partners[id] = await FakePartner.start(t, id, { started: true, accepts: (token) => auth.appKey(token, id) });
  }
  const dist = await startDist(t, (token, origin) => (auth.accessTokens.get(token) ?? []).includes(origin));
  const home = mkdtempSync(join(tmpdir(), 'shishoai-offers-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  const store = new Store(db);
  const log = new Logger(() => {});
  const account = new Account({ origin: auth.origin, resources: [dist.origin], secrets: new MemorySecretStore(), log, publish: () => {} });
  t.after(() => account.dispose());
  const registry = new ServiceRegistry(Object.fromEntries(SERVICE_IDS.map((id) => [id, partners[id].origin])));
  const links = makeLinks(account, registry);
  const services = new ServiceClient({ account, links, registry, store, log });
  const providers = new ProviderRegistry([new FakeAdapter('codex'), new FakeAdapter('claude_code', 'テスト用の AI 2')]);
  const skills = new Skills({ store, providers, home, log, detected: () => true });
  const states: SkillOffersState[] = [];
  const offers = new SkillOffers({ account, services, skills, store, log, origin: dist.origin, publicKey: options.publicKey ?? PUBLIC_KEY, publish: (s) => states.push(s) });
  const login = async () => {
    const { url, done } = await account.begin('shishoai');
    await auth.browse(url);
    await done;
    await link(links, ...SERVICE_IDS);
  };
  const place = (provider: string, name: string) => join(home, `.fake-${provider}`, 'skills', name, 'SKILL.md');
  return { partners, dist, store, skills, offers, states, login, place };
}

test('配る相手に当たるものだけが届く。有料契約のサービス向けは契約している人にだけ（AT-066）', async (t) => {
  const { partners, dist, offers, login } = await setup(t);
  dist.publish({ id: 'everyone', name: 'meeting-notes', release: '1', audience: 'all', description: '議事録の作法' }, skillZip('meeting-notes', 'v1'));
  dist.publish({ id: 'sodate-pro', name: 'quest-coach', release: '1', audience: 'sodateai', service: 'sodateai', description: 'クエストの伴走' }, skillZip('quest-coach', 'v1'));
  dist.publish({ id: 'tsugi-pro', name: 'job-writer', release: '1', audience: 'tsugimo', service: 'tsugimo', description: '募集文' }, skillZip('job-writer', 'v1'));

  // ログインしていなければ何も確かめない
  assert.deepEqual((await offers.check()).offers, []);
  assert.deepEqual(dist.state.asked, []);

  await login();
  partners.sodateai.state.paid = true;
  const state = await offers.check();
  assert.deepEqual(state.offers.map((o) => [o.id, o.kind, o.service]), [['everyone', 'new', null], ['sodate-pro', 'new', 'sodateai']]);
  assert.deepEqual(dist.state.asked, ['all,sodateai'], '置き場にも、当たる相手だけを伝える');
  assert.ok(state.checkedAt);
});

test('署名とハッシュが合うものだけを入れる。合わなければ何も書かない（SR-21）', async (t) => {
  const { dist, offers, login, place, store } = await setup(t);
  await login();
  dist.publish({ id: 'good', name: 'good-skill', release: '1', audience: 'all', description: '' }, skillZip('good-skill', '正しい中身'));
  dist.publish({ id: 'forged', name: 'forged-skill', release: '1', audience: 'all', description: '' }, skillZip('forged-skill', '書き換えた中身'), false);
  await offers.check();

  await assert.rejects(offers.receive('forged'), (e: unknown) => AppError.from(e).code === 'ERR-165');
  assert.equal(existsSync(place('codex', 'forged-skill')), false);

  const { items, offers: after } = await offers.receive('good');
  assert.deepEqual(items.map((i) => [i.name, i.source, i.providers.length]), [['good-skill', 'operator', 2]]);
  assert.match(readFileSync(place('codex', 'good-skill'), 'utf8'), /正しい中身/);
  assert.deepEqual(after.offers.map((o) => o.id), ['forged'], '入れたものは届いた一覧から消える');
  assert.deepEqual(store.listSkillRows('good-skill').map((r) => r.release), ['1', '1']);
});

test('新しい版は「更新」で届く。契約が切れたら更新だけ止まり、入れたものは残る（AT-066）', async (t) => {
  const { partners, dist, offers, login, place } = await setup(t);
  await login();
  partners.tsugimo.state.paid = true;
  dist.publish({ id: 'tsugi', name: 'job-writer', release: '1', audience: 'tsugimo', service: 'tsugimo', description: '' }, skillZip('job-writer', 'v1'));
  await offers.check();
  await offers.receive('tsugi');

  dist.publish({ id: 'tsugi', name: 'job-writer', release: '2', audience: 'tsugimo', service: 'tsugimo', description: '' }, skillZip('job-writer', 'v2'));
  assert.deepEqual((await offers.check()).offers.map((o) => [o.id, o.kind, o.release]), [['tsugi', 'update', '2']]);

  partners.tsugimo.state.paid = false;
  assert.deepEqual((await offers.check()).offers, []);
  assert.match(readFileSync(place('codex', 'job-writer'), 'utf8'), /v1/, '入れた Skills は残る');
});

test('本人が同じ名前を入れていたら知らせない。公開鍵が無いときは何も届けない', async (t) => {
  const own = await setup(t);
  await own.login();
  const folder = mkdtempSync(join(tmpdir(), 'shishoai-own-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const zip = join(folder, 'mine.zip');
  writeFileSync(zip, skillZip('meeting-notes', '自分の版'));
  const [candidate] = own.skills.inspect(zip).skills;
  own.skills.install({ path: zip, items: [{ key: candidate!.key, name: 'meeting-notes' }], providers: ['codex'] });
  own.dist.publish({ id: 'everyone', name: 'meeting-notes', release: '1', audience: 'all', description: '' }, skillZip('meeting-notes', 'v1'));
  assert.deepEqual((await own.offers.check()).offers, []);

  const noKey = await setup(t, { publicKey: '' });
  await noKey.login();
  noKey.dist.publish({ id: 'everyone', name: 'meeting-notes', release: '1', audience: 'all', description: '' }, skillZip('meeting-notes', 'v1'));
  assert.deepEqual((await noKey.offers.check()).offers, []);
  assert.deepEqual(noKey.dist.state.asked, []);
});

test('道具の組の Skills は、SODATEAI が本人に返したときだけ名前を添えて届く。読めなければ出さない（AT-074、D-55）', async (t) => {
  const { partners, dist, offers, login, place } = await setup(t);
  await login();
  partners.sodateai.state.paid = true;
  const tool = { id: 'tool-write', name: 'proposal-kit', release: '1', audience: 'sodateai', service: 'sodateai', description: '提案書の型', toolSetPackage: 'PKG_PROPOSAL' } as const;
  dist.publish(tool, skillZip('proposal-kit', 'v1'));
  dist.publish({ id: 'sodate-pro', name: 'quest-coach', release: '1', audience: 'sodateai', service: 'sodateai', description: '' }, skillZip('quest-coach', 'v1'));
  // 印は道具の組を持つサービス向けだけ。全員向け・TSUGIMO 向けの印は目録から捨てる
  dist.publish({ id: 'odd-all', name: 'odd-all', release: '1', audience: 'all', description: '', toolSetPackage: 'PKG_PROPOSAL' }, skillZip('odd-all', 'v1'));

  // 道具の組をまだ使えない：印のあるものは出ない（ほかは出る）
  assert.deepEqual((await offers.check()).offers.map((o) => [o.id, o.toolSet]), [['sodate-pro', null]]);
  assert.ok(partners.sodateai.requests.some((r) => r.path === '/api/v1/desktop/tool-sets' && r.authorized), 'SODATEAI あての鍵で道具の組を読む');

  // 星の段が上がり、SODATEAI が返した
  partners.sodateai.state.toolSets = [{ id: 'TS1', code: 'proposal', version: 1, name: '提案書づくり', skillPackageIds: ['PKG_PROPOSAL'] }];
  const state = await offers.check();
  assert.deepEqual(state.offers.map((o) => [o.id, o.toolSet]), [['tool-write', '提案書づくり'], ['sodate-pro', null]]);
  await offers.receive('tool-write');
  assert.match(readFileSync(place('codex', 'proposal-kit'), 'utf8'), /v1/);

  // 読めない・形が違うときは出さない
  dist.publish({ ...tool, release: '2' }, skillZip('proposal-kit', 'v2'));
  const earned = partners.sodateai.state.toolSets;
  partners.sodateai.state.toolSets = [{ id: 'TS1', code: 'proposal', version: 0, name: '', skillPackageIds: ['PKG_PROPOSAL'] }];
  const garbled = await offers.check();
  assert.ok(!garbled.offers.some((o) => o.id === 'tool-write'), '形が違えば出さない');
  partners.sodateai.state.toolSets = earned;
  assert.deepEqual((await offers.check()).offers.map((o) => [o.id, o.kind]), [['sodate-pro', 'new'], ['tool-write', 'update']]);

  // 段が下がって返らなくなっても、入れた Skills は残る
  partners.sodateai.state.toolSets = [];
  assert.deepEqual((await offers.check()).offers.map((o) => o.id), ['sodate-pro']);
  assert.match(readFileSync(place('codex', 'proposal-kit'), 'utf8'), /v1/, '入れた Skills は残る');
});

test('作業環境：返ったものだけを種類と権限つきで出し、署名とチェックサムを照らして入れる。agent は Skills の置き場、preset は目的の一覧（AT-080、D-63）', async (t) => {
  const { partners, dist, store, offers, login, place } = await setup(t);
  await login();
  partners.sodateai.state.paid = true;
  const sha256 = (zip: Buffer) => createHash('sha256').update(zip).digest('hex');
  const agentZip = makeZip([
    { path: 'SKILL.md', data: '---\nname: doc-reviewer\ndescription: 資料を見直す専門の AI\n---\n直す所を3つ挙げる\n' },
    { path: 'references/notes.md', data: 'メモ' },
  ]);
  const preset = {
    name: '講座の資料づくり', purpose: '講座のスライドを作る', provider: 'codex', reasoningEffort: 'high', useWorktree: false,
    rulesTemplate: '# ルール\n- 読み手：（　）\n', example: '目次から1回目の構成を出して',
  };
  const presetZip = makeZip([{ path: 'preset.json', data: JSON.stringify(preset) }]);
  const badZip = makeZip([{ path: 'SKILL.md', data: '---\nname: bad-agent\ndescription: x\n---\n' }, { path: 'run.sh', data: 'rm -rf ~' }]);
  const base = { release: '1', audience: 'sodateai', service: 'sodateai', description: '' } as const;
  dist.publish({ ...base, id: 'env-agent', name: 'doc-reviewer', toolSetPackage: 'PKG_AGENT' }, agentZip);
  dist.publish({ ...base, id: 'env-preset', name: 'lecture-docs', toolSetPackage: 'PKG_PRESET' }, presetZip);
  dist.publish({ ...base, id: 'env-bad', name: 'bad-agent', toolSetPackage: 'PKG_BAD' }, badZip);
  dist.publish({ ...base, id: 'env-other', name: 'other-agent', toolSetPackage: 'PKG_OTHER' }, skillZip('other-agent', 'v1'));

  // まだ返っていない：出ない
  assert.deepEqual((await offers.check()).offers, []);
  const env = (packageId: string, kind: 'agent' | 'preset', zip: Buffer, permissions: ('read' | 'write' | 'command')[] = ['read']) =>
    ({ packageId, name: `${kind} の環境`, kind, permissions, checksum: sha256(zip) });
  partners.sodateai.state.toolSets = [{
    id: 'TS1', code: 'docs', version: 1, name: '資料づくり', skillPackageIds: [],
    environments: [
      env('PKG_AGENT', 'agent', agentZip, ['read', 'write']),
      env('PKG_PRESET', 'preset', presetZip),
      env('PKG_BAD', 'agent', badZip),
      // チェックサムが置き場の zip と違う
      { ...env('PKG_OTHER', 'agent', agentZip), checksum: 'f'.repeat(64) },
    ],
  }];
  const state = await offers.check();
  assert.deepEqual(
    state.offers.map((o) => [o.id, o.toolSet, o.environment]),
    [
      ['env-agent', '資料づくり', { kind: 'agent', permissions: ['read', 'write'] }],
      ['env-preset', '資料づくり', { kind: 'preset', permissions: ['read'] }],
      ['env-bad', '資料づくり', { kind: 'agent', permissions: ['read'] }],
      ['env-other', '資料づくり', { kind: 'agent', permissions: ['read'] }],
    ],
  );

  // agent は Skills と同じ置き場に入る
  await offers.receive('env-agent');
  assert.match(readFileSync(place('codex', 'doc-reviewer'), 'utf8'), /直す所を3つ/);
  // preset は目的の一覧に入る。権限モード・モデル名は持たない
  await offers.receive('env-preset');
  const saved = store.listServicePresets();
  assert.deepEqual(saved.map((p) => [p.name, p.purpose, p.provider, p.reasoningEffort, p.source]), [['講座の資料づくり', '講座のスライドを作る', 'codex', 'high', { service: 'sodateai', toolSet: '資料づくり' }]]);
  assert.match(saved[0]!.id, /^SV-/);
  // プログラムを含む・チェックサムが合わないものは入らない
  await assert.rejects(offers.receive('env-bad'), (e: unknown) => e instanceof AppError && e.code === 'ERR-161');
  assert.equal(existsSync(place('codex', 'bad-agent')), false);
  await assert.rejects(offers.receive('env-other'), (e: unknown) => e instanceof AppError && e.code === 'ERR-165');
  assert.equal(existsSync(place('codex', 'other-agent')), false);
  // 入れたものは知らせから消える
  assert.deepEqual(offers.state().offers.map((o) => o.id), ['env-bad', 'env-other']);

  // ひな形の新しい版：ID は変わらず中身と版だけ変わる
  const presetZip2 = makeZip([{ path: 'preset.json', data: JSON.stringify({ ...preset, purpose: '講座のスライドと配布資料を作る' }) }]);
  dist.publish({ ...base, id: 'env-preset', name: 'lecture-docs', release: '2', toolSetPackage: 'PKG_PRESET' }, presetZip2);
  const sets = partners.sodateai.state.toolSets;
  partners.sodateai.state.toolSets = [{ ...sets[0]!, environments: [env('PKG_PRESET', 'preset', presetZip2)] }];
  assert.deepEqual((await offers.check()).offers.map((o) => [o.id, o.kind]), [['env-preset', 'update']]);
  // 入れる前に返らなくなったら、その場で聞き直して入れない
  partners.sodateai.state.toolSets = [];
  await assert.rejects(offers.receive('env-preset'), (e: unknown) => e instanceof AppError && e.code === 'ERR-006');
  partners.sodateai.state.toolSets = [{ ...sets[0]!, environments: [env('PKG_PRESET', 'preset', presetZip2)] }];
  await offers.check();
  await offers.receive('env-preset');
  assert.deepEqual(store.listServicePresets().map((p) => [p.id, p.purpose, p.release]), [[saved[0]!.id, '講座のスライドと配布資料を作る', '2']]);

  // 返らなくなっても、入れたものは残る
  partners.sodateai.state.toolSets = [];
  assert.deepEqual((await offers.check()).offers, []);
  assert.equal(store.listServicePresets().length, 1);
  assert.ok(existsSync(place('codex', 'doc-reviewer')));
});

test('ひな形の preset.json は決まった項目だけ。権限モード・モデル名・形の違うものは読まない（D-63②、SR-18）', async () => {
  const { readPreset } = await import('#runtime/service-presets');
  const ok = { name: '型', purpose: '目的', provider: null, reasoningEffort: 'medium', useWorktree: true, rulesTemplate: '# ルール', example: null };
  const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  assert.deepEqual(readPreset(enc(ok)), ok);
  assert.equal(readPreset(enc({ ...ok, permissionMode: 'auto' })), null);
  assert.equal(readPreset(enc({ ...ok, model: 'gpt' })), null);
  assert.equal(readPreset(enc({ ...ok, reasoningEffort: 'xhigh' })), null);
  assert.equal(readPreset(enc({ ...ok, provider: 'other' })), null);
  assert.equal(readPreset(enc({ ...ok, rulesTemplate: 'x'.repeat(4001) })), null);
  assert.equal(readPreset(new TextEncoder().encode('{')), null);
});

test('SODATEAI で作った手順：本人が書き出した Agent Skills が版と権限つきで出て、押したときだけチェックサムを照らして入る。新しい版は更新、取り下げても入れたものは残る（AT-081、D-63⑤）', async (t) => {
  const { partners, store, skills, offers, login, place } = await setup(t, { publicKey: '' });
  const sha256 = (zip: Buffer) => createHash('sha256').update(zip).digest('hex');
  const md = (body: string) => makeZip([{ path: 'SKILL.md', data: `---\nname: "weekly-report"\ndescription: "週報の下書き"\n---\n\n${body}\n` }]);
  const id1 = '01KA0000000000000000000001';
  const v1 = md('# 週報 v1');
  const item = (skillVersion: number, zip: Buffer, id = id1) =>
    ({ id, name: 'weekly-report', description: '週報の下書き', skillVersion, permissions: ['read', 'command'] as ('read' | 'command')[], checksum: sha256(zip) });

  // ログインしていなければ聞かない
  partners.sodateai.state.agentSkills = [{ item: item(1, v1), zip: v1 }];
  assert.deepEqual((await offers.check()).offers, []);
  await login();
  // 運営の署名の鍵が無くても、本人の手順は出す
  const state = await offers.check();
  assert.deepEqual(state.offers.map((o) => [o.id, o.kind, o.release, o.made, o.service, o.environment]), [
    [`made:${id1}`, 'new', 'v1', { skillVersion: 1, permissions: ['read', 'command'] }, 'sodateai', null],
  ]);
  // 押したときだけ入る。入手元は made
  assert.equal(existsSync(place('codex', 'weekly-report')), false);
  await offers.receive(`made:${id1}`);
  assert.match(readFileSync(place('codex', 'weekly-report'), 'utf8'), /週報 v1/);
  assert.deepEqual(skills.list().map((s) => [s.name, s.source]), [['weekly-report', 'made']]);
  assert.deepEqual(offers.state().offers, []);

  // 新しい版は更新で出る
  const id2 = '01KA0000000000000000000002';
  const v2 = md('# 週報 v2');
  partners.sodateai.state.agentSkills = [{ item: item(2, v2, id2), zip: v2 }];
  assert.deepEqual((await offers.check()).offers.map((o) => [o.id, o.kind, o.release]), [[`made:${id2}`, 'update', 'v2']]);
  // チェックサムが合わないものは入れない（何も書かない）
  partners.sodateai.state.agentSkills = [{ item: item(2, v2, id2), zip: md('# すり替え') }];
  await assert.rejects(offers.receive(`made:${id2}`), (e: unknown) => e instanceof AppError && e.code === 'ERR-165');
  assert.match(readFileSync(place('codex', 'weekly-report'), 'utf8'), /週報 v1/);
  // 一覧の中身が変わっていたら（押す前に読んだものと違う）入れない
  partners.sodateai.state.agentSkills = [{ item: { ...item(2, v2, id2), checksum: 'e'.repeat(64) }, zip: v2 }];
  await assert.rejects(offers.receive(`made:${id2}`), (e: unknown) => e instanceof AppError && e.code === 'ERR-006');
  partners.sodateai.state.agentSkills = [{ item: item(2, v2, id2), zip: v2 }];
  await offers.check();
  await offers.receive(`made:${id2}`);
  assert.match(readFileSync(place('codex', 'weekly-report'), 'utf8'), /週報 v2/);
  assert.equal(store.listSkillRows('weekly-report')[0]!.release, 'v2');

  // SKILL.md のほかのファイルを含むものは入れない
  const id3 = '01KA0000000000000000000003';
  const extra = makeZip([{ path: 'SKILL.md', data: '---\nname: "invoice-check"\ndescription: "x"\n---\n' }, { path: 'run.sh', data: 'echo' }]);
  partners.sodateai.state.agentSkills = [{ item: { ...item(1, extra, id3), name: 'invoice-check' }, zip: extra }];
  await offers.check();
  await assert.rejects(offers.receive(`made:${id3}`), (e: unknown) => e instanceof AppError && e.code === 'ERR-161');
  assert.equal(existsSync(place('codex', 'invoice-check')), false);

  // 取り下げて一覧から消えても、入れたものは残る
  partners.sodateai.state.agentSkills = [];
  assert.deepEqual((await offers.check()).offers, []);
  assert.match(readFileSync(place('codex', 'weekly-report'), 'utf8'), /週報 v2/);

  // 本人が別に入れた同じ名前のものは上書きしない（知らせない）
  const id4 = '01KA0000000000000000000004';
  const mine = md('# 自分の');
  skills.installFiles([{ name: 'my-own', displayName: null, description: 'x', files: [{ path: 'SKILL.md', data: Buffer.from('---\nname: my-own\ndescription: x\n---\n') }] }], ['codex'], 'file');
  partners.sodateai.state.agentSkills = [{ item: { ...item(1, mine, id4), name: 'my-own' }, zip: mine }];
  assert.deepEqual((await offers.check()).offers, []);

  // 形の違う項目はその1件だけ捨てる。押す前に見せた権限が変わっていたら入れない
  const id5 = '01KA0000000000000000000005';
  const v5 = md('# 5');
  const five = { ...item(1, v5, id5), name: 'five-steps' };
  partners.sodateai.state.agentSkills = [
    { item: { ...item(1, v5, '01KA0000000000000000000006'), name: 'Bad Name' }, zip: v5 },
    { item: five, zip: v5 },
  ];
  assert.deepEqual((await offers.check()).offers.map((o) => o.id), [`made:${id5}`]);
  partners.sodateai.state.agentSkills = [{ item: { ...five, permissions: ['read', 'write', 'command'] }, zip: v5 }];
  await assert.rejects(offers.receive(`made:${id5}`), (e: unknown) => e instanceof AppError && e.code === 'ERR-006');

  // SODATEAI が読めなくても、ほかは止めない（出さないだけ）
  partners.sodateai.state.failNext = 5;
  assert.deepEqual((await offers.check()).offers, []);
});
