// 飛ばした会社の切り口ごとの傾向（server/mcskipana.js）の足し上げ・SQL・重さの確かめ（2026-12-10 福井さん）
//   node dev/mcskipana_test.mjs（SQL も見るときは MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ>）
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";
import { aggregateSkip, skipAnaRows } from "../server/mcskipana.js";

const defs = [
  { k: "hot", no: 2, label: "ホット度", order: ["ホット", "ウォーム", "コールド"] },
  { k: "segments", no: 8, label: "採用区分", multi: true, none: "不明" },
  { k: "pref", no: 16, label: "都道府県", top: 2 },
];
const R = (id, skip, call, x, person = false, apo = false) => ({ id, skip, call, person, apo, x });
const rows = [
  R(1, true, false, { hot: "コールド", segments: [], pref: "東京都" }),
  R(2, true, true, { hot: "コールド", segments: ["新卒"], pref: "東京都" }),     // 飛ばしてからかけた
  R(3, false, true, { hot: "ホット", segments: ["新卒", "中途"], pref: "大阪府" }, true, true),
  R(4, false, true, { hot: "ホット", segments: ["新卒", "新卒"], pref: "愛知県" }),   // 同じ値が2回あっても1社
];
const a = aggregateSkip(rows, defs);
assert.deepEqual([a.total.touched, a.total.skip, a.total.call, a.total.both, a.total.person, a.total.apo, a.total.rate], [4, 2, 3, 1, 1, 1, 50]);
const hot = a.cuts.find((c) => c.k === "hot").items;
assert.deepEqual(hot.map((x) => [x.v, x.touched, x.skip, x.rate, x.lift]), [["ホット", 2, 0, 0, 0], ["コールド", 2, 2, 100, 2]]);   // order のとおり・lift＝全体の何倍
const seg = a.cuts.find((c) => c.k === "segments").items;
assert.deepEqual(seg.map((x) => [x.v, x.touched, x.skip]), [["新卒", 3, 1], ["不明", 1, 1], ["中途", 1, 0]]);   // 値が無い会社は none に
const pref = a.cuts.find((c) => c.k === "pref").items;
assert.equal(pref.length, 3); assert.ok(pref[2].rest); assert.equal(pref[2].label, "そのほか 1種類"); assert.equal(pref[0].v, "東京都");
assert.deepEqual(aggregateSkip([], defs).total, { skip: 0, call: 0, both: 0, touched: 0, person: 0, apo: 0, rate: 0, lift: 0 });   // 何も無い期間でも止まらない
console.log("ok 足し上げ");

