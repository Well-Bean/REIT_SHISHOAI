# 本番環境手順書（一般公開 1.0.0）

SHISHOAI を初めて公開するときの手順です。上から順に進め、終わった行に印を付けていきます。手で動かすのは運営者（1人）だけです。

- 公開するもの：SHISHOAI 1.0.0（安定版）。希望者への先行公開は行わず、SODATEAI・RE:IT アカウントの本番と同じ日に一般公開する（要件定義書 D-60）。**2026年12月に Windows 版を、2027年1月に Mac 版を出す**（D-64）。判定は [release-ga.md](release-ga.md)。全部合格するまで公開日を延ばす
- 進める順：0 → 4（開発の場所を移す）→ 1〜3 → [release-ga.md](release-ga.md) の 0 と [skills-distribution.md](skills-distribution.md) の「最初に1回だけ」→ 5 → 6 → release-ga.md の判定 → 公開の日に 7
- 置く場所：Cloudflare（Workers・D1・R2・Access）と GitHub（公開用のリポジトリと Release）
- かかる時間の目安：はじめて通すと半日
- コード署名と自動更新はしません（D-19）。代わりに SHA-512 を公開し、起動時に新しい版をお知らせします

決まっている名前（変えるときは `packages/contracts/src/service.ts` の `ENDPOINTS` と `apps/cloud/wrangler.toml` の `routes` も合わせる）：

| 用途 | 名前 |
|---|---|
| ドメイン | `reit-platform.com` |
| LP（ダウンロードの部分を含む）・版の情報・モデル一覧 | `https://shishoai.reit-platform.com`（トップが LP、D-59。`/download` はダウンロードページだけ） |
| アプリとサービスの API | `https://api.reit-platform.com/v1` |
| 運営ダッシュボード | `https://admin.reit-platform.com/admin` |
| 問い合わせのメールの送り元 | `noreply@reit-platform.com` |
| Workers の名前・D1・R2 | `shishoai-service`・`shishoai-service`・`shishoai-files` |

コマンドは PowerShell で、このリポジトリのフォルダ（`REIT_SHISHOAI`）で動かします。`npx wrangler@4` は Cloudflare 公式の道具で、初回はダウンロードの確認が出ます。Cloudflare の画面の名前は変わることがあります。見当たらないときは、画面上の検索で名前を探してください。

---

## 0. 始める前に（公開してよいかの確認）

- [ ] 普段使い（Phase 1a）の判定（要件定義書 4.2 ②の AT。③の前提として残る）がすべて合格している。まだ確かめていないのは次の2つ：
  - AT-001（入れて開ける。この手順の 6 で確かめる。12月は Windows の分だけで、Mac の分は Mac 版を出す前に確かめる、D-64）
  - AT-047（初めての人5人のうち4人が、説明なしで最初の仕事に入れる）
- [ ] 速さ（AT-013 の起動3秒・一覧1秒、AT-042 の手前のカード1.5秒・仕事の画面0.4秒）は、開発用の Windows では自動試験（`tests/e2e/release.test.ts`）で合格している。AT-001 を確かめるときに、Mac とふつうの性能の Windows でも体感で遅くないかを見る
- [ ] AT-029（脆弱性診断で高・重大0件）を満たしている。最後の診断から大きな変更をしたら、もう一度診断する
- [ ] `main` の自動試験（GitHub の Actions の「check」）が通っている
- [ ] 支払いに使うカードを Cloudflare に登録できる（R2 の利用の開始で求められることがある。Workers・D1・R2・Access は無料の範囲で始められる）
- 実名の一覧は無くてもよい（D-61）。渡したときだけ、リポジトリの作り直し・配布物の点検・LP を載せる前に実名を照合する。使うときは、リポジトリの外に1行1つで置き、`SHISHOAI_FORBIDDEN_NAMES_FILE` でその場所を渡す

---

## 1. ドメインを確かめる（取得済み）

`reit-platform.com` は取得済みで、DNS は Cloudflare にあります（2026-12-11 に確認）。買う作業はありません。

- [ ] Cloudflare のダッシュボードに運営のアカウントでログインし、ドメインの一覧に `reit-platform.com` が「Active」で出る

**`reit-platform.com` と `www` の DNS の記録は、消さない・変えない。** いま「RE:IT 会員サイト」（Vercel）が動いていて、変えると会員がログインできなくなります。この手順で足すのは `api`・`admin`・`shishoai` の3つだけです。

---

## 2. PC の準備

