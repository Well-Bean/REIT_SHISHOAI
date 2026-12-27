# 設計メモ

要件と決定事項（D-xx）は、リポジトリの外の要件定義書が正です。ここには、コードの形をどう決めたかだけを書きます。

## 全体の形

```
apps/desktop   Electron の殻（窓・フォルダ選択・Runtime の起動だけ）
apps/ui        画面。状態は AppStore、描画は ui-kit
apps/runtime   AI Runtime。127.0.0.1 の WebSocket で画面と話す
packages/core       どこでも使う小さな部品（ULID・ログ・後始末）
packages/contracts  API・エラー・データの形。画面と Runtime が同じ定義を見る
packages/providers  AI ごとの違いを吸収する Adapter
packages/ui-kit     UI の基本クラスと共通部品
resources      文言とスキン
```

## 広げるときに触る場所

| 足したいもの | すること | 守ってくれるもの |
|---|---|---|
| API | `contracts/methods.ts` に1つ、`runtime/handlers.ts` に1つ足す | 足し忘れは型エラー。認証・検証・許可・記録は共通で通る |
| AI | `ProviderAdapter` を継承し、本体の扱い方を `CliSpec` に書く | `tests/support/adapter-contract.ts` の共通テスト |
| 画面 | `UiScreen` を継承し、`phase()` と `renderReady()` を書く | 次の1手・読込中・空・失敗の見せ方がそろう |
| 押す・入れる部品 | `UiControl` を継承する | 無効・処理中の操作は基本クラスが止める |
| 重ねて出すもの | `UiOverlay` を継承する | Esc・フォーカスの移動と戻しは基本クラスが受け持つ |
| 一覧 | `UiCollection` を継承する | 見える行だけの描画とキー操作 |
| 後から足す動き | `Controller` を作る | 継承を深くしない |
| プロジェクトの目的 | `resources/presets.json` に1つ足し、`PRESET_IDS` に番号を足す | 作成の画面・検証・保存は共通で通る |
| 見た目 | `resources/skins` に1ファイル | 変数の不足と読みにくい配色はテストで止まる |
| 表の変更 | `runtime/migrations.ts` の末尾に足す | 既にある段は書き換えない |
| Skills の置き場 | AI の `ProviderAdapter.skillsFolder()` を書く | 入れる・更新・外す・ぶつかりの判定は `runtime/skills.ts` が共通で受け持つ |
| Skills の入手元（運営の配布・つく～る） | パックを作って `Skills.installFiles()` に渡す | 形の確かめ（`#core/skill-format`）と安全な書き込みは共通 |
| つなぐサービス（SODATEAI・TSUGIMO のように、ログインして作業空間に出すもの） | `contracts/desktop-link.ts` の `SERVICE_IDS` と `SERVICE_DEFINITIONS` に1つずつ足す（名前・オリジン・戻り先・流入元・有料契約の項目名） | URL・戻り先・今日・利用状態の確かめは `ServiceRegistry` が共通で受け持つ。`tests/unit/desktop-link.test.ts` が全サービスを同じ試験で回す |

継承は「UiElement → 種類ごとの基本クラス → 部品」までにします。

共通の入口（SQLite・子プロセス・ログ・描画）を通らない書き方は、`npm run lint` が止めます。

## 選んだもの