// SQL：飛ばした・かけたを元のリードごとにまとめる（MCCALL_TEST_PGLITE があるときだけ。本番には何も届かない）
if (process.env.MCCALL_TEST_PGLITE) {
  const { createRequire } = await import("node:module"), { pathToFileURL } = await import("node:url"), path = await import("node:path");
  const { PGlite } = await import(pathToFileURL(createRequire(path.join(process.env.MCCALL_TEST_PGLITE, "package.json")).resolve("@electric-sql/pglite")).href);
  const db = new PGlite();
  await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, dup_of INT, seg JSONB);
    CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, reach TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ);
    CREATE TABLE mc_call_skips (id SERIAL PRIMARY KEY, lead_id INT, list_id INT, caller TEXT, created_at TIMESTAMPTZ);`);
  const SD = [{ k: "pref", no: 1, label: "都道府県", sql: "c.seg->>'pref'" }];
  const { skipAnaSql } = await import("../server/mcskipana.js");
  //   1＝飛ばしただけ（2回）・2＝飛ばしてかけた（かけたのは重複の 3）・4＝かけただけ・5＝取り消した架電だけ（数えない）・6＝期間の外
  for (const [id, dup, pref] of [[1, null, "東京都"], [2, null, "大阪府"], [3, 2, "大阪府"], [4, null, "愛知県"], [5, null, "沖縄県"], [6, null, "北海道"]])
    await db.query(`INSERT INTO mc_call_leads (id, dup_of, seg) VALUES ($1, $2, $3)`, [id, dup, JSON.stringify({ pref })]);
  const at = (d, hh) => `2026-12-0${d}T${hh}:00:00+09:00`;
  for (const [lead, caller, when] of [[1, "mori@x", at(1, 10)], [1, "adachi@x", at(2, 10)], [2, "mori@x", at(1, 11)], [6, "mori@x", at(9, 10)]])
    await db.query(`INSERT INTO mc_call_skips (lead_id, caller, created_at) VALUES ($1, $2, $3)`, [lead, caller, when]);
  for (const [lead, caller, reach, outcome, when, undone] of [[3, "mori@x", "person", "apo", at(2, 12), false], [4, "adachi@x", "none", "absent", at(1, 13), false],
    [5, "mori@x", "person", "apo", at(1, 14), true]])
    await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at, undone) VALUES ($1, $2, $3, $4, $5, $6)`, [lead, caller, reach, outcome, when, undone]);
  const run = async (who) => skipAnaRows((await db.query(skipAnaSql(SD), [at(1, "00"), at(5, "00"), who])).rows, SD)
    .map((r) => [r.id, r.skip, r.call, r.person, r.apo, r.x.pref]).sort((p, q) => p[0] - q[0]);
  assert.deepEqual(await run(""), [[1, true, false, false, false, "東京都"], [2, true, true, true, true, "大阪府"], [4, false, true, false, false, "愛知県"]]);
  assert.deepEqual(await run("adachi@x"), [[1, true, false, false, false, "東京都"], [4, false, true, false, false, "愛知県"]]);   // 人で絞る
  console.log("ok SQL（PGlite）");

  // 重さ：リード3万件・2か月の架電 5万本・飛ばし 1万回。控えるので、DB に聞くのは同じ期間なら10分に1回
  await db.exec(`DELETE FROM mc_call_skips; DELETE FROM mc_call_logs; DELETE FROM mc_call_leads;`);
  await db.query(`INSERT INTO mc_call_leads (id, dup_of, seg) SELECT i, CASE WHEN i % 50 = 1 AND i > 1 THEN i - 2 END, jsonb_build_object('pref', '県' || (i % 47))
    FROM generate_series(1, $1::int) AS i`, [SCALE.leads]);
  await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) SELECT (i * 7 % $1::int) + 1, 'p' || (i % 30) || '@x',
    CASE WHEN i % 5 = 0 THEN 'person' ELSE 'none' END, CASE WHEN i % 60 = 0 THEN 'apo' ELSE 'absent' END, '2026-10-15T09:00:00+09:00'::timestamptz + (i * 100 || ' seconds')::interval
    FROM generate_series(1, $2::int) AS i`, [SCALE.leads, SCALE.history]);
  await db.query(`INSERT INTO mc_call_skips (lead_id, caller, created_at) SELECT (i * 13 % $1::int) + 1, 'p' || (i % 30) || '@x', '2026-10-15T09:00:00+09:00'::timestamptz + (i * 500 || ' seconds')::interval
    FROM generate_series(1, 10000) AS i`, [SCALE.leads]);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
  const big2 = await perf(`飛ばし分析の SQL（PGlite）リード${SCALE.leads}件・架電${SCALE.history}本・飛ばし1万回・2か月`,
    async () => (await db.query(skipAnaSql(SD), ["2026-10-15T00:00:00+09:00", "2026-12-15T00:00:00+09:00", ""])).rows, { ms: 5000, block: 5000, runs: 1 });
  assert.ok(big2.length > 1000);
  await db.close();
}

// 重さ：2か月で触った会社 3万社 × 切り口21本（多い方で測る）
const D = rowsOf(21, (i) => ({ k: `c${i}`, no: i + 1, label: `切り口${i}`, multi: i % 7 === 0, top: 15 }));
const big = rowsOf(SCALE.leads, (i) => R(i, i % 3 === 0, i % 3 !== 1, Object.fromEntries(D.map((c, j) => [c.k, c.multi ? [`値${(i + j) % 5}`, `値${(i * j) % 4}`] : `値${(i * (j + 1)) % 30}`])), i % 9 === 0, i % 40 === 0));
await perf(`飛ばし分析の足し上げ ${big.length}社×${D.length}切り口`, () => aggregateSkip(big, D), { ms: 300, block: 300 });
console.log("ok 重さ");