1. [ ] Node.js（`package.json` の `engines` の版）が入っている：

   ```powershell
   node --version
   ```

2. [ ] このリポジトリの `main` の最新にいる：

   ```powershell
   git switch main
   git pull
   npm ci
   ```

3. [ ] Cloudflare にログインする（ブラウザが開くので、運営のアカウントで「Allow」を押す）：

   ```powershell
   cd apps/cloud
   npx wrangler@4 login
   npx wrangler@4 whoami
   ```

   うまくいった印：`whoami` に運営のアカウント名が出る。

以降の 3 は、`apps/cloud` のフォルダで動かします。

---

## 3. SHISHOAI サービスを公開する（最初に1回だけ）

### 3-1. データベース（D1）を作る

```powershell
npx wrangler@4 d1 create shishoai-service
```

- 「設定ファイルに書き足すか」と聞かれたら「No」を選ぶ（置き場所は `wrangler.toml` に用意してある）
- [ ] 出てきた `database_id` を、`apps/cloud/wrangler.toml` の `database_id = "ここに D1 の ID"` に書く（秘密ではないのでコミットしてよい）
- [ ] 表を作る：

  ```powershell
  npx wrangler@4 d1 migrations apply shishoai-service --remote
  ```

  うまくいった印：`migrations/` のファイルが全部「✅」で出る。

### 3-2. ファイル置き場（R2）を作る

```powershell
npx wrangler@4 r2 bucket create shishoai-files
```

- [ ] 初めて R2 を使うときは、ダッシュボードの「R2」で利用の開始（無料枠）を求められることがある。画面の案内どおりに進める

### 3-3. 運営ダッシュボードを守る（Cloudflare Access）

1. [ ] ダッシュボードの「Zero Trust」を開く。初回はチーム名（例 `reit`）を決め、Free プランを選ぶ（50人まで無料）
2. [ ] 「Access」→「Applications」→「Add an application」→「Self-hosted」
   - Application domain：`admin.reit-platform.com`（パスは空）
   - ログインの方法：「One-time PIN」（メールに届く番号でログイン）。新しい Zero Trust には最初から入っていないので、先に「Integrations」→「Identity providers」→「Add new」で「One-time PIN」を足す（無いと Cloudflare アカウントでしか入れず、「That account does not have access.」と出る）
3. [ ] ポリシーを1つ作る：Action「Allow」、Include「Emails」に運営者のメールだけを入れる
4. [ ] 保存したアプリの「Overview」にある「Application Audience (AUD) Tag」を、`wrangler.toml` の `ACCESS_AUD` に書く
5. [ ] `wrangler.toml` の `ACCESS_CERTS_URL` を `https://<チーム名>.cloudflareaccess.com/cdn-cgi/access/certs` にする

サービスの側でも、Access の署名・宛先（AUD）・メールを確かめます。Access を外すとダッシュボードは開きません。

### 3-4. 問い合わせのメール（Resend）

`reit-platform.com` の DNS には、Resend の記録が既に入っています（2026-12-11 に確認）。会員サイトのメールと共用なので、**今ある記録は消さない・変えない。**

1. [ ] Resend にログインし、「Domains」で `reit-platform.com` が「Verified」になっている
   - 一覧に無いときは、別のアカウントで登録されている可能性がある。新しく足さずに、会員サイトで使っている Resend のアカウントを確かめる
2. [ ] 「API Keys」で、権限「Sending access」、ドメイン `reit-platform.com` だけの鍵を SHISHOAI 用に新しく作る（会員サイトの鍵は使い回さない）。**鍵は画面にしか出さず、ファイルやメモに残さない**（3-6 ですぐ置く）

### 3-5. 宛先の名前を DNS に入れる

`wrangler.toml` の `routes` は、DNS に「プロキシあり」の記録が無いと届きません。Cloudflare の「DNS」→「Records」→「Add record」で、次の3つを足します。

| Type | Name | IPv6 address | Proxy status |
|---|---|---|---|
| AAAA | `api` | `100::` | Proxied（オレンジの雲） |
| AAAA | `admin` | `100::` | Proxied |
| AAAA | `shishoai` | `100::` | Proxied |

`100::` は「どこにもつながない」印で、届いた要求は Workers が受けます。

- [ ] 3つとも「Proxied」になっている

### 3-6. 秘密を置く（ファイルに書かないもの）

それぞれ、コマンドのあとに値を貼り付けて Enter を押します（画面に出ません）。