- **UI は Custom Elements と DOM だけ**。lit-html や React も考えましたが、低い層の API で作り基盤を自分で持つ方針に合わせました。その分、描画（`vdom.ts`）と共通テストは自分で守ります。
- **AI の文は HTML として読まない**。Markdown は `#ui-kit/markdown` が決まった部品（見出し・段落・太字・斜体・取り消し線・コード・囲み・一覧・引用・表・区切り線）にだけ直し、文字はテキストノードで入れる。HTML の書き方は文字のまま。リンクと画像は文字と URL を並べるだけで、押しても移らず画像も読み込まない。Trusted Types でも HTML の差し込みを禁じています。
- **会話はイベントの積み重ね**。`thread_events` は追記だけで、書き換えは DB が断ります。
- **許可は Runtime が判定する**。画面は答えを送るだけです。開いた直後の Enter や押しっぱなしでは許可になりません。
- **AI の本体は本人が入れたものだけを動かす**。Codex は app-server と JSON-RPC で、Claude Code は公式 SDK に本体の場所を渡して話します。SDK は devDependencies に置き、JS だけを束ねます。本体が `dist` に入るとビルドが止まります（AT-057）。
- **AI には必ず許可を聞かせる**。Codex は `untrusted`、Claude Code は PreToolUse の「ask」を使います。本人の設定で許してあるコマンドも、こちらの許可を通ります（本物で確認済み）。
- **コマンドは「囲い」の有無で扱いを変える**。OS のサンドボックスの中で動くと分かるものだけ「任せる」で自動で進めます。Claude Code のコマンドと Windows のコマンドは毎回聞きます。許可したスクリプトが中で何に書くかまでは分かりません。
- **作業フォルダの外の道具は、聞いて許す**（D-79）。スキルの道具（Blender を動かすスクリプトなど）は作業フォルダの外にあるので、外を使うコマンドは、使う場所を見せて許可の画面で聞く（「任せる」でも）。外に書くコマンド・鍵の置き場・「読むだけ」・横の窓の会話は、聞かずに断る。本人が「続けて使う」を選ぶと、置き場をプロジェクトの `tool_places` に覚える。聞かずに進めるのは、`tool-places.ts` の `staysIn` が文だけで読み切れる形（覚えた置き場の道具を1つ動かす・置き場のファイルを読む）だけで、つなぎ・変数・差し替えのある形や、削除・送信などの言葉があるものは、覚えていても聞く。広すぎる場所（ホーム・ドライブの根・OS の中）は `placeOf` が覚えさせない。
- **Codex に本人が入れた MCP の道具も、毎回聞かせる**（D-79）。Codex は「読むだけ」と名のる道具と、本人の設定で許した道具を聞かずに動かすので、会話の設定で `default_tools_approval_mode: prompt` を渡す（`codex.ts` の `alwaysAsk`）。プラグインの中の MCP は本人の設定の一覧に出ないので、まだ効かない。
- **API キー**は OS の資格情報ストアだけに置き、起動する AI の環境変数で渡します。Codex には `-c` の設定で渡すので、本人のサインイン（`~/.codex/auth.json`）は変わりません。
- **子プロセスは `ProcessManager` だけが作る**。止めるときは孫まで止めます。
- **AI Runtime が落ちたら起こし直す**。60秒に3回まで。画面はつなぐたびに場所と秘密を聞き直します。
- **モデルの選択は2つの一覧を合わせる**。AI から取った一覧と `model-manifest.json` を `models.ts` が合わせ、画面はそれだけを見ます。消えたモデルは、送るときに既定へ戻して記録します。
- **ルールは作業フォルダの `AGENTS.md` が正**。DB には持ちません。保存のときに中身のハッシュを比べ、外での変更を見つけます。
- **別の AI で続けるときは、記録から要点を作る**。要約のために AI を呼びません。
- **会話ごとの作業ツリーは、アプリのデータフォルダに置く**。消すとき、取り込んでいないコミットがあるブランチは残します。
- **外への通信は `http.ts` だけ**。応答は上限まで読んだらやめる（`readText`）。
- **開いたフォルダの AI 設定は読み込まない**（SR-6）。Claude Code は `settingSources: ['user']` にし、Codex は作業フォルダを「信頼していないプロジェクト」として開く（`codex.ts` の `untrusted`）。どちらもルールのファイルを自分では読まないので、ルールの文だけを `rules.ts` の `rulesForPrompt` が読んで指示に添える（Claude Code は `CLAUDE.md`・`AGENTS.md`、Codex は `AGENTS.md`）。確かめるのは `tests/real/folder-settings.test.ts`。
- **Git の置き場があるフォルダは、最初に1度だけ信頼を聞く**（SR-6、D-43・D-44）。`git-trust.ts` の `findMarkers` が開いたフォルダから一番上まで、`findNestedMarkers` が開いたフォルダの下（探し直しは、フォルダの時刻が変わった所だけ読み直す。`.git` の中も含む。.git の中の HEAD は、Git が置き場として使える形〔commondir か、objects と refs の両方〕のときだけ数える。もとを指す作業ツリーの置き場は数えない。名前が .git のものはいつも数える。リンクはたどらず、2万フォルダまで。超えたら聞く側）を、`.git` か `HEAD` という名前があるかだけで見る（中身は読まない。D-45）。あれば、信頼するまで Git の入口（`git.ts` の `run`・`must`）・AI を動かす前（`orchestrator.ts`）・ターミナルを開く前（`terminals.ts`）・比べる・作業ツリーを分ける前で止める（ERR-133）。`inspectGit` は Git を動かさずに置き場の設定とフックを読み、害がないと分かっている項目のほかを、聞く画面の材料にし、信頼の鍵にも混ぜる（指定が変わったら聞き直す）。見落としがあっても聞かずに動くことにはならない。AI の作業の途中は、アダプタの `stepDone`（Codex のコマンド・ファイル変更の完了）と許可を聞く前に、`orchestrator.ts` の `#stillTrusted` が `recheck` で探し直し、信頼していない鍵になっていれば AI を止める（D-46）。AI 本体の環境には `ai-connections.ts` の `withGitGuard` で `GIT_CONFIG_PARAMETERS` に `safe.bareRepository=explicit` を足す。鍵はフォルダの本当の場所と、そのフォルダと下の置き場の中身の鍵から作り（`trustKey`。下を探した結果は3秒使い回す）、`trusted_git_configs` に覚える。`git.trust` は画面に出したときの鍵と今の鍵が同じときだけ覚える。SHISHOAI が作った作業ツリーは `trustOwn` で聞かずに信頼する。SHISHOAI の Git は、サブモジュールの中では動かない引数で動かす。画面は `app-store.ts` の `run` が ERR-133 を受けて「信頼しますか」を出し、「信頼する」で止めていた操作をやり直す。
- **後で確認なしに動くものの置き場**（`.git`・`.claude`・`.codex`・`.mcp.json`・`AGENTS.md`・`CLAUDE.md`・`.github`・`.vscode` など）は `permission.ts` の `GUARDED_NAMES` の1か所で決める。ここへの変更は「任せる」でも毎回聞く。「この会話では続けて許可する」はファイルの変更だけ（`canRemember`）。
- **AI に読ませないファイル**：Claude Code には読み書きの禁止として渡します。Codex には指示として渡すだけで、強制はできません。
- **変更前の状態は、依頼のたびに丸ごと記録する**。Git のフォルダでは隠し参照に、ほかはアプリのデータフォルダに置き、30日で片づけます。本人のブランチ・履歴・ステージは変えません。依頼の間に本人や別の会話が同じフォルダで変えたファイルも、その依頼の変更に数えます。
- **元に戻すのは、全部か何もしないか**。その後に別の変更を受けたファイルが1つでもあれば、止めて知らせます（MSG-E-022）。
- **Git は本人が押したときだけ**。確認画面を通し、push の前に送り先を出します。送り先に書かれた名前やパスワードは画面に出しません。Git の資格情報は読みません。
- **ターミナルは人だけが使う**。AI の鍵を除いた環境で起こし、入出力は保存もログもしません。つないだ画面が切れたら終わります。画面が受け取った量を `terminal.ack` で返し、たまりすぎたら出力を止めます。打鍵は1秒100回の制限に数えません。
- **`node-pty` は `terminals.ts`、`@xterm/xterm` は `terminal-view.ts` だけ**（境界チェックで守る）。node-pty の Windows の終わり方には不具合があるので、プロセスは `taskkill` で止め、非公開の `_agent` で後片づけをします。xterm が作る style 要素と style 属性は CSP に止められるので、adoptedStyleSheets と cssText に置き換えます。どちらも版を上げるときは `terminal.test.ts` と `tools.test.ts` を通してください。
- **Skills はコピーで入れ、自分が入れたものだけを触る**（D-35、SR-20）。リンクは Windows で権限が要るので使いません。入れた中身の印（SHA-256）を `installed_skills` に持ち、置き場の中身と合わないもの（本人が書き換えた・ほかの道具が入れた）は上書きも削除もしません。一時フォルダに書いてから入れ替えるので、途中で失敗しても前の版が残ります。
- **zip は自前で読む**（`runtime/zip.ts`、`node:zlib` だけ）。中央ディレクトリを正にして、登り・絶対パス・リンク・暗号化・大きすぎる・大文字小文字だけ違う名前を、書く前に断ります。
- **ChatGPT から書き出した Skills** は name が `instructions` なので、名前を直してから入れます。説明が決まり文句（Default instructions for the … plugin.）なら、`plugin.json` の紹介文と話しかけ方の例から作り直します（そのままだと AI がいつ使うか判断できない）。
- **SODATEAI と TSUGIMO は同じ約束でつなぐ**（要件 3.1.5.1、D-51）。サービスごとの差は `desktop-link.ts` の定義だけに書き、作業空間で開いてよい URL・ログインの戻り先・今日・利用状態は `ServiceRegistry` を通して確かめる。TSUGIMO の定義は仮置き（`settled: false`、OQ-48）で、試験は約束どおりに応える偽のサービス（`tests/support/fake-partner.ts`）で行う。
- **RE:IT アカウントとサービスの呼び出し**（D-28・D-51・D-58）。ログインは `account.ts` だけが持ち、更新用の鍵は資格情報ストア（`reit-account:refresh`）に置く。ログインの鍵（登録名 `shishoai-desktop`、戻り先は `127.0.0.1` のループバック）は RE:IT アカウント自身と配布の置き場にだけ使い、ログインのときに両方を `resource` に並べておく（RE:IT アカウントは取り直しのときにログインで許した対象しか選ばせない）。SODATEAI・TSUGIMO を呼ぶ鍵は `service-links.ts` の「本体の接続」：サービスごとに確認コード方式で、そのサービスの AI の登録名（`link.clientId`、SODATEAI は `sodateai-ai`）・範囲 `read write`・種類 `shishoai`・端末名（PC の名前）で取り、更新用の鍵は資格情報ストア（`reit-service-link:<サービス>`）、使う鍵はメモリだけに置く。作業空間からログインしたときだけ、そのままそのサービスの「つなぐ」の画面をブラウザで開く。ほかのサービスは、本人がその画面か設定で「つなぐ」を押したときだけ（D-69⑦）。取り直せない・取り直しても断られたら接続が切れたとして鍵を消し ERR-136（もう一度つなぐ）。ログアウトで本体の接続も取り消す。SODATEAI・TSUGIMO を呼ぶのは `service-client.ts` だけで、サービスの名前を知らない（定義は `desktop-link.ts`）。サービスに断られたら鍵を1回だけ取り直す。利用状態は表示のための写しを `service_status` に残し、ログアウトで消す。
- **作業空間の画面**（FR-14・16・20、D-51⑤⑥、約束1）。SODATEAI・TSUGIMO の Web 画面は `apps/desktop/src/service-views.ts` が、窓の上のトップレベルの画面（iframe にしない）として出す。サービスごとに別のセッションで、許可はすべて断る。preload は、定義で `workspaceBridge: true` のサービス（いまは SODATEAI だけ）にだけ、作業空間の橋渡し（下）を渡す。移れる場所は `ServiceRegistry.navigation` だけが決める（同じサービスは中で開く、もう一方は作業空間ごと移る、ほかの https は既定のブラウザ、それ以外は開かない）。ログインの戻り `shishoai://<サービス>/callback` は code・state だけをそのサービスの画面に渡す。画面を読み込めないとき（つながらない・5xx。画面設計書 SC-05・06 の PT）は、殻がその画面を隠し、SHISHOAI の画面が同じ場所に MSG-E-031 と「もう一度つなぐ」を出す。読み込み直すのは、押したとき・作業空間を開き直したとき・ネットが戻ったときで、場所は殻が覚えていて画面からは受け取らない。0.1.0 の配布物には入れて閉じておき、運営が `/operator.json` の `openServices` でサービスごとに開ける（D-53）。AI Runtime が取り直した値を `open-services.json`（アプリのデータの場所）に写し、殻と Runtime は起動のときにそれを読む。閉じたサービスは `ServiceRegistry`（`all()`・`ofUrl()`・戻り先）・問い合わせ・AI に渡す鍵・使い方・今日のどこにも出ない。開け閉めは次の起動から効く。
- **使い方と専用モード**（FR-12・40・41、2.4.10）。出す使い方は `usage_settings`（1行、版が1のままなら未決定）に持つ。殻が入口の印（配布物はインストーラのファイルの名前から。`apps/desktop/src/entry-mark.ts`。開発と試験は `SHISHOAI_ENTRY`）と Phase 1b かを `connection()` で画面に渡し、画面が `usage.init` で初回の使い方を決める。入口が分からなければ SC-14 を1度だけ出す。SODATEAI か TSUGIMO の1つだけなら専用モードで、切替・はじめるの手順を出さず、題名をサービス名にする。サービスの画面は HTML より手前に出るので、確認の窓を出している間は隠す。
- **AI とサービスをつなぐ**（FR-54、約束4、SR-19）。`ai-grants.ts` が、サービスごとに確認コード方式（RFC 8628）で、そのサービスの AI の登録名（`link.clientId`）・Skills の範囲（`link.aiScopes`、SODATEAI は read write job assess、TSUGIMO は read write job approve customers:read customers:write。認証サービスはそのサービスに登録の無い範囲を外す）・AI の種類（1つならその AI、両方なら other、OQ-51 仮置き）・端末名を名のって別の鍵を取り、ホームの下の `~/.reit/credentials/<サービス>.json`（フォルダ 0700・ファイル 0600）に置く。SODATEAI・TSUGIMO の Skills とサービスの道具（SODATEAI の CLI、D83）はこのファイルを読み、使う鍵が切れたら `tokenEndpoint`・`clientId`・`refreshToken` で自分で取り直す。取り消しは認証サービスで無効にしてから PC から消す。SHISHOAI のログインの鍵は AI に渡さない。置き場の場所と形は仮置き（OQ-48）。
- **届いた Skills**（FR-17・FR-57、約束7、SR-21）。`skill-offers.ts` が、ログイン中に起動時・ログインしたとき・1日1回、配布の置き場（`SKILLS_DIST`、仮置き OQ-44）の目録を取る。配る相手は all と、約束2で有料契約と分かったサービスだけ。入れる前に SHA-512 と運営の Ed25519 署名を確かめ、合わなければ何も書かない（ERR-165）。書き込みは `Skills.installFiles()`（入手元 operator、版は `installed_skills.release`）。契約が切れると目録から外れて更新だけ止まり、入れたものは残す。本人が同じ名前を入れていたら知らせない。公開鍵が空のあいだは何も届けない。
- **作業空間の切り替え**（FR-12、NFR-9、2.4.3、AT-048）。下の切替と ⌘／Ctrl＋1〜3 は `app-shell.ts` の `#switchTo` を通り、サイコロの面が回って次の面が正面に来る。面の置き方と回し方は `packages/ui-kit/src/cube.ts` の `turnCube`（ブラウザの View Transitions）が1か所で決め、動かすのは transform だけ。下の切替は `page.css` の `view-transition-name` で面から外して動かさない。サービスの画面は窓の上に重ねた別の画面で HTML といっしょに回せないので、離れるときに写し（`ServiceViews.snap`、メモリの中だけ・保存しない）を撮って面に貼り、止まってから本物を出す。まだ写しが無いサービスは名前の面で回す。最初の1回が GPU の用意で引っかからないよう、起動のあと手が空いたときに `warmCube` で先に用意し、始まりが遅れた回は遅れた分だけ速く回して0.5秒に収める。続けて `today-warm.ts` が、今日の段取りと同じ見た目の下書きを実寸・ほぼ透明で4段に分けて描き、初めて開くときの GPU の部品の組み立て（まとめて来ると 0.1〜0.4 秒止まる）を先に済ませる。今日の段取りの見た目（丸・光・影・動き）を変えたら、下書きにも足す。動きを減らす設定・遅い PC（`frame-pace.ts`。今日の段取りと同じ印で、回っている間のコマでも測る）では回さない。キーは `contracts/workspace-keys.ts` が決め、サービスの画面の中で押したものは殻が画面に知らせる
- **作業空間の橋渡し**（FR-33、AT-026。SODATEAI 要件 v2.18 D86）。`apps/desktop/src/service-preload.ts` が `window.shishoaiWorkspace = { version: 2, service, requestAi(requestId), openAiLink(), onShow(listener), onDraftChanged(listener), draftSaved(draftId, version), openAiPanel(topic) }` だけを凍らせて出す（サービス名は殻が `additionalArguments` で渡す）。殻は、橋渡しを渡したサービスの画面の一番上の枠で、そのサービスのオリジンを出していて、その作業空間が前に出ていて、窓がフォーカスされているときだけ受ける（`ServiceViews.bridgeOf`。断ると画面には false）。依頼の ID は ULID だけ、同じ依頼は動いている間1回、続けては2秒あけ、1時間に10件まで（`workspace-bridge.ts` の `RequestGate`）。「AI とつなぐ」を開く頼みも5秒あける。受けた依頼は SHISHOAI の窓の画面に知らせ、画面は AI からそのサービスを使う許可（FR-54）があれば今のプロジェクトに新しい会話を作って依頼の番号を添えて頼む（権限はプロジェクトの設定のままだが、「任せる」は確認してから実行に下げる。`thread.create` の `fromService`）。許可が無ければ設定の RE:IT アカウント、プロジェクトが無ければ作業フォルダを開く画面へ案内する。サービスに送るのは何も無い（AI がサービスの Skills で取りに行く）。`scripts/check-security.ts` が、決めた橋渡し以外の preload を渡していないかを見張る。
- **横の「AI と話す」窓**（FR-61・62、D-71、SC-05。いまは定義で `sidePanel: true` の SODATEAI だけ）。画面は `apps/ui/src/side-panel.ts`、覚え（会話・AI・モデル・開いているか）は Runtime の `panels.ts`、AI に渡す決まった5つの道具は `panel-tools.ts` にある。道具はサービスの API を、その会員の AI の鍵で呼ぶだけで、試す・記録する・スキルにする・書き出すの道具は無い（決める操作は、サービスの画面で本人が押す）。Claude Code にはプロセスの中の道具として、Codex には 127.0.0.1 の MCP として、同じ定義を渡す。AI が画面を開いた・下書きを書いた知らせは、画面の `tellService` → 殻（`newsOf` で形を確かめる）→ 橋渡しの `onShow`・`onDraftChanged` の順に渡り、名前・ID・版の数だけを運ぶ。本人が右で直したときは `draftSaved` が逆向きに届き、次に AI が読むまで印を付ける。種類を足すときは `packages/contracts/src/dto.ts` の `PANEL_DRAFTS` に1つ足す。
- **体験と契約への導線**（FR-18〜20、SC-05・06）。作業空間の上の帯に、ログインの前は無料の始め方、体験中はサービスが返した残りと「体験を続ける」（サービスの最初の画面）、体験の後は「作ったものを見る」を主に出す。契約の画面を開くのは控えめな「プランを見る」だけ（D-69⑧）。中身と判定はサービスが返したまま（D-27）、有料契約なら出さない。つながらなければ MSG-E-031 と「もう一度つなぐ」。「プランを見る」は殻が定義の `paths.checkout` を既定のブラウザで、「作ったものを見る」は `paths.results` を作業空間で開く（画面からはサービスの名前だけを渡す。場所は仮置き、OQ-48）。窓に戻ってきたら状態を確かめ直す。
- **目的から始まる初回体験**（FR-59、D-69）。目的の例と依頼の組み立ては `resources/first-run.json` と `packages/contracts/src/first-run.ts` だけに置き、画面と Runtime の両方がここから使う（依頼の文を画面に書き写さない。AI は呼ばない）。手順の覚えは `first_run`（1台に1行）で、作業がどうなったかは会話の状態が正。いまの段は `firstRunStage()` が決め、写しを持たない。フォルダ・プロジェクト・会話を作るのは `FirstRuns.start` だけで、本人が「この内容で始める」を押すまで何も作らない。会話を消すと書いた目的と依頼も消し、設定の「会話を消す」では `Database.scrub()` が記録のファイルの跡と `.bak` も片づける。
- **AI が作った Web ページの見本**（D-69⑤、SR-6）。`preview.ts` が、sandbox の枠・CSP・リンク外しで動かなくした写しをアプリの置き場に作って開く。会話の「開く」は今までどおり文字として開く。文章（.txt・.md）は `file.text` が中身を返し、画面の中で見せる。
- **`node:sqlite`**。まだ正式版の手前なので、`database.ts` だけに閉じ込めています。

