/**
 * 本物どうしの試験（tests/real）の共通部品。REIT_SODATEAI の手元の RE:IT アカウント（127.0.0.1:8788）を動かし、
 * メールの代わり・ログイン・確認コードの「つなぐ」を本物の画面で行う。
 * 手元のサーバは外に出ないので、プロキシの環境変数を外して動かす（wrangler はプロキシの環境変数を拾う）。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright-core';

export const SODATEAI_DIR = process.env.REIT_SODATEAI_DIR;
export const ACCOUNT = 'http://127.0.0.1:8788';
/** SODATEAI の画面と API（手元の開発サーバ） */
export const API = 'http://127.0.0.1:8787';
/** 配布の置き場（手元では何も動かさない。ログインの鍵の宛先として登録するだけ） */
export const DIST = 'http://127.0.0.1:8791';
export const CHROMIUM = process.env.SHISHOAI_CHROMIUM ?? '/opt/pw-browsers/chromium';

export const b64url = (bytes: Buffer) => bytes.toString('base64url');
export const sql = (text: string) => `'${text.replaceAll("'", "''")}'`;
export const local: NodeJS.ProcessEnv = Object.fromEntries(Object.entries({ ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }).filter(([name]) => !/^(https?|all|no)_proxy$/i.test(name)));
export const wranglerJs = () => join(SODATEAI_DIR!, 'node_modules/wrangler/bin/wrangler.js');

/** SODATEAI の手元の D1 に SQL を当てる（wrangler d1 execute --local）。SELECT の行を返す */
export function d1(service: 'account' | 'api', db: 'account' | 'sodateai', command: string): Record<string, unknown>[] {
  return d1At(SODATEAI_DIR!, ['--config', `services/${service}/wrangler.jsonc`], db, command);
}

