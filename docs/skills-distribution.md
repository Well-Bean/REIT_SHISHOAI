# 運営が Skills を配る（D-54）

運営が作った Skills を、SHISHOAI の利用者に届ける手順です。要件は要件定義書 v1.28 の D-54・FR-57・SR-21・AT-073。

## しくみ

```
運営の PC の SHISHOAI（または scripts/skill-sign.ts）
  ① Skills を zip にする（同じ中身ならいつも同じバイト列）
  ② 配る前の確かめ：秘密らしい文字列・実名・メール・電話番号があれば止める
  ③ 秘密鍵で署名する（秘密鍵は OS の資格情報ストアにだけある）
  ④ admin.reit-platform.com/v1/admin/skills へ送る（Access のサービス用の通行証）
        ↓
配布の置き場（SHISHOAI サービス、Cloudflare）
  ⑤ 公開鍵で署名とハッシュを確かめてから載せる（秘密鍵は持たない。署名もしない）
  ⑥ 目録 api.reit-platform.com/v1/skills/catalog に出す。配る相手の変更と停止は管理画面 /admin/skills
        ↓
利用者の SHISHOAI
  ⑦ 目録を見て「新しい Skills が届きました」。入れる前に、アプリに入っている公開鍵で署名とハッシュを確かめる
```

置き場や管理画面が破られても、秘密鍵が無いので偽の Skills は配れません。秘密鍵が漏れたときだけは別で、下の「鍵が漏れたとき」に従います。

## 最初に1回だけ

### 1. 鍵の組を作る

リポジトリのフォルダで：

```powershell
npm run skills:sign -- key-create D:\控え\shishoai-skills-key.pem
```

- パスワード（12文字以上）を2回聞かれます。画面には出ません
- 秘密鍵は Windows 資格情報マネージャー（Mac は Keychain）に入ります。ファイルには、パスワードで包んだ控えだけが出ます
- 最後に**公開鍵**（長い英数字）が出ます。これは秘密ではありません

- [ ] 控えのファイルを、PC とは別の場所2か所（例：暗号化した USB メモリと、パスワード管理ソフトの添付）に保管した
- [ ] パスワードは控えとは別の場所に保管した（同じ場所に置かない）
- [ ] 控えのファイルを PC から消した（2か所に保管したあと）

**控えとパスワードの両方をなくすと、新しい Skills に署名できなくなります。** そのときは鍵を作り直し、新しい公開鍵を入れたアプリの版を配る必要があります。

### 2. 公開鍵をアプリと置き場に入れる

- [ ] `packages/contracts/src/desktop-link.ts` の `SKILLS_DIST.publicKey: ''` に公開鍵を入れ、コミットする（秘密ではない）
- [ ] `apps/cloud/wrangler.toml` の `SKILLS_PUBLIC_KEY = ""` に同じ公開鍵を入れ、`npx wrangler@4 deploy`
- [ ] RE:IT アカウントが本番で動いたら、`ACCOUNT_ISSUER`（発行元）と `ACCOUNT_JWKS_URL`（公開鍵の場所）を入れて deploy。空のあいだは、利用者のアプリに目録とファイルを出さない（置き場は、置き場を宛先にした RE:IT アカウントの鍵だけを受ける。AI に渡した鍵は受けない）
- [ ] 置き場の表を足す：`npx wrangler@4 d1 migrations apply shishoai-service --remote`（`0004_skill_catalog.sql` と `0005_skill_tool_set.sql` が ✅）

アプリに公開鍵が入るのは、その版を配ってからです。それより前の版の利用者には、配った Skills は届きません（空のあいだは何も入れないため）。

### 3. 運営の PC 用の通行証を作る（Cloudflare Access）

1. [ ] 「Zero Trust」→「Access」→「Service Auth」→「Service Tokens」→「Create Service Token」。名前は `shishoai-operator-pc`、期限は1年
2. [ ] 出てきた **Client ID** と **Client Secret** を、すぐ次の手順で置く（Secret はこの画面でしか見られない）

   ```powershell
   npm run skills:sign -- access-set
   ```

