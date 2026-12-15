// 未割り振りに戻した会社を「持ち主なし」として配れるかの試験（2026-12-14 福井さん「福井と本炭と大沢の BALES 引継ぎリストを未割り振りに開放して、今日来てる3人に分配」）
//
// 何が起きていたか：担当を全部外す（member-clear）と行の assign_name は「未割り振り」（BALES_NONE）になるが、
//   配るときの持ち主の索引（db.js mcBalesOwnerIndex）は BALES の元の所有者（data の列）を読み直していたので、
//   外した会社が「ほかの人の会社」のままで、メンバーを選んで配る下見で16件とも owned で止まった。
// 何を確かめるか（server/db.js の本物の関数・DB は PGlite）：
//   1. 外す前は、元の所有者の会社（ほかの人から見て「ほかの人の会社」）
//   2. 担当を全部外したら、すぐ（10分の覚えを待たずに）持ち主なし＝だれにでも配れる
//   3. 外していない人の会社は今までどおり「ほかの人の会社」。手で割り振った担当も今までどおり
//   4. 外したのを戻す（undo）と、また元の所有者の会社
//   5. 重さ：主のリスト3万行で索引を作り直しても重すぎない
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcownidx_none_test.mjs
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PG_PORT = Number(process.env.MCOWNIDX_PG_PORT || 18471);
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^BALES|^GOOGLE|^GEMINI|^MCCALL_/i.test(k)) delete process.env[k];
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
await D.initDb().catch(() => {});
const LK = "bales:すべてのリード", COL = "operatorName";
await D.mcBalesMainKey();   // 表を作る（ensureMcBales）
console.log = quiet; console.warn = warn;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

const RUN = new Date().toISOString();
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1, 'すべてのリード', 'bales', 'done', $2, $3)`,
  [LK, JSON.stringify([{ key: "companyName" }, { key: COL }]), RUN]);
const row = (k, owner, cn, extra = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name) VALUES ($1, $2, $3, $4, $5)`,
  [LK, k, JSON.stringify({ companyName: cn, [COL]: owner, lastLeadStageName: "ジャッジ" }), RUN, extra.asg || null]);
await row("f1", "福井", "株式会社エフワン");
await row("h1", "本炭更紗", "本炭商事株式会社");
await row("o1", "大沢 瑛太", "大沢工業株式会社");
await row("i1", "岩浪 大己", "岩浪物産株式会社");
await row("m1", "大沢 瑛太", "手渡し株式会社", { asg: "森康晴" });   // 管理者が手で森さんに割り振った行

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log(`OK  ${name}`); } catch (e) { ng++; console.log(`NG  ${name}\n    ${e.message}`); } };
const other = async (me, k, cn) => D.mcOwnedByOther(await D.mcBalesOwnerIndex(LK, COL), me, { src: "bales", src_key: `${LK}|${k}`, company: cn });

await t("1 外す前は、元の所有者の会社（足立さんから見てほかの人の会社）", async () => {
  assert.equal(await other("足立 瞬弥", "f1", "株式会社エフワン"), true);
  assert.equal(await other("足立 瞬弥", "o1", "大沢工業株式会社"), true);
});
console.log = () => {}; console.warn = () => {};
const rel = {};
for (const n of ["福井", "本炭更紗", "大沢 瑛太"]) rel[n] = await D.mcBalesClearMember(n);
console.log = quiet; console.warn = warn;
await t("2 担当を全部外したら、すぐ持ち主なし（だれにでも配れる）", async () => {
  assert.equal(rel["福井"].released, 1); assert.equal(rel["本炭更紗"].released, 1);
  for (const [k, cn] of [["f1", "株式会社エフワン"], ["h1", "本炭商事株式会社"], ["o1", "大沢工業株式会社"]])
    assert.equal(await other("足立 瞬弥", k, cn), false, `${cn} がまだほかの人の会社`);
});
await t("3 外していない人の会社・手で割り振った担当は今までどおり", async () => {
  assert.equal(await other("足立 瞬弥", "i1", "岩浪物産株式会社"), true);
  assert.equal(await other("岩浪 大己", "i1", "岩浪物産株式会社"), false);
  assert.equal(await other("足立 瞬弥", "m1", "手渡し株式会社"), true, "手で割り振った森さんの会社が外れた");
  assert.equal(await other("森康晴", "m1", "手渡し株式会社"), false);
});
await t("4 外したのを戻すと、また元の所有者の会社", async () => {
  console.log = () => {}; await D.mcBalesClearMember("福井", { undo: true }); console.log = quiet;
  D.mcOwnerIndexReset();
  assert.equal(await other("足立 瞬弥", "f1", "株式会社エフワン"), true);
  assert.equal(await other("足立 瞬弥", "o1", "大沢工業株式会社"), false);
});
await t(`5 重さ：主のリスト${SCALE.leads}行で索引を作り直す`, async () => {
  const N = SCALE.leads, ks = [], ds = [], as = [];
  for (let i = 0; i < N; i++) { ks.push(`p${i}`); ds.push(JSON.stringify({ companyName: `会社${i}`, [COL]: ["福井", "本炭更紗", "大沢 瑛太", "岩浪 大己"][i % 4] })); as.push(i % 3 === 0 ? D.BALES_NONE : null); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name) SELECT $1, k, d::jsonb, $3, a FROM unnest($2::text[], $4::text[], $5::text[]) AS u(k, d, a)`, [LK, ks, RUN, ds, as]);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
  await perf("持ち主の索引（3万行）", async () => { D.mcOwnerIndexReset(); return D.mcBalesOwnerIndex(LK, COL); }, { ms: 20000, block: 20000, runs: 2 });
  const idx = await D.mcBalesOwnerIndex(LK, COL);
  assert.equal(idx.row.has("p0"), false, "未割り振りの行が索引に入っている");
  assert.equal(idx.row.get("p1"), "本炭更紗");
  console.log(`    索引 ${idx.row.size}行`);
});

console.log(`\n${ok}件 OK / ${ng}件 NG`);
await pool.end().catch(() => {}); await pgs.stop().catch(() => {});
process.exit(ng ? 1 : 0);