/** 手元の D1 に SQL を当てる。cwd と wrangler の設定（--config など）を指す */
export function d1At(cwd: string, config: readonly string[], db: string, command: string): Record<string, unknown>[] {
  const out = execFileSync(process.execPath, [wranglerJs(), 'd1', 'execute', db, '--local', '--yes', '--json', '--command', command, ...config], {
    cwd,
    env: local,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(out) as { results: Record<string, unknown>[] }[];
  return parsed.flatMap((r) => r.results);
}

/** wrangler dev を起動し、答えるまで待つ。args は wrangler の dev 以降の引数 */
export async function serveWrangler(t: TestContext, name: string, port: number, cwd: string, args: readonly string[], log: string[]): Promise<void> {
  // 前から動いているサーバ（--var の無いもの）に当てないよう、ポートが空いていることを先に確かめる
  const busy = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' }).then(() => true, () => false);
  assert.equal(busy, false, `127.0.0.1:${port} がもう使われています（${name} を止めてください）`);
  const child: ChildProcess = spawn(process.execPath, [wranglerJs(), 'dev', ...args, '--ip', '127.0.0.1', '--port', String(port), '--show-interactive-dev-session=false'], { cwd, env: local, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout?.on('data', (b: Buffer) => log.push(`[${name}] ${b}`));
  child.stderr?.on('data', (b: Buffer) => log.push(`[${name}!] ${b}`));
  const stop = () => {
    if (child.exitCode !== null) return;
    // Windows にはプロセスの組が無いので、この試験が起動した子とその下だけを、番号で指して止める
    if (process.platform === 'win32') return void spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {
      /* もう止まっている */
    }
  };
  // 試験が途中で止められても、子のプロセスの組を残さない
  process.once('exit', stop);
  t.after(async () => {
    stop();
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once('exit', resolve));
  });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    const up = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' }).then(() => true, () => false);
    if (up) return;
    await delay(500);
  }
  assert.fail(`${name} が起動しませんでした\n${log.slice(-20).join('')}`);
}

/** SODATEAI のリポジトリの wrangler dev（RE:IT アカウント・SODATEAI の API） */
export function serve(t: TestContext, service: 'account' | 'api', port: number, vars: Record<string, string>, log: string[]): Promise<void> {
  const args = ['--config', `services/${service}/wrangler.jsonc`];
  for (const [name, value] of Object.entries(vars)) args.push('--var', `${name}:${value}`);
  return serveWrangler(t, `dev:${service}`, port, SODATEAI_DIR!, args, log);
}

/** メールの代わり（届いたものを覚えるだけ） */
export async function mailbox(t: TestContext): Promise<{ origin: string; mails: string[] }> {
  const mails: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    mails.push(body);
    res.setHeader('Content-Type', 'application/json').end('{"id":"real"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, mails };
}

/** /login に来たら、メールのリンクの鍵を置いて /verify から本物の画面を通る（Turnstile だけを飛ばす） */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.waitForURL(/\/login\?/);
  const params = new URL(page.url()).searchParams;
  params.delete('error');
  const token = b64url(randomBytes(32));
  const stored = b64url(createHash('sha256').update(token).digest());
  const now = new Date();
  d1('account', 'account', `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (${sql(b64url(randomBytes(12)))}, ${sql(`magic-link:${stored}`)}, ${sql(JSON.stringify({ type: 'magic-link', email }))}, ${sql(new Date(now.getTime() + 600_000).toISOString())}, ${sql(now.toISOString())}, ${sql(now.toISOString())});`);
  await page.goto(`${ACCOUNT}/verify?token=${token}&${params}`);
  await page.getByRole('button', { name: 'ログインする' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/verify'));
  if (new URL(page.url()).pathname === '/terms') {
    await page.getByLabel('読んで、同意します').check();
    await page.getByRole('button', { name: '同意して進む' }).click();
  }
  // はじめてのアプリには、入ってよいかを本人に聞く
  await page.waitForURL((url) => url.pathname !== '/terms');
  if (new URL(page.url()).pathname === '/allow') await page.getByRole('button', { name: /に入る$/ }).click();
}

/** 確認コードの画面で「つなぐ」を押す。出ていた端末・AI・許すことを返す */
export async function approve(page: Page, url: string): Promise<string> {
  await page.goto(url);
  const shown = await page.locator('dl').innerText();
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click();
  await page.getByRole('heading', { name: 'つなぎました' }).waitFor();
  return shown;
}

export const until = async (what: string, check: () => Promise<boolean>, tries = 200) => {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail(`${what} になりませんでした`);
};

/** RE:IT アカウントの鍵の宛先を 127.0.0.1 に合わせる（SHISHOAI は http なら 127.0.0.1 だけを受ける）。配布の置き場も宛先に足す */
export function aimAtLoopback(t: TestContext): void {
  t.after(restore);
  // 子の行が宛先を指しているので、宛先を書き換えずに 127.0.0.1 の宛先を足す
  const copy = (from: string) => `(SELECT allowedScopes FROM oauthResource WHERE identifier = ${sql(from)})`;
  const resources: [id: string, identifier: string, name: string, scopes: string, clients: string[]][] = [
    ['at078-account', ACCOUNT, 'RE:IT アカウント', copy('http://localhost:8788'), ['shishoai-desktop']],
    ['at078-api', API, 'SODATEAI', copy('http://localhost:8787'), ['sodateai', 'sodateai-ai']],
    ['at078-dist', DIST, '配布の置き場', sql('["openid","offline_access"]'), ['shishoai-desktop']],
  ];
  d1('account', 'account', [
    ...resources.flatMap(([id, identifier, name, scopes, clients]) => [
      `INSERT INTO oauthResource (id, identifier, name, allowedScopes) VALUES (${sql(id)}, ${sql(identifier)}, ${sql(name)}, ${scopes}) ON CONFLICT DO NOTHING;`,
      ...clients.map((client) => `INSERT INTO oauthClientResource (id, clientId, resourceId, createdAt) SELECT ${sql(`${id}-${client}`)}, ${sql(client)}, ${sql(identifier)}, '2026-12-13' WHERE NOT EXISTS (SELECT 1 FROM oauthClientResource WHERE clientId = ${sql(client)} AND resourceId = ${sql(identifier)});`),
    ]),
    `UPDATE oauthClient SET metadata = replace(metadata, 'http://localhost:8787', ${sql(API)}) WHERE clientId IN ('sodateai', 'sodateai-ai');`,
  ].join('\n'));
}

/** 書き換えた行を戻す（npm run dev:api の localhost のままで使えるように） */
function restore(): void {
  d1('account', 'account', `UPDATE oauthClient SET metadata = replace(metadata, ${sql(API)}, 'http://localhost:8787') WHERE clientId IN ('sodateai', 'sodateai-ai');`);
}