3. [ ] 「Access」→「Applications」で `admin.reit-platform.com` のアプリを開き、ポリシーを1つ足す：Action「Service Auth」、Include「Service Token」＝`shishoai-operator-pc`
4. [ ] 置き場にも同じ ID を知らせる（Client ID だけ。Secret は置かない）：

   ```powershell
   cd apps/cloud
   npx wrangler@4 secret put ADMIN_SERVICE_TOKENS
   ```

   値は Client ID（`xxxx.access` の形）。

### 4. 照合する実名を置く

配る前の確かめで、キャラのもとになる方の実名などが入っていないかを見ます（SR-21・AIR-10 ⑥）。実名の一覧はリポジトリに入れません。

```powershell
npm run skills:sign -- names-set D:\一時\names.txt
```

- [ ] names.txt（1行に1つ）を置いたあと、ファイルを消した

## Skills を配る

### アプリから（ふだんはこちら）

SHISHOAI の「設定」→「Skills」の下に「運営として配る」の欄が出ます。入れてある Skills の「運営として配る」を押し、配る相手と版を決めます。確かめ・署名・送るまで自動です。

- 欄が出るのは、この PC に署名の鍵があるときだけです（ふつうの利用者には出ません）
- 鍵をアプリで初めて作るときは、運営の欄を出す印を付けて起動します（Windows の PowerShell：`$env:SHISHOAI_OPERATOR='1'; & "$env:LOCALAPPDATA\Programs\SHISHOAI\SHISHOAI.exe"`）。上の「鍵の組を作る」を道具で済ませていれば、印は要りません
- 欄では、鍵を作る・控えから戻す・通行証を置く・照合する名前を置く、もできます（道具と同じ置き場を使います）

### つなぎの道具から

```powershell
# 送らずに、確かめと署名だけを試す
npm run skills:sign -- publish D:\skills\weekly-report --audience all --release 2026.12.12 --dry-run
# 載せる
npm run skills:sign -- publish D:\skills\weekly-report --audience all --release 2026.12.12
```

- `--audience`：`all`（ログインした全員）・`sodateai`（SODATEAI の有料契約）・`tsugimo`（TSUGIMO の有料契約）
- `--release`：版。中身を変えたら必ず上げる（同じ版で中身が違うものは置き場が断る）
- `--tool-set`：SODATEAI の道具の組に入れる Skills だけ、SODATEAI の Skills の ID（API-DSK-05 の `skillPackageIds` に入る値）を付ける。`--audience sodateai` のときだけ使える。印のある Skills は、SODATEAI が「本人がいま使える道具の組」に入れたときだけ届く（D-55）。アプリの「運営として配る」でも、相手に SODATEAI を選ぶと入力欄が出る
- `--environment`：SODATEAI の作業環境（専門の AI・プロジェクトのひな形、D-63）を配るときに付ける。SODATEAI の `npm run pack:env` が作った `<name>-<版>.zip` を、**バイト列を変えずに**署名して載せる（変えると SODATEAI が API-DSK-05 で返すチェックサムと合わない）。`--tool-set` に SODATEAI の包みの ID（`release.ts` が表示する）が要る。中身は .md・.txt・.json だけで、agent は SKILL.md、preset は preset.json だけ。アプリは SODATEAI が本人に返したときだけ、種類と使う権限を示して届け、専門の AI は Skills と同じ置き場に、ひな形は新しいプロジェクトの目的の一覧に入れる
  - 作業環境の名前は、ほかの Skills と重ねない（置き場の目録は名前ごとに1つなので、同じ名前で載せると前のものと置き換わる）
- 止まったときの理由：`ERR-166` 鍵が無い／`ERR-168` 確かめで止めた（場所と種類が出る）／`ERR-165` 置き場の公開鍵と合わない／`ERR-004` 通行証が無い・違う

