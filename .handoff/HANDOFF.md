# 引き継ぎメモ

- 作成: 2026-12-24 20:05
- ブランチ: work/latest
- 最新コミット: 0ab842db1 chore: 最新状態をデプロイへ反映（2026-12-18）
- 上げていないコミット: なし（ただし下の「未コミットの変更」がある）

## 目的
- MOCHICALL の AI 処理で、社内データ（通話の文字起こし）を外部の AI に送らず、社内／ローカルの Ollama（無料モデル）だけに渡す「MOCHICALL AI Router」を入れる。
- きっかけ：`dev/kinbot-memory.md` に足した行に「2026-12-18 ユーザー依頼（無料モデルを使う MOCHICALL AI Router）」とある。依頼した人の名前は不明。
- 注意：今回渡された会話の抜粋に、この変更の話は出てこない。抜粋は「社名変更を調べて最新にする」作業で、コードは別の worktree（`wt-apooff`・ブランチ `feat/mc-rename`）にあり、本番に出し済み（ec3b751c8・9643b2ade）。このメモの AI Router の内容は、いまの差分と前回のメモ（12/21）から書いた。

## 進捗
- 済み（すべて未コミット。ファイルの更新日時は 12/18 の朝で、12/21 のメモから中身は進んでいない）：
  - `server/mcai_router.js`（新規）：`callMochicaAI(sys, prompt, { classification, maxTokens, json })` と `mochicaAiStatus()`。区分 `internal` は Ollama だけを使い、失敗しても外部へ切り替えない。接続先が localhost・`.internal`・社内の IP でなければ使わない。外部の AI は、区分 `synthetic_test` と明示の許可・鍵・モデルがそろったときだけ（試験用）。
  - `server/mcsched.js`（日程打診の判定）：Gemini（`callLLMPublic`）をやめて `callMochicaAI` に替えた。Ollama が未設定なら `schedPump` は何もせず、`schedState.lastErr` に理由を残す。判定に `provider`・`model` も保存する。
  - `server/mcfill.js`（文字起こしから採用情報の候補を拾う）：Gemini の直接呼び出しをやめて `callMochicaAI` に替えた。`aiOn()` は `MCCALL_FILL_AI=1` と Ollama の設定が両方そろったときだけ true。
  - `dev/mcfill_test.mjs`：A7 に「Ollama が無ければ止まる・そろえば動く」の確認を足した。
  - `dev/mcai_router_test.mjs`（新規）：ルーターの試験。通信は差し替えてあり、外の AI にはつながない。
  - `dev/mochicall-ai-router.md`（新規）：設定のしかたと、切り替えた範囲の説明。
- 途中・不明：
  - 切り替えたのは第一段の2か所だけ。ほかの AI の処理は元のまま（段階的に移す予定）。
  - 試験と `node dev/precheck.mjs` を通したかは不明（今回のメモ作りでも回していない）。
  - `BUILD_FEATURES` への追記は、差分では見当たらない。
- 触ったファイル：上の6つのほか、`server/index.js`（BUILD_TAG の頭に `2026-12-18mcairouter` を足しただけ）、`dev/kinbot-memory.md`（1行足した）
- この変更と関係なさそうな未追跡のもの：
  - `dev/配分_デモ.html`（12/17）：何のためのものか不明。
  - `wt-pushview/`（12/23）：本体フォルダの中に作られた、リポジトリ一式のフォルダ（`.git` がファイルなので、別の worktree とみられる）。中の作業は不明。

## 次の一手
1. 福井さんに「AI Router を出すか、やめるか」を聞く（理由は下の「判断待ち」）。答えが出るまで main に上げない。
2. 待つ間に試験を回す：`node dev/mcai_router_test.mjs` と `node dev/mcfill_test.mjs`。日程打診の試験があれば（`ls dev | grep sched`）、それも回す。
3. 出すと決まったら、`origin/main` から新しい worktree を作り、上の変更だけを移す。元が 12/18 のコミットで、main はその後かなり進んでいるため。`server/index.js` は差分を当てずに、最新の `BUILD_TAG` の前へ書き足す（文はやさしい日本語に直し、`BUILD_FEATURES` にも足す）。`mcsched.js` と `mcfill.js` は main 側の直しも残す。
4. `node dev/precheck.mjs` で FAIL が無いことを確かめ、本文に「開発: 福井聖」を入れてコミットする。`bash dev/safe-push.sh` で上げ、Railway の「- kinbot」が success になるまで見届ける。

## 未解決・判断待ち
- 福井さんに聞く：
  - **この変更を出すと本番の動きが変わる。** 本番に Ollama が無ければ、日程打診の AI 判定が止まり、判定の無い記録はメモの言葉だけで数える形になる。本番に Ollama があるかは不明。
  - `dev/配分_デモ.html` と `wt-pushview/` は残すか。どちらも push に混ぜない。`git add -A` は使わず、ファイルを名指しで足す。
- 田中さんの許可が要る：Railway に Ollama のサービスを足す場合（お金がかかる直しに当たる）。
- 抜粋の会話で返事待ちのもの（社名変更。コードはこの worktree に無い）：
  1. 旧社名で禁止企業や商談中に登録されていて、直さず止めた128社を新社名にするか。おすすめは、先に禁止・商談中の登録へ新社名を足してから直す順。
  2. 合併で無くなった241社を、合併先の社名に変えるか、かける対象から外すか。おすすめは、先に合併先との重なりを調べること。
  - 書き換え済みの1,328社は、run `rename-2026-12-24T03:44` を指定して `POST /api/mccall/rename/undo` で戻せる。
- 試して失敗したこと：AI Router については記録が無く不明。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）
- 環境変数の名前（値は書かない）：`MCCALL_OLLAMA_URL`、`MCCALL_OLLAMA_MODEL`、`MCCALL_FILL_AI`、`MCCALL_FILL_AI_DAILY`。外部の試験用は `MCCALL_AI_EXTERNAL_TESTS`、`MCCALL_AI_TEST_PROVIDERS`、`MCCALL_GROQ_FREE`、`GROQ_API_KEY`、`MCCALL_GROQ_MODEL`、`OPENROUTER_API_KEY`、`MCCALL_OPENROUTER_MODEL`
- 依存：新しいPCでは `npm ci`。この変更で新しいライブラリは足していない。別の worktree で回すときは `node_modules` をジャンクションでつなぐ（無いと precheck の smoke が FAIL になる）。`package-lock.json` は push に混ぜない。
- 動かしていたもの：この変更のためのサーバーや DB は不明。実際の判定を手元で試すなら、Ollama とモデルを入れて `MCCALL_OLLAMA_URL` と `MCCALL_OLLAMA_MODEL` を設定する。