```powershell
npx wrangler@4 secret put RESEND_API_KEY
npx wrangler@4 secret put INQUIRY_SECRET
npx wrangler@4 secret put ADMIN_EMAILS
npx wrangler@4 secret put INQUIRY_TO
```

| 名前 | 中身 |
|---|---|
| `RESEND_API_KEY` | 3-4 で作った Resend の鍵 |
| `INQUIRY_SECRET` | 32文字以上の乱数（下のコマンドで作れる） |
| `ADMIN_EMAILS` | ダッシュボードを見てよいメール（Access のポリシーと同じ。複数はカンマ区切り） |
| `INQUIRY_TO` | 問い合わせを受けるメール |

SODATEAI の本番が動いたら、一般公開の判定の前に、SODATEAI の運営の数字（KPI-9・15）を読む通行証も置きます（無いあいだはダッシュボードに「未設定」と出るだけ）：

```powershell
npx wrangler@4 secret put SODATEAI_STATS_CLIENT_ID
npx wrangler@4 secret put SODATEAI_STATS_CLIENT_SECRET
```

| 名前 | 中身 |
|---|---|
| `SODATEAI_STATS_CLIENT_ID`・`SODATEAI_STATS_CLIENT_SECRET` | SODATEAI 側の Cloudflare Access で作ったサービス用の通行証（Service Token）の ID と秘密 |

乱数の作り方（出てきた文字をそのまま貼る）：

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') })
```

「その名前の Worker がまだ無い。作るか」と聞かれたら `y` で進めます。

メールを `wrangler.toml` に書かないのは、公開のリポジトリに載せないためです。どれか1つでも無いと、問い合わせは受けず（ERR-129）、ダッシュボードは誰にも開きません。

- [ ] `npx wrangler@4 secret list` に4つの名前が出る（一般公開の前は、SODATEAI の通行証を足して6つ）

### 3-7. 公開する

```powershell
npx wrangler@4 deploy
```

うまくいった印：最後に3つの宛先（`api.`・`admin.`・`shishoai.`）と、毎日の片付けの予定（cron）が出る。

### 3-8. 運営の設定とモデル一覧を置く

```powershell
npx wrangler@4 r2 object put shishoai-files/model-manifest.json --file ../../resources/model-manifest.json --content-type application/json --remote
'{"disabledSignin":[],"openServices":[],"openPhase2":false}' | Out-File -Encoding ascii operator.json
npx wrangler@4 r2 object put shishoai-files/operator.json --file operator.json --content-type application/json --remote
Remove-Item operator.json
```

### 3-9. 確かめる

- [ ] `https://shishoai.reit-platform.com/` にダウンロードページが出る（LP と配布物を置く前は「準備中」。LP を置くのは 7-4）
- [ ] `https://shishoai.reit-platform.com/model-manifest.json` と `/operator.json` が読める
- [ ] `https://admin.reit-platform.com/admin` で Access のログインが出て、運営者のメールに届いた番号で入ると、ダッシュボードが出る（数字が5件未満なら「—」）
- [ ] 運営者でないメールでは Access で止められる

### 3-10. 運営が Skills を配る準備（1.0.0 の配布物を作る前に）

鍵の組・公開鍵・通行証・置き場の表は [skills-distribution.md](skills-distribution.md) の「最初に1回だけ」で用意します。公開鍵は、アプリに入れて配った版からしか効かないので、5 の前に済ませます。

---

## 4. 開発の場所を REIT_SHISHOAI に移す（早めに1回だけ）

前のリポジトリ（`Well-Bean/shishoai`）の履歴には、公開しない名前が残っています（SEC-004）。**前のリポジトリは公開にしません。** 履歴の無い `Well-Bean/REIT_SHISHOAI` を作り、公開の日まで Private のまま、以後の開発はそちらで行います。移ったあとのコミットは、公開の日から誰でも読めます。

1. [ ] 前のリポジトリのフォルダで、履歴の無い写しを作る：

   ```powershell
   git fetch origin main
   npm run repo:fresh -- ..\REIT_SHISHOAI origin/main
   ```

   うまくいった印：「履歴の無いリポジトリを作りました」と出る。コミットは1つで、書いた人は公開用の名前になる。実名の一覧を渡したときは「照合 0 件」、渡さないときは「実名の照合なし」と出る（D-61）。アイコンなど画像の付帯情報は目で確かめる
