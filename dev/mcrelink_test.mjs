// 古いリードのつなぎ直し（server/mcrelink.js）と、取り込んだリストへの行の追加（mcBalesAppendRows）の試験（2026-12-22 福井さん「つながりも直して」「これらの企業も追加」）
//   ① 決まり（DB なし）：SF のリード ID か「電話＋会社名」で1行に決まるときだけつなぐ。会社名だけ・複数・別の会社・もうリードがある行にはつながない
//   ② DB（PGlite）：下見は何も書かない・件数が違えば動かない・変わるのは src_key だけ・undo で元に戻る
//   ③ DB（PGlite）：リストへ足すと、前からある行・ほかの回を触らずに、いまの回の行として増える
//   ④ 重さ：本番の量（古いリード3万・いまの行6万）
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcrelink_test.mjs（無ければ②③を飛ばす。ポートは 18493）
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.stack?.split("\n").slice(0, 4).join("\n      ")); } };
const pgDir = process.env.MCCALL_TEST_PGLITE || "";
let pdb = null, pgs = null;
if (pgDir) {
  const req = createRequire(path.join(pgDir, "package.json"));
  const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
  const { PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href);
  pdb = await PGlite.create(); pgs = new PGLiteSocketServer({ db: pdb, port: 18493, host: "127.0.0.1", maxConnections: 20 }); await pgs.start();
  process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:18493/postgres?sslmode=disable";
}
const D = await import("../server/db.js"), M = await import("../server/mcrelink.js");
const { companyKeyOf } = await import("../server/mcmodel_company.js");
const ck = (v) => companyKeyOf(v || ""), sid = (n) => `00Q${String(n).padStart(12, "0")}`;
const main = [
  { k: "1", sid: sid(1), t1: "03-1111-1111", t2: "", co: "株式会社あおぞら" },
  { k: "2", sid: "", t1: "03-2222-2222", t2: "", co: "みどり工業株式会社" },
  { k: "3", sid: "", t1: "03-3333-3333", t2: "", co: "甲社" }, { k: "4", sid: "", t1: "03-3333-3333", t2: "", co: "乙社" },
  { k: "5", sid: sid(5), t1: "03-5555-5555", t2: "", co: "もうある商事" },
  { k: "6", sid: sid(6), t1: "03-6666-6666", t2: "", co: "まったく別の会社" },
];
const L = (id, o) => ({ id, src_key: `OLD|${String(id).padStart(40, "a")}`, company: "", phone: "", sf_lead_id: "", last_at: null, ...o });
const leads = [
  L(1, { company: "あおぞら", phone: "0399999999", sf_lead_id: sid(1) + "AAA", last_at: "2026-11-01" }),
  L(2, { company: "あおぞら", phone: "0311111111", sf_lead_id: sid(1), last_at: "2026-12-01" }),   // 同じ行に2件：最後にかけたほう
  L(3, { company: "みどり工業", phone: "03-2222-2222" }),
  L(4, { company: "名前だけ違う", phone: "0322222222" }),
  L(5, { company: "甲社", phone: "0333333333" }),                     // 電話が2行に当たる
  L(6, { company: "もうある商事", phone: "0355555555", sf_lead_id: sid(5) }),
  L(7, { company: "ID の付き間違い", phone: "0377777777", sf_lead_id: sid(6) }),
  L(8, { company: "みどり工業", phone: "" }),                         // 会社名だけ
];
await t("① つなぐ相手の決まり", async () => {
  const r = await M.relinkPlan(leads, main, new Set(["5"]), ck);
  assert.deepEqual(r.items.map((x) => [x.id, x.k, x.how]).sort((a, b) => a[0] - b[0]), [[2, "1", "SFのリードID"], [3, "2", "電話"]]);
  assert.deepEqual(r.skip, { "同じ行に当たる古いリードがほかにもある": 1, "電話は同じだが会社名が違う": 1, "電話が複数": 1, "相手の行にもうリードがある": 1, "SF のリード ID は同じだが会社名も電話も違う": 1, "見つからない": 1 });
});
if (!pdb) console.log("SKIP ②③（MCCALL_TEST_PGLITE が無い）");
else {
  const quiet = console.log; console.log = () => {}; await D.initDb(); console.log = quiet;
  await D.mcBalesMainKey(); await D.ensureMcFlowRows();
  const P = D.dbPool(), RUN = new Date("2026-12-22T00:00:00Z"), OLD = new Date("2026-11-01T00:00:00Z"), LK = "MAINKEY", CSV = "csv:" + "c".repeat(64);
  //   MOCHICALL の表（mccall.js の準備は走らせないので、つなぎ直しが読む列だけ作る。UNIQUE は本番と同じ）
  await P.query(`CREATE TABLE IF NOT EXISTS mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, closed BOOLEAN DEFAULT false, stock BOOLEAN DEFAULT false, product TEXT)`);
  await P.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, company TEXT, phone TEXT, sf_lead_id TEXT, next_at TIMESTAMPTZ, last_at TIMESTAMPTZ,
    done BOOLEAN DEFAULT false, dup_of INT, assigned_to TEXT, memo TEXT, UNIQUE (list_id, src, src_key))`);
  const one = async (q, v = []) => (await P.query(q, v)).rows;
  await P.query(`INSERT INTO mochica_bales_lists (list_key,name,src,status,run_at,count) VALUES ($1,'主','bales','done',$3,6),($2,'取り込み','csv','done',$4,2)`, [LK, CSV, RUN, OLD]);
  for (const r of main) await P.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data,run_at,sf) VALUES ($1,$2,$3,$4,$5)`, [LK, r.k, JSON.stringify({ companyName: r.co, companyTel1: r.t1 }), RUN, JSON.stringify({ lead: { id: r.sid } })]);
  const lid = (await one(`INSERT INTO mc_call_lists (name) VALUES ('試験') RETURNING id`))[0].id;
  const sha = (n) => String(n).padStart(40, "a");
  for (const l of leads) await P.query(`INSERT INTO mc_call_leads (id,list_id,src,src_key,company,phone,sf_lead_id,last_at,assigned_to,memo) VALUES ($1,$2,'bales',$3,$4,$5,$6,$7,'a@test.local','メモ')`, [l.id, lid, `${LK}|${sha(l.id)}`, l.company, l.phone, l.sf_lead_id, l.last_at]);
  await P.query(`INSERT INTO mc_call_leads (id,list_id,src,src_key,company) VALUES (100,$1,'bales',$2,'もうある商事')`, [lid, `${LK}|5`]);
  const snap = () => one(`SELECT id, src_key, company, phone, assigned_to, next_at, last_at, memo, list_id FROM mc_call_leads ORDER BY id`);
  const before = await snap(); let run = "";
  await t("② 下見は何も書かない・件数が違えば動かない", async () => {
    const r = await M.relinkRun({}); assert.ok(r.preview, JSON.stringify(r)); assert.equal(r.n, 2); assert.equal(r.old, 8); assert.equal(r.gatePass + Object.values(r.gateDrop).reduce((a, b) => a + b, 0), 2);
    const x = await M.relinkRun({ confirm: true, expect: 3 }); assert.match(x.error, /下見の件数と違います/);
    assert.deepEqual(await snap(), before);
  });
  await t("② 実行：変わるのは src_key だけ・2回目は0件", async () => {
    const r = await M.relinkRun({ confirm: true, expect: 2, by: "試験" }); assert.equal(r.done, 2); run = r.runId;
    const now = await snap(), ch = now.filter((x, i) => x.src_key !== before[i].src_key);
    assert.deepEqual(ch.map((x) => [x.id, x.src_key]), [[2, `${LK}|1`], [3, `${LK}|2`]]);
    assert.deepEqual(now.map((x) => ({ ...x, src_key: 0 })), before.map((x) => ({ ...x, src_key: 0 })));
    assert.equal((await M.relinkRun({})).n, 0);
  });
  await t("② undo：下見は書かない・confirm で元の鍵に戻る・2回目は0件", async () => {
    assert.equal((await M.relinkUndo({ runId: run })).n, 2);
    assert.equal((await M.relinkUndo({ runId: run, confirm: true })).undone, 2);
    assert.deepEqual(await snap(), before);
    assert.equal((await M.relinkUndo({ runId: run, confirm: true })).undone, 0);
  });
  await t("③ 行を足す：続きの番号・いまの回・件数が合う・前の行はそのまま", async () => {
    for (const k of ["1", "2"]) await P.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data,run_at) VALUES ($1,$2,$3,$4)`, [CSV, k, JSON.stringify({ companyName: "前" + k }), OLD]);
    assert.equal(await D.mcBalesAppendRows(CSV, [{ companyName: "水戸" }, { companyName: "安藤" }]), 4);
    const r = await one(`SELECT row_key, data->>'companyName' AS co, run_at FROM mochica_bales_rows WHERE list_key=$1 ORDER BY row_key`, [CSV]);
    assert.deepEqual(r.map((x) => [x.row_key, x.co]), [["1", "前1"], ["2", "前2"], ["3", "水戸"], ["4", "安藤"]]);
    assert.ok(r.every((x) => +x.run_at === +OLD)); assert.equal((await one(`SELECT count FROM mochica_bales_lists WHERE list_key=$1`, [CSV]))[0].count, 4);
    await assert.rejects(() => D.mcBalesAppendRows("csv:none", [{}]), /見つかりません/);
  });
}
await t("④ 重さ：古いリード3万・いまの行6万の相手探し", async () => {
  const m = rowsOf(60000, (i) => ({ k: String(i), sid: sid(i), t1: "03" + String(10000000 + i), t2: "", co: `株式会社サンプル${i}` }));
  const l = rowsOf(30000, (i) => L(i + 1, { company: `サンプル${i * 2}`, phone: "03" + String(10000000 + i * 2), sf_lead_id: i % 2 ? sid(i * 2) : "" }));
  const r = await perf("relinkPlan 3万×6万", () => M.relinkPlan(l, m, new Set(), ck), { ms: 6000, block: 100 });
  assert.equal((r.items || r.out?.items).length, 30000);
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
