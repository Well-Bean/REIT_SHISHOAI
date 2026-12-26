# トップの LP（D-59）

`https://shishoai.reit-platform.com/` のトップに出す LP の決まりです。LP の元（`index.html` と `images/`）は、代表の実名と経歴を含むため、このリポジトリには入れず、非公開リポジトリ `Well-Bean/REIT_SHISHOAI_LP` に置きます（D-42：本人の実名は公開のリポジトリに出さない）。PC に取ってきたそのフォルダを指して `npm run site:publish -- <フォルダ>` を動かすと、置き場（R2 の `site/`）へ載ります。Worker を出し直す必要はありません。手順は `docs/production.md` の 7-4。

## LP に入れる決まり

- ダウンロードを出したい場所に、次の目印を **ちょうど1つ** 置く。Worker がここを、版・Mac／Windows のボタン・SHA-512・初めて開くときの案内に置き換える（`id="download"`）。

  ```html
  <!-- SHISHOAI:DOWNLOAD -->
  ```

- ダウンロードのボタン（CTA）の行き先は `href="#download"`。`?channel=beta` で開いたときは、差し込む部分が先行版になる。
- スクリプトは LP の中の `<script>` に書く。外から読むスクリプト（`<script src=…>`）・`onclick` などの属性・`javascript:` のリンクは使えない（安全設定で止まる）。
- 書体は Google Fonts だけ読める。CSS・写真をほかのサイトから読まない。写真は `images/` に置き、`images/fv.png` のように書く（png・jpg・jpeg・webp、1枚 5MB まで。svg は使えない）。
- `id="download"` は差し込む部分が使うので、LP の中では使わない。
- 載せる前に `npm run site:publish -- <フォルダ> --dry-run` で確かめられる。実名の一覧（`SHISHOAI_FORBIDDEN_NAMES` か `SHISHOAI_FORBIDDEN_NAMES_FILE`）を渡したときだけ、実名も照合する（D-61）。LP には代表の名前を載せるので、LP 用の一覧はそこから代表の名前だけを外したもの（外部スキルのもとになる方の名前などは残す）を使う。

LP を置いていないあいだ、トップには今のダウンロードページが出ます。`/download` はいつもダウンロードページです。
