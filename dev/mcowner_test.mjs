// 会社の所有者を1つにする試験（2026-12-22 福井さん「所有者概念は一つだけに」→「統合して」。server/mcowner.js）
//
// 何を確かめるか（本物の関数とトリガー・DB は PGlite）：
//   A 下見は何も書かない／expect が違うと書かない
//   B 切り替え：食い違いは最後に決めた人・追いかけの約束がある人は残す・BALES だけの会社は書き写す・未割り振りに残った古い担当は外す
//   C 切り替え後、どこから書いても会社の所有者は1人にそろう（割り振り・MOCHICALL の担当・追加した印・外す・まとめて）
//   D 読む側（かける・探してかける・リスト管理の表・補充・配る）が同じ人を答える
//   E トリガーが失敗しても元の書き込みは止まらない／夜の点検でそろう／undo で戻る
//   F 重さ：主のリスト3万行
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcowner_test.mjs
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), PORT = Number(process.env.MCOWNER_PG_PORT || 18497);
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^BALES|^GOOGLE|^GEMINI|^MCCALL_|^MC_OWN/i.test(k)) delete process.env[k];
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const pgs = new PGLiteSocketServer({ db: await PGlite.create(), port: PORT, host: "127.0.0.1", maxConnections: 20 });
await pgs.start();
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PORT}/postgres?sslmode=disable`;
const L0 = console.log, W0 = console.warn, hush = async (fn) => { console.log = console.warn = () => {}; try { return await fn(); } finally { console.log = L0; console.warn = W0; } };
const D = await import("../server/db.js"), O = await import("../server/mcowner.js"), M = await import("../server/mcmodel_owner.js"), T = await import("../server/mctransfer.js"), FL = await import("../server/mcflow.js"), C = await import("../server/mccompany.js");
await hush(async () => { await D.initDb().catch(() => {}); await D.mcBalesMainKey(); await C.ensureCompanyTables(); });
const q = (s, p) => D.dbPool().query(s, p);
const LK = "bales:すべてのリード", SF = "sf:リスト", COL = "operatorName", RUN = "2026-12-20T00:00:00Z", NONE = D.BALES_NONE, HUMAN = "記録した人が決めた時刻";
await q(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS id BIGSERIAL`);
await q(`CREATE UNIQUE INDEX IF NOT EXISTS t_rows_id ON mochica_bales_rows (id)`);
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
await q(`CREATE TABLE mc_call_lists (id INT PRIMARY KEY, closed BOOLEAN DEFAULT false, product TEXT)`);
await q(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT DEFAULT 'bales', src_key TEXT, company TEXT, sf_lead_id TEXT, done BOOLEAN DEFAULT false, dup_of INT, assigned_to TEXT, next_at TIMESTAMPTZ, next_why TEXT,
  today_day TEXT, handover_at TIMESTAMPTZ, last_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT '2026-11-25')`);
await q(`CREATE INDEX t_leads_sk ON mc_call_leads (src_key)`);
await q(`CREATE TABLE mc_call_logs (id SERIAL, lead_id INT, caller TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_lead_moves (id SERIAL, lead_id INT, to_email TEXT, status TEXT, decided_at TIMESTAMPTZ)`);
await q(`INSERT INTO mc_call_lists VALUES (1, false, 'mochica'), (2, false, 'careermixer'), (3, true, 'mochica')`);
for (const [e, n] of [["cho@x.jp", "趙彩娟"], ["adachi@x.jp", "足立 瞬弥"], ["mori@x.jp", "森康晴"], ["iwa@x.jp", "岩浪大己"]]) await q(`INSERT INTO users (email, name, pass_hash) VALUES ($1,$2,'x')`, [e, n]);
for (const [k, s] of [[LK, "bales"], [SF, "sf"]]) await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,$1,$2,'done',$3,$4)`, [k, s, JSON.stringify([{ key: "companyName" }, { key: COL }]), RUN]);
const row = async (k, { bo = "", cn = `株式会社${k}`, lk = LK, asg = null, prev = null, cid = null, ho = null, hoAt = RUN } = {}) => {
  const id = (await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name, assign_prev) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [lk, k, JSON.stringify({ companyName: cn, [COL]: bo, lastLeadStageName: "新規" }), RUN, asg, prev && JSON.stringify(prev)])).rows[0].id;
  if (cid) await q(`INSERT INTO mc_company_row (row_id, company_id) VALUES ($1,$2)`, [id, cid]);
  if (ho) await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, added_at) VALUES ($1,$2,$3,$4)`, [lk, k, ho, hoAt]);
};
const lead = async (k, to, x = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src_key, company, assigned_to, next_at, next_why, today_day, done) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [x.list || 1, `${x.lk || LK}|${k}`, x.cn || `株式会社${k}`, to, x.next || null, x.why || null, x.day || null, !!x.done])).rows[0].id;
const asg = async (k, lk = LK) => (await q(`SELECT assign_name AS a FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [lk, k])).rows[0].a;
const to = async (id) => (await q(`SELECT assigned_to AS a FROM mc_call_leads WHERE id=$1`, [id])).rows[0].a;
const own = async (k, lk = LK) => (await D.mcOwnersOf([[lk, k]])).get(`${lk}|${k}`) || "";
const set = (k, n, lk = LK) => q(`UPDATE mochica_bales_rows SET assign_name=$3 WHERE list_key=$1 AND row_key=$2`, [lk, k, n]);
const snap = async () => JSON.stringify([(await q(`SELECT list_key, row_key, assign_name, assign_prev FROM mochica_bales_rows ORDER BY 1,2`)).rows, (await q(`SELECT list_key, row_key, member FROM mochica_bales_handoff ORDER BY 1,2`)).rows, (await q(`SELECT id, assigned_to FROM mc_call_leads ORDER BY 1`)).rows]);
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; L0(`OK  ${name}`); } catch (e) { ng++; console.log = L0; L0(`NG  ${name}\n    ${e.stack.split("\n").slice(0, 4).join("\n    ")}`); } };

