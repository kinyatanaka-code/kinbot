# 引き継ぎメモ

- 作成: 2026-12-15 20:11
- ブランチ: detached @ d435f18ec（origin/main をそのまま取り出したもの）
- 最新コミット: d435f18ec fix: 朝のかけるリストが配られない件を直す（順番待ちの中でシフト表を読まない）
- 上げていないコミット: なし（作業中の変更はまだコミットしていない）

## 目的
- 依頼したのは福井さん（12/15）。「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるようにまとめて表示」。
- MOCHICALL の架電画面に出る口コミを、テーマ別の要点にまとめて先頭に出す。テーマは「定着・離職／教育・育成／人手不足／残業・休み／給与・評価／選考の進め方／良い点」。
- 採用の困りごとを先頭に置き、テーマごとに代表の1件を出す。残りはたたむ。分け方は言葉の決まりで行い、AI は呼ばない（お金は増えない）。

## 進捗
- 済み（同じ会話の前半ですでに本番に出したもの）：
  - 8f0acc6ae：口コミを集める一覧に `?prio=today` を追加
  - 8f22146af：今日の分が無い朝は、いちばん新しい日の分を使う
  - 手順は `dev/mcreview-collect.md` に、記録は `dev/kinbot-memory.md` に書いてある。
- 済み（今回の見やすくする直し。コミットはまだ）：
  - `server/mcreview.js`
    - `REVIEW_THEMES`・`themesOf(x)`・`digestReviews(items)` を追加した。
    - 口コミを読む API の返事に、`items[].themes` と `digest` を付けた。
    - 困りごとの代表には評価の低いものを、良い点の代表には評価の高いものを選ぶ。
    - 同じ口コミを2つのテーマの代表にしない（`pick`）。
    - 分ける言葉を足した：退職・退社・等級・待遇。
  - `public/mccall.js`：要点の一覧を描く。テーマの札を押すと、そのテーマの口コミだけ開く。1件だけで2テーマに当たるときは、札を2つ並べた1行にする。
  - `public/mccall.css`：`.mcc-rv-dig` まわりの見た目。困りごとは赤み、話のきっかけは青緑、良い点は緑、札を縦に並べる `.mcc-rv-ts`。
  - `dev/mcreview_test.mjs`：テーマ分け・代表の選び方・代表の重なり防止・重さ（30件×30人で1ms）の試験を追加。「すべて通りました」まで確認済み。
  - `public/mochica.html`：`mccall.js` と `mccall.css` の版の印を手で `20261215rv1` に上げた。`bump-version.mjs` は25画面すべてを変えてしまうため戻し、MOCHICA の画面だけ手で上げた。
  - 本物の口コミ163件で分け方を確かめた。テーマなしは62件だった。
- 途中：
  - 手元デモ `wt-cmdemo`（port 8302）に写して見た目を確かめた。そのうえで福井さんに「この形で本番に出してよいですか？」と聞いたが、**まだ返事が無い**。
  - 最後は、デモを読み直して森岡産業とレスターの表示を見直すところで止まっている。
  - `server/index.js` の BUILD_TAG・BUILD_FEATURES と `dev/kinbot-memory.md` は、今回の分をまだ書いていない。
- 触ったファイル：`server/mcreview.js`、`public/mccall.js`、`public/mccall.css`、`public/mochica.html`、`dev/mcreview_test.mjs`

## 次の一手
1. 福井さんに、本番に出してよいか返事をもらう。返事が来るまで push しない。
2. OK が出たら、まず `git pull --rebase origin main` で最新を取り込む（detached なので、必要ならブランチを作ってから）。`public/mochica.html` の版の印が main 側で変わっていたら、より新しい値に上げ直す。
3. 返事を待つあいだに、次の2つを書き足しておく。
   - `server/index.js`：`BUILD_TAG` の先頭に `2026-12-15rvdig MOCHICALL：口コミをテーマ別の要点にまとめて表示／` のような文を足す。`BUILD_FEATURES` の先頭にも1行足す。
   - `dev/kinbot-memory.md`：先頭のログに「日付・福井さんの依頼・何をなぜ」を1行足す。
4. 試験を回す：`MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcreview_test.mjs`。
5. コミットする。件名の例は `feat: 架電画面の口コミをテーマ別の要点にまとめて表示`。本文に `開発: 福井聖` と Co-Authored-By の行を入れる。
6. `bash dev/safe-push.sh` で上げる。GitHub の commit の状態で「- kinbot」が success になるまで見届けてから報告する。

## 未解決・判断待ち
- 福井さんの「この形で本番に出してよいか」の返事待ち。
- `node dev/bump-version.mjs` は全画面の版と `public/nav.js` を変える。nav.js は MOCHICA の外なので、owner-guard に止められる。なので今回は `mochica.html` の版だけを手で上げた。全画面版を使うなら、nav.js を戻してから使う。
- 試して失敗したこと：最初は1件の口コミが2つのテーマの代表になり、同じ文が2行並んだ。`pick` と、札を2つ並べた1行の表示で直した。
- push の前に `node dev/precheck.mjs` を回す（safe-push の中でも回る）。index.js の構文チェックはプラグインに止められることがあるので、precheck で回す。
- 分け方の言葉は、本物の口コミでもう少し見直す余地がある（163件中62件はテーマなし）。急ぎではない。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 手元デモ：`cd ../wt-cmdemo && node dev/cmdemo.mjs`（port 8302）。直したファイル（`server/mcreview.js`・`public/mccall.js`・`public/mccall.css`・`public/mochica.html`）を wt-cmdemo へ写してから起動する。
- 試験用の PGlite：作業用フォルダに入れ、`MCCALL_TEST_PGLITE` でその場所を指す。会話で使っていたのは Temp の scratchpad の下で、家の PC には無い。作り直しが要る。
- worktree の準備：node_modules が無いと precheck の smoke が FAIL になる。本体の `kinbot/node_modules` にジャンクションでつなぐ（`New-Item -ItemType Junction -Path <worktree>\node_modules -Target <本体>\node_modules`）。
- 環境変数（名前だけ）：`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`、`PORT`、`MCCALL_TEST_PGLITE`
- 動かしていたもの：手元デモ（wt-cmdemo・8302）。家では作り直す。
- 口コミを集める作業：OpenWork は Browser 1（Claude in Chrome）でログインしたまま。
