# 引き継ぎメモ

- 作成: 2026-12-25 10:17（12/24 のメモから、この worktree の変更は進んでいない。差分と試験の中身を読み直して書いた）
- ブランチ: perf/mc-call-list-light
- 最新コミット: 549db44f9 DOC提案履歴: 新しい会議の順に並べる（作業を始めた 12/2 ごろの main。この上にまだ1つもコミットしていない）
- 上げていないコミット: なし（変更はすべて未コミット。`server/db.js`・`server/mccall.js` が変更中＝+50/-11、`dev/mccall_queue_perf_test.mjs` が未追跡）

## 目的
- 福井さんの依頼（2026-12-02）：「MOCHICALL が重くて架電リストが表示されない。サーバー負荷を中心に調べて、軽く・安定して動くように」
- 「かける」（`GET /api/mccall/queue`）と会社を開く（`GET /api/mccall/leads/:id`）が、本番の量（BALES 十数万行・リード数万件・インターン30人が同時）で遅くなる原因をつぶす。
- 注：12/24 の会話の抜粋（過去失注のリスト、かける条件、社名の話）は別の worktree の作業。ここには関係しない。

## 進捗
- 済み：本番規模の重さの試験 `dev/mccall_queue_perf_test.mjs` を新規作成
  - BALES 130,000行・リード 32,500件・記録 50,000件を入れ、30人が同時に「かける」を開く／読み直す／会社を開く／指定再架電・追いかけを読む時間と、サーバーの返事の遅れを測る
  - PGlite は同時接続で「unnamed prepared statement does not exist」で落ちるため、embedded-postgres（本物の PostgreSQL）を使う形にした
  - 30人を MOCHICALL のインターン（members.roles に mochicall）にしないと「かける」が空になる（why: notIntern）ので、試験の中で入れている
  - 調べ用のスイッチ：`MCQ_DEBUG=1`（今日の分の中身を出して止める）、`MCQ_PROF=1`（重い SQL の合計時間）、`MCQ_EXPLAIN=<ms>` と `MCQ_EXPLAIN_LOG=<path>`（遅い SQL の実行計画）
- 済み：変更前の基準を測った（本物の PostgreSQL。数字は前のメモから）
  - 朝30人いっせい p95 約19〜25秒、読み直し30人×3回 p95 約32〜37秒（NG）、1人だけ p50 約0.6秒、30人が同時に会社を開く p95 約7秒
  - いちばん重かったのは `mcBalesOwnerIndex` の SQL（主のリスト全部を読む）。30回・合計約19秒
- 済み（`server/db.js`）：
  1. `mcBalesOwnerIndex`：10分覚えるはずが `set(ck, v)` で時刻を入れておらず毎回作り直していた → `{ at, v }` で覚える。作っている最中の頼みは同じ1本を待つ（`_ownIdxRun`）。作っている間に `mcOwnerIndexReset` があれば覚えない（`_ownIdxGen`）。本体は `mcBalesOwnerIndexBuild` に分け、2000行ごとに `setImmediate` で手を放す
  2. `mcBalesToday` に `counts`（既定 true）を足した。`counts:false` なら今日かけた件数・ホット度の内訳を数えない。数える SQL は OR を UNION ALL に分けて索引で引けるようにした（足した分のうち主の分と同じ行は除き、数は前と同じになるように）
  3. `mcBalesRows` の `stg === "today"` は `counts:false` で呼ぶ
- 済み（`server/mccall.js`）：
  - `bgIndex()` を追加（`CREATE INDEX CONCURRENTLY IF NOT EXISTS` を待たずに後ろで作る。表の読み書きを止めないため）
  - `ensure()` で索引を5つ足す：`ix_mc_call_logs_phd`・`ix_mc_call_leads_phd`（電話番号の数字だけ）、`ix_mc_call_leads_co`（company）、`ix_mc_call_leads_sf`（sf_lead_id）、`ix_mc_call_leads_today`（assigned_to, today_day・未完了だけ）
  - `syncToday` の `mcBalesToday` 呼び出しを `counts:false` に（1件かけるたびに数えていたため）
- 途中：会社を開くときの過去履歴集め `server/mchist.js`（194行目あたり、`regexp_replace(COALESCE(g.phone,''),'[^0-9]','','g') = ANY($2)` を含む SQL）を、上の索引で引ける形（式を索引と同じにする・OR を UNION に分けるなど）に書き換える予定だった。利用上限で止まり、mchist.js はまだ触っていない
- まだ：変更後の計測。どれだけ速くなったかは不明
- 触ったファイル：`server/db.js`（上の1〜3）、`server/mccall.js`（索引・counts:false）、`dev/mccall_queue_perf_test.mjs`（新規の試験）