2. [ ] GitHub で新しい空のリポジトリ `REIT_SHISHOAI` を作る（**Private**。README などは足さない）
3. [ ] `..\REIT_SHISHOAI` から載せる：

   ```powershell
   cd ..\REIT_SHISHOAI
   git remote add origin https://github.com/Well-Bean/REIT_SHISHOAI.git
   git push -u origin main
   ```

4. [ ] GitHub の画面で、コミットが1つだけで、書いた人が公開用の名前になっていることを確かめる
5. [ ] 実名の一覧を使うときだけ、Settings → Secrets and variables → Actions に `SHISHOAI_FORBIDDEN_NAMES` を置く（**ファイルとしてリポジトリには入れない**）
6. [ ] 前のリポジトリは非公開のまま残す

公開の日に、Settings → General → Danger Zone で Public に切り替え、Settings → Security で「Private vulnerability reporting」を有効にします（脆弱性の非公開の連絡先、要件定義書 4.3）。Public にしたものは取り消せないので、切り替える直前に、次のようにします（SEC-004）。

1. 移ったあとのコミットには、GitHub の画面でのマージなどで個人のメールアドレスが付いていることがある。ブランチとプルリクエストの記録も見えるようになる。そのため、`npm run repo:fresh` で `main` からもう一度作り直し、新しい空のリポジトリに載せて、そちらを Public にする（前のものは名前を変えて非公開のまま残す）
2. `git log --all --format='%ae%n%ce'` に、公開用のアドレスだけが出ることを確かめる
3. 作り直したあとは、Public に切り替えるまで GitHub の画面でマージしない

---

## 5. 配布物を作る

`REIT_SHISHOAI` で動かします（Private のままでよい）。先に `package.json` の `version` を `1.0.0` に上げ、Skills の公開鍵（3-10）も `main` に入れておきます。`latest.json` を置くまで、ページにもアプリにも出ません。

1. [ ] GitHub の Actions →「release」→「Run workflow」
   - channel：`stable`（安定版）
   - notes：変更点（1行に1つ、3つまで、1つ80字まで）。例「ししょーAI 1.0.0 を公開しました」
   - min_supported：空
2. [ ] 終わるまで待つ（Windows と Mac で、全試験・インストーラ作り・配布物の点検・起動の確かめ・SHA-512 の作成をする）

GitHub Actions の無料枠が無い12月は、Actions を使わず、運営の Windows の PC で作る（D-64）。`release/` を空にし、直しの残っていない `main` で、上から1つずつ動かす：

```powershell
npm ci
npm run check
npm run dist:win
node scripts/check-dist.ts
node scripts/smoke-packaged.ts --use-real-data
npm run sbom
node scripts/release-manifest.ts release --channel stable --note "ししょーAI 1.0.0 を公開しました"
```

`smoke-packaged.ts --use-real-data` は、この PC の本物の SHISHOAI のデータの置き場所を使う。先に SHISHOAI を閉じ、データの控えを取る。できた `SHISHOAI-Setup-1.0.0.exe`・`latest.json`・`SHA512SUMS.txt`・`sbom.cdx.json` は、`gh release create v1.0.0 --draft --target <コミット>` で下書きの Release に付ける。

Mac 版（1月）は、無料枠が戻ってから Actions の「release」で、Windows と Mac の両方を次の版（仮置き：1.0.1）として作る。Windows 版と同じ版にそろえるため。

うまくいった印：Releases に下書きの「SHISHOAI 1.0.0」ができ、次のファイルが付いている。

- `SHISHOAI-Setup-1.0.0.exe`（Windows）
- `SHISHOAI-<版>-arm64.dmg`・`SHISHOAI-<版>-x64.dmg`（Mac。1月の版から）
- `latest.json`・`SHA512SUMS.txt`・`sbom.cdx.json`

困ったとき：配布物の点検（`check-dist`）で止まったら、ログの理由を読む。実名・鍵らしい文字・AI の本体が入っていたら、直して `main` に入れてから、もう一度 1 から作る。

---

## 6. 人の目で確かめる（AT-001）

下書きの Release からダウンロードして、入れて開きます。12月は Windows、1月の版は Windows と Mac の両方です（D-64）。

- [ ] Windows：`SHISHOAI-Setup-1.0.0.exe` を開く →「Windows によって PC が保護されました」が出たら「詳細情報」→「実行」→ 入って開ける
- [ ] Mac（1月の版から）：dmg を開いて「アプリケーション」へ入れ、開く → 止められたら「システム設定」→「プライバシーとセキュリティ」の下の SHISHOAI の欄で「このまま開く」→ 開ける（Apple silicon と Intel の両方を確かめられると良い）
- [ ] ダウンロードしたファイルの SHA-512 が `SHA512SUMS.txt` と同じ：

  ```powershell
  (Get-FileHash .\SHISHOAI-Setup-1.0.0.exe -Algorithm SHA512).Hash.ToLower()
  ```

  ```
  shasum -a 512 SHISHOAI-1.0.0-arm64.dmg
  ```

