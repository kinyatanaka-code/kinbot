# 引き継ぎメモ

- 作成: 2026-12-14 20:10
- ブランチ: detached @ bf991945e
- 最新コミット: bf991945e コネクタ：kinXs に PS管理、kincall に NEOEN 連携
- 上げていないコミット: なし（コミットしていないファイルが2つある：`dev/cmdemo.mjs`、`dev/demo/`）

## 目的
- 福井さんの依頼（2026-12-07）「オートコールオンの挙動確認のためデモ作成して」。
- MOCHICALL のコールモード（結果を記録 → 次の会社 → 3秒 → 自動発信）を、本物の画面とサーバー・手元だけの DB（PGlite）で触れるデモを作る。本番・SF・Zoom には何も届かないようにする。
- デモは手元専用。**コミット・push はしない前提**。

## 進捗
- 済み：`dev/cmdemo.mjs`（未コミット）を作成。本物の `server/index.js` を PGlite（メモリ上）で起動し、外への通信を断ち、鍵の環境変数を消して動かす。
  - アカウント：管理者 `kanri@demo.local`、インターン 森さん `mori@demo.local`（コールモード：オン）、大沢さん `osawa@demo.local`。パスワードは3人とも同じで、`dev/cmdemo.mjs` の `PASS` に書いてある。
  - 準備：リスト管理（Bales）から今日かけるリストを作る形（森さん30件・大沢さん10件）。森さんの分の2社（北斗運輸＝番号なし、若葉学園＝形のおかしい番号）は、自動発信が止まる場面を見るために、入ったあとで番号を書き換えてある（`mc_call_leads` と元データの両方）。
  - 画面の左下に「発信の記録」の箱を出す（自動／手で を記録。二重にかけていないかを見るため）。この箱は `#call` のときだけ出す（リスト管理で押すと管理者自身の設定が変わってしまうため）。知らせは画面の下に出す。
  - 発信リンクはデモが止めるので、Zoom は開かない。
- 済み：`dev/demo/`（未コミット）に PGlite を置いた。**0.2.17 は wasm の unreachable で落ちたため、0.6.1（pglite-socket 0.3.1）に差し替え済み**。pglite-socket 0.0.2 は package.json の main が実物と合わないので、`dist/index.js` を直接読む逃げ道を `cmdemo.mjs` に入れてある。
- 済み：画面なしの Chrome（playwright-core）で確認。1本目は手で発信 → 以後は自動発信が続く・番号なし／形のおかしい番号で止まって理由が1行出る・「飛ばす」で再開・管理者のメンバー別カードでオン／オフが出て切り替えられる、を確認。
- 済み：記憶メモ `mccall-local-demo.md` と MEMORY.md に1行追記。
- 触ったファイル：`dev/cmdemo.mjs`（新規・デモの起動スクリプト）、`dev/demo/`（新規・PGlite の置き場。package.json と node_modules）、worktree 直下に `node_modules` のジャンクション（本体 `kinbot/node_modules` へ）。

## 次の一手
1. 福井さんの返事待ち：下の「本番の不具合」2つを直して出すかどうか。直すとなったら：
   - `server/mcprefs.js:79` の `/^[^s@]+@[^s@]+$/` を `/^[^\s@]+@[^\s@]+$/` に直す（この worktree の HEAD でもまだ `[^s@]` のまま）。
   - 本体側で `git pull --rebase origin main` してから直す（この worktree は detached で、デモ用。直しは別の作業場所でやるほうが安全）。
   - `node dev/precheck.mjs` → BUILD_TAG 更新 → コミット本文に `開発: 福井聖` → `bash dev/safe-push.sh`。
2. デモをもう一度動かすとき：この worktree で `node dev/cmdemo.mjs` を実行し、「止めるときは」の行が出るまで待つ（約1分）。開く先はインターン＝`http://localhost:8302/mochica.html#call`、管理者＝`http://127.0.0.1:8302/mochica.html#list`（ホスト名を分けて、同じブラウザで2人同時にログインできるようにしてある）。

## 未解決・判断待ち
- 福井さんに：本番の不具合2つを直して出すか（返事待ち）。
  - `server/mcprefs.js:79` の正規表現の誤り（`[^s@]` → `[^\s@]`）。**メールに「s」が入っている人は、管理者がコールモードを切り替えようとすると「保存できませんでした」（400）になる**。デモの大沢さんで画面上でも再現済み。試験（`dev/mccallmode_test.mjs`）は s の無いメールしか使っていなかったので見逃されていた。
  - 本番の `dev/kinbot-memory.md` の 3495〜3496 行目付近に、rebase の衝突の印（`|||||||` の行）が残っている（12/7 時点。いまも残っているかは不明）。
- `mcprefs.js` は MOCHICA の範囲なので、福井さんが直してよいファイル。お金がかかる直しではない。
- 試して失敗したこと：
  - PGlite 0.2.17 → スキーマ作成中に wasm の `unreachable` で落ちる。0.6.1 を使う。
  - 番号を `mc_call_leads` だけ書き換えても画面に効かない（画面の番号はリスト管理の元データから出る）。元データ側も書き換える必要があった（対応済み）。
  - 会社名の要素は `p.mcc-co`（横の「直す」ボタンの文字を除いて読む）。
- `dev/cmdemo.mjs`・`dev/demo/` は push に混ぜない（デモ専用・node_modules を含む）。

## 前提（再開するための環境）
- 起動：この worktree で `node dev/cmdemo.mjs`（ポート 8302・8303・18302 を使う。残っていたら止めてから起動）。
- 環境変数：デモは自前で用意する（鍵の入った環境変数は消して動かす）。家で特別に入れるものは無い。
- 依存：
  - worktree 直下の `node_modules` は本体 `C:\Users\NC00018174\Desktop\kinbot\kinbot\node_modules` へのジャンクション。家では作り直しが要る（`New-Item -ItemType Junction -Path <worktree>\node_modules -Target <本体>\node_modules`）。
  - `dev/demo/` に `@electric-sql/pglite@0.6.1` と `@electric-sql/pglite-socket@0.3.1` が要る。無ければ `dev/demo` で `npm install @electric-sql/pglite@0.6.1 @electric-sql/pglite-socket` （本体の package-lock.json は触らない）。
  - 画面の確認には `playwright-core`（本体の node_modules にある）を使った。確認用スクリプト（check.mjs・admin.mjs）は一時フォルダに置いたので、家には無い。
- 動かしていたもの：デモのサーバー（別の PowerShell 窓）。窓を閉じると止まり、データも消える。家では上の手順で起動し直す。