### main との差（12/24 に調べたもの。origin/main 63e936dee・12/24 18:18 時点。12/25 は調べ直していない）
- このブランチは main から 784 コミット遅れ（いまはさらに増えている可能性あり）
- `mcBalesOwnerIndex` の不具合は main で半分だけ直っている：`ownerOne()` が真の道は `{ at, v }` で覚えるが、偽の道は `_ownIdx.set(ck, v)` のまま（main の `server/db.js` 14696行目）。同時の頼みを1本にまとめる `_ownIdxRun` は main に無い
- 上の5つの索引と `bgIndex` は、main の `server/mccall.js`・`server/db.js` に無い
- `mcBalesToday` は main で引数が変わっている（`withLeft`・`fairK` が増えた）。`counts` は無い

## 次の一手
1. main に合わせる：`git fetch origin` → 作業中の変更を WIP コミット → `git rebase origin/main`。大きく遅れているので `server/db.js` はぶつかる見込み。ぶつかったら、今の main の形に次の3つを当て直す
   - `mcBalesOwnerIndex`：`ownerOne()` の真・偽どちらの道にも `_ownIdxRun`（同じ1本を待つ）を効かせ、偽の道の `set(ck, v)` を `{ at, v }` に直す。main では `_ownIdx.clear()` を直に呼ぶ所が増えている（14935・16114行目）ので、`mcOwnerIndexReset()` を通す形にそろえる
   - `mcBalesToday`：今の引数に `counts = true` を足す
   - `server/mccall.js`：`bgIndex` と索引5つ、`syncToday` の `counts:false`（main の `syncToday` が今も同じ形かは未確認）
2. `server/mchist.js` の上の SQL を、`ix_mc_call_logs_phd`・`ix_mc_call_leads_co`・`ix_mc_call_leads_sf` で引ける形に書き換える（当たる記録は前と同じに）
3. 測る：`MCCALL_TEST_PG=<embedded-postgres のフォルダ> node dev/mccall_queue_perf_test.mjs`（重い SQL は `MCQ_PROF=1`）。main が大きく変わったので、12/2 の基準とだけ比べず、変更なしの今の main でも測って前後を比べる
4. MOCHICALL の既存の試験（`dev/mcflow_test.mjs` など）と `node dev/precheck.mjs` を通す
5. 前後の数字を福井さんに見せる

## 未解決・判断待ち
- 福井さんに：本番に出すかどうか（まだ聞いていない）
- 不明：本番で `ownerOne()` が真になっているか。真なら `mcBalesOwnerIndex` の直しの効きは基準の数字より小さくなる見込み
- 試して失敗したこと：
  - PGlite では同時接続の試験ができない → embedded-postgres を使う
  - 試験で `run_at` に `now()` を入れると、時刻の細かさの違いで今日の分が0件になった → `date_trunc('milliseconds', now())` に直した
  - 記録の結果を5種類均等にするとアポだらけになる → アポは200件に1件にした
- 気をつけること：`CREATE INDEX CONCURRENTLY` はトランザクションの中では使えない。途中で失敗すると INVALID の索引が残り、`IF NOT EXISTS` では作り直されない。出した後に索引ができたかを確かめる
- 本番に出す前：`node dev/precheck.mjs`。版の印・BUILD_TAG の更新が要るかは不明

## 前提（再開するための環境）
- 起動・確認の手順：`MCCALL_TEST_PG=<embedded-postgres を入れたフォルダ> node dev/mccall_queue_perf_test.mjs`（サーバーと DB は試験が自分で立てて止める。ポートは 8461 と 18461）
- 環境変数の名前：`DATABASE_URL`, `SESSION_SECRET`, `RECALL_API_KEY`, `GEMINI_API_KEY`（試験の中でダミーを入れるので用意は不要）、試験用 `MCCALL_TEST_PG`, `MCCALL_TEST_PGLITE`, `MCQ_DEBUG`, `MCQ_PROF`, `MCQ_EXPLAIN`, `MCQ_EXPLAIN_LOG`
- 入れ直しが要る依存：
  - node_modules：worktree では本体からジャンクションでつなぐか `npm ci`
  - embedded-postgres：リポジトリの外の空フォルダで `npm install --no-audit --no-fund embedded-postgres@17.12.0-beta.19`
- 動かしていたもの：不明（会話の抜粋には、起動したままのサーバーや DB の記録は無い）
