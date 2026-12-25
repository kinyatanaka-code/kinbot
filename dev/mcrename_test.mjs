// 社名変更の調べ（server/mcrename.js）の試験。外へはつながない
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcrename_test.mjs（無ければ DB の試験だけ飛ばす）
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";

const PORT = 18791; process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PORT}/postgres?sslmode=disable`;
const M = await import("../server/mcrename.js");
const { normName } = await import("../server/mcnorm.js");
let n = 0, ng = 0; const t = async (name, fn) => { try { await fn(); n++; console.log("ok", name); } catch (e) { ng++; console.log("NG", name, "\n   ", String(e.stack || e).split("\n").slice(0, 4).join("\n    ")); } };

// 国税庁のページの形（2026-12-24 に見た本物と同じ組み立て）
const ev = (at, why, old = "", more = "") => `<li class="corpHistoryLayout" value="1"><dl class="corpHistory"><dt>No.1</dt><dd><ul><li><span class="title">事由発生年月日</span><span>${at}</span></li><li><span class="title">変更の事由</span><span>${why}</span></li>${old ? `<li><span class="title furiganatitle">旧情報</span><span><div class="furigana">フリガナ</div> ${old} </span></li>` : ""}${more ? `<li><span>${more}</span></li>` : ""}</ul></dd></dl></li>`;
const page = (no, name, evs = []) => `<h2>最新情報</h2><dl><dt>法人番号</dt><dd>${no}</dd><dt>商号又は名称</dt><dd>${name}\n </dd><dt>商号又は名称（フリガナ）</dt><dd>フリガナ</dd></dl><ol class="corpHistory1 displayNone">${evs.join("")}</ol>`;
const NO = (i) => String(1000000000000 + i);

await t("元号の日付", () => { assert.equal(M.eraDate("令和5年10月3日"), "2023-10-03"); assert.equal(M.eraDate("平成３１年４月１０日"), "2019-04-10"); assert.equal(M.eraDate("令和元年5月1日"), "2019-05-01"); assert.equal(M.eraDate("—"), ""); });
await t("ページを読む：前の商号・合併・番号違いのページは使わない", () => {
  const h = M.parseHistory(page(NO(1), "Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社", [ev("令和8年3月2日", "商号又は名称の変更", "マルハニチロ畜産株式会社"), ev("令和5年4月3日", "吸収合併", "", "令和５年４月１日静岡県浜松市１２５番地株式会社ブルックマン（6080401010948）を合併"), ev("令和4年4月1日", "国内所在地の変更", "東京都港区一丁目")]), NO(1));
  assert.deepEqual(h.olds, [{ name: "マルハニチロ畜産株式会社", at: "2026-03-02" }]);
  assert.equal(h.merged[0].no, "6080401010948"); assert.equal(h.closed, "");
  assert.equal(M.parseHistory(page(NO(2), "別の会社"), NO(1)), null); assert.equal(M.parseHistory("<html>エラー</html>", NO(1)), null);
});
const R = (k, co, tel, mail = "", addr = "東京都千代田区") => ({ l: "L", k, co, tel, mail, addr });
const T1 = "03-3201-1111", H = (i, name, pref = "東京都", x = {}) => { const q = normName(name); return { no: NO(i), name, kind: "301", pref, city: "千代田区", closeDate: "", nkey: q.full, cls: q.cls, ...x }; };
const idxOf = (hs) => { const byKey = new Map(); for (const h of hs) byKey.set(h.nkey, [...(byKey.get(h.nkey) || []), h]); return { byKey, byKana: new Map() }; };
const solve = (rows, hs, hist) => { const g = M.buildGroups(rows), nos = M.numbersToRead(rows, g, idxOf(hs)); return { g, nos, out: M.judgeRenames(rows, g, new Map(hist.map((h) => [h.no, { closed: "", olds: [], merged: [], ...h }]))) }; };

await t("社名変更：支店名は残し、全角英字は半角に。電話の書き方が違っても同じ組", () => {
  const s = solve([R("a", "マルハニチロ畜産株式会社 札幌支店", T1), R("b", "Umios Hokkaido株式会社", "（03）3201 1111")], [H(1, "Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社")], [{ no: NO(1), name: "Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社", olds: [{ name: "マルハニチロ畜産株式会社", at: "2026-03-02" }] }]);
  assert.deepEqual([...s.nos], [NO(1)]); assert.equal(s.out.length, 1);
  assert.equal(s.out[0].st, "ok"); assert.equal(s.out[0].k, "a"); assert.equal(s.out[0].now, "Umios Hokkaido株式会社 札幌支店"); assert.equal(s.out[0].at, "2026-03-02");
});
await t("メールだけが同じ組も見る", () => {
  const s = solve([R("a", "株式会社旧名", "03-3201-2222", "A@x.jp"), R("b", "株式会社新名商会", "03-3201-3333", "a@x.jp ")], [H(1, "株式会社新名商会")], [{ no: NO(1), name: "株式会社新名商会", olds: [{ name: "株式会社旧名", at: "" }] }]);
  assert.equal(s.out[0].st, "ok"); assert.equal(s.out[0].kind, "mail");
});
await t("どちらも今の登記にある会社は、履歴を読まない・変えない", () => { const s = solve([R("a", "株式会社青空", T1), R("b", "株式会社みどり", T1)], [H(1, "株式会社青空"), H(2, "株式会社みどり")], []); assert.equal(s.nos.size, 0); assert.equal(s.out.length, 0); });
await t("履歴に載っていない別の会社は変えない（にじいろファーマの形）", () => { const s = solve([R("a", "オムニバスグループ", T1), R("b", "株式会社にじいろファーマ", T1)], [H(1, "株式会社にじいろファーマ")], [{ no: NO(1), name: "株式会社にじいろファーマ" }]); assert.equal(s.nos.size, 1); assert.equal(s.out.length, 0); });
await t("前の商号が、今は別の法人としてある（事業を移した形）→ split で変えない", () => {
  const s = solve([R("a", "株式会社山田製作", T1), R("b", "株式会社ヤマダグローバル", T1), R("c", "山田コーポ", T1)], [H(1, "株式会社ヤマダグローバル"), H(2, "株式会社山田製作")], [{ no: NO(1), name: "株式会社ヤマダグローバル", olds: [{ name: "株式会社山田製作", at: "" }] }]);
  assert.equal(s.out.find((x) => x.k === "a").st, "split");
});
await t("ホールディングスになった会社・合併で無くなった会社・法人格だけの違いは、社名変更にしない", () => {
  const s = solve([R("a", "凸版印刷株式会社", T1), R("b", "TOPPANホールディングス株式会社", T1), R("c", "株式会社ブルックマン", T1), R("d", "有限会社TOPPANホールディングス", T1)], [H(1, "ＴＯＰＰＡＮホールディングス株式会社")],
    [{ no: NO(1), name: "ＴＯＰＰＡＮホールディングス株式会社", olds: [{ name: "凸版印刷株式会社", at: "" }, { name: "有限会社ＴＯＰＰＡＮホールディングス", at: "" }], merged: [{ name: "令和5年静岡県125番地株式会社ブルックマン", no: NO(9), at: "" }] }]);
  assert.deepEqual(Object.fromEntries(s.out.map((x) => [x.k, x.st])), { a: "holding", c: "merged" });
});
await t("法人格の違う同じ名前は当てない（有限会社の履歴を株式会社に使わない）", () => { const s = solve([R("a", "株式会社旧名堂", T1), R("b", "株式会社新名堂", T1), R("c", "新名堂本舗", T1)], [H(1, "株式会社新名堂")], [{ no: NO(1), name: "株式会社新名堂", olds: [{ name: "有限会社旧名堂", at: "" }] }]); assert.equal(s.out.length, 0); });
await t("前の商号が同じ会社が2つ → many", () => { const o = [{ name: "株式会社元祖", at: "" }]; const s = solve([R("a", "株式会社元祖", T1), R("b", "株式会社東の家", T1), R("c", "株式会社西の家", T1)], [H(1, "株式会社東の家"), H(2, "株式会社西の家")], [{ no: NO(1), name: "株式会社東の家", olds: o }, { no: NO(2), name: "株式会社西の家", olds: o }]); assert.equal(s.out[0].st, "many"); });
await t("病院名・店名（法人格なし）は place で変えない。組合は変える。注記と区切りの記号は社名に入れない", () => {
  const s = solve([R("a", "明和病院", T1), R("b", "医療法人信和会", T1), R("c", "医療法人明和病院", T1), R("d", "北越後農業協同組合", "03-3201-5555"), R("e", "北新潟農業協同組合", "03-3201-5555"), R("f", "宇部興産コンサルタント株式会社/総務部", "03-3201-6666"), R("g", "UICコンサルタント株式会社", "03-3201-6666")],
    [H(1, "医療法人信和会"), H(2, "北新潟農業協同組合"), H(3, "ＵＩＣコンサルタント株式会社")],
    [{ no: NO(1), name: "医療法人信和会", olds: [{ name: "医療法人明和病院", at: "" }] }, { no: NO(2), name: "北新潟農業協同組合", olds: [{ name: "北越後農業協同組合", at: "" }] }, { no: NO(3), name: "ＵＩＣコンサルタント株式会社（外字が含まれています。）", olds: [{ name: "宇部興産コンサルタント株式会社", at: "" }] }]);
  const o = Object.fromEntries(s.out.map((x) => [x.k, [x.st, x.now]])); assert.equal(o.a[0], "place"); assert.equal(o.c[0], "ok"); assert.equal(o.d[0], "ok"); assert.deepEqual(o.f, ["ok", "UICコンサルタント株式会社 総務部"]);
});
await t("自社・テスト・仮の社名は見ない", () => assert.equal(M.buildGroups([R("a", "株式会社ネオキャリア", T1), R("b", "[[Unknown]]", T1), R("c", "株式会社青空", T1)]).length, 0));

// 現場の量（組に入る行は約4万・組は約1万）
await perf("4万行から組を作る", () => M.buildGroups(rowsOf(40000, (i) => R("k" + i, `株式会社試験${i % 3 ? "東" : "西"}${i}物産`, `03-3${String(200 + (i % 700)).padStart(3, "0")}-${String(1000 + (i >> 2) % 9000)}`))), { ms: 6000, block: 6000, runs: 1 });

let PGlite, Srv;
try { const req = createRequire(path.join(process.env.MCCALL_TEST_PGLITE || "dev/demo", "package.json")); ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href)); ({ PGLiteSocketServer: Srv } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href)); }
catch { console.log("（PGlite が無いので DB の試験は飛ばしました）"); }
if (PGlite) {
  const db = await PGlite.create(); const srv = new Srv({ db, port: PORT, host: "127.0.0.1", maxConnections: 20 }); await srv.start();
  { const w = console.warn, l = console.log; console.warn = console.log = () => {}; await (await import("../server/db.js")).initDb().catch(() => {}); console.warn = w; console.log = l; }
  await db.exec(`DROP TABLE IF EXISTS mochica_bales_rows, mochica_bales_lists CASCADE; CREATE TABLE mochica_bales_lists (list_key TEXT PRIMARY KEY, run_at TIMESTAMPTZ, status TEXT); CREATE TABLE mochica_bales_rows (list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, dup_of TEXT, PRIMARY KEY (list_key, row_key));
    INSERT INTO mochica_bales_lists VALUES ('A', '2026-12-01', 'done'), ('B', '2026-12-02', 'running');`);
  const add = (l, k, d, at = "2026-12-01", dup = null) => db.query(`INSERT INTO mochica_bales_rows VALUES ($1,$2,$3,$4,$5)`, [l, k, JSON.stringify(d), at, dup]);
  await add("A", "1", { companyName: "ニチロ畜産株式会社", companyTel1: "011-661-1111" }); await add("A", "2", { "会社情報：会社名": "Umios Hokkaido株式会社", "会社情報：電話": "0116611111" });
  await add("A", "3", { companyName: "ひとりの会社", companyTel1: "011-222-3333" }); await add("A", "4", { companyName: "前の回の会社", companyTel1: "011-661-1111" }, "2026-11-01"); await add("B", "5", { companyName: "取り込み中の会社", companyTel1: "011-222-3333" });
  await add("A", "6", { companyName: "重複の行", companyTel1: "011-222-3333" }, "2026-12-01", "3");
  await M.ensureRenameTables(); const k = normName("Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社");
  await db.query(`INSERT INTO mc_houjin (no, name, kind, pref, city, nkey, cls, close_date) VALUES ($1,'Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社','301','北海道','札幌市西区',$2,$3,'')`, [NO(1), k.full, k.cls]);
  let hits = 0; const fetchPage = async (no) => { hits++; return page(no, "Ｕｍｉｏｓ　Ｈｏｋｋａｉｄｏ株式会社", [ev("令和8年3月2日", "商号又は名称の変更", "マルハニチロ畜産株式会社"), ev("令和4年4月1日", "商号又は名称の変更", "ニチロ畜産株式会社")]); };
  await t("DB：読む前は left が残る → 読む → 社名変更1件。取り込み中・前の回・重複の行は見ない", async () => {
    assert.equal((await M.renameReport({ fresh: true })).left, 1);
    const r = await M.runRenameScan({ gap: 1, fetchPage }); assert.equal(r.done, true, r.note); assert.equal(hits, 1);
    const p = await M.renameReport({ st: "ok", fresh: true }); assert.equal(p.rows, 2); assert.equal(p.left, 0); assert.equal(p.total, 1); assert.equal(p.items[0].k, "1"); assert.equal(p.items[0].now, "Umios Hokkaido株式会社"); assert.equal(p.byCompanies.ok, 1);
  });
  await t("DB：2回目は読み直さない", async () => { await M.runRenameScan({ gap: 1, fetchPage }); assert.equal(hits, 1); });
  await t("DB：続けて読めないときは5回で止まる", async () => {
    await db.query(`DELETE FROM mc_houjin_hist`); for (let i = 2; i < 12; i++) { await add("A", "x" + i, { companyName: `株式会社新${i}号`, companyTel1: `03-3201-20${String(i).padStart(2, "0")}` }); await add("A", "y" + i, { companyName: `旧の${i}番屋`, companyTel1: `03-3201-20${String(i).padStart(2, "0")}` }); const z = normName(`株式会社新${i}号`); await db.query(`INSERT INTO mc_houjin (no, name, kind, pref, city, nkey, cls, close_date) VALUES ($1,$2,'301','東京都','港区',$3,$4,'')`, [NO(i), `株式会社新${i}号`, z.full, z.cls]); }
    let c = 0; const r = await M.runRenameScan({ gap: 1, fetchPage: async () => { c++; throw new Error("503"); } }); assert.equal(r.done, false); assert.equal(c, 5); assert.match(r.note, /続けて読めない/);
  });
  // ---- 書き換え（server/mcrenamefix.js）----
  const F = await import("../server/mcrenamefix.js"); const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  await db.exec(`DROP TABLE IF EXISTS mc_call_leads, mc_call_logs, mc_lead_keys, mc_sf_accts, mc_size, mc_mynavi CASCADE; ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS ng BOOLEAN;
    CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, src TEXT, src_key TEXT, company TEXT, phone TEXT, info JSONB, seg JSONB); CREATE TABLE mc_call_logs (id SERIAL, lead_id INT, apo_at TIMESTAMPTZ, undone BOOLEAN DEFAULT false);
    CREATE TABLE mc_lead_keys (kind TEXT, k TEXT, lead_id INT, PRIMARY KEY (kind, k)); CREATE TABLE mc_sf_accts (id TEXT PRIMARY KEY, name TEXT, ckey TEXT, status TEXT);
    CREATE TABLE mc_size (ckey TEXT PRIMARY KEY, company TEXT, employees INT, at TIMESTAMPTZ DEFAULT now()); CREATE TABLE mc_mynavi (ckey TEXT PRIMARY KEY, company TEXT, data JSONB);
    INSERT INTO mc_size VALUES ('ニチロ畜産', 'ニチロ畜産株式会社', 150); INSERT INTO mc_mynavi VALUES ('ニチロ畜産', 'ニチロ畜産株式会社', '{"status":"listed"}'), ('umioshokkaido', 'Umios', '{"status":"新しい調べ"}');
    INSERT INTO mc_call_leads (src, src_key, company, phone, info, seg) VALUES ('bales', 'A|1', 'ニチロ畜産株式会社', '011-661-1111', '{"web":"https://x.example"}', '{"ckey":"ニチロ畜産","source":"展示会"}'), ('bales', 'A|b1', '旧の禁止社', '03-3201-7001', NULL, NULL), ('csv', 'z', 'ニチロ畜産株式会社', '1', NULL, NULL);
    INSERT INTO mc_sf_accts VALUES ('1', '旧の商談中', '旧の商談中', '商談進行中');`);
  const it = (k, co, now) => ({ st: "ok", l: "A", k, co, now, no: NO(1), at: "2026-03-02" });
  for (const [k, co] of [["b1", "旧の禁止社"], ["b2", "旧の商談中"], ["b3", "旧のシート"], ["b4", "旧の予定"], ["b5", "旧の予定 支店"], ["b6", "人が直した社名"]]) await add("A", k, { companyName: co, companyTel1: "03-3201-7001", memo: "残す" });
  await db.query(`UPDATE mochica_bales_rows SET ng = true WHERE row_key = 'b3'`);
  await db.query(`INSERT INTO mc_call_leads (src, src_key, company) VALUES ('csv', 'y', '旧の予定')`); await db.query(`INSERT INTO mc_call_logs (lead_id, apo_at) SELECT id, now() + interval '3 days' FROM mc_call_leads WHERE company = '旧の予定'`);
  const { addApproachBans, mcBalesFindRows } = await import("../server/db.js"); await addApproachBans([{ company: "旧の禁止社", reason: "試験" }], "t");
  const items = [it("1", "ニチロ畜産株式会社", "Umios Hokkaido株式会社"), it("b1", "旧の禁止社", "新の会社1"), it("b2", "旧の商談中", "新の会社2"), it("b3", "旧のシート", "新の会社3"), it("b4", "旧の予定", "新の会社4"), it("b6", "読んだときの社名", "新の会社6")];
  const keysOf = ({ company, phone }) => [{ kind: "tel", k: `${company}|${phone}` }];
  await t("下見：何も書かない・守りに当たる4社は止める・人が直した行は外す", async () => {
    const r = await F.applyRenames({ items, leadKeysOf: keysOf }); assert.equal(r.companies, 1); assert.equal(r.rows, 1); assert.equal(r.leads, 1); assert.equal(r.holdCompanies, 4); assert.equal(r.changedMeanwhile, 1);
    assert.deepEqual(Object.values(r.holdWhy), [1, 1, 1, 1]); assert.equal((await one(`SELECT data->>'companyName' AS c FROM mochica_bales_rows WHERE row_key = '1'`)).c, "ニチロ畜産株式会社");
  });
  await t("確定：行・リード・証拠・鍵が新しい社名に。旧社名は残る。CSV のリードとほかの項目は触らない", async () => {
    const r = await F.applyRenames({ dry: false, run: "rename-t1", by: "t", items, leadKeysOf: keysOf }); assert.equal(r.rowsDone, 1); assert.equal(r.leadsDone, 1);
    const d = (await one(`SELECT data AS d FROM mochica_bales_rows WHERE row_key = '1'`)).d; assert.equal(d.companyName, "Umios Hokkaido株式会社"); assert.equal(d.nameWas, "ニチロ畜産株式会社"); assert.equal(d.companyTel1, "011-661-1111");
    const l = await one(`SELECT company, info, seg FROM mc_call_leads WHERE src_key = 'A|1'`); assert.equal(l.company, "Umios Hokkaido株式会社"); assert.equal(l.info.nameWas, "ニチロ畜産株式会社"); assert.equal(l.info.web, "https://x.example"); assert.equal(l.seg.ckey, "umioshokkaido"); assert.equal(l.seg.source, "展示会");
    assert.equal((await one(`SELECT employees AS e FROM mc_size WHERE ckey = 'umioshokkaido'`)).e, 150); assert.equal((await one(`SELECT count(*)::int AS n FROM mc_size`)).n, 2);
    assert.equal((await one(`SELECT data->>'status' AS s FROM mc_mynavi WHERE ckey = 'umioshokkaido'`)).s, "新しい調べ");   // もうある調べは上書きしない
    assert.equal((await one(`SELECT company AS c FROM mc_call_leads WHERE src_key = 'z'`)).c, "ニチロ畜産株式会社"); assert.equal((await one(`SELECT data->>'companyName' AS c FROM mochica_bales_rows WHERE row_key = 'b1'`)).c, "旧の禁止社"); assert.equal((await one(`SELECT count(*)::int AS n FROM mc_lead_keys`)).n, 1);
  });
  await t("2回目は何も変わらない", async () => { const r = await F.applyRenames({ dry: false, run: "rename-t2", by: "t", items, leadKeysOf: keysOf }); assert.equal(r.rowsDone, 0); assert.equal(r.leadsDone, 0); });
  await t("戻す：元の社名に戻り、足した項目と鍵も消える。直したあとに人が変えた社名は触らない", async () => {
    await db.query(`UPDATE mc_call_leads SET company = '人が直した' WHERE src_key = 'A|1'`);
    const r = await F.undoRenames("rename-t1"); assert.equal(r.rows, 1); assert.equal(r.leads, 0);
    const d = (await one(`SELECT data AS d FROM mochica_bales_rows WHERE row_key = '1'`)).d; assert.deepEqual(d, { companyName: "ニチロ畜産株式会社", companyTel1: "011-661-1111" });
    assert.equal((await one(`SELECT company AS c FROM mc_call_leads WHERE src_key = 'A|1'`)).c, "人が直した"); assert.equal((await one(`SELECT count(*)::int AS n FROM mc_lead_keys`)).n, 0); assert.equal((await F.undoRenames("rename-t1")).rows, 0);
  });
  await t("まだ読み終わっていないときは直さない", async () => { await db.query(`DELETE FROM mc_houjin_hist`); const r = await F.applyRenames({ dry: false, run: "rename-t3" }); assert.equal(r.ok, false); assert.ok(r.left > 0); });
  {
    await db.exec(`TRUNCATE mc_rename_log; DELETE FROM mochica_bales_rows; INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT 'A', 'p' || i, jsonb_build_object('companyName', '旧会社' || i, 'companyTel1', '03-3201-1111', 'x', repeat('あ', 800)), '2026-12-01' FROM generate_series(1, 5000) i;
      INSERT INTO mc_call_leads (src, src_key, company, phone) SELECT 'bales', 'A|p' || i, '旧会社' || i, '0332011111' FROM generate_series(1, 1500) i;`);
    const many = Array.from({ length: 5000 }, (_, i) => it("p" + (i + 1), "旧会社" + (i + 1), "新会社" + (i + 1)));
    await perf("5,000行を直す（裏で動く・200行ずつ）", async () => { const r = await F.applyRenames({ dry: false, run: "rename-p", by: "t", items: many, leadKeysOf: keysOf }); assert.equal(r.rowsDone, 5000); assert.equal(r.leadsDone, 1500); }, { ms: 60000, block: 60000, runs: 1 });
    await t("旧社名でも新しい社名でも検索で見つかる。戻した行は旧社名の控えでは出さない", async () => {
      const f = async (w) => (await mcBalesFindRows({ co: [`%${w}%`] })).rows.map((r) => r.company);
      assert.deepEqual(await f("旧会社4999"), ["新会社4999"]); assert.deepEqual(await f("新会社4999"), ["新会社4999"]); assert.deepEqual(await f("どこにも無い"), []);
      await db.query(`UPDATE mc_rename_log SET undone = true`); assert.deepEqual(await f("旧会社4999"), []);
    });
  }
}
console.log(`\n${n} ok / ${ng} NG`); process.exit(ng ? 1 : 0);
