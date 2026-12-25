// リスト管理の「施策分析」の試験（2026-12-21 福井さん「今かけさせている／いないリストを整理し、ほかと比べた数字の変化を見えるように」）
//
// 確かめること：
//   ・リストは切り口「取り込んだリスト」と同じ式（リスト管理のリスト名 → 無ければ MOCHICALL のリスト名）
//   ・「今かけさせている」＝今日の分（today_day＝今日・担当あり）に1社でも入っている。昨日の分・担当なしは数えない
//   ・数えるのは取り消し以外・biz=MOCHICA・期間の中の記録。接続＝reach='person'・アポ＝apo・お断り＝reject
//   ・差＝このリストの率 − そのほかのリスト全部の率。30本未満は few（参考）
//   ・期間中にかけていないリストは、残りがあれば idle に出す
//   ・重さ：記録のある会社3万社・リスト200本で、1回の集計で止めるのは 50ms まで
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node --experimental-test-module-mocks dev/mcmeasana_test.mjs
//   （PGlite が無いときは、DB を使う試験を飛ばして純関数と重さだけ確かめる）
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const S = (p) => pathToFileURL(path.join(ROOT, p)).href;
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK ", name); } catch (e) { ng++; console.log("NG ", name, "\n   ", e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n    ") : e); } };

// ---------- DB（PGlite を pg の Pool の形で包む） ----------
const PGL = process.env.MCCALL_TEST_PGLITE || "";
let db = null;
if (PGL && fs.existsSync(path.join(PGL, "node_modules/@electric-sql/pglite"))) {
  const req = createRequire(path.join(PGL, "package.json"));
  const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
  db = new PGlite();
}
const pool = { query: (s, p) => db.query(s, p), connect: async () => ({ query: (s, p) => db.query(s, p), release() {} }) };
//   db.js のほかの名前（google.js などが読む）は本物のまま、dbPool だけ PGlite にする
const realDb = await import(S("server/db.js") + "?real=1");
mock.module(S("server/db.js"), { namedExports: { ...realDb, dbPool: () => (db ? pool : null) } });
// 切り口の表の準備（ensureCutTables）は本番の表を何十も作るので、ここでは「数える範囲」だけを差し替える。式（cutDefsAll）は本物を使う
//   本物の mccuts.js・mclistana.js（とその先の mccall.js）は先に読んでおく（差し替えのあとに読むと、ほかの名前が足りずに読めない）
const real = await import(S("server/mccuts.js"));
await import(S("server/mclistana.js"));
let scopeIds = [];
mock.module(S("server/mccuts.js"), { namedExports: { cutDefsAll: real.cutDefsAll, cutsSlot: { wait: async () => {}, done: () => {} }, cutsScope: async () => scopeIds } });
const M = await import(S("server/mcmeasana.js"));
const { jstDay } = await import(S("server/mcnormalize.js"));

