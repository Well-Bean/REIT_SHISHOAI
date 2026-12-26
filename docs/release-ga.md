# 一般公開の判定の手順（要件定義書 4.2 ③、D-56）

希望者への先行公開は行わず、2026年12月に、SODATEAI・RE:IT アカウントの本番と同じ日に、版 1.0.0 の Windows 版を一般公開します。Mac 版は2027年1月に出し、その前に AT-001 など Mac の分を確かめます（D-60・D-64）。Phase 1b と Phase 2 は配布物では閉じてあり、運営が `/operator.json` の `openServices`・`openPhase2` で開けます（D-53・D-56③）。この手順の判定にすべて合格するまで公開日を延ばします。閉じて先に出すことはしません（D-60③）。

## 0. 前提（ほかのサービスの準備）

- [ ] SODATEAI と RE:IT アカウントが本番で動いている
- [ ] 4.2 の「サービスを開ける日の判定」に SODATEAI の分で合格し、`openServices` に `sodateai` が入っている
- [ ] 運営の配布物での確かめで、重大な不具合が0件（D-60④）。公開前の5人の試用（AT-047）は行わず、未検証のまま公開する（D-77）
- [ ] 4.2 ② の判定（Phase 1a）の AT が合格している（③は「上記に加え」）
- [ ] 目的から始まる初回体験（D-69⑩）：AT-088〜AT-095 が合格し、公開するのと同じコードを Windows の実機で通した記録がある（GitHub Actions が動かないあいだの代わり。記録は下の「4. 記録」に、日付・コミット・OS・結果を書く）
- [ ] AT-047 の試用で、初めての人が「やりたいこと → 依頼の確認 → 成果の確認」まで説明なしで進めたかも見る。**まだ誰にも試してもらっていないあいだは「未検証」と書く**
- [ ] 二度目の仕事を前回から始める（D-70）：AT-096〜AT-102 が合格している。**AT-099 は、できあがった Windows のインストーラの名前を `…-sodateai.exe` にして入れ、最初から専用モードで開くことを実機で見る**（見るまでは「未検証」）
- [ ] AT-047 の試用で、翌日に「前回の依頼をもとに頼む」から2回目を頼めたかも見る（D-70）
- [ ] AT-020（運営ダッシュボードのファネル）と AT-037（専用モードの入口）が合格している（4.2「一般公開の判定までに」）
- [ ] Phase 1b を含めて公開するので、AT-011、AT-014〜AT-018、AT-020、AT-026、AT-037、AT-038、AT-043、AT-048、AT-066 が SODATEAI の分で合格している
- [ ] 鍵の取り方が本物と合っている（D-58。SHISHOAI は本体の接続で SODATEAI を呼ぶ）。本番の RE:IT アカウントに移行 0010 を当て、運営画面で `shishoai-desktop` をデスクトップアプリとして登録した（REIT_SODATEAI の docs/account/runbook.md 4章）。AT-078 を本物で通し、`POST /api/v1/desktop/experiences`・`/reflections` が 401 にならない。手元では REIT_SODATEAI の開発サーバに対して `REIT_SODATEAI_DIR=<REIT_SODATEAI の場所> npm run test:real -- --test-name-pattern AT-078` が通る（2026-12-13。このとき見つかったずれ：端点の案内と鍵を返す口が RE:IT アカウントに無かった・利用状態の形が API-DSK-04 と違った。両方直した）。本番では同じ流れを手で1回通す
- [ ] TSUGIMO も手元の本物どうしで通る（TSUGIMO の stg は年内作らない）：`REIT_SODATEAI_DIR=<REIT_SODATEAI> REIT_TSUGIMO_DIR=<REIT_TSUGIMO> npm run test:real -- --test-name-pattern 'AT-078（TSUGIMO'`（`tests/real/tsugimo-keys.test.ts`。本体の接続・今日のまだ作っていない札・契約の状態8つ・AI の鍵で `tsugimo doctor`・ログインの鍵は 401・接続を切ると ERR-136。2026-12-22 合格）
- [ ] 本番の RE:IT アカウントの `GET /api/links/status`（REITAccount FR-24）を、SHISHOAI のログインの鍵で読める
- [ ] SODATEAI の運営画面の数字の口（API-ADM-21）に Cloudflare Access の Service Auth（サービス用の通行証）を設定し、SODATEAI 側にその通行証の ID を置いた（SODATEAI の Secret 名は SODATEAI の手順に従う。SODATEAI のスレッドの記録では `ACCESS_STATS_CLIENT_ID`）

