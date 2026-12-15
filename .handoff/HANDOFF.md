# 引き継ぎメモ

- 作成: 2026-12-15 20:10
- ブランチ: detached @ c665e6a50
- 最新コミット: c665e6a50 fix: BALES のデータで MOCHICALL を上書きしないよう取り込みを停止
- 上げていないコミット: なし（コミットしていない変更あり：`public/mccall.css`・`public/mccall.js`・`public/mochica.html`・`server/mcreview.js`、未追跡：`dev/cmdemo.mjs`・`dev/demo/`）

## 目的
- もとは福井さんの依頼（2026-12-07）「オートコールオンの挙動確認のためデモ作成して」。MOCHICALL のコールモード（記録 → 次の会社 → 3秒 → 自動発信）を、本物の画面とサーバー・手元だけの DB（PGlite）で触れるデモ。本番・SF・Zoom には何も届かない。デモ（`dev/cmdemo.mjs`・`dev/demo/`）は**コミットしない**。
- 12/15 はこの worktree で、福井さんの依頼「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるようにまとめて表示」を作業していた（差分とコメントから読み取った。会話の抜粋には無い）。

## 進捗
- 済み（12/7〜12/14）：`dev/cmdemo.mjs` でデモを作成・画面なし Chrome で確認済み（1本目は手で発信→以後自動・番号なし／形のおかしい番号で止まり理由が出る・「飛ばす」で再開・管理者のメンバー別カードでオン／オフ）。
  - アカウント：管理者 `kanri@demo.local`、インターン森さん `mori@demo.local`（コールモード：オン）、大沢さん `osawa@demo.local`。パスワードは `dev/cmdemo.mjs` の `PASS`。
- 済み：以前見つけた `server/mcprefs.js` の正規表現の誤り（`[^s@]`）は、いまの HEAD では `[^\s@]` に直っている（95行目・122行目）。対応不要。
- 済み（12/15・デモ）：`dev/cmdemo.mjs` に口コミのデモを追加（135行目〜）。本番から取り出した口コミ `dev/demo/reviews/`（`items.psv`・`sources.json`）の会社を、同じ会社名で森さんの分に足し、`POST /api/mccall/reviews/import` で入れる。
- 途中（12/15・本番に出す予定の変更・未コミット）：口コミの「要点」表示
  - `server/mcreview.js`：`REVIEW_THEMES`（定着・離職／教育・育成／人手不足＝困りごと、選考の進め方／残業・休み／給与・評価＝話のきっかけ、良い点＝評価4以上）・`themesOf`・`digestReviews` を追加。言葉の決まりだけで分ける（AI は呼ばない＝お金は増えない）。困りごとは評価の低い口コミを代表に、代表は別テーマと重ならないように選ぶ。困りごと2件以上なら「多い困りごと：…」の1文（hook）。API の返事に `items[].themes` と `digest` を足した。
  - `public/mccall.js`：口コミ欄を、テーマの札＋代表の1件（2行まで）の並びに変更。札を押すとそのテーマの口コミだけその場で開く。全部の口コミは「すべての口コミ」にたたむ。同じ口コミが2テーマの代表なら1行に札2つ。
  - `public/mccall.css`：`.mcc-rv-hook`・`.mcc-rv-dig`・`.mcc-rv-t`（pain=赤み・good=緑）など追加。
  - `public/mochica.html`：版の印を `mccall.css?v=20261215rv1`・`mccall.js?v=20261215rv1` に上げた。
  - どこまで確かめたかは不明（コメントに「2026-12-15 デモで見つけた」とあるので、デモで画面は見ている）。`BUILD_TAG` は未更新、`node dev/precheck.mjs` は回したか不明、コミット・push はしていない。
- 触ったファイル：上の4ファイル、`dev/cmdemo.mjs`、`dev/demo/`（PGlite と口コミのデータ）、worktree 直下の `node_modules`（本体へのジャンクション）。

## 次の一手
1. 本番の最新と比べる：口コミの要点が別の場所から既に出ていないか確かめる（`git fetch origin main` → `git grep -n digestReviews origin/main -- server/mcreview.js`）。出ていればこの差分は捨ててよいか福井さんに聞く。
2. 出ていなければ、デモで見た目を確かめる：`node dev/cmdemo.mjs` → `http://localhost:8302/mochica.html#call`（`mori@demo.local`）で口コミ欄を開き、札・代表の1件・「すべての口コミ」・hook の文を見る。
3. 本番に出す：この worktree は detached なので、`git switch -c <新しいブランチ>` してから `git pull --rebase origin main` → `server/index.js` の `BUILD_TAG`・`BUILD_FEATURES` を更新 → `node dev/precheck.mjs` → コミット（4ファイルだけ。`dev/cmdemo.mjs`・`dev/demo/` は入れない。本文に `開発: 福井聖`）→ `bash dev/safe-push.sh` → Railway の「- kinbot」が success まで見る → `dev/kinbot-memory.md` に1行。

## 未解決・判断待ち
- 口コミの要点の変更を本番に出してよいか・見た目でよいか（福井さんに確認）。分け方の言葉（`REVIEW_THEMES` の正規表現）が現場の口コミに合っているかは未確認。
- `dev/kinbot-memory.md` に rebase の衝突の印（`|||||||` で始まる行）が、いまの HEAD でも3行残っている。消すかは福井さんに確認（共通のファイルなので、田中さんの直しを消さないよう両方の文を残す）。
- 試して失敗したこと：
  - PGlite 0.2.17 はスキーマ作成中に wasm の `unreachable` で落ちる。0.6.1（pglite-socket 0.3.1）を使う。
  - pglite-socket 0.0.2 は package.json の main が実物と合わない（`cmdemo.mjs` に `dist/index.js` を直に読む逃げ道あり）。
  - 番号を `mc_call_leads` だけ書き換えても画面に効かない（画面の番号はリスト管理の元データから出る）。
- 本番に出す前：`node dev/precheck.mjs`、`BUILD_TAG` 更新、版の印（済み・`20261215rv1`）。`dev/cmdemo.mjs`・`dev/demo/`（node_modules・本番から取った口コミを含む）は push に混ぜない。

## 前提（再開するための環境）
- 起動：この worktree で `node dev/cmdemo.mjs`（ポート 8302・8303・18302。残っていたら止めてから）。「止めるときは」の行が出るまで約1分。管理者は `http://127.0.0.1:8302/mochica.html#list`（ホスト名を分けて同じブラウザで2人ログインできる）。
- 本体の確認手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`
- 環境変数：デモは自前で用意し、鍵の入った環境変数は消して動かす。家で入れるものは無い。
- 依存：
  - worktree 直下の `node_modules` は本体 `kinbot/node_modules` へのジャンクション。家では作り直す（`New-Item -ItemType Junction -Path <worktree>\node_modules -Target <本体>\node_modules`）。
  - `dev/demo/` に `@electric-sql/pglite@0.6.1` と `@electric-sql/pglite-socket` が要る。無ければ `dev/demo` で `npm install @electric-sql/pglite@0.6.1 @electric-sql/pglite-socket`（本体の package-lock.json は触らない）。
  - 画面の確認は `playwright-core`（本体の node_modules）。確認用スクリプトは一時フォルダにあったので家には無い。
- 動かしていたもの：デモのサーバー（別の PowerShell 窓）。窓を閉じると止まり、データも消える。
