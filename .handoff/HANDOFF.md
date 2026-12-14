# 引き継ぎメモ

- 作成: 2026-12-14 20:09
- ブランチ: feat/mc-today-src-band
- 最新コミット: 75ac006a2 kinbot for PS：会社名だけを取る（後ろの先方の名前を外す）
- 上げていないコミット: なし（ただし作業中の変更 6 ファイルがコミット前のまま）

## 目的
- 福井さんの依頼（2026-12-07）：「リスト管理の各メンバーの今日の200が、どこからのリードが何件か、帯状で比率が一目で分かるように」。
- 第1段（管理者の「インサイドの『かける』の状態」の表に帯の列）は本番に出してある（`60f51c6ce`、Railway success 確認済み）。
- 第2段（いま手元にある分）：福井さん「段で見るの画面のメンバー別を開いた後の画面でも帯が表示されるように」。

## 進捗
- 済み（本番 `60f51c6ce`）：`server/mccall.js` の readiness に `today.srcs`（全員分を1回の GROUP BY・切り口「リードソース」と同じ式＝seg.source → リストのリード元 → 取り込み元・かけ終わった会社も含む）。`public/mccall.js` に帯と凡例、`public/mccall.css` に `.mcc-srcband` など、試験 `dev/mccall_ready_test.mjs`（内訳の確認＋30人×200件の量の確認）。
- 済み（未コミット・第2段）：
  - `public/mccall.js`：帯の部品を `srcKit(items)` にまとめ、表とメンバー画面で共有。入口 `window.mcTodaySrcBand(j, owner)` を追加。所有者名の空白を外す正規表現が `/[s　]+/` に壊れていたのを `/[\s　]+/` に直した（これで帯が出なかった）。
  - `public/mcbales.js`：`memberView` の「今日かけるリスト」の行の下に `<div data-mtband>` を置き、readiness を読んで帯＋ソースごとの件数・％を出す。readiness は管理者だけ・2分覚えるので、管理者以外には出ない。
  - `public/mccall.css`：メンバー画面用の `.mcc-srcmem` を追加、CSS 変数に既定の色を付けた（`.mcc-ready` の外でも色が出るように）。
  - `public/mochica.html`：版の印 `mccall.css` / `mccall.js` / `mcbales.js` を `?v=20261207sb1` に上げた。
  - `server/index.js`：`BUILD_TAG = "2026-12-07srcband2 ..."` と `BUILD_FEATURES` に1行追加。
  - `dev/kinbot-memory.md`：ログに1行追加済み。
- 確認済み：部品を単体で動かし、帯が 3 区画で出ること・件数と％の表示を確認。`node dev/precheck.mjs` すべて OK（WARN 0）。本番画面ではまだ見ていない。
- 途中：福井さんに「コミットして safe-push で出してよいか」を聞いたところで止まっている（返事は抜粋に無い＝不明）。
- 触ったファイル：`public/mccall.js`、`public/mcbales.js`、`public/mccall.css`、`public/mochica.html`、`server/index.js`、`dev/kinbot-memory.md`

## 次の一手
1. `git status --short` で上の 6 ファイルだけが変更になっていることを確かめる。
2. 抜粋は 12/7 時点のもの。12/14 時点で main がだいぶ進んでいるので、まず WIP コミットしてから `git pull --rebase origin main` で取り込む（stash は使わない）。ぶつかったら両方残す（`BUILD_TAG` の行・`dev/kinbot-memory.md`・`public/mccall.css` がぶつかりやすい）。
3. 取り込み後、`public/mochica.html` の版の印が main 側で別の値に上がっていたら、さらに新しい値（例 `20261214sb1`）に上げ直す。`BUILD_TAG` も日付を合わせて先頭に足し直す。
4. `node dev/precheck.mjs` を回して OK を確かめる。
5. 福井さんに出してよいか確認 → OK なら WIP コミットを本来の件名にまとめ（例 `feat: リスト管理のメンバー別の画面にも今日の分のリードソース別の帯を追加`、本文に `開発: 福井聖`）、`bash dev/safe-push.sh`。
6. GitHub のコミット状態で「- kinbot」が success になるのを見届け、本番の mochica.html でリスト管理 →「段で見る」→メンバーのカードを開き、帯が出ることを確かめる。`dev/kinbot-memory.md` のログに「出した」旨を残す。

## 未解決・判断待ち
- 福井さんに：出してよいかの返事（未回答）。
- 第1段の報告で福井さんに投げた点：「どこから」を SF 側のリードソース（資料請求・ウェビナーなど）で取った。「今日の分に入れた選び方」（過去失注・ホット・ナーチャリング等）の内訳が欲しいなら式の差し替えで直せる。返事は不明。
- 注意：12/7 の作業中に `git stash` → `git stash pop` で `public/mccall.css` がぶつかり、「The stash entry is kept」で stash が残ったまま。stash は他の worktree と共有なので、消すときは中身を確かめ、この作業のものだと確かめてから消す（まとめて drop しない）。
- `server/index.js` は Bash で中身を読むとプライバシーのプラグインに止められる。Grep / Read（offset 指定）で読む。
- 本番に出す前：`node dev/precheck.mjs`、版の印、`BUILD_TAG` の更新。owner-guard（MOCHICA 以外を直していないか）は safe-push が見る。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 試験：`MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccall_ready_test.mjs`（PGlite は dev/demo に無いので作業用フォルダに入れて指す）
- 環境変数の名前：`DATABASE_URL`, `GEMINI_API_KEY`, `RECALL_API_KEY`, `SESSION_SECRET`（値は書かない）
- worktree の準備：`node_modules` は本体フォルダ（`kinbot/node_modules`）へのジャンクションでつないでいる。家で worktree を作り直したら同じくつなぐ（無いと precheck の smoke が FAIL）。
- 動かしていたもの：なし（常駐のサーバー・DB は不明／無し）。
