# 引き継ぎメモ

- 作成: 2026-12-21 20:12
- ブランチ: detached @ c665e6a50
- 最新コミット: c665e6a50 fix: BALES のデータで MOCHICALL を上書きしないよう取り込みを停止
- 上げていないコミット: なし（変更はまだコミットしていない作業中のファイルだけ）

## 目的
- MOCHICALL の架電画面の「口コミ」欄を見やすくする。福井さんの依頼（2026-12-15）は「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるようにまとめて表示」。
- この worktree（`wt-cmdemo`）は手元デモ用。本物のサーバーと PGlite（メモリの中だけのDB）で画面を動かし、本番につながずに見た目を確かめる場所。
- 同じ会話の中で、口コミ集め（OpenWork・Browser 1）と、口コミを集める一覧の `?prio=today`（8f0acc6ae）・今日の分が無い朝の対応（8f22146af）は本番に出し済み。

## 進捗
- 済み：口コミをテーマに分けて要点を出す形を作り、手元デモ（http://localhost:8302/mochica.html#call で「森岡産業」「レスター」を検索）で表示を確かめた。
  - テーマ分けは決まった言葉で見分けるだけ。AI は呼ばないので費用は増えない。
- 済み：福井さんに「この形で本番に出してよいですか？」と聞いた。**まだ返事はない。**
- 途中：本番へはまだ出していない。BUILD_TAG（`server/index.js`）も書き換えていない。
- 触ったファイル（未コミット）：
  - `server/mcreview.js`：`REVIEW_THEMES`・`themesOf`・`digestReviews` を追加した。テーマは 定着・離職／教育・育成／人手不足（ここまで困りごと）、選考の進め方、残業・休み、給与・評価、良い点（評価4以上）。テーマごとに代表を1件選ぶ。困りごとは評価の低い口コミを、良い点は評価の高い口コミを先にする。ほかのテーマと同じ代表は避ける。困りごとの声が2件以上ある会社には、話のきっかけになる1文（hook）を付ける。`/api/mccall/leads/:id/reviews` の返事には `items[].themes` と `digest` を足した。
  - `public/mccall.js`：口コミ欄を作り直した。上に「要点」としてテーマの札と代表1件を並べ、札を押すとそのテーマの口コミがその場で開く。全部の口コミは「すべての口コミ」の中にたたんだ。サイトの総合評価は見出しに出す。開いているかどうかは覚えておき、最初は開いて出す（`mcc_rv_open !== "0"`）。
  - `public/mccall.css`：札・要点の見た目（+19行）。
  - `public/mochica.html`：版の印を `mccall.css?v=20261215rv1`・`mccall.js?v=20261215rv1` に上げた。
  - `dev/cmdemo.mjs`・`dev/demo/`：手元デモの起動スクリプトと中身（Git の対象外。本番には上げない）。
- これらの変更は、別の worktree（`../wt-rvpr…` で始まる名前。正確な名前は不明）から写したもの。テーマ分けの試験もそちらで書いた可能性があるが、この worktree には入っていない（不明）。

## 次の一手
1. 福井さんに返事をもらう（「出して」か「ここを直して」か）。直す場合は `server/mcreview.js` の `REVIEW_THEMES`・`digestReviews` か、`public/mccall.js` の口コミ欄（`mccRvBox` を作る場所）を直す。
2. 「出して」なら、本番に出すための worktree（この detached の worktree ではなく、main から作ったもの）で次の順に進める。
   - `git pull --rebase origin main` で最新を取り込む。
   - 上の4ファイルを入れる。`mochica.html` の版の印は、その時点の値より新しくする。
   - `server/index.js` の `BUILD_TAG`・`BUILD_FEATURES` を書き換える。
   - テーマ分けの試験（`themesOf`・`digestReviews`）が無ければ足し、`dev/mcperf.mjs` の `perf()` で重さも測る。
   - `node dev/precheck.mjs` を回したあと、`bash dev/safe-push.sh` で出す。
3. 出したら、GitHub の commit の状態で Railway の「- kinbot」が success になるまで見届ける。そのあと `dev/kinbot-memory.md` に1行残し、記憶の `mc-reviews.md` も直す。

## 未解決・判断待ち
- 福井さんの返事待ち：この形で本番に出してよいか。テーマの分け方や並べる順を直したいか。
- 試して分かったこと：手元デモを Claude の裏で動かすと、最長2時間で止められる。デモを見るときは福井さんが自分の PowerShell で起動する（下の手順）。
- 試して分かったこと：テーマ分けを始めたとき、「キャリアのために前向きに辞めた」口コミが「定着・離職」の代表に出た。そこで困りごとのテーマは評価の低い口コミを先にするよう直した。
- 本番に出す前：`node dev/precheck.mjs`・BUILD_TAG・版の印（`mochica.html` は手で上げる）。コミットの本文に `開発: 福井聖` を入れる。MOCHICA の外のファイルは触らない（`dev/owner-guard.mjs` に止められる）。
- `dev/cmdemo.mjs`・`dev/demo/` を本番に上げるかどうかは決まっていない（いまは上げない扱い）。

## 前提（再開するための環境）
- デモの起動（福井さんが自分の PowerShell で実行する。立ち上がりに1分ほどかかる）：
  ```
  cd C:\Users\NC00018174\Desktop\kinbot\wt-cmdemo
  node dev/cmdemo.mjs
  ```
  入口は 8302 番。ログインはインターン `mori@demo.local`、管理者 `kanri@demo.local`。パスワードはデモ用で、`dev/cmdemo.mjs` の冒頭に書いてある。
- 起動の確認（ふつうのサーバー）：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 環境変数（名前だけ）：`DATABASE_URL`（デモでは設定しない）、`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`、`MCCALL_TEST_PGLITE`（試験で PGlite を指す）。
- 依存：この worktree の `node_modules` は、本体（`kinbot/kinbot/node_modules`）へのリンク（ジャンクション）。家のPCでは作り直しが要る。デモ用の PGlite は `dev/demo/node_modules/@electric-sql/pglite` に入っている（`dev/demo/package.json` があり、Git の対象外なので家のPCに無ければ `dev/demo` で入れ直す。版は 0.6.1）。`dev/demo/reviews` にデモ用の口コミがある。
- 動かしていたもの：手元デモ（8302）は2時間の上限で止まっている。いま動いているものは無い。
