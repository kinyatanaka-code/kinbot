# 引き継ぎメモ

- 作成: 2026-12-25 10:21（git の状態を調べた時刻）
- ブランチ: feat/mc-outreach
- 最新コミット: 63e936dee kinXs 自動更新：受注したばかりの自動更新の会社を「開始待ち」に並べる（＝作成時の origin/main。このブランチ独自のコミットはまだ無い）
- 上げていないコミット: なし（ただし `dev/mcoutreach-plan.md` が未コミット・未追跡）

## 目的
- MOCHICALL に「メール営業」「フォーム営業」（グループの会社へまとめて送り、反応を架電に戻す）を実装する。
- 福井さんの依頼（2026-12-24）：「メール営業、フォーム営業を実装する計画を立てて、引き継げるようにしておいて」。**今回頼まれたのは計画まで**。
- 背景：電話がつながらない・電話番号が無い会社にも接点を作り、反応した会社を「今日かける」に戻したい。

## 進捗
- 済み：計画書 `dev/mcoutreach-plan.md`（約200行）を作成。**詳しい中身はこれが正本**。このメモは要点だけ。
- 途中：なし。コードは1行も変えておらず、本番にも何も出していない。段階0も未着手。
- 触ったファイル：`dev/mcoutreach-plan.md`（新規・未コミット）
- 計画で決めた方針（福井さんの返事はまだ）：
  - 一から作らない。1社ずつのフォーム送信 `server/mcform.js` と、本番で停止中の追いメール `server/mcmailsequence.js` を使い回す。
  - メールが先、フォームが後。フォーム送信は 11/27〜12/24 で1回しか使われておらず、成功率が分からないため。
  - 最初の版は AI を使わず、会社名などの差し込みだけ（費用を増やさないため）。
  - 段階：0 送れる社数を数える → 1 土台 → 2 メール1通 → 3 追いメールと反応 → 4 フォームの下調べ → 5 フォーム送信 → 6 効果を見る

## 次の一手
1. `CLAUDE.md`、`dev/kinbot-memory.md`、`dev/mcoutreach-plan.md` を読み、`git pull --rebase origin main` で最新にする（計画書の行番号・関数の場所は 63e936dee 時点。関数名で探す）。
2. 段階0を実装する（読むだけ・送らないので、返事を待たずに始められる）。グループごとに「メールあり」「公式サイトあり」「配信停止」「禁止」の社数を数える API を作る。
   - 置き場所は新規 `server/mcoutreach.js`（`/api/mccall/outreach/` の下）。`server/mccall.js` には `registerMcOutreach(app, {...})` の1行と部品の受け渡しだけを足す。
   - 使う部品：`server/mccuts.js` の `cutGroupOf` / `cutsLeads` / `cutsWhere`、`server/mcmail.js` の `leadMails` / `dataMails`、`server/mcintent.js` の `siteOfLead`、表 `mail_optout`、`approachBanHitLead`
   - 重さの試験を `dev/mcperf.mjs` の `perf()` で書く（3万リード、サーバーを止めるのは1回50msまで）。
3. 数えた社数を福井さんに見せ、最初に送るグループを決めてもらう。そのあと段階1（送ってよいかの判定 `server/mcoutgate.js`、施策の表、下見の API）へ。
4. 進んだら計画書の12章に1行ずつ記録する。

## 未解決・判断待ち
- 福井さんへ（かっこ内はこちらのおすすめ）
  - 計画書を `feat/mc-outreach` にコミットして上げてよいか（聞いたまま返事なし）
  - 差出人はだれか（まず福井さん1人）
  - ほかの人が担当の会社にも送るか（送らない）
  - 最初のグループ（手で選んだ10社 → グループ 10「過去失注A」から50社）
  - メールに入れる住所・電話と、文面
- 田中さんへ
  - 自動で回る処理を2つ足してよいか（1分ごとに送る係、10分ごとに返信・届かなかったメールを読む係）
  - フォーム用の Chromium を本体のサーバーで動かしてよいか（段階4の計測値を付けて聞く）
- 法務などへ：手持ちのアドレスに送ってよい根拠があるか（特定電子メール法。同意なしで送れる相手は限られる）。フォーム営業の扱いは未確認。
- 見つけた問題（まだ直していない）
  - フォーム：確認画面の「ありがとうございます」だけで「送った」と判定する／「営業目的ではないことに同意」にも自動でチェックを入れる／「営業メールはお控えください」を営業お断りと読めない（3つとも手元で確かめ済み）
  - メール：SF と Pardot の配信停止を見ていない、1日の上限が無い、住所が必ず入る作りではない
  - → **`MC_SEQUENCE_DELIVERY_ENABLED=1` をそのまま入れない**（計画書の M1・M3・M5・M6 を直してから）
  - SF に `[MOCHICA]` の活動が0件に見えた理由は不明。段階2で確かめる。
- 試して失敗したこと：会話の抜粋には出てこない（不明）
- 本番に出す前に
  - `node dev/precheck.mjs` → コミット本文に `開発: 福井聖` → `bash dev/safe-push.sh`
  - `BUILD_TAG` / `BUILD_FEATURES`、`dev/kinbot-memory.md` を更新。画面を直したら `mochica.html` の版も上げる。
  - 直せるのは MOCHICA の範囲だけ。`server/google.js`、`server/index.js` の `/u/:token`、kincall のメルマガは直さない。`mail_optout` は行を足すだけで消さない。
  - 自動で回る処理は田中さんの許可が出るまで上げない。試験で本物の会社に送らない。

## 前提（再開するための環境）
- 起動・確認の手順：`node --check <変えた .js>`、`RECALL_API_KEY=dummy SESSION_SECRET=dummy GEMINI_API_KEY=dummy PORT=8199 node server/index.js`（`[apo-scan] 自動スキャンの間隔` まで出ればよい）
- 必要な環境変数の名前：`RECALL_API_KEY`, `SESSION_SECRET`, `GEMINI_API_KEY`。既存の `dev/mcmailsequence_check.mjs` には `MC_SEQUENCE_TEST_DB`（使い捨ての PostgreSQL）。計画で新しく作る予定のスイッチは `MC_OUT_MAIL_ON`, `MC_OUT_FORM_ON`（まだコードに無い・既定オフにする）
- 入れ直しが要る依存：計画では新しいパッケージは足さない。worktree に `node_modules` が無ければ、本体のものをジャンクションでつなぐ（PowerShell：`New-Item -ItemType Junction -Path node_modules -Target ..\kinbot\node_modules`）。本体側が無い・空なら、本体で `npm ci`。worktree を消すときは先に `cmd /c rmdir node_modules`（忘れると本体の中身まで消える）。
- 動かしていたもの：会話の抜粋には、起動中のサーバーやテスト用DBの記録は無い