// ---------- 純関数 ----------
await t("measSummarize：差はそのほかのリスト全部と比べる・今日の分で on/off/idle に分ける・30本未満は few", async () => {
  const rows = [
    ...rowsOf(40, (i) => ({ lead: i + 1, calls: 1, conn: i < 20 ? 1 : 0, apo: i < 4 ? 1 : 0, rej: i >= 4 && i < 10 ? 1 : 0 })),   // A：40本・接続20・アポ4・断り6
    ...rowsOf(60, (i) => ({ lead: 100 + i, calls: 1, conn: i < 12 ? 1 : 0, apo: i < 1 ? 1 : 0, rej: 0 })),                        // B：60本・接続12・アポ1
    ...rowsOf(5, (i) => ({ lead: 200 + i, calls: 2, conn: 1, apo: 0, rej: 0 })),                                                    // C：10本（few）
  ];
  const listOf = new Map(rows.map((r) => [r.lead, r.lead < 100 ? "A" : r.lead < 200 ? "B" : "C"]));
  const stats = new Map([["A", { today: 30, todayLeft: 12, left: 80, who: ["x@t"] }], ["B", { today: 0, left: 5 }], ["D", { today: 0, left: 9 }]]);
  const v = await M.measSummarize({ rows, listOf, stats, names: new Map([["x@t", "エックス"]]) });
  assert.deepEqual(v.on.map((x) => x.v), ["A"]);
  assert.deepEqual(v.off.map((x) => x.v), ["B", "C"]);   // コールの多い順
  assert.deepEqual(v.idle.map((x) => x.v), ["D"]);
  const A = v.on[0];
  assert.equal(A.calls, 40); assert.equal(A.today, 30); assert.equal(A.todayLeft, 12); assert.deepEqual(A.who, ["エックス"]);
  assert.equal(A.r.conn, 0.5); assert.equal(A.r.apo, 0.1); assert.equal(A.r.ca, 0.2); assert.equal(A.r.rej, 0.3);
  // そのほか＝B＋C：70本・接続17・アポ1
  assert.equal(A.other.calls, 70);
  assert.ok(Math.abs(A.d.conn - (0.5 - 17 / 70)) < 1e-9);
  assert.ok(Math.abs(A.d.apo - (0.1 - 1 / 70)) < 1e-9);
  assert.equal(A.few, false); assert.equal(v.off[1].few, true);
  assert.equal(v.tot.calls, 110); assert.equal(v.onSum.n, 1); assert.equal(v.offSum.calls, 70);
});
await t("measSummarize：記録が無いときも壊れない（率は null）", async () => {
  const v = await M.measSummarize({ rows: [], listOf: new Map(), stats: new Map([["A", { today: 3, left: 3 }]]) });
  assert.equal(v.on.length, 1); assert.equal(v.on[0].r.apo, null); assert.equal(v.on[0].d.apo, null);
});

await t("measGroups：そのほか＝全体からこのグループを引く・今日の分で分ける・消したグループは名前を補う", async () => {
  const tot = { calls: 100, conn: 20, apo: 2, rej: 5, leads: 80 };
  const v = M.measGroups({ tot, agg: [{ g: 1, calls: 40, conn: 10, apo: 2, rej: 1, leads: 30 }, { g: 2, calls: 10, conn: 1, apo: 0, rej: 1, leads: 9 }],
    stats: new Map([["1", { n: 50, today: 5, left: 20 }], ["2", { n: 12, today: 0, left: 3 }], ["3", { n: 4, today: 0, left: 4 }]]), gnames: new Map([["1", "高アポ率A"]]) });
  assert.deepEqual(v.on.map((x) => [x.id, x.v]), [[1, "高アポ率A"]]);
  assert.deepEqual(v.off.map((x) => x.v), ["グループ 2（消したグループ）"]);
  assert.deepEqual(v.idle.map((x) => x.id), [3]);
  const g = v.on[0];
  assert.equal(g.n, 50); assert.equal(g.other.calls, 60);
  assert.ok(Math.abs(g.d.apo - (2 / 40 - 0 / 60)) < 1e-9); assert.ok(Math.abs(g.d.conn - (10 / 40 - 10 / 60)) < 1e-9);
  assert.equal(v.off[0].few, true);
});

await t("前の期間：同じ日数のすぐ前・率の差・前の期間だけかけたリストは idle の先頭", async () => {
  assert.deepEqual(M.measPrevRange({ from: "2026-12-01", to: "2026-12-21", days: 21 }), { from: "2026-11-10", to: "2026-11-30", days: 21 });
  assert.deepEqual(M.measPrevRange({ from: "2026-03-01", to: "2026-03-31", days: 31 }), { from: "2026-01-29", to: "2026-02-28", days: 31 });
  const rows = [
    ...rowsOf(40, (i) => ({ lead: i + 1, calls: 1, conn: i < 10 ? 1 : 0, apo: i < 4 ? 1 : 0, rej: 0, pcalls: 1, pconn: i < 20 ? 1 : 0, papo: i < 2 ? 1 : 0, prej: 0 })),
    { lead: 500, calls: 0, conn: 0, apo: 0, rej: 0, pcalls: 50, pconn: 5, papo: 0, prej: 1 },   // 前の期間だけ
  ];
  const listOf = new Map(rows.map((r) => [r.lead, r.lead < 100 ? "A" : "B"]));
  const v = await M.measSummarize({ rows, listOf, stats: new Map([["A", { today: 3 }], ["C", { left: 9 }]]) });
  const A = v.on[0];
  assert.equal(A.calls, 40); assert.equal(A.leads, 40); assert.equal(A.prev.calls, 40); assert.equal(A.prev.leads, 40);
  assert.ok(Math.abs(A.dp.conn - (10 / 40 - 20 / 40)) < 1e-9); assert.ok(Math.abs(A.dp.apo - (4 / 40 - 2 / 40)) < 1e-9);
  assert.equal(A.prev.few, false);
  assert.deepEqual(v.idle.map((x) => x.v), ["B", "C"], "前の期間にかけていた B が先");
  assert.equal(v.idle[0].prev.calls, 50); assert.equal(v.idle[0].leads, 0);
  assert.equal(v.tot.calls, 40); assert.equal(v.tot.p.calls, 90);
  assert.equal(v.onSum.prev.calls, 40); assert.ok(Math.abs(v.onSum.dp.apo - 0.05) < 1e-9);
});

