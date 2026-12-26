/**
 * AI が作った Web ページの見本（D-69⑤、SR-6）。AI の書いた HTML をそのまま開くと、中のプログラムが動き、外と通信できてしまう。
 * 中身を sandbox の枠に入れ、プログラム・通信・ほかの場所への移動・申し込みの送信を止めた写しを作り、写しのほうを開く。
 * リンクの行き先も外す（sandbox の中でも、Ctrl を押しながらのクリックは新しいタブで外へ出るため）。
 * 写しは SHISHOAI の置き場に作る（本人のフォルダを汚さない）。会話を消したとき・閉じるとき・次の起動で消す。
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { AppError } from '#contracts/errors';
import { ulid } from '#core/ulid';

const PAGE = /^\.html?$/i;
const MAX_BYTES = 5 * 1024 * 1024;
/** 外の部品は読まない。見た目の決まりと、ファイルの中に書かれた絵・書体だけを通す */
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const cannotOpen = (reason: string) => new AppError('ERR-126', { params: { 理由: reason } });

/**
 * 行き先を書く属性の名前を変えて、リンクを動かなくする。CSS の a[href] も同じ名前にするので見た目は変わらない。
 * 属性の名前になりうる所（空白・引用符・「/」のあと）だけを変える。絵を文字にした data: の中に、たまたま同じ並びがあっても壊さない
 */
const withoutLinks = (html: string) => html.replace(/(^|[\s"'/])(?:xlink:)?href(?=\s*=)/gi, '$1data-link').replace(/(^|[\s"'/])attributename(?=\s*=)/gi, '$1data-name').replace(/\[\s*href/gi, '[data-link');

/** sandbox="" は、プログラム・送信・新しい窓・上の画面の移動をすべて止める */
export function safePage(html: string): string {
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><title>SHISHOAI の見本</title>
<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
<iframe sandbox="" referrerpolicy="no-referrer" title="見本" srcdoc="${escape(withoutLinks(html))}"></iframe></html>
`;
}

export class PreviewFiles {
  readonly #folder: string;
  constructor(folder: string) {
    this.#folder = folder;
    this.clear();
  }
  /** 写しを消す。ブラウザやウイルス対策がつかんでいて消せなくても、起動や終了は止めない（次の起動でもう一度消す） */
  clear(): void {
    try {
      rmSync(this.#folder, { recursive: true, force: true });
    } catch {
      // 次の起動で消す
    }
  }
  /** 見本の写しを作り、その場所を返す */
  make(file: string): string {
    if (!PAGE.test(extname(file))) throw cannotOpen('Web ページではありません');
    if (statSync(file).size > MAX_BYTES) throw cannotOpen('長すぎます');
    let html: string;
    try {
      html = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    } catch {
      throw cannotOpen('文字の形が UTF-8 ではありません');
    }
    mkdirSync(this.#folder, { recursive: true });
    const target = join(this.#folder, `${ulid()}.html`);
    writeFileSync(target, safePage(html), { flag: 'wx' });
    return target;
  }
}
