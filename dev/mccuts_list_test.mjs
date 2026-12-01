// 切り口「取り込んだリスト」（server/mccuts.js の k:"list"）と、グループの条件「リスト管理の行」（imp）の試験
//   （2026-12-01 福井さん「12/1 に SF から取り込んだ姜さんの KIJI のリードでグループを作って」「すでに MOCHICALL にある会社もこのグループに入れたい」）
//
// 何を確かめるか：
//   A. リスト管理から入ったリード（src='bales'）は、リスト管理のリスト名になる（MOCHICALL の「保管：…」の名前ではなく）
//   B. それ以外（CSV・DOC を MOCHICALL に直接）は MOCHICALL のリスト名
//   C. 「取り込んだリスト × リードソース」の条件で、前の取り込みの同じソースが混ざらない
//   D. 保存する条件の整形（cutsFilters）で list・imp の条件が捨てられない（imp の列は3つまで・空の列は捨てる）
//   E. 充足率・かけ先分析には「取り込んだリスト」を出さない
//   G. リスト管理の行（imp）：その行から入ったリード・取り込みで「すでにある」と判定したリード・SF のリード ID・会社名＋電話の鍵で、
//      同じ会社の MOCHICALL のリードに結びつく。列の条件（所有者・リードソース）に当たらない行・アプローチ禁止の行・使わない鍵は結びつけない。
//      重複のリードは代表に結びつける。前の取り込み（run_at が古い）の行は数えない
//   F. 重さ：リード3万件・結びつける行2,000行（現場の量）で重くない
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ・127.0.0.1 のソケット）。サーバーは立てない。
// 使い方：MCCALL_TEST_PGLITE=<PGlite と pglite-socket の入ったフォルダ> node dev/mccuts_list_test.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const PG_PORT = 18398;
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
const { initDb, dbPool } = await import("../server/db.js");
await initDb();
console.log = quiet; console.warn = warn;
const { cutsWhere, cutsFilters, fillCuts, cutDefs, linkImp, impMemoReset } = await import("../server/mccuts.js");
const { leadKeys } = await import("../server/mccall.js");
const db = dbPool();

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); console.log("ok", name); } catch (e) { failed++; console.error("NG", name, "\n  ", e.message); } };

// 試験に要る表と列だけ作る（本物の作りに足りない列があれば足す）
for (const s of [
  `CREATE TABLE IF NOT EXISTS mc_call_lists (id SERIAL PRIMARY KEY, name TEXT)`,
  `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS lead_source TEXT`, `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS biz TEXT`,
  `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS closed BOOLEAN DEFAULT false`, `ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS product TEXT`,
  `CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT)`,
  ...["src TEXT", "src_key TEXT", "seg JSONB", "done BOOLEAN DEFAULT false", "dup_of INT", "sf_lead_id TEXT", "company TEXT", "phone TEXT", "person TEXT"].map((c) => `ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS ${c}`),
  `CREATE TABLE IF NOT EXISTS mochica_bales_lists (list_key TEXT PRIMARY KEY, name TEXT)`, `ALTER TABLE mochica_bales_lists ADD COLUMN IF NOT EXISTS run_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS mochica_bales_rows (seq BIGSERIAL, list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, PRIMARY KEY (list_key, row_key))`,
  `ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS ng BOOLEAN`, `ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS sf JSONB`,
  `CREATE TABLE IF NOT EXISTS mc_callable_skip (list_key TEXT, row_key TEXT, why TEXT, lead_id INT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`,
  `CREATE TABLE IF NOT EXISTS mc_lead_keys (kind TEXT, k TEXT, lead_id INT, PRIMARY KEY (kind, k))`,
]) await db.query(s);
const RUN = "2026-12-01T11:03:42Z", OLD = "2026-11-01T00:00:00Z";
await db.query(`DELETE FROM mc_call_leads; DELETE FROM mc_call_lists; DELETE FROM mochica_bales_lists; DELETE FROM mochica_bales_rows; DELETE FROM mc_lead_keys;`).catch(() => {});
await db.query(`INSERT INTO mc_call_lists (id, name, biz) VALUES (1, '保管：SF未登録リード 2026/12/1', 'MOCHICA'), (2, '保管：SF未登録リード 2026/11/24', 'MOCHICA'), (3, 'DOC から 12/1', 'MOCHICA'), (4, '全リード統合', 'MOCHICA')`);
await db.query(`INSERT INTO mochica_bales_lists (list_key, name, run_at) VALUES ('sf:new', 'SF未登録リード 2026/12/1', $1), ('sf:old', 'SF未登録リード 2026/11/24', $2), ('csv:uni', '全リード統合', $2)`, [RUN, OLD]);
const lead = async (o) => (await db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg, sf_lead_id, company, phone, dup_of, done) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
  [o.list, o.src || "bales", o.key, JSON.stringify({ source: o.source || "" }), o.sf || null, o.company || "", o.phone || "", o.dup || null, !!o.done])).rows[0].id;