## 開発と試験のときだけ効く環境変数

- `SHISHOAI_FAKE_AI=1`：テスト用の AI で動かす（2 なら2つ）
- `SHISHOAI_CLI_DIR`：AI の本体をこのフォルダだけから探す
- `SHISHOAI_DATA_DIR`：保存先を変える
- `SHISHOAI_SKILLS_URL`・`SHISHOAI_SKILLS_PUBLIC_KEY`：Skills の配布の置き場と署名の公開鍵（SPKI の DER を base64）を偽のものに向ける
- `SHISHOAI_HOME`：Skills の置き場（`~/.claude/skills` など）の基準のホームを変える

- `SHISHOAI_API_URL`・`SHISHOAI_SITE_URL`：SHISHOAI サービスの宛先を変える（試験は 127.0.0.1 の偽のサービスを使う）
- `SHISHOAI_ACCOUNT_URL`：RE:IT アカウントの宛先を変える（試験は `tests/support/fake-account.ts`）

- `SHISHOAI_PHASE_1B=1`：SODATEAI・TSUGIMO をどちらも開ける。`SHISHOAI_OPEN_SERVICES=sodateai`（カンマ区切り）なら選んだものだけ。どちらも無ければ、配布物と同じく `open-services.json` に従う（D-53）
- `SHISHOAI_NOW_OFFSET_DAYS=7`：Runtime の時計を日単位で進める（週のふりかえりの試験）。配布物では効かない
- `SHISHOAI_PHASE_2=1`：Phase 2（週のふりかえり・作業セット・Skills をつくるなど）を開ける。`0` なら閉じる。無ければ、配布物と同じく `open-services.json` の `openPhase2` に従う（D-56）

