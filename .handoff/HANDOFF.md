# 引き継ぎメモ

- 作成: 2026-12-21 20:13
- ブランチ: feat/mc-today-src-band
- 最新コミット: 75ac006a2 kinbot for PS：会社名だけを取る（後ろの先方の名前を外す）
- 上げていないコミット: なし（ただし作業中の変更 6 ファイルがコミットされずに残っている）

## 目的
- 福井さんの依頼（2026-12-07）「段で見るの画面のメンバー別を開いた後の画面でも帯が表示されるように」。
- リスト管理の「かける」の状態に出している「今日の分のリードソース別の帯」（60f51c6ce で本番済み）を、メンバー別のカードを開いた画面にも出す。

## 進捗
- 済み（コミット前・作業中の変更として残っている。本番 origin/main には `mcTodaySrcBand` がまだ無い＝出ていない）：
  - `public/mccall.js`：管理者の表の中にあった帯の部品（色の割り当て・帯・凡例）を `srcKit(items)` という関数に切り出し、管理者の表とメンバー別の画面で同じ色・同じ見た目を使えるようにした。入口として `window.mcTodaySrcBand(j, owner)` を追加（BALES の所有者名で人を探し、帯＋ソースごとの件数・％を返す）。
  - `public/mcbales.js`：`memberView` の「今日かけるリスト」の行の下に `<div data-mtband>` を置き、`readyData()`（readiness・管理者だけ・2分覚える）が読めたら帯を入れる。読めるまで待たずにほかのカードを先に出す。管理者以外には出ない。
  - `public/mccall.css`：帯まわりの見た目（`mcc-srcmem` など）を追加。
  - `public/mochica.html`：版の印を `20261207sb1` に上げた（mccall.css・mcbales.js・mccall.js）。
  - `server/index.js`：`BUILD_TAG` を `2026-12-07srcband2 ...` に、`BUILD_FEATURES` に1行追加。サーバーの動きは変えていない。
  - `dev/kinbot-memory.md`：ログに1行追加済み。
- 途中：precheck・動作確認・コミット・push をしたかは不明（会話の抜粋にこの作業の記録が無い）。
- 触ったファイル：上の 6 つ。

## 次の一手
1. このブランチは origin/main から **522 コミット遅れている**（最後のコミットは 12/7、main は 12/21）。まず差分を退避してから最新に乗せる：作業中の変更を WIP コミットにして `git pull --rebase origin main`（`git stash` は他のセッションと共用なので使わない）。
2. ぶつかりやすい所：`server/index.js` の `BUILD_TAG`／`BUILD_FEATURES`（両方の文を残し、日付は今日の版にする）、`public/mochica.html` の版の印（main の今の値より新しい印に上げ直す）、`dev/kinbot-memory.md`（両方残す）、`public/mccall.js` の帯の部分（main 側で表が変わっていたら `srcKit` への切り出しをやり直す）。
3. `node dev/precheck.mjs` を回す（worktree は node_modules のジャンクションが要る）。手元で起動して、管理者でリスト管理→段で見る→メンバー別のカードを開き、帯が「今日かけるリスト」の下に出ること・管理者の表の帯と色がそろっていることを見る。
4. コミット本文に `開発: 福井聖` を入れ、`bash dev/safe-push.sh` で上げる（owner-guard：触っているのは MOCHICA の場所と `server/index.js` の BUILD_TAG だけなので通るはず）。Railway の「- kinbot」が success まで見届ける。

## 未解決・判断待ち
- 12/7 から 2 週間止まっている。main 側で同じ画面（メンバー別・かけるの状態）が作り変わっていて、この直しがもう要らない／別の形で入っている可能性がある。rebase 前に `git log origin/main --oneline -- public/mcbales.js public/mccall.js | head` で確かめ、要らなければ福井さんに「出すか捨てるか」を聞く。
- `readiness` は管理者だけなので、管理者以外のメンバーには帯が出ない（仕様として福井さんに確認済みかは不明）。
- 本番に出す前：`node dev/precheck.mjs`、`BUILD_TAG` と版の印の更新、`package-lock.json` を混ぜない。

## 前提（再開するための環境）
- 起動：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出れば OK）
- 環境変数の名前：`DATABASE_URL`, `GEMINI_API_KEY`, `RECALL_API_KEY`, `SESSION_SECRET`（値は伏せる）
- 依存：worktree には node_modules が無いので、本体の node_modules へのジャンクションを張る（無いと precheck の smoke が FAIL）。本体の node_modules が空なら `npm ci` で戻す。
- 動かしていたもの：不明（起動中のサーバーやテスト用DBの記録なし）。
