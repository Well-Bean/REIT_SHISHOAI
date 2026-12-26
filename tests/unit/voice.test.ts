/** ししょーの一言（FR-55・AIR-10・AT-063 のうち、文言の組と出し分け） */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setMessages } from '#ui-kit/messages';
import messages from '../../resources/messages/ja.json' with { type: 'json' };
import { VOICE_SCENES, voiceLine, type VoiceScene } from '../../apps/ui/src/voice.ts';

setMessages(messages);
const shisho = (voiceLevel: 'strong' | 'soft' | 'off', scene: VoiceScene, seed = 0) => voiceLine({ characterId: 'shisho', voiceLevel }, scene, seed, { 残り: 2 });

test('しっかりはすべての場面、控えめは今日の段取りと判子だけ、オフは出さない', () => {
  for (const scene of VOICE_SCENES) {
    assert.ok(shisho('strong', scene), scene);
    assert.equal(shisho('off', scene), null, scene);
  }
  assert.ok(shisho('soft', 'today'));
  assert.ok(shisho('soft', 'stamp'));
  assert.ok(shisho('soft', 'done'));
  assert.ok(shisho('soft', 'today.failed'));
  assert.equal(shisho('soft', 'next'), null);
  // プロジェクトを作るとき・比べるときは、しっかりのときだけ
  assert.equal(shisho('soft', 'project'), null);
  assert.equal(shisho('soft', 'compare'), null);
});

test('通常版は一言を出さない', () => {
  for (const scene of VOICE_SCENES) {
    for (const voiceLevel of ['strong', 'soft', 'off'] as const) assert.equal(voiceLine({ characterId: 'plain', voiceLevel }, scene, 0), null);
  }
});

test('同じ日には同じ一言。名前と、本人の発言ではない印を持つ', () => {
  const line = shisho('strong', 'today', 7);
  assert.deepEqual(line, shisho('strong', 'today', 7));
  assert.equal(line?.name, 'ししょー');
  assert.equal(line?.mark, 'AI');
  assert.match(shisho('strong', 'next')!.text, /2/);
  assert.doesNotMatch(shisho('strong', 'next')!.text, /\{/);
});

test('文言の組に、家族・健康・お金の断定、外したキャラの名前が入っていない（AIR-10・D-34）', () => {
  // 記録の写し（shisho-records.json）は、健康の話を含みうるので persona.test.ts で別に確かめる
  const files = readdirSync('resources/persona').filter((f) => f !== 'shisho-records.json').map((f) => readFileSync(`resources/persona/${f}`, 'utf8'));
  const all = [...files, JSON.stringify(messages)].join('\n');
  for (const word of ['家族', '妻', '嫁', '娘', '息子', '父', '母', '病気', '病院', '薬', 'サプリ', '投資', '儲か', '壁打ち', 'ショウ君', 'しょう君']) {
    assert.ok(!all.includes(word), word);
  }
});

test('本人が確かめた言い回しを、出せる場面に入れた（キャラ設計 v0.4）', () => {
  assert.match(shisho('strong', 'today.failed')!.text, /死ぬこと以外かすり傷/);
  const project = [0, 1].map((seed) => shisho('strong', 'project', seed)!.text).join('／');
  assert.match(project, /そもそも、何のためにやるんですか？/);
  assert.match(project, /基盤をしっかり作って、そこから広げていきましょ/);
  const compare = [0, 1].map((seed) => shisho('strong', 'compare', seed)!.text).join('／');
  assert.match(compare, /もう一回、専門家の目でレビューしましょか/);
  assert.match(compare, /なるほど。それは面白いですね/);
});
