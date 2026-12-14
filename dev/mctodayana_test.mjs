// かけ先分析タブ（server/mctodayana.js）の足し上げの確かめと、現場の量で重くないかの確かめ（2026-12-01 福井さん）
//   node dev/mctodayana_test.mjs
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_MUST_OFF ??= "1";   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";
import { aggregateAna } from "../server/mctodayana.js";

const defs = [
  { k: "hot", no: 2, label: "ホット度", order: ["ホット", "ウォーム", "コールド"] },
  { k: "segments", no: 8, label: "採用区分", multi: true, none: "不明" },
  { k: "pref", no: 16, label: "都道府県", top: 2 },
];
const R = (who, l, k, calls, person, apo, x, has = true) => ({ who, l, k, calls, person, apo, x, has });
const rows = [
  R("福井", "L", "1", 2, 1, 1, { hot: "ホット", segments: ["新卒", "中途"], pref: "東京都" }),
  R("福井", "L", "2", 0, 0, 0, { hot: "コールド", segments: [], pref: "大阪府" }),
  R("田中", "L", "3", 1, 0, 0, { hot: "ウォーム", segments: ["新卒"], pref: "東京都" }),
  R("田中", "L", "1", 2, 1, 1, { hot: "ホット", segments: ["新卒", "中途"], pref: "東京都" }),   // 福井と同じ会社（2人の今日の分に入った）
  R("田中", "X", "9", 0, 0, 0, {}, false),   // MOCHICALL のリードに結びつかない
  R("田中", "L", "4", 0, 0, 0, { hot: "コールド", segments: ["新卒"], pref: "愛知県" }),
];

// 全員：同じ会社は1回だけ
const a = aggregateAna(rows, defs);
assert.equal(a.total.n, 5); assert.equal(a.total.called, 2); assert.equal(a.total.person, 1); assert.equal(a.total.apo, 1); assert.equal(a.total.nolead, 1); assert.equal(a.total.calls, 3);
const hot = a.cuts.find((c) => c.k === "hot").items;
assert.deepEqual(hot.map((x) => x.v), ["ホット", "ウォーム", "コールド"]);   // 並びは order のとおり
assert.deepEqual(hot.map((x) => [x.n, x.called]), [[1, 1], [1, 1], [2, 0]]);
const seg = a.cuts.find((c) => c.k === "segments").items;
assert.equal(seg.find((x) => x.v === "新卒").n, 3); assert.equal(seg.find((x) => x.v === "不明").n, 1);   // 値が無い会社は none に
const pref = a.cuts.find((c) => c.k === "pref").items;
assert.equal(pref.length, 3); assert.ok(pref[2].rest); assert.equal(pref[2].label, "そのほか 1種類");   // top を超えたら「そのほか」
// メンバー：田中の分だけ（福井と重なる会社も田中の分として数える）
const b = aggregateAna(rows, defs, "田中");
assert.equal(b.total.n, 4); assert.equal(b.total.called, 2); assert.equal(b.total.nolead, 1);
assert.deepEqual(b.members.map((m) => [m.who, m.n, m.called]), [["田中", 4, 2], ["福井", 2, 1]]);
console.log("ok 足し上げ");

// 上の数字を押したとき（focus）：その数に入る会社だけ・その数の多い順・0件の値は出さない
const ap = aggregateAna(rows, defs, "", "apo");
assert.equal(ap.focus, "apo");
assert.deepEqual(ap.cuts.find((c) => c.k === "hot").items.map((x) => [x.v, x.apo]), [["ホット", 1]]);
assert.deepEqual(ap.cuts.find((c) => c.k === "segments").items.map((x) => x.v).sort(), ["中途", "新卒"]);
const lf = aggregateAna(rows, defs, "", "left");   // かけ残し＝割り振り−かけた
assert.deepEqual(lf.cuts.find((c) => c.k === "hot").items.map((x) => [x.v, x.n - x.lc]), [["コールド", 2]]);
const cl = aggregateAna(rows, defs, "", "called");
assert.deepEqual(cl.cuts.find((c) => c.k === "pref").items.map((x) => [x.v, x.called]), [["東京都", 2]]);
assert.equal(aggregateAna(rows, defs, "", "へんな値").focus, "n");   // 知らない値は割り振りに戻す
// 「そのほか」は押した数で切る：割り振りの多い値に埋もれず、アポのある値が上に来る
const many = [...rowsOf(30, (i) => R("福井", "L", `m${i}`, 0, 0, 0, { hot: "ホット", segments: [], pref: `県${i % 3}` })),
  R("福井", "L", "a1", 1, 1, 1, { hot: "ホット", segments: [], pref: "沖縄県" })];
