# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-09
- ブランチ: feat/mc-today-src-band
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/wt-srcband
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（会話履歴なし）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
75ac006a2 kinbot for PS：会社名だけを取る（後ろの先方の名前を外す）
810a10cfe kinXs：次回アクションに日付だけ渡したとき期日が消えるのを直す
d9affdb4a kinXs 掲載先一覧：オンボーディング中も未掲載と同じ形に
68a16f623 kinXs ホーム：画面が低いと未掲載・PS の枠が下の枠と重なるのを直す
1392de067 feat: かけ先分析のメンバー表を「かけた会社」中心の表示に変更
49de813f1 feat: 架電画面を整理（トークを真ん中へ・ヒアリング縦1列・禁止は社員に申請依頼）
60f51c6ce feat: リスト管理の「かける」の状態に、今日の分のリードソース別の内訳の帯を追加
4af0996f4 feat: 今日の分を200件にして、日中に手持ちから足す仕組みを追加
```

## 作業中のファイル（git status）
```
 M dev/kinbot-memory.md
 M public/mcbales.js
 M public/mccall.css
 M public/mccall.js
 M public/mochica.html
 M server/index.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/kinbot-memory.md |  1 +
 public/mcbales.js    |  4 ++++
 public/mccall.css    | 10 ++++++++--
 public/mccall.js     | 52 +++++++++++++++++++++++++++++++++-------------------
 public/mochica.html  |  6 +++---
 server/index.js      |  3 ++-
 6 files changed, 51 insertions(+), 25 deletions(-)
```