const row = (list, key, data, o = {}) => db.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, ng, sf) VALUES ($1,$2,$3,$4,$5,$6)`, [list, key, JSON.stringify(data), o.run || RUN, o.ng || null, o.sf ? JSON.stringify(o.sf) : null]);
const KANG = "姜 慈賢";
// 12/1 の取り込み：KIJI 5件（MOCHICALL に入った）・失注リサイクル 2件（ほかの人）
for (let i = 0; i < 5; i++) { await lead({ list: 1, key: `sf:new|00Q00000000000${i}`, source: "KIJI" }); await row("sf:new", `00Q00000000000${i}`, { companyName: `新規${i}`, operatorName: KANG, leadSource: "KIJI" }); }
for (let i = 0; i < 2; i++) { await lead({ list: 1, key: `sf:new|00R00000000000${i}`, source: "失注リサイクル" }); await row("sf:new", `00R00000000000${i}`, { companyName: `リサ${i}`, operatorName: "橋本 龍一", leadSource: "失注リサイクル" }); }
// 11/24・DOC の KIJI（12/1 の取り込みではない）
for (let i = 0; i < 3; i++) await lead({ list: 2, key: `sf:old|00S00000000000${i}`, source: "KIJI" });
await lead({ list: 3, src: "doc", key: "doc:1", source: "KIJI" });
await lead({ list: 2, key: "sf:gone|00T0", source: "KIJI" });
// すでに MOCHICALL にあった会社（姜さん KIJI の行と同じ会社）
const exSkip = await lead({ list: 4, key: "csv:uni|a1", source: "Bales（ソースなし）", company: "株式会社あいう", phone: "03-1111-2222" });
await row("sf:new", "00Q0000000000A1", { companyName: "株式会社あいう", operatorName: KANG, leadSource: "KIJI" });
await db.query(`INSERT INTO mc_callable_skip (list_key, row_key, why, lead_id) VALUES ('sf:new', '00Q0000000000A1', 'dup', $1)`, [exSkip]);
const exSf = await lead({ list: 4, key: "csv:uni|a2", source: "失注リサイクル", sf: "00Q0000000000B2" });
await row("sf:new", "00Q0000000000B2", { companyName: "かきく商事", operatorName: KANG, leadSource: "KIJI", sfLeadId: "00Q0000000000B2" });
const exKey = await lead({ list: 4, key: "csv:uni|a3", source: "HRog", company: "さしす株式会社", phone: "06-3333-4444" });
for (const x of leadKeys({ company: "さしす株式会社", phone: "06-3333-4444" })) await db.query(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ($1,$2,$3)`, [x.kind, x.k, exKey]);
await row("sf:new", "00Q0000000000C3", { companyName: "さしす（株）", companyTel1: "0633334444", operatorName: KANG, leadSource: "KIJI" });
//   重複のリード（代表は exDupMain）：行は重複の方の SF ID で当たる → 代表に結びつく
const exDupMain = await lead({ list: 4, key: "csv:uni|a4", source: "HRog" });
await lead({ list: 4, key: "csv:uni|a5", source: "HRog", sf: "00Q0000000000D4", dup: exDupMain });
await row("sf:new", "00Q0000000000D4", { companyName: "たちつ", operatorName: KANG, leadSource: "KIJI", sfLeadId: "00Q0000000000D4" });
//   結びつけないもの：使わないと決めた鍵・アプローチ禁止の行・MOCHICALL に無い会社・前の取り込みの行
const exIgn = await lead({ list: 4, key: "csv:uni|a6", source: "HRog", company: "なにぬ", phone: "0120-000-000" });
for (const x of leadKeys({ company: "なにぬ", phone: "0120-000-000" })) { await db.query(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ($1,$2,$3)`, [x.kind, x.k, exIgn]); await db.query(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ($1,$2,0)`, [`ign:${x.kind}`, x.k]); }
await row("sf:new", "00Q0000000000E5", { companyName: "なにぬ", companyTel1: "0120-000-000", operatorName: KANG, leadSource: "KIJI" });
const exNg = await lead({ list: 4, key: "csv:uni|a7", source: "HRog", sf: "00Q0000000000F6" });
await row("sf:new", "00Q0000000000F6", { companyName: "はひふ", operatorName: KANG, leadSource: "KIJI", sfLeadId: "00Q0000000000F6" }, { ng: true });
await row("sf:new", "00Q0000000000G7", { companyName: "まみむ", operatorName: KANG, leadSource: "KIJI" });
const exOld = await lead({ list: 4, key: "csv:uni|a8", source: "HRog", sf: "00Q0000000000H8" });
await row("sf:new", "00Q0000000000H8", { companyName: "やゆよ", operatorName: KANG, leadSource: "KIJI", sfLeadId: "00Q0000000000H8" }, { run: OLD });
void exNg; void exOld;

