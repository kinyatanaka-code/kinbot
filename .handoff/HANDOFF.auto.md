# 引き継ぎメモ（自動作成の簡易版）

- 作成: 2026-12-11
- ブランチ: shofukui-neo/deploy-forgotten
- 元の場所: C:/Users/NC00018174/orca/workspaces/kinbot/deploy-forgotten
- 未 push のコミット: 0 件

> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。
> 理由: 簡易メモのみ（メモ作成NG）
> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。

## 直近のコミット
```
c30516627 fix: MOCHICALL 架電画面のアポ確率・ホット度の札が二重に出るのを修正
e3124ac47 feat: MOCHICALL 発信後に電話を切るキーの案内を追加
582d1ca7b fix: MOCHICALL かけるから従業員99名以下と今日かけるリストのSFアーカイブを外す
549db44f9 DOC提案履歴: 新しい会議の順に並べる
19caba858 DOC提案履歴: 予定名が会社の会議も数える
a57832f12 DOC提案履歴: 社内とみなす条件にメンバーの人数を足す
12b65bf5a feat: MOCHICALL リスト管理の段で見るの全部の段に接続率・接続からのアポ率を追加
34fba98d0 DOC提案履歴: 何社にも出てくる名前は社内とみなす
```

## 作業中のファイル（git status）
```
 M dev/kinbot-memory.md
 M public/mcbales.js
 M public/mccall.js
 M public/mochica.html
 M server/db.js
 M server/index.js
 M server/mcaudit.js
 M server/mccall.js
```

## 変更の大きさ（git diff --stat 末尾）
```
 dev/kinbot-memory.md |  3 ++
 public/mcbales.js    | 67 +++++++++++++++++++++++++++++++++++++++++--
 public/mccall.js     |  8 +++---
 public/mochica.html  | 12 ++++++--
 server/db.js         | 30 +++++++++++++++-----
 server/index.js      |  4 ++-
 server/mcaudit.js    |  2 ++
 server/mccall.js     | 80 ++++++++++++++++++++++++++++++++++++++++++++--------
 8 files changed, 179 insertions(+), 27 deletions(-)
```