await t("measAdds：この期間に動きの無い回は数だけ・内訳は30までにまとめる", () => {
  const rows = [...rowsOf(40, (i) => ({ kind: "p", eid: 1, who: "x@t", v: `L${i}`, n: 2, calls: 1, conn: 1, apo: 0, rej: 0, leads: 1 })), { kind: "b", eid: 1, who: "x@t", v: "L", n: 3 }];
  const [g] = M.measAdds({ rows, tot: { calls: 100, conn: 50, apo: 1, rej: 1, leads: 90 }, from: "2026-12-01", to: "2026-12-24",
    meta: [{ kind: "p", id: 1, g: 4, at: "2026-12-10T00:00:00Z", live: true }, { kind: "b", id: 1, g: 4, at: "2026-10-10T00:00:00Z" }, { kind: "b", id: 9, g: 4, at: "2026-12-10T00:00:00Z" }] });
  assert.equal(g.items.length, 1); assert.equal(g.hidden, 1); assert.equal(g.items[0].calls, 40); assert.equal(g.items[0].n, 80);
  assert.equal(g.items[0].byList.length, 31); assert.equal(g.items[0].byList[30].calls, 10); assert.equal(g.items[0].byWho[0].r.conn, 1);
});

// ---------- 重さ ----------
await t(`重さ：記録のある会社 ${SCALE.leads.toLocaleString()}社・リスト200本`, async () => {
  const rows = rowsOf(SCALE.leads, (i) => ({ lead: i, calls: 1 + (i % 4), conn: i % 3 === 0 ? 1 : 0, apo: i % 50 === 0 ? 1 : 0, rej: i % 7 === 0 ? 1 : 0 }));
  const listOf = new Map(rows.map((r) => [r.lead, `リスト${r.lead % 200}`]));
  const stats = new Map(rowsOf(260, (i) => [`リスト${i}`, { today: i % 3 ? 0 : 20, todayLeft: 5, left: 100, who: ["a@t", "b@t"] }]));
  await perf("measSummarize", () => M.measSummarize({ rows, listOf, stats }), { ms: 1000, block: 50 });
});

