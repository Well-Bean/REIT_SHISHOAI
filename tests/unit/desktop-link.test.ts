/**
 * デスクトップ連携の約束（要件 3.1.5.1、D-51）：SODATEAI・TSUGIMO の両方が同じ試験を通る。
 * サービスを足したら、ここは何も変えずにそのサービスも試される。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENTRY_SOURCES, SERVICE_DEFINITIONS, SERVICE_IDS, ServiceRegistry } from '#contracts/desktop-link';
import { TODAY_KINDS } from '#contracts/dto';
import { FakePartner } from '../support/fake-partner.ts';

test('サービスの定義：オリジン・戻り先・流入元がそろい、サービスどうしで重ならない', () => {
  const registry = new ServiceRegistry();
  const seen = { origin: new Set<string>(), callback: new Set<string>(), source: new Set<string>() };
  for (const id of SERVICE_IDS) {
    const def = registry.get(id);
    assert.equal(def.id, id);
    assert.equal(new URL(def.origin).protocol, 'https:');
    assert.equal(new URL(def.origin).origin, def.origin);
    assert.equal(def.callback, `shishoai://${id}/callback`);
    assert.equal(def.source, `desktop-${id}`);
    assert.ok(ENTRY_SOURCES.includes(def.source));
    assert.ok((TODAY_KINDS as readonly string[]).includes(id), '今日のカードの種類（CD-021）にもある');
    for (const key of ['origin', 'callback', 'source'] as const) {
      assert.equal(seen[key].has(def[key]), false, `${key} が重なる`);
      seen[key].add(def[key]);
    }
  }
  // TSUGIMO は仮置き（OQ-48）。SODATEAI は用意済み
  assert.equal(SERVICE_DEFINITIONS.sodateai.settled, true);
  assert.equal(SERVICE_DEFINITIONS.tsugimo.settled, false);
});

for (const id of SERVICE_IDS) {
  const other = SERVICE_IDS.find((x) => x !== id)!;

  test(`${id}：作業空間で開いてよい URL は、そのサービスのオリジンだけ（約束5・6）`, () => {
    const registry = new ServiceRegistry();
    const { origin } = registry.get(id);
    const host = new URL(origin).host;
    assert.equal(registry.ofUrl(`${origin}/`)?.id, id);
    assert.equal(registry.ofUrl(`${origin}/quests/1?x=1#a`)?.id, id);
    for (const bad of [
      `http://${host}/`,
      `https://${host}.evil.example/`,
      `https://evil.example/${host}`,
      `https://user:pass@${host}/`,
      `https://${host}:8443/`,
      `javascript:location='${origin}'`,
      'https://example.com/',
      'not a url',
    ]) {
      assert.equal(registry.ofUrl(bad), undefined, bad);
    }
    // もう一方のサービスの URL は、もう一方のサービスとして出る（取り違えない）
    assert.equal(registry.ofUrl(`${registry.get(other).origin}/x`)?.id, other);
  });

  test(`${id}：画面のログインの戻り先は shishoai://${id}/callback だけ（約束1）`, () => {
    const registry = new ServiceRegistry();
    const hit = registry.ofCallback(`shishoai://${id}/callback?code=abc&state=xyz`);
    assert.equal(hit?.service.id, id);
    assert.equal(hit?.params.get('code'), 'abc');
    for (const bad of [
      `shishoai://${id}/other?code=abc`,
      `shishoai://${id}.evil/callback`,
      `shishoai://unknown/callback`,
      `shishoai://u:p@${id}/callback`,
      `shishoai://${id}:1/callback`,
      `https://${id}/callback`,
      'shishoai:callback',
    ]) {
      assert.equal(registry.ofCallback(bad), undefined, bad);
    }
    assert.equal(registry.ofCallback(`shishoai://${other}/callback`)?.service.id, other);
  });

  test(`${id}：今日の要約は約束の形だけを受け、ほかのオリジンへのリンクは捨てる（約束3・6）`, () => {
    const registry = new ServiceRegistry();
    const { origin } = registry.get(id);
    const ok = registry.parseToday(id, {
      count: 3,
      items: [
        { title: '講座の募集', dueOn: '2026-12-20', url: `${origin}/a`, extra: '捨てる' },
        { title: '外へのリンク', url: 'https://evil.example/a' },
        { title: 'もう一方のサービス', url: `${registry.get(other).origin}/a` },
      ],
    });
    assert.deepEqual(ok, { ok: true, value: { count: 3, items: [{ title: '講座の募集', dueOn: '2026-12-20', url: `${origin}/a` }] } });
    for (const bad of [{}, { count: -1, items: [] }, { count: 1, items: [{ title: '', url: `${origin}/a` }] }, { count: 1, items: [{ title: 'x', dueOn: '12/20', url: `${origin}/a` }] }]) {
      assert.equal(registry.parseToday(id, bad).ok, false, JSON.stringify(bad));
    }
  });

  test(`${id}：利用状態は、有料契約の項目の名前の差を除いて同じ形（SODATEAI API-DSK-04）で読む（約束2、AT-078）`, () => {
    const registry = new ServiceRegistry();
    const { paidField } = registry.get(id);
    // plan の無い応答は契約を確かめられない（unknown）。有料にも無料にも決め打ちしない（H-R03）
    assert.deepEqual(registry.parseStatus(id, { status: { [paidField]: true, trial: { questsLeft: null, hasResult: false } } }), { ok: true, value: { service: id, paid: true, trial: { hasResult: false }, contract: 'unknown' } });
    assert.deepEqual(registry.parseStatus(id, { status: { [paidField]: false, started: true, plan: 'free', trial: { questsLeft: 1, hasResult: false } } }), {
      ok: true,
      value: { service: id, paid: false, started: true, trial: { questsLeft: 1, hasResult: false }, contract: 'free' },
    });
    // 共通の名前 status.paid を先に読む（連携契約 v0.5 約束2）。前の版の名前と食い違えば status.paid が正
    if (paidField !== 'paid') {
      const both = registry.parseStatus(id, { status: { paid: false, [paidField]: true, started: true, plan: 'free' } });
      assert.ok(both.ok && both.value.paid === false && both.value.contract === 'free');
      const old = registry.parseStatus(id, { status: { [paidField]: false, started: true, plan: 'free' } });
      assert.ok(old.ok && old.value.paid === false, '前の版の名前だけでも読める');
    }
    assert.deepEqual(registry.parseStatus(id, { status: { started: true, plan: 'free' } }), { ok: false, issues: [{ field: 'status.paid', code: 'ERR-001' }] });
    assert.equal(registry.parseStatus(id, {}).ok, false);
    assert.equal(registry.parseStatus(id, { status: { [paidField]: 'yes' } }).ok, false);
    // 包みの無い古い形は受けない（本物の SODATEAI は status で包む）
    assert.equal(registry.parseStatus(id, { [paidField]: true }).ok, false);
  });

  test(`${id}：偽のサービスが約束どおりに応え、鍵の無い要求は断る（D-51⑦）`, async (t) => {
    const fake = await FakePartner.start(t, id, { paid: true, today: [{ title: '今日の仕事', dueOn: '2026-12-11', path: '/work/1' }] });
    const registry = new ServiceRegistry({ [id]: fake.origin });
    const auth = { headers: { authorization: `Bearer ${fake.state.token}` } };

    const status = registry.parseStatus(id, await (await fetch(registry.endpoint(id, 'status'), auth)).json());
    assert.deepEqual(status, { ok: true, value: { service: id, paid: true, contract: 'paid' } });

    const today = registry.parseToday(id, await (await fetch(registry.endpoint(id, 'today'), auth)).json());
    assert.deepEqual(today, { ok: true, value: { count: 1, items: [{ title: '今日の仕事', dueOn: '2026-12-11', url: `${fake.origin}/work/1` }] } });

    assert.equal((await fetch(registry.endpoint(id, 'today'))).status, 401);
    fake.state.failNext = 1;
    assert.equal((await fetch(registry.endpoint(id, 'status'), auth)).status, 503);
    assert.deepEqual(fake.requests.map((r) => r.authorized), [true, true, false, true]);
  });
}

test('宛先を替えられるのは https か 127.0.0.1 の http だけ（開発と試験のとき）', () => {
  assert.equal(new ServiceRegistry({ tsugimo: 'http://127.0.0.1:8787' }).get('tsugimo').origin, 'http://127.0.0.1:8787');
  assert.equal(new ServiceRegistry({ tsugimo: 'https://tsugimo.example' }).get('tsugimo').origin, 'https://tsugimo.example');
  // 替えていないサービスはそのまま
  assert.equal(new ServiceRegistry({ tsugimo: 'http://127.0.0.1:8787' }).get('sodateai').origin, SERVICE_DEFINITIONS.sodateai.origin);
  for (const bad of ['http://tsugimo.example', 'http://localhost:8787', 'https://u:p@tsugimo.example', 'https://tsugimo.example/path', 'file:///x']) {
    assert.throws(() => new ServiceRegistry({ tsugimo: bad }), bad);
  }
});

for (const id of SERVICE_IDS) {
  const other = SERVICE_IDS.find((x) => x !== id)!;
  test(`${id}：画面が移ろうとした先の扱い（約束5・6、FR-16・FR-20）`, () => {
    const registry = new ServiceRegistry();
    const origin = registry.get(id).origin;
    assert.deepEqual(registry.navigation(id, `${origin}/quests`), { kind: 'stay', service: id });
    assert.deepEqual(registry.navigation(id, `${registry.get(other).origin}/a`), { kind: 'switch', service: other });
    assert.deepEqual(registry.navigation(id, 'https://checkout.stripe.com/c/pay/x'), { kind: 'browser' });
    for (const bad of [`http://${new URL(origin).host}/`, 'file:///etc/passwd', 'javascript:alert(1)', 'https://u:p@example.com/', 'shishoai://x/callback', '']) {
      assert.deepEqual(registry.navigation(id, bad), { kind: 'block' }, bad);
    }
  });

  test(`${id}：ログインの戻りは、そのサービスの画面に code と state だけを付けて渡す（約束1）`, () => {
    const registry = new ServiceRegistry();
    const def = registry.get(id);
    assert.deepEqual(registry.callbackTarget(`shishoai://${id}/callback?code=c1&state=s1&evil=1`), {
      service: id,
      url: `${def.origin}${def.paths.callbackPage}?code=c1&state=s1`,
    });
    assert.deepEqual(registry.callbackTarget(`shishoai://${id}/callback?error=access_denied&state=s1`)?.url, `${def.origin}${def.paths.callbackPage}?state=s1&error=access_denied`);
    assert.equal(registry.callbackTarget(`shishoai://${id}/callback?code=c1`), undefined, 'state の無い戻りは渡さない');
    assert.equal(registry.callbackTarget(`shishoai://${id}/other?code=c1&state=s1`), undefined);
  });
}
