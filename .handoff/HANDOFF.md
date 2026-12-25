# 引き継ぎメモ

- 作成: 2026-12-25 10:23（git の状態を調べた時刻）
- ブランチ: fix/mc-zoom-dial
- 最新コミット: 418946f50 feat: アポ獲得時に商談の長さを選べるように（元にした origin/main の版。このブランチ独自のコミットはまだ無い）
- 上げていないコミット: なし（**直しはすべて未コミットの変更として置いてある**）

## 目的
- 福井さんの依頼（2026-12-24）：「MOCHICALLがたまにZOOMとつながらなくなる課題を解決して」。
- 発信は `zoomphonecall://番号` を Chrome から Zoom アプリに渡すだけで、成否が画面に返らない。前は届かなくても「発信しました」と出て、かけ直しも2回押しだった。
- 届かなくなる現象そのものは kinbot 側では止められない。そのため「画面が気づいて、1回押すだけでかけ直せる」形にした。

## 進捗
- 済み：原因の調べ。12/16〜24 の架電 約2,000件で「かける」を押した時刻と Zoom の発信履歴を比べた。
  - ふつうは5秒以内に発信、ときどき15〜120秒遅れる。12/17 11:28 の岩浪さんの報告の前後は約7分間、発信が無かった。
  - 同じ時刻にほかの人は発信できていて、サーバーと Zoom の連携も正常。各自のパソコンの Chrome → Zoom アプリの受け渡しで切れているとみている（なぜ切れるかは kinbot からは見えない）。
  - 別の不具合も見つけた：「番号→3」のような書き足しのある番号は、3 までつながった無い番号としてかかり、必ず失敗していた。
- 済み：直しの実装。
  - 発信から6秒たっても画面から操作が外れなければ「Zoom が開いていないようです」と出し、1回押しでかけ直せる。
  - この自動の知らせは、直近20回のうち5回以上かつ8割以上で外れていたパソコンだけで働く（Zoom が前に出ないパソコンで誤って出さないため。控えは localStorage `mcc_zoomfg`）。
  - 「切る」の横に「Zoom が開かない」ボタン（自動の知らせが出ないパソコンでも使える）。
  - 書き足しのある番号は、手前の番号だけを Zoom に渡す（画面の表示はそのまま）。
- 済み：確認。`dev/mcdial_test.mjs`、`dev/precheck.mjs`、手元デモでの画面確認（コールモードの自動発信、かってにかけ直さないことを含む）は通った。
- 途中：完了報告まで済み、本番に出してよいかの返事待ち。コミット・push・本番反映はしていない。実際の Zoom での発信は試していない。
- 触ったファイル（すべて未コミット）：
  - `public/mcdial.js`（新規。`window.mcDial` の `dialNumber`・`watch`・`cancel`）
  - `public/mccall.js`（`callHref` で `dialNumber` を使う、`zoomWatch()`・`paintZoom()` を追加、`#mccNoZoom`・`#mccZoomSlot`・`#mccZoomAgain`）
  - `public/mccall.css`（`.mcc-nozoom`・`.mcc-zoomline`）
  - `public/mochica.html`（`mcdial.js` の読み込みを `mccm.js` の前に追加、版の印を `20261224zd` に）
  - `server/index.js`（`BUILD_TAG` を `2026-12-24zoomdial …` に、`BUILD_FEATURES` に1行）
  - `dev/kinbot-memory.md`（ログ1行）
  - `dev/mcdial_test.mjs`（新規。番号の整えと見張りの試験）

## 次の一手
1. 未コミットの7ファイルがそろっているか `git status --short` で見て、`node dev/mcdial_test.mjs` を回す。
2. `node_modules` を用意し（下の「前提」）、`node dev/precheck.mjs` を回す。
3. 福井さんの「本番に出してよい」の返事があれば、7ファイルを日本語の件名でコミットする（本文に `開発: 福井聖` の行を入れる）。
4. `git pull --rebase origin main` で最新を取り込む。`BUILD_TAG` の行と `dev/kinbot-memory.md` がぶつかったら両方の文を残す。`mochica.html` の版の印も、main 側で変わっていないか見る。
5. `bash dev/safe-push.sh` で出し、GitHub の commit の状態（Railway の「- kinbot」が success）まで見届ける。
6. 本番の画面で「Zoom が開かない」ボタンと、書き足しのある番号の発信先を確かめる。

## 未解決・判断待ち
- 福井さん：本番に出してよいか（聞いてあるが、返事はまだ）。
- 足立さん（福井さんから確認をお願いしている）：12/16〜17 に「かける」を押した記録はあるのに Zoom の発信が無いものが約45件。別の電話でかけたのか、かけずに記録したのか、つながらなかったのかは、データでは分からない。
- 既存の `dev/mccallmode_test.mjs` は通しで完走しない。手元デモに `intern2` を足しても `#mccDial` 待ちの時間切れで止まる。直す前の origin/main でも同じ所で止まるので、今回の直しが原因ではない（理由は調べていない）。自動発信は別の短い試験で確かめた。
- `server/index.js` を含む Bash のコマンドは cc-plugin-privacy に止められた。前回は Grep／Read／Edit の道具だけで扱い、構文は precheck で確かめた。
- 出したあとも続く人がいれば、その人のパソコン側（Zoom の版、「常に許可」、サインイン）を見る。

## 前提（再開するための環境）
- 起動・確認の手順：`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出ればよい）
- 必要な環境変数の名前：`RECALL_API_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`（起動の確認だけならダミーでよい）
- 入れ直しが要る依存：この worktree の `node_modules` のジャンクション（本体フォルダへのつなぎ）は外してある。無いと precheck の smoke が FAIL になるので、つなぎ直すか `npm ci` を行う。今回、新しいパッケージは足していない。worktree を消すときは、先にジャンクションを外す。
- 動かしていたもの：画面の確認に手元デモ（`cmdemo.mjs`）を使った。このフォルダの `dev/` には無い。確認用の一時ファイルと比べる用の worktree は片付け済み。いま動いているサーバーがあるかは不明。
