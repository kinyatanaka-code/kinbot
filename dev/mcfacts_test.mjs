// リスト管理の集計用の細い写し（mochica_bales_facts）の試験（2026-12-01 福井さん「リスト管理の表示を根本から軽く」）
//
// 何を確かめるか：
//   1. 写しで数えた答えが、元の表（mochica_bales_rows）で数えた答えと1件もちがわないこと
//      （リスト一覧・5段・ステージ・出どころ・メンバー別・SF の絞り込み・表の絞り込みと並び）
//   2. 行を足す・変える・消す・担当を付ける・重複をまとめる・アプローチ禁止にするたびに、写しが自動でついてくること
//   3. 写しを作り直しても同じ答えになること、写しが「信用できない」印になったら元の表に戻ること
//
// 使い方：使い捨ての PostgreSQL（この PC なら C:\Program Files\PostgreSQL\17\bin の initdb・pg_ctl で作る）につないで走らせる。
//   中の表を空にして作り物のデータを入れるので、本番や大事なデータベースには絶対につながないこと（localhost 以外は断る）。
//   DATABASE_URL=postgres://postgres@localhost:54405/postgres node dev/mcfacts_test.mjs
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const url = process.env.DATABASE_URL || "";
if (!/^postgres(ql)?:\/\/[^/]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) { console.error("DATABASE_URL に、手元（localhost）の使い捨ての PostgreSQL を指定してください。本番にはつなぎません。"); process.exit(2); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const say = console.log; console.log = () => {}; console.warn = () => {};
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
await db.initDb();
const pool = db.dbPool();
await db.mcBalesLists(); await db.ensureMcFlowRows(); await db.mcBalesFactsReady();
await pool.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id BIGSERIAL PRIMARY KEY, dup_of BIGINT, src TEXT, src_key TEXT, done BOOLEAN DEFAULT false, last_at TIMESTAMPTZ, next_at TIMESTAMPTZ, next_why TEXT)`);
await pool.query(`TRUNCATE mochica_bales_rows`);
await pool.query(`TRUNCATE mochica_bales_lists, mochica_bales_uni, mochica_bales_uni_sig, mc_flow_rows, mc_flow_meta, mochica_bales_handoff, mc_call_leads`);
assert.equal(Number((await pool.query(`SELECT count(*) FROM mochica_bales_facts`)).rows[0].count), 0, "表を空にしたら写しも空になる");

// ---------- 作り物のデータ（会社名などはすべて作り物） ----------
const LISTS = [["bales:main", "すべてのリード", "bales", 4000], ["bales:b2", "展示会リスト", "bales", 900], ["csv:x1", "CSV 取り込み", "csv", 700], ["sf:y1", "SF リード", "sf", 1100]];
const cols = JSON.stringify(["companyName", "companyTel1", "targetName", "operatorName", "lastLeadStageName", "callResult", "numberOfEmployees"].map((key) => ({ key, n: 1 })));
const view = JSON.stringify([{ label: "会社名", key: "companyName" }, { label: "所有者", key: "operatorName" }, { label: "ステージ", key: "lastLeadStageName" }]);
let t = 0;
for (const [key, name, src, n] of LISTS) {
  t++;
  await pool.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, total, got, count, cols, view, run_at, done_at, lead_source) VALUES ($1,$2,$3,'done',$4,$4,$4,$5,$6, date_trunc('milliseconds', now() - ($7 || ' hours')::interval), now(), $8)`, [key, name, src, n, cols, view, String(t), src === "csv" ? "CSV の取り込み" : null]);
  await pool.query(`
    INSERT INTO mochica_bales_rows (list_key, row_key, data, raw, run_at, sf, sf_at, hot, hot_d, hot_at, ng, dup_of, assign_name, apo_p, detail_at, w_at, w_err)
    SELECT $1, 'r' || g, d.data, d.data, CASE WHEN g % 211 = 0 THEN l.run_at - interval '1 day' ELSE l.run_at END,
      CASE WHEN g % 10 < 3 THEN jsonb_build_object('lead', jsonb_build_object('id', '00Q' || lpad(g::text, 12, '0')),
        'sum', jsonb_build_object('n', CASE WHEN g % 10 = 0 THEN 2 ELSE 0 END, 'status', (ARRAY['01. 新規','03. 商談化','アーカイブ',''])[1 + g % 4], 'won', (g % 50 = 0)::text, 'lost', (g % 20 = 0)::text),
        'opps', CASE WHEN g % 10 = 0 THEN jsonb_build_array(jsonb_build_object('name', CASE WHEN g % 20 = 0 THEN '新規_' ELSE '更新_' END || g, 'stage', CASE WHEN g % 100 = 0 THEN '08：受注処理完了' ELSE '99：失注' END), '文字だけの商談')
          WHEN g % 10 = 1 THEN '{"並びでない":1}'::jsonb ELSE '[]'::jsonb END)
        WHEN g % 173 = 0 THEN '"lead"'::jsonb WHEN g % 179 = 0 THEN 'null'::jsonb END,
      CASE WHEN g % 10 < 3 THEN now() END,
      CASE WHEN g % 13 = 0 THEN NULL ELSE (g % 4)::smallint END,
      CASE WHEN g % 17 = 0 THEN NULL WHEN g % 19 = 0 THEN '[1]'::jsonb ELSE jsonb_build_object('name', jsonb_build_object('st', (ARRAY['あり','なし',''])[1 + g % 3], 'why', '根拠'), 'need', jsonb_build_object('st', (ARRAY['あり','なし',''])[1 + (g / 3) % 3]), 'when', CASE WHEN g % 5 = 0 THEN '"文字"'::jsonb ELSE jsonb_build_object('st', (ARRAY['あり','なし',''])[1 + (g / 9) % 3]) END) END,
      now(), CASE WHEN g % 97 = 0 THEN true WHEN g % 89 = 0 THEN false END, CASE WHEN g % 31 = 0 THEN 'r' || (g - 1) END,
      CASE WHEN g % 10 = 1 THEN (ARRAY['山田太郎','佐藤花子','鈴木一郎'])[1 + g % 3] WHEN g % 53 = 0 THEN '__none__' WHEN g % 59 = 0 THEN '' END,
      CASE WHEN g % 3 = 0 THEN (g % 200) / 1000.0 END, CASE WHEN g % 5 = 0 THEN now() END, CASE WHEN g % 7 = 0 THEN now() END, CASE WHEN g % 21 = 0 THEN '書き込めませんでした' END
    FROM generate_series(1, $2::int) g, mochica_bales_lists l,
    LATERAL (SELECT CASE WHEN g % 401 = 0 THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(
        'companyName', CASE WHEN g % 7 = 0 THEN '株式会社サンプル' || (g / 7 % 300) ELSE 'テスト商事' || $1 || g END,
        'companyTel1', CASE WHEN g % 23 = 0 THEN '0000000000' ELSE '03' || lpad(((g * 7919) % 100000000)::text, 8, '0') END, 'targetName', '担当' || g, 'callTargetId', 'ct' || g,
        'operatorName', (ARRAY['山田太郎','佐藤花子','鈴木一郎','高橋次郎','田中三郎','伊藤四郎','渡辺五郎','中村六郎','','','',''])[1 + g % 12],
        '担当者（営業）', CASE WHEN g % 4 = 0 THEN '佐藤花子' END, 'nextActions.0.owner.name', '山田太郎',
        'lastLeadStageName', (ARRAY['新規','担当者未接触','コネクト情報獲得','ジャッジ','リサイクル','アーカイブ','','担当者未接触','リサイクル（アーカイブ済み）'])[1 + g % 9],
        'callResult', (ARRAY['','受付ブロック','担当者不在','担当者接触：お断り','担当者接触：アポ獲得','担当者接触：営業フォロー','資料送付','現在使われていない','コールのみ','担当者接触ニーズなし','そのほかの結果',''])[1 + (g / 2) % 12],
        'lastCalledAt', '2026-11-' || lpad((1 + g % 28)::text, 2, '0') || 'T10:00:00+09:00',
        'numberOfEmployees', (ARRAY['','不明','50～100人未満','～50人未満','300','80','1000人以上','100〜300人未満','99','1,200','50~100人未満'])[1 + (g / 5) % 11],
        'freeTags.0.text', CASE WHEN g % 6 = 0 THEN '【0831従業員数】～50人未満' WHEN g % 6 = 1 THEN '【0831従業員数】300～500人未満' END, 'freeTags.3.text', CASE WHEN g % 9 = 0 THEN '【0831従業員数】50〜100人未満' END,
        'leadSources.0.name', (ARRAY['展示会','ウェビナー','資料請求',NULL,NULL])[1 + g % 5], 'leadSources.1.name', CASE WHEN g % 11 = 0 THEN '紹介' END, 'leadSources.4.name', CASE WHEN g % 37 = 0 THEN '展示会' END,
        'nextActions.0.reservedAt', CASE WHEN g % 15 = 0 THEN to_char(now() + ((g % 40) - 10 || ' days')::interval, 'YYYY-MM-DD') || 'T10:00:00+09:00' WHEN g % 16 = 0 THEN '日付でない' END, 'nextActions.0.isDone', (g % 30 = 0)::text,
        'nextActions.2.reservedAt', CASE WHEN g % 45 = 0 THEN to_char(now() - ((g % 200) || ' days')::interval, 'YYYY-MM-DD') || 'T09:00:00+09:00' END,
        'memo', repeat('前回の架電で聞いた内容のメモです。', 8)
      )) || (SELECT jsonb_object_agg('field' || i || '.value', md5((g + i)::text)) FROM generate_series(1, 12) i) END AS data) d
    WHERE l.list_key = $1`, [key, n]);
}
await pool.query(`INSERT INTO mc_flow_rows (list_key, row_key, st, icp, band, uni) SELECT list_key, row_key, (ARRAY[1,4,4,5,6])[1 + (hashtext(row_key) & 2147483647) % 5], 50, 'B', true FROM mochica_bales_rows`);
await pool.query(`INSERT INTO mc_flow_meta (id, made_at, n, ms, v) VALUES (1, now(), 1, 1, 99)`);
await pool.query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email) SELECT list_key, row_key, '山田太郎', 'yamada@example.com' FROM mochica_bales_rows WHERE list_key <> 'bales:main' AND seq % 40 = 0`);
await pool.query(`INSERT INTO mc_call_leads (src, src_key, done, last_at, next_at, next_why)
  SELECT 'bales', list_key || '|' || row_key, seq % 7 = 0, CASE WHEN seq % 3 = 0 THEN now() - interval '3 days' END, CASE WHEN seq % 4 = 0 THEN now() + interval '2 days' END, CASE WHEN seq % 8 = 0 THEN '記録した人が決めた時刻' END
  FROM mochica_bales_rows WHERE seq % 5 = 0`);
await pool.query(`ANALYZE`);

// ---------- 比べる読み取り ----------
const M = "bales:main", C = "operatorName";
const CASES = [
  ["リスト一覧", () => db.mcBalesLists()],
  ["5段", () => db.mcBalesTiers()],
  ["ステージ", () => db.mcBalesStages(M)],
  ["ステージ 1人", () => db.mcBalesStages(M, { col: C, val: "山田太郎" })],
  ["ステージ 未割り振り", () => db.mcBalesStages(M, { col: C, val: "" })],
  ["ステージ CSV", () => db.mcBalesStages("csv:x1")],
  ["出どころ", () => db.mcBalesSources(M)],
  ["出どころ 1人", () => db.mcBalesSources(M, { col: C, val: "佐藤花子" })],
  ["出どころ CSV", () => db.mcBalesSources("csv:x1")],
  ["メンバー別", () => db.mcBalesValues(M, C)],
  ...["active", "call", "nurture", "recycle", "archive", "pastlost", "newlist"].map((stg) => [`メンバー別 ${stg}`, () => db.mcBalesValues(M, C, { stg })]),
  ["ステージの列の値", () => db.mcBalesValues(M, "lastLeadStageName")],
  ["担当の付く別の列", () => db.mcBalesValues(M, "担当者（営業）")],
  ["次回アクションの中の列（元の表で数える）", () => db.mcBalesValues(M, "nextActions.0.owner.name")],
  ["写しに無い列（元の表で数える）", () => db.mcBalesValues(M, "field3.value")],
  ["未割り振り active", () => db.mcBalesBlankCount(M, C, { stg: "active", full: true })],
  ["未割り振り archive", () => db.mcBalesBlankCount(M, C, { stg: "archive", full: true })],
  ["SF の絞り込み", () => db.mcBalesSfValues(M)],
  ["表 1ページ目", () => db.mcBalesRows(M, {})],
  ["表 3ページ目", () => db.mcBalesRows(M, { offset: 200 })],
  ["表 5000件まとめて", () => db.mcBalesRows(M, { limit: 5000, col: C, val: "鈴木一郎" })],
  ["表 1人・かける・アポ率順", () => db.mcBalesRows(M, { col: C, val: "山田太郎", stg: "call", sort: "apo" })],
  ["表 未割り振り・ホット順", () => db.mcBalesRows(M, { col: C, val: "", stg: "active", sort: "hot" })],
  ["表 架電結果・SF・出どころ", () => db.mcBalesRows(M, { cr: "担当者不在|-", sf: "none|lost|lead:01. 新規", src: "展示会|-" })],
  ["表 SF 受注・進行中", () => db.mcBalesRows(M, { sf: "won|open" })],
  ["表 所有者を複数", () => db.mcBalesRows(M, { col2: C, val2: "山田太郎|鈴木一郎", hot: "warm+" })],
  ...["archive", "mcuser", "ng", "out", "pastlost", "newlist", "nurture", "recycle"].map((stg) => [`表 ${stg}`, () => db.mcBalesRows(M, { stg })]),
  ...["hot", "warm", "cold"].map((hot) => [`表 ${hot}`, () => db.mcBalesRows(M, { hot })]),
  ["表 統合リード", () => db.mcBalesRows(M, { uni: "1" })],
  ...["nurture", "recycle", "archive", "other"].map((tier) => [`表 架けるリスト ${tier}`, () => db.mcBalesRows(M, { uni: "call", tier, sort: "hot" })]),
  ["表 追いかけ", () => db.mcBalesRows(M, { col: C, val: "山田太郎", stg: "followup" })],
  ["表 追いかけ 全員", () => db.mcBalesRows(M, { stg: "followup" })],
  ["表 検索（元の表で探す）", () => db.mcBalesRows(M, { q: "サンプル12" })],
  ["表 写しに無い列で絞る（元の表で探す）", () => db.mcBalesRows(M, { col: "field3.value", val: "x" })],
  ["表 CSV・出どころ", () => db.mcBalesRows("csv:x1", { sort: "apo", src: "CSV の取り込み" })],
  ["表 SF のリスト", () => db.mcBalesRows("sf:y1", { stg: "call" })],
];
const norm = (v) => (Array.isArray(v) ? v.map(norm).sort((x, y) => (x && x.list_key && y && y.list_key ? String(x.list_key).localeCompare(String(y.list_key)) : 0))
  : v && typeof v === "object" && !(v instanceof Date) ? Object.fromEntries(Object.keys(v).filter((k) => k !== "made_at").sort().map((k) => [k, norm(v[k])])) : v);
let checked = 0;
async function same(label) {
  const t = { off: 0, on: 0 };
  for (const [name, fn] of CASES) {
    db.mcBalesFactsUse(false); let t0 = performance.now(); const a = norm(await fn()); t.off += performance.now() - t0;
    db.mcBalesFactsUse(true); t0 = performance.now(); const b = norm(await fn()); t.on += performance.now() - t0;
    assert.deepEqual(b, a, `${label}：「${name}」が元の表で数えた答えとちがう`); checked++;
  }
  // 統合リードの控え（30分ごと・取り込みが変わったときに作り直す）は、次の比べのために作り直させる
  await pool.query(`UPDATE mochica_bales_uni_sig SET sig = ''`);
  say(`OK ${label}（${CASES.length}通り・元の表 ${Math.round(t.off)}ms → 写し ${Math.round(t.on)}ms）`);
}
const factsN = async () => (await pool.query(`SELECT (SELECT count(*) FROM mochica_bales_rows)::int AS a, (SELECT count(*) FROM mochica_bales_facts)::int AS b`)).rows[0];

assert.equal((await db.mcBalesFactsState()).meta.bad, false, "写しに「信用できない」印が付いていない");
let n = await factsN(); assert.equal(n.b, n.a, "入れた行の数だけ写しがある"); assert.ok(n.a > 6000);
// 答えが空ばかりでは比べたことにならないので、中身があることも見る
db.mcBalesFactsUse(true);
assert.ok((await db.mcBalesStages(M)).call > 500); assert.ok((await db.mcBalesRows(M, { stg: "mcuser" })).total > 0); assert.ok((await db.mcBalesRows(M, { stg: "out" })).total > 0);
assert.ok((await db.mcBalesRows(M, { stg: "followup" })).total > 0); assert.ok((await db.mcBalesRows(M, { uni: "call", tier: "nurture" })).total > 0); assert.ok((await db.mcBalesTiers()).mql.total > 0);
await same("入れた直後");

// ---------- 行を変えるたびに写しがついてくるか ----------
await db.mcBalesAssignSet(M, [{ k: "r5", email: "sato@example.com", name: "佐藤花子" }, { k: "r6", email: "", name: "__none__" }, { k: "r12", email: "yamada@example.com", name: "山田太郎" }]);
await pool.query(`UPDATE mochica_bales_rows SET ng = true WHERE list_key = $1 AND seq % 41 = 0`, [M]);
await pool.query(`UPDATE mochica_bales_rows SET dup_of = 'r1', dup_n = 2 WHERE list_key = $1 AND seq % 43 = 0`, [M]);
await pool.query(`UPDATE mochica_bales_rows SET data = data || '{"lastLeadStageName":"ジャッジ","callResult":"担当者接触：営業フォロー","numberOfEmployees":"45"}'::jsonb WHERE list_key = $1 AND seq % 47 = 0 AND jsonb_typeof(data) = 'object'`, [M]);
await pool.query(`UPDATE mochica_bales_rows SET sf = '{"lead":{"id":"00Q000000000001"},"sum":{"n":1,"won":"true"},"opps":[{"name":"新規_追加","stage":"08：受注処理完了"}]}'::jsonb WHERE list_key = $1 AND seq % 53 = 0`, [M]);
await pool.query(`UPDATE mochica_bales_rows SET hot = 3, hot_d = '{"name":{"st":"あり"},"need":{"st":"あり"},"when":{"st":"あり"}}'::jsonb, apo_p = 0.5 WHERE list_key = $1 AND seq % 61 = 0`, [M]);
await pool.query(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('nextActions.1.reservedAt', to_char(now() + interval '3 days', 'YYYY-MM-DD') || 'T10:00:00+09:00', 'operatorName', '中村六郎') WHERE list_key = $1 AND seq % 67 = 0 AND jsonb_typeof(data) = 'object'`, [M]);
await pool.query(`DELETE FROM mochica_bales_rows WHERE list_key = $1 AND seq % 71 = 0`, [M]);
await db.mcBalesAddRows("bales:b2", [{ k: "new1", d: { companyName: "新しく足した株式会社", companyTel1: "0311112222", operatorName: "山田太郎", lastLeadStageName: "新規", callResult: "" }, r: {} },
  { k: "r3", d: { companyName: "入れ直した株式会社", operatorName: "佐藤花子", lastLeadStageName: "アーカイブ", callResult: "担当者接触：アポ獲得", "leadSources.0.name": "紹介" }, r: {} }]);