await row("b1", { bo: "趙", cid: 1 });                                                   // BALES だけ
await row("c1", { bo: "趙", asg: "足立", cid: 2, ho: "足立", hoAt: "2026-12-15T00:00:00Z" }); const lc1 = await lead("c1", "mori@x.jp", { day: "2026-12-10" });   // 12/10 森 → 12/15 足立
await row("d1", { asg: "足立", cid: 3, ho: "足立", hoAt: "2026-12-05T00:00:00Z" }); const ld1 = await lead("d1", "mori@x.jp", { day: "2026-12-18" });             // 12/5 足立 → 12/18 森
await row("e1", { asg: "足立", cid: 4, ho: "足立", hoAt: "2026-12-19T00:00:00Z" }); const le1 = await lead("e1", null, { next: "2026-12-25T00:00:00Z", why: HUMAN });   // 森さんの追いかけ
await q(`INSERT INTO mc_call_logs (lead_id, caller) VALUES ($1,'mori@x.jp')`, [le1]);
await row("f1", { bo: "岩浪 大己", asg: NONE, prev: { n: "", why: "clear", at: "2026-12-14T00:00:00Z" }, cid: 5 }); await row("f2", { bo: "岩浪 大己", cid: 5 }); await q(`UPDATE mochica_bales_rows SET dup_of='f1' WHERE row_key='f2'`); const lf1 = await lead("f1", "iwa@x.jp", { day: "2026-12-10" });   // 12/14 に外した
await row("g1", { cid: 6 }); const lg1 = await lead("g1", "iwa@x.jp");                    // MOCHICALL だけ
await row("h1", { asg: "趙彩娟", cid: 7 }); await row("h2", { lk: SF, asg: "森康晴", cid: 7, ho: "森康晴", hoAt: "2026-12-16T00:00:00Z" });   // 同じ会社の2行
await row("n1", { cid: 8 }); await row("n2", { lk: SF, cid: 8, bo: "SF太郎" });            // だれのでもない
const lk1 = await lead("b1", "adachi@x.jp", { list: 2 });                                  // キャリミキは触らない
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, assigned_to) VALUES (1,'cust','cust1','adachi@x.jp')`);

const s0 = await snap(); let pv, run;
await t("A 下見は何も書かない・expect が違うと書かない", async () => {
  pv = await O.ownerPreview(); assert.equal(await snap(), s0); assert.equal(pv.on, false);
  assert.equal(pv.conflicts, 4); assert.equal(pv.writes.prev, 1); assert.equal(pv.writes.leadClear, 1);
  await assert.rejects(() => O.ownerMerge({ expect: 9999 }), /expect/); await assert.rejects(() => O.ownerMerge({}), /expect/); assert.equal(await snap(), s0);
});
await t("B 切り替え：最後に決めた人・追いかけ・BALES の書き写し・外した会社", async () => {
  run = await hush(() => O.ownerMerge({ expect: pv.changes, by: "t" })); assert.equal(M.ownerOne(), true);
  assert.equal(await own("b1"), await asg("b1")); assert.match(await own("b1"), /^趙/);
  assert.equal(await own("c1"), await asg("c1")); assert.match(await own("c1"), /足立/); assert.equal(await to(lc1), "adachi@x.jp");
  assert.equal(await own("d1"), "森康晴"); assert.equal(await asg("d1"), "森康晴"); assert.equal(await to(ld1), "mori@x.jp");
  assert.equal(await own("e1"), "森康晴", "追いかけの人からはがれた"); assert.equal(await asg("e1"), "森康晴");
  assert.equal(await own("f1"), "", "外した会社が、隠した行の BALES の所有者に戻った"); assert.ok(!(await asg("f2"))); assert.equal(await to(lf1), null); assert.equal(await asg("f1"), NONE);
  assert.match(await own("g1"), /^岩浪/); assert.match(await asg("g1"), /^岩浪/); assert.equal(await to(lg1), "iwa@x.jp");
  assert.equal(await own("h1"), "森康晴"); assert.equal(await asg("h1"), "森康晴"); assert.equal(await own("h2", SF), "森康晴");
  assert.equal(await own("n1"), ""); assert.equal(await to(lk1), "adachi@x.jp");
  const p2 = await O.ownerPreview(); assert.equal(p2.changes, 0, JSON.stringify(p2.writes)); assert.equal(p2.conflicts, 0);
});
await t("C1 割り振りを変えると、同じ会社の行・MOCHICALL の担当もその人に", async () => {
  await set("d1", "足立"); assert.match(await own("d1"), /足立/); assert.equal(await to(ld1), "adachi@x.jp");
  assert.equal((await q(`SELECT member AS m FROM mochica_bales_handoff WHERE row_key='d1'`)).rows[0].m, await own("d1"));
  await set("h2", "趙", SF); assert.match(await own("h1"), /^趙/); assert.match(await asg("h1"), /^趙/);
});
await t("C2 MOCHICALL の担当を変えると、リスト管理もその人に", async () => {
  await q(`UPDATE mc_call_leads SET assigned_to='mori@x.jp' WHERE id=$1`, [ld1]); assert.equal(await own("d1"), "森康晴"); assert.equal(await asg("d1"), "森康晴");
  const id = await lead("n1", "iwa@x.jp"); assert.match(await own("n2", SF), /^岩浪/); assert.match(await asg("n1"), /^岩浪/);
  await q(`UPDATE mc_call_leads SET assigned_to=NULL WHERE id=$1`, [id]); assert.equal(await own("n1"), ""); assert.equal(await asg("n1"), NONE);
});
await t("C3 リスト管理で外すと MOCHICALL も外れる・同じ会社にほかの印があれば残る", async () => {
  await set("g1", NONE); assert.equal(await own("g1"), ""); assert.equal(await to(lg1), null);
  await set("h1", null); assert.match(await own("h1"), /^趙/);
  await set("e1", null); assert.equal(await to(le1), null);
});
await t("C4 まとめて配っても1社1人", async () => {
  await q(`UPDATE mochica_bales_rows SET assign_name = CASE WHEN list_key=$1 THEN '足立' ELSE '森康晴' END WHERE row_key IN ('h1','h2','n1','n2')`, [LK]);
  for (const c of [7, 8]) assert.equal((await q(`SELECT count(DISTINCT r.assign_name)::int AS n FROM mc_company_row m JOIN mochica_bales_rows r ON r.id=m.row_id WHERE m.company_id=$1`, [c])).rows[0].n, 1);
  assert.equal((await O.ownerPreview()).conflicts, 0);
});
await t("D 読む側がみな同じ人を答える（BALES・SF の所有者は出ない）", async () => {
  await set("h1", "趙"); await row("z1", { bo: "森康晴", cid: 9 });
  D.mcOwnerIndexReset(); const idx = await D.mcBalesOwnerIndex(LK, COL), names = new Map((await q(`SELECT email, name FROM users`)).rows.map((r) => [r.email, r.name]));
  const ld = { src: "bales", src_key: `${SF}|h2`, company: "株式会社h2", assigned_to: "mori@x.jp" };   // 古い担当が残っていても
  assert.equal(D.mcOwnedByOther(idx, "趙彩娟", ld), false); assert.equal(D.mcOwnedByOther(idx, "森康晴", ld), true);
  const fmap = new Map([["趙", "cho@x.jp"], ["趙彩娟", "cho@x.jp"]]);
  assert.equal(T.judgeOwner(ld, { u: "adachi@x.jp", myB: "足立", idx, fmap, names }).email, "cho@x.jp");
  assert.equal(T.judgeOwner(ld, { u: "cho@x.jp", myB: "趙彩娟", idx, fmap, names }).st, "mine");
  assert.match(FL.ownerOf({ l: SF, k: "h2", assign_name: "", cn: "x" }, idx), /^趙/);
  const rs = (await D.mcBalesRows(LK, { limit: 100 })).rows; assert.match(rs.find((r) => r.__k === "h1").__ow, /^趙/); assert.equal(rs.find((r) => r.__k === "z1").__ow, "");
  //   補充・配る：同じ会社の別の行が人のものなら、ほかの人に配らない。本人と、だれのものでもない会社は配れる
  for (const [who, l, r, want] of [["足立", SF, "h2", true], ["足立", LK, "h1", true], ["趙彩娟", SF, "h2", false], ["足立", LK, "z1", false]])
    assert.equal((await D.mcOwnedByOthers(LK, RUN, COL, who))({ list_key: l, row_key: r, cn: `株式会社${r}` }), want, `${who} ${r}`);
  assert.ok(!(await D.mcBalesValues(SF, COL)).some((v) => v.v === "SF太郎"));
  assert.equal(D.mcOwnedByOther(idx, "足立", { src: "bales", src_key: `${LK}|z1`, company: "株式会社z1" }), false);
});
await t("D2 切り替えたあとに1人の担当を全部外す（member-clear）と、だれのものでもなくなる・ほかの人の分は変わらない", async () => {
  await row("y1", { cid: 21 }); await set("y1", "岩浪大己"); const ly = await lead("y1", "iwa@x.jp", { next: "2026-12-25T00:00:00Z", why: HUMAN });
  const before = (await q(`SELECT count(*)::int AS n FROM mc_owner WHERE name NOT LIKE '岩浪%'`)).rows[0].n, nm = await own("y1");
  const r = await hush(() => D.mcBalesClearMember(nm)); assert.ok(r.released >= 1); assert.equal(r.left, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_owner WHERE name LIKE '岩浪%'`)).rows[0].n, 0); assert.equal(await to(ly), null);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_owner WHERE name NOT LIKE '岩浪%'`)).rows[0].n, before);
  await hush(() => D.mcBalesClearMember(nm, { undo: true })); assert.equal(await own("y1"), nm);
});
await t("E1 トリガーが失敗しても元の書き込みは止まらず、夜の点検でそろう", async () => {
  await q(`ALTER TABLE mc_owner RENAME TO mc_owner_x`); await set("d1", "趙"); await q(`ALTER TABLE mc_owner_x RENAME TO mc_owner`);
  assert.equal(await asg("d1"), "趙"); assert.ok((await O.ownerPreview()).meta.err_n >= 1);
  await q(`INSERT INTO mc_company_row (row_id, company_id) SELECT id, 9 FROM mochica_bales_rows WHERE row_key='z1' ON CONFLICT DO NOTHING`);
  const r = await hush(() => O.ownerTidy()); assert.ok(r); const p = await O.ownerPreview(); assert.equal(p.changes, 0); assert.equal(p.conflicts, 0);
});
await t("E2 起動し直しても入ったまま・MC_OWNER_ONE_OFF=1 で前の動き", async () => {
  M.setOwnerOne(false); await O.loadOwnerOne(); assert.equal(M.ownerOne(), true);
  process.env.MC_OWNER_ONE_OFF = "1"; await O.loadOwnerOne(); assert.equal(M.ownerOne(), false); await set("n2", "趙", SF); assert.match(await asg("n1"), /森|足立/);
  delete process.env.MC_OWNER_ONE_OFF; await O.loadOwnerOne(); assert.equal(M.ownerOne(), true);
});
await t("E3 undo：切り替えの直後なら、書く前と同じ", async () => {
  await hush(() => O.ownerUndo({ runId: run.runId })); assert.equal(M.ownerOne(), false);
  const a = await snap(), p = await O.ownerPreview(), r = await hush(() => O.ownerMerge({ expect: p.changes })); assert.notEqual(await snap(), a);
  await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a); await assert.rejects(() => O.ownerUndo({ runId: "x" }), /runId/);
});
await t(`F 重さ：主のリスト${Number(process.env.MCOWNER_N || SCALE.leads)}行`, async () => {
  const n = Number(process.env.MCOWNER_N || SCALE.leads), ks = [], ds = []; for (let i = 0; i < n; i++) { ks.push(`p${i}`); ds.push(JSON.stringify({ companyName: `会社${i}`, [COL]: ["趙", "足立", "森康晴", "岩浪 大己", ""][i % 5] })); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT $1, k, d::jsonb, $3 FROM unnest($2::text[], $4::text[]) AS u(k, d)`, [LK, ks, RUN, ds]);
  await q(`INSERT INTO mc_company_row (row_id, company_id) SELECT id, 1000 + id FROM mochica_bales_rows WHERE row_key LIKE 'p%'`); await q(`ANALYZE`);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。全体の時間で見る
  const big = { ms: 30000, block: 30000, runs: 1 };
  const p = await O.ownerPreview(); await perf(`下見（${n}行）`, () => O.ownerPreview(), big);
  const t0 = Date.now(); await hush(() => O.ownerMerge({ expect: p.changes })); L0(`    切り替え ${p.changes}件 ${Date.now() - t0}ms`);
  await perf("所有者の索引", () => { D.mcOwnerIndexReset(); return D.mcBalesOwnerIndex(LK, COL); }, big);
  await perf("300社をまとめて配る（トリガー込み）", () => q(`UPDATE mochica_bales_rows SET assign_name='趙' WHERE row_key = ANY($1)`, [ks.filter((_, i) => i % 5 === 1).slice(0, 300)]), big);
  await perf("担当の変わらない書き込み 3000行（トリガーは動かない）", () => q(`UPDATE mochica_bales_rows SET hot = 1 WHERE row_key = ANY($1)`, [ks.slice(0, 3000)]), big);
});
L0(`\n${ok}件 OK / ${ng}件 NG`);
process.exit(ng ? 1 : 0);
