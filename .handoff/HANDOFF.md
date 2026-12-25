# 引き継ぎメモ

- 作成: 2026-12-25 10:23
- ブランチ: feat/mc-today-src-band
- 最新コミット: 75ac006a2 kinbot for PS：会社名だけを取る（後ろの先方の名前を外す）
- 上げていないコミット: なし（ただし、作業中の変更 6 ファイルがコミットされずに残っている）

## 目的
- 福井さんの依頼（2026-12-07）「段で見るの画面のメンバー別を開いた後の画面でも帯が表示されるように」。
- 管理者の「かける」の状態の表に出している「今日の分のリードソース別の帯」（60f51c6ce）を、リスト管理でメンバー別のカードを開いた画面にも出す。

## 進捗
- 済み（コードは書いてあるが、コミットしていない）：
  - `public/mccall.js`：管理者の表（`drawReady`）の中にあった帯の部品を `srcKit(items)` に切り出した。管理者の表とメンバー別の画面で、同じ色・同じ見た目にするため。入口 `window.mcTodaySrcBand(j, owner)` を追加（BALES の所有者名で人を探し、帯とソースごとの件数・％の HTML を返す。該当なし・今日の分なしなら空文字）。
  - `public/mcbales.js`：`memberView` の「かける」などの段のカード（`data-mstg`）のすぐ下に `<div data-mtband>` を置き、`readyData()`（管理者だけ・2分覚える）が読めたら帯を入れる。待たずにほかのカードを先に出す。
  - `public/mccall.css`：メンバー別の画面用の `.mcc-srcmem` などを追加。帯の色の変数に予備の色を付けた。
  - `public/mochica.html`：`mccall.css`・`mcbales.js`・`mccall.js` の版の印を `20261207sb1` に。
  - `server/index.js`：`BUILD_TAG` などの印だけ更新（`2026-12-07srcband2`）。サーバーの動きは変えていない。
  - `dev/kinbot-memory.md`：ログに1行追加。
- 途中：コミットの手前で止まっている。precheck・画面での動作確認をしたかは不明（会話の抜粋にこの作業の記録が無い）。前回のメモ（2026-12-21 20:13）から、変更の対象ファイルと最新コミットは同じ。
- 触ったファイル：上の 6 つ。

## 次の一手
1. まだ要る直しかを確かめる。`git fetch origin` のあと、`git log origin/main --oneline -S'mcTodaySrcBand' -- public` と `git log origin/main --oneline -- public/mcbales.js public/mccall.js | head -30` を見る。もう入っている・画面が作り変わっているなら、福井さんに「出すか捨てるか」を聞く。
2. 出すなら、6 ファイルを WIP コミットにしてから `git pull --rebase origin main`（`git stash` はほかの worktree と共用なので使わない）。
3. ぶつかりやすい所を直す。
   - `server/index.js` の `BUILD_TAG`／`BUILD_FEATURES` と `dev/kinbot-memory.md`：両方の文を残す。
   - `public/mochica.html`：版の印は、main の今の値より新しいものに上げ直す。
   - `public/mccall.js` の `drawReady`：main 側で表が変わっていたら、その新しい形から `srcKit` に切り出し直す。
4. `node dev/precheck.mjs` を回す。手元で起動し、管理者でリスト管理 → 段で見る → メンバー別のカードを開き、帯が出ること・管理者の表と色がそろうことを見る。
5. コミット（日本語・本文に `開発: 福井聖`）して `bash dev/safe-push.sh` で上げ、Railway の「- kinbot」が success になるまで見届ける。

## 未解決・判断待ち
- 福井さんに：12/7 の直しをいまも出したいか（main が大きく進んでいるため）。
- 福井さんに：帯は管理者にしか出ない（`readiness` が管理者だけのため）。それでよいと確認済みかは不明。
- main との差：2026-12-21 時点で 522 コミット遅れ・`mcTodaySrcBand` は main に無し（前回のメモの記録）。今回は git コマンドが許可されず、確かめ直していない。
- 試して失敗したこと：不明（記録なし）。
- 本番に出す前：`node dev/precheck.mjs`、`BUILD_TAG` と版の印の更新、`package-lock.json` を混ぜない。

## 前提（再開するための環境）
- 起動・確認の手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば起動は OK。帯の表示を見るには今日の分のデータが入った DB が要る）
- 必要な環境変数の名前：`DATABASE_URL`, `GEMINI_API_KEY`, `RECALL_API_KEY`, `SESSION_SECRET`
- 入れ直しが要る依存：worktree の `node_modules` は、本体の `node_modules` へのジャンクションでつなぐ（無いと precheck の smoke が FAIL）。家の PC などで本体が空なら `npm ci`。新しく足したパッケージは無い。
- 動かしていたもの：不明（起動中のサーバー・テスト用 DB の記録なし）。
