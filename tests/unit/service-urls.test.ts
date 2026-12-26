/** 会話のリンク（FR-16、AT-098、D-70③）。開けるのは、出しているサービスの決めたオリジンだけ */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serviceUrls, type ServiceLink } from '../../apps/ui/src/service-urls.ts';
import { linkServices } from '../../apps/ui/src/app-store.ts';

const S: ServiceLink = { service: 'sodateai', name: 'SODATEAI', origin: 'https://sodateai.reit-platform.com' };
const T: ServiceLink = { service: 'tsugimo', name: 'TSUGIMO', origin: 'https://tsugimo.reit-platform.com' };
const urls = (text: string, services = [S, T]) => serviceUrls(text, services).map((x) => x.url);

test('サービスのリンクだけを取り出す。Markdown・文の終わり・日本語が続いても、URL だけになる', () => {
  assert.deepEqual(urls('次は https://sodateai.reit-platform.com/quests/01?from=a#b を見てください'), ['https://sodateai.reit-platform.com/quests/01?from=a#b']);
  assert.deepEqual(urls('[課題](https://sodateai.reit-platform.com/quests/01)、（https://tsugimo.reit-platform.com/jobs/2）。'), ['https://sodateai.reit-platform.com/quests/01', 'https://tsugimo.reit-platform.com/jobs/2']);
  assert.deepEqual(urls('**https://sodateai.reit-platform.com/a**. https://sodateai.reit-platform.com/bを開く'), ['https://sodateai.reit-platform.com/a', 'https://sodateai.reit-platform.com/b']);
  assert.deepEqual(urls('https://sodateai.reit-platform.com/a https://sodateai.reit-platform.com/a'), ['https://sodateai.reit-platform.com/a'], '同じものは1つ');
  assert.equal(urls([1, 2, 3, 4, 5].map((n) => `https://sodateai.reit-platform.com/${n}`).join(' ')).length, 3);
});

test('似せたアドレス・http・ユーザー名つき・ポート違い・ほかの場所・閉じたサービスは出さない', () => {
  for (const bad of [
    'https://sodateai.reit-platform.com.evil.example/quests', 'https://evil.example/https://sodateai.reit-platform.com/x', 'http://sodateai.reit-platform.com/quests',
    'https://sodateai.reit-platform.com@evil.example/', 'https://user:pass@sodateai.reit-platform.com/', 'https://sodateai.reit-platform.com:8443/',
    'https://sub.sodateai.reit-platform.com/', 'https://reit-platform.com/', 'https://ѕodateai.reit-platform.com/', 'javascript:alert(1)', 'shishoai://sodateai/callback', 'https://',
  ]) assert.deepEqual(urls(bad), [], bad);
  assert.deepEqual(urls('https://tsugimo.reit-platform.com/jobs/2', [S]), []);
  assert.deepEqual(urls('https://sodateai.reit-platform.com/', []), []);
});

test('開けるサービスは、運営が開けていて、本人が出しているものだけ', () => {
  const launch = { phase1b: true, services: ['sodateai', 'tsugimo'] as const, origins: { sodateai: S.origin, tsugimo: T.origin }, phase2: false, entry: 'unknown' as const };
  const settings = (modes: string[]) => ({ usage: { modes } }) as never;
  assert.deepEqual(linkServices({ launch, settings: settings(['shishoai', 'sodateai']) }), [S]);
  assert.deepEqual(linkServices({ launch, settings: settings(['shishoai']) }), []);
  assert.deepEqual(linkServices({ launch: { ...launch, services: ['tsugimo'], origins: { tsugimo: T.origin } }, settings: settings(['shishoai', 'sodateai', 'tsugimo']) }), [T]);
});
