# 引き継ぎメモ

- 作成: 2026-12-14 20:10
- ブランチ: shofukui-neo/deploy-forgotten
- 最新コミット: c30516627 fix: MOCHICALL 架電画面のアポ確率・ホット度の札が二重に出るのを修正
- 上げていないコミット: なし

## 目的
- 「デプロイ忘れ」の確認。11/30 ごろに作ったのに本番（origin/main）に出ていないかもしれない直しを洗い出し、出ていなければ出す。
- Orca のコーディネーターから振られた作業（task_a5620b5c5d38）。きっかけは福井さんの「11/30 のほかの4つも本番に出して」。

## 進捗
- 済み：候補をすべて origin/main（12/7 時点 `01e23352`、BUILD_TAG `2026-12-07mccm`）と突き合わせた。結論は「出すべき直しはすべて本番に入っている」。今回は何も push していない。
  - コネクト情報獲得のリードを入れ替えない → `3918dc82`
  - レポートのチーム全体表示（`user=all`）→ `1afaffcbd`
  - 案内メールの送信有無 → `5d430092e`（後続の `457d126c2`・`a70fc7689`・`5f763eee6` も入っている）
  - 追いかけ超過の優先・顧客 CSV と SF の振り分け・割り振りの優先順位 → `45333a309`
  - 従業員99名以下・過去アポ・BALES のお断り → `582d1ca7b`
  - 手持ち300件の上限 → `16e5476dd`・`9d6d124c1`・`cd14b1f1d`（ただしその後 12/10 に300件上限は全廃されている）
- 済み：コーディネーターへ `worker_done` を送信済み。この依頼で残る作業はない。
- 出していないもの（オーナー判断待ちで止まっていた分）：コミット `16fb7bc8` の2点
  - 割り振りの ICP 適合条件（採用目標6名以上・従業員100名以上・不明は配らない）
  - 架電画面の左欄の「SF のリード」を出さない
- 触ったファイル：なし（コードは一切直していない）。
- 作業中の変更（未コミット8ファイル：`dev/kinbot-memory.md`, `public/mcbales.js`, `public/mccall.js`, `public/mochica.html`, `server/db.js`, `server/index.js`, `server/mcaudit.js`, `server/mccall.js`）は、`45333a309` で本番入り済みの古い作業の残り。捨てても失うものはない（前のエージェントの判断）。

## 次の一手
1. 福井さんに次の1行を聞く：「割り振りを ICP 6名／100名以上だけにして不明は配らない条件を、いまの作りの上に入れるか。左欄の SF を出さないだけを先に出すか（おすすめは案1＝SF 非表示だけ先に出す）」
2. 答えが「SF 非表示だけ」なら：`git pull --rebase origin main` で最新を取り込んでから、`git show 16fb7bc8 -- public/mccall.js` を見て左欄の SF 部分だけを今の `public/mccall.js` に入れ直す。版の印（`node dev/bump-version.mjs`。福井さんのコミットでは `nav.js` の変更を戻す）と `BUILD_TAG` を更新し、`bash dev/safe-push.sh` で出す。
3. 答えが「ICP 条件も入れる」なら：12/9 以降、配る条件は `server/mccallable.js` に統合され（`a6c95f688`）、12/14 に「かけるリストを1つの定義に」（`454f4c9fe`）にもなっているので、`16fb7bc8` の `server/mcicp.js` をそのまま戻さず、今の作りに合わせて設計し直す。
4. この worktree の未コミット8ファイルは古い残りなので、新しい作業に使わない。作業するなら最新の main から新しい worktree を作る（消すかどうかは福井さんが決める）。

## 未解決・判断待ち
- 福井さんへ：上の ICP 条件／SF 非表示の判断（田中さんの許可が要るかは不明。お金はかからない直し）。
- 試して失敗したこと：Bash／PowerShell で `git diff` を一括で出すコマンドが `cc-plugin-privacy` プラグインに止められた（メールアドレスらしき文字を含む出力のため）。ファイルを絞った `git diff -U0` や `git grep` なら通った。
- 本番に出す前に必要な確認：`node dev/precheck.mjs`、`BUILD_TAG`・`BUILD_FEATURES` の更新、版の印の更新、コミット本文に「開発: 福井聖」、`bash dev/safe-push.sh` で上げ、Railway の「- kinbot」が success まで見届ける。

## 前提（再開するための環境）
- 起動・確認の手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）
- 必要な環境変数の名前：`RECALL_API_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`, `DATABASE_URL`（値は書かない）
- 入れ直しが要る依存：worktree では `node_modules` を本体フォルダからジャンクションでつながないと precheck の smoke が FAIL する。
- 動かしていたもの：なし（サーバーやテスト用DBは起動していない）。
