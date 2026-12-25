// リスト管理の表の「列ごとの絞り込み・並べ替え」（server/mcrowsfs.js・db.js mcBalesRows の cf・sort）の試験（2026-12-22 福井さん）
//   A. おかしな条件は全件にせず止める　B. 文字・値・空欄・日付・数での絞り込み　C. 昇順・降順（空欄は後ろ）　D. 画面に出している値で並ぶ（所有者・ステージ・コメント）
//   E. ページをまたいでも重なり・抜けが無い　F. 集計用の写しを使っても使わなくても同じ答え　G. 3万件での重さ
// 使い方：MCCALL_TEST_PGLITE=<PGlite と pglite-socket の入ったフォルダ> node dev/mcrowsfs_test.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const PART = process.argv[2] || "";   // ok＝正しさだけ／heavy＝3万件だけ。付けなければ両方（別々に同時に回すと早い）
const PG_PORT = PART === "heavy" ? 18438 : 18437;
for (const k of Object.keys(process.env)) if (/^DATABASE_URL$|KEY|TOKEN|SECRET/.test(k)) delete process.env[k];
const DIR = process.env.MCCALL_TEST_PGLITE || "";
if (!DIR) { console.error("MCCALL_TEST_PGLITE に PGlite の入ったフォルダを指定してください"); process.exit(1); }
const req = createRequire(path.join(DIR, "package.json"));
const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
const { PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href);
const pgs = new PGLiteSocketServer({ db: await PGlite.create(), port: PG_PORT, host: "127.0.0.1", maxConnections: 20 });
await pgs.start();
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
const log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
const { initDb, dbPool, mcBalesRows, mcBalesLists, mcBalesFactsReady, mcBalesFactsUse, ensureMcFlowRows } = await import("../server/db.js");
await initDb(); await mcBalesLists(); await ensureMcFlowRows(); const ready = await mcBalesFactsReady();
console.log = log; console.warn = warn;
const { setOwnerOne } = await import("../server/mcmodel_owner.js");
const db = dbPool();
for (const x of [`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT)`,
  ...["src TEXT", "src_key TEXT", "dup_of INT", "assigned_to TEXT"].map((c) => `ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS ${c}`),
  "ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS id BIGSERIAL", `CREATE TABLE IF NOT EXISTS mc_owner (k TEXT PRIMARY KEY, cid BIGINT, lk TEXT, rk TEXT, name TEXT NOT NULL)`, `CREATE TABLE IF NOT EXISTS mc_company_row (row_id BIGINT PRIMARY KEY, company_id BIGINT)`,
  `CREATE INDEX IF NOT EXISTS ix_t_srckey ON mc_call_leads(src_key)`]) await db.query(x);

let n = 0, ng = 0;
const t = async (name, fn) => { if (PART === "ok" ? /^[EF]\./.test(name) : PART === "heavy" ? !/^[EF]\./.test(name) : false) return; n++; try { await fn(); log("ok", name); } catch (e) { ng++; console.error("NG", name, "\n  ", e.stack || e.message); } };
const RUN = "2026-12-22T00:00:00Z";
await db.query(`INSERT INTO mochica_bales_lists (list_key, name, run_at, status, src) VALUES ('main','すべて',$1,'done','bales'), ('big','大きい',$1,'done','csv')`, [RUN]);
const put = async (list, rows) => { for (let i = 0; i < rows.length; i += 3000) { const c = rows.slice(i, i + 3000);
  await db.query(`INSERT INTO mochica_bales_rows (list_key, row_key, seq, run_at, data, hot, apo_p, assign_name, ng, sf, dup_note) SELECT $1, u.k, u.s, $2, u.d::jsonb, u.h, u.p, u.a, u.g, u.f::jsonb, u.dn
    FROM unnest($3::text[],$4::int[],$5::text[],$6::int[],$7::float8[],$8::text[],$9::bool[],$10::text[],$11::text[]) AS u(k,s,d,h,p,a,g,f,dn)`,
  [list, RUN, c.map((r) => r.k), c.map((r, j) => i + j), c.map((r) => JSON.stringify(r.d)), c.map((r) => r.hot ?? null), c.map((r) => r.p ?? null), c.map((r) => r.a ?? null), c.map((r) => r.ng ?? null), c.map((r) => (r.sf ? JSON.stringify(r.sf) : null)), c.map((r) => r.dn ?? null)]); } };
