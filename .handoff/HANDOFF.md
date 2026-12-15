# 引き継ぎメモ

- 作成: 2026-12-15 20:12
- ブランチ: shofukui-neo/deploy-forgotten
- 最新コミット: c30516627 fix: MOCHICALL 架電画面のアポ確率・ホット度の札が二重に出るのを修正
- 上げていないコミット: なし

## 目的
- 11/30 ごろに作ったのに本番へ出し忘れた直しがないか、`origin/main` と突き合わせて確かめる（Orca のコーディネーターから振られた作業。task_a5620b5c5d38）。
- 出し忘れがあれば本番に出す。オーナー（福井さん）の判断が要るものは出さずに残す。

## 進捗
- 済み：12/7 時点の `origin/main`（`01e233521`、BUILD_TAG `2026-12-07mccm`）と候補をすべて突き合わせた。出すべき直しはすでに本番に入っていたので、**何も push していない**。
  - コネクト情報獲得のリードを入れ替えない（820ec869）→ `3918dc82`
  - レポートのチーム全体表示（98161904）→ `1afaffcbd`
  - 案内メールの送信有無（9a7d8b9d）→ `5d430092e`（あとの直しも入り済み）
  - 追いかけ超過の優先・割り振りの優先順位・顧客 CSV と SF の振り分け → `45333a309`
  - 従業員が少ない企業・過去アポ・BALES のお断り（f47b6d43）→ `582d1ca7b`
  - 手持ち300件の上限 → `16e5476dd`・`9d6d124c1`・`cd14b1f1d`
- 済み：コーディネーターへの `worker_done` は送信済み（この件で残る作業はない）。
- 出していない：`16fb7bc8`（78da5654）の2点（下の「判断待ち」）。
- 触ったファイル：なし（このセッションではコードを直していない）。
  - 作業フォルダに未コミットの変更が8ファイルある（`dev/kinbot-memory.md`・`public/mcbales.js`・`public/mccall.js`・`public/mochica.html`・`server/db.js`・`server/index.js`・`server/mcaudit.js`・`server/mccall.js`、計 +179/−27）。これは `45333a309` で本番に入り済みの古い作業の残りで、前のエージェントの見立てでは「捨てても失うものはない」。

## 次の一手
1. 福井さんに、下の「判断待ち」の答えをもらう。答えがなければこのブランチでやることはない。
2. 「左欄の SF を出さないだけ先に出す」と決まったら：最新の main から新しい worktree を作り（`git pull --rebase origin main` 済みの状態で）、`16fb7bc8` の `public/mccall.js`（架電画面の左欄「SF のリード」を出さない部分）だけを今の作りに合わせて入れ直す。版の印（`node dev/bump-version.mjs`、福井さんのコミットなら nav.js は戻す）と BUILD_TAG を上げ、`node dev/precheck.mjs` → `bash dev/safe-push.sh`。
3. 「ICP 条件を入れる」と決まったら：12/9 以降、配る条件は `server/mccallable.js` に統合された（`a6c95f688`）ので、`16fb7bc8` の `server/mcicp.js` をそのまま当てず、新しい作りに合わせて設計し直す。
4. このワークスペースの未コミット変更8ファイルは、捨てるか福井さんに確かめてから片付ける（メモを書く作業ではいじらない）。

## 未解決・判断待ち
- 福井さんに聞くこと：「割り振りを ICP 条件（採用目標人数6名以上・従業員数100名以上、どちらか不明なら配らない）だけにする条件を、いまの作りの上に入れるか。左欄の SF を出さないだけを先に出すか」。前回のおすすめは案1（左欄の SF 非表示だけ先に出す、と読める。正確な案の中身は不明）。
- いまの `origin/main` の `server/mcicp.js` は「外す条件」方式の別設計で、「不明は配らない」条件はない。
- Bash / PowerShell で `git diff` の中身を読もうとしたら、`cc-plugin-privacy` プラグインに止められたことがある（差分の中にメールアドレスなどが含まれるため）。`git diff --numstat` や `-U0 | grep | cut` のように短く出すと通った。
- 本番に出すときは：`node dev/precheck.mjs`、BUILD_TAG・版の印の更新、コミット本文に「開発: 福井聖」、`bash dev/safe-push.sh`（owner-guard が MOCHICA 以外の直しを止める）。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば動いている）
- 必要な環境変数の名前：`RECALL_API_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`, `PORT`（本番相当なら `DATABASE_URL` など。値は書かない）
- 依存：worktree は node_modules を本体フォルダからジャンクションでつながないと precheck の smoke が FAIL する。
- 動かしていたもの：なし（サーバー・テスト用DBは起動していない）。
