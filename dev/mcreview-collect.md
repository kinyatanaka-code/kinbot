# 口コミの集め方（Claude in Chrome）

2026-12-14 福井さん「テレアポ画面に口コミ表示を追加。DB に企業と職種に紐づく形で口コミを追加。収集は Claude in Chrome で」。

- 出どころ：OpenWork・転職会議・就活会議（学生の選考体験記）・Indeed（福井さん「全部」）
- 残すもの：**要点（120字まで・自分の言葉で）＋口コミの番号**。本文は残さない（福井さんの選択。転載にしないため）。リンクは kinbot が番号から組み立てる
- 置き場所：表 `mc_reviews`（会社名の鍵 `ckey`＝normCompanyKey × 職種 `role`・分類 `role_cat`）、見た印 `mc_review_checks`
- 出る場所：MOCHICALL の架電画面の左の列「口コミ」（たたんだ欄。会社の募集職種と同じ分類の口コミが先、緑の線）
- サーバー：`server/mcreview.js`。ページから抜き出す JS：`dev/mcreview-extract.js`。試験：`dev/mcreview_test.mjs`

サーバーは AI も外のサービスも呼ばない（お金は増えない）。集めるのは、この手順を読んだ Claude（Claude in Chrome）。

## 前提

- Chrome で kinbot の本番に**管理者**でログインしていること（集める会社の一覧と、入れる API は管理者だけ）。
- 口コミサイトにはログインしなくてよい（ログインしていれば見える本文が長くなり、要点が書きやすい）。
- 道具の決まり：javascript_tool の返り値に**引数つきの URL**や「2025.01.28」のような**点で区切った文字**があると伏せられる。
  だから抜き出す JS は URL を返さず番号（ref）を返し、kinbot にも番号を送る。

## 1回の流れ（10社ずつ）

### 1. 集める会社をもらう（kinbot のタブ）

```js
await fetch('/api/mccall/reviews/queue?limit=10', { credentials: 'include' }).then(r => r.json())
```

返るもの：`items[]` に `leadId`・`company`・`q`（サイトで探す名前）・`roles`（募集職種）・`location`・`biz`・`site`。
`stats` に、これまで見た会社の数・口コミの数。配られた会社 → 次にかける時刻が早い会社の順。90日以内に見た会社は出ない。
Indeed だけ集め直すときは `?source=indeed`（Indeed をまだ見ていない会社が出る）。
**今日かけるリストを先に集めるときは `?prio=today`**（2026-12-15 福井さん）：全員の今日の分の会社だけを、激アツ → アツい（架電画面の帯と同じ決め方）→ 推定アポ率の高い順に返す。items に `heat`（max／hot／空）・`apoP`・`who`（だれの今日の分か）が付く。`source` と一緒に使える。

### 2. 1社ずつ、サイトごとに見る

検索ページの形（`server/mcreview.js` の `REVIEW_SOURCES[サイト].search` と同じ）。`{q}` には `q` を入れる：

| サイト | 検索 | 口コミの一覧（番号は検索結果の ref） |
|---|---|---|
| openwork | `https://www.openwork.jp/company_list?field_type=&pref=&src_str={q}&sort=1` | `https://www.openwork.jp/company_answer.php?m_id={mid}` |
| jobtalk | `https://jobtalk.jp/companies/search?keyword={q}&sort=answers_count` | 会社 `https://jobtalk.jp/companies/{cid}`（所在地・総合評価）→ `https://jobtalk.jp/companies/{cid}/answers` |
| syukatsu | `https://syukatsu-kaigi.jp/companies/search?company_form%5Bq%5D={q}` | `https://syukatsu-kaigi.jp/companies/{cid}/experiences/interview` |
| indeed | `https://jp.indeed.com/companies/search?q={q}` | `https://jp.indeed.com/cmp/{cmp}/reviews`（人の確認が出やすい） |

各ページで、`dev/mcreview-extract.js` の**そのサイトのかたまりだけ**（`// ==== サイト名 ====` から次の `// ====` の前まで）を javascript_tool に貼る。

1. **検索ページ** → `candidates`。**本人かを確かめる**：社名（法人格を除く）が同じで、所在地（`location`）・業界（`biz`）が食い違わないもの。
   - 転職会議は会社のページ（`/companies/{cid}`）に所在地が番地まで出るので、口コミの一覧のページから `fetch('/companies/{cid}')` で読んで突き合わせると1回で済む。
   - 就活会議の検索は `total: 0` なら載っていない（`{ none: true }`）。会社はあっても体験記が無いと、一覧のページで `noPage: true`（`{ count: 0, ref }` で送る）。
   - 同じ名前の会社が複数あり、どれか決められないときは、そのサイトは**送らない**（あとで人が見る）。報告に書く。
   - 当たる会社が無いときは、そのサイトを `{ none: true }` で送る（見た印になる）。
