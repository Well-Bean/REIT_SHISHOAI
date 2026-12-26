# 公開と配布の手順

公開と配布の手順は [本番環境手順書（docs/production.md）](production.md) にまとめました。初めての公開も、次の版を出すときも、そちらを上から順に進めます。

- 最初に1回だけ：ドメイン・Cloudflare（D1・R2・Access・DNS・秘密）・メール（Resend）の準備と、公開用のリポジトリの作り直し（SEC-004）
- 配布するたびに：配布物を作る（GitHub Actions の「release」）→ その版で出す OS（12月は Windows、1月から Mac も。D-64）で開いて確かめる（AT-001）→ R2 に置く（`latest.json` は最後）→ Release を公開する
- 公開前の関門：一般公開の判定（要件定義書 4.2 ③、[release-ga.md](release-ga.md)）、AT-029（脆弱性診断で高・重大0件）、AT-063（配布物の点検が通る。実名は一覧を渡したときだけ照合する、D-61）
- 一般公開（Phase 2 を開ける、D-56）の判定：[docs/release-ga.md](release-ga.md)
