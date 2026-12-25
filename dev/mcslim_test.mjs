// 法人番号の表のしぼり込み（mchoujin.js narrowHoujin）・人が決めた番号の持ち主（mcentity.js picks）・SF の取引先の読み方（mcsfsync.js sfAcctPhones）・
// 有価証券報告書の関係会社の読み方（mcedinet.js）の試験（2026-12-24）。DB・通信なし。  使い方：node dev/mcslim_test.mjs
import assert from "node:assert/strict";
process.env.DATABASE_URL = ""; process.env.SESSION_SECRET ||= "test";
const H = await import("../server/mchoujin.js"), E = await import("../server/mcentity.js"), S = await import("../server/mcsfsync.js"), D = await import("../server/mcedinet.js"), N = await import("../server/mcnorm.js");
let n = 0, bad = 0; const t = async (name, fn) => { try { await fn(); n++; console.log("ok  " + name); } catch (e) { bad++; console.log("NG  " + name + "\n    " + String(e.stack).split("\n").slice(0, 6).join("\n    ")); } };
let seed = 7; const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % k; };
const PREF = ["東京都", "大阪府", "北海道", "愛知県", "福岡県"], CITY = ["港区", "北区", "中央区", "緑区"], LEGAL = ["株式会社", "有限会社", "合同会社", ""], TEL = ["03-3201-", "06-6201-", "011-201-", "052-201-", "092-201-", "0120-20"];
const hrec = (no, name, pref, city, closeDate = "", kana = "") => { const k = H.recOf(Object.assign(new Array(30).fill(""), { 1: String(no), 6: name, 9: pref, 10: city, 18: closeDate, 28: kana })); return k; };