配布したアプリ（`app.isPackaged`）では、これらの環境変数をどれも読みません。サインイン方式の停止と Phase 1b を開けるサービス（D-53）、Phase 2 を開けるか（D-56）は、サービスの `/operator.json` で配信します（`docs/production.md`）。

## 設計書と違うところ（スライス5の時点）

- 画面への知らせは `{ type, data }` で包む。
- ルールの長さは100,000文字まで（画面設計書は50,000）。外での変更は、日時と大きさではなく中身のハッシュで見つける。
- `model_catalog` に `available` の列を足した。`thread.inspect` を足した。`thread.setModel` に版は付けない。
- SC-18 の初期設定は見せるだけで、変えるのは作った後の SC-19。使われているフォルダを選ぶと、MSG-E-009 の下に「そのプロジェクトを開く」を出し、そのプロジェクトの最近の会話を開く（`folder.inspect` の `usedBy` は名前だけでなく `{ id, name }` を返す）。
- `changes.get` は、記録のある依頼の番号（`turns`）も返す。`terminal.ack` と `thread.setPane` を足した。
- 「元に戻す」はファイル1つずつではなく、依頼の前の時点を選んで戻す。
- 「任せる」の注意は、初めてだけでなく選ぶたびに出す。
- ログは Runtime のデータのフォルダの `logs/runtime-日付.log` に日ごとに書き、7日より古いファイルは日が変わったとき（起動を含む）に消す。
- MSG-E-007 には Runtime が返した要求 ID を問い合わせ番号として添える（ログの `requestId` と同じ）。画面の側で切れたと分かったときは番号を出さない。MSG-E-016 の理由は `reason.ai_*`（本体が終わった・起動できない・失敗の知らせ・思わぬ問題）の4つ。AI が何かをし始める前に本体が終わった・起動できなかったときは、1回だけつなぎ直す（F-THR-11）。それでも止まったとき・し始めた後に止まったとき（二重に頼まないため）に、この文言を出す。
- SC-01（はじめる）は1つの画面にせず、最初の会話ができるまで上に手順（CMP-22 の `ui-steps`：計測の同意・AI を見つける・つなぎ方を選ぶ・最初の会話）を出し、中身は計測の同意（ダイアログ）・SC-02・SC-18 がそれぞれ受け持つ。「あとでつなぐ」は無く、AI が無くても普段の画面に入れる。
- API キーの長さは API設計書の20〜400文字に合わせた（画面設計書は1〜256）。
- 対応する版の下限（`resources/model-manifest.json`）は仮の値。古い版での確認はまだ。
- Skills（要件 v1.8 D-35・FR-56）は設計書 v1.6 に反映済み（API-SKL-01〜04、TBL-019、ERR-160〜163）。設定画面（SC-09）と「AI をつなぐ」の両方から開く。文言の ID は設計書が MSG-E-041〜043・MSG-W-014・MSG-I-033・034・MSG-C-016、コードは `skills.*` のキーのまま。外したときは記録の行を消す（要件 v1.9 D-38 で DM-21 を合わせた）。
- スキン：点検（`checkSkin`）は Runtime が読むときとビルドのときの両方で行う。取り下げたスキンの名前は ID を大文字にしたもの（同梱のスキンは名前＝ID の大文字、をテストで守る）。ライト／ダークの組（`alt`）は仕組みだけで、組を持つスキンはまだ無い（OQ-35）。`skins.list`・`skins.seen` を足した。
- ししょーの一言は `resources/persona/shisho.json` の組から選ぶ（AI は呼ばない）。「本人ではなく、ししょーらしさを示す AI」は設定の「応答のキャラ」に出す。キャラ設計 v0.4 で本人が確かめた言い回しのうち、Phase 1a に出す場面があるものを入れた（プロジェクトを作るとき・比べるとき・今日の段取りで手前の会話が失敗していたとき）。見た目は `parts/voice-line.ts` で揃える。
- ししょー版では、会話の依頼に話し方の決まり（`shisho.json` の `style`、D-40）を添える。Claude Code はシステムプロンプトへの追記（`append`）、Codex は `developerInstructions`。Orchestrator が設定のキャラから `TurnContext.style` を決め、コミットのメッセージの下書き・比べるのまとめには渡さない。続きの依頼（AI 側の会話を引き継ぐ）では、どちらの AI も最初の指示を使い続けて途中の追記が効かないため、依頼の前に `<話し方の決まり>` を添える（`withStyle`）。画面と記録には本人の依頼だけが残る。決まりには、本人の RAG のうち公開・機密なし・有効・確認済みの記録の写し（`shisho-records.json`、D-41）も入る。写しは `node scripts/persona-records.ts <RAG の SQLite>` で作り直す（家族の話・RAG の運用の記録は外し、名前は「ししょー」にする）。 話し方は声の強さで変わる（D-49）：`style` の `{speech}` の場所に、`speech` の `strong`（関西弁を土台に伴走）・`soft`（関西弁を土台に控えめ）・`off`（標準語）を入れる。
- 今日の段取り（SC-15）は、PC の中の会話（許可待ち→終わって未確認→前回の続き、前回の続きは2枚まで）だけ。SODATEAI・TSUGIMO・週のふりかえり・作業セットのカードは Phase 1b 以降。`today.record` の記録に題名は入れない。
- 2つの AI で比べる（SC-16）：`compare_runs` に `base_commit`・`adopted_commit` を足した（設計書の `before_checkpoint_id` の代わりに、採った中身を `refs/shishoai/compare/<id>` に残して戻す）。`ready` は記録せず、両方が終わっていれば `compare.get` が `ready` を返す。採ると、もう一方の会話と作業ツリーは消し、採った会話は手元のフォルダで続ける。改行の変換は利用者の Git の設定に従う。`compare.merge`（合わせて続ける）は、もう一方の答えと変更を先に読んでから選んだ方を採り、それを添えて選んだ AI に続けて頼む（返すのは `turnNo` と比べる）。`compare.summarize`（違いを言葉でまとめる）は、プロジェクトの既定の AI に読むだけ・許可は断る・新しいセッションで頼み、会話を作らない。まとめはイベントではなく `compare_runs.summary` に残し、`compare.get` でも返す。
- 速さ：最初の1枚は画面が開いてから0.6秒ほど（e2e で1.5秒以内を確かめる）。上がる動きは transform と opacity だけで、e2e で描く間隔を測る。長い会話を開いても遅くならないように、届いた記録は1コマ（16ms）分ずつまとめて画面に渡す。先行公開の合格条件（AT-012・013・042・049）は `tests/e2e/release.test.ts` で確かめる。速さの合否は手元の PC で決め、CI では数字を残すだけにする。