// ---------- DB を通す ----------
if (!db) console.log("-- MCCALL_TEST_PGLITE が無いので、DB を使う試験は飛ばします");
else {
  await db.exec(`
    CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, biz TEXT DEFAULT 'MOCHICA', closed BOOLEAN DEFAULT false, product TEXT);
    CREATE TABLE mochica_bales_lists (list_key TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, done BOOLEAN DEFAULT false, dup_of INT, today_day TEXT, assigned_to TEXT, last_at TIMESTAMPTZ);
    CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, biz TEXT DEFAULT 'MOCHICA', caller TEXT, reach TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE mc_flow_batches (id SERIAL PRIMARY KEY, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), src JSONB, items JSONB, undone_at TIMESTAMPTZ);
    CREATE TABLE mc_grp_push (id SERIAL PRIMARY KEY, group_id INT, name TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), stop_at TIMESTAMPTZ, stop_by TEXT, n INT DEFAULT 0);
    CREATE TABLE mc_grp_push_rows (push_id INT, list_key TEXT, row_key TEXT, member TEXT, email TEXT);
    CREATE TABLE mc_cut_saved (id SERIAL PRIMARY KEY, name TEXT, created_at TIMESTAMPTZ DEFAULT now());
    INSERT INTO mc_cut_saved (id, name) VALUES (5, 'マイナビ全件'), (6, 'KIJI 押し'), (8, '取り消した割り振り'), (9, '止めた push');
    -- 5：10日前に1・2を配った／6：1.5日前に push で4／7：いま5を配った（5の架電は1日前なので数えない・消したグループ）／8：取り消し／9：止めた push
    INSERT INTO mc_flow_batches (at, src, items, undone_at) VALUES
      (now() - interval '10 days', '{"group":"5"}', '[{"l":"mn1222","k":"r1"},{"l":"mn1222","k":"r2"}]', NULL),
      (now(), '{"group":"7"}', '[{"l":"kiji","k":"r2"}]', NULL),
      (now() - interval '10 days', '{"group":"8"}', '[{"l":"mn1222","k":"r3"}]', now()),
      (now() - interval '10 days', '{"label":"グループなし"}', '[{"l":"mn1222","k":"r3"}]', NULL);
    INSERT INTO mc_grp_push (id, group_id, at, stop_at) VALUES (1, 6, now() - interval '36 hours', NULL), (2, 9, now() - interval '10 days', now());
    INSERT INTO mc_grp_push_rows VALUES (1, 'kiji', 'r1'), (2, 'mn1222', 'r3');
    INSERT INTO mc_call_lists (id, name) VALUES (1, '保管・マイナビ'), (2, 'MOCHICALL 直入れ');
    INSERT INTO mochica_bales_lists VALUES ('mn1222', 'マイナビ 12/22東京'), ('kiji', 'KIJI 12/1');
  `);
  scopeIds = [1, 2];
  const today = jstDay(), yest = jstDay(Date.now() - 864e5);
  // 1〜3：マイナビ（今日の分2社・1社は今日かけ済み）、4〜5：KIJI（昨日の分だけ＝今は止めている）、6：直入れ（期間中かけていない・残り）、7：担当なしで today_day だけある
  await db.query(`INSERT INTO mc_call_leads (id, list_id, src, src_key, today_day, assigned_to, last_at, done) VALUES
    (1, 1, 'bales', 'mn1222|r1', $1, 'a@t', now(), false), (2, 1, 'bales', 'mn1222|r2', $1, 'b@t', NULL, false), (3, 1, 'bales', 'mn1222|r3', NULL, NULL, NULL, true),
    (4, 1, 'bales', 'kiji|r1', $2, 'a@t', NULL, false), (5, 1, 'bales', 'kiji|r2', NULL, NULL, NULL, false),
    (6, 2, 'csv', 'x1', NULL, NULL, NULL, false), (7, 2, 'csv', 'x2', $1, NULL, NULL, false), (8, 2, 'csv', 'x3', NULL, NULL, NULL, true)`, [today, yest]);
  await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, undone, biz, created_at) VALUES
    (1, 'a@t', 'person', 'apo', false, 'MOCHICA', now()), (1, 'a@t', 'gate', 'no_answer', false, 'MOCHICA', now() - interval '2 days'),
    (3, 'a@t', 'person', 'reject', false, 'MOCHICA', now() - interval '3 days'),
    (4, 'a@t', 'person', 'reject', false, 'MOCHICA', now() - interval '1 day'), (5, 'a@t', 'gate', 'no_answer', false, 'MOCHICA', now() - interval '1 day'),
    (5, 'a@t', 'person', 'apo', true, 'MOCHICA', now()),
    (5, 'a@t', 'person', 'apo', false, 'CC', now()),
    (4, 'a@t', 'person', 'apo', false, 'MOCHICA', now() - interval '200 days'),
    (2, 'b@t', 'person', 'reject', false, 'MOCHICA', now() - interval '100 days'), (8, 'b@t', 'gate', 'no_answer', false, 'MOCHICA', now() - interval '100 days')`);
  const rg = M.measRange("", "");
  let res = null;
  const app = { get: (p, h) => { app.h = h; } };
  M.registerMcMeasAna(app, { adminOnly: (f) => f, nameMap: async () => new Map([["a@t", "エー"], ["b@t", "ビー"]]) });
  const call = async (q) => { res = null; await app.h({ query: q }, { json: (j) => { res = j; }, status() { return this; } }); return res; };
  await t("DB：リストごとに分け、今日の分で on/off、取り消し・ほかの事業・期間外の記録は数えない", async () => {
    const j = await call({ wait: "1" });
    assert.equal(j.state, "ready", JSON.stringify(j).slice(0, 300));
    assert.equal(j.from, rg.from);
    const on = new Map(j.on.map((x) => [x.v, x])), off = new Map(j.off.map((x) => [x.v, x]));
    const mn = on.get("マイナビ 12/22東京");
    assert.ok(mn, "マイナビは今日の分があるので on");
    assert.equal(mn.calls, 3); assert.equal(mn.conn, 2); assert.equal(mn.apo, 1); assert.equal(mn.rej, 1);
    assert.equal(mn.today, 2); assert.equal(mn.todayLeft, 1, "今日かけ済みの1社を除く"); assert.equal(mn.left, 2, "終わった会社は残りに入れない");
    assert.deepEqual([...mn.who].sort(), ["エー", "ビー"]);
    const kj = off.get("KIJI 12/1");
    assert.ok(kj, "KIJI は昨日の分だけなので off");
    assert.equal(kj.calls, 2, "取り消し・CC・期間外を除く"); assert.equal(kj.apo, 0); assert.equal(kj.rej, 1);
    // KIJI の差：自分 接続1/2、そのほか（マイナビ）接続 2/3
    assert.ok(Math.abs(kj.d.conn - (0.5 - 2 / 3)) < 1e-9);
    assert.ok(!on.has("MOCHICALL 直入れ"), "担当なしの today_day は今日の分に数えない");
    assert.deepEqual(j.idle.map((x) => [x.v, x.left]), [["MOCHICALL 直入れ", 2]]);
    // 前の期間（既定の90日のすぐ前の90日）：マイナビは100日前の1本だけ、直入れも1本
    assert.deepEqual(j.prev, M.measPrevRange(rg) && { from: M.measPrevRange(rg).from, to: M.measPrevRange(rg).to });
    assert.equal(mn.prev.calls, 1); assert.equal(mn.prev.rej, 1); assert.equal(mn.prev.few, true);
    assert.ok(Math.abs(mn.dp.conn - (2 / 3 - 1)) < 1e-9);
    assert.equal(j.idle[0].prev.calls, 1);
    assert.equal(kj.prev.calls, 0, "200日前の記録は前の期間の外");
  });
  await t("DB：グループは配った記録の会社・配った日以降の架電だけ・取り消し／止めた分は除く", async () => {
    const j = await call({});
    const G = j.groups, all = [...G.on, ...G.off, ...G.idle], by = new Map(all.map((x) => [x.id, x]));
    assert.deepEqual([...by.keys()].sort(), [5, 6, 7], "8（取り消し）・9（止めた push）・グループなしの割り振りは出さない");
    const g5 = by.get(5);
    assert.ok(G.on.includes(g5), "今日の分があるので on");
    assert.equal(g5.v, "マイナビ全件"); assert.equal(g5.n, 2); assert.equal(g5.today, 2);
    assert.equal(g5.calls, 2); assert.equal(g5.conn, 1); assert.equal(g5.apo, 1); assert.equal(g5.leads, 1);
    assert.equal(g5.other.calls, 3); assert.ok(Math.abs(g5.d.apo - 0.5) < 1e-9, "そのほか（全体5本−2本）のアポは0");
    const g6 = by.get(6);
    assert.ok(G.off.includes(g6)); assert.equal(g6.calls, 1); assert.equal(g6.rej, 1);
    const g7 = by.get(7);
    assert.ok(G.idle.includes(g7), "配る前の架電は数えないので、かけていない組"); assert.equal(g7.calls, 0); assert.equal(g7.v, "グループ 7（消したグループ）");
    assert.equal(g5.prev.calls, 0, "配る前（100日前）の架電は前の期間にも数えない");
    // 施策を動かすための一覧：保存したグループ全部（配ったことのないものも）と、止めていない push
    assert.deepEqual(j.allGroups.map((g) => g.id).sort(), [5, 6, 8, 9]);
    assert.deepEqual(j.pushes.map((p) => [p.id, p.group]), [[1, 6]]);
  });
  await t("DB：追加・割り振りごと：グループなしも出す・回を足すとグループの数になる・取り消し／止めた分は除く", async () => {
    const j = await call({});
    const by = new Map(j.adds.map((g) => [g.id, g]));
    assert.deepEqual([...by.keys()].sort(), [5, 6, 7, null], JSON.stringify([...by.keys()]));
    assert.equal(j.adds[j.adds.length - 1].id, null, "グループなしは最後");
    const none = by.get(null);
    assert.equal(none.items.length, 1); assert.equal(none.items[0].label, "グループなし"); assert.equal(none.items[0].rej, 1, "3日前の断り");
    for (const id of [5, 6, 7]) for (const k of ["calls", "conn", "apo", "rej"]) assert.equal(by.get(id).items.reduce((s, x) => s + x[k], 0), by.get(id).sum[k], `グループ${id} の ${k}`);
    assert.equal(by.get(5).items[0].byList[0].v, "マイナビ 12/22東京");
    // 同じ会社を同じグループでもう一度（1日前に）割り振る：1日前より後の架電は新しい回・それより前は古い回
    await db.query(`INSERT INTO mc_flow_batches (at, by_user, src, items) VALUES (now() - interval '1 day', 'A@t', '{"group":"5","label":"x"}', '[{"l":"mn1222","k":"r1","to":"ビー","email":"B@t"}]')`);
    const g5 = (await call({ fresh: "1", wait: "1" })).adds.find((g) => g.id === 5);
    assert.equal(g5.items.length, 2);
    const [nw, od] = g5.items;
    assert.equal(nw.calls, 1); assert.equal(nw.apo, 1); assert.equal(od.calls, 1); assert.equal(od.apo, 0);
    assert.equal(nw.by, "エー"); assert.deepEqual(nw.byWho.map((p) => [p.v, p.n, p.apo]), [["ビー", 1, 1]]);
    assert.equal(nw.today, 1); assert.equal(od.today, 1, "渡し直した会社の今日の分は、新しい回にだけ数える");
    assert.equal(g5.sum.calls, 2);
  });
  await t("DB：期間の日付がおかしいときは 400 と理由", async () => {
    let code = 0; res = null;
    await app.h({ query: { from: "2026-13-01", to: "2026-12-01" } }, { json: (j) => { res = j; }, status(c) { code = c; return this; } });
    assert.equal(code, 400); assert.ok(/日付/.test(res.error));
  });
}

// ---------- 画面のつなぎ ----------
await t("画面：リスト／グループの切り替え", () => {
  const js = fs.readFileSync(path.join(ROOT, "public/mcmeasana.js"), "utf8");
  assert.ok(js.includes('data-munit="add"') && js.includes("data.adds"), "追加・割り振りごと");
  assert.ok(!js.includes("data-maddg") && !js.includes("data-mpick") && js.includes("function oneGroup("), "グループは分析の共通の欄で選ぶ（ここに別の選ぶ欄を作らない）");
  assert.ok(js.includes('data-munit="grp"') && js.includes("d0.groups"));
  assert.ok(js.includes('data-mcmp="prev"'), "比べる相手の切り替え");
  assert.ok(js.includes("window.mcFlow.push(Number(gid), after)"), "今日に入れるは全体像と同じ入れる画面");
  assert.ok(js.includes('"/api/mccall/flow/push/stop"'), "止める");
});
await t("画面：「分析」の中に「施策」（前の施策分析）・mcMeasAna を呼ぶ・HTML で読み込む・API を登録", () => {
  const b = fs.readFileSync(path.join(ROOT, "public/mcbales.js"), "utf8");
  // 2026-12-25 福井さん：4つの分析を「分析」タブの中の切り替えにまとめた
  assert.ok(/const ANA_TABS = \[[^]*?\{ k: "meas", label: "施策"[^]*?施策分析[^]*?\];/.test(b));
  assert.ok(b.includes(`homeTab === "meas" ? '<div data-meas>`));
  assert.ok(b.includes("window.mcMeasAna.render(el)"));
  assert.ok(b.includes(`t === "meas" ? t`), "選んだタブを覚える");
  const h = fs.readFileSync(path.join(ROOT, "public/mochica.html"), "utf8");
  assert.ok(/<script src="\/mcmeasana\.js\?v=/.test(h));
  const m = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
  assert.ok(m.includes("registerMcMeasAna(app, { adminOnly, nameMap })"));
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
