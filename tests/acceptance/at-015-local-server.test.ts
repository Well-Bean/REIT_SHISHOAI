import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { APP_ORIGIN } from '#contracts/methods';
import { ulid } from '#core/ulid';
import { Harness } from '../support/harness.ts';

const rejected = async (socket: ReturnType<Harness['socket']>) => {
  const [error] = (await once(socket, 'error')) as [Error];
  assert.match(error.message, /403/);
};

test('AT-015 ほかのサイト・Origin なし・別の Host からは、つなぐ前に断る', async (t) => {
  const h = await Harness.start(t);
  await rejected(h.socket({ origin: 'https://evil.example' }));
  await rejected(h.socket());
  await rejected(h.socket({ origin: APP_ORIGIN, headers: { Host: `evil.example:${h.runtime.port}` } }));
});

async function firstReply(h: Harness, message: object) {
  const socket = h.socket({ origin: APP_ORIGIN });
  await once(socket, 'open');
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ jsonrpc: '2.0', id: ulid(), ...message }));
  const [data] = await once(socket, 'message');
  await closed;
  return JSON.parse(String(data)).error.data;
}

test('AT-015 秘密が無い・違う接続は使えず、切られる', async (t) => {
  const h = await Harness.start(t);
  assert.equal((await firstReply(h, { method: 'project.list' })).code, 'ERR-004');
  assert.equal((await firstReply(h, { method: 'auth.hello', params: { client: 'app' } })).code, 'ERR-001');
  const wrong = { secret: 'x'.repeat(43), client: 'app' };
  assert.equal((await firstReply(h, { method: 'auth.hello', params: wrong })).code, 'ERR-004');
  const mobile = { secret: h.secret, client: 'mobile' };
  assert.equal((await firstReply(h, { method: 'auth.hello', params: mobile })).code, 'ERR-005');
  assert.ok(!h.logs.join('\n').includes(h.secret), '秘密をログに残さない');
});