## 1. 偽のサーバでの合格（いまの状態）

判定に入る AT は `tests/unit/ga-gate.test.ts` が名前つきの試験の有無を見張ります。試験を消すとそこで落ちます。

| AT | 中身 | 受入テスト | 画面の試験（E2E） |
|---|---|---|---|
| AT-023 | 作業セットを保存して開け、契約が切れると見るだけ | tests/acceptance/work-sets.test.ts | tests/e2e/work-sets.test.ts |
| AT-024 | 記録は本人が「送る」まで送られず、AI だけで完了した仕事は候補に出ない。連携の同意は RE:IT アカウントの状態を見せ、変えるのは RE:IT アカウントの画面 | tests/acceptance/link-consent.test.ts | tests/e2e/link-consent.test.ts |
| AT-025 | 振り返りの問いは月1回まで・スキップでき、KPI-9 に出る。KPI-7 は SODATEAI の数字 | tests/acceptance/reflection.test.ts・phase2-kpi.test.ts | tests/e2e/reflection.test.ts |
| AT-027 | 利用量の目安と、上限の80%の知らせ | tests/acceptance/usage-estimate.test.ts | tests/e2e/usage-estimate.test.ts |
| AT-045 | 週のふりかえりの数字が会話の記録と一致し、まとめは押したときだけ | tests/acceptance/weekly-review.test.ts | tests/e2e/weekly-review.test.ts |
| AT-046 | SODATEAI に送るのは本人が選んで押したものだけ、AI だけで終わった依頼は候補に出ない、中身は前・後・理由だけ | tests/acceptance/send-to-sodateai.test.ts | tests/e2e/grow-send.test.ts |
| AT-067 | Skills をつくる：3つの問い→下書き→検証→保存、鍵らしい文字列を知らせる | tests/acceptance/skill-maker.test.ts | tests/e2e/skill-maker.test.ts |
| AT-075 | `openPhase2` で次の起動から出る・閉じると出ない・使うサービスが閉じた機能は出ない | tests/unit/phase2-gate.test.ts | tests/e2e/open-services.test.ts |
| AT-088・AT-089・AT-090・AT-091・AT-092 | 目的を書く → 依頼を確かめる → AI をつなぐ → 許可 → 成果を確かめる。中断・失敗・断ったあとも続けられる | tests/acceptance/first-run.test.ts・tests/unit/ui.test.ts | tests/e2e/first-run-purpose.test.ts |
| AT-093 | 本人が選んだサービスだけをつなぐ | tests/unit/ui.test.ts・service-login-flow.test.ts | tests/e2e/first-run.test.ts・account.test.ts |
| AT-094 | 体験の「続ける」と契約の「プランを見る」を分ける | （画面の動きなので右の試験で見る） | tests/e2e/trial.test.ts |
| AT-095 | 目標がまだ無い今日を、0件・未生成・取得失敗と分ける | tests/unit/today-services.test.ts | tests/e2e/trial.test.ts |
| AT-096 | 送る前の文は会話ごとに分かれ、開き直しても残る | tests/acceptance/repeat-work.test.ts | tests/e2e/repeat-work.test.ts |
| AT-097 | 前回の依頼をもとに頼む。本人が送るまで会話は増えない | tests/acceptance/repeat-work.test.ts | tests/e2e/repeat-work.test.ts |
| AT-098 | 会話に出たサービスのリンクは、押したときだけ作業空間で開く | tests/unit/service-urls.test.ts | tests/e2e/repeat-work.test.ts |
| AT-099 | 案内から落としたファイルの名前の印で、最初の使い方が決まる | tests/unit/entry-mark.test.ts・tests/acceptance/service.test.ts | （Windows の実機で人が見る） |
| AT-100 | 「自分で手を入れたもの」は本人が選んだものだけ。コミットしただけは候補 | tests/acceptance/repeat-work.test.ts・weekly-review.test.ts | tests/e2e/weekly-review.test.ts |
| AT-101 | 「この仕事は終わり」と、片づいた数の分け方。0件の日に片づいたと言わない | tests/acceptance/repeat-work.test.ts | tests/e2e/repeat-work.test.ts・today.test.ts |
| AT-102 | 運営ダッシュボードのサービス別の人数。5人未満・読めないときは数を出さない | tests/acceptance/phase2-kpi.test.ts | （運営画面。受入テストで確かめる） |
| AT-076 | 運営ダッシュボードの KPI-15 が目標と並ぶ。中身は使わない | tests/acceptance/phase2-kpi.test.ts・send-to-sodateai.test.ts（計測） | （運営画面。受入テストで確かめる） |

