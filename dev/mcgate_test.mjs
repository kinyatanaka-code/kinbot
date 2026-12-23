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
  installFns: "所有者を1つにするトリガー：もう決まった担当を、同じ会社のほかの行の写しにそろえるだけ（渡すのは mcGiveRows）",
  ownerWrite: "所有者を1つにする切り替え・夜の点検：いまの持ちを1人にそろえるだけ（新しく配らない）",
  ownerUndo: "所有者の統合を戻す",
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
  //   2026-12-16：候補を読み足す形（queueFill）。どのページも filt の中で queueGate を通してから出す
  assert.match(mc0, /const gb = await queueGate\(rows\.filter/);
  assert.match(mc0, /return rows\.filter\(\(r\) => !gb\.has\(r\.id\)/);
  assert.match(mc0, /cand = \(await queueFill\(cand0, more, filt/);
  assert.match(mc0, /catch \(e\) \{[^\n]*cand = await filt\(cand0\)/, "読み足せなかったときも関所を通す");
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

//   mccall.js は db.js を読むので、PGlite を立てたあとで読む
// ---------- ⑥ 「かける」を止めない（2026-12-16）：弾かれる会社が並びの上に固まっても、読み足して出す ----------
{
  const { queueFill } = await import("../server/mccall.js");
  //   1200件のうち、上の700件は関所で全部弾かれる（古い鍵の掛け直し）。後ろの500件は通る
  const all = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1, bad: i < 700 }));
  const filt = async (rs) => rs.filter((r) => !r.bad);
  const more = async (seen) => { const S = new Set(seen); return all.filter((r) => !S.has(r.id)).slice(0, 300); };
  await t("⑥ 候補の上300件が全部弾かれても、次の300件を読んで「かける」に60件以上出す", async () => {
    const r = await queueFill(all.slice(0, 300), more, filt, { want: 60, page: 300 });
    assert.ok(r.cand.length >= 60, `出せたのは ${r.cand.length}件`); assert.equal(r.pages, 3);
    assert.ok(r.cand.every((x) => !x.bad), "弾いた会社が混ざった");
    assert.equal(new Set(r.cand.map((x) => x.id)).size, r.cand.length, "同じ会社が2回出た");
  });
  await t("⑦ 重さ：古いリード2,000件を、いまの行6万件の索引でつなぎ直す相手探しが2秒以内", async () => {
    const { noneMatch } = await import("../server/mcalloccheck.js");
    const N = 60000, idx = { sid: new Map(), tel: new Map(), co: new Map() };
    const t0 = Date.now();
    for (let i = 0; i < N; i++) { idx.sid.set(`00Q${String(i).padStart(12, "0")}`, [String(i)]); idx.tel.set(`03${String(i).padStart(8, "0")}`, [String(i)]); idx.co.set(`会社${i}`, [String(i)]); }
    let hit = 0;
    for (let i = 0; i < 2000; i++) if (noneMatch({ sf_lead_id: "", phone: `03${String(i * 7).padStart(8, "0")}`, company: `会社${i}` }, idx, (v) => v).k) hit++;
    const ms = Date.now() - t0; console.log(`      つなぎ直しの相手探し ${ms}ms（${hit}件つながる）`);
    assert.equal(hit, 2000); assert.ok(ms < 2000, `${ms}ms`);
  });
  await t("⑥ 足りていれば読み足さない（重くしない）・最後まで読んでも足りなければそこで止まる・読む回数は max まで", async () => {
    const ok = all.slice(700, 1000);
    assert.equal((await queueFill(ok, more, filt)).pages, 1);
    assert.equal((await queueFill(all.slice(0, 120), more, filt)).pages, 1, "300件に満たない＝これで全部なので読み足さない");
    const allBad = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, bad: true }));
    const mb = async (seen) => { const S = new Set(seen); return allBad.filter((r) => !S.has(r.id)).slice(0, 300); };
    const r = await queueFill(allBad.slice(0, 300), mb, filt, { max: 5 });
    assert.equal(r.pages, 5); assert.equal(r.cand.length, 0); assert.equal(r.read, 1500);
  });
}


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
  await row("ok", "条件内の会社"); await row("flow", "条件外の会社"); await row("new", "判定前の会社"); await row("apo", "商談の予定がある会社", { callResult: "アポ獲得", "lastOpportunity.startedAt": new Date(Date.now() + 5 * 86400e3).toISOString() });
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
  await t("⑦ 古いリード（none）の調べ：sha1 の鍵を見分け、電話でいまの行につなぎ直せる・約束の日は守る・何も書かない", async () => {
    //   MOCHICALL の表（試験では mccall.js の準備を走らせないので、調べが読む列だけ作る）
    await P.query(`CREATE TABLE IF NOT EXISTS mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, closed BOOLEAN DEFAULT false, stock BOOLEAN DEFAULT false, product TEXT)`);
    await P.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, company TEXT, phone TEXT, sf_lead_id TEXT, next_at TIMESTAMPTZ, next_why TEXT,
      last_at TIMESTAMPTZ, last_outcome TEXT, attempts INT DEFAULT 0, done BOOLEAN DEFAULT false, dup_of INT, assigned_to TEXT, today_day TEXT, sfx JSONB, created_at TIMESTAMPTZ DEFAULT now())`);
    await P.query(`CREATE TABLE IF NOT EXISTS mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, outcome TEXT, apo_at TIMESTAMPTZ, undone BOOLEAN DEFAULT false)`);
    await P.query(`UPDATE mochica_bales_rows SET data = data || '{"companyTel1":"03-1111-2222"}'::jsonb WHERE list_key=$1 AND row_key='ok'`, [LK]);
    const lid = (await P.query(`INSERT INTO mc_call_lists (name) VALUES ('今日かけるリスト') RETURNING id`)).rows[0].id;
    const sha = "a".repeat(40);
    await P.query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at) VALUES ($1,'bales',$2,'条件内の会社','0311112222','mori@test.local', now() - interval '1 day')`, [lid, `${LK}|${sha}`]);
    await P.query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why) VALUES ($1,'bales',$2,'どこにも無い会社','0900000000','mori@test.local', now() - interval '1 hour', '記録した人が決めた時刻')`, [lid, `${LK}|${"b".repeat(40)}`]);
    await P.query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, assigned_to) VALUES ($1,'bales',$2,'条件内の会社','mori@test.local')`, [lid, `${LK}|ok`]);   // いまの行につながっている＝none ではない
    const before = (await P.query(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE assign_name IS NOT NULL`)).rows[0].n;
    const { noneAudit, noneKeyShape } = await import("../server/mcalloccheck.js");
    assert.equal(noneKeyShape(sha), "sha1"); assert.equal(noneKeyShape("6967949"), "number");
    const r = await noneAudit({ rows: true });
    assert.equal(r.sum.n, 2, JSON.stringify(r.sum));
    const a = r.rows.find((x) => x.co === "条件内の会社"), b = r.rows.find((x) => x.co === "どこにも無い会社");
    assert.equal(a.why, "初期の取り込み（中身の sha1 の鍵）"); assert.equal(a.match, "電話"); assert.equal(a.mk, "ok"); assert.equal(a.mGate, "通る");
    assert.equal(a.opt, "(c)通るが別のリードが既にある", "同じ行にはもう別のリードがある");
    assert.deepEqual(b.protect, ["約束の日"]); assert.equal(b.opt, "守る（(a)に入れない）"); assert.equal(b.match, "見つからない");
    assert.equal(r.sum.options.a.n, 1); assert.equal(r.sum.inQueue, 2);
    const tv = await noneAudit({ tsv: true, onlyQ: true });
    assert.equal(tv.total, 2); const ln = tv.tsv.split("\n").map((l) => l.split("\t"));
    assert.equal(ln.length, 2); assert.equal(ln[0].length, 13);
    assert.ok(ln.some((c) => c[2] === "どこにも無い会社" && /P/.test(c[7]) && tv.dict.opt[Number(c[3])] === "守る（(a)に入れない）"));
    assert.equal((await P.query(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE assign_name IS NOT NULL`)).rows[0].n, before, "調べで担当が変わった");
  });
  await t("⑧ 昔のアポ獲得・お断りは通し、今日以降の商談の予定がある会社だけ弾く（2026-12-23 福井さん）", async () => {
    const iso = (d) => new Date(Date.now() + d * 86400e3).toISOString();
    await row("oldapo", "昔アポで失注した会社", { callResult: "担当者接触：アポ獲得", "lastOpportunity.startedAt": iso(-90) });
    await row("noday", "昔アポで商談日の無い会社", { callResult: "担当者接触：アポ獲得", "lastOpportunity.startedAt": "" });
    await row("rej", "昔お断りの会社", { callResult: "担当者接触：お断り" });
    await row("today", "今日が商談の会社", { "lastOpportunity.startedAt": iso(0) });
    await row("future", "来週が商談の会社", { "lastOpportunity.startedAt": iso(7) });
    const ks = ["oldapo", "noday", "rej", "today", "future"];
    await P.query(`INSERT INTO mc_flow_rows (list_key, row_key, st) SELECT $1, k, 4 FROM unnest($2::text[]) AS k`, [LK, ks]);
    const g = await D.mcGateRows(ks.map((k) => ({ l: LK, k })), { log: false });
    assert.deepEqual(g.ok.map((x) => x.k).sort(), ["noday", "oldapo", "rej"]);
    assert.deepEqual(g.ng.map((x) => [x.k, x.why]).sort(), [["future", "dead"], ["today", "dead"]]);
  });
  await t("⑧ 終わりにした会社を戻す（reviveEnded）：日数がたったアポ・お断りだけ。商談の予定あり・日が浅い・番号違い・禁止・顧客・キャリミキは戻さない", async () => {
    await P.query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS bales_seen JSONB`);
    const cm = (await P.query(`INSERT INTO mc_call_lists (name, product) VALUES ('キャリミキ','careermixer') RETURNING id`)).rows[0].id;
    const add = async (co, lo, days, { src = "bales", seen = null, meet = null, list = 1 } = {}) => {
      const id = (await P.query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, last_outcome, last_at, done, bales_seen, assigned_to) VALUES ($1,$2,$3,$3,$4, now() - $5 * interval '1 day', true, $6, 'mori@test.local') RETURNING id`, [list, src, co, lo, days, seen])).rows[0].id;
      if (meet != null) await P.query(`INSERT INTO mc_call_logs (lead_id, outcome, apo_at) VALUES ($1,'apo', now() + $2 * interval '1 day')`, [id, meet]);
    };
    await add("R アポ40日", "apo", 40, { meet: -35 }); await add("R 断り95日", "reject", 95); await add("R BALES断り100日", null, 100, { seen: { kind: "final", result: "担当者接触：お断り" } });
    await add("x アポ予定あり", "apo", 40, { meet: 3 }); await add("x アポ10日", "apo", 10); await add("x 断り40日", "reject", 40); await add("x BALES断り40日", null, 40, { seen: { kind: "final", result: "お断り" } });
    await add("x 番号違い", "invalid", 200); await add("x 禁止", "ban", 200, { seen: { kind: "final", result: "お断り" } }); await add("x 窓口一本化", "single", 200);
    await add("x 顧客", "apo", 200, { src: "cust" }); await add("x キャリミキ", "reject", 200, { list: cm });
    const { reviveEnded } = await import("../server/mccall.js");
    assert.equal(await reviveEnded(), 3);
    const got = (await P.query(`SELECT company, assigned_to FROM mc_call_leads WHERE NOT done AND (company LIKE 'R %' OR company LIKE 'x %') ORDER BY company`)).rows;
    assert.ok(got.length === 3 && got.every((x) => x.company.startsWith("R ") && x.assigned_to === "mori@test.local"), JSON.stringify(got));
    assert.equal(await reviveEnded(), 0, "2回目は何もしない");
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
