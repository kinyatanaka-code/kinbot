# 引き継ぎメモ

- 作成: 2026-12-14 20:09
- ブランチ: feat/mc-reviews
- 最新コミット: ada220680 docs: 口コミ集めの OpenWork はログインした状態で読む決まりを記録
- 上げていないコミット: 1件（ada220680。`dev/kinbot-memory.md` に1行足しただけ）

## 目的
- 福井さんの依頼「テレアポ画面（MOCHICALL の架電画面）に口コミ表示を追加。DB に企業と職種に紐づく形で口コミを追加。口コミの収集ロジックを Claude in Chrome で構築」。
- 出どころは OpenWork・転職会議・就活会議（学生の選考体験記）・Indeed の4つ（福井さん「全部」）。残すのは要点（120字まで）＋口コミの番号だけで、本文は持たない（福井さんの選択。転載にしないため）。

## 進捗
- 済み（本番へ出した）：353403a85 feat: 口コミの表示・DB・集める API・手順書。f5a3a31c9 docs: 試しに集めて分かったことを追記（どちらも safe-push で origin/main へ）。
  - 本番で3社・37件を試しに集めた（福井さんの許可「出して3社だけ試す」）。
- 済み（コミットのみ・未push）：ada220680 で `dev/kinbot-memory.md` に「OpenWork は福井さんが Browser 2 でログインした状態で読む」決まりを記録。
- 途中：f5a3a31c9 の Railway（「- kinbot」）の成否を `gh api .../commits/f5a3a31c9/status` で見届ける処理をバックグラウンドで回していたが、結果は会話に出ていない（不明）。
- 触ったファイル：
  - `server/mcreview.js`（新規。表 `mc_reviews`・`mc_review_checks`、決まりの関数 roleCat/normPosted/urlOk/cleanReviewItem/sortForLead/pickQueue/linkOf/searchName、API。集める会社の一覧は `source` 指定で特定サイトだけ集め直せる。API は引数つき URL を返さず検索名 `q` だけ返す＝集める側の道具で URL が伏せられるため。要点は NFKC をかけず書いたまま残す）
  - `server/mccall.js`（`registerMcReviews(app, { guard, adminOnly, ... })` を登録）
  - `public/mccall.js`（`reviewsHtml(d)` を左の列の researchHtml の下に、`loadReviews(id)` を loadAsk の隣に）
  - `public/mccall.css`（`.mcc-rv-*`。会社の項目と同じたたむ欄、募集職種と同じ職種の口コミは左に緑線で先に並べる）
  - `public/mochica.html`（版の印 `mccall.css?v=20261214rv`・`mccall.js?v=20261214rv`）
  - `server/index.js`（BUILD_TAG 先頭に `2026-12-14rv ...`、BUILD_FEATURES に1行。rebase で kcmove とぶつかり、両方残した）
  - `dev/mcreview-extract.js`（Claude in Chrome の javascript_tool に貼るサイトごとの抜き出し JS）
  - `dev/mcreview-collect.md`（集め方の手順書・試した結果）
  - `dev/mcreview_test.mjs`（決まり・API（PGlite）・重さの試験。すべて通った）
  - `dev/kinbot-memory.md`（記録2行）

## 次の一手
1. 未pushの1件を上げる：`git pull --rebase origin main` → `bash dev/safe-push.sh`（ぶつかったら kinbot-memory.md は両方の行を残す）。
2. Railway の成否を見る：`gh api repos/kinyatanaka-code/kinbot/commits/<上げたハッシュ>/status --jq '[.statuses[] | select(.context|test("kinbot")) | "\(.context)=\(.state)"]'` で「- kinbot=success」を確認（f5a3a31c9 の分も未確認なら一緒に）。
3. 本格的に集める：`dev/mcreview-collect.md` の手順で、Claude in Chrome（Browser 2・本番に管理者でログイン済み）で集める会社の一覧 API から順に集める。OpenWork は先に福井さんがログインしているか（口コミ一覧の「無料のユーザー登録をお願いします」が消えているか）を確かめる。

## 未解決・判断待ち
- Indeed は検索の時点で人の確認（Cloudflare）が出て、3社とも集められなかった。確認を押して越えることはしない決まり。Indeed をどうするか（あきらめる・別の道）は福井さんに聞く。
- 試した結果：転職会議がいちばん使える（未ログインで1件80字ほど・中小でも10〜300件）。OpenWork は未ログインだと1件20字ほど・中小は0件が多い。就活会議は中小ではほとんど無い。
- 抜き出しで気づいたこと：転職会議の投稿日「2025.01.28」は道具が伏せるので「2025年1月」の形で返す。Indeed の会社名は日本語のこともある（/cmp/株式会社…）。
- 本番の口コミが架電画面でどう出るかの目での確認は、会話の中では手元の見本 HTML までで、本番の画面での確認結果は不明。
- push 前は `node dev/precheck.mjs`（safe-push の中でも回る）。画面を直したら mochica.html の版の印と BUILD_TAG を上げる。

## 前提（再開するための環境）
- 起動・確認：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 試験：`MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcreview_test.mjs`（PGlite は dev/demo に無いので作業用フォルダに入れて指す。会話で使ったのは一時フォルダの scratchpad/pgl で、家のPCには無い）
- 必要な環境変数の名前：`RECALL_API_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`, `PORT`, `MCCALL_TEST_PGLITE`（本番の値は書かない）
- worktree の準備：precheck の smoke を通すには node_modules をジャンクションでつなぐ必要がある。
- 動かしていたもの：手元デモ（wt-cmdemo の `dev/cmdemo.mjs` をコピーして起動）は止めてコピーも消した。起動中のものはなし。
- Claude in Chrome：Browser 2 で kinbot 本番（管理者）と OpenWork（福井さん）にログインしておく必要がある。