const count = async (filters) => { const f = cutsFilters(filters), p = [[1, 2, 3, 4]];
  const w = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL", ...cutsWhere(f, p)];
  return +(await db.query(`SELECT count(*) AS n FROM mc_call_leads c WHERE ${w.join(" AND ")}`, p)).rows[0].n; };
const ids = async (filters) => { const f = cutsFilters(filters), p = [[1, 2, 3, 4]];
  const w = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL", ...cutsWhere(f, p)];
  return (await db.query(`SELECT c.id FROM mc_call_leads c WHERE ${w.join(" AND ")} ORDER BY c.id`, p)).rows.map((r) => r.id); };
const IMP = { l: "sf:new", name: "SF未登録リード 2026/12/1", w: [["operatorName", [KANG]], ["leadSource", ["KIJI"]]] };

await t("A. リスト管理から入ったリードは、リスト管理のリスト名で当たる", async () => {
  assert.equal(await count({ inc: { list: ["SF未登録リード 2026/12/1"] } }), 7);
  assert.equal(await count({ inc: { list: ["保管：SF未登録リード 2026/12/1"] } }), 0, "保管の名前では当たらない");
});
await t("B. リスト管理を通らないリード・リスト管理のリストが無い行は MOCHICALL のリスト名", async () => {
  assert.equal(await count({ inc: { list: ["DOC から 12/1"] } }), 1);
  assert.equal(await count({ inc: { list: ["保管：SF未登録リード 2026/11/24"] } }), 1);
});
await t("C. 取り込んだリスト × リードソースで、前の取り込みの KIJI が混ざらない", async () => {
  assert.equal(await count({ inc: { source: ["KIJI"] } }), 10, "リードソースだけだと 11/24・DOC の KIJI も入る");
  assert.equal(await count({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] } }), 5);
});
await t("D. 保存する条件の整形で list・imp が残る（imp の列は3つまで・空の列は捨てる）", async () => {
  const f = cutsFilters({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] }, imp: { ...IMP, w: [...IMP.w, ["x", []], ["a", ["1"]], ["b", ["2"]]] } });
  assert.deepEqual(f.inc, { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] });
  assert.deepEqual(f.imp, { l: "sf:new", name: "SF未登録リード 2026/12/1", w: [["operatorName", [KANG]], ["leadSource", ["KIJI"]]] });
  assert.equal(cutsFilters({ imp: { l: "" } }).imp, null);
});
await t("E. 充足率・かけ先分析には「取り込んだリスト」を出さない", async () => {
  assert.ok(!fillCuts().some((c) => c.k === "list"));
  assert.ok(!cutDefs().some((c) => c.k === "list"));
  assert.ok(fillCuts().some((c) => c.k === "source"), "ほかの切り口は今までどおり");
});
await t("G. リスト管理の行：すでに MOCHICALL にあった会社も同じ会社として数える", async () => {
  const st = await linkImp(cutsFilters({ imp: IMP }).imp, { fresh: true });
  assert.deepEqual({ own: st.own, skip: st.skip, sf: st.sf, key: st.key, none: st.none }, { own: 5, skip: 1, sf: 1 + 1, key: 1, none: 2 }, JSON.stringify(st));
  assert.equal(st.rows, 5 + 1 + 1 + 1 + 1 + 1 + 1, "アプローチ禁止の行・前の取り込みの行・ほかの人の行は読まない");
  const got = await ids({ imp: IMP });
  assert.equal(got.length, 9, "その行から入った5件＋すでにある・SF・鍵・重複の代表の4件");
  for (const x of [exSkip, exSf, exKey, exDupMain]) assert.ok(got.includes(x), `すでにあった会社 ${x} が入る`);
  for (const x of [exIgn, exNg, exOld]) assert.ok(!got.includes(x), `結びつけないリード ${x} は入らない`);
  assert.equal(await count({ imp: IMP, inc: { source: ["KIJI"] } }), 5, "ほかの切り口と組み合わせられる（すでにあった会社は元のソースのまま）");
  assert.equal(await count({ imp: { ...IMP, w: [["operatorName", ["橋本 龍一"]]] } }), 0, "結びつけていない条件では数えない（先に linkImp）");
  await linkImp(cutsFilters({ imp: { ...IMP, w: [["operatorName", ["橋本 龍一"]]] } }).imp);
  assert.equal(await count({ imp: { ...IMP, w: [["operatorName", ["橋本 龍一"]]] } }), 2);
  assert.equal(await count({ imp: IMP }), 9, "別の条件で結びつけても、前の条件の結びつけは残る");
  assert.equal(await linkImp(cutsFilters({ imp: IMP }).imp), null, "30分の間は結びつけ直さない");
});