## 設計書と違うところ（スライス6）

- サービスの宛先は `api.reit-platform.com/v1`・`shishoai.reit-platform.com`・`admin.reit-platform.com`（取得済みのドメイン。要件 D-50）。`packages/contracts/src/service.ts` の `ENDPOINTS` にまとめた。
- 計測は、送るまで PC の中の `telemetry_queue`（日・機能・成否ごとの回数）にためる。`device_settings` に `first_chat_at`・`telemetry_delete_pending` を足した。
- 機能名に `character.shisho`・`character.plain`（起動したときのキャラ、F-TEL-01）を足した。
- 集計は表（`aggregation_runs`）を作らず、ダッシュボードを開いたときに数える。5件未満の数は出さない。
- ダウンロードの数え上げは `/download/(mac|windows)?arch=…&channel=…` で、日本時間の日ごとに数えてから配布物へ移す。
- MSG-I-022 から「2営業日以内に返事」の約束を外した（要件定義書 4.3 と食い違うため）。
- 運営の設定ファイル（`operator-config.json`）はやめ、サービスの `/operator.json` に替えた。モデル一覧と同じ1時間ごとに取り直す。
- 配布物：node-pty と鍵の保管の部品は asar の外。Electron の起動時の口（NODE_OPTIONS・`--inspect`・asar の外のアプリ）を閉じ、RunAsNode は .js の CLI のために開けている。
- サービスの D1 に `inquiry_daily`（日・通数だけ）を足した。問い合わせの1日の上限を数えるためで、中身・宛先・送り元は持たない。
- サービスの D1 に `inquiry_ip_daily`（日・送り元の仮の印・通数）を足した（SEC-005）。1つの送り元が全体の上限を使い切らないように、送り元ごとに1日5通までにする。送り元は、秘密の鍵（`INQUIRY_SECRET`）と日付で IP（IPv6 は /64）から作った16桁の印だけで、その日のうちしか使わず、翌日に消す。IP そのもの・中身・宛先は持たない。
- PC の中の DB に `trusted_git_configs`（本人が信頼した Git の設定の印）を足した。API に `git.trust`、エラーに ERR-133、文言に MSG-E-044・MSG-C-017 を足した（はじめ MSG-E-039・MSG-C-010 としたが、画面設計書でほかの文言に使っている番号だったので付け直した）。
- 匿名の端末 ID は、ULID と同じ形で時刻を含まない乱数（`randomId`）にした。
- ヘルプ（SC-12）の中身は `resources/help/ja.json`。検索は題と本文に全部の言葉が入っているものを出す。

