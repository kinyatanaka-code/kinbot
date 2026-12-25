# 引き継ぎメモ

- 作成: 2026-12-25 10:16（git の状態を調べた時刻）
- ブランチ: work/latest
- 最新コミット: 0ab842db1 chore: 最新状態をデプロイへ反映
- 上げていないコミット: なし（ただし、下の「未コミットの変更」がある）

## 目的
- MOCHICALL の AI 処理で、通話の文字起こしなどの社内データを外部の AI に送らず、社内／ローカルの Ollama（無料モデル）だけに渡す「MOCHICALL AI Router」を入れる。
- きっかけ：`dev/kinbot-memory.md` に足した行に「2026-12-18 ユーザー依頼（無料モデルを使う MOCHICALL AI Router）」とある。依頼した人の名前は不明。
- 注意：今回渡された会話の抜粋（12/24）に、この変更の話は出てこない。抜粋は「社名変更を調べて最新にする」作業で、コードは別の worktree（`wt-apooff`・ブランチ `feat/mc-rename`）にある。そのため、AI Router の内容はいまの差分と前回のメモ（12/24 20:05）から書いた。

## 進捗
- 済み（すべて未コミット。前回のメモから進んだ様子はない。`server/mcai_router.js`・`server/mcfill.js`・`dev/mcai_router_test.mjs` の更新日時は 12/18 の朝）：
  - `server/mcai_router.js`（新規）：入口は `callMochicaAI(sys, prompt, { classification, maxTokens, json })` と `mochicaAiStatus()`。区分 `internal` は Ollama だけを使い、失敗しても外部へ切り替えない。接続先が localhost・`.internal`・社内の IP でなければ、未設定と同じ扱いにする。外部の AI（Groq・OpenRouter）は、区分 `synthetic_test` と明示の許可・鍵・モデルがそろったときだけ使う。
  - `server/mcsched.js`（日程打診の判定）：Gemini（`callLLMPublic`）をやめて `callMochicaAI` に替えた。Ollama が未設定なら `schedPump` は何もせず、`schedState.lastErr` に理由を残す。判定に `provider`・`model` も保存する。
  - `server/mcfill.js`（文字起こしから採用情報の候補を拾う）：Gemini の直接呼び出しをやめて `callMochicaAI` に替えた。`aiOn()` は `MCCALL_FILL_AI=1` と Ollama の設定が両方そろったときだけ true。
  - `dev/mcfill_test.mjs`：A7 に「Ollama が無ければ止まる・そろえば動く」の確認を足した。
  - `dev/mcai_router_test.mjs`（新規）：ルーターの試験。説明書によると、通信は差し替えてあり外の AI にはつながない。
  - `dev/mochicall-ai-router.md`（新規）：設定のしかたと、切り替えた範囲の説明。
- 途中：
  - 切り替えたのは第一段の2か所だけ。ほかの AI の処理は元のまま（段階的に移す予定）。
  - Ollama への実接続と本番の設定は未実施（`dev/kinbot-memory.md` の行に記載）。
  - 試験と `node dev/precheck.mjs` が通るかは不明。今回、試験を回そうとしたが、実行の許可が無く回せなかった。
- 触ったファイル：上の6つのほか、`server/index.js`（1行だけの変更。前回のメモによると、BUILD_TAG の頭に `2026-12-18mcairouter` を足しただけで、`BUILD_FEATURES` への追記は無い）、`dev/kinbot-memory.md`（1行足した）
- この変更と関係なさそうな未追跡のもの：
  - `dev/配分_デモ.html`：何のためのものか不明。
  - `wt-pushview/`：前回のメモによると、本体フォルダの中に作られた別の worktree とみられる。中の作業は不明。

## 次の一手
1. 福井さんに「AI Router を出すか、やめるか」を聞く（理由は下の「判断待ち」）。答えが出るまで main に上げない。
2. 待つ間に試験を回す：`node dev/mcai_router_test.mjs` と `node dev/mcfill_test.mjs`。`ls dev | grep -i sched` で日程打診の試験があれば、それも回す。
3. 出すと決まったら、`git fetch origin` のあと `origin/main` から新しい worktree を作り、上の変更だけを移す。main はこのブランチの元より先に進んでいるため、`mcsched.js` と `mcfill.js` は main 側の直しも残す。`server/index.js` は差分を当てず、最新の `BUILD_TAG` の前へ書き足し、`BUILD_FEATURES` にも足す。
4. `node dev/precheck.mjs` で FAIL が無いことを確かめ、本文に「開発: 福井聖」を入れてコミットする。`bash dev/safe-push.sh` で上げ、Railway の「- kinbot」が success になるまで見届ける。

## 未解決・判断待ち
- 福井さんに聞く：
  - **この変更を出すと本番の動きが変わる。** 本番に Ollama の設定が無ければ、日程打診の AI 判定が止まり、判定の無い記録はメモの言葉だけで数える形になる。本番に Ollama があるかは不明。
  - `dev/配分_デモ.html` と `wt-pushview/` は残すか。どちらも push に混ぜない（`git add -A` は使わず、ファイルを名指しで足す）。
- 田中さんの許可が要る：Railway に Ollama のサービスを足す場合（CLAUDE.md の「お金がかかる直し」に当たる）。
- 抜粋の会話で返事待ちのもの（社名変更。コードはこの worktree に無い。1,328社の書き換えは本番で済み）：
  1. 旧社名で禁止企業や商談中に登録されていて、直さず止めた128社を新社名にするか。会話で出したおすすめは、先に禁止・商談中の登録へ新社名を足してから直す順。
  2. 合併で無くなった241社を、合併先の社名に変えるか、かける対象から外すか。おすすめは、先に合併先との重なりを調べること。
  - 書き換えた分は、run `rename-2026-12-24T03:44` を指定して `POST /api/mccall/rename/undo`（管理者だけ）でまとめて戻せる。
- 試して失敗したこと：AI Router については記録が無く不明。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）
- 環境変数の名前（値は書かない）：`MCCALL_OLLAMA_URL`、`MCCALL_OLLAMA_MODEL`、`MCCALL_FILL_AI`、`MCCALL_FILL_AI_DAILY`。外部の試験用は `MCCALL_AI_EXTERNAL_TESTS`、`MCCALL_AI_TEST_PROVIDERS`、`MCCALL_GROQ_FREE`、`GROQ_API_KEY`、`MCCALL_GROQ_MODEL`、`OPENROUTER_API_KEY`、`MCCALL_OPENROUTER_MODEL`
- 依存：新しいPCでは `npm ci`。`package.json` に変更は無い。別の worktree で回すときは `node_modules` をジャンクションでつなぐ（無いと precheck の smoke が FAIL になる）。`package-lock.json` は push に混ぜない。
- 動かしていたもの：この変更のためのサーバーや DB があったかは不明。手元で実際の判定を試すなら、Ollama とモデルを入れて `MCCALL_OLLAMA_URL` と `MCCALL_OLLAMA_MODEL` を設定する。