手元での回し方は `npm test` と `xvfb-run -a node --test --test-concurrency=1 tests/e2e/<名前>.test.ts`（GitHub Actions は PR では動かない）。2026-12-13 の結果は「4. 記録」に書きます。

## 2. 本物とつないでの合格（一般公開の前に人が行う）

運営の Windows の PC に 1.0.0 の配布物を入れ、本番の `operator.json` を `{"disabledSignin":[],"openServices":["sodateai"],"openPhase2":true}` にして（`latest.json` を置く前なので、ほかの人には出ない）、本物の SODATEAI・RE:IT アカウントの試験用の会員で次を確かめます。TSUGIMO の分は、TSUGIMO を開けるまで閉じたままでかまいません（D-56④）。

- [ ] AT-023：作業セットを保存→アプリを開き直して開く。SODATEAI の関連画面が作業空間に出る。契約の無い会員では見るだけになり理由が出る
- [ ] AT-024：週のふりかえりを開いただけでは SODATEAI に何も届かない。AI だけで完了した依頼は候補に出ない。設定の「連携の同意」に RE:IT アカウントの状態が出る。「変える」で RE:IT アカウントの `/links` が既定のブラウザで開く。SHISHOAI サービス（D1）に同意の行ができていない
- [ ] AT-025：今日の段取りの下に振り返りの誘いが出て、答える・今回はしないができる。同じ月に2回出ない。SODATEAI の運営画面の数字（API-ADM-21）の linkValue に答えが入る
- [ ] AT-027：API キーの人で、利用量の目安が出て、上限を小さくすると80%で知らせる
- [ ] AT-045：1週間使ったあとの週のふりかえりの数字が、会話の一覧と一致する。文章のまとめは「まとめる」を押したときだけ AI に頼まれる
- [ ] AT-046：AI だけで終わった依頼が候補に出ないことを確かめてから、週のふりかえりから1件送る。SODATEAI の「現実を映す」（SC-06）に候補として出る。送った本文にファイルの中身・顧客の個人情報が無い（SODATEAI の受け取りの記録で見る）
- [ ] AT-067：Skills をつくるで1つ作り、Claude Code と Codex の両方で呼べる。形の検証を通らない下書きは保存できない。API キーらしい文字列を入れると保存の前に知らせる
- [ ] AT-075：配布物（開発用の切り替えなし）で、`openPhase2` を true→次の起動で出る、false→次の起動で消える
- [ ] AT-076：運営ダッシュボード（`https://admin.reit-platform.com/admin`）に KPI-15・KPI-9 の数字と注記が出る。先に Secret `SODATEAI_STATS_CLIENT_ID`・`SODATEAI_STATS_CLIENT_SECRET` を置く（docs/production.md 3-6）

## 3. 脆弱性診断のやり直し（AT-029）

Phase 2 を入れた配布物で AT-029 と同じ観点の診断をやり直し、高・重大0件（D-47 で受け入れたものを除く）を確かめます。Phase 2 で増えた入口は次のとおりで、ここを重点に見ます。

- 作業セット（S6）：保存したフォルダ・指示・関連画面の URL を開くとき、作業フォルダの外やサービスのオリジンの外を開かない（`workset.open`、openServiceUrl）
- 連携の同意（S7）：RE:IT アカウントあての鍵の宛先（resource）、`/links` を開くときのオリジンの確かめ（openAccountPage）、401・つながらないときにログインを消さない
- SODATEAI へ送る（S5・S8）：送る中身が前・後・理由・答えだけであること、SODATEAI あての鍵が SODATEAI のオリジンにだけ行くこと、同じ eventId の扱い
- Skills をつくる（S4）：書きかけの保存場所、鍵らしい文字列の知らせ、検証を通らないものを入れない
- 利用量（S3）：AI の資格情報を読まない・保存しないこと（金額は SDK の返す値と同梱の値段だけ）
- 運営ダッシュボード（S9）：Access の通行証が SODATEAI のオリジン以外へ行かない（転送に従わない）、注記の表示の逃がし
- `operator.json` の `openPhase2`：壊れた・true でない値では閉じたまま

