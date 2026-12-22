// BALES の所有者を kinbot の担当へ書き写して、BALES の所有者を見なくする試験（2026-12-22 福井さん「BALES 所有者の表記を一切しない。表示されるのは常に今の所有者情報のみ」）
//
// 何を確かめるか（server/mcownnb.js・server/db.js の本物の関数・DB は PGlite）：
//   1. 下見は何も書かない。書き写す行（BALES の所有者だけの行）・控えを直す行を数える
//   2. expect が下見と合わないと書かない
//   3. 書き写すと、BALES の所有者だけの行は kinbot の割り振りになり、だれの持ちも変わらない（「かける」の見分け・名前の一覧が同じ）
//      手で割り振った行はそのまま。未割り振りに戻した行の控えに名前が入る
//   4. スイッチが入ったあとは、主のリストの BALES の所有者を読まない（新しく入った BALES の所有者だけの行は担当なし）。
//      ほかのリストの所有者の列は今までどおり読む。表の行に印（__nb）・MOCHICALL の担当（__mc）が付く
//   5. 取り消すと元どおり（書いたあとで人が変えた行は戻さない）
//   6. 重さ：主のリスト3万行で下見・書き写し
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcownnb_test.mjs
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PG_PORT = Number(process.env.MCOWNNB_PG_PORT || 18493);
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^BALES|^GOOGLE|^GEMINI|^MCCALL_|^MC_OWN/i.test(k)) delete process.env[k];
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const pdb = await PGlite.create();
const pgs = new PGLiteSocketServer({ db: pdb, port: PG_PORT, host: "127.0.0.1", maxConnections: 20 });
await pgs.start();
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;

const quiet = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
const D = await import("../server/db.js");
const N = await import("../server/mcownnb.js");
const O = await import("../server/mcmodel_owner.js");
await D.initDb().catch(() => {});
const LK = "bales:すべてのリード", COL = "operatorName", SFK = "sf:テストのリスト";
await D.mcBalesMainKey();   // 表を作る（ensureMcBales）
console.log = quiet; console.warn = warn;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

const RUN = new Date().toISOString();
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1, 'すべてのリード', 'bales', 'done', $2, $3)`,
  [LK, JSON.stringify([{ key: "companyName" }, { key: COL }]), RUN]);
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1, 'テストのリスト', 'sf', 'done', $2, $3)`,
  [SFK, JSON.stringify([{ key: "companyName" }, { key: COL }]), RUN]);
const row = (k, owner, cn, extra = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name, assign_prev) VALUES ($1, $2, $3, $4, $5, $6)`,
  [extra.lk || LK, k, JSON.stringify({ companyName: cn, [COL]: owner, lastLeadStageName: extra.stage || "コネクト情報" }), RUN, extra.asg || null, extra.prev ? JSON.stringify(extra.prev) : null]);
await row("a1", "趙", "趙商事株式会社");                                                  // BALES の所有者だけ → 書き写す
await row("a2", "足立", "手渡し株式会社", { asg: "森康晴" });                              // 手で森さんに割り振った → そのまま
await row("a3", "岩浪 大己", "外した株式会社", { asg: D.BALES_NONE, prev: { n: "", why: "clear", m: "岩浪 大己" } });   // 未割り振りに戻した → 控えに名前
await row("a4", "", "だれのでもない株式会社");                                            // 所有者なし → 何もしない
await row("s1", "SF太郎", "SFの会社株式会社", { lk: SFK });                                 // ほかのリスト → 何もしない・読み続ける

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log(`OK  ${name}`); } catch (e) { ng++; console.log(`NG  ${name}\n    ${e.stack.split("\n").slice(0, 3).join("\n    ")}`); } };
const other = async (me, k, cn) => { D.mcOwnerIndexReset(); return D.mcOwnedByOther(await D.mcBalesOwnerIndex(LK, COL), me, { src: "bales", src_key: `${LK}|${k}`, company: cn }); };
const asg = async (k) => (await q(`SELECT assign_name, assign_prev FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [LK, k])).rows[0];
const vals = async (lk) => (await D.mcBalesValues(lk, COL)).map((x) => `${x.v}:${x.n}`).sort();