const mp = aggregateAna(many, defs, "", "apo").cuts.find((c) => c.k === "pref").items;
assert.deepEqual(mp.map((x) => x.v), ["沖縄県"]);
console.log("ok 押した数で絞る");

// リスト外（2026-12-01 福井さん「昨日のかけた企業が全然表示されない」）：今日かけるリストに無い会社にかけた分も、かけた・接続・アポに入れる。
//   割り振り・かけた率・かけ残しはリストの中だけ。同じ会社を2人がかけたら、全員では1社・人ごとには1社ずつ
const O = (who, id, calls, person, apo, x) => ({ in: false, who, id, l: null, k: null, has: true, calls, person, apo, x });
const withOut = [...rows,
  O("足立", 501, 3, 1, 1, { hot: "ウォーム", segments: ["中途"], pref: "福岡県" }),
  O("足立", 502, 1, 0, 0, { hot: "ホット", segments: ["新卒"], pref: "東京都" }),
  O("重永", 502, 1, 1, 0, { hot: "ホット", segments: ["新卒"], pref: "東京都" }),   // 足立と同じ会社
  O("福井", 503, 1, 0, 0, { hot: "コールド", segments: [], pref: "大阪府" })];
const o = aggregateAna(withOut, defs);
assert.deepEqual([o.total.n, o.total.lc, o.total.out, o.total.called, o.total.person, o.total.apo], [5, 2, 3, 5, 3, 2]);
assert.deepEqual(o.members.map((m) => [m.who, m.n, m.lc, m.out]), [["田中", 4, 2, 0], ["福井", 2, 1, 1], ["足立", 0, 0, 2], ["重永", 0, 0, 1]]);
const oa = aggregateAna(withOut, defs, "足立");
assert.deepEqual([oa.total.n, oa.total.out, oa.total.apo, oa.total.calls], [0, 2, 1, 4]);
//   割り振りの切り口にはリスト外を入れない（福岡県はリスト外だけ）・かけた／アポの切り口には入れる
assert.ok(!aggregateAna(withOut, defs, "", "n").cuts.find((c) => c.k === "pref").items.some((x) => x.v === "福岡県"));
assert.deepEqual(aggregateAna(withOut, defs, "", "apo").cuts.find((c) => c.k === "pref").items.map((x) => x.v).sort(), ["東京都", "福岡県"]);
const ol = aggregateAna(withOut, defs, "", "left").cuts.find((c) => c.k === "hot").items;   // かけ残しはリストの中だけ
assert.deepEqual(ol.map((x) => [x.v, x.n - x.lc]), [["コールド", 2]]);
console.log("ok リスト外");

