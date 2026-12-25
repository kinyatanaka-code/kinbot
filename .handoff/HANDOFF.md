# 引き継ぎメモ

- 作成: 2026-12-25 10:20
- ブランチ: detached @ c665e6a50
- 最新コミット: c665e6a50 fix: BALES のデータで MOCHICALL を上書きしないよう取り込みを停止（2026-12-15。main よりかなり古い）
- 上げていないコミット: なし（あるのは未コミットの変更だけ）

## 目的
- この worktree（`wt-cmdemo`）は **MOCHICALL の手元デモ置き場**。本物のサーバーと PGlite（手元だけのDB）で画面を動かし、本番につながずに確かめる。
- 未コミットの4ファイルは、福井さんの依頼（2026-12-15「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるように」）で作った、架電画面の口コミの「要点」表示。**すでに本番の main に入っている（下の「進捗」）ので、ここから出し直す必要はない。**
- 直近の会話（12/24、福井さん「MOCHICALLがたまにZOOMとつながらなくなる課題を解決して」）では、この worktree は**デモの部品の借り元**として使っただけ。Zoom の直しのコードはここには無い（別の worktree にある）。

## 進捗
- 済み：口コミの要点表示は、12/20 に `4109db9f0`（feat: 架電画面の口コミをテーマ別の要点にまとめて表示）として origin/main に入った。試験（`dev/mcreview_test.mjs`）と BUILD_TAG も、そのコミットに入っている。
  - 前回のメモ（12/21）の「福井さんの返事待ち・本番へはまだ」は古い内容なので、従わない。
- 済み：12/24 に `dev/cmdemo.mjs` と `dev/demo/` の PGlite を使い、別の worktree の画面を手元デモで動かせた（スクリプトは写して使い、`MCCALL_TEST_PGLITE` でこの `dev/demo` を指した）。
- 途中：この worktree で書きかけの作業は、会話の抜粋からは見当たらない。
- 触ったファイル（未コミット。上の4つは main に出した分の元の版）：
  - `server/mcreview.js`：`REVIEW_THEMES`・`themesOf`・`digestReviews` を追加（言葉の決まりでテーマ分け。AI は呼ばない）。main に出した版とは数行だけ違う（違いの中身は見ていない）
  - `public/mccall.js`：口コミ欄（`mccRvBox`）を要点・札・「すべての口コミ」の形に
  - `public/mccall.css`：その見た目（+19行）
  - `public/mochica.html`：版の印を `20261215rv1` に（main は `20261220rv` 以降。**ここの版で上書きしない**）
  - `dev/cmdemo.mjs`・`dev/demo/`：手元デモの起動スクリプトと部品（Git に入っていない。**main にも無いので、消すと戻せない**）

## 次の一手
1. 未コミットの4ファイルは**コミットも push もしない**。main の新しい版を古い中身で戻してしまうため。
2. 手元デモで最新の画面を見たいときは、main から作った別の worktree の `dev/` に `dev/cmdemo.mjs` を写し、次の形で起動する（12/24 に動いた形。`node_modules` のジャンクションが先に要る）。
   ```
   DEMO_PORT=8412 MCCALL_TEST_PGLITE="C:/Users/NC00018174/Desktop/kinbot/wt-cmdemo/dev/demo" node dev/_cmdemo.mjs
   ```
   （`_cmdemo.mjs` は写したときの名前。写したものはコミットに混ぜない）
3. この worktree 自体を最新にするなら、先に福井さんに「4ファイルの変更は main に入ったので捨ててよいか」を聞く。よければその4ファイルだけを戻してから、`origin/main` に合わせる。`dev/cmdemo.mjs` と `dev/demo/` は残す。

## 未解決・判断待ち
- 福井さんへ：未コミットの4ファイルを捨てて、この worktree を最新の main に合わせてよいか。
- 福井さんへ：`dev/cmdemo.mjs`・`dev/demo/` を Git に入れるか（いまは入れない扱い）。
- 試して分かったこと：既存の `dev/mccallmode_test.mjs` は手元デモでは最後まで通らない。
  - デモに `intern2` の利用者がいないのでログインで止まる。
  - `intern2` を足しても、5件通ったあと `#mccDial` 待ちで時間切れになる。直す前の origin/main でも同じ所で落ちる。理由は未調査。
- 試して分かったこと：手元デモを Claude の裏で動かすと最長2時間で止まる。長く見るときは人が自分の PowerShell で起動する。
- `server/index.js` を含む Bash はプラグインに止められる。構文の確かめは `node dev/precheck.mjs` で行う。
- 本番に出す前（別の作業で出すとき）：`node dev/precheck.mjs`、BUILD_TAG・版の印の更新、本文に `開発: 福井聖`、`bash dev/safe-push.sh`。

## 前提（再開するための環境）
- デモの起動（この worktree の古い版の画面でよいとき。立ち上がりに1分ほど）：
  ```
  cd C:\Users\NC00018174\Desktop\kinbot\wt-cmdemo
  node dev/cmdemo.mjs
  ```
  入口は `http://localhost:8302/mochica.html#call`（`DEMO_PORT` で変えられる）。ログインの情報は `dev/cmdemo.mjs` の冒頭にある（値は伏せる）。外への通信は断つ作りで、発信リンクも止まる。
- 起動の確認（ふつうのサーバー）：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 環境変数（名前だけ）：`DEMO_PORT`、`MCCALL_TEST_PGLITE`、`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`、`DATABASE_URL`（デモでは設定しない）
- 入れ直しが要る依存：
  - 直下の `node_modules` は、本体（`kinbot/kinbot/node_modules`）へのジャンクション。いま中身が見えているかは不明。空なら本体で `npm ci` をしてからつなぎ直す。
  - `dev/demo/node_modules` の PGlite（0.6.1）は、家のPCに無ければ `dev/demo` で `npm install`（`dev/demo/package.json` あり）。
- 動かしていたもの：12/24 の手元デモ（8412・8512 番。別の worktree のコード）。いまも動いているかは不明。再開に必要なものではない。
