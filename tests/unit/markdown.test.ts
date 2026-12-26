/** AI の返事の Markdown（会話の表示）。HTML としては読まず、決まった形の部品にだけ直す */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMarkdown, renderMarkdown } from '#ui-kit/markdown';
import type { VNode } from '#ui-kit/vdom';

const text = (v: string) => ({ t: 'text', v });

test('見出し・段落・区切り線', () => {
  assert.deepEqual(parseMarkdown('# 大見出し\n\n本文です\n\n---\n### 小見出し ###'), [
    { t: 'h', level: 1, c: [text('大見出し')] },
    { t: 'p', c: [text('本文です')] },
    { t: 'hr' },
    { t: 'h', level: 3, c: [text('小見出し')] },
  ]);
});

test('段落の中の改行は、そのまま改行にする', () => {
  assert.deepEqual(parseMarkdown('1行目\n2行目'), [{ t: 'p', c: [text('1行目'), { t: 'br' }, text('2行目')] }]);
});

test('太字・斜体・取り消し線・コード。単語の中の _ は斜体にしない', () => {
  assert.deepEqual(parseMarkdown('**太字**と*斜体*と~~消す~~と`a < b`と snake_case_name'), [
    {
      t: 'p',
      c: [
        { t: 'strong', c: [text('太字')] },
        text('と'),
        { t: 'em', c: [text('斜体')] },
        text('と'),
        { t: 'del', c: [text('消す')] },
        text('と'),
        { t: 'code', v: 'a < b' },
        text('と snake_case_name'),
      ],
    },
  ]);
  // 閉じていない印は、そのまま文字に
  assert.deepEqual(parseMarkdown('**途中'), [{ t: 'p', c: [text('**途中')] }]);
  assert.deepEqual(parseMarkdown(String.raw`\*印\*`), [{ t: 'p', c: [text('*印*')] }]);
});

test('箇条書き・番号つき・入れ子', () => {
  assert.deepEqual(parseMarkdown('- りんご\n- みかん\n  - 温州\n\n3. 三\n4. 四'), [
    {
      t: 'ul',
      items: [
        [{ t: 'p', c: [text('りんご')] }],
        [{ t: 'p', c: [text('みかん')] }, { t: 'ul', items: [[{ t: 'p', c: [text('温州')] }]] }],
      ],
    },
    { t: 'ol', start: 3, items: [[{ t: 'p', c: [text('三')] }], [{ t: 'p', c: [text('四')] }]] },
  ]);
});

test('コードの囲み。書いている途中で閉じていなくても、コードとして出す', () => {
  assert.deepEqual(parseMarkdown('```ts\nconst a = 1;\n# 見出しではない\n```\n後'), [
    { t: 'code', lang: 'ts', v: 'const a = 1;\n# 見出しではない' },
    { t: 'p', c: [text('後')] },
  ]);
  assert.deepEqual(parseMarkdown('```\n途中'), [{ t: 'code', lang: '', v: '途中' }]);
});

test('引用と表', () => {
  assert.deepEqual(parseMarkdown('> 引用\n> 続き'), [{ t: 'quote', c: [{ t: 'p', c: [text('引用'), { t: 'br' }, text('続き')] }] }]);
  assert.deepEqual(parseMarkdown('| 名前 | 数 |\n|:--|--:|\n| a | 1 |\n| `b|c` | 2 |'), [
    {
      t: 'table',
      align: ['left', 'right'],
      head: [[text('名前')], [text('数')]],
      rows: [
        [[text('a')], [text('1')]],
        [[{ t: 'code', v: 'b|c' }], [text('2')]],
      ],
    },
  ]);
});

test('リンクと画像は、文字と URL を並べるだけ（押しても移らない、画像は読み込まない）', () => {
  assert.deepEqual(parseMarkdown('[説明](https://example.com) と ![図](https://example.com/a.png)'), [
    { t: 'p', c: [{ t: 'link', c: [text('説明')], href: 'https://example.com' }, text(' と '), { t: 'link', c: [text('図')], href: 'https://example.com/a.png', image: true }] },
  ]);
  const html = JSON.stringify(renderMarkdown(parseMarkdown('[x](javascript:alert(1)) ![y](https://e.com/a.png)')));
  assert.doesNotMatch(html, /"(a|img)"/);
  assert.doesNotMatch(html, /href|src/);
  assert.match(html, /javascript:alert\(1\)/); // 文字としては見える
});

test('HTML の書き方は、要素にならず文字のまま', () => {
  const nodes = renderMarkdown(parseMarkdown('<img src=x onerror=alert(1)> **やあ**')) as VNode[];
  const tags: string[] = [];
  const walk = (n: VNode | string) => {
    if (typeof n === 'string') return;
    tags.push(n.tag);
    n.children.forEach(walk);
  };
  nodes.forEach(walk);
  assert.deepEqual(tags, ['p', 'strong']);
  assert.match(JSON.stringify(nodes), /<img src=x onerror=alert\(1\)> /);
});

test('閉じない印や「[」が大量に続く長文でも、読むのに時間がかからない（SEC-011）', () => {
  for (const piece of ['[', '*a ', '**a ', '_a ', '![', '`a ', '[a](']) {
    const started = performance.now();
    parseMarkdown(piece.repeat(Math.ceil(200_000 / piece.length)));
    assert.ok(performance.now() - started < 3000, `「${piece}」の繰り返し`);
  }
  // ふつうの長さの強調とリンクは、これまでどおり
  const [block] = parseMarkdown(`**${'あ'.repeat(500)}** と [${'い'.repeat(500)}](https://example.com/a)`);
  assert.deepEqual(block?.t === 'p' && block.c.map((n) => n.t), ['strong', 'text', 'link']);
});

test('長い文書でも、ふつうの強調とリンクは最後まで対応させる（SEC-011 の上限に当たらない）', () => {
  const line = `**大事** と _注意_ と [手順](https://example.com/a) と \`code\` を書く行${'あ'.repeat(80)}`;
  const parsed = parseMarkdown(Array.from({ length: 3000 }, () => line).join('\n\n'));
  assert.equal(parsed.length, 3000);
  const last = parsed.at(-1);
  assert.deepEqual(last?.t === 'p' && last.c.filter((n) => n.t !== 'text').map((n) => n.t), ['strong', 'em', 'link', 'code']);
});
