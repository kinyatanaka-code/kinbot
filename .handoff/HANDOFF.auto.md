# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-25
- ブランチ: fix/mc-zoom-dial
- 元の場所: C:/Users/NC00018174/Desktop/kinbot/wt-zoomdial
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: エージェントのメモあり
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
418946f50 feat: アポ獲得時に商談の長さを選べるように
c629d3d05 feat: CS管理で採用担当の交代とCS担当の変更に対応
b493d90e5 feat: 施策をグループ別に選んでかけ、リスト分析もグループごとに
89e3985c4 feat: 施策分析に追加・割り振りごとの数字をグループ別に追加
9643b2ade fix: 社名変更の書き換えで病院名・店名を変えないように修正
a2a5cdf81 kinXs：PS管理の営業担当の名前を整え、更新直後の件数の減りをなくす
cf132ecf9 kinXs：PS管理に営業担当の列を足し、名前で探して所属まで出せるように
ae56ad2a8 fix: 失注した会社がかけるリストから外れ続ける不具合を修正
```

## 作業中のファイル（git status）
```
 M dev/kinbot-memory.md
 M public/mccall.css
 M public/mccall.js
 M public/mochica.html
 M server/index.js
?? dev/mcdial_test.mjs
?? public/mcdial.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/kinbot-memory.md |  1 +
 public/mccall.css    |  4 ++++
 public/mccall.js     | 40 ++++++++++++++++++++++++++++++++++------
 public/mochica.html  |  5 +++--
 server/index.js      |  3 ++-
 5 files changed, 44 insertions(+), 9 deletions(-)
```
