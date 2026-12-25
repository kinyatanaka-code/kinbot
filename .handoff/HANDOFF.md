# 引き継ぎメモ

- 作成: 2026-12-25 10:24（git の状態を調べた時刻）
- ブランチ: shofukui-neo/deploy-forgotten
- 最新コミット: c30516627 fix: MOCHICALL 架電画面のアポ確率・ホット度の札が二重に出るのを修正
- 上げていないコミット: なし（未コミットの変更は8ファイルあり。下の「進捗」を参照）

## 目的
- Orca のコーディネーターから頼まれた「デプロイ忘れの確認」。11/30 ごろに作ったのに本番（`origin/main`）に出ていない直しを洗い出し、あれば出す。
- きっかけは福井さんの「11/30 のほかの4つも本番に出して」。

## 進捗
- 済み：候補を `origin/main` と突き合わせた（12/7 時点、`origin/main` = `01e23352`、BUILD_TAG `2026-12-07mccm`）。出すべき直しはすでに本番に入っていたため、**この作業では何も push していない**。
  - コネクト情報獲得のリードを入れ替えない（820ec869）→ `3918dc82`
  - レポートの全員／1人の切り替え（98161904）→ `1afaffcbd`（管理者が「チーム全体」を選べる）
  - 案内メールの送信有無（9a7d8b9d）→ `5d430092e`（後続の `457d126c2`・`a70fc7689`・`5f763eee6` も入り済み）
  - 追いかけ超過の優先（4749e750）・割り振りの優先順位の編集画面（369645da）・顧客 CSV と SF の振り分け（ec9f3ae1）→ `45333a309`
  - 従業員が少ない企業・過去アポ・BALES のお断り（f47b6d43）→ `582d1ca7b`
  - 手持ち300件の上限（78da5654）→ `16e5476dd`・`9d6d124c1`・`cd14b1f1d`（その後 12/10 に300件上限は全廃＝記憶メモ mc-fair-refill）
- 済み：コーディネーターへ `worker_done`（succeeded）を送信済み。
- 出していない（判断待ち）：コミット `16fb7bc8` のうち2点
  - 割り振りの ICP 条件（採用目標6名以上・従業員100名以上・分からない会社は配らない）
  - 架電画面の左欄の「SF のリード」を出さない
- 途中のコード：なし。
- 触ったファイル：なし（確認だけ）。
- 作業フォルダに残っている未コミットの変更（この確認を始める前からあったもの）：`dev/kinbot-memory.md`、`public/mcbales.js`、`public/mccall.js`、`public/mochica.html`、`server/db.js`、`server/index.js`、`server/mcaudit.js`、`server/mccall.js`
  - `server/db.js` の中身は、今日の100件の枠の割合を管理者が直せるようにする `cleanTodayRatio`・`todayModesOf` と、追いかけの超過（`ov`）を先頭にする並び。
  - 前の会話の結論は「`45333a309` で本番入り済みの古い作業の残りで、捨てても失うものはない」。
  - ただし確かめ方は主に目印の言葉の検索（`alloc-prio`・`fuOverSql`・`BALES_OVER_WHY`・`handoverOrderOf` は本番にあり）で、差分を1行ずつ比べた記録は抜粋に無い。`todayModesOf` は本番の `server/db.js` では見つからなかった（別の書き方で入ったのか、入っていないのかは不明）。

## 次の一手
1. 福井さんに聞く：「割り振りを ICP（採用目標6名以上・従業員100名以上・不明は配らない）だけにする条件を、いまの作りの上に入れるか。左欄の SF 非表示だけを先に出すか」。
2. SF 非表示だけ出す場合：最新の `origin/main` から新しい worktree を作り、`git show 16fb7bc8 -- public/mccall.js` を見て左欄の SF の部分だけを手で移す。`node dev/bump-version.mjs` → `server/index.js` の `BUILD_TAG`・`BUILD_FEATURES` を更新 → `node dev/precheck.mjs` → `bash dev/safe-push.sh`。
3. ICP 条件を入れる場合：`16fb7bc8` の `server/mcicp.js` はそのまま当てない。12/7 時点の本番の `mcicp.js` は「外す条件」方式の別の設計で、12/9 に配る条件が `mccallable.js` へ統合され（`a6c95f688`）、その後も変わっている（記憶メモ kake-one-def・mc-gate・kake-cond-review-1222）。いまの作りを読んで設計し直す。
4. 未コミットの8ファイルの片づけ：`git grep -n "mcAllocPrio" origin/main -- server` で、枠の割合の編集が本番にあるかを見て、`git diff -- server/db.js` と比べる。同じ働きが入っていれば、捨ててよいかを福井さんに確かめてから捨てる。

## 未解決・判断待ち
- 福井さんへ：上の ICP 条件と SF 非表示をどうするか。前の会話に「前回のおすすめは案1」とあり、最後の要約では案1＝「SF 非表示だけ」とされているが、元の案の一覧は抜粋に無い。
- 福井さんへ：未コミットの8ファイルを捨ててよいか（まだ捨てていない）。
- うまくいかなかったこと：差分をファイルに書き出すコマンドと、各ファイルの本番との差をまとめて数えるコマンド（Bash・PowerShell とも）は、`cc-plugin-privacy` プラグインに止められた。理由の表示は「アカウントのメールアドレスを扱う呼び出し」。どこが当たったのかは不明。その後、対象を絞った `git diff`・`git grep` は通っている。
- この worktree は 12/7 時点で `origin/main` より大きく遅れていた。ここから直接 push しない。
- 本番に出す前：`node dev/precheck.mjs`、`BUILD_TAG` の更新、画面を直したら版の印の更新（福井さんのコミットでは `nav.js` を元に戻す＝記憶メモ bump-version-navjs）、コミット本文に「開発: 福井聖」、`dev/kinbot-memory.md` に1行。

## 前提（再開するための環境）
- 起動・確認の手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出ればよい）。この作業では起動していない。
- 必要な環境変数の名前：`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`。データベースも使うなら `DATABASE_URL`。
- 依存：家のPCでは `npm ci` で入れる（`package-lock.json` の変更は push に含めない）。worktree で precheck の smoke を通すには `node_modules` のジャンクションが必要（記憶メモ worktree-node-modules）。この worktree に `node_modules` があるかは不明。
- 記憶メモは会社PCの Claude の記憶フォルダにあり、家のPCには無い可能性がある。
- 動かしていたもの：抜粋にはなし。
