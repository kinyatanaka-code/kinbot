# 引き継ぎメモ

- 作成: 2026-12-21 20:10
- ブランチ: work/latest
- 最新コミット: 0ab842db1 chore: 最新状態をデプロイへ反映
- 上げていないコミット: なし（ただし下の「未コミットの変更」がある）

## 目的
- MOCHICALL の AI 処理で、社内データ（通話の文字起こし）を外部の AI に送らず、社内／ローカルの Ollama（無料モデル）だけに渡す「MOCHICALL AI Router」を入れる。
- `dev/kinbot-memory.md` に足した行では「2026-12-18 ユーザー依頼（無料モデルを使う MOCHICALL AI Router）」となっている。依頼した人の名前は不明。
- 注意：この引き継ぎに渡された会話の抜粋は、別の worktree（`wt-cs-faces`・ブランチ `feat/cs-faces`）の「CS管理の採用担当者の顔」の話だった。その作業は本番に出し済み（aa96d97e0・0276bf5f8）で、この worktree の変更とは関係ない。下の内容は、いまの差分から読み取ったもの。

## 進捗
- 済み（未コミット）：
  - `server/mcai_router.js`（新規・107行）：`callMochicaAI(sys, prompt, { classification, maxTokens, json })` と `mochicaAiStatus()`。区分が `internal` のときは Ollama だけを使う。失敗しても外部へは切り替えない。接続先は `MCCALL_OLLAMA_URL` と `MCCALL_OLLAMA_MODEL` で決め、URL が localhost・`.internal`・社内の IP でなければ使わない。外部の AI は `synthetic_test` と `MCCALL_AI_EXTERNAL_TESTS=1` がそろったときだけ使う（試験用）。
  - `server/mcsched.js`（日程打診の判定）：`callLLMPublic`（Gemini 2.5 flash-lite）をやめて `callMochicaAI` に替えた。Ollama が未設定なら `schedPump` は何もせず、`schedState.lastErr` に理由を入れて返る。保存する判定に `provider` と `model` を足した。
  - `server/mcfill.js`（文字起こしからヒアリング項目の候補を拾う）：Gemini を直接呼ぶのをやめて `callMochicaAI` に替えた。`aiOn()` は `MCCALL_FILL_AI=1` と Ollama の設定の両方がそろったときだけ true になる。
  - `dev/mcfill_test.mjs`：A7 に「Ollama が無ければ止める・そろえば動く」の確認を足した。
  - `dev/mcai_router_test.mjs`（新規）：ルーターの試験。通信は差し替えてあるので、外の AI にはつながない。
  - `dev/mochicall-ai-router.md`（新規）：設定のしかたと、今回切り替えた範囲の説明。
  - `server/index.js`：BUILD_TAG の頭に `2026-12-18mcairouter MOCHICALL AI Router local-only` を足した（BUILD_FEATURES は未更新の可能性あり）。
  - `dev/kinbot-memory.md`：先頭近くに 12/18 の行を1行足した。
- 途中・不明：
  - 試験を回したか、`node dev/precheck.mjs` を通したかは不明。
  - `dev/配分_デモ.html`（12/17 作成・未追跡）が何のためのものかは不明。たぶん本番に混ぜないもの。
- 触ったファイル：`server/mcai_router.js`（新規）、`server/mcsched.js`、`server/mcfill.js`、`server/index.js`（BUILD_TAG）、`dev/mcfill_test.mjs`、`dev/mcai_router_test.mjs`（新規）、`dev/mochicall-ai-router.md`（新規）、`dev/kinbot-memory.md`

## 次の一手
1. `git pull --rebase origin main` は、未コミットの変更があるので、そのままでは通らない。先に、だれの依頼かと、出してよいかを福井さんに確かめる（下の「判断待ち」を参照）。
2. 試験を回す：`node dev/mcai_router_test.mjs` と `node dev/mcfill_test.mjs`。`mcsched` に試験があれば、それも回す（`ls dev/ | grep sched`）。
3. `node dev/precheck.mjs` を回して、FAIL が無いことを確かめる。BUILD_TAG の文は日本語のやさしい説明に書き直し、そのときの main の最新の BUILD_TAG の前に足す。
4. 出すと決まったら、`dev/配分_デモ.html` を外してコミットする（本文に「開発: 福井聖」と Co-Authored-By を入れる）。そのあと `bash dev/safe-push.sh` で上げ、Railway の「- kinbot」が success になるまで見届ける。

## 未解決・判断待ち
- **大事：本番の動きが変わる**。いまの本番では、日程打診の判定（`mcsched`）が Gemini で動いている。この変更を出すと、Ollama（`MCCALL_OLLAMA_URL`・`MCCALL_OLLAMA_MODEL`）が本番に無いかぎり判定が止まり、インサイドの「日程打診」の数がメモの言葉だけの数え方に戻る。出す前に、本番に Ollama があるか（Railway に Ollama のサービスを足すのか）を福井さんに聞く。
- Railway に Ollama のサービスを足すのは、「お金がかかる直し（Railway のサービスを足す）」に当たる。田中さんの許可が要る。
- `server/index.js` の BUILD_TAG は共通の場所。ただし MOCHICA の直しとして BUILD_TAG を書き換えるのは、これまでも福井さんのコミットでしてきたことなので問題ない。`mcsched.js`・`mcfill.js`・`mcai_router.js` は `server/mc*.js` なので、福井さんが直してよい範囲。
- `dev/配分_デモ.html` は名前が日本語。push に混ぜない（文字化けの元になる）。消すかどうかは福井さんに聞く。
- この本体フォルダ（`Desktop/kinbot/kinbot`）はほかのセッションと共用。作業は worktree に移すほうが安全。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）。push の前に `node dev/precheck.mjs`。
- 環境変数の名前：`MCCALL_OLLAMA_URL`、`MCCALL_OLLAMA_MODEL`、`MCCALL_FILL_AI`、`MCCALL_FILL_AI_DAILY`、`MCCALL_AI_EXTERNAL_TESTS`、`MCCALL_GROQ_FREE`（値は書かない）
- 依存：本体の `node_modules` が空になることがある。そのときは `npm ci` で戻す（`package-lock.json` は push に混ぜない）。worktree で回すときは、`node_modules` をジャンクションでつなぐ。
- 動かしていたもの：この worktree のために起動していたサーバーや DB は不明（会話の抜粋に出てこない）。ローカルで試すなら Ollama を入れ、`MCCALL_OLLAMA_URL=http://127.0.0.1:11434` のように指す。