await t(`F. 重さ：リード ${SCALE.leads}件・結びつける行 2,000行`, async () => {
  const keys = ["sf:new", "sf:old", "csv:uni", "bales:all", "sf:x"];
  await db.query(`INSERT INTO mochica_bales_lists (list_key, name, run_at) VALUES ('bales:all', 'すべてのリード', $1), ('sf:x', 'SF 別', $1) ON CONFLICT DO NOTHING`, [RUN]);
  const rows = rowsOf(SCALE.leads, (i) => [i % 4 + 1, i % 10 === 0 ? "doc" : "bales", `${keys[i % 5]}|p${i}`, JSON.stringify({ source: i % 7 ? "KIJI" : "HRog" }), i % 3 ? `00Qp${String(i).padStart(11, "0")}` : null]);
  await db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg, sf_lead_id) SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::jsonb[], $5::text[])`,
    [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3]), rows.map((r) => r[4])]);
  //   12/1 の取り込みに 2,000行（半分はその行から入った・残りは SF ID でほかのリストの会社に当たる）
  const br = rowsOf(2000, (i) => [`q${i}`, JSON.stringify({ companyName: `社${i}`, companyTel1: `03${String(10000000 + i)}`, operatorName: KANG, leadSource: "KIJI", sfLeadId: `00Qp${String(i * 3 + 1).padStart(11, "0")}` })]);
  await db.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT 'sf:new', * , $3 FROM unnest($1::text[], $2::jsonb[])`, [br.map((r) => r[0]), br.map((r) => r[1]), RUN]);
  await db.query(`INSERT INTO mc_call_leads (list_id, src, src_key, seg) SELECT 1, 'bales', 'sf:new|' || k, '{"source":"KIJI"}' FROM unnest($1::text[]) AS k`, [br.filter((_, i) => i % 2).map((r) => r[0])]);
  // PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では止まらない）。全体の時間で判定する
  impMemoReset();
  const st = await perf("リスト管理の行 2,000行の結びつけ", () => linkImp(cutsFilters({ imp: IMP }).imp, { fresh: true }), { ms: 8000, block: 8000, runs: 1 });
  assert.ok(st.own >= 1000 && st.sf >= 900, JSON.stringify(st));
  const got = await perf("リスト管理の行の条件で数える（3万件）", () => count({ imp: IMP }), { ms: 1500, block: 1500 });
  assert.ok(got >= 1900, `数えた ${got}`);
  const lc = await perf("取り込んだリスト × KIJI の件数（3万件）", () => count({ inc: { list: ["SF未登録リード 2026/12/1"], source: ["KIJI"] } }), { ms: 1500, block: 1500 });
  assert.ok(lc > 0);
});

console.log(`\n${n - failed}/${n} 件 通りました`);
await pgs.stop().catch(() => {});
process.exit(failed ? 1 : 0);