await pool.query(`UPDATE mochica_bales_rows SET row_key = 'renamed1' WHERE list_key = 'csv:x1' AND row_key = 'r2'`);
n = await factsN(); assert.equal(n.b, n.a, "消した・足したあとも、行の数と写しの数が同じ");
assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mochica_bales_facts WHERE list_key = 'csv:x1' AND row_key IN ('r2', 'renamed1')`)).rows[0].n, 1, "行の印を変えたら、写しの印も変わる");
assert.equal((await db.mcBalesFactsState()).meta.bad, false);
await same("行を足す・変える・消すのあと");

// ---------- 作り直しても同じ ----------
await pool.query(`DELETE FROM mochica_bales_facts WHERE seq % 3 = 0`);   // わざと写しを欠けさせる
db.mcBalesFactsUse(null);
assert.equal(await db.mcBalesFactsRebuild("試験"), true, "作り直しが終わる");
n = await factsN(); assert.equal(n.b, n.a, "作り直したら、欠けた分も戻る");
await same("作り直しのあと");

// ---------- 信用できない印が付いたら、元の表に戻る ----------
db.mcBalesFactsUse(null); await db._mcBalesFactsCheckNow(); assert.equal(await db.mcBalesFactsReady(), true);
await pool.query(`UPDATE mochica_bales_facts_meta SET bad = true WHERE id = 1`);
await db._mcBalesFactsCheckNow();
assert.equal((await db.mcBalesFactsState()).on || false, false, "印が付いたら写しを使わない");
for (let i = 0; i < 100 && !(await pool.query(`SELECT ready AND bad IS NOT TRUE AS ok FROM mochica_bales_facts_meta WHERE id = 1`)).rows[0].ok; i++) await new Promise((r) => setTimeout(r, 200));
await db._mcBalesFactsCheckNow();
assert.equal(await db.mcBalesFactsReady(), true, "自動で作り直して、また写しを使う");
say(`OK 信用できない印 → 元の表に戻る → 作り直して復帰`);
// ---------- 別の版の印（デプロイで新旧のサーバーが重なったとき）は、取り合って作り直さず、元の表で数える ----------
const mySig = (await db.mcBalesFactsState()).v;
await pool.query(`UPDATE mochica_bales_facts_meta SET v = 'other-version' WHERE id = 1`);
await db._mcBalesFactsCheckNow();
assert.equal((await db.mcBalesFactsState()).on || false, false, "別の版の印のときは写しを使わない");
await new Promise((r) => setTimeout(r, 1500)); await db._mcBalesFactsCheckNow();
assert.equal((await pool.query(`SELECT v FROM mochica_bales_facts_meta WHERE id = 1`)).rows[0].v, "other-version", "別の版の印を、すぐには上書きしない（作り直しの取り合いをしない）");
await pool.query(`UPDATE mochica_bales_facts_meta SET v = $1 WHERE id = 1`, [mySig]);
await db._mcBalesFactsCheckNow();
assert.equal(await db.mcBalesFactsReady(), true, "印が自分の版に戻れば、また写しを使う");
say(`OK 別の版の印 → 作り直さずに元の表で数える → 印が戻れば復帰`);
say(`全部通りました（比べた読み取り ${checked} 回）`);
process.exit(0);