await t("しぼっても、どの行の突き合わせの答えも変わらない（でたらめに作った 6000法人・3000行で、組み立ての結果まで同じ）", async () => {
  const recs = []; for (let i = 0; i < 6000; i++) recs.push(hrec(1000000000000 + i, LEGAL[rnd(3)] + "山川商事".slice(0, 2) + ["", "工業", "テック"][rnd(3)] + rnd(60), PREF[rnd(5)], CITY[rnd(4)], rnd(5) ? "" : "2020-01-01", rnd(4) ? "" : "ヤマカワ"));
  recs.push(hrec(2000000000001, "株式会社山河", "東京都", "港区", "", "サクラ"), hrec(2000000000002, "株式会社佐倉", "大阪府", "北区", "", "サクラ"));
  const rows = []; for (let i = 0; i < 3000; i++) rows.push({ id: String(i + 1), co: i % 500 === 0 ? "サクラ" : LEGAL[rnd(4)] + "山川" + ["", "工業", "テック"][rnd(3)] + rnd(70) + (rnd(8) ? "" : " 大阪支店"), tel: rnd(4) ? TEL[rnd(6)] + String(1000 + rnd(900)) : "", url: "", addr: rnd(3) ? "" : PREF[rnd(5)] + (rnd(2) ? CITY[rnd(4)] : ""), neg: false, at: 0 });
  const looks = H.lookupsOf(rows), r = await H.narrowHoujin(recs, looks, ["1000000000005", "9999999999999"]);
  assert.equal(r.diff, 0); assert.ok(r.keep.length < recs.length, `${r.keep.length}`); assert.equal(r.refsMissing, 1); assert.ok(r.keep.some((h) => h.no === "1000000000005"), "いま使っている法人は残す");
  const a = await E.buildEntities(rows, { houjin: recs }), b = await E.buildEntities(rows, { houjin: r.keep });
  assert.deepEqual(b.corps.map((c) => [c.no, c.rows.length]), a.corps.map((c) => [c.no, c.rows.length])); assert.deepEqual(b.phones, a.phones); assert.deepEqual(b.open, a.open);
  for (const k of ["rowsMatched", "many", "none", "far", "byHow"]) assert.deepEqual(b.stats.houjin[k], a.stats.houjin[k], k);
  console.log(`      ${recs.length}法人 → ${r.keep.length}法人・組 ${looks.size}`);
});
await t("突き合わせていない組は決めない（しぼった表で「全国で1つ」と読み違えない）", () => {
  const h = hrec(1, "", "", ""); assert.equal(h, null);
  const only = hrec(1000000000001, "株式会社山川", "東京都", "港区"), idx = { byKey: new Map([[only.nkey, [only]]]), byKana: new Map() };
  const q = [N.normName("株式会社山川"), N.normAddress(""), N.normPhone("")];
  assert.equal(H.matchHoujin(...q, idx).st, "ok"); assert.equal(H.matchHoujin(...q, { ...idx, seen: { has: () => false } }).st, "new"); assert.equal(H.matchHoujin(...q, { ...idx, seen: { has: (k) => k === H.lookKey(...q) } }).st, "ok");
});
const R = (id, co, tel = "03-3201-6666", more = {}) => ({ id, co, tel, url: "", addr: "", neg: false, at: 0, ...more });
await t("人が決めた持ち主は、行の数・SF・グループより強い。行が無くなっても法人番号・社名で引き継ぐ。候補にもう無ければ使わない", async () => {
  const rows = [R("1", "株式会社東山"), R("2", "株式会社東山"), R("3", "株式会社東山"), R("4", "株式会社西山")];
  const own = async (o) => { const b = await E.buildEntities(rows, o); const p = b.phones.find((x) => x.tel === "0332016666"); return [p && b.corps[b.sites[p.site].corp].name, p && p.how, b.stats.phonesShared.picksLost]; };
  assert.deepEqual(await own({}), ["株式会社東山", "rows", 0]);
  assert.deepEqual(await own({ picks: [{ tel: "0332016666", i: 3, no: "", core: "" }], sfRecs: [{ company: "東山", phones: ["0332016666"] }] }), ["株式会社西山", "person", 0]);
  assert.deepEqual(await own({ picks: [{ tel: "0332016666", i: undefined, no: "", core: N.normName("株式会社西山").core }] }), ["株式会社西山", "person", 0]);
  assert.deepEqual(await own({ picks: [{ tel: "0332016666", i: undefined, no: "", core: "ホカ" }] }), ["株式会社東山", "rows", 1]);
});
await t("有価証券報告書の親子は、社名が似ていなくても関係になり、代表番号の持ち主の根拠にもなる。県の違う同じ社名・同じ社名が2社のときは使わない", async () => {
  const hs = [hrec(1000000000001, "株式会社大空", "東京都", "港区"), hrec(1000000000002, "株式会社みずほ食品", "東京都", "港区")];
  const rows = [R("1", "株式会社大空"), R("2", "株式会社みずほ食品")];
  const b = await E.buildEntities(rows, { houjin: hs, edinet: [{ jcn: "1000000000001", name: "株式会社みずほ食品", addr: "東京都港区", kind: "sub" }] });
  assert.equal(b.phones[0].how, "group"); assert.equal(b.corps[b.sites[b.phones[0].site].corp].name, "株式会社大空"); assert.ok(b.rels.some((r) => r.src === "edinet" && r.kind === "parent" && b.corps[r.p].name === "株式会社大空"));
  const c = await E.buildEntities(rows, { houjin: hs, edinet: [{ jcn: "1000000000001", name: "株式会社みずほ食品", addr: "大阪市北区", kind: "sub" }, { jcn: "5000000000000", name: "株式会社大空", addr: "", kind: "sub" }] });
  assert.equal(c.open.length, 1); assert.deepEqual(c.stats.relations.edinet, { rows: 2, filerOutside: 1, notFound: 1, many: 0, used: 0 });
});
await t("SF の取引先：2000件ずつ読み、要る番号だけを持つ・回数を数える・上限を超えたら失敗にする・人がいなければ呼ばない", async () => {
  const all = Array.from({ length: 4500 }, (_, i) => ({ Id: "001" + String(i).padStart(12, "0"), Name: "会社" + i, Phone: "03-3201-" + String(i).padStart(4, "0") }));
  const query = async (o, soql) => { assert.match(soql, /FROM Account WHERE Phone != null/); const m = soql.match(/Id > '(\w+)'/); return { records: all.filter((r) => !m || r.Id > m[1]).slice(0, 2000) }; };
  const r = await S.sfAcctPhones("a", (p) => /3201-000[12]$/.test(p), { query }); assert.equal(r.calls, 3); assert.equal(r.read, 4500); assert.deepEqual(r.recs.map((x) => x.company), ["会社1", "会社2"]);
  await assert.rejects(() => S.sfAcctPhones("a", () => true, { query, maxCalls: 2 }), /上限/); await assert.rejects(() => S.sfAcctPhones("", () => true, { query }), /いません/);
});
await t("電話で分かる親子：持ち主が SF や人の決めで決まっても、会社どうしの関係は残る", async () => {
  const rows = [["青空商事株式会社", 1], ["青空商事東北株式会社", 2]].map(([co, at], i) => ({ id: String(i + 1), co, tel: "03-3201-5555", url: "", addr: "", neg: false, at }));
  const go = async (o) => { const b = await E.buildEntities(rows, { houjin: [], ...o }); return [b.phones[0].how, 0, b.rels.map((r) => [r.src, r.kind, rows[b.corps[r.p].rep].co, rows[b.corps[r.c].rep].co])]; };
  const base = await go({}); assert.equal(base[0], "group"); assert.equal(base[2].length, 1); assert.equal(base[2][0][0], "phone");
  const sf = await go({ sfRecs: [{ company: "青空商事東北株式会社", phones: ["0332015555"] }] }); assert.equal(sf[0], "sf"); assert.deepEqual(sf[2], base[2], "SF で決まっても関係は同じ");
  const pk = await go({ picks: [{ tel: "0332015555", i: 1, no: "", core: "" }] }); assert.equal(pk[0], "person"); assert.deepEqual(pk[2], base[2], "人が決めても関係は同じ");
});
await t("関係会社の表：見出しで種類を分け、注記・結合したセル・「その他〇社」・続きの部分を読み分ける", () => {
  const html = `<ix:nonNumeric continuedAt="c1" name="jpcrp_cor:OverviewOfAffiliatedEntitiesTextBlock"><h3>４【関係会社の状況】</h3><p>(1) 親会社</p>
   <table><tr><th>名称</th><th>住所</th><th>資本金</th></tr><tr><td>大親株式会社（注）２</td><td>東京都<br/>千代田区</td><td>100</td></tr></table><p>(2) 連結子会社</p>
   <table><tr><td rowspan="2">名称</td><td rowspan="2">住所</td><td colspan="2">関係内容</td></tr><tr><td>役員</td><td>資金</td></tr>
   <tr><td><p>株式会社<br/>子会社一号 ※１</p></td><td rowspan="2">大阪市北区</td><td>有</td><td>無</td></tr><tr><td>有限会社二号</td><td>有</td><td>無</td></tr><tr><td>その他35社</td><td></td><td></td><td></td></tr>
   <tr><td colspan="4">（持分法適用関連会社）</td></tr><tr><td>三号 株式会社</td><td>福岡県</td><td></td><td></td></tr></table></ix:nonNumeric><p>関係の無い文</p>
   <ix:continuation id="c1"><table><tr><td><p>（その他の関係会社）</p><p>四号株式会社</p></td><td>愛知県</td></tr></table></ix:continuation>`;
  assert.deepEqual(D.parseAffiliates(D.affiliateBlock(html)), [
    { name: "大親株式会社", addr: "東京都千代田区", kind: "parent" }, { name: "株式会社子会社一号", addr: "大阪市北区", kind: "sub" }, { name: "有限会社二号", addr: "", kind: "sub" },
    { name: "三号 株式会社", addr: "福岡県", kind: "aff" }, { name: "四号株式会社", addr: "愛知県", kind: "aff" }]);
  assert.equal(D.affiliateBlock("<p>無い</p>"), ""); assert.deepEqual(D.parseAffiliates(""), []);
});
await t("EDINET：キーは通信の失敗の文に出ない・キーがだめなら止まる", async () => {
  assert.equal(D.edinetKeyOn(), false); assert.equal((await D.importEdinet({ force: true })).done, false);
  const real = globalThis.fetch, key = "kagi-no-atai-1"; process.env.EDINET_API_KEY = key;
  try {
    globalThis.fetch = async (u) => { assert.ok(String(u).includes(key)); throw new Error("fetch failed " + u); };
    await assert.rejects(D.ask("documents.json", {}, { json: true }), (e) => /つながりません/.test(e.message) && !e.message.includes(key));
    globalThis.fetch = async () => new Response(JSON.stringify({ StatusCode: 401, message: "Access denied" }), { headers: { "content-type": "application/json" } });
    await assert.rejects(D.ask("documents.json", {}, { json: true }), (e) => e instanceof D.EdinetStop && /キーが使えません/.test(e.message) && !e.message.includes(key));
  } finally { globalThis.fetch = real; delete process.env.EDINET_API_KEY; }
});
console.log(`\n${n}件 ok / ${bad}件 NG`); process.exit(bad ? 1 : 0);
