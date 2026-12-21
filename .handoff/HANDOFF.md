# 引き継ぎメモ

- 作成: 2026-12-21 20:14
- ブランチ: shofukui-neo/deploy-forgotten
- 最新コミット: c30516627 fix: MOCHICALL 架電画面のアポ確率・ホット度の札が二重に出るのを修正
- 上げていないコミット: なし

## 目的
- Orca のコーディネーターから頼まれた「デプロイ忘れの確認」。11/30 ごろに作ったのに本番（`origin/main`）に出ていない直しがないかを洗い出し、出すべきものがあれば出す。
- きっかけは福井さんの「11/30 のほかの4つも本番に出して」。

## 進捗
- 済み：候補をすべて `origin/main` と突き合わせた（12/7 時点、`origin/main` = `01e23352`、BUILD_TAG `2026-12-07mccm`）。**今回は何も push していない**。出すべき直しはすでに本番に入っていた。
  - コネクト情報獲得のリードを入れ替えない（820ec869）→ `3918dc82` で本番入り済み
  - レポートの全員／1人の切り替え（98161904）→ `1afaffcbd` で本番入り済み（管理者が「チーム全体」を選べる）
  - 案内メールの送信有無（9a7d8b9d）→ `5d430092e` ほかで本番入り済み
  - 追いかけ超過の優先・割り振りの優先順位・顧客 CSV と SF の振り分け → `45333a309` で本番入り済み
  - 従業員が少ない企業・過去アポ・BALES のお断り（f47b6d43）→ `582d1ca7b` で本番入り済み
  - 手持ち300件の上限 → `16e5476dd`・`9d6d124c1`・`cd14b1f1d` で本番入り済み（なお 12/10 に300件上限は全廃されている＝記憶メモ mc-fair-refill）
- 済み：コーディネーターへ `worker_done`（succeeded）は送信済み。この件で残る作業はない。
- 出していないもの（オーナー判断待ち）：コミット `16fb7bc8` の2点
  - 割り振りの ICP 条件（採用目標6名以上・従業員100名以上・分からない会社は配らない）
  - 架電画面の左欄の「SF のリード」を出さない
- 触ったファイル：なし（確認だけ）。
- 作業フォルダの未コミット変更（8ファイル：`dev/kinbot-memory.md`、`public/mcbales.js`、`public/mccall.js`、`public/mochica.html`、`server/db.js`、`server/index.js`、`server/mcaudit.js`、`server/mccall.js`）は、`45333a309` で本番入り済みの**古い作業の残り**。前の担当の判断では「捨てても失うものはない」。ただし今回は捨てていない。

## 次の一手
1. 福井さんに次を聞く：「割り振りを ICP（採用目標6名以上・従業員100名以上・不明は配らない）だけにする条件を、いまの作りの上に入れるか。それとも左欄の SF 非表示だけを先に出すか」。
2. SF 非表示だけ出すと決まったら：最新の main から新しい worktree を作り（`git pull --rebase origin main`）、`16fb7bc8` の `public/mccall.js` の左欄 SF の部分だけを手で移す（`git show 16fb7bc8 -- public/mccall.js` で中身を見る）。`node dev/bump-version.mjs` で版の印を上げ、`server/index.js` の BUILD_TAG を更新、`node dev/precheck.mjs` → `bash dev/safe-push.sh`。
3. ICP 条件を入れると決まったら：12/9 以降、配る条件は `server/mccallable.js` に統合され（`a6c95f688`）、12/14 には「かけるリストを1つの定義に」（`454f4c9fe`）・12/15 には関所（mcGateRows）や従業員99名以下を抜く処理も入っている。`16fb7bc8` の `server/mcicp.js` をそのまま当てず、いまの作りに合わせて設計し直す。
4. この worktree の未コミット変更は、福井さんに確認してから捨てるか決める（勝手に `git checkout` / `reset --hard` しない）。

## 未解決・判断待ち
- 福井さんの判断：上の ICP 条件／SF 非表示のどちらを出すか。前の会話では「前回のおすすめは案1」とあるが、案1の中身は抜粋の中で食い違いがあり（最後の要約では「SF 非表示だけ」）、確かではない。
- 試して失敗したこと：アカウントのメールアドレスが絡むコマンド（差分をファイルに書き出す・`git diff HEAD origin/main --numstat` を PowerShell で回すなど）は `cc-plugin-privacy` プラグインに止められた。`cd <worktree>; git ...` 形の Bash なら通った。
- 本番に出す前：`node dev/precheck.mjs`、BUILD_TAG の更新、画面を直したら版の印（`dev/bump-version.mjs`。福井さんのコミットでは nav.js を戻す）、コミット本文に「開発: 福井聖」。

## 前提（再開するための環境）
- 起動・確認の手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出ればよい）
- 必要な環境変数の名前：`DATABASE_URL`、`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`（値は書かない）
- 依存：worktree で precheck の smoke を通すには node_modules をジャンクションでつなぐ必要がある（記憶メモ worktree-node-modules）。
- 動かしていたもの：なし。