const before = { vals: await vals(LK), a1: await other("足立 瞬弥", "a1", "趙商事株式会社"), a1me: await other("趙", "a1", "趙商事株式会社") };
let pv;
await t("1 下見は何も書かず、書き写す行と控えを直す行を数える", async () => {
  pv = await N.ownNbPreview();
  assert.equal(pv.copy, 1); assert.equal(pv.prev, 1); assert.equal(pv.connect, 1); assert.equal(pv.on, false);
  assert.deepEqual(pv.by.map((x) => x.who), ["趙"]);
  assert.equal((await asg("a1")).assign_name, null);
});
await t("2 expect が下見と合わないと書かない", async () => {
  await assert.rejects(() => N.ownNbRun({ expect: 99 }), /下見の件数/);
  await assert.rejects(() => N.ownNbRun({}), /下見の件数/);
  assert.equal((await asg("a1")).assign_name, null);
});
let run;
await t("3 書き写すと kinbot の担当になり、だれの持ちも変わらない", async () => {
  console.log = () => {}; run = await N.ownNbRun({ expect: pv.copy, by: "test" }); console.log = quiet;
  assert.equal(run.copied, 1); assert.equal(run.fixed, 1); assert.equal(run.on, true); assert.equal(O.ownNoBales(), true);
  assert.equal((await asg("a1")).assign_name, "趙");
  assert.equal((await asg("a2")).assign_name, "森康晴");
  assert.equal((await asg("a3")).assign_prev.n, "岩浪 大己");
  assert.equal((await asg("a4")).assign_name, null);
  assert.equal(await other("足立 瞬弥", "a1", "趙商事株式会社"), before.a1, "ほかの人から見た持ちが変わった");
  assert.equal(await other("趙", "a1", "趙商事株式会社"), before.a1me, "本人から見た持ちが変わった");
  assert.deepEqual(await vals(LK), before.vals, "所有者の名前の一覧（メンバー別の数）が変わった");
});
await t("4 スイッチの後は主のリストの BALES の所有者を読まない・ほかのリストは読む・表に印", async () => {
  await row("a5", "福井", "あとから株式会社");   // 書き写したあとに入った BALES の所有者だけの行
  assert.equal(await other("足立 瞬弥", "a5", "あとから株式会社"), false, "BALES の所有者でほかの人の会社になった");
  assert.ok(!(await vals(LK)).some((x) => x.startsWith("福井:")), "名前の一覧に BALES の所有者が出た");
  assert.deepEqual(await vals(SFK), ["SF太郎:1"], "ほかのリストの所有者の列が読めなくなった");
  //   MOCHICALL の担当（assigned_to）があれば、それを今の担当として表に出す（探してかけると同じ順）
  await q(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, src TEXT, src_key TEXT, dup_of INTEGER, assigned_to TEXT)`).catch(() => {});
  await q(`INSERT INTO mc_call_leads (src, src_key, assigned_to) VALUES ('bales', $1, 'mori@example.com')`, [`${LK}|a2`]);
  const r = await D.mcBalesRows(LK, { limit: 50 });
  assert.equal(r.rows.find((x) => x.__k === "a2").__mc, "mori@example.com");
  const a5 = r.rows.find((x) => x.__k === "a5"); assert.equal(a5.__nb, 1); assert.equal(a5.__as || "", "");
  const s = await D.mcBalesRows(SFK, { limit: 50 }); assert.equal(s.rows[0].__nb, undefined);
  //   起動し直してもスイッチは入ったまま（設定に残る）
  O.setOwnNoBales(false); await N.loadOwnNoBales(); assert.equal(O.ownNoBales(), true);
});
await t("5 取り消すと元どおり（あとで人が変えた行は戻さない）", async () => {
  await row("a6", "重永 浩汰", "変えた株式会社");
  console.log = () => {}; const r2 = await N.ownNbRun({ expect: (await N.ownNbPreview()).copy, by: "test" }); console.log = quiet;   // a5・a6 を書き写す2回目
  await q(`UPDATE mochica_bales_rows SET assign_name = '内藤 賴郁亜' WHERE list_key=$1 AND row_key='a6'`, [LK]);   // 書いたあとで人が変えた
  console.log = () => {}; const u = await N.ownNbUndo({ runId: r2.runId }); const u1 = await N.ownNbUndo({ runId: run.runId }); console.log = quiet;
  assert.equal(u.restored, 1); assert.equal(u1.restored, 1); assert.equal(u1.prevRestored, 1); assert.equal(O.ownNoBales(), false);
  assert.equal((await asg("a1")).assign_name, null); assert.equal((await asg("a5")).assign_name, null);
  assert.equal((await asg("a6")).assign_name, "内藤 賴郁亜");
  assert.equal((await asg("a3")).assign_prev.n, "");
  assert.equal(await other("足立 瞬弥", "a1", "趙商事株式会社"), true);
  await assert.rejects(() => N.ownNbUndo({ runId: "x" }), /runId/);
});
await t("6 resolveOwner：スイッチの間は BALES の所有者を持ち主にしない", async () => {
  O.setOwnNoBales(true, LK); assert.equal(O.resolveOwner({ bales: "趙" }), ""); assert.equal(O.resolveOwner({ assign: "森康晴", bales: "趙" }), "森康晴");
  O.setOwnNoBales(false); assert.equal(O.resolveOwner({ bales: "趙" }), "趙");
});
await t(`7 重さ：主のリスト${SCALE.leads}行で下見・書き写し`, async () => {
  const n = Number(process.env.MCOWNNB_N || SCALE.leads), ks = [], ds = [];
  for (let i = 0; i < n; i++) { ks.push(`p${i}`); ds.push(JSON.stringify({ companyName: `会社${i}`, [COL]: ["福井", "本炭更紗", "大沢 瑛太", "岩浪 大己", ""][i % 5], lastLeadStageName: i % 7 ? "新規" : "コネクト情報" })); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT $1, k, d::jsonb, $3 FROM unnest($2::text[], $4::text[]) AS u(k, d)`, [LK, ks, RUN, ds]);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
  const p2 = await perf("下見（3万行）", () => N.ownNbPreview(), { ms: 20000, block: 20000, runs: 2 });
  void p2;
  const want = (await N.ownNbPreview()).copy;
  const t0 = Date.now(); console.log = () => {}; const r = await N.ownNbRun({ expect: want, by: "perf" }); console.log = quiet;
  console.log(`    書き写し ${r.copied.toLocaleString()}行 ${Date.now() - t0}ms（1,000行ずつ）`);
  assert.ok(r.copied >= Math.floor(n * 4 / 5));
  await perf("スイッチ後の持ち主の索引（3万行）", async () => { D.mcOwnerIndexReset(); return D.mcBalesOwnerIndex(LK, COL); }, { ms: 20000, block: 20000, runs: 2 });
});

console.log(`\n${ok}件 OK / ${ng}件 NG`);
await pool.end().catch(() => {}); await pgs.stop().catch(() => {});
process.exit(ng ? 1 : 0);
