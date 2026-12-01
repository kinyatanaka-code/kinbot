// 切り口「取り込んだリスト」（server/mccuts.js の k:"list"）の試験（2026-12-01 福井さん「12/1 に SF から取り込んだ姜さんの KIJI のリードでグループを作って」）
//
// 何を確かめるか：
//   A. リスト管理から入ったリード（src='bales'）は、リスト管理のリスト名になる（MOCHICALL の「保管：…」の名前ではなく）
//   B. それ以外（CSV・DOC を MOCHICALL に直接）は MOCHICALL のリスト名。どちらも無ければ「不明」
//   C. 「取り込んだリスト × リードソース」の条件（グループに保存する形）で、前の取り込みの同じソースが混ざらない
//   D. 保存する条件の整形（cutsFilters）で list の条件が捨てられない
//   E. 充足率・かけ先分析には出さない（決まりで必ず値が決まる切り口なので）
//   F. 重さ：リード3万件（現場の量）で、件数と値ごとの数を数えても重くない
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。サーバーは立てない。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mccuts_list_test.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

for (const k of Object.keys(process.env)) if (/^DATABASE_URL$|KEY|TOKEN|SECRET/.test(k)) delete process.env[k];
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
if (!PGLITE_DIR) { console.error("MCCALL_TEST_PGLITE に PGlite の入ったフォルダを指定してください"); process.exit(1); }
const { PGlite } = await import(pathToFileURL(createRequire(path.join(PGLITE_DIR, "package.json")).resolve("@electric-sql/pglite")).href);
const { cutsWhere, cutsFilters, fillCuts, cutDefs } = await import("../server/mccuts.js");

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); console.log("ok", name); } catch (e) { failed++; console.error("NG", name, "\n  ", e.message); } };

const db = new PGlite();
await db.exec(`
  CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, lead_source TEXT);
  CREATE TABLE mochica_bales_lists (list_key TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, seg JSONB, done BOOLEAN DEFAULT false, dup_of INT);
  INSERT INTO mc_call_lists (id, name, lead_source) VALUES (1, '保管：SF未登録リード 2026/12/1', NULL), (2, '保管：SF未登録リード 2026/11/24', NULL), (3, 'DOC から 12/1', 'DOC');
  INSERT INTO mochica_bales_lists (list_key, name) VALUES ('sf:new', 'SF未登録リード 2026/12/1'), ('sf:old', 'SF未登録リード 2026/11/24');
`);
// 12/1 の取り込み：KIJI 5件・失注リサイクル 2件／11/24 の取り込み：KIJI 3件／DOC（リスト管理を通らない）：KIJI 1件／リスト管理のリストが消えた行 1件
const lead = (list_id, src, src_key, source) => db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg) VALUES ($1, $2, $3, $4)`, [list_id, src, src_key, JSON.stringify({ source })]);
for (let i = 0; i < 5; i++) await lead(1, "bales", `sf:new|00Q${i}`, "KIJI");
for (let i = 0; i < 2; i++) await lead(1, "bales", `sf:new|00R${i}`, "失注リサイクル");
for (let i = 0; i < 3; i++) await lead(2, "bales", `sf:old|00S${i}`, "KIJI");
await lead(3, "doc", "doc:1", "KIJI");
await lead(2, "bales", "sf:gone|00T0", "KIJI");

const count = async (filters) => { const f = cutsFilters(filters), p = [[1, 2, 3]];
  const w = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL", ...cutsWhere(f, p)];
  return +(await db.query(`SELECT count(*) AS n FROM mc_call_leads c WHERE ${w.join(" AND ")}`, p)).rows[0].n; };

await t("A. リスト管理から入ったリードは、リスト管理のリスト名で当たる", async () => {
  assert.equal(await count({ inc: { list: ["SF未登録リード 2026/12/1"] } }), 7);
  assert.equal(await count({ inc: { list: ["保管：SF未登録リード 2026/12/1"] } }), 0, "保管の名前では当たらない");
});
await t("B. リスト管理を通らないリードは MOCHICALL のリスト名、どちらも無ければ（リスト管理のリストが無い行）MOCHICALL のリスト名", async () => {
  assert.equal(await count({ inc: { list: ["DOC から 12/1"] } }), 1);
  assert.equal(await count({ inc: { list: ["保管：SF未登録リード 2026/11/24"] } }), 1, "リスト管理のリストが無い行は MOCHICALL のリスト名");
});
await t("C. 取り込んだリスト × リードソースで、前の取り込みの KIJI が混ざらない", async () => {
  assert.equal(await count({ inc: { source: ["KIJI"] } }), 10, "リードソースだけだと 11/24・DOC の KIJI も入る");
  assert.equal(await count({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] } }), 5);
});
await t("D. 保存する条件の整形で list の条件が残る", async () => {
  const f = cutsFilters({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] } });
  assert.deepEqual(f.inc, { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] });
});
await t("E. 充足率・かけ先分析には出さない", async () => {
  assert.ok(!fillCuts().some((c) => c.k === "list"));
  assert.ok(!cutDefs().some((c) => c.k === "list"));
  assert.ok(fillCuts().some((c) => c.k === "source"), "ほかの切り口は今までどおり");
});

await t(`F. 重さ：リード ${SCALE.leads}件で、条件つきの件数と値ごとの数`, async () => {
  await db.exec(`DELETE FROM mc_call_leads`);
  const keys = ["sf:new", "sf:old", "csv:a", "bales:all", "sf:x"];
  await db.exec(`INSERT INTO mochica_bales_lists (list_key, name) VALUES ('csv:a', '全リード統合'), ('bales:all', 'すべてのリード'), ('sf:x', 'SF 別') ON CONFLICT DO NOTHING`);
  const rows = rowsOf(SCALE.leads, (i) => [i % 3 + 1, i % 10 === 0 ? "doc" : "bales", `${keys[i % 5]}|r${i}`, JSON.stringify({ source: i % 7 ? "KIJI" : "HRog" })]);
  await db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg) SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::jsonb[])`,
    [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3])]);
  // PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では止まらない）。全体の時間で判定する
  const got = await perf("取り込んだリスト × KIJI の件数（3万件）", () => count({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] } }), { ms: 1500, block: 1500 });
  assert.ok(got > 0);
  //   どの行もどれか1つのリスト名に入る（リスト管理の名前か、MOCHICALL のリスト名）。全部の名前で数えれば全件になる
  const all = ["SF未登録リード 2026/12/1", "SF未登録リード 2026/11/24", "全リード統合", "すべてのリード", "SF 別", "保管：SF未登録リード 2026/12/1", "保管：SF未登録リード 2026/11/24", "DOC から 12/1"];
  const sum = await perf("全部のリスト名で数える（3万件）", () => count({ inc: { list: all } }), { ms: 1500, block: 1500 });
  assert.equal(sum, SCALE.leads);
});

console.log(`\n${n - failed}/${n} 件 通りました`);
process.exit(failed ? 1 : 0);
