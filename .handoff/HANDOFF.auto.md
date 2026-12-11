# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-11
- ブランチ: fix/mc-apo-mail-setter-only
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/wt-aposend
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（会話履歴なし）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
9903f35d3 kinXs 未掲載のカード: 最終接点を担当者とつながった日に・無ければ不明
5f763eee6 fix: MOCHICALL 案内メールを型どおりに作れるときだけ送るように
d95a9a1fb kinXs: 納品予定が先の会社はオンボーディング中に
a70fc7689 feat: MOCHICALL アポの案内メールへの返信をアポイントに出し日程変更・リスケ失注を追加
b1f735e64 feat: MOCHICALL 管理者が FS の会議室 URL を代わりに入れられるように
9d8e10be9 kinXs 未掲載のカード: ネクストの種別をプルダウンに
457d126c2 feat: MOCHICALL アポイントのカードから案内メールを送る・手で対応済みにする
330f3608c kinXs 未掲載のカード: 掲載先ボタンを小さく・ネクストと理由を入力欄に
```

## 作業中のファイル（git status）
```
 M dev/mcapomail_check.mjs
 M public/mccall.js
 M server/mcapomail.js
 M server/mccall.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/mcapomail_check.mjs | 30 +++++++++++++++++++++++++++++-
 public/mccall.js        |  9 +++++----
 server/mcapomail.js     | 25 +++++++++++++++++++++++--
 server/mccall.js        | 45 ++++++++++++++++++++++++++++++++++++++-------
 4 files changed, 95 insertions(+), 14 deletions(-)
```
