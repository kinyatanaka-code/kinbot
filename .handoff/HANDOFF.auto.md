# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-21
- ブランチ: detached @ d435f18ec7d0aea049dae254d350bc5329c61186
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/wt-rvprio
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: エージェントのメモあり
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
d435f18ec fix: 朝のかけるリストが配られない件を直す（順番待ちの中でシフト表を読まない）
dd45306ca feat: グループの会社が架けるリストのどの条件で落ちたかを調べるAPIを追加
8f22146af fix: 口コミの今日の分優先で、今日の分が無い朝は最新の日の分を使う
8f0acc6ae feat: 口コミを集める一覧に今日かけるリスト優先の順を追加
d5524f351 fix: SHOBOナレッジが取り込めないとき、原因が分かるようにする（トークン未設定・GitHubの断り・通信失敗）
823d1270e fix: 会社データの正規化で、法人格の前の番号・飾り（「1株式会社 …」「祝株式会社…」）を前株と読む・特定医療法人と社会医療法人社団を足す
891895f08 fix: 会社データの正規化で、同じ社名の別の県の法人へ社名だけでまとめない・名前の無い行は同じ電話どうしで1つに・市外局番で決める条件を絞る
0eddaf04f chore: 会社データの正規化の BUILD_TAG と記録を更新（夜の自動は既定で止め、手で動かす）
```

## 作業中のファイル（git status）
```
 M dev/mcreview_test.mjs
 M public/mccall.css
 M public/mccall.js
 M public/mochica.html
 M server/mcreview.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/mcreview_test.mjs | 32 +++++++++++++++++++++++++++++++-
 public/mccall.css     | 19 +++++++++++++++++++
 public/mccall.js      | 34 +++++++++++++++++++++++++++++-----
 public/mochica.html   |  4 ++--
 server/mcreview.js    | 41 ++++++++++++++++++++++++++++++++++++++++-
 5 files changed, 121 insertions(+), 9 deletions(-)
```
