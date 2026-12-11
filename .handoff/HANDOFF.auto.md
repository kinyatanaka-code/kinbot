# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-11
- ブランチ: fix/mc-apo-mail-status
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/kinbot-apomail
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（会話履歴なし）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
046246446 feat: MOCHICALL 追いかけの緊急アラート・履歴の事業部の札・立ち上げで採用担当者を取引先責任者に
494d1c1ca fix: ヒアリングの接触人数を30人以下でも警告なしで入れられるように
e779acb28 kincall: 出勤管理で時間が空なら保存しない
08895c0e4 シフト提出：時間の読み取りを広げ、読めない日があれば提出させない
d4cf2c6e9 fix: MOCHICA の設定から Google 連携するとエラー画面になる不具合を修正
a3b7925c6 kincall: 出勤管理で時間を入れ直したら欠席を外す
efc4626b8 kincall: 出勤管理の保存の失敗を知らせる・時間を変えたらチェックを付ける
d8c8fa6ec fix: SF の立ち上げ前にリードの会社名・電話・Webサイト・都道府県の空欄を自動で埋める
```

## 作業中のファイル（git status）
```
 M dev/kinbot-memory.md
 M public/mccall.css
 M public/mccall.js
 M public/mochica.html
 M server/index.js
 M server/mccall.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/kinbot-memory.md |  1 +
 public/mccall.css    |  3 +++
 public/mccall.js     | 13 +++++++++++++
 public/mochica.html  |  4 ++--
 server/index.js      |  3 ++-
 server/mccall.js     | 46 ++++++++++++++++++++++++++++++++++++++++++----
 6 files changed, 63 insertions(+), 7 deletions(-)
```
