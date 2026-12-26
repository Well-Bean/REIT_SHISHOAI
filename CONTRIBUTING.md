# 貢献のしかた

SHISHOAI は、RE:IT Platform が開発している無料のデスクトップアプリです。Issue・Pull Request を歓迎します。

## 用意

- Node.js 24 以降
- Git
- 試すなら、Claude Code か Codex（ふだんの試験は、手元で動く試験用の AI で足ります）

```
npm install
npm run dev
```

## 試験

| コマンド | 中身 |
|---|---|
| `npm run check` | 型・境界の点検・単体と受入の試験（Pull Request の前に必ず通す） |
| `npm run test:e2e` | 実際のアプリを動かす試験 |
| `npm run test:real` | 本物の AI での試験（自分の利用枠を使うので、必要なときだけ） |
| `node --test tests/acceptance/telemetry.test.ts` | 試験を1つだけ |

受入条件（AT-xxx）は、先に試験に落としてから作ります。試験の名前に AT の番号を入れてください。

## 守ってほしいこと

- AI の資格情報を読む・保存する・中継するコードは入れません。公式の CLI を同梱・改変しません。
- 会話・ファイル名・フォルダ名を PC の外へ送るコードは入れません。計測は `packages/contracts/src/service.ts` の機能名と回数だけです。
- 画面の文言は `resources/messages/ja.json` に置き、コードには番号だけを書きます。「トークン」「スコープ」「OAuth」は画面に出しません。
- 外へつなぐのは `apps/runtime/src/http.ts`（サービスは `apps/cloud/src/outbound.ts`・`access.ts`）だけ、SQLite を触るのは `database.ts` だけです。`npm run lint` が見張ります。
- 依存ライブラリを足すときは、Issue で先に相談してください。
- 名称・ロゴ・キャラの扱いは [TRADEMARK.md](TRADEMARK.md) を見てください。

## Pull Request

- 1つの Pull Request には1つの目的だけを入れます。
- 何を変えたか、どの FR・AT に当たるか、どう確かめたかを書いてください。
- `npm run check` と `npm run test:e2e` が通っていることを確かめてください。