自動のセキュリティの点検（`npm run lint` の check-security）と、各スライスのセキュリティレビュー（S6〜S9 は指摘0件）は済んでいます。診断は人またはその道の人に頼み、結果は docs/verification/ に残します。

## 4. 記録

- 2026-12-13：S1〜S9 を main にマージ（PR 44・46・48・49・50・51・52・53・54）。`npm test` は既知の環境の失敗3件（SEC-016 の Git 突き合わせ・分けた会話のルール・孫のプロセス）だけ。Phase 2 の画面の試験の結果は下の行
- 2026-12-13 Phase 2 の画面の試験（8本）：12件すべて合格（work-sets・link-consent・reflection・usage-estimate・weekly-review・grow-send・skill-maker・open-services）
- 2026-12-22 目的から始める初回体験（D-69、`5ba2d7c`）を Windows の実機で確かめた（Windows 11 Home 26H2 26300.10251、拡大率 125%、Node 24.22.1、18:17〜18:27 JST）：`npm test` 460件は合格 454・失敗 0・飛ばした 6（リンクを作れない SEC-015・044・047・049 の4件と、ほかのリポジトリが要る応答例の照合2件。後の2件は Linux で合格）。画面の試験28ファイル122件はすべて合格。1回目（`a609c20`、同日 17:44〜18:03）では画面のずれなどが見つかり、直した。本物の AI、本番のサービス、配布物、Mac は未実施
- 2026-12-22 二度目の仕事を前回から始める（D-70、`322f3cf`）を Windows の実機で確かめた（Windows 11 Home 10.0.26300、Node 24.22.1、19:26〜19:48 JST）：単体・受入 477件は合格 471・失敗 0・飛ばした 6。画面の試験 122件は、落ちた5件を流し直して合格 121・**失敗 1（AT-042）**。
  - AT-042（起動から手前の1枚まで1.5秒、遅い PC と取り違えない）は、直す前の main（`1a5722a`）でも同じ日に5回とも落ちた（この PR では5回とも落ちた）。手前の1枚は 911〜1638ms。同じ PC の 18時台の試験では合格しているので、PC の忙しさで変わる。**判定の前に見直す**
  - AT-026 は1回だけ落ち、そのあと7回合格。原因は分かっていない
  - AT-099：本物のインストーラ（1.0.0）で、`-sodateai` の付いた名前なら `sodateai`、印の無い名前で入れ直すと `unknown` になった。中身の SHA-512 は同じ。**入れたアプリを起動して、専用モードで開くところは未検証**
  - アンインストールのあと、`%LOCALAPPDATA%\shishoai-updater` にインストーラの写し（約114MB）が残る。見直す
- 2026-12-22 上の2つを直した（`a8306a8`、同じ PC、22時台〜）。D-70 の上の記録のうち、「判定の前に見直す」「見直す」と書いた2つと、AT-099 の残りが対象
  - AT-042：直す前の main（`c88bd8b`）で起動を8回記録すると、7回が「遅い PC」と判定された。手前の1枚の前後に 0.3〜0.7 秒の止まりが2回ほど入り、そのあとは毎秒120コマで安定していた（平均で決めていたので取り違えた）。判定を直したあとは5回とも合格し、手前の1枚は 691〜836ms。合格した回の PC の使用率は 8〜19% で、落ちた日の混みぐあいとは同じでない。
  - 止まりの中身：窓が出たあとの、GPU の描画の部品の組み立て（D3DCompile）が主。試験は毎回まっさらな保存先で起動するので、いちばん重い形。記録を取りながらの4回のうち1回は、画面の周期の問い合わせと GPU の処理が約0.5〜0.6秒止まり、手前の1枚が 1452ms だった（1.5秒の基準まで余りが少ない）。コードでは直していない
  - アンインストール：本物の作り方のインストーラで入れて外すと、`shishoai-updater`・入れた場所・ショートカット・登録が残らず、データの172ファイルはそのまま。`--updated`（入れ替え）では写しを残す。**全員用に入れた形と、エクスプローラーから手で入れて外す形は未検証**
  - AT-099：`-sodateai` の名前で入れたアプリを起動すると、選ぶ画面を出さずに SODATEAI の専用モードで始まった（2回とも）。本物のデータに触れないよう、保存先などを環境変数で変えられるようにした検証用の配布物を使った。**公開する配布物そのものでの起動は、判定（2・3）で確かめる**