- [ ] 開いたあと、計測の同意 → AI の接続 → プロジェクトを作る → 1回会話する、まで進める

---

## 7. ダウンロードページに出す（公開の日）

[release-ga.md](release-ga.md) の判定にすべて合格し、SODATEAI を先に公開してから行います。順番は、`REIT_SHISHOAI` を Public にする（4）→ `SITE_INDEX` を入れて deploy → LP を置く（7-4）→ インストーラ → 最後に `latest.json` です。

下書きの Release から `*.exe`・`latest.json`（1月の版からは `*.dmg` も）を、1つの空のフォルダにダウンロードしてから動かします。**ファイルを先に置き、`latest.json` は最後に置きます**（`latest.json` を置いた時点で公開になります）。

```powershell
cd <ダウンロードしたフォルダ>
Get-ChildItem *.exe, *.dmg | ForEach-Object { npx wrangler@4 r2 object put "shishoai-files/files/$($_.Name)" --file $_.FullName --content-type application/octet-stream --remote }
npx wrangler@4 r2 object put shishoai-files/releases/stable/latest.json --file latest.json --content-type application/json --remote
```

先行版の場所（`releases/beta/`）には置きません（先行版は出さないため、D-60）。

- [ ] `https://shishoai.reit-platform.com/` に 1.0.0 と SHA-512 が出て、ボタンでダウンロードできる
- [ ] 下書きの GitHub Release を公開する

### 7-4. LP を置く・差し替える（D-59）

トップ（`/`）には、運営が置いた LP が出ます。LP の中の目印 `<!-- SHISHOAI:DOWNLOAD -->` のところに、Worker が版・ボタン・SHA-512・開き方の案内を差し込みます。LP を置くまでは、トップに今のダウンロードページが出ます。LP の決まりは [lp.md](lp.md)。LP の元は非公開リポジトリ `Well-Bean/REIT_SHISHOAI_LP` に置く（代表の実名を含むため、このリポジトリには入れない。D-42）。

1. `REIT_SHISHOAI_LP` を PC に取ってくる（初回だけ `git clone https://github.com/Well-Bean/REIT_SHISHOAI_LP.git`。2回目からは `git pull`）。LP を直したときは、その中の `index.html` と `images/` を置き換えてコミットする（ボタンの `href` は `#download`、目印を1つ）
2. このリポジトリのフォルダで確かめる。実名の一覧を使うときは、代表の名前だけを外した LP 用のものを `SHISHOAI_FORBIDDEN_NAMES_FILE` で渡す（[lp.md](lp.md)）：

```powershell
npm run site:publish -- "<REIT_SHISHOAI_LP のフォルダ>" --dry-run
```

3. 「確かめました」と出たら、載せる（写真 → HTML → 指紋の一覧 `site.json` の順に置く。最後の `site.json` を置いた時点で切り替わり、途中の数秒はダウンロードページが出る）：

```powershell
npm run site:publish -- "<REIT_SHISHOAI_LP のフォルダ>"
```

- [ ] `https://shishoai.reit-platform.com/` に LP が出て、ボタンを押すとダウンロードの部分へ移り、版と SHA-512 が出る
- [ ] LP の動き（表示の演出・写真）がスマホとパソコンで動く。動かないときは、ブラウザの開発者ツールの「Console」に Content Security Policy の表示が出ていないか見る（外から読むスクリプトは使えない）
- [ ] `/model-manifest.json` と `/operator.json` が今までどおり読める
- [ ] LP を直したときは、`REIT_SHISHOAI_LP` に変更をコミットして push する（LP の元の記録）

公開の日までは、LP に「検索に出さない」印（`X-Robots-Tag: noindex`）が付きます。公開の日に、`apps/cloud/wrangler.toml` の `SITE_INDEX = "yes"` の行の `#` を外して出し直します（3-7 の `deploy`）。

---

## 8. 公開したあと