// SQL：今日かけるリスト＋その日の架電を、元のリードごとにまとめる（MCCALL_TEST_PGLITE があるときだけ。本番には何も届かない）
if (process.env.MCCALL_TEST_PGLITE) {
  const { createRequire } = await import("node:module"), { pathToFileURL } = await import("node:url"), path = await import("node:path");
  const { PGlite } = await import(pathToFileURL(createRequire(path.join(process.env.MCCALL_TEST_PGLITE, "package.json")).resolve("@electric-sql/pglite")).href);
  const db = new PGlite();
  await db.exec(`CREATE TABLE mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, ext JSONB);
    CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, src TEXT, src_key TEXT, dup_of INT, seg JSONB);
    CREATE INDEX ON mc_call_leads(src_key);
    CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, reach TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ);
    CREATE INDEX ON mc_call_logs(created_at);`);
  const SD = [{ k: "pref", no: 1, label: "都道府県", sql: "c.seg->>'pref'" }];
  const day = "2026-11-30", at = (hh) => `${day}T${hh}:00:00+09:00`;
  await db.query(`INSERT INTO mochica_bales_today VALUES ('L', 'operatorName|森', $1, '["r1","r2","r3"]', '[["M","x1"]]'), ('L', 'operatorName|', $1, '["r9"]', '[]')`, [day]);
  //   1・2・4＝リストの会社（3 は 1 の重複）、5・6＝リスト外（6 は 5 の重複）、7＝リスト外を2人がかけた、9＝未割り振りの入れ物（数えない）
  for (const [id, src, sk, dup, pref] of [[1, "bales", "L|r1", null, "東京都"], [2, "bales", "L|r2", null, "大阪府"], [3, "csv", "c3", 1, "東京都"], [4, "bales", "M|x1", null, "愛知県"],
    [5, "csv", "c5", null, "福岡県"], [6, "csv", "c6", 5, "福岡県"], [7, "csv", "c7", null, "北海道"], [9, "bales", "L|r9", null, "沖縄県"]])
    await db.query(`INSERT INTO mc_call_leads (id, src, src_key, dup_of, seg) VALUES ($1, $2, $3, $4, $5)`, [id, src, sk, dup, JSON.stringify({ pref })]);
  for (const [lead, caller, reach, outcome, when, undone] of [[3, "Mori@x", "person", "ng", at("10"), false], [2, "mori@x", "reception", "apo", at("11"), false],
    [5, "adachi@x", "none", "absent", at("09"), false], [5, "adachi@x", "none", "absent", at("13"), false], [6, "adachi@x", "person", "apo", at("15"), false],
    [7, "adachi@x", "none", "absent", at("16"), false], [7, "shige@x", "person", "ng", at("17"), false],
    [4, "mori@x", "person", "apo", at("12"), true], [4, "mori@x", "person", "apo", "2026-12-01T00:30:00+09:00", false], [9, "x@x", "none", "absent", at("10"), false]])
    await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at, undone) VALUES ($1, $2, $3, $4, $5, $6)`, [lead, caller, reach, outcome, when, undone]);
  const { anaSql, anaParams, anaRows, anaCallers } = await import("../server/mctodayana.js");
  const sr = (await db.query(anaSql(SD), anaParams(day))).rows;
  const names = new Map([["adachi@x", "足立"], ["shige@x", "重永"]]);
  assert.deepEqual(anaCallers(sr).sort(), ["adachi@x", "shige@x", "x@x"]);
  const ar = anaRows(sr, SD, names);
  const srt = (a) => a.sort((p, q) => JSON.stringify(p) < JSON.stringify(q) ? -1 : 1);
  const pick = (f) => srt(ar.filter(f).map((r) => [r.who, r.x.pref, r.calls, r.person, r.apo]));
  //   r1 は重複の 3 にかけた分・r3 はリードなし・x1 の取り消しと次の日は数えない・未割り振りの入れ物（r9）はリストに入れない
  assert.deepEqual(pick((r) => r.in), srt([["森", "大阪府", 1, 0, 1], ["森", "愛知県", 0, 0, 0], ["森", "東京都", 1, 1, 0], ["森", null, 0, 0, 0]]));
  //   5 と 6 は1社・7 は2人の行・r9 はだれのリストでもないのでリスト外（名前が分からなければメール）
  assert.deepEqual(pick((r) => !r.in), srt([["足立", "北海道", 1, 0, 0], ["足立", "福岡県", 3, 1, 1], ["重永", "北海道", 1, 1, 0], ["x@x", "沖縄県", 1, 0, 0]]));
  const sa = aggregateAna(ar, SD);
  assert.deepEqual([sa.total.n, sa.total.lc, sa.total.out, sa.total.called, sa.total.person, sa.total.apo, sa.total.nolead], [4, 2, 3, 5, 3, 2, 1]);
  console.log("ok SQL（PGlite）");

  // 重さ：30人×今日の分100件・リード3万件・その日の架電 3,000本（うち半分はリスト外）。控えるので、DB に聞くのは今日なら1分・過去の日は15分に1回
  await db.exec(`DELETE FROM mochica_bales_today; DELETE FROM mc_call_logs; DELETE FROM mc_call_leads;`);
  await db.query(`INSERT INTO mc_call_leads (id, src, src_key, dup_of, seg) SELECT i, CASE WHEN i % 2 = 0 THEN 'bales' ELSE 'csv' END, CASE WHEN i % 2 = 0 THEN 'L|r' || i ELSE 'c' || i END,
    CASE WHEN i % 50 = 1 AND i > 1 THEN i - 2 END, jsonb_build_object('pref', '県' || (i % 47)) FROM generate_series(1, $1::int) AS i`, [SCALE.leads]);
  for (let u = 0; u < SCALE.users; u++) await db.query(`INSERT INTO mochica_bales_today VALUES ('L', $1, $2, $3, '[]')`, [`operatorName|人${u}`, day, JSON.stringify(rowsOf(100, (i) => `r${(u * 100 + i) * 2 + 2}`))]);
  await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) SELECT CASE WHEN i % 2 = 0 THEN ((i % 3000) * 2 + 2) ELSE (i * 7 % $1::int) + 1 END,
    'p' || (i % 30) || '@x', CASE WHEN i % 5 = 0 THEN 'person' ELSE 'none' END, CASE WHEN i % 60 = 0 THEN 'apo' ELSE 'absent' END, $2::timestamptz + (i || ' seconds')::interval
    FROM generate_series(1, 3000) AS i`, [SCALE.leads, at("09")]);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
  const big2 = await perf(`かけ先分析の SQL（PGlite）今日の分 ${SCALE.users * 100}件・架電 3,000本`, async () => (await db.query(anaSql(SD), anaParams(day))).rows, { ms: 3000, block: 3000, runs: 1 });
  assert.ok(big2.some((r) => !r.ta_in) && big2.some((r) => r.ta_in));
  await db.close();
}