## 抜け漏れの修正（2026-12-11、要件 v1.24・画面設計書 v1.7）

- 許可待ちが10分続いたとき（MSG-W-012）と、アプリが裏にあるときに会話が終わったとき（MSG-I-007）に OS の通知を出す（F-APV-04、`apps/ui/src/attention.ts`）。通知は preload の `notify` から殻（main）が出す。画面の許可の設定（`setPermissionRequestHandler`）は全部断るままにする。出せないときは1度だけ MSG-E-024。
- 設定の「データ」（SC-09 ⑬、F-SET-07）：`data.summary`（件数と大きさ）・`data.delete`（`threads`＝会話の全部、`today`＝今日の段取りの記録、`settings`＝設定を初めに戻す）。会話を消してもプロジェクト・フォルダ・ルール・作業ツリーは残す。進行中の会話があれば何も消さない（ERR-008）。設定を戻しても、計測の同意と匿名の端末 ID は変えない。週のふりかえりは Phase 2 で足す。大きさは記録の中身の長さの合計（目安）。API設計書 v1.8 で data.summary＝API-SET-09、data.delete＝API-SET-07。
- 今日の段取りの記録は、90日を過ぎたものを起動時と1時間ごとに消す（F-CHG-05）。
- 更新の「あとで」は、その起動の間だけ覚える（SC-15 EV-08、AT-001）。`device_settings.dismissed_version` の列は使わなくなった（消さずに残す）。
- オフラインの知らせ（SC-03 ⑳、MSG-I-001）は、トーストではなく、つながるまで出したままの帯にした（6秒で消えると、切れたままか分からないため）。
- 利用枠の上限で止まった会話（ERR-105）は、同じ AI の API キーを登録していれば、次の1手に「API キーで続ける」を出し、方式を切り替えて同じ依頼をもう一度送る（SC-03 EV-20）。
- 今日の段取りは、手前の1枚が出てからのコマの間隔を測り（0.7秒以上かつ20コマ以上。長くて2秒）、中央の値が毎秒40コマを割る PC ではその起動の間は平面の表示にする（FR-45、NFR-9。`apps/ui/src/frame-pace.ts`）。平均で決めないのは、速い PC でも起動直後は描画の部品の組み立てなどで 0.2〜0.8 秒の止まりが入るため。
- 運営ダッシュボード（SC-A1）は、期間（7日・30日・90日）とダウンロードの単位（日・週・月）を画面のリンクで選ぶ（`/admin?range=…&unit=…`）。

## 設計書と違うところ（Phase 2 S2 週のふりかえり、2026-12-13）

- 「自分で手を入れたもの」は、その週に本人がアプリで押したコミット・元に戻す（`git_op` の commit・revert）があった会話にした（仮置き）。アプリの外で直したものは数えられない。AI だけで終わった会話は入らない（AIR-9）。
- 片づいた依頼の数は、その週（PC の日付で月曜〜日曜）に AI が終えた回（`status` が completed のイベント）の数。失敗・止めた回は数えない。数字は開くたびに会話の記録から数え直し、変わったときだけ版を進める。会話を消すと、まだ書いていない週の数字も減る。
- `weekly_reviews` は ID（ULID）を主キーにし、`week_start` を一意にした。`own_edits` は `{threadId, projectName, title, commits, reverts, files, sentToSodateai}`（設計書の before・after は S5 で SODATEAI に残すときに本人が書く）。まとめ（summary）は `compare_runs.summary` と同じく暗号化していない（DB 設計書は「保存時暗号化」。PC の中の DB 全体の扱いと合わせて次の設計書で決める）。
- `review.get` に `open`（SC-17 を開いた印）を足した。開いた週は今日の段取りから外れる。今日の段取りのカードは先週に片づいた依頼が1件以上あるときだけ、奥に1枚。
- Phase 2 を閉じているあいだ、`review.get`・`review.summarize` は ERR-005 で断る。`data.delete` の `reviews` は閉じていても使える（開け閉めでデータは消えないので、消す手段は残す）。設定の「データ」の行は、開けているか、残っているときだけ出す。
- まとめは、片づいた数がいちばん多いプロジェクトのフォルダで、その既定の AI（使えなければ使える最初の AI）に読むだけで頼む。渡すのは数字・プロジェクト名・「自分で手を入れたもの」の会話の題名だけ。
- 週のふりかえりは1年で片づける（DM-16 の暫定の保持期間）。

## 設計書と違うところ（Phase 2 S3 利用量の目安、2026-12-13）

