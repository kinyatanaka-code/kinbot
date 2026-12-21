# 引き継ぎメモ

- 作成: 2026-12-21 20:09
- ブランチ: fix/mc-list-open-view
- 最新コミット: 0ab842db1 chore: 最新状態をデプロイへ反映（origin/main から切った起点のまま。自分のコミットはまだ無い）
- 上げていないコミット: なし（変更はすべてコミット前の作業中の状態）

## 目的
- 福井さんの依頼（2026-12-18）：「リスト管理のリストを見せる人をオンにした際に表示されるリード情報が白紙なので、絞り込みの機能とすべて実際のデータが表示されるように修正してください」
- 「自分のリスト」（`server/mclistopen.js`／`public/mcmylist.js`、API `/api/mccall/my-list`）で、SF から取り込んだリストの行は BALES のステージ・架電結果・活動の項目が空なので白紙に見えていた。MOCHICALL の架電記録（`mc_call_leads`）を重ねて中身を出し、絞り込み（MOCHICALL の最後の架電結果・リードソース）を足す。

## 進捗
- 済み：
  - `server/db.js` の `mcBalesRows` に任意の条件 `mco` を追加（MOCHICALL の最後の架電結果 key を `|` でつなぐ。`-` はまだかけていない会社）。行とリードは `src_key`（リストの鍵|行の鍵）か SF のリード ID（＝行の鍵）で結ぶ。`sf_lead_id` に索引が無いので相関の無い `IN` で1回読む形にした。渡さなければ今までどおり。
  - `server/mclistopen.js`：`mcBalesSources`・`REACH`（`mcconst.js`）を import。`MCO_GROUPS`／`mcoKeys` で画面の結果グループを key に展開。`dbCallsOf(rows)` で行ごとの MOCHICALL 記録（最終結果・最終日・メモ・回数など）を読み `shapeRow` に重ねる。新しい API `/api/mccall/my-list/opts`（結果の選択肢と、その人の行のリードソース一覧）。`/api/mccall/my-list` が `mco`・`src` を受ける。試験用に `deps.callsOf`・`deps.srcsOf` で差し替え可。
  - `public/mcmylist.js`：状態 `S` に `mco`・`src` を追加、選択欄2つ（架電結果・リードソース）、表の列を実データに合わせた（`.ml-none`・`.ml-sub` などの CSS を足した）。
  - `dev/mclistopen_test.mjs`：返す項目の変化に合わせて直し、試験 H（SF から取り込んだ行を MOCHICALL の記録で埋める・絞り込み）を追加。**A〜H すべて ok を確認済み**（重さの perf も ok）。
- 途中：
  - `dev/mclistopen_db_test.mjs`（新規）を書いたところで利用上限に達して止まった。**まだ一度も走らせていない**。中身は本物の SQL を PGlite（使い捨て DB）で流す試験：SF リード ID で結びつく・src_key でも結びつく・重複でまとめたリードより本物を出す・最新メモ（取り消した記録は見ない）など。
- 触ったファイル：`server/db.js`（mco 条件）、`server/mclistopen.js`（記録の重ね・opts API・絞り込み）、`public/mcmylist.js`（選択欄・列）、`dev/mclistopen_test.mjs`（試験更新＋H）、`dev/mclistopen_db_test.mjs`（新規・未実行）

## 次の一手
1. `git pull --rebase origin main` で最新を取り込む（12/18 から日が空いているので、ぶつかりを先に片付ける）。
2. `dev/mclistopen_db_test.mjs` を走らせる。PGlite は `MCCALL_TEST_PGLITE` でパッケージの場所を指す（メモリ [[pglite-for-tests]]・0.6.1 を使う）。会社のPCでは scratchpad の `.../scratchpad/pgl/node_modules/@electric-sql/pglite` にあったが、家では作業用フォルダに入れ直す。落ちたら SQL（`mcBalesRows` の mco・`dbCallsOf`）を直す。
3. `node dev/mclistopen_test.mjs` をもう一度回して A〜H ok を確かめる。
4. 版の印を上げる：`node dev/bump-version.mjs`（福井さんのコミットでは `public/nav.js` の変更を戻さないと owner-guard に止められる＝メモリ [[bump-version-navjs]]）。`server/index.js` の `BUILD_TAG`／`BUILD_FEATURES` に今回の内容を1行足す（index.js は MOCHICA の場所なので福井さんが直してよい）。
5. 手元で起動して画面を確かめる（下の起動手順）。可能なら本番相当のデータで「リストを見せる人」の画面が白紙でないか見る。
6. `node dev/precheck.mjs` → コミット（本文に「開発: 福井聖」）→ `bash dev/safe-push.sh` → Railway の「- kinbot」が success まで見届ける → `dev/kinbot-memory.md` に1行足す。

## 未解決・判断待ち
- `dev/mclistopen_db_test.mjs` が通るか未確認（SQL の正しさは DB 試験でしか確かめていない）。
- 本番で `mco` 絞り込みの重さは未測定。`sf_lead_id` に索引が無いため `IN (SELECT ...)` で全件読みになる。遅ければ索引追加を考える（大きな表への変更なので慎重に。メモリ [[strong-pass]] で ALTER で壊しかけた前例あり）。
- 一度きりの書きかえ道具 `C:/Users/NC00018174/AppData/Local/Temp/claude/wt-listopen-patch.cjs` が worktree の外に残っている（作業には不要）。
- ファイルは CRLF 改行。node スクリプトで文字列置換するときは改行コードに注意（一度それで置換が当たらず失敗した）。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）。index.js の node --check はプラグインに止められることがあるので precheck で回す。
- 試験：`node dev/mclistopen_test.mjs`、`node dev/mclistopen_db_test.mjs`（`MCCALL_TEST_PGLITE` が要る）
- 環境変数の名前：`DATABASE_URL`、`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`、`MCCALL_TEST_PGLITE`（値は書かない）
- 依存：worktree には node_modules が無いので、本体フォルダの node_modules へジャンクションを張る（`mklink /J node_modules <本体>\node_modules`）。本体の node_modules が空なら本体で `npm ci`（メモリ [[kinbot-node-modules-empty]]）。
- 動かしていたもの：なし（サーバー・DB は起動していない）。