### 配ったあと

`https://admin.reit-platform.com/admin/skills` で、配る相手を変える・止める・前の版に戻すができます。ここでは中身は変えられません（署名は運営の PC でしか作れないため）。

## 鍵を替える

鍵を替えると、古い公開鍵しか持たないアプリには新しい Skills が届かなくなります。

1. 新しい鍵の組を別の PC 名義で作る前に、アプリの `SKILLS_DIST.publicKey` を新旧2つ受ける形に直す版を作って配る（いまは1つだけ。替えるときに作る）
2. 多くの人がその版にしたあとで、新しい鍵で配り始める

## 鍵が漏れたとき

1. すぐに管理画面で、身に覚えのない Skills を止める
2. 置き場の `SKILLS_PUBLIC_KEY` を空にして deploy（新しい Skills を受けなくなる）
3. Access の通行証を取り消す
4. 新しい鍵を作り、新しい公開鍵を入れた版を配る。利用者に、古い版で入った Skills を確かめるよう知らせる

## まだ決めていないこと（仮置き）

- 置き場の場所（`api.reit-platform.com/v1/skills/`）は OQ-API-08 の仮置きのまま

## 有料向けの確かめ（D-57）

目録とファイルは、置き場あての RE:IT アカウントの鍵を確かめたうえで、有料向け（`sodateai`・`tsugimo`）は置き場が自分で本人の契約を確かめてから出す（連携契約 C8）。

1. 置き場は、本人の鍵と引き換えに RE:IT アカウントの `POST /api/links/token` から各サービスあての「契約を聞くだけの鍵」（`plan.read`・5分）を受け取る（クライアント `shishoai-dist`、REITAccount D-8）
2. 各サービスの `GET /api/v1/integrations/shishoai/plan-status` に聞く（`{ paid }` だけが返る。SODATEAI は API-SHS-01）
3. 答えは本人とサービスごとに5分だけ Worker の中で覚える。聞けない・設定が無いときは有料向けを出さない（全員向けは出す）
4. アプリが送る `audiences` は上限として使う。ファイルも同じ確かめをし、当たらなければ 404

公開の前に：RE:IT アカウントに `shishoai-dist` を登録し（秘密つき、resource は `https://api.reit-platform.com`）、その秘密を `npx wrangler@4 secret put DIST_CLIENT_SECRET` で置く。無いあいだは有料向けを出さない。

## 呼び過ぎの止め方

目録とファイルは、計測・ダウンロードと同じ `LIMITER`（1つの IP から 60 秒に 30 回、数えはグループ `skills` ごと）で止める（SR-10）。鍵を確かめる前に数えるので、鍵の無い呼び出しで RE:IT アカウントの公開鍵を取りに行かせ続けることもできない。超えたら 429（ERR-009）。

## SODATEAI で作った手順（D-63⑤、SODATEAI D93）

- 本人が SODATEAI の工房で書き出した Agent Skills は、配布の置き場を通らない。SHISHOAI は SODATEAI の本体の接続の鍵で、一覧（API-DSK-08 `/api/v1/desktop/agent-skills`）と zip（API-DSK-09 `…/<ID>/download`）を読む
- 運営の署名は無い（本人の鍵で本人のものだけを受け取る）。代わりに一覧のチェックサム（zip の SHA-256）を照らし、中身が SKILL.md だけのものを入れる。押す前に読んだ一覧と、押した時に読み直した一覧のチェックサムが違えば入れない
- 設定の Skills の「届いた Skills」に「SODATEAI で作った手順（版n）」と使う権限を添えて出す。入手元は made。新しい版は「更新」で出る。本人が別に入れた同じ名前のものがあれば出さない
- 取り下げられて一覧から消えても、入れたものは消さない。SODATEAI が閉じている・読めないときは出さないだけで、ほかは動く