- 使用量は会話のイベントではなく、別の表 `usage_logs` に残す（会話のイベントの種類の制約を変えずに済むため）。API キー方式の依頼だけを残す。会話を消しても今月の合計は残る（`thread_id` は空になる）。
- 金額は米ドルの目安（仮置き）。Claude Code は Agent SDK が返す `total_cost_usd`（セッションの始めからの合計なので、前回との差を取る）。Codex は金額を返さないので、app-server の `thread/tokenUsage/updated` の `last` を足した量に、モデル一覧（`model-manifest.json`）の `price`（100万あたりの米ドル）を掛ける。同梱のモデル一覧には値段を入れていない（値段は変わるため、運営が配る一覧で足す）。値段が無いモデルは金額を「—」にする。
- 月の上限は AI ごとに `ai_connections.usage_limit_usd`（米ドル）に持ち、`ai.status` の `usageLimitUsd` で返す。決めるのは設計書に無い `usage.setLimit`（SC-02 の「月の上限を決める」）。80%を超えたら、その AI について起動ごとに1回トーストで知らせる。
- 目安の札（MSG-W-008）は SC-03 の入力欄の下に出し、押すと AI をつなぐ画面へ移る。SC-16（比べる）の目安はまだ出していない。
- Phase 2 を閉じているあいだ、`usage.estimate`・`usage.setLimit` は ERR-005 で断り、使用量も画面に出さない（記録は API キー方式なら閉じていても残す）。


## 設計書と違うところ（Phase 2 S4 Skills をつくる、2026-12-13）

- 画面設計書に SC-20 のシートがまだ無いので、要件（2.4.18・FR-58・SC-20 の4手）から作った。入口は SC-09 の「Skills」の「Skills をつくる」（Phase 2 を開けたときだけ）。次の1手は「下書きを作る」→「保存して入れる」→「会話へ」の1つずつ。
- API は設計書に無い `skills.draft`・`skills.keepDraft`・`skills.getDraft`・`skills.tryDraft`・`skills.saveDraft`・`skills.discardDraft`（次の API 設計書で API-SKL の番号を付ける）。保存は FR-56 と同じ `Skills.installFiles`（`source` は `maker`）なので、`installed_skills` に入り、更新・外すも同じ。
- 下書き・試すは、本人の AI に読むだけで、空のフォルダ（データの置き場の `skill-maker/`）で頼む。作業フォルダは渡さない。AI は既定の Claude Code（使えなければ使える最初の AI）。
- 書きかけ（DM-23：3つの答え・下書き・試した日時）は DB ではなくデータの置き場の `skill-maker-draft.json` に1つだけ置く（保存すると消え、本人が「書きかけを消す」で消せる。消すのは Phase 2 を閉じていてもできる）。
- 形の検証は FR-56 と同じ（name・description）に、50,000バイトの上限を足した。知らせるのは、秘密（`rules.ts` の SECRETS とパスワードの書き方）と個人情報（メールアドレス・電話番号）らしい文字列。知らせたときは、本人がチェックを入れるまで保存しない（API は ERR-008）。
- 作ったものは運営へ送らない（OQ-46 の仮置きのまま）。

## 設計書と違うところ（Phase 2 S5 SODATEAI に残す、2026-12-13）

- SODATEAI の受け口（約束10）は仮置きの `POST /api/v1/desktop/experiences`（OQ-50）。SODATEAI あての鍵（RE:IT アカウントの鍵、`resource` は SODATEAI のオリジン）で送る。本文は `eventId`・`sentAt`・`before`・`after`・`reason` だけ（`DesktopExperience`。SODATEAI 要件 v2.15 D81 の形。任意の `workType` は送らない）。ファイルの本文・ファイル名・作業フォルダ・プロジェクト名・会話の題名は送らない（AT-046）。
- `eventId` は `shishoai-<週の月曜>-<会話の ID>`。同じ週の同じ会話は送り直しても SODATEAI では1件。SODATEAI が 2xx を返したら送った印を付ける（SODATEAI は同じ eventId の2回目も 200。409 も受け取り済みとして扱う）。401 は鍵を取り直して1回だけやり直し、だめなら ERR-120。それ以外は ERR-121 で、自動で送り直さない。
- 理由が空は ERR-116（MSG-E-027、新設）。候補（`own_edits`）に無い会話は ERR-002。SODATEAI を開けていない（D-53）・Phase 2 を閉じている（D-56）ときは ERR-005。連打しても SODATEAI へは1回だけ送る。
- 欄の上限は、画面は SC-08 の 200・200・400 文字、Runtime は API-REV-03 の 500・500・1000 文字（画面の方が狭い）。
- SC-08 の「前」「後」の初期値は空（設計書は「AI の変更後」「本人の変更後」。ファイルの中身を画面に持ち込まないため、本人が要点を書く）。判子（CMP-16）は共通部品にせず、この画面に置いた。
- 送った印は `weekly_reviews.own_edits[].sentToSodateai`。数え直しても残る。

## 設計書と違うところ（Phase 2 S6 作業セット、2026-12-13）

- 作業セットは `work_sets`（TBL-102 ではなく新しい表。プロジェクトを消すと一緒に消える）。API は `workset.list`・`workset.save`・`workset.open`・`workset.delete`（API-WST-01〜04）。`list`・`save`・`open` は Phase 2 を閉じていれば ERR-005。`delete` は閉じていても消せる。
- 使えるのは「ログインしていて、開いているサービスのどれかが有料（`service_status` の写しの planStatus が paid）」のとき。無料・切れたときは消さずに見るだけにして、保存と開くは ERR-127（MSG-W-009、新設。理由 `no_login`・`no_paid`）。契約の判定は最後に読んだ写しを使う（読み直しはサービスの画面と同じ時機）。
- 関連の画面は、開いているサービスのオリジンの URL だけ（利用者名・パスワードの入った URL は不可、ERR-002）。サービスを閉じたら、そのサービスの関連の画面は開かずに残す（直したときも消さない）。画面の在り処（ERR-115）は確かめない。
- 開くと、選んだプロジェクトで新しい会話を作り、よく使う指示を入力欄に入れる（送るのは本人）。関連の画面はサービスの作業空間に読み込むだけで前に出さない（`openServiceUrl(url, background)` を足した）。
- よく使う指示は暗号化しない（ふりかえりと同じく PC の中の SQLite）。今日の段取りに「よく使う作業セット」のカードを出すのはまだ（次の版）。
- 入口は会話の「その他」の「作業セット」（Phase 2 を開けていて、サービスが1つでも開いているときだけ）。画面の上限は SC-07 の名前40・指示2000文字、Runtime は名前60・指示4000文字・関連10件。

## 設計書と違うところ（Phase 2 S7 連携の同意、2026-12-13）

