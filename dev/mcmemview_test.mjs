// リスト管理の段で見る「メンバーごとに見る」を、架けるリスト・温度・グループにも広げた分の試験
//   （2026-12-01 福井さん「ナーチャリングのメンバーごとに見るのボタンを押したときの UI を、グループと温度とかけるリストにも」）
//
// 何を確かめるか：
//   A. 架けるリストを所有者ごとに分けた数（mcBalesTierMembers）が、メンバーのカードを押して開く表（mcBalesRows の uni=mql・col/val）の件数とそろう。
//      主のリスト以外の行（SF などの取り込み）も、その人の分に入る（表で所有者を選ぶと、主のリストの行だけに戻ってしまっていた所を直した）
//   B. 温度（ホット・ウォーム・コールド）も同じ。合計が段で見るのカード（mcBalesTiers の mql.h_*）とそろう
//   C. 所有者は kinbot の割り振り（assign_name）を先に見る。__none__（kinbot で未割り振りにした）は未割り振り
//   D. グループを担当ごとに分けた数（groupMembers）が、表（mcBalesRows の grp・gw）の件数とそろう。
//      担当はグループのカードと同じ（割り振り → 無ければ引き継ぎ先）。MOCHICALL だけにあるリード（DOC）は、グループ全体の数にだけ入る
//   E. 重さ：リード3万件（現場の量）で、メンバーごとの数え・表の1ページが重くない
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ・127.0.0.1 のソケット）。サーバーは立てない。
// 使い方：MCCALL_TEST_PGLITE=<PGlite と pglite-socket の入ったフォルダ> node dev/mcmemview_test.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const PG_PORT = 18411;
for (const k of Object.keys(process.env)) if (/^DATABASE_URL$|KEY|TOKEN|SECRET/.test(k)) delete process.env[k];
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
if (!PGLITE_DIR) { console.error("MCCALL_TEST_PGLITE に PGlite の入ったフォルダを指定してください"); process.exit(1); }
const req = createRequire(path.join(PGLITE_DIR, "package.json"));
const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
const { PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href);
const pg = await PGlite.create();
const pgs = new PGLiteSocketServer({ db: pg, port: PG_PORT, host: "127.0.0.1", maxConnections: 20 });
await pgs.start();
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
const quiet = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
const { initDb, dbPool, mcBalesTierMembers, mcBalesRows, mcBalesTiers, mcBalesLists, ensureMcFlowRows } = await import("../server/db.js");
await initDb();
await mcBalesLists().catch(() => {});   // リスト管理の表を作らせる
await ensureMcFlowRows();
console.log = quiet; console.warn = warn;
const { groupMembers } = await import("../server/mccuts.js");
const db = dbPool();

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); console.log("ok", name); } catch (e) { failed++; console.error("NG", name, "\n  ", e.stack || e.message); } };

// 試験に要る表と列（本物の作りに足りない列があれば足す）
for (const s of [
  `CREATE TABLE IF NOT EXISTS mc_call_lists (id SERIAL PRIMARY KEY, name TEXT)`,
  `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS biz TEXT`, `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS lead_source TEXT`, `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS closed BOOLEAN DEFAULT false`, `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS product TEXT`,
  `CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT)`,
  ...["src TEXT", "src_key TEXT", "seg JSONB", "done BOOLEAN DEFAULT false", "dup_of INT", "company TEXT", "phone TEXT", "person TEXT", "last_at TIMESTAMPTZ", "last_outcome TEXT"].map((c) => `ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS ${c}`),
  `CREATE TABLE IF NOT EXISTS mc_cut_saved (id SERIAL PRIMARY KEY, name TEXT NOT NULL, filters JSONB NOT NULL, by_user TEXT, created_at TIMESTAMPTZ DEFAULT now())`,
]) await db.query(s);

