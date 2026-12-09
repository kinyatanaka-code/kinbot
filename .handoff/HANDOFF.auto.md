# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-09
- ブランチ: perf/mc-call-list-light
- 元の場所: C:/Users/NC00018174/AppData/Local/Temp/claude/5517615c42169461/1eb6a3d4-7dff-4816-a793-c38f8ca4f81e/scratchpad/wt-light
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（会話履歴なし）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
549db44f9 DOC提案履歴: 新しい会議の順に並べる
19caba858 DOC提案履歴: 予定名が会社の会議も数える
a57832f12 DOC提案履歴: 社内とみなす条件にメンバーの人数を足す
12b65bf5a feat: MOCHICALL リスト管理の段で見るの全部の段に接続率・接続からのアポ率を追加
34fba98d0 DOC提案履歴: 何社にも出てくる名前は社内とみなす
f1c3a284d fix: MOCHICALL 飛ばした会社を本人の「かける」に二度と出さないように
2d8520638 DOC提案履歴: 社外の人が参加した会議だけ
b5abfcb09 DOC提案履歴: 見積見込みのタグ
```

## 作業中のファイル（git status）
```
 M server/db.js
 M server/mccall.js
?? dev/mccall_queue_perf_test.mjs
```

## 変更の大きさ（git diff --stat 末尾）
```
 server/db.js     | 46 ++++++++++++++++++++++++++++++++++++----------
 server/mccall.js | 15 ++++++++++++++-
 2 files changed, 50 insertions(+), 11 deletions(-)
```
