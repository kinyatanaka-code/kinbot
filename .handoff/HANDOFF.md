# 引き継ぎメモ

- 作成: 2026-12-21 20:10（12/15 のメモから作業は進んでいない。git の状態は 12/15 と同じ：`server/db.js`・`server/mccall.js` が変更中、`dev/mccall_queue_perf_test.mjs` が未追跡、差分 2ファイル +50/-11）
- ブランチ: perf/mc-call-list-light
- 最新コミット: 549db44f9 DOC提案履歴: 新しい会議の順に並べる（＝作業を始めた 12/2 時点の origin/main。この上にまだ1つもコミットしていない）
- 上げていないコミット: なし（変更はすべて作業中のまま・未コミット）

## 目的
- 福井さんの依頼（2026-12-02）：「MOCHICALL が重くて架電リストが表示されない。サーバー負荷を中心に調べて、軽く・安定して動くようにリファクタリングして」
- 「かける」（`GET /api/mccall/queue`）と会社を開く（`GET /api/mccall/leads/:id`）が、本番の量（BALES 十数万行・リード数万件・インターン30人が同時）で遅くなる原因をつぶす。

## 進捗
- 済み：本番規模の重さの試験 `dev/mccall_queue_perf_test.mjs` を新規作成（未追跡ファイル）
  - BALES 130,000行・リード 32,500件・記録 50,000件を入れ、30人が同時に「かける」を開く／読み直す／会社を開く時間を測る
  - PGlite は同時接続で「unnamed prepared statement does not exist」で落ちるため、embedded-postgres（本物の PostgreSQL）を使う形に変えた（`MCCALL_TEST_PG=<embedded-postgres を入れたフォルダ>`）
  - 30人を MOCHICALL のインターン（members.roles に mochicall）にしないと「かける」が空になる（why: notIntern）ので、試験の中で入れている
  - 調べ用のスイッチ：`MCQ_DEBUG=1`（今日の分の中身を出して止める）、`MCQ_PROF=1`（重い SQL の合計時間を出す）、`MCQ_EXPLAIN=<ms>` と `MCQ_EXPLAIN_LOG=<path>`（auto_explain で遅い SQL の実行計画を出す）
- 変更前の基準（本物の PostgreSQL）：朝30人いっせい p95 約19〜25秒、読み直し30人×3回 p95 約32〜37秒（NG）、1人だけ p50 約0.6秒、30人が同時に会社を開く p95 約7秒
  - PROF でいちばん重かったのは `mcBalesOwnerIndex` の SQL（主のリスト全部を読む）。30回・合計約19秒
- 済み（`server/db.js`）：
  1. `mcBalesOwnerIndex`：10分覚えるはずが `set(ck, v)` で時刻を入れておらず毎回作り直していた → `{ at, v }` で覚える・作っている最中の頼みは同じ1本を待つ（`_ownIdxRun`）・作っている間に `mcOwnerIndexReset` があれば覚えない（`_ownIdxGen`）。本体は `mcBalesOwnerIndexBuild` に分け、2000行ごとに `setImmediate` で手を放す
  2. `mcBalesToday` に `counts`（既定 true）を足した。`counts:false` なら今日かけた件数・ホット度の内訳を数えない。数える SQL は OR を UNION ALL に分けて索引で引けるようにした（数は前と同じになるよう、足した分のうち主の分と同じ行は除く）
  3. `mcBalesRows` の `stg === "today"` は `counts:false` で呼ぶ
- 済み（`server/mccall.js`）：
  - `bgIndex()` を追加（`CREATE INDEX CONCURRENTLY IF NOT EXISTS` を待たずに後ろで作る）
  - `ensure()` で索引を足す：`ix_mc_call_logs_phd`・`ix_mc_call_leads_phd`（電話番号の数字だけ）、`ix_mc_call_leads_co`（company）、`ix_mc_call_leads_sf`（sf_lead_id）、`ix_mc_call_leads_today`（assigned_to, today_day・未完了だけ）
  - `syncToday` の `mcBalesToday` 呼び出しを `counts:false` に
