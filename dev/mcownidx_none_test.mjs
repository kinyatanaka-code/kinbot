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
// ---- 毎朝の補充の判定（mcOwnedByOthers）（2026-12-22 福井さん「自動補充の判定を直して」）----
//   前は補充だけ BALES の元の所有者をそのまま読んでいて、未割り振りに戻した会社も「ほかの人の会社」のままだった
const { setOwnNoBales } = await import("../server/mcmodel_owner.js");
const RAT = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
//   補充の候補1社を、その人から見てほかの人の会社とみなすか（bo は空＝同じ会社名のほかの行で見る。別のリストの同じ会社と同じ形）
const blocked = async (me, cn) => (await D.mcOwnedByOthers(LK, RAT, COL, me))({ list_key: "sf:ほか", cn });
await row("d1", "大沢 瑛太", "二重物産株式会社", { asg: D.BALES_NONE });
await row("d2", "大沢 瑛太", "二重物産株式会社");
await row("d3", "山田光治", "別二重株式会社"); await row("d4", "山田光治", "別二重株式会社");
await q(`UPDATE mochica_bales_rows SET dup_of='d1' WHERE row_key='d2'`); await q(`UPDATE mochica_bales_rows SET dup_of='d3' WHERE row_key='d4'`);
await row("a1", "大沢 瑛太", "配り直し株式会社", { asg: "足立" });   // 外したあと、補充で足立さんに配った行
await q(`UPDATE mochica_bales_rows SET assign_prev='{"n":"","why":"clear","m":"大沢 瑛太"}' WHERE row_key='a1'`);
await row("a2", "大沢 瑛太", "外していない株式会社", { asg: "足立" });   // 外していないのに自動で配られた行（取り上げるのが今までの決まり）
await q(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) VALUES ($1,'a1','足立','auto:2026-12-22'), ($1,'a2','足立','auto:2026-12-22')`, [LK]);
D.mcOwnerIndexReset();
await t("5 補充：未割り振りに戻した会社は持ち主なし。外していない人の会社は今までどおり配らない", async () => {
  assert.equal(await blocked("足立", "大沢工業株式会社"), false, "担当を外した大沢さんの会社がまだ止まる");
  assert.equal(await blocked("足立", "岩浪物産株式会社"), true, "岩浪さんの会社が配られてしまう");
  assert.equal(await blocked("岩浪 大己", "岩浪物産株式会社"), false);
});
await t("6 補充：まとめ先の担当を外したら、重複で隠した行の元の所有者でも止めない。外していなければ止める", async () => {
  assert.equal(await blocked("足立", "二重物産株式会社"), false);
  assert.equal(await blocked("足立", "別二重株式会社"), true);
  assert.equal(await other("足立", "無い行", "二重物産株式会社"), false, "「かける」の判定とずれている");
});
await t("7 配り直した会社は、いまの担当の会社（本人からは取り上げない・ほかの人には配らない・本人の「かける」に出る）", async () => {
  assert.equal(await blocked("足立", "配り直し株式会社"), false, "配った本人から取り上げてしまう");
  assert.equal(await blocked("岩浪 大己", "配り直し株式会社"), true, "同じ会社を2人に配ってしまう");
  assert.equal(await other("足立", "a1", "配り直し株式会社"), false, "配った本人の「かける」に出ない");
  assert.equal(await other("岩浪 大己", "a1", "配り直し株式会社"), true);
  assert.equal(await blocked("足立", "外していない株式会社"), true, "外していない会社の決まりが変わった");
  assert.equal(await other("足立", "a2", "外していない株式会社"), true);
});
await t("8 BALES の所有者を見ないスイッチを入れても、人が割り振った会社はほかの人に配らない", async () => {
  setOwnNoBales(true, LK);
  try {
    assert.equal(await blocked("足立", "手渡し株式会社"), true, "森さんに割り振った会社が配られてしまう");
    assert.equal(await blocked("森康晴", "手渡し株式会社"), false);
    assert.equal(await blocked("足立", "大沢工業株式会社"), false);
  } finally { setOwnNoBales(false); }
});
await t(`9 重さ：主のリスト${SCALE.leads}行で索引を作り直す・補充の判定を作る`, async () => {
  const N = SCALE.leads, ks = [], ds = [], as = [];
  for (let i = 0; i < N; i++) { ks.push(`p${i}`); ds.push(JSON.stringify({ companyName: `会社${i}`, [COL]: ["福井", "本炭更紗", "大沢 瑛太", "岩浪 大己"][i % 4] })); as.push(i % 3 === 0 ? D.BALES_NONE : null); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name) SELECT $1, k, d::jsonb, $3, a FROM unnest($2::text[], $4::text[], $5::text[]) AS u(k, d, a)`, [LK, ks, RUN, ds, as]);
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
  await perf("持ち主の索引（3万行）", async () => { D.mcOwnerIndexReset(); return D.mcBalesOwnerIndex(LK, COL); }, { ms: 20000, block: 20000, runs: 2 });
  await perf("補充の判定（3万行）", async () => D.mcOwnedByOthers(LK, RAT, COL, "足立"), { ms: 20000, block: 20000, runs: 2 });
  const idx = await D.mcBalesOwnerIndex(LK, COL);
  assert.equal(idx.row.has("p0"), false, "未割り振りの行が索引に入っている");
  assert.equal(idx.row.get("p1"), "本炭更紗");
  console.log(`    索引 ${idx.row.size}行`);
});

console.log(`\n${ok}件 OK / ${ng}件 NG`);
await pool.end().catch(() => {}); await pgs.stop().catch(() => {});
process.exit(ng ? 1 : 0);
