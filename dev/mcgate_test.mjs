// 関所（2026-12-15 福井さん「条件に合わない会社が割り振られる。絶対に混ざらない仕組みを。手動追加もあらゆる例外なく、絞り込みの時点と各メンバーの受け口の時点で」）を確かめる。
//   確かめること：
//     ① コード検査：今日の分（mochica_bales_today）を書くのは mcTodaySave だけ、担当を渡すのは mcGiveRows だけ。
//        ほかに書いている所は「外す・前の担当へ戻す」だけで、決まりの一覧（下の ALLOW）に理由つきで載っているものに限る。
//        新しく直接書く所を足すと、この試験が落ちる（抜け道を作らないため）
//     ② 受け口：「かける」の次の1件（queueGate）・リードへ移す（syncToday）・かけるリストに追加（mcBalesHandoff）が関所を通る
//     ③ 判定（mcGateWhy）と、絞り込みの式（flowInSql：判定の無い行も通さない／MC_GATE_OFF で前の式）
//     ④ DB（PGlite）：条件外・判定前・アポ獲得の会社は渡さない・今日の分に入れない・弾いた記録が残る（PGlite が無ければ飛ばす）
//     ⑤ 重さ：本番の量（3万件）を1回で判定しても重くない
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcgate_test.mjs（ポートは 18471。MCGATE_PG_PORT で変えられる）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flowInSql, setFlowJudged, gateStrict, GATE_WHY } from "../server/mccallable.js";
import { SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..");
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

// ---------- ① コード検査 ----------
//   書いてよい所（関数の名前か、API の道）と、その理由。ここに無い所で書いていたら落ちる
const ALLOW_TODAY = {
  mcTodaySave: "今日の分を書く1つの関数（関所を通す）",
  "/api/mccall/flow/assign/undo": "割り振りの取り消し：今日の分から外すだけ",
};
const ALLOW_GIVE = {
  mcGiveRows: "担当を渡す1つの関数（関所を通す）",
  mcHoldRelease: "外す（未割り振りへ・元の担当を控える）",
  mcBalesClearMember: "外す・外したのを戻す",
  mcHoldCapUndo: "前の担当へ戻す",
  mcBalesSeizeUndo: "没収・関所で外した会社を前の担当へ戻す",
  mcFairRecall: "毎朝、手付かずを未割り振りへ戻す",
  mcTodayHold: "所有者がほかの人の会社を外す（渡すのは mcGiveRows）",
  mcFairRepair1210: "12/10 の配りすぎを戻す",
  mcBalesAssignSet: "名前が空の行の担当を外すだけ（渡すのは mcGiveRows）",
  mcBalesHandoffRemove: "かけるリストから外す",
  mcBalesUnassignPastlost: "過去失注を未割り振りへ・戻す",
  restoreConnect: "はがされたコネクト情報の会社を元の担当へ戻す（12/8 の決め）",
  applyRun: "一括の直しで担当を外す（未割り振りへ。渡すのは mcBalesHandoff）",
  undoRun: "一括の直しを戻す",
  "/api/mccall/flow/assign/undo": "割り振りを取り消して前の担当へ戻す",
  roleDealRun: "役割の配り直しで未割り振りへ外す（渡すのは mcBalesHandoff）",
  roleDealUndo: "役割の配り直しを戻す",
};
const SRC = fs.readdirSync(path.join(ROOT, "server")).filter((f) => f.endsWith(".js")).map((f) => ({ f, s: fs.readFileSync(path.join(ROOT, "server", f), "utf8") }));
//   書いている所を含む関数・API の道（いちばん近い前の宣言）
const ownerAt = (s, idx) => {
  const head = s.slice(0, idx), lines = head.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    let m = l.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/); if (m) return m[1];
    m = l.match(/app\.(?:get|post|put|delete|patch)\(\s*"([^"]+)"/); if (m) return m[1];
  }
  return "(ファイルの先頭)";
};
const hits = (re, pick = () => true) => {
  const out = [];
  for (const { f, s } of SRC) for (const m of s.matchAll(re)) { if (pick(s, m.index)) out.push({ f, at: ownerAt(s, m.index), line: s.slice(0, m.index).split("\n").length }); }
  return out;
};
await t("① 今日の分（mochica_bales_today）を書くのは mcTodaySave と決まりの一覧の所だけ", () => {
  const h = hits(/(?:INSERT\s+INTO|UPDATE)\s+mochica_bales_today\b/g);
  const bad = h.filter((x) => !ALLOW_TODAY[x.at]);
  assert.equal(bad.length, 0, `関所を通らずに今日の分を書いている所：${bad.map((x) => `${x.f}:${x.line}（${x.at}）`).join("・")}`);
  assert.ok(h.some((x) => x.at === "mcTodaySave"), "mcTodaySave が見つからない");
});
await t("① 担当を書く（UPDATE mochica_bales_rows … assign_name/assign_email =）のは mcGiveRows と決まりの一覧の所だけ", () => {
  const h = hits(/UPDATE\s+mochica_bales_rows\b/g, (s, i) => { const seg = s.slice(i, i + 600); const w = seg.search(/\bWHERE\b|\bRETURNING\b/); return /assign_(?:name|email)\s*=/.test(w > 0 ? seg.slice(0, w) : seg); });
  const bad = h.filter((x) => !ALLOW_GIVE[x.at]);
  assert.equal(bad.length, 0, `関所を通らずに担当を書いている所：${bad.map((x) => `${x.f}:${x.line}（${x.at}）`).join("・")}`);
  assert.ok(h.some((x) => x.at === "mcGiveRows"), "mcGiveRows が見つからない");
});
const db0 = SRC.find((x) => x.f === "db.js").s, mc0 = SRC.find((x) => x.f === "mccall.js").s;
const body = (s, name) => { const i = s.search(new RegExp(`function ${name}\\(`)); assert.ok(i >= 0, `${name} が無い`); return s.slice(i, i + 6000); };
await t("① 渡す関数・今日の分を書く関数は、書く前に必ず mcGateRows を通す", () => {
  const g = body(db0, "mcGiveRows"); assert.ok(g.indexOf("mcGateRows(") > 0 && g.indexOf("mcGateRows(") < g.indexOf("UPDATE mochica_bales_rows"));
  const s = body(db0, "mcTodaySave"); assert.ok(s.indexOf("mcGateRows(") > 0 && s.indexOf("mcGateRows(") < s.indexOf("INSERT INTO mochica_bales_today"));
});
await t("② かけるリストに追加（mcBalesHandoff）は mcGiveRows で渡し、弾いた会社を refused で返す", () => {
  const h = body(db0, "mcBalesHandoff");
  assert.match(h, /mcGiveRows\(/); assert.match(h, /refused/);
  assert.doesNotMatch(h.slice(0, h.indexOf("mcGiveRows(")), /INSERT INTO mochica_bales_handoff/, "関所の前に追加の印を付けている");
});
await t("② 「かける」の次の1件・リードへ移す（syncToday）が関所を通る", () => {
  assert.match(mc0, /const gateBad = await queueGate\(/);
  assert.match(mc0, /const cand = cand0\.filter\(\(r\) => !gateBad\.has\(r\.id\)/);
  const sy = body(mc0, "syncToday"); assert.match(sy, /mcGateRows\(pairs0/);
});
await t("② 渡す道はどれも mcBalesHandoff（関所）を通る：流れの配る・グループ・役割・付け替え申請・一括の直し・リードを作る", () => {
  for (const [f, st] of [["mcflow.js", "flow-assign"], ["mcflow.js", "group-push"], ["mcroledeal.js", "role-deal"], ["mctransfer.js", "move"], ["mcbulkfix.js", "bulkfix"], ["mcleadnew.js", "lead-new"]])
    assert.match(SRC.find((x) => x.f === f).s, new RegExp(`mcBalesHandoff\\([^\\n]*stage: "${st}"`), `${f} の ${st}`);
});

// ---------- ④⑤ DB（PGlite） ----------
const pgDir = process.env.MCCALL_TEST_PGLITE || "";
let PGlite, PGLiteSocketServer;
if (pgDir) try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch (e) { console.log("PGlite を読めませんでした（④⑤を飛ばします）", e.message); }
let pdb = null, pgs = null;
if (PGlite) {
  const PG_PORT = Number(process.env.MCGATE_PG_PORT || 18471);
  pdb = await PGlite.create();
  pgs = new PGLiteSocketServer({ db: pdb, port: PG_PORT, host: "127.0.0.1", maxConnections: 20 });
  await pgs.start();
  process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
}
//   db.js は読み込んだときに DATABASE_URL を読むので、PGlite を立ててから読み込む
const D0 = await import("../server/db.js");

// ---------- ③ 判定と絞り込みの式 ----------
const { mcGateWhy } = D0;
await t("③ 判定：行が無い→none・見えない→hidden・判定前→unjudged・条件外→flow・アポ等→dead・ほかは通す", () => {
  const ok1 = { has: true, vis: true, st: 5, cc: true };
  assert.equal(mcGateWhy(null, true), "none");
  assert.equal(mcGateWhy({ ...ok1, vis: false }, true), "hidden");
  assert.equal(mcGateWhy({ ...ok1, st: null, cc: false }, true), "unjudged");
  assert.equal(mcGateWhy({ ...ok1, st: 2 }, true), "flow");
  assert.equal(mcGateWhy({ ...ok1, cc: false }, true), "dead");
  assert.equal(mcGateWhy(ok1, true), "");
  //   流れを一度も数えていない DB（strict が偽）は、判定前の行を判定の無いまま通す（前の動き。全部止めないため）
  assert.equal(mcGateWhy({ ...ok1, st: null }, false), "");
  for (const k of ["none", "hidden", "unjudged", "flow", "dead", "nolink"]) assert.ok(GATE_WHY[k], k);
});
await t("③ 絞り込みの式：流れを数えた DB では判定の無い行を通さない（EXISTS st>=4）・MC_GATE_OFF=1 で前の式", () => {
  setFlowJudged(false); assert.match(flowInSql("r.", 4), /^NOT EXISTS .* fx\.st < 4\)$/);
  setFlowJudged(true); assert.ok(gateStrict()); assert.match(flowInSql("r.", 4), /^EXISTS .* fx\.st >= 4\)$/);
  process.env.MC_GATE_OFF = "1"; assert.match(flowInSql("r.", 4), /^NOT EXISTS/); delete process.env.MC_GATE_OFF;
  setFlowJudged(false);
});

if (!PGlite) console.log("SKIP ④⑤（MCCALL_TEST_PGLITE が無い）");
else {
  const D = D0;
  const quiet = console.log; console.log = () => {}; await D.initDb(); console.log = quiet;
  const P = D.dbPool();
  //   取り込みを1つ作る（主のリスト）。行：ok（条件内）・flow（条件外）・new（判定前）・apo（アポ獲得）
  const LK = "bales:test", RUN = new Date().toISOString();
  await D.mcBalesHandoffList().catch(() => {});   // 表を作らせる（ensureMcBales）
  await D.ensureMcFlowRows();
  await P.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, cols) VALUES ($1,'試験','bales','done',$2,'[{"key":"companyName"},{"key":"operatorName"}]')`, [LK, RUN]);
  const row = (k, co, extra = {}) => P.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3,$4)`, [LK, k, JSON.stringify({ companyName: co, lastLeadStageName: "未着手", ...extra }), RUN]);
  await row("ok", "条件内の会社"); await row("flow", "条件外の会社"); await row("new", "判定前の会社"); await row("apo", "アポの会社", { callResult: "アポ獲得" });
  await P.query(`INSERT INTO mc_flow_rows (list_key, row_key, st, drop) VALUES ($1,'ok',5,NULL),($1,'flow',2,'従業員100名以上の証拠が無い'),($1,'apo',5,NULL)`, [LK]);
  await P.query(`INSERT INTO mc_flow_meta (id, made_at, n, ms, v) VALUES (1, now(), 4, 1, $1) ON CONFLICT (id) DO UPDATE SET made_at = now()`, [D.FLOW_V]);
  setFlowJudged(true);
  const pairs = ["ok", "flow", "new", "apo", "nai"].map((k) => ({ l: LK, k }));
  await t("④ mcGateRows：条件内だけ通し、ほかは理由つきで弾く", async () => {
    const g = await D.mcGateRows(pairs, { stage: "test", log: false });
    assert.deepEqual(g.ok.map((x) => x.k), ["ok"]);
    const w = Object.fromEntries(g.ng.map((x) => [x.k, x.why]));
    assert.deepEqual(w, { flow: "flow", new: "unjudged", apo: "dead", nai: "none" });
    assert.equal(g.ng.find((x) => x.k === "flow").drop, "従業員100名以上の証拠が無い");
  });
  await t("④ かけるリストに追加（手で）：条件内の1社だけ担当になり、3社は refused で返る・記録が残る", async () => {
    const r = await D.mcBalesHandoff(pairs.slice(0, 4), "森康晴", { email: "mori@test.local", by: "試験" });
    assert.equal(r.n, 1); assert.equal(r.refused.length, 3);
    const a = (await P.query(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 ORDER BY row_key`, [LK])).rows;
    assert.deepEqual(a.filter((x) => x.assign_name).map((x) => x.row_key), ["ok"]);
    const h = (await P.query(`SELECT row_key FROM mochica_bales_handoff`)).rows.map((x) => x.row_key);
    assert.deepEqual(h, ["ok"], "追加の印も条件内だけ");
    const lg = (await P.query(`SELECT why, count(*)::int AS n FROM mc_gate_log WHERE stage='handoff' GROUP BY 1 ORDER BY 1`)).rows;
    assert.deepEqual(lg.map((x) => x.why), ["dead", "flow", "unjudged"]);
  });
  await t("④ 表で担当（assign-plan の中身）：条件外には書かず、弾いた会社を返す", async () => {
    await P.query(`UPDATE mochica_bales_rows SET assign_name=NULL, assign_email=NULL`);
    const n = await D.mcBalesAssignSet(LK, ["ok", "flow", "new"].map((k) => ({ k, email: "naito@test.local", name: "内藤" })));
    assert.equal(n, 1); assert.equal(D.mcBalesAssignSetLast().refused.length, 2);
  });
  await t("④ 今日の分の保存（mcTodaySave）：条件外を入れない・今日かけた会社（keep）は残す", async () => {
    const day = "2026-12-15";
    if (process.env.GDBG) { const g0 = await D.mcGateRows(["ok", "flow", "new"].map((k) => ({ l: LK, k })), { log: false }); console.error("DBG", JSON.stringify(g0)); }
    const r = await D.mcTodaySave({ listKey: LK, ownerKey: "operatorName|森康晴", day, keys: ["ok", "flow", "new", "apo"], ext: [], info: { order: ["ok", "flow", "new", "apo"] }, upsert: true, member: "森康晴", keep: new Set([`${LK}\tapo`]) });
    assert.deepEqual(r.keys, ["ok", "apo"]); assert.equal(r.out, 2); assert.deepEqual(r.info.order, ["ok", "apo"]);
    const sv = (await P.query(`SELECT keys FROM mochica_bales_today WHERE list_key=$1 AND day=$2`, [LK, day])).rows[0];
    assert.deepEqual(sv.keys, ["ok", "apo"]);
  });
  await t("④ MC_GATE_OFF=1 なら前の動き（判定前の行も渡す）", async () => {
    process.env.MC_GATE_OFF = "1";
    try { const g = await D.mcGateRows([{ l: LK, k: "new" }], { log: false }); assert.equal(g.ok.length, 1); } finally { delete process.env.MC_GATE_OFF; }
  });
  await t("⑤ 重さ：3万件を1回で判定して 8秒以内（PGlite。本番の PostgreSQL はもっと速い）", async () => {
    const N = 30000, ks = Array.from({ length: N }, (_, i) => `p${i}`);
    await P.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT $1, k, '{"companyName":"会社","lastLeadStageName":"未着手"}'::jsonb, $2 FROM unnest($3::text[]) AS k`, [LK, RUN, ks]);
    await P.query(`INSERT INTO mc_flow_rows (list_key, row_key, st) SELECT $1, k, CASE WHEN right(k,1) IN ('0','5') THEN 2 ELSE 5 END FROM unnest($2::text[]) AS k`, [LK, ks]);
    const t0 = Date.now(); const g = await D.mcGateRows(ks.map((k) => ({ l: LK, k })), { log: false }); const ms = Date.now() - t0;
    console.log(`      3万件の判定 ${ms}ms（通した ${g.ok.length}・弾いた ${g.ng.length}）`);
    assert.equal(g.ng.length, N / 5); assert.ok(ms < 8000, `${ms}ms`);
  });
  await D.dbPool().end().catch(() => {}); await pgs.stop().catch(() => {}); await pdb.close().catch(() => {});
}
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
