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
}
console.log(`\n${n} ok / ${ng} NG`); process.exit(ng ? 1 : 0);