- 同意の正は RE:IT アカウント（D-56⑤）。`consent.status`（API-CNS-01）は RE:IT アカウントの `GET /api/links/status` を、RE:IT アカウントあての鍵（`resource` は RE:IT アカウントのオリジン）で読むだけ。口の場所と形（`{ items: [{ pair, on, usable }] }`）は RE:IT アカウントの FR-24 で決まった（OQ-API-11 は D-58⑤で閉じた）。知らない組は捨てる。401 は1回だけ鍵を取り直し、だめなら ERR-120。つながらない・形が違えば ERR-121。
- SHISHOAI は同意を記録しない・送らない。変えるときは RE:IT アカウントの `/links` を既定のブラウザで開く（殻の openAccountPage が RE:IT アカウントのオリジンか確かめる）。戻ってきたら本人が「読み直す」を押す。
- `consent.history`（API-CNS-02）は週のふりかえりの送った印から読む（送った日時は持たないので週だけ出す）。
- 画面は設定の「連携の同意」の行（SC-09 ⑩⑲）。Phase 2 を開けていて SODATEAI を開けているときに出す。SODATEAI と TSUGIMO の連携の状態は TSUGIMO も開けたときだけ出す。

## 設計書と違うところ（Phase 2 S8 振り返りの問い、2026-12-13）

- 問いは SODATEAI D81 の2つだけ（`applied_skill`・`link_value`）。画面設計書 SC-11 の「3つの問い」は2つにした（KPI-7 は SODATEAI の数字、D-56⑦。KPI-8 は TSUGIMO が自分で測る）。`link_value`（KPI-9）は SODATEAI と TSUGIMO の両方を始めた人にだけ聞く。答えは「はい・少し・いいえ」を選ぶだけで、自由記述は無い。
- 出すのは月1回まで（日本時間の月）。SODATEAI を開けていて、ログインしていて、SODATEAI を始めている（利用状態の写しの started）ときだけ。体験を終えた（写しの trial.hasResult）なら `trial_completed`、ほかは `monthly`。
- API は `reflection.get`・`reflection.answer`・`reflection.skip`（設計書に無い名前。API-RFL として次の版で足す）。答えは約束11（`POST /api/v1/desktop/reflections`）に `eventId`（`shishoai-reflection-<月>`）・`answeredAt`・`trigger`・`answers` だけで送る。PC には `reflection_marks`（その月に答えた・答えなかった）だけを残し、答えの中身は残さない。送れなければ印を付けず、もう一度答えられる。
- 画面は今日の段取りの下に小さな誘い（次の1手は変えない）と、SC-11 の画面。今日の段取りのカードの種類（CD-021）には足していない（today_logs の CHECK を作り直すことになるため）。
- 送るときの共通の決まり（401 は1回取り直し、409 も受け取り済み）は `ServiceClient.#post` にまとめた。

## 設計書と違うところ（Phase 2 S9 運営ダッシュボードの数字、2026-12-13）

- KPI-15（AT-076）は計測に同意した端末の数で出す。分母は「SODATEAI を開けてログインし、SODATEAI を始めている（利用状態の写しの started）状態で週のふりかえりを開いた」端末（`review.open`、同意して数えられた1回の起動で1回）、分子はそのうち期間内に送れた端末（`review.sent`）。送った中身は使わない。SODATEAI が受け取った人数（API-ADM-21 の desktopSenders）は参考として並べる。
- KPI-9 は SODATEAI の振り返りの答え（API-ADM-21 の linkValue）から。SODATEAI は月ごとに数えるので、期間にかかる月（終わりから6か月まで）をそれぞれ読んで答えを足し、名札に月を出す。受け取った人数は月ごとに並べる（足すと同じ人を重ねて数えるため）。「はい」÷（はい＋少し＋いいえ）。どれかが5人未満（null）なら出さない。KPI-7 は SODATEAI が道具の使い直しで測る（D-56⑦）ので数字は出さず、SODATEAI の運営画面を案内する。KPI-8 は TSUGIMO を開けるまで出さない。
- SODATEAI の数字は、ダッシュボードを開いたときにその場で読む（JOB-07 の funnel_daily はまだ作っていない）。Cloudflare Access のサービス用の通行証（`SODATEAI_STATS_CLIENT_ID`・`SODATEAI_STATS_CLIENT_SECRET`、wrangler secret）を見出しで渡し、転送には従わず（`redirect: 'manual'`、3xx は読めなかった扱い）5秒で打ち切る。場所は `SODATEAI_ORIGIN`（既定は本番、https だけ）。読めない・未設定でもダッシュボードは出す。
- SODATEAI 側の受け口の決定番号は SODATEAI 要件 v2.15 の D81（AT-93〜95・API-ADM-21）。
- 出す順番：クラウド（apps/cloud）を先に配り、そのあとアプリを配る。古いクラウドは知らない計測の種類（`review.open`・`review.sent`）を含む送信を断るため、アプリが先だと計測が届かない。

## 二度目の仕事を前回から始める（D-70、2026-12-22）

- **送る前の文**は PC の中の `drafts`（会話ごと。会話の無いときはプロジェクトの新しい会話の欄）に持つ。画面は `app-store.ts` の `drafts` が正で、入力欄（`composer.ts`）は文を自分で持たない。書いてから少し待って残し、閉じる前に残りを流す。会話・プロジェクトを消すと一緒に消える。ログと計測には出さない。横の窓でまだ一度も話していないうちは、しまうプロジェクトが無いので、データの置き場の `side-talk/<サービス>-draft.json` に置き（`panel.keepDraft`、読むのは `draft.list` の `panels`）、話し始めたら窓の会話の欄に移す。DB の表を増やすと前の版に戻せなくなるので、ファイルにした。
- **前回の依頼をもとに頼む**は `thread.reuse`（読むだけ）で最初の依頼とファイルの名前を取り、同じプロジェクトの新しい会話の欄に置く。会話を作るのは、本人が送ったとき。作業セット（有料）とは別で、ログインも契約も要らない。
- **会話のサービスのリンク**は `service-urls.ts` が、殻から受け取ったサービスの場所（`launch.origins`）と同じオリジンの https だけを押せるボタンにする。開くときは殻がもう一度確かめる。
- **入口の印**：`/download`・LP の `?from=sodateai|tsugimo` で、Windows のファイルの名前の終わりに `-sodateai`・`-tsugimo` を付けて渡す（置いてあるファイルは1つで、中身とハッシュは同じ）。インストーラ（`build/installer.nsh`）が自分のファイルの名前を `resources/entry.txt` に残し、殻が読む。印は最初の使い方を決めるだけ。Mac と、印が無い・読めない・閉じているサービスのときは SC-14 で選ぶ。
- **本人の判断の印**は `threads.closed`（この仕事は終わり）と `thread_marks`（終わりにした日・自分で直した週）。週のふりかえりは「AI の作業が終わった」「あなたが終わりにした」「自分で手を入れた」を別の数で出す。アプリからコミットしただけの会話は候補にとどめ、SODATEAI へは送れない。
- **運営画面のサービス別の人数**は SODATEAI の数字の口（API-ADM-21）の流入元ごとの4段階をそのまま出す。ダウンロードの数や別のサービスの人数とは足さない。TSUGIMO はまだ口が無いので「まだ読めません」と出す。