- [ ] 翌日、ダッシュボードでダウンロードの数が増えていることを確かめる
- [ ] ヘルプから問い合わせを1通送り、`INQUIRY_TO` に届くことを確かめる
- [ ] 月に1回と、各 AI の CLI の大きな版が出たときに、AI 提供元の規約を読み直す（要件定義書 4.3）。サインイン方式を止めるとき（中止基準1、AT-004）は、`operator.json` を `{"disabledSignin":["claude_code"]}` のように書いて 3-8 と同じコマンドで置き直す（アプリは1時間以内に読み直す）
- [ ] モデル一覧を直したときも、3-8 と同じコマンドで置き直す（D-21）
- [ ] SODATEAI・TSUGIMO の案内から SHISHOAI のダウンロードへ送るときは、`https://shishoai.reit-platform.com/download?from=sodateai`（TSUGIMO は `from=tsugimo`）を使う。Windows のファイルの名前に印が付き、入れると最初からそのサービスの専用モードで開く（D-70④）。中身と SHA-512 は印の無いファイルと同じ。Mac では最初に使い方を選ぶ画面が出る
- [ ] Phase 1b のサービスを開けるとき（D-53）：先にそのサービスと RE:IT アカウントが本番で動き、要件定義書 4.2 の「サービスを開ける日」の判定に合格していることを確かめる。そのあと `operator.json` を `{"disabledSignin":[],"openServices":["sodateai"]}` のように書いて 3-8 と同じコマンドで置き直す。アプリは1時間以内に読み直し、**次の起動から**そのサービスが出る。閉じるときは `openServices` から外す（同じく次の起動から）
- [ ] 一般公開で Phase 2 を開けるとき（D-56）：先に SODATEAI と RE:IT アカウントが本番で動き、要件定義書 4.2 の「一般公開」の判定（Phase 2 の AT と AT-029 のやり直し）に合格していることを確かめる。そのあと `operator.json` に `"openPhase2":true` を足して 3-8 と同じコマンドで置き直す。アプリは1時間以内に読み直し、**次の起動から** Phase 2 が出る（使うサービスが閉じている機能は出ない）。閉じるときは `false` にする（同じく次の起動から）
- [ ] D1 の表を足したとき（`migrations/` に新しいファイル）は、公開の前に `npx wrangler@4 d1 migrations apply shishoai-service --remote` を動かす

## 9. 次の版を出すとき

1. `package.json` の `version` を上げて `main` に入れる（直しは `1.0.1`、機能を足すときは `1.1.0`）
2. 5 → 6 → 7 を同じように通す。4（リポジトリの作り直し）と 3（サービスの準備）はもう要らない

## 10. 戻すとき

- 前の版の `latest.json` を置き直す（ファイルは消さずに残す）
- 重い不具合で古い版を使わせたくないときは、直した版を作るときに min_supported に直した版の番号を入れる（「必ず更新」が出る）
- サービスそのものを戻すときは `npx wrangler@4 rollback`（`apps/cloud` で動かす）

## 11. 困ったとき

| 起きたこと | まず見るところ |
|---|---|
| `shishoai.reit-platform.com` が開かない・つながらない | 3-5 の DNS の記録が「Proxied」か。3-7 の `deploy` の最後に宛先が出たか |
| ダッシュボードが「権限がありません」 | `ADMIN_EMAILS` と Access のポリシーのメールが同じか（大文字・小文字は区別しない） |
| ダッシュボードが「ログインが要ります」 | `ACCESS_AUD` と `ACCESS_CERTS_URL` のチーム名が、3-3 のアプリと同じか |
| 問い合わせが送れない（ERR-129） | 3-6 の秘密が4つそろっているか（`npx wrangler@4 secret list`） |
| 問い合わせのメールが届かない | Resend の「Domains」が Verified か。「Logs」に送った記録があるか |
| トップに LP が出ず、ダウンロードページが出る | `npm run site:publish` が最後まで終わったか（`site.json` が最後）。道具を通さずに `index.html` だけ置き直すと、指紋が合わずに LP を出さない。もう一度 `npm run site:publish` |
| LP の動きや書体が出ない | 外から読むスクリプト・Google Fonts 以外の CSS は安全設定で止まる。`npm run site:publish -- --dry-run` の表示を見る |
| ページに新しい版が出ない | `latest.json` を最後に置いたか。置き場所が `releases/stable/` か |
| アプリに新しい版の知らせが出ない | 「知らせる版」の設定と、置いた系統が同じか。知らせは起動のときに確かめる |
| 何が起きているか分からない | `npx wrangler@4 tail` でサービスの記録を見ながら、もう一度試す（会話やファイルの中身は送られてこない） |