// 重さ：30人 × 手持ちの上限300件（今日の分は100件だが、多い方で測る）× 切り口21本。開くたび・メンバーを変えるたびに走る
const D = rowsOf(21, (i) => ({ k: `c${i}`, no: i + 1, label: `切り口${i}`, multi: i % 7 === 0, top: 12 }));
const big = rowsOf(SCALE.users * 300, (i) => R(`人${i % SCALE.users}`, "L", String(i), i % 3 ? 0 : 1, i % 9 ? 0 : 1, i % 40 ? 0 : 1,
  Object.fromEntries(D.map((c, j) => [c.k, c.multi ? [`値${(i + j) % 5}`, `値${(i * j) % 4}`] : `値${(i * (j + 1)) % 30}`]))));
//   リスト外でかけた会社も足す（その日の架電が多い日：3,000社）
for (let i = 0; i < 3000; i++) big.push({ ...big[i], in: false, id: 100000 + i, calls: 1, l: null, k: null });
await perf(`かけ先分析の足し上げ 全員 ${big.length}件×${D.length}切り口`, () => aggregateAna(big, D), { ms: 200 });
await perf(`かけ先分析の足し上げ 1人で絞る ${big.length}件×${D.length}切り口`, () => aggregateAna(big, D, "人3"), { ms: 200 });
//   上の数字を押すたびに走る（DB には聞かず、控えた行を数え直すだけ）
for (const f of ["called", "person", "apo", "left"]) await perf(`かけ先分析の足し上げ 押した数=${f} ${big.length}件×${D.length}切り口`, () => aggregateAna(big, D, "", f), { ms: 200 });
console.log("done");
