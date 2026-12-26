# SHISHOAI（ししょーAI）

Claude Code・Codex で動く無料のデスクトップアプリです。Windows 版を [shishoai.reit-platform.com](https://shishoai.reit-platform.com/) で配布します。Mac 版は2027年1月に公開予定です。

## 動かす

Node.js 24 以降が必要です。

```
npm install
npm run dev     # アプリを起動（この PC の Claude Code・Codex を使います）
npm run check   # 型・境界の点検・全テスト
npm run test:e2e # 実際のアプリを動かす試験
npm run test:real # 本物の AI での試験（自分の利用枠を使います）
```

## 自分でビルドする

公開しているソースから、配布物と同じものを作れます（コード署名はしていません）。

```
npm ci
npm run dist:win   # Windows：release/SHISHOAI-Setup-<版>.exe
npm run dist:mac   # Mac（Mac の上で）：release/SHISHOAI-<版>-arm64.dmg・-x64.dmg
npm run sbom       # 入っている部品の一覧：release/sbom.cdx.json
```

公開と配布の手順は [docs/production.md](docs/production.md)、設計の考え方は [docs/architecture.md](docs/architecture.md) にあります。

## 貢献・連絡

- 貢献のしかた：[CONTRIBUTING.md](CONTRIBUTING.md)
- 脆弱性の連絡：[SECURITY.md](SECURITY.md)
- 名称・ロゴ・キャラの扱い：[TRADEMARK.md](TRADEMARK.md)

## ライセンス

MIT ライセンスが当てはまるのは、このリポジトリの**ソースコードだけ**です。

- RE:IT・SHISHOAI の名称とロゴ、キャラの文言と名前は MIT の対象外です（[TRADEMARK.md](TRADEMARK.md)）。
- 配布物（インストーラ）には、ほかの部品が入っています。それぞれの使用条件に従います。一覧は `npm run sbom` で作る SBOM にあります。
  - Claude Agent SDK（`@anthropic-ai/claude-agent-sdk`）は Anthropic の規約に従います（MIT ではありません）。
- Claude Code・Codex の本体は配布物に入れていません。利用者が公式の手順で入れたものを使います。
