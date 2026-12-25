// 会社の所有者を1つにする試験（2026-12-22 福井さん「所有者概念は一つだけに」→「統合して」。server/mcowner.js）
//
// 何を確かめるか（本物の関数とトリガー・DB は PGlite）：
//   A 下見は何も書かない／expect が違うと書かない
//   B 切り替え：食い違いは最後に決めた人・追いかけの約束がある人は残す・BALES だけの会社は書き写す・未割り振りに残った古い担当は外す
//   C 切り替え後、どこから書いても会社の所有者は1人にそろう（割り振り・MOCHICALL の担当・追加した印・外す・まとめて）
//   D 読む側（かける・探してかける・リスト管理の表・補充・配る）が同じ人を答える
//   E トリガーが失敗しても元の書き込みは止まらない／夜の点検でそろう／undo で戻る
//   G 守る会社（2026-12-25）：コネクト情報・ジャッジ・ナーチャリング・追いかけ・約束・アポ・今日かけた会社は外れない・追っている人から移らない。
//     1件でも外れる・移るなら何も書かずに止まる。2人が追っている会社は pick で決めたものだけ通す。守った件数が下見に出る・undo で戻る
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
let earlyWaited = true, inited = false; const early = O.ownerBoot({ wait: 20 }).then((v) => { if (!inited) earlyWaited = false; return v; }); await new Promise((r) => setTimeout(r, 100));   // 本番と同じ順（登録 → DB の準備）
inited = true; await hush(async () => { await D.initDb().catch(() => {}); await D.mcBalesMainKey(); await C.ensureCompanyTables(); });
const q = (s, p) => D.dbPool().query(s, p);
const LK = "bales:すべてのリード", SF = "sf:リスト", COL = "operatorName", RUN = "2026-12-20T00:00:00Z", NONE = D.BALES_NONE, HUMAN = "記録した人が決めた時刻";
await q(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS id BIGSERIAL`);
await q(`CREATE UNIQUE INDEX IF NOT EXISTS t_rows_id ON mochica_bales_rows (id)`);
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
await q(`CREATE TABLE mc_call_lists (id INT PRIMARY KEY, closed BOOLEAN DEFAULT false, product TEXT, name TEXT, stock BOOLEAN DEFAULT false)`);
await q(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT DEFAULT 'bales', src_key TEXT, company TEXT, sf_lead_id TEXT, done BOOLEAN DEFAULT false, dup_of INT, assigned_to TEXT, next_at TIMESTAMPTZ, next_why TEXT,
  today_day TEXT, handover_at TIMESTAMPTZ, last_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT '2026-11-25', sfx JSONB, phone TEXT, last_outcome TEXT, attempts INT DEFAULT 0, locked_by TEXT, locked_at TIMESTAMPTZ)`);