await put("main", [
  { k: "a", hot: 3, p: 0.12, a: "福井聖", d: { companyName: "青葉フーズ", numberOfEmployees: "100～300人未満", industry: "食品", lastActivityAt: "2026-12-01T15:30:00.000Z", callResult: "受付ブロック", lastActivityComment: "50%引きの話", "nextActions.0.reservedAt": "2026-12-25T01:00:00Z", "tags.0.t": "甲", "tags.1.t": "乙" } },
  { k: "b", hot: 1, p: 0.00001, d: { companyName: "みなと物流", numberOfEmployees: "1,200", industry: "物流", lastActivityAt: "2026-12-10T01:00:00.000Z", callResult: "独自の結果", operatorName: "岩浪 大己", lastLeadStageName: "ジャッジ", "tags.0.t": "丙" } },
  { k: "c", hot: null, p: null, d: { companyName: "さくら介護", numberOfEmployees: "", industry: "", callResult: "コールのみ", lastActivityComment: "ふつう", operatorName: "足立" } },
  { k: "d", hot: 2, p: 0.03, d: { companyName: "東都精工", numberOfEmployees: "300～500人未満", industry: "製造", lastActivityAt: "2026-11-30", lastLeadStageName: "コール", lastActivityComment: "もと" }, dn: "まとめた記録", sf: { sum: { n: 1, last: "03 提案", lost: true } } },
]);
await db.query(`INSERT INTO mc_call_leads (src, src_key, assigned_to) VALUES ('bales', 'main|c', 'zz@demo.local')`);   // c は BALES では足立、MOCHICALL の担当は別の人
await db.query(`INSERT INTO mc_company_row (row_id, company_id) SELECT id, 77 FROM mochica_bales_rows WHERE list_key='main' AND row_key='b'`);
await db.query(`INSERT INTO mc_owner (k, cid, lk, rk, name) VALUES ('c77', 77, NULL, NULL, '正本 太郎'), ('rmain|c', NULL, 'main', 'c', '正本 花子')`);
const get = async (cf, sort = "", o = {}) => { const r = await mcBalesRows("main", { cf: cf ? JSON.stringify(cf) : "", sort, ...o }); return { ks: r.rows.map((x) => x.__k).join(""), total: r.total }; };
const set = (x) => [...x.ks].sort().join("");