2. **口コミの一覧** → `items`。1サイト10件まで選ぶ：会社の `roles`（募集職種）と同じ職種を先に、あとは新しい順。
3. 各口コミの**要点**を書く（120字まで）：
   - テレアポで使える話に寄せる：採用・定着の困りごと（人が辞める・教育が手薄・人手不足・残業）、選考の進め方（連絡の速さ・面接の回数・オンラインか）、良い点。
   - **本文をそのまま写さない**。自分の言葉で短くまとめる。人の名前・個人が分かること・言いすぎた悪口は書かない。
   - 見えている文が短い（ログインしていない）ときは、見えている範囲だけでまとめる。中身が無いもの（「続きを読む」だけ）は送らない。
4. 次のページ（`next: true`）は、1サイト10件に届かないときだけ見る。

### 3. kinbot に入れる（kinbot のタブ・1回20社まで）

```js
await fetch('/api/mccall/reviews/import', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ companies: [{
    leadId: 123, company: '株式会社〇〇',
    sources: {
      openwork: { score: 3.66, count: 5217, ref: { mid: 'a0910000003mlS5' } },
      jobtalk: { score: 3.71, count: 3412, ref: { cid: '4097' } },
      syukatsu: { score: 3.7, count: 215, ref: { cid: '96767' } },
      indeed: { none: true }
    },
    items: [
      { source: 'openwork', ref: { vid: 'a0ARC00000o0qJZ', qco: '4' }, extId: 'a0ARC00000o0qJZ_4', role: '営業', rating: 3.4, topic: '働きがい・成長', posted: '2026年10月12日', gist: '（120字までの要点）' },
      { source: 'jobtalk', ref: { cid: '4097', aid: '7533658' }, extId: '7533658', role: 'キャリアカウンセラー', rating: 2, topic: '入社理由、入社後に感じたギャップ', posted: '2025年1月', gist: '…' },
      { source: 'syukatsu', ref: { cid: '96767', eid: '1453735', sect: 'screening_experiences/interview' }, extId: 'screening_experiences_interview_1453735', role: '総合職', topic: '27卒 1次面接（オンライン面接）', gist: '…' }
    ] }] }) }).then(r => r.json())
```

- `extId`・`ref` は抜き出した値をそのまま使う（同じ口コミを送り直しても増えない。要点は新しいものに変わる）。
- 返りの `results[].rejected` に理由が出る（要点が長い・番号の形が違う など）。直して送り直す。
- 見たサイトは、口コミが0件でも `sources` に入れる（入れないと、次もその会社が一覧に出る）。

## ペースと止まる決まり

- 1社ずつ。ページを開いたら読み終えてから次へ。タブを並べて一度に開かない。
- **ログインを求められた・人の確認（「追加認証が必要です」「私はロボットではありません」「しばらくお待ちください」）・アクセス制限が出たら、そのサイトはその回はやめる。確認のボタンは押さない。**
  抜き出す JS は、そのとき `blocked: true` を返す。Indeed は検索結果の総合評価と口コミ数だけでも記録してよい（`sources.indeed` に score・count・ref）。
- 口コミサイトの利用規約は、自動での収集や転載を禁じていることが多い。要点だけを社内で使う前提で、福井さんが決めた（2026-12-14）。量を増やす・頻度を上げるときは、福井さんに確かめる。

## 試しに集めて分かったこと（2026-12-14・本番で3社・37件）

- 転職会議がいちばん使える：ログインしなくても1件80字ほど見え、離職・教育・面接の中身まで分かる。中小の製造業でも10〜300件ある。
- OpenWork はログインしていないと1件20字ほどしか見えない（要点が薄くなる）。中小では会社のページはあっても口コミ0件が多い。
- 就活会議の選考体験記は中小ではほとんど無い（大手・人気企業向け）。
- Indeed は検索の時点で人の確認が出た（3社とも見ていない＝`?source=indeed` で残っている）。
- 1社あたり、ページを開くのは6〜8回。

## 確かめ方・直し方

- 架電画面でその会社を開き、左の列の「口コミ」を開く（要点を押すと元の口コミが開く）。
- 違う会社の口コミを入れたとき：`DELETE /api/mccall/reviews/:id`（管理者・1件ずつ）。番号は `GET /api/mccall/leads/:id/reviews` の `items[].id`。
- サイトのつくりが変わって `items` が0件になったら、`dev/mcreview-extract.js` のそのサイトのかたまりを直す（2026-12-14 に確かめたつくりがコメントにある）。
- Indeed の口コミ一覧（`/cmp/…/reviews`）は 2026-12-14 には人の確認で開けず、抜き出しのつくりは未確認。開けたときに items が0件なら直す。
