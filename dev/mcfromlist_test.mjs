// 架電画面の「取り込んだリスト」の印（server/mccall.js importedListsOfLead。2026-12-18 福井さん「小賀坂さんが架電画面でマイナビ 12/22東京会場ということを認識できるように」）を確かめる。
//   確かめること：
//     ① リードの元の行が CSV のリストにある会社に、そのリストの名前が出る
//     ② 同じ会社がもう MOCHICALL にあって別のリードでかける場合も、グループの結びつけ（mc_import_link）か管理者の例外（mc_flow_force）で名前が出る
//     ③ BALES の主のリスト（CSV でない）や、関係のない会社には出さない
//     ④ 架電画面の印：名前をエスケープし、リストが無ければ何も出さない
//     ⑤ 重さ：取り込みリスト200個・結びつけ5万行でも、1社を開くたびに読んで重くない
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcfromlist_test.mjs（ポートは 18473。MCFROM_PG_PORT で変えられる）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..");
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

// ---------- ④ 画面（DB なし）----------
{
  const src = fs.readFileSync(path.join(ROOT, "public/mccall.js"), "utf8");
  const m = src.match(/function fromListBadges\(ls\) \{[\s\S]*?\n  \}/);
  await t("④ 架電画面の印：名前をエスケープ・無ければ空・会社名の右（直すの右）に【】で出す", async () => {
    assert.ok(m, "fromListBadges が見つからない");
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const fn = new Function("esc", `${m[0]}; return fromListBadges;`)(esc);
    assert.equal(fn([]), ""); assert.equal(fn(null), "");
    const h = fn([{ key: "csv:a", name: "マイナビ 12 22東京会場 <b>出展</b>" }]);
    assert.ok(h.includes("マイナビ 12 22東京会場 &lt;b&gt;出展&lt;/b&gt;")); assert.ok(!h.includes("<b>出展"));
    // 2026-12-18 餌取さん：媒体名と末尾の「リスト」を外して【】で囲む。元の名前は吹き出しに残す
    assert.ok(h.includes("【12 22東京会場 &lt;b&gt;出展&lt;/b&gt;】"), "【】の中は媒体名を外した名前");
    assert.ok(fn([{ key: "csv:b", name: "マイナビ 12 22東京会場 出展企業リスト" }]).includes("【12 22東京会場 出展企業】"), "末尾のリストを外す");
    assert.ok(/直す<\/button>\$\{fromListBadges\(d\.fromLists\)\}<\/p>/.test(src), "直すの右に出す");
    assert.ok(!/<div class="mcc-badges">\$\{fromListBadges/.test(src), "会社名の下には重ねて出さない");
  });
}

// ---------- ①②③⑤ DB（PGlite）----------
const pgDir = process.env.MCCALL_TEST_PGLITE || "";
let PGlite, PGLiteSocketServer;
if (pgDir) try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch (e) { console.log("PGlite を読めませんでした（①②③⑤を飛ばします）", e.message); }
let pgs = null;
if (PGlite) {
  const PG_PORT = Number(process.env.MCFROM_PG_PORT || 18473);
  const pdb = await PGlite.create();
  pgs = new PGLiteSocketServer({ db: pdb, port: PG_PORT, host: "127.0.0.1", maxConnections: 10 });
  await pgs.start();
  process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
}
if (!PGlite) console.log("SKIP ①②③⑤（MCCALL_TEST_PGLITE が無い）");
else {
  const D = await import("../server/db.js");
  const { importedListsOfLead } = await import("../server/mccall.js");
  const { companyKeyOf } = await import("../server/mcmodel_company.js");
  const quiet = console.log; console.log = () => {}; await D.initDb().catch(() => {}); console.log = quiet;
  const P = D.dbPool();
  await P.query(`CREATE TABLE IF NOT EXISTS mochica_bales_lists (list_key TEXT PRIMARY KEY, name TEXT, src TEXT, run_at TIMESTAMPTZ)`);
  await P.query(`CREATE TABLE IF NOT EXISTS mc_import_link (list_key TEXT, row_key TEXT, lead_id INT, how TEXT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
  await P.query(`CREATE TABLE IF NOT EXISTS mc_flow_force (ckey TEXT PRIMARY KEY, company TEXT, list_key TEXT, why TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
  await P.query(`INSERT INTO mochica_bales_lists (list_key, name, src, run_at) VALUES ('csv:mn','マイナビ 12 22東京会場 出展企業リスト','csv', now()), ('bales:all','すべてのリード','bales', now() - interval '1 day'), ('csv:old','前の展示会','csv', now() - interval '9 day')`);
  const ck = companyKeyOf("株式会社アコー");
  await P.query(`INSERT INTO mc_flow_force (ckey, company, list_key) VALUES ($1, '(株)アコー', 'csv:mn')`, [ck]);
  await P.query(`INSERT INTO mc_import_link (list_key, row_key, lead_id) VALUES ('csv:mn', 'r2', 200), ('csv:old', 'x', 300)`);
  const lead = (o) => ({ id: 1, dup_of: null, src: "bales", src_key: "bales:all|1", company: "", seg: {}, ...o });

  await t("① 元の行が CSV のリストにある → そのリストの名前", async () => {
    const r = await importedListsOfLead(lead({ id: 100, src_key: "csv:mn|r1", company: "株式会社イタリアントマト" }));
    assert.deepEqual(r.map((x) => x.name), ["マイナビ 12 22東京会場 出展企業リスト"]);
  });
  await t("② 別のリードでかける会社も、結びつけ・管理者の例外で名前が出る（まとめた先のリードでも）", async () => {
    assert.deepEqual((await importedListsOfLead(lead({ id: 200, company: "株式会社ジュパ" }))).map((x) => x.key), ["csv:mn"], "mc_import_link");
    assert.deepEqual((await importedListsOfLead(lead({ id: 5, dup_of: 200, company: "株式会社ジュパ" }))).map((x) => x.key), ["csv:mn"], "まとめた先");
    assert.deepEqual((await importedListsOfLead(lead({ id: 6, company: "株式会社アコー", seg: { ckey: ck } }))).map((x) => x.key), ["csv:mn"], "mc_flow_force（seg の鍵）");
    assert.deepEqual((await importedListsOfLead(lead({ id: 7, company: "株式会社アコー" }))).map((x) => x.key), ["csv:mn"], "mc_flow_force（会社名から鍵）");
    const two = await importedListsOfLead(lead({ id: 300, src_key: "csv:mn|r9", company: "x" }));
    assert.deepEqual(two.map((x) => x.key), ["csv:mn", "csv:old"], "新しい取り込みが先");
  });
  await t("③ BALES の主のリストや関係のない会社には出さない", async () => {
    assert.deepEqual(await importedListsOfLead(lead({ id: 9, company: "関係のない会社" })), []);
    assert.deepEqual(await importedListsOfLead(null), []);
  });
  await t("⑤ 取り込みリスト200個・結びつけ5万行でも、1社を開くたびに読んで重くない", async () => {
    await P.query(`INSERT INTO mochica_bales_lists (list_key, name, src, run_at) SELECT 'csv:b' || g, 'リスト' || g, 'csv', now() - (g || ' hour')::interval FROM generate_series(1, 200) g`);
    await P.query(`INSERT INTO mc_import_link (list_key, row_key, lead_id) SELECT 'csv:b' || (g % 200 + 1), 'k' || g, 10000 + g FROM generate_series(1, 50000) g`);
    const r = await perf("架電画面を開くたびに取り込んだリストの名前を読む（リスト200個・結びつけ5万行）", () => importedListsOfLead(lead({ id: 10001, company: "株式会社ジュパ" })), { ms: 1500 });
    assert.ok(r.length >= 1 && r.length <= 3, "最大3つ");
  });
  await pgs.stop().catch(() => {});
}

console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