- 2026-12-22 サービスの画面を読み込めないときの案内（SC-05・06 の MSG-E-031。設計書にあって作られていなかった。`2a7d95c`）を同じ PC で確かめた（23:37〜23:40 JST）：関わる画面の試験7ファイル53件はすべて合格。だれも聞いていないポートに向けると、0.3〜0.9 秒で案内と「もう一度つなぐ」が出て、サーバを立ててから押すと画面が出た（3回とも）。本番のサービスでは未検証
- 2026-12-23 作業空間の切り替えの演出（サイコロの面が回る。FR-12・NFR-9・AT-048。要件と設計書にあって作られていなかった）を同じ PC で確かめた（`c29bf13`、内蔵画面 120Hz、偽のサービス）：押してから回り終わるまで 313〜463ms（5回・45回転、上限 500ms）。回っている間のコマは中央 8.3ms・95% 8.6ms。`npm test` 483件は合格 477・失敗 0・飛ばした 6。workspace-switch・workspace-bridge・today の画面の試験は5回ずつすべて合格
  - **残っていること**：起動してから初めて「今日」を開くときだけ、大きく止まることがある（`4b34363` で最大 432ms のコマ。この1回は約 0.7 秒で、0.5 秒を超えた）。直す前の main でも、初めて「今日」を開くと 125〜350ms 止まる。試験は 95% で見るので、この1回の止まりは不合格にならない
  - 本物の SODATEAI・TSUGIMO の画面での切り替えは未検証
- 2026-12-23 上の「残っていること」のうち、初めて「今日」を開くときの止まりを直した（`39e82d6`、同じ PC）。原因は、GPU の描画の部品（角丸・円・光など）を押した瞬間に十数個まとめて組み立てていたこと。起動のあとに下書きをほぼ透明で描いて先に済ませる（`today-warm.ts`）
  - 初めて「今日」を開いたときのいちばん長い止まり：まっさらの保存先で 67〜192ms・回さない設定で 225〜325ms だったのが、15回起動して中央 25ms（9〜108ms。75ms を超えたのは1回）
  - 代わりに、起動から約1秒のあいだに 33〜108ms の止まりが数回入る。その間に押しても 24回とも 0.5 秒以内に回り終わった
  - **残っていること**：切り替えの試験5回のうち1回だけ、TSUGIMO から SODATEAI へ戻るときに 627ms かかった。原因は分かっていない。前に記録した約 0.7 秒の回は再現していない。Mac・ほかの GPU・奥のカードが並ぶ状態は未検証
  - `npm test` 483件は合格 477・失敗 0・飛ばした 6。関わる画面の試験 44件はすべて合格

## 5. 一般公開の日に

1. 0〜3 がすべて済んだことを確かめる
2. クラウド（apps/cloud）を先に配る（新しい計測の種類を受けられるようにする）
3. 1.0.0 の配布物を作る：docs/production.md の 5・6 を、この判定（2・3）の前に通しておく
4. `operator.json` が開いた形になっているのを確かめる（判定で開けたままなら変えない）。`disabledSignin` と `openServices` は消さずに残す。例：`{"disabledSignin":[],"openServices":["sodateai"],"openPhase2":true}`（`openServices` を空にすると SODATEAI が閉じ、それを使う Phase 2 の機能も出ない）。次の起動から Phase 2 が出る
5. SODATEAI を公開したあとに、docs/production.md の 7 を通す（最後に置く `latest.json` で公開になる）

## 残っている仮置き（判定の前に決めるか、仮置きのまま出すかを運営者が決める）

- OQ-51 両方の AI に同じサービスの鍵を渡すときの種類（other で1つ）
- TSUGIMO の AI の登録名 `tsugimo-ai`（D-58⑥、OQ-48）
- 週のふりかえりの「自分で手を入れたもの」の数え方（元に戻したものと、本人が「自分で直した」と選んだもの。D-70⑤で決めた）
- 利用量の米ドルの目安と、Codex の値段（model-manifest の price、同梱は空）
- Skills をつくるの API の名前（設計書に無い）と、画面設計書の SC-20 シート
- 振り返り・作業セット・連携の同意の API の名前（API-RFL などを次の設計書で足す）
- 作ったスキルを運営へ送らない（OQ-46）
