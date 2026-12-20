---
name: kinbot
description: ネオキャリアの営業支援 kinbot・kincall・kinXs・SHOBO（MOCHICA）と Salesforce のデータを読み書きする。商談・議事録・アポ・架電・受注・導入企業（kinXs）・MOCHICA の商談（MiiTel）や MOCHICALL の架電の分析・Salesforce の取引先や商談の確認や更新を頼まれたら使う。どこでもオープンカンパニーの VR 空間（aticoti）に画像などを置く・直すこともできる
---

# kinbot につなぐ

このスキルは、カスタムコネクタを使わずに、kinbot（商談・議事録・Salesforce）、kincall（架電・アポ）、kinXs（導入企業・更新・やること）、SHOBO（MOCHICA の商談・MOCHICALL の架電の分析）を読み書きするためのものです。
中身はコネクタと同じ道具（ツール）で、このスキルのフォルダにある `scripts/kinbot.py` から呼びます。
つないでいる人の権限で動きます（見られないものは見られません）。

## 使い方

1. まず、使える道具を一覧で見る（道具の名前・説明・入れる値がわかる）
   ```
   python3 scripts/kinbot.py tools kinbot
   python3 scripts/kinbot.py tools kincall
   python3 scripts/kinbot.py tools kinxs
   python3 scripts/kinbot.py tools shobo
   ```
2. 道具を呼ぶ（入れる値は JSON。日本語はそのまま入れてよい）
   ```
   python3 scripts/kinbot.py call kinbot list_deals '{"limit": 20}'
   python3 scripts/kinbot.py call kinbot sf_query '{"soql": "SELECT Id, Name, StageName FROM Opportunity WHERE CloseDate = THIS_MONTH LIMIT 50"}'
   python3 scripts/kinbot.py call kinxs get_home_tasks '{}'
   ```
   `scripts/kinbot.py` は、このスキルのフォルダの中にあります。カレントディレクトリが違うときは、このスキルのフォルダの絶対パスで呼んでください。

どれを使えばよいか迷ったら、先に `tools` で一覧を見てから選びます。

## よく聞かれることと、使う道具

| 聞かれること | 使う道具 |
|---|---|
| インターン生などの稼働時間・シフト（週ごとの予定と実績） | `kincall list_work_hours`（予定＝kinbot の出勤管理、実績＝架電から推定）。Drive の「インターン生シフトGS」は古いので使わない |
| 架電の数・アポ率（人ごと・日ごと） | `kincall list_call_stats` |
| 架電の中身（1件ずつ） | `kincall list_call_logs` |
| 取ったアポ | `kincall list_apo_appointments` |
| 導入企業（kinXs）の全項目 | `kinxs export_users`（項目の意味は `kinxs list_fields`） |
| 候補者が DOC の AI に聞いた質問 | `kinxs ai_question_summary`・`kinxs list_ai_questions` |
| 自分の kinXs のタスク（やること）を見る | `kinxs get_home_tasks`（全員分は `kinxs list_tasks`） |
| kinXs のタスクを「完了」にする・期日を変える・消す | 先に `kinxs get_home_tasks` で探して `key`（または `id`）を確かめ、中身を見せて「はい」をもらってから `kinxs update_task`（`status` は 未着手・進行中・完了、`due` は YYYY-MM-DD、`delete` で消す） |
| 会社ごとの要約・議事録（ユーザーフォロー） | `kinxs get_user_detail`・`kinbot list_meetings` |
| MOCHICALL の架電の分析（人ごと・リストごと・日ごとのコール・接続・アポ・お断り理由） | `shobo mochicall_report`（`by` は user・list・day） |
| MOCHICALL の架電の中身（1件ずつ） | `shobo mochicall_call_logs` |
| MOCHICALL のリストの現状 | `shobo mochicall_lists` |
| MOCHICA の商談（MiiTel の会議）の一覧・1件の文字起こしや要約 | `shobo mochica_list_meetings`・`shobo mochica_get_meeting` |
| Bales のリスト（リード） | `shobo mochica_bales_leads` |

| 空間（どこでもオープンカンパニーの VR 空間）のシーンと、置いてあるもの | `kinxs space_list_sites` → `kinxs space_get_scene` |
| 空間に画像・動画を置く・差し替える・帯の文字やリンク・窓の中身を直す | 素材を `upload`（下）で上げて media_id を受け取り、`kinxs space_add_hotspot`・`kinxs space_update_hotspot` |
| 空間に置いたものを隠す・直す前に戻す | `kinxs space_set_visible`・`kinxs space_history` → `kinxs space_restore` |

**空間を直すとき**（2026-12-20）：画像は先に空間のメディアに上げる。チャットに貼られた画像やスライドの素材は、手元のファイルのパスを渡して
`python3 scripts/kinbot.py upload https://〇〇.aticoti.com /mnt/user-data/uploads/画像.png` で上げる（返ってきた media_id を使う）。
位置は「正面（そのシーンを開いたときの向き）から右へ何度（yaw_right、左はマイナス）・上へ何度（pitch_up）・何m先（distance）」で決める。
置く・直す前に、どのシーンの、どこに、何を置くかを見せて「はい」をもらう。直す前の形はいつも控えるので、まちがえても `space_restore` で戻せる。

MOCHICA（SHOBO・MOCHICALL）のことは `shobo`、DOC のことは `kinbot`・`kincall`・`kinxs` を使う。【管理者だけ】と書かれた SHOBO の道具は、MOCHICALL の管理者でないと使えない。

例：`python3 scripts/kinbot.py call kincall list_work_hours '{"from": "2026-11-01", "to": "2026-11-30"}'`

例：`python3 scripts/kinbot.py call shobo mochicall_report '{"from": "2026-12-01", "to": "2026-12-07", "by": "user"}'`

## 守ること

- **書きかえる道具（Salesforce の更新・作成 `sf_update` `sf_create`、kinXs の `update_user` `update_task` `add_task`、空間の `space_add_hotspot` `space_update_hotspot` `space_set_visible` `space_restore` `space_upload_media`、SHOBO の `mochicall_sf_launch` `mochica_sf_stage_fill` `mochicall_sf_launch_run`（confirm 付き）、議事録の題の変更など）は、呼ぶ前に必ず中身をユーザーに見せて「この内容で更新してよいか」を聞き、はっきり「はい」と言われてから呼ぶ。**
- 消す道具や、一度に多くのレコードを書きかえることはしない。必要なら1件ずつ確認する。
- Salesforce の SOQL は SELECT だけ。件数が多くなりそうなときは LIMIT を付ける。
- 返ってきた数字や名前は、そのまま正確に伝える。足りないところを推測で埋めない。
- エラーが「認証に失敗しました」なら、合言葉の期限切れか、無効にされた。kinbot の設定 → 連携 → Claude から、スキルをダウンロードし直してもらう。
- 通信ができない（接続できない・403 など）ときは、組織の管理者が Claude のコード実行の通信許可に kinbot のドメインを入れていない。`config.json` の `base` のドメインを、管理者に許可してもらうよう伝える。
- `config.json` の合言葉（token）は、画面や回答に出さない。