const OWN = "operatorName", RUN = "2026-12-01T09:00:00Z";
const A = "青木 一郎", B = "坂本 二郎", C = "千葉 三郎";
const reset = async () => {
  for (const s of ["DELETE FROM mochica_bales_rows", "DELETE FROM mochica_bales_lists", "DELETE FROM mochica_bales_uni", "DELETE FROM mochica_bales_uni_sig", "DELETE FROM mochica_bales_handoff", "DELETE FROM mc_flow_rows",
    "DELETE FROM mc_call_leads", "DELETE FROM mc_call_lists", "DELETE FROM mc_cut_saved"]) await db.query(s).catch(() => {});
  await db.query(`INSERT INTO mochica_bales_lists (list_key, name, run_at, status, src) VALUES ('main', 'すべてのリード', $1, 'done', 'bales'), ('sf:x', 'SF未登録リード', $1, 'done', 'sf')`, [RUN]);
  await db.query(`INSERT INTO mc_call_lists (id, name, biz) VALUES (1, '保管：すべてのリード', 'MOCHICA'), (2, 'DOC から', 'MOCHICA')`);
};
// 行を入れる：o = { list, key, owner, asg, hot, st（流れの段）, apo, called }
const put = async (rows) => {
  for (let i = 0; i < rows.length; i += 2000) { const ch = rows.slice(i, i + 2000);
    await db.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name) SELECT u.l, u.k, u.d::jsonb, $1, u.h, u.a FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::text[]) AS u(l, k, d, h, a)`,
      [RUN, ch.map((r) => r.list), ch.map((r) => r.key), ch.map((r) => JSON.stringify({ companyName: r.co || `会社${r.list}${r.key}`, companyTel1: r.tel || `0${String(3000000000 + i + ch.indexOf(r) + (r.list === "main" ? 0 : 500000000))}`, [OWN]: r.owner || "", callResult: r.apo ? "アポ獲得" : r.called ? "不在" : "" })), ch.map((r) => r.hot ?? null), ch.map((r) => r.asg ?? null)]);
    const fl = ch.filter((r) => r.st != null);
    if (fl.length) await db.query(`INSERT INTO mc_flow_rows (list_key, row_key, st) SELECT * FROM unnest($1::text[], $2::text[], $3::smallint[])`, [fl.map((r) => r.list), fl.map((r) => r.key), fl.map((r) => r.st)]); }
};
const tableN = (o) => mcBalesRows("main", { limit: 1, ...o }).then((r) => r.total);

await t("A〜C. 架けるリスト・温度を所有者ごとに分けた数が、表の件数とそろう", async () => {
  await reset();
  await put([
    { list: "main", key: "m1", owner: A, hot: 3, st: 4, apo: 1 },
    { list: "main", key: "m2", owner: A, hot: 2, st: 5, called: 1 },
    { list: "main", key: "m3", owner: B, hot: 1, st: 4 },
    { list: "main", key: "m4", owner: B, hot: 3, st: 2 },                 // 架けるリストまで来ていない → 数えない
    { list: "main", key: "m5", owner: "", hot: 2, st: 4 },                // 所有者なし → 未割り振り
    { list: "main", key: "m6", owner: B, asg: A, hot: null, st: 4 },      // kinbot で A に割り振った → A（温度はまだ判定していない＝コールド）
    { list: "main", key: "m7", owner: C, asg: "__none__", hot: 3, st: 6 },// kinbot で未割り振りにした → 未割り振り
    { list: "sf:x", key: "s1", owner: A, hot: 3, st: 4 },                 // 主のリスト以外の行も A の分に入る
    { list: "sf:x", key: "s2", owner: C, hot: 1, st: 4, apo: 1 },
    { list: "sf:x", key: "s3", owner: B, hot: 3, st: 4, co: "会社mainm1" },// 主のリストと同じ会社 → 統合リードでまとめられて数えない
  ]);
  const all = await mcBalesTierMembers(OWN, { call: true });
  const by = Object.fromEntries(all.items.map((x) => [x.v, x.n]));
  assert.deepEqual(by, { [A]: 4, [B]: 1, [C]: 1 }, "所有者ごとの数");
  assert.equal(all.blank.n, 2, "未割り振り（所有者なし・__none__）");
  assert.equal(all.total.n, 8);
  assert.equal(all.items.find((x) => x.v === C).apo, 1);
  // カード（mcBalesTiers の架けるリスト）と同じ数
  const tiers = await mcBalesTiers();
  assert.equal(tiers.mql.total, all.total.n, "段で見るの架けるリストのカードと合計がそろう");
  // メンバーのカードを押して開く表と同じ数（主のリスト以外の行も入る）
  for (const [who, n0] of Object.entries(by)) assert.equal(await tableN({ uni: "mql", col: OWN, val: who }), n0, `${who} の表`);
  assert.equal(await tableN({ uni: "mql", col: OWN, val: "" }), all.blank.n, "未割り振りの表");
  assert.equal(await tableN({ uni: "mql" }), all.total.n, "全員の表");
  // 温度
  for (const [hot, k] of [["hot", "h_hot"], ["warm", "h_warm"], ["cold", "h_cold"]]) {
    const h = await mcBalesTierMembers(OWN, { hot, call: true });
    assert.equal(h.total.n, tiers.mql[k], `${hot} の合計がカードとそろう`);
    for (const x of h.items) assert.equal(await tableN({ uni: "mql", hot, col: OWN, val: x.v }), x.n, `${hot}・${x.v} の表`);
    assert.equal(await tableN({ uni: "mql", hot, col: OWN, val: "" }), h.blank.n, `${hot}・未割り振りの表`);
  }
  const hh = await mcBalesTierMembers(OWN, { hot: "hot", call: true });
  assert.deepEqual(Object.fromEntries(hh.items.map((x) => [x.v, x.n])), { [A]: 2 }, "ホットは A の m1・s1 だけ（m7 は未割り振り）");
  assert.equal(hh.blank.n, 1);
  // 流れをまだ数えていないとき（call=0）は統合リードで数える
  const un = await mcBalesTierMembers(OWN, { call: false });
  assert.equal(un.total.n, tiers.total, "統合リード全体");
  // 主のリストで、統合リードでない表（今までの所有者の表）は、ほかのリストから足した会社の入れ替えが今までどおり効く
  assert.equal(await tableN({ col: OWN, val: A }), 3, "主のリストの A の表（m1・m2・m6）");
});

await t("D. グループを担当ごとに分けた数が、表の件数とそろう", async () => {
  await reset();
  await put([
    { list: "main", key: "g1", owner: A, asg: A },
    { list: "main", key: "g2", owner: A, asg: A },
    { list: "main", key: "g3", owner: B },                   // BALES の所有者だけ → グループでは担当なし（カードと同じ）
    { list: "main", key: "g4", owner: "", asg: "__none__" }, // 未割り振りにした → 担当なし
    { list: "sf:x", key: "g5", owner: "" },                  // 引き継ぎ先 C
    { list: "main", key: "g6", owner: B, asg: B },           // グループの条件に当たらない
  ]);
  await db.query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member) VALUES ('sf:x', 'g5', $1)`, [C]);
  const lead = (list, key, src, source) => db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg, company) VALUES ($1,$2,$3,$4,$5)`, [list, src, key, JSON.stringify({ source }), key]);
  for (const k of ["main|g1", "main|g2", "main|g3", "main|g4", "sf:x|g5"]) await lead(1, k, "bales", "KIJI");
  await lead(1, "main|g6", "bales", "HRog");
  await lead(2, "doc:1", "doc", "KIJI");                     // MOCHICALL だけ（リスト管理の行なし）
  const gid = (await db.query(`INSERT INTO mc_cut_saved (name, filters) VALUES ('KIJI', $1) RETURNING id`, [JSON.stringify({ inc: { source: ["KIJI"] } })])).rows[0].id;
  const g = await groupMembers(gid);
  assert.equal(g.n, 6, "グループ全体（DOC も入る）");
  assert.equal(g.bales.n, 5, "表に出せるのはリスト管理の行がある5件");
  assert.deepEqual(Object.fromEntries(g.items.map((x) => [x.v, x.n])), { [A]: 2, [C]: 1 });
  assert.equal(g.blank.n, 2, "担当なし（g3・g4）");
  assert.equal(await tableN({ grp: gid }), g.bales.n, "全員の表");
  for (const x of g.items) assert.equal(await tableN({ grp: gid, gw: x.v }), x.n, `${x.v} の表`);
  assert.equal(await tableN({ grp: gid, gw: "__none__" }), g.blank.n, "担当なしの表");
  assert.equal(await groupMembers(99999), null, "無いグループは null");
});

await t(`E. 重さ：リード ${SCALE.leads}件`, async () => {
  await reset();
  const who = [A, B, C, ...rowsOf(27, (i) => `メンバー${i}`)];   // 30人
  await put(rowsOf(SCALE.leads, (i) => ({ list: i % 5 ? "main" : "sf:x", key: `p${i}`, owner: i % 11 ? who[i % who.length] : "", asg: i % 7 ? null : who[(i + 3) % who.length], hot: i % 4, st: i % 6 ? 4 : 2, apo: i % 50 === 0, called: i % 3 === 0 })));
  const ls = rowsOf(SCALE.leads, (i) => [1, "bales", `${i % 5 ? "main" : "sf:x"}|p${i}`, JSON.stringify({ source: i % 2 ? "KIJI" : "HRog" }), `会社${i}`]);
  for (let i = 0; i < ls.length; i += 5000) { const ch = ls.slice(i, i + 5000);
    await db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg, company) SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::jsonb[], $5::text[])`, [0, 1, 2, 3, 4].map((k) => ch.map((r) => r[k]))); }
  const gid = (await db.query(`INSERT INTO mc_cut_saved (name, filters) VALUES ('KIJI', $1) RETURNING id`, [JSON.stringify({ inc: { source: ["KIJI"] } })])).rows[0].id;
  const q0 = console.log; console.log = () => {}; await mcBalesTiers(); console.log = q0;   // 統合リードは本番では作ってある（6時間ためる）ので、先に作っておく
  // PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では止まらない）。全体の時間で判定する
  const m = await perf("架けるリストを30人に分けて数える（3万件）", () => mcBalesTierMembers(OWN, { call: true }), { ms: 3000, block: 3000 });
  assert.ok(m.items.length >= 30 && m.total.n > 20000);
  await perf("ホットを30人に分けて数える（3万件）", () => mcBalesTierMembers(OWN, { hot: "hot", call: true }), { ms: 3000, block: 3000 });
  await perf("架けるリストのその人の表・1ページ（3万件）", () => mcBalesRows("main", { uni: "mql", col: OWN, val: A, limit: 100 }), { ms: 3000, block: 3000 });
  const g = await perf("グループを担当ごとに数える（3万件）", () => groupMembers(gid), { ms: 5000, block: 5000 });
  assert.equal(g.n, SCALE.leads / 2);
  await perf("グループのその人の表・1ページ（3万件）", () => mcBalesRows("main", { grp: gid, gw: A, limit: 100 }), { ms: 5000, block: 5000 });
});

console.log(`\n${n - failed}/${n} ok`);
await pgs.stop().catch(() => {});
process.exit(failed ? 1 : 0);