- 途中：会社を開くときの過去履歴集め `server/mchist.js` 192行目あたり（`SELECT g.*, ... FROM mc_call_logs g JOIN mc_call_leads c ... WHERE ... regexp_replace(COALESCE(g.phone,''),'[^0-9]',...)`）を、上の索引で引ける形（式を索引と完全に同じにする・OR を UNION に分けるなど）に書き換える予定だったところで、利用上限で止まった。mchist.js はまだ触っていない
- 変更後の計測はまだしていない
- 触ったファイル：`server/db.js`（上の1〜3）、`server/mccall.js`（索引・counts:false）、`dev/mccall_queue_perf_test.mjs`（新規・試験）

## 次の一手
1. **土台が古い**：作業は 12/2 の main（549db44f9）の上。その後 main は大きく変わっている（かけるリストの関所 mcGate、kake-one-def、mctodayout など。12/21 時点でさらに進んでいる）。まず `git fetch origin` → 一時コミット（WIP）を作ってから `git rebase origin/main` し、`server/db.js` の `mcBalesOwnerIndex`・`mcBalesToday`、`server/mccall.js` の `ensure()`／`syncToday` がまだ同じ形か見て、ぶつかったら今の main に合わせて当て直す（`_ownIdx` の時刻を入れていない不具合が main でもう直っていないかも確かめる）
2. `server/mchist.js` の「MOCHICA の別のリストでの記録」の問い合わせを、`ix_mc_call_logs_phd`・`ix_mc_call_leads_co`・`ix_mc_call_leads_sf` で引ける形に書き換える（当たる記録は前と同じに）
3. 変更後を測る：`MCCALL_TEST_PG=<embedded-postgres のフォルダ> node dev/mccall_queue_perf_test.mjs`（重い SQL を見るなら `MCQ_PROF=1`）。基準の数字（上の「進捗」）と比べる
4. 既存の試験（`dev/mcflow_test.mjs` など MOCHICALL 関係）と `node dev/precheck.mjs` を通す
5. 福井さんに結果（前後の数字）を見せて、本番に出すか決めてもらう

## 未解決・判断待ち
- 本番に出すかは福井さんの判断（まだ聞いていない）
- PGlite では同時接続の試験ができない（試験の道具の限界）→ embedded-postgres を使う
- 試験の中で `run_at` に `now()` を入れると時刻の細かさの違いで今日の分が0件になった → `date_trunc('milliseconds', now())` に直してある
- 試験で記録の結果を 5 種類均等にするとアポだらけになるので、アポは 200件に1件にしてある
- `CREATE INDEX CONCURRENTLY` はトランザクションの中では使えない・作る途中で失敗すると INVALID の索引が残ることがある。本番の表が大きいので、出した後に索引ができたか（INVALID でないか）を確かめる
- 本番前：`node dev/precheck.mjs`（safe-push の precheck）、版の印・BUILD_TAG の更新が要るかは不明

## 前提（再開するための環境）
- 試験の起動：`MCCALL_TEST_PG=<embedded-postgres を入れたフォルダ> node dev/mccall_queue_perf_test.mjs`（準備に30秒ほど・全体で数分）
  - 前の PC では scratchpad の `epg` フォルダに `npm install embedded-postgres`（windows-x64 版）を入れていた。家では別フォルダに入れ直す（auto_explain.dll・pg_stat_statements.dll が付いてくる）
  - PGlite 版は `MCCALL_TEST_PGLITE=<PGlite のフォルダ>` だが、上の理由で同時接続の試験は落ちる
- 環境変数の名前：`DATABASE_URL`, `SESSION_SECRET`, `RECALL_API_KEY`, `GEMINI_API_KEY`（試験はダミーで足りる）、試験用 `MCCALL_TEST_PG`, `MCCALL_TEST_PGLITE`, `MCQ_DEBUG`, `MCQ_PROF`, `MCQ_EXPLAIN`, `MCQ_EXPLAIN_LOG`
- 依存：worktree は node_modules を本体からジャンクションでつなぐか `npm ci` が要る
- 動かしていたもの：なし（試験のたびに PostgreSQL とサーバーを立てて止める）
