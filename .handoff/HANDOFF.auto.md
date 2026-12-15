# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-15
- ブランチ: work/latest
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/kinbot
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（稼働中）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
c468c24c0 fix: かけるリストの従業員100名以上の証拠の読み違いを直し、抜け道を閉じる
d8b3c56d1 feat: リスト分析にアポ率と並べて時期一致率を表示
9884490fc MOCHICALL：配り直し（前の CI が GitHub 側で止まって打ち切られ、Railway が bc2b444cc を配らなかったため）
bc2b444cc MOCHICALL：公式サイトの分からない会社を Gemini の Google 検索で探して読む・マイナビの社名の進みを記録する
4cc0e2cdd MOCHICALL：AI で従業員数・採用人数を読む列の公式サイトの探し方を広げる
441e6a62a MOCHICALL：かけるリストの従業員数・採用人数の残りを AI で読んで埋める（合計2,700円まで）
784982ff0 MOCHICALL：マイナビの消えた企業ページを「社名の分からない会社」の数から外す
3c0085242 MOCHICALL：従業員数の読み違いと、マイナビの誤った「掲載なし」を直す
```

## 作業中のファイル（git status）
```
 M dev/kinbot-memory.md
 M public/mccall.js
 M public/mochica.html
 M server/index.js
 M server/mccall.js
?? dev/配分_デモ.html
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/kinbot-memory.md |  3 +++
 public/mccall.js     | 21 ++++++++++++++++++---
 public/mochica.html  |  2 +-
 server/index.js      |  2 +-
 server/mccall.js     | 42 ++++++++++++++++++++++++++++++------------
 5 files changed, 53 insertions(+), 17 deletions(-)
```