await q(`CREATE INDEX t_leads_sk ON mc_call_leads (src_key)`);
await q(`CREATE TABLE mc_call_logs (id SERIAL, lead_id INT, caller TEXT, outcome TEXT, apo_at TIMESTAMPTZ, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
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
// ---- G 守る会社 ----（切り替える前の形に戻っている所から始める。前の試験の行は残っていてよい）
const day0 = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), ago = (d) => new Date(Date.now() - d * 864e5).toISOString(), OVER = "BALES の次回アクション（予定日を過ぎています）";
const G = {}; let gc = 100;
//   kd＝未割り振りに戻した行（3日前に外した）・MOCHICALL の担当は足立さんのまま。x＝行の中身・リードの中身・記録
const none = async (k, { d = {}, l = {}, logs = [], asgn = NONE } = {}) => {
  await row(k, { asg: asgn, prev: asgn === NONE ? { n: "", why: "clear", at: ago(3) } : null, cid: ++gc });
  await q(`UPDATE mochica_bales_rows SET data = data || $2 WHERE row_key=$1`, [k, JSON.stringify(d)]);
  G[k] = await lead(k, "adachi@x.jp", { next: l.next, why: l.why }); await q(`UPDATE mc_call_leads SET last_at=$2, sfx=$3 WHERE id=$1`, [G[k], l.last || ago(40), l.sfx || null]);
  for (const o of logs) await q(`INSERT INTO mc_call_logs (lead_id, caller, outcome, created_at) VALUES ($1,'adachi@x.jp',$2,$3)`, [G[k], o, ago(20)]);
};
const SAVE = ["k1cx", "k2over", "k3today", "k4judge", "k5sf", "k6follow", "k7doc", "k8apo", "k9next", "k10promise"];
//   手元の確かめで見つけた3つ（2026-12-25。前の規則では担当が消えて、次の補充でほかの人へ配られていた）。1つずつ：切り替えても担当が残り、取り消すと元どおり
await none("k1cx", { d: { lastLeadStageName: "03：コネクト情報獲得" } }); await none("k2over", { l: { next: ago(100), why: OVER } }); await none("k3today", { l: { last: new Date().toISOString() } });
for (const [k, n] of [["k1cx", "コネクト情報"], ["k2over", "予定日を過ぎた追いかけ"], ["k3today", "今日かけた会社"]]) await t(`G0 未割り振りに戻した行の${n}：切り替えても担当が消えない・取り消すと元どおり`, async () => {
  const a = await snap(), p = await O.ownerPreview(), r = await hush(() => O.ownerMerge({ expect: p.changes })), who = await to(G[k]), row1 = await asg(k);
  await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a, "取り消しで元に戻らない");
  assert.equal(who, "adachi@x.jp", "担当が消えた"); assert.match(row1, /足立/);
});
await t("G1 未割り振りに戻した行に担当が残る会社：守る会社は外れない・ふつうの会社は外れる・理由ごと人ごとの件数が下見に出る", async () => {
  await none("k4judge", { d: { lastLeadStageName: "04：ジャッジ" } }); await none("k5sf", { l: { sfx: { Status: "03：コネクト情報獲得" } } });
  await none("k6follow", { d: { callResult: "担当者接触：営業フォロー" } }); await none("k7doc", { logs: ["doc_send"] }); await none("k8apo", { logs: ["apo"] });
  await none("k9next", { d: { "nextActions.0.reservedAt": ago(5), "nextActions.0.isDone": "false" } }); await none("k10promise", { l: { next: ago(1), why: HUMAN } });
  await none("kx1", { l: { next: ago(5), why: "自動の掛け直し" } }); await none("kx2", { d: { lastLeadStageName: "アーカイブ（コネクト情報獲得）" } });   // ふつう＝外れてよい
  const a = await snap(), p = await O.ownerPreview(); assert.equal(await snap(), a); assert.ok(p.guard.ok, JSON.stringify(p.guard));
  const w = p.kept.noneBy["足立 瞬弥"] || p.kept.noneBy["足立"]; assert.deepEqual(w, { "コネクト情報・ジャッジ": 3, "追いかけ": 2, "今日かけた": 1, "ナーチャリング（営業フォロー・資料送付）": 2, "アポ済み": 1, "計": 9 });
  G.run = await hush(() => O.ownerMerge({ expect: p.changes }));
  for (const k of SAVE) { assert.equal(await to(G[k]), "adachi@x.jp", `${k} の担当が消えた`); assert.match(await asg(k), /足立/, k); assert.match(await own(k), /足立/, k); }
  for (const k of ["kx1", "kx2"]) { assert.equal(await to(G[k]), null, k); assert.equal(await asg(k), NONE); }
  await hush(() => O.ownerUndo({ runId: G.run.runId })); assert.equal(await snap(), a, "undo で元に戻らない");
});
await t("G2 追っている人が割り振りの人と違う：割り振りの方が新しくても、守る会社は追っている人・ふつうの会社は割り振りの人", async () => {
  for (const [k, d] of [["m1", { lastLeadStageName: "03：コネクト情報獲得" }], ["m2", {}]]) { await none(k, { d, asgn: "森康晴" }); await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, added_at) VALUES ($1,$2,'森康晴',now())`, [LK, k]); }
  //   リードの無い行は割り振りの人を守る（同じ会社の別の行が、あとから別の人に割り振られていても）
  await row("m3", { asg: "森康晴", cid: 300 }); await q(`UPDATE mochica_bales_rows SET data = data || '{"callResult":"担当者接触：アポ獲得"}' WHERE row_key='m3'`); await row("m4", { lk: SF, asg: "趙彩娟", cid: 300, ho: "趙彩娟", hoAt: ago(1) });
  const a = await snap(), p = await O.ownerPreview(); assert.ok(p.guard.ok, JSON.stringify(p.guard)); assert.equal(p.kept.move, 3, JSON.stringify(p.kept));   // m1・m3 と、前からある約束の会社 e1
  const r = await hush(() => O.ownerMerge({ expect: p.changes }));
  assert.equal(await to(G.m1), "adachi@x.jp"); assert.match(await asg("m1"), /足立/); assert.equal(await to(G.m2), "mori@x.jp"); assert.equal(await own("m3"), "森康晴"); assert.equal(await own("m4", SF), "森康晴");
  await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a);
});
await t("G3 2人が追っている会社があると止まる（何も書かない）・pick で決めたものだけ通す", async () => {
  await row("s1", { asg: "足立", cid: 301 }); await row("s2", { lk: SF, asg: "森康晴", cid: 301 }); await q(`UPDATE mochica_bales_rows SET data = data || '{"lastLeadStageName":"03：コネクト情報獲得"}' WHERE row_key IN ('s1','s2')`);
  const l1 = await lead("s1", "adachi@x.jp"), l2 = await lead("s2", "mori@x.jp", { lk: SF }); await q(`UPDATE mc_call_leads SET last_at=$2 WHERE id=$1`, [l2, ago(50)]); await q(`UPDATE mc_call_leads SET last_at=$2 WHERE id=$1`, [l1, ago(60)]);
  const a = await snap(), p = await O.ownerPreview(); assert.equal(p.guard.ok, false); assert.equal(p.guard.moved, 1); assert.deepEqual(p.split.map((s) => [s.k, s.owner, s.picked, s.who.length]), [["c301", "森康晴", false, 2]]);
  await assert.rejects(() => hush(() => O.ownerMerge({ expect: p.changes })), /止めました/); assert.equal(await snap(), a); assert.equal(M.ownerOne(), false); assert.equal((await q(`SELECT live FROM mc_owner_meta`)).rows[0].live, false);
  const bad1 = await O.ownerPreview({ pick: { c301: "岩浪大己" } }); assert.equal(bad1.guard.ok, false, "追っていない人には決められない"); assert.deepEqual(bad1.guard.pickBad, ["c301"]);
  const pick = { c301: "足立" }, v = await O.ownerPreview({ pick }); assert.ok(v.guard.ok, JSON.stringify(v.guard)); const r = await hush(() => O.ownerMerge({ expect: v.changes, pick }));
  assert.equal(await to(l2), "adachi@x.jp"); assert.match(await own("s2", SF), /足立/); await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a);
  await q(`DELETE FROM mc_call_leads WHERE id=$1`, [l2]); await set("s2", null, SF);   // このあとの試験で、2人が追っている会社が残らないように
});
await t("G4 担当のメールが分からず空になるなら止まる・守る印を読めなければ止まる", async () => {
  await row("w1", { asg: "退職 太郎", cid: 302 }); await row("w2", { cid: 302 }); await q(`UPDATE mochica_bales_rows SET data = data || '{"callResult":"担当者接触：アポ獲得"}' WHERE row_key IN ('w1','w2')`); const l = await lead("w2", "adachi@x.jp"); await q(`UPDATE mochica_bales_rows SET assign_prev=NULL WHERE row_key='w1'`);
  await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, added_at) VALUES ($1,'w1','退職 太郎',now())`, [LK]);
  const a = await snap(), p = await O.ownerPreview(); assert.equal(p.guard.lost, 1, JSON.stringify(p.guard)); await assert.rejects(() => hush(() => O.ownerMerge({ expect: p.changes })), /止めました/);
  await q(`ALTER TABLE mc_call_logs RENAME COLUMN outcome TO outcome_x`); try { await assert.rejects(() => O.ownerPreview()); await assert.rejects(() => hush(() => O.ownerMerge({ expect: p.changes }))); } finally { await q(`ALTER TABLE mc_call_logs RENAME COLUMN outcome_x TO outcome`); }
  assert.equal(await snap(), a); await q(`DELETE FROM mc_call_leads WHERE id=$1`, [l]); await q(`DELETE FROM mochica_bales_handoff WHERE row_key='w1'`);
});
await t("G5 夜の点検：切り替えたあとに人が外した会社は、守る印があっても付け直さない", async () => {
  const p = await O.ownerPreview(), r = await hush(() => O.ownerMerge({ expect: p.changes })); await set("k1cx", NONE); assert.equal(await to(G.k1cx), null);
  await hush(() => O.ownerTidy()); assert.equal(await to(G.k1cx), null); assert.equal(await own("k1cx"), ""); assert.match(await own("k4judge"), /足立/);
  await hush(() => O.ownerUndo({ runId: r.runId }));
});
await t("G6 下見の「かける」の前後：外れる分・移る分が人ごとに合う", async () => {
  const v = await hush(() => O.ownerPreview({ kake: true })); assert.ok(v.kake.length, JSON.stringify(v.kake));
  for (const x of v.kake) assert.equal(x.after, x.before - x.lost - x.out + x.in); assert.equal(v.kake.reduce((s, x) => s + x.out, 0), v.kake.reduce((s, x) => s + x.in, 0));
});
await t("H1 福井さんの決め：趙さんの8社は、ほかの人が追っていても趙さん。趙さんの印が無い同じ社名には当てない・pick が先・取り消すと元どおり", async () => {
  const CX = '{"lastLeadStageName":"03：コネクト情報獲得"}';
  //   u1＝足立さんが追っていて（MC担当・約束あり）趙さんは割り振りだけ／u2＝どちらも割り振りだけ（リード無し）／u3＝同じ社名で趙さんの印が無い
  await row("u1", { cn: "株式会社サタケ", asg: "趙", cid: 401 }); const l1 = await lead("u1", "adachi@x.jp", { cn: "株式会社サタケ", next: ago(1), why: HUMAN });
  await row("u2", { cn: "株式会社アビタシオン", asg: "森康晴", cid: 402, ho: "森康晴", hoAt: ago(1) }); await row("u2b", { cn: "（株）アビタシオン", lk: SF, asg: "趙", cid: 402 });
  await row("u3", { cn: "株式会社サタケ", asg: "森康晴", cid: 403 }); const l3 = await lead("u3", "adachi@x.jp", { cn: "株式会社サタケ" });
  await q(`UPDATE mochica_bales_rows SET data = data || $1::jsonb WHERE row_key IN ('u1','u2','u2b')`, [CX]);
  const a = await snap(), p = await O.ownerPreview(); assert.equal(await snap(), a); assert.ok(p.guard.ok, JSON.stringify(p.guard));
  const by = Object.fromEntries(p.decided.map((x) => [x.k, x])); assert.equal(by.c401.ok, true); assert.equal(by.c402.ok, true); assert.equal(by.c403.ok, false);
  assert.deepEqual(p.split.map((s) => [s.k, s.picked]), [["c402", true]]);   // 2人が追っている会社として出るが、決めた会社なので止まらない
  const alt = await O.ownerPreview({ pick: { c401: "足立" } }); assert.match(alt.decided.find((x) => x.k === "c401").to, /足立/);
  const r = await hush(() => O.ownerMerge({ expect: p.changes }));
  assert.equal(await to(l1), "cho@x.jp"); assert.match(await asg("u1"), /^趙/); assert.match(await own("u2"), /^趙/); assert.match(await asg("u2b", SF), /^趙/); assert.ok(!/趙/.test(await own("u3"))); assert.notEqual(await to(l3), "cho@x.jp");
  await set("u1", "足立"); await hush(() => O.ownerTidy()); assert.match(await own("u1"), /足立/, "切り替えたあとに人が変えたのに、決めで戻した");
  await set("u1", "趙"); await hush(() => O.ownerUndo({ runId: r.runId })); await q(`UPDATE mc_call_leads SET assigned_to='adachi@x.jp' WHERE id=$1`, [l1]); await set("u1", "趙"); assert.equal(await snap(), a);
});
await t("H2 アカウントの無い大沢さん：未割り振りに戻る（守る印があっても）・追っているほかの人がいればその人・取り消すと元どおり", async () => {
  const at = ago(1);
  await row("o1", { asg: "大沢 瑛太", cid: 411 }); await row("o2", { bo: "大沢瑛太", cid: 412 });                 // 割り振り／BALES の所有者だけ
  await row("o3", { asg: "大沢 瑛太", cid: 413, ho: "大沢 瑛太", hoAt: at }); await q(`UPDATE mochica_bales_rows SET data = data || '{"callResult":"担当者接触：アポ獲得"}' WHERE row_key='o3'`);
  await row("o4", { asg: "大沢 瑛太", cid: 414, ho: "大沢 瑛太", hoAt: at }); const l4 = await lead("o4", "adachi@x.jp");   // ほかの人の古い担当だけ
  await row("o5", { asg: "大沢 瑛太", cid: 415, ho: "大沢 瑛太", hoAt: at }); const l5 = await lead("o5", "mori@x.jp", { next: ago(1), why: HUMAN });   // 森さんが追っている
  const a = await snap(), p = await O.ownerPreview(); assert.ok(p.guard.ok, JSON.stringify(p.guard)); assert.ok(!p.noEmail["大沢 瑛太"] && !p.noEmail["大沢瑛太"]);
  assert.deepEqual(p.freed.map((x) => [x.k, x.to]).sort(), [["c411", ""], ["c412", ""], ["c413", ""], ["c414", ""]]);
  const r = await hush(() => O.ownerMerge({ expect: p.changes }));
  for (const k of ["o1", "o2", "o3", "o4"]) { assert.equal(await asg(k), NONE, k); assert.equal(await own(k), "", k); }
  assert.equal(await to(l4), null); assert.equal(await to(l5), "mori@x.jp"); assert.equal(await own("o5"), "森康晴");
  assert.equal((await O.ownerPreview()).changes, 0); await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a);
});
await t("H3 下見の会社の数：外れる・移る会社と、「かける」で動く会社の一覧が合う", async () => {
  const v = await hush(() => O.ownerPreview({ kake: true })), s = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  assert.ok(v.leadCos.lost > 0 && s(v.leadCos.lostBy) >= v.leadCos.lost && s(v.leadCos.moveBy) >= v.leadCos.moved);
  assert.equal(v.kakeMoves.filter((x) => !x.to).length, v.kake.reduce((n, x) => n + x.lost, 0)); assert.equal(v.kakeMoves.filter((x) => x.to).length, v.kake.reduce((n, x) => n + x.out, 0));
});
await t("H4 1社ずつ決めた17社：仮の規則で別の人になる形でも、全部が決めた人になり、切り替えを止めない", async () => {
  const E = { "重永 浩汰": "s@x", "足立": "a@x", "小賀坂": "k@x", "趙": "c@x", "内藤 賴郁亜": "n@x", "森康晴": "m@x" }, byE = Object.fromEntries(Object.entries(E).map(([n, e]) => [e, n]));
  const of = (n, e) => { const x = E[n] ? n : byE[e] || n || e; return x ? { name: x, email: E[x] || null } : null; };
  const want = { c20080: "重永 浩汰", c4841: "足立", c26142: "小賀坂", c2656: "趙", c4948: "重永 浩汰", c144262: "内藤 賴郁亜", c10212: "小賀坂", c3046: "内藤 賴郁亜", c15488: "森康晴", c3897: "足立", c37229: "足立", c30141: "小賀坂", c37020: "内藤 賴郁亜", c7346: "小賀坂", c7440: "小賀坂", c4441: "小賀坂", c5631: "重永 浩汰" };
  const cs = Object.entries(O.PICKED).filter(([k]) => k[0] === "c"); assert.deepEqual(Object.fromEntries(cs.map(([k, v]) => [k, v[1]])), want);
  //   番号の無い行（愛誠会の3つ目のリード）も同じ人に寄る
  const [rk0] = Object.keys(O.PICKED).filter((k) => k[0] === "r"), [rl, rk1] = rk0.slice(1).split("|"), lone = O.planOwners({ rows: [], leads: [{ id: 1, l: rl, k: rk1, c: null, company: "社会福祉法人愛誠会", e: "k@x", at: 1, cur: true }] }, of);
  assert.ok(lone.guard.ok); assert.deepEqual(lone.W.leads.map((x) => [x.id, x.n]), [[1, "s@x"]]); assert.equal(lone.owners.get(rk0).name, "重永 浩汰");
  const leads = [], keep = new Map(); let id = 0;
  for (const [k, [co, w]] of cs) { const rival = w === "趙" ? "a@x" : "c@x", third = w === "森康晴" ? "n@x" : "m@x";
    //   ほかの人の方が約束があって新しい（仮の規則ならその人）・決めた人は古い印だけ・3人目は手付かず
    for (const [e, chase, at] of [[rival, true, "2026-12-24"], [E[w], false, "2026-11-01"], [third, false, "2026-12-20"]]) { const rk = `${k}-${++id}`; leads.push({ id, l: LK, k: rk, c: k.slice(1), company: `株式会社 ${co}`, e, chase, next_at: at, last_at: at, created_at: at, cur: true, an: "x" }); if (e !== third) keep.set(`${LK}|${rk}`, ["cx"]); } }
  const p = O.planOwners({ rows: [], leads }, of, new Map(), { keep }); assert.ok(p.guard.ok, JSON.stringify(p.guard)); assert.equal(p.split.length, 17); assert.ok(p.split.every((x) => x.picked)); assert.equal(p.decided.filter((d) => d.ok && d.to === d.want).length, 17);
  for (const [k, w] of Object.entries(want)) { assert.equal(p.owners.get(k).name, w, k); const to1 = new Map(p.W.leads.map((x) => [x.id, x.n])); for (const c of leads.filter((x) => `c${x.c}` === k)) assert.equal(to1.has(c.id) ? to1.get(c.id) : c.e, E[w], `${k} のリードが決めた人に寄っていない`); }
  //   決めた人の印が1つも残っていなくても決めた人／社名が合わない・メールの分からない人なら当てずに止める
  const gone = O.planOwners({ rows: [], leads: leads.filter((x) => x.e !== E[want[`c${x.c}`]]) }, of, new Map(), { keep }); assert.ok(gone.guard.ok); for (const [k, w] of Object.entries(want)) assert.equal(gone.owners.get(k).name, w);
  const other = O.planOwners({ rows: [], leads: leads.map((x) => (x.c === "3897" ? { ...x, company: "株式会社別の会社" } : x)) }, of, new Map(), { keep }); assert.equal(other.guard.ok, false); assert.deepEqual(other.guard.pickBad, ["c3897"]);
  const noMail = O.planOwners({ rows: [], leads }, (n, e) => { const x = of(n, e); return x && x.name === "森康晴" ? { ...x, email: null } : x; }, new Map(), { keep }); assert.equal(noMail.guard.ok, false); assert.ok(noMail.guard.pickBad.includes("c15488"));
  const night = O.planOwners({ rows: [], leads }, of, new Map(), { keep, first: false }); assert.notEqual(night.owners.get("c4841").name, "足立", "夜の点検では決めを使わない");
});
await t("H5 決めた会社を本物の DB で：相手の約束・追いかけ・メモは消えず、担当だけが決めた人になる・3人目も寄る・違う番号の同じ社名は知らせる・取り消すと元どおり", async () => {
  const cn = "社会福祉法人 千葉県福祉援護会", at = ago(-30);
  await row("v1", { cn, asg: "足立", cid: 4841 }); await row("v2", { cn, lk: SF, asg: "森康晴", cid: 4841 }); await row("v3", { cn, asg: "岩浪大己", cid: 4841 }); await row("v4", { cn: "社会福祉法人千葉県福祉援護会", asg: "岩浪大己", cid: 4999 });
  await q(`UPDATE mochica_bales_rows SET data = data || $1::jsonb WHERE row_key IN ('v1','v2')`, [JSON.stringify({ lastLeadStageName: "04：ジャッジ", lastCalledComment: "年明けに改めて" })]);
  const l1 = await lead("v1", "adachi@x.jp", { cn, next: ago(-5), why: HUMAN }), l2 = await lead("v2", "mori@x.jp", { cn, lk: SF, next: at, why: HUMAN }), l3 = await lead("v3", "iwa@x.jp", { cn });
  await q(`INSERT INTO mc_call_logs (lead_id, caller, outcome) VALUES ($1,'mori@x.jp','follow')`, [l2]);
  const rest = async () => JSON.stringify([(await q(`SELECT id, next_at, next_why, last_at, last_outcome, sfx, done FROM mc_call_leads ORDER BY id`)).rows, (await q(`SELECT * FROM mc_call_logs ORDER BY id`)).rows, (await q(`SELECT list_key, row_key, data FROM mochica_bales_rows ORDER BY 1,2`)).rows]);
  const a = await snap(), b = await rest(), p = await O.ownerPreview(); assert.ok(p.guard.ok, JSON.stringify(p.guard));
  const d = p.decided.find((x) => x.k === "c4841"); assert.equal(d.ok, true); assert.match(d.to, /足立/); assert.deepEqual(d.leads.map((x) => x.id).sort((x, y) => x - y), [l1, l2, l3]); assert.deepEqual(p.twins.map((x) => [x.k, x.of]), [["c4999", "c4841"]]);
  const r = await hush(() => O.ownerMerge({ expect: p.changes })); for (const l of [l1, l2, l3]) assert.equal(await to(l), "adachi@x.jp"); for (const [k, lk] of [["v1", LK], ["v2", SF], ["v3", LK]]) { assert.match(await asg(k, lk), /足立/); assert.match(await own(k, lk), /足立/); }
  assert.equal(await rest(), b, "約束・記録・メモが変わった");
  //   書く前の控え：書いた数と同じだけあり、中身は書く前の値
  const n = Object.fromEntries((await q(`SELECT run_id, count(*)::int AS n FROM mc_owner_log WHERE run_id = ANY($1) GROUP BY 1`, [[r.runId, r.runId.replace("owner-", "before-")]])).rows.map((x) => [x.run_id.split("-")[0], x.n])); assert.equal(n.before, r.before); assert.equal(n.before, n.owner);
  assert.equal((await q(`SELECT old->>'e' AS e FROM mc_owner_log WHERE run_id=$1 AND lead_id=$2`, [r.runId.replace("owner-", "before-"), l2])).rows[0].e, "mori@x.jp");
  await hush(() => O.ownerUndo({ runId: r.runId })); assert.equal(await snap(), a); assert.equal(await rest(), b);
  //   いま開かれている会社の担当が変わるなら始めない。関係ない会社が開かれていても、古いロックでも止めない
  await q(`UPDATE mc_call_leads SET locked_by='adachi@x.jp', locked_at=now() WHERE id=$1`, [l1]); assert.equal((await O.ownerPreview()).busy.length, 0);
  await q(`UPDATE mc_call_leads SET locked_by='mori@x.jp', locked_at=now() - interval '20 minutes' WHERE id=$1`, [l2]); const v = await O.ownerPreview(); assert.deepEqual(v.busy.map((x) => [x.id, x.who]), [[l2, "森康晴"]]);
  await assert.rejects(() => hush(() => O.ownerMerge({ expect: v.changes })), /開かれている会社/); assert.equal(await snap(), a); assert.equal(M.ownerOne(), false);
  await q(`UPDATE mc_call_leads SET locked_at=now() - interval '31 minutes' WHERE id=$1`, [l2]); assert.equal((await O.ownerPreview()).busy.length, 0); await q(`UPDATE mc_call_leads SET locked_by=NULL`);
});
await t("I1 起動の順：DB の準備ができる前・設定を読めない間は待ち、読めたら「1つ」に戻る（起動のたびに前の読み方へ戻らない）", async () => {
  assert.equal(await early, false, "切り替えていないときは前の読み方"); assert.ok(earlyWaited, "DB の準備の前に、読めたことにした");
  const p = await O.ownerPreview(), r = await hush(() => O.ownerMerge({ expect: p.changes })); M.setOwnerOne(false);
  await q(`ALTER TABLE settings RENAME TO settings_x`); let done = false; const b = hush(() => O.ownerBoot({ wait: 20 })).then((v) => { done = true; return v; });
  await new Promise((x) => setTimeout(x, 300)); assert.equal(done, false); assert.equal(M.ownerOne(), false); await q(`ALTER TABLE settings_x RENAME TO settings`);
  assert.equal(await b, true); assert.equal(M.ownerOne(), true); await hush(() => O.ownerUndo({ runId: r.runId }));
});
await t("I2 同じ名前のアカウントが2つある人：切り替えたあとの点検で、もう片方のアカウントへ書き換えない", async () => {
  for (const e of ["tw1@x.jp", "tw2@x.jp"]) await q(`INSERT INTO users (email, name, pass_hash) VALUES ($1,'双子 太郎','x')`, [e]);
  await row("twin1", { cid: 501 }); await row("twin2", { cid: 502 }); const a1 = await lead("twin1", "tw1@x.jp"), a2 = await lead("twin2", "tw2@x.jp");
  const p = await O.ownerPreview(), r = await hush(() => O.ownerMerge({ expect: p.changes })); assert.equal((await O.ownerPreview()).changes, 0); await hush(() => O.ownerTidy());
  assert.equal(await to(a1), "tw1@x.jp"); assert.equal(await to(a2), "tw2@x.jp"); await hush(() => O.ownerUndo({ runId: r.runId }));
});
await t(`F 重さ：主のリスト${Number(process.env.MCOWNER_N || SCALE.leads)}行`, async () => {
  const n = Number(process.env.MCOWNER_N || SCALE.leads), ks = [], ds = []; for (let i = 0; i < n; i++) { ks.push(`p${i}`); ds.push(JSON.stringify({ companyName: `会社${i}`, [COL]: ["趙", "足立", "森康晴", "岩浪 大己", ""][i % 5] })); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT $1, k, d::jsonb, $3 FROM unnest($2::text[], $4::text[]) AS u(k, d)`, [LK, ks, RUN, ds]);
  await q(`INSERT INTO mc_company_row (row_id, company_id) SELECT id, 1000000 + id FROM mochica_bales_rows WHERE row_key LIKE 'p%'`); await q(`ANALYZE`);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。全体の時間で見る
  const big = { ms: 30000, block: 30000, runs: 1 };
  //   守る印を調べる会社（未割り振りに戻した行＋担当の残るリード）は本番で約6,000件（2026-12-25）
  const m = Math.min(6000, n); await q(`UPDATE mochica_bales_rows SET assign_name=$1 WHERE row_key = ANY($2)`, [NONE, ks.slice(-m)]);
  await q(`INSERT INTO mc_call_leads (list_id, src_key, assigned_to) SELECT 1, $1 || '|' || k, 'adachi@x.jp' FROM unnest($2::text[]) k`, [LK, ks.slice(-m)]);
  await q(`INSERT INTO mc_call_logs (lead_id, caller, outcome) SELECT id, 'adachi@x.jp', 'no_answer' FROM mc_call_leads, generate_series(1, 4)`); await q(`CREATE INDEX t_logs_lead ON mc_call_logs (lead_id)`); await q(`ANALYZE`);
  const p = await O.ownerPreview(); await perf(`下見（${n}行）`, () => O.ownerPreview(), big);
  const t0 = Date.now(); await hush(() => O.ownerMerge({ expect: p.changes })); L0(`    切り替え ${p.changes}件 ${Date.now() - t0}ms`);
  await perf("所有者の索引", () => { D.mcOwnerIndexReset(); return D.mcBalesOwnerIndex(LK, COL); }, big);
  await perf("300社をまとめて配る（トリガー込み）", () => q(`UPDATE mochica_bales_rows SET assign_name='趙' WHERE row_key = ANY($1)`, [ks.filter((_, i) => i % 5 === 1).slice(0, 300)]), big);
  await perf("担当の変わらない書き込み 3000行（トリガーは動かない）", () => q(`UPDATE mochica_bales_rows SET hot = 1 WHERE row_key = ANY($1)`, [ks.slice(0, 3000)]), big);
});
L0(`\n${ok}件 OK / ${ng}件 NG`);
process.exit(ng ? 1 : 0);
