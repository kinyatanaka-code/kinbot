# 引き継ぎメモ

- 作成: 2026-12-14 20:05
- ブランチ: perf/mc-call-list-light（origin/main を追う設定）
- 最新コミット: 549db44f9 DOC提案履歴: 新しい会議の順に並べる（作り始めた 12/2〜12/3 ごろの main。いまの main よりかなり古い）
- 上げていないコミット: なし（変更はすべて未コミット）

## 目的
- 福井さんの依頼（2026-12-02）：「MOCHICALL が重くて架電リストが表示されない。サーバー負荷を中心に調べて、軽く・安定して動くように直して」。
- 「かける」（`GET /api/mccall/queue`）と会社を開く処理を、本番の量（BALES 十数万行・リード数万件・インターン30人が同時に開く）でも詰まらないようにする。

## 進捗
- 済み：計測用の試験 `dev/mccall_queue_perf_test.mjs` を新しく作った（未追跡）。本物の PostgreSQL（embedded-postgres）で BALES 130000行・リード 32500件・記録 50000件・30人を作り、朝いっせいに開く／かけるたびに読み直す／1人だけ／30人が会社を開く を測る。
  - PGlite では同時の問い合わせが混ざり `unnamed prepared statement does not exist` で落ちたので、`MCCALL_TEST_PG` で embedded-postgres を使う形にした。
  - 30人を MOCHICALL のインターン（members.roles に mochicall）にしないと「かける」が空になる（notIntern）ので試験で登録している。
  - 調べ用のスイッチ：`MCQ_DEBUG`（途中で止めて今日の分を表示）、`MCQ_PROF`（遅い SQL の合計を出す）、`MCQ_EXPLAIN` / `MCQ_EXPLAIN_LOG`（auto_explain でログ）。
- 変更前の基準（直す前に測った値）：朝 30人 p95 約19〜28秒、かけるたびの読み直し 30人×3回 p95 約32〜37秒・最長約39〜43秒（NG）、1人だけなら p50 約0.6秒、30人が会社を開く p50 約6.6秒。
- 見つけた原因と直したこと：
  1. `server/db.js` の `mcBalesOwnerIndex`：10分覚えるはずの索引を `{at}` 無しで覚えていて毎回作り直していた（主のリスト全部を「かける」のたびに読み、30人で30本同時）。→ `{ at, v }` で覚える・作っている最中の頼みは同じ1本を待つ（`_ownIdxRun`）・付け替え（`mcOwnerIndexReset`）中にできた中身は覚えない（`_ownIdxGen`）・2000行ごとに `setImmediate` で手を放す。本体は `mcBalesOwnerIndexBuild` に分けた。
  2. `server/db.js` の `mcBalesToday`：`counts` 引数を足し、`counts:false` なら今日かけた件数・ホット度の内訳を数えない。数える SQL は OR 1本（索引が効かず全件読み）を UNION ALL 2本に書き換え（同じ行を二重に数えないよう主の分と重なる足した分は除く）。`mcBalesRows` の stg=today と `server/mccall.js` の `syncToday` は `counts:false` で呼ぶ。
  3. `server/mccall.js`：`bgIndex()` を足し、`CREATE INDEX CONCURRENTLY IF NOT EXISTS` を待たずに後ろで作る。索引は mc_call_logs / mc_call_leads の電話番号（数字だけ）・会社名・sf_lead_id、`ix_mc_call_leads_today (assigned_to, today_day)`。
- 途中：3 の続きで、`server/mchist.js:192` 付近（会社を開くときの「MOCHICA の別のリストでの記録」を集める SQL）を、上の索引で引ける形に書き換えようとしたところで利用上限に達して止まった。mchist.js はまだ触っていない。
- 直したあとの計測はまだしていない（効いたかは未確認）。
- 触ったファイル：`server/db.js`（上の 1・2）、`server/mccall.js`（上の 2・3）、`dev/mccall_queue_perf_test.mjs`（新規の計測）。

## 次の一手
1. いまの main が大きく進んでいる（12/14 までに「かけるリスト統合」「1つの定義」などが入った）ので、まず `git fetch origin` → `git rebase origin/main`（未コミットなので先に WIP コミットしてから）。`mcBalesOwnerIndex`・`mcBalesToday`・`syncToday` が main 側で変わっていないか、同じ直しがもう入っていないかを見て、ぶつかったら合わせる。
2. `server/mchist.js` の 192 行あたりの `SELECT g.*, ... FROM mc_call_logs g JOIN mc_call_leads c ...` の WHERE（`regexp_replace(COALESCE(g.phone,''),'[^0-9]','','g') = ...` などの OR）を、`ix_mc_call_logs_phd` などの索引に乗るよう条件ごとに UNION（当たる記録は前と同じ）へ書き換える。
3. 計測を回して変更前と比べる：
   `MCCALL_TEST_PG=<embedded-postgres を入れたフォルダ> node dev/mccall_queue_perf_test.mjs 2>/dev/null | tail -20`（遅い SQL を見るなら `MCQ_PROF=1` を足す）。NG が消えるまで直す。
4. `perf-test-rule`（dev/mcperf.mjs の perf()）に合わせる必要があるか確かめ、試験を残すなら整える。デバッグ用のスイッチは残すか消すか決める。
5. `node dev/precheck.mjs` を通してからコミット（日本語のメッセージ。例 `perf: MOCHICALL の「かける」で持ち主の索引を毎回作り直していたのを修正`）→ 福井さんに確認して本番へ。

## 未解決・判断待ち
- main が先に進んでいるので、この直しがまだ要るかは rebase してみないと不明（特に 12/9・12/14 の「かけるリスト統合」「1つの定義」で `mcTodayHold` まわりが変わっている可能性）。
- 朝の重さの大きな部分は `mcOwnedByOthers` の SQL（`SELECT r.row_key, CASE WHEN COALESCE(r.assign_name,'') ...`、30回で合計約19秒）と、リードを読む SQL（30回で合計約12秒）。1 の直しでどこまで減ったかは未計測。
- `CREATE INDEX CONCURRENTLY` は本番の表の大きさだと作るのに時間がかかる。できるまでは前と同じ速さ。トランザクションの中では使えないので `ensure()` の中で `q()` ではなく直接 `P().query` している。
- 試験はほかのセッションとポートを取り合って落ちることがある（memory の kinbot-test-flakes 参照）。
- 本番に出す前：`node dev/precheck.mjs`（worktree は node_modules のジャンクションが要る）、BUILD_TAG・版の印の更新が要るかは不明。

## 前提（再開するための環境）
- 計測：`MCCALL_TEST_PG=<embedded-postgres のフォルダ> node dev/mccall_queue_perf_test.mjs`。元のPCでは scratchpad の `epg` フォルダに `npm install embedded-postgres`（windows-x64 版・auto_explain / pg_stat_statements 入り）を入れて使っていた。家では作業用フォルダに入れ直す。
- PGlite（`MCCALL_TEST_PGLITE`）でも起動はするが、同時の問い合わせで落ちるのでこの試験には使えない。
- 環境変数の名前：`MCCALL_TEST_PG`, `MCCALL_TEST_PGLITE`, `MCQ_DEBUG`, `MCQ_PROF`, `MCQ_EXPLAIN`, `MCQ_EXPLAIN_LOG`（試験が中で `DATABASE_URL`, `SESSION_SECRET` などをダミーで渡す）。
- 依存：worktree の node_modules（本体からのジャンクション、または `npm install`）。
- 動かしていたもの：なし（試験は毎回 DB を作って終わる）。