await t("A. おかしな条件は止める", async () => {
  for (const cf of ["{", "{}", '[{"k":"x"}]', '[{"k":"x","op":"zz"}]', '[{"k":"x","op":"has","v":"、"}]', '[{"k":"x","op":"in","v":[]}]', '[{"k":"x","op":"date","from":"12/1"}]', '[{"k":"x","op":"num","from":"abc"}]', '[{"k":"__zz","op":"any"}]'])
    await assert.rejects(mcBalesRows("main", { cf }), /絞り込みの条件/, cf);
  assert.equal((await get([{ k: "x' OR 1=1 --", op: "any" }], "col:asc:x') --")).total, 0);   // 列の名前は値として渡るので、式には混ざらない
});
for (const on of ready ? [false, true] : [false]) { mcBalesFactsUse(on); const L = on ? "写しあり" : "写しなし";
  await t(`B. 絞り込み（${L}）`, async () => {
    const w = async (f, exp) => { const r = await get([f]); assert.equal(set(r), exp, JSON.stringify(f)); assert.equal(r.total, exp.length, "件数"); };
    await w({ k: "companyName", op: "has", v: "フーズ、精工" }, "ad");
    await w({ k: "lastActivityComment", op: "has", v: "50%" }, "a"); await w({ k: "lastActivityComment", op: "has", v: "%" }, "a");
    await w({ k: "lastActivityComment", op: "has", v: "独自" }, "b"); await w({ k: "lastActivityComment", op: "has", v: "まとめた" }, "d"); await w({ k: "lastActivityComment", op: "has", v: "もと" }, "");
    await w({ k: "industry", op: "in", v: ["食品", "製造"] }, "ad"); await w({ k: "industry", op: "none" }, "c"); await w({ k: "industry", op: "any" }, "abd");
    await w({ k: "lastActivityAt", op: "date", from: "2026-12-02", to: "2026-12-02" }, "a");   // 15:30Z は日本では翌日
    await w({ k: "lastActivityAt", op: "date", to: "2026-12-02" }, "ad");
    await w({ k: "numberOfEmployees", op: "num", from: "300" }, "bd"); await w({ k: "numberOfEmployees", op: "num", to: "299" }, "a");
    await w({ k: "__apo", op: "num", from: "3" }, "ad"); await w({ k: "__apo", op: "none" }, "c");
    await w({ k: "__nx", op: "date", from: "2026-12-25", to: "2026-12-25" }, "a"); await w({ k: "__nx", op: "none" }, "bcd");
    await w({ k: "tags.[].t", op: "has", v: "乙" }, "a");
    assert.equal((await get([{ k: "industry", op: "any" }, { k: "numberOfEmployees", op: "num", from: "300" }], "", { cr: "-" })).total, 2);
  });
  await t(`C. 並べ替え（${L}）`, async () => {
    const s = async (k, asc, desc) => { assert.equal((await get(null, `col:asc:${k}`)).ks, asc, k + " 昇順"); assert.equal((await get(null, `col:desc:${k}`)).ks, desc, k + " 降順"); };
    await s("numberOfEmployees", "adbc", "bdac"); await s("lastActivityAt", "dabc", "badc"); await s("__apo", "bdac", "adbc"); await s("__hot", "bdac", "adbc");
    await s("__cr", "acbd", "cabd"); await s("__nx", "abcd", "abcd"); await s("__sf", "dabc", "dabc");
    assert.equal((await get(null, "")).ks, "abcd"); assert.equal((await get(null, "apo")).ks, "adbc");
  });
  await t(`D. 所有者は、画面に出す今の担当で並ぶ（${L}）`, async () => {
    const r = await mcBalesRows("main", { sort: "col:asc:__own:operatorName" });
    const shown = r.rows.map((x) => x.__mc || x.__as || x.operatorName || "");
    const exp = (await db.query(`SELECT v FROM unnest($1::text[]) v ORDER BY (v = ''), v`, [shown])).rows.map((x) => x.v);
    assert.deepEqual(shown, exp); assert.ok(shown.includes("zz@demo.local"));
  });
  // 画面に出る所有者ごとの件数・絞った結果が、選択肢の件数とそろう（切り替えの前＝MOCHICALL の担当→割り振り、後＝正本 mc_owner）
  for (const one of [false, true]) await t(`D2. 所有者の絞り込みが、表に出ている今の担当と合う（${L}・${one ? "正本" : "切り替え前"}）`, async () => {
    setOwnerOne(one);
    try {
      const all = (await mcBalesRows("main", {})).rows, shown = (x) => (x.__ow != null ? x.__ow : x.__mc || x.__as || x.operatorName || "");
      const { items } = await mcBalesRows("main", { vals: "__own:operatorName" });
      const cnt = {}; for (const x of all) if (shown(x)) cnt[shown(x)] = (cnt[shown(x)] || 0) + 1;
      assert.deepEqual(Object.fromEntries(items.map((x) => [x.v, x.n])), cnt); assert.ok(items.length >= 2);
      for (const x of items) assert.equal(set(await get([{ k: "__own:operatorName", op: "in", v: [x.v] }])), all.filter((y) => shown(y) === x.v).map((y) => y.__k).sort().join(""), x.v);
      assert.equal(set(await get([{ k: "__own:operatorName", op: "none" }])), all.filter((y) => !shown(y)).map((y) => y.__k).sort().join(""));
      if (!one) assert.ok(!items.some((x) => x.v === "足立"), "BALES の古い所有者は出ない");
      if (one) assert.equal((await get(null, "col:asc:__own:operatorName")).total, 4);
      // 選択肢は、ほかの列の条件の中で数える
      const it = (await mcBalesRows("main", { vals: "__own:operatorName", cf: '[{"k":"companyName","op":"has","v":"さくら"}]' })).items; assert.equal(it.reduce((s, x) => s + x.n, 0), all.filter((y) => y.__k === "c" && shown(y)).length);
    } finally { setOwnerOne(false); }
  });
}
if (PART === "ok") { log(`${n - ng}/${n} 通りました（写し：${ready ? "使えた" : "使えなかった"}）`); process.exit(ng ? 1 : 0); }
// 3万件（中身は本番のように1行数KB）
const N = SCALE.leads, pad = Array.from({ length: 3 }, (_, i) => [`custom${i}`, `項目${i}の文章`.repeat(80)]);
const big = Array.from({ length: N }, (_, i) => ({ k: `k${i}`, p: (i % 97) / 1000, d: { ...Object.fromEntries(pad), companyName: `会社${i % 5000}`, industry: ["食品", "物流", ""][i % 3], numberOfEmployees: String(100 + (i * 7) % 3000), lastActivityAt: i % 5 ? new Date(Date.UTC(2026, 0, 1 + (i % 300), i % 24)).toISOString() : "", operatorName: `担当${i % 12}` } }));
const t0 = Date.now(); await put("big", big); log(`（3万件を入れるのに ${Math.round((Date.now() - t0) / 1000)}秒）`);
await db.query("ANALYZE mochica_bales_rows"); await db.query("ANALYZE mochica_bales_facts").catch(() => {});
mcBalesFactsUse(ready);
await t("E. ページをまたいで重なり・抜けが無い", async () => {
  const seen = new Set(); let tot = 0;
  for (let off = 0; ; off += 5000) { const r = await mcBalesRows("big", { sort: "col:asc:companyName", cf: JSON.stringify([{ k: "industry", op: "in", v: ["食品"] }]), offset: off, limit: 5000 }); tot = r.total; r.rows.forEach((x) => seen.add(x.__k)); if (r.rows.length < 5000) break; }
  assert.ok(tot > 9000); assert.equal(seen.size, tot);
});
await t("F. 重さ：3万件", async () => {
  // PGlite は同じ流れで動くので、止まった時間には DB の時間も入る。全体の時間だけで判定する
  const p = (name, o, ms) => perf(name, () => mcBalesRows("big", { limit: 100, ...o }), { ms, block: ms, runs: 2 });
  await p("最終活動日の新しい順（元の表）", { sort: "col:desc:lastActivityAt" }, 1500);
  await p("所有者の順（写し）", { sort: "col:asc:__own:operatorName" }, 2500);
  await p("所有者の選択肢（写し）", { vals: "__own:operatorName" }, 2500);
  setOwnerOne(true); await p("所有者の順・正本（写し）", { sort: "col:asc:__own:operatorName" }, 2500); await p("所有者で絞る・正本（写し）", { cf: '[{"k":"__own:operatorName","op":"in","v":["正本 花子"]}]' }, 2500); setOwnerOne(false);
  await p("従業員数300以上（写し）", { cf: '[{"k":"numberOfEmployees","op":"num","from":"300"}]' }, 1500);
  await p("業種の順（元の表）", { sort: "col:asc:industry" }, 5000);
  await p("コメントに含む（元の表）", { cf: '[{"k":"lastActivityComment","op":"has","v":"資料"}]' }, 5000);
});
log(`${n - ng}/${n} 通りました（写し：${ready ? "使えた" : "使えなかった"}）`);
process.exit(ng ? 1 : 0);
