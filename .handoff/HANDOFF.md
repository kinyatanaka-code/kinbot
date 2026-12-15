# 引き継ぎメモ

- 作成: 2026-12-15 20:11
- ブランチ: feat/mc-today-src-band
- 最新コミット: 75ac006a2 kinbot for PS：会社名だけを取る（後ろの先方の名前を外す）
- 上げていないコミット: なし（ただし、コミットしていない変更が6ファイルある）

## 目的
- 福井さんの依頼（2026-12-07）：リスト管理で、各メンバーの「今日の分（200件）」がどのリードソースから何件かを、帯の比率で一目で見られるようにする。
- 第1段（管理者の「インサイドの『かける』の状態」の表に帯の列）は本番に出し済み（60f51c6ce）。
- 第2段（いまの作業）：福井さん「段で見るの画面のメンバー別を開いた後の画面でも帯を出して」。

## 進捗
- 済み（本番）：第1段。`server/mccall.js` の readiness が `today.srcs` に全員分を1回の GROUP BY で返す。式は切り口「リードソース」と同じ（seg.source → リストのリード元 → 取り込み元）。かけ終わった会社も含めて数える。試験は `dev/mccall_ready_test.mjs` に追加済み。
- 済み（未コミット）：第2段。
  - `public/mccall.js`：帯の部品を `srcKit(items)` にまとめ、管理者の表とメンバー別画面で共通にした。入口は `window.mcTodaySrcBand(j, owner)`。所有者名の空白を外す正規表現が `/[s　]+/` に壊れていたのを `/[\s　]+/` に直した（直す前は帯が出なかった）。
  - `public/mcbales.js`：`memberView` の「今日かけるリスト」の行の下に `<div data-mtband>` を置き、readiness を読んで帯＋ソースごとの件数・％を出す。readiness は管理者専用・2分は覚えるので、管理者以外には出ない。
  - `public/mccall.css`：`.mcc-srcmem` 系のスタイルを追加。変数が無い画面でも色が出るよう `var(--c-line,#D9ECEE)` などの予備の色を付けた。
  - `public/mochica.html`：版の印を `mccall.css` / `mccall.js` / `mcbales.js` とも `?v=20261207sb1` に上げた。
  - `server/index.js`：`BUILD_TAG` を `2026-12-07srcband2 …` にし、`BUILD_FEATURES` に1行足した。サーバーの動きは変えていない。
  - `dev/kinbot-memory.md`：ログに1行足した。
- 確認済み：部品を単体で動かし、帯が3区画で出ることと件数・％の表示を確かめた。precheck は「正規表現の直し」の前に一度通っている。
- 画面そのものは、まだ本番でもローカルでも見ていない。
- 触ったファイル：上の6つ（`git diff --stat HEAD` で合計 +51 / -25）

## 次の一手
1. `git pull --rebase origin main` で最新を取り込む（12/7 から日がたっているので、ぶつかる可能性が高い。`BUILD_TAG` の行・`dev/kinbot-memory.md`・`public/mochica.html` の版の印は、両方の直しを残す）。
2. 正規表現を直した後の状態で、`node dev/precheck.mjs` をもう一度回す。
3. 福井さんに「コミットして `bash dev/safe-push.sh` で出してよいか」を確かめる（12/7 の時点で返事待ちのまま止まっている）。
4. 許可が出たらコミットする。本文に `開発: 福井聖` を入れ、`bash dev/safe-push.sh` で上げる。その後 `gh api repos/kinyatanaka-code/kinbot/commits/<sha>/status` で「- kinbot」が success になるまで見る。
5. 本番の mochica.html →「リスト管理」→「段で見る」→ メンバーのカードを開き、帯が出ることを管理者で確かめる。
6. メモリの `todayana-wt` などと同じ形で、本番に出したことを `dev/kinbot-memory.md` とメモリに残す。

## 未解決・判断待ち
- 福井さんへ：第2段を本番に出してよいか（返事待ち）。
- **git stash に残りがある**：12/7 に `git stash` → `pull --rebase` → `git stash pop` をしたとき `public/mccall.css` がぶつかった。手で解消したが、stash の項目は消えずに残っている。中身はいまの作業フォルダの変更と同じはず。`git stash list` で確かめ、ほかのセッションの項目を消さないよう、自分の分だけを確かめてから drop する（消すかどうかは不明なので、無理に消さない）。
- 衝突の解消では、`public/mccall.css` のぶつかり印を sed で消して、両方の行を残した。見た目の崩れがないか、本番でも確かめる。
- 「どこから」は SF 側のリードソース（資料請求・ウェビナーなど）の意味で取っている。「今日の分に入れた選び方」（過去失注・ホットなど）の内訳が欲しかったのかは、福井さんにまだ確かめていない。
- 本番に出す前に：`node dev/precheck.mjs`。版の印と BUILD_TAG は上げてあるが、pull で上書きされていないか確かめる。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 試験：`MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccall_ready_test.mjs`（PGlite は dev/demo に無いので、作業用フォルダに入れて指す。メモリの `pglite-for-tests` を参照）
- 環境変数（名前だけ）：`DATABASE_URL`、`RECALL_API_KEY`、`SESSION_SECRET`、`GEMINI_API_KEY`、`PORT`、`MCCALL_TEST_PGLITE`
- 依存：この worktree の `node_modules` は、本体（`kinbot/kinbot/node_modules`）へのジャンクションになっている。家で作り直すときも、ジャンクションを張るか `npm ci` をする（`package-lock.json` は push に混ぜない）。
- 動かしていたもの：なし（サーバー・試験用の DB は止めてある）
- `server/index.js` に対する Bash の grep / awk は、プライバシーのプラグインに止められる。調べるときは Grep ツールか Read を使う。
