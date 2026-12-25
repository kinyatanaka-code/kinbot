// 会社データの正規化ルール（mcnorm.js）と、法人・事業所・電話の持ち主・関係の組み立て（mcentity.js の buildEntities・matchHoujin）の試験（2026-12-14）
//   DB も外も使わない。使い方：node dev/mcnorm_test.mjs
import assert from "node:assert/strict";
import * as N from "../server/mcnorm.js";
import * as RB from "../server/mcrebuild.js";
import { buildEntities, matchHoujin } from "../server/mcentity.js";
import { recOf, COL } from "../server/mchoujin.js";

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); } }
const nm = (s) => N.normName(s);

// ---------------- 会社名 ----------------
await t("法人格：前株・後株・かっこの略し方・相互会社・英字", () => {
  assert.deepEqual([nm("(株)青空商事").legal, nm("(株)青空商事").legalPos, nm("(株)青空商事").body], ["株式会社", "pre", "青空商事"]);
  assert.deepEqual([nm("青空商事(株)").legalPos, nm("青空商事(株)").core], ["post", "青空商事"]);
  assert.equal(nm("株式会社青空商事").core, nm("青空商事株式会社").core);
  assert.equal(nm("（株）青空商事").core, "青空商事");
  assert.equal(nm("住友生命保険相互会社").legal, "相互会社"); assert.equal(nm("住友生命保険相互会社").core, "住友生命保険");
  assert.equal(nm("有限会社 ミナト").cls, "yk"); assert.equal(nm("株式会社ミナト").cls, "kk");
  assert.equal(nm("Sony Co.,Ltd.").core, "sony");
});
await t("表記ゆれ：全角半角・空白・旧字体・小さいかな・ひらがな", () => {
  assert.equal(nm("ＡＢＣ　株式会社").core, "abc");
  assert.equal(nm("株式会社髙島屋").core, nm("株式会社高島屋").core);
  assert.equal(nm("キャノン株式会社").core, nm("キヤノン株式会社").core);
  assert.equal(N.foldText("むさしの"), N.foldText("ムサシノ"));
});
await t("事業所・部署を切り出す（支店・営業所・県本部・病院・コース）", () => {
  const a = nm("株式会社山田製作所 大阪支店"); assert.equal(a.core, "山田製作所"); assert.deepEqual([a.site.label, a.site.kind], ["大阪支店", "支店"]);
  const b = nm("山田製作所東京営業所"); assert.equal(b.core, "山田製作所"); assert.equal(b.site.kind, "営業所");
  const c = nm("全国共済農業協同組合連合会宮崎県本部"); assert.equal(c.core, "全国共済農業協同組合連合会"); assert.equal(c.site.label, "宮崎県本部");
  const d = nm("医療法人社団 青葉会 青葉病院"); assert.equal(d.core, "青葉会"); assert.equal(d.site.kind, "病院・診療所");
  const e = nm("株式会社マイナビ(ITコース)"); assert.equal(e.core, "マイナビ"); assert.equal(e.site.kind, "部署・コース");
});
await t("法人格の前の番号・飾り（「1株式会社 …」「祝株式会社…」）は前株とみなす・特定医療法人・社会医療法人社団", () => {
  const a = nm("1株式会社 ホテルニューアワジ"); assert.equal(a.legalPos, "pre"); assert.equal(a.core, N.foldText("ホテルニューアワジ")); assert.equal(a.site, null);
  assert.equal(nm("祝株式会社ミヤチク").core, N.foldText("ミヤチク"));
  assert.equal(nm("2. 株式会社コスモス薬品").core, N.foldText("コスモス薬品"));
  const b = nm("特定医療法人社団 三光会 誠愛リハビリテーション病院"); assert.equal(b.legal, "特定医療法人社団"); assert.equal(b.core, N.foldText("三光会"));
  assert.equal(nm("社会医療法人社団埼玉巨樹の会").core, N.foldText("埼玉巨樹の会"));
  assert.equal(nm("山田株式会社 東京支店").legalPos, "post"); assert.equal(nm("ABC株式会社").core, "abc");
});
await t("法人番号の名前の鍵（houjinKey）は付け足しまで含む・法人格の組を持つ", () => {
  const k = N.houjinKey("株式会社山田製作所"); assert.equal(k.full, "山田製作所"); assert.equal(k.cls, "kk");
});

// ---------------- 電話 ----------------
await t("電話：種類を見分ける（固定・フリーダイヤル・携帯・IP・海外）", () => {
  const f = N.normPhone("03-3201-1111"); assert.deepEqual([f.key, f.kind, f.valid], ["0332011111", "fixed", true]); assert.deepEqual(f.prefs, ["東京都"]);
  assert.equal(N.normPhone("0120-444-555").kind, "free");
  assert.equal(N.normPhone("090-3456-7812").kind, "mobile");
  assert.equal(N.normPhone("050-5555-6666").kind, "ip");
  assert.equal(N.normPhone("+1 415 555 0100").kind, "intl");
});
await t("電話：+81・先頭の0落ち・内線・FAX・2つ書き", () => {
  assert.equal(N.normPhone("+81 3-3201-1111").key, "0332011111");
  const z = N.normPhone("3-3201-1111"); assert.equal(z.key, "0332011111"); assert.equal(z.fixed0, true);
  assert.equal(N.normPhone("03-3201-1111 内線123").ext, "123");
  assert.equal(N.normPhone("06-6201-2222 FAX 06-6201-2223").key, "0662012222");
  assert.deepEqual(N.normPhone("03-3201-1111／03-3201-2222").others, ["0332012222"]);
});
await t("電話：桁の誤り・見本の番号は外す（valid=false と理由）", () => {
  for (const s of ["0000000000", "03-1234-5678", "12345", "03-3201-111"]) { const p = N.normPhone(s); assert.equal(p.valid, false, s); assert.ok(p.why, s); assert.equal(p.key, "", s); }
});

// ---------------- ドメイン・住所 ----------------
await t("ドメイン：www・サブドメインをそろえ、フリーメール・求人サイト・貸しサーバを外す", () => {
  assert.equal(N.normDomain("https://www.foo.co.jp/x").domain, "foo.co.jp");
  assert.equal(N.normDomain("sub.foo.co.jp").domain, "foo.co.jp");
  assert.equal(N.normDomain("info@foo.co.jp").domain, "foo.co.jp");
  assert.equal(N.normDomain("gmail.com").usable, false); assert.equal(N.normDomain("gmail.com").kind, "free");
  assert.equal(N.normDomain("https://tenshoku.mynavi.jp/a").usable, false);
  assert.equal(N.normDomain("kono.i-note.jp").usable, false);
  assert.equal(N.normDomain("city.chiyoda.lg.jp").domain, "city.chiyoda.lg.jp");
});
await t("住所：都道府県と市区町村（都道府県を省いた政令市も読む）", () => {
  assert.deepEqual(N.normAddress("東京都千代田区丸の内1-1"), { pref: "東京都", city: "千代田区" });
  assert.deepEqual(N.normAddress("大阪市北区梅田1-1"), { pref: "大阪府", city: "大阪市" });
  assert.deepEqual(N.normAddress("○○"), { pref: "", city: "" });
  assert.equal(N.sameCity("大阪市北区", "大阪市"), true); assert.equal(N.sameCity("港区", "千代田区"), false); assert.equal(N.sameCity("千代田区", ""), null);
});
await t("段階2と同じ答え（除外ドメインの一覧・blockedDomain・urlHost は mcnorm.js の1か所）", () => {
  assert.equal(RB.BLOCK_DOMAINS, N.BLOCK_DOMAINS); assert.equal(RB.BLOCK_DOMAINS.length, 110);
  assert.equal(RB.blockedDomain("tenshoku.mynavi.jp"), true); assert.equal(RB.urlHost("https://www.foo.co.jp/a"), "foo.co.jp");
  assert.ok(N.RULES_SUMMARY.length >= 6);
});

// ---------------- 法人番号の突き合わせ ----------------
const H = (no, name, pref, city, extra = {}) => { const k = N.houjinKey(name); return { no, name, pref, city, nkey: k.full, cls: k.cls, kkey: "", closeDate: null, successor: "", ...extra }; };
const idxOf = (hs) => { const byKey = new Map(), byKana = new Map(); for (const h of hs) { if (!byKey.has(h.nkey)) byKey.set(h.nkey, []); byKey.get(h.nkey).push(h); } return { byKey, byKana }; };
await t("法人番号：社名＋都道府県・市区町村で1つに決まる／候補が複数／見つからない／閉鎖済みは後回し", () => {
  const idx = idxOf([H("1000000000001", "株式会社さくら工業", "東京都", "港区"), H("1000000000002", "株式会社さくら工業", "大阪府", "大阪市北区"), H("1000000000003", "株式会社さくら工業", "東京都", "千代田区"),
    H("1000000000004", "有限会社ひかり", "愛知県", "名古屋市中区"), H("1000000000005", "株式会社ひかり", "愛知県", "名古屋市中区", { closeDate: "2020-01-01" }), H("1000000000006", "株式会社ひかり", "愛知県", "豊田市")]);
  const m = (name, addr, tel) => matchHoujin(N.normName(name), N.normAddress(addr), N.normPhone(tel), idx);
  assert.equal(m("株式会社さくら工業", "東京都港区芝1-1", "").h.no, "1000000000001");
  assert.equal(m("さくら工業(株)", "大阪市北区梅田", "").h.no, "1000000000002");
  const a6 = m("株式会社さくら工業", "", "06-6201-2222"); assert.equal(a6.h.no, "1000000000002", "06 は大阪府と兵庫県。その中の候補は大阪府の1つ"); assert.equal(a6.how, "社名＋市外局番");
  assert.equal(m("株式会社さくら工業", "東京都", "").st, "many");
  assert.equal(m("株式会社さくら工業", "", "").st, "many");
  assert.equal(m("株式会社どこにも無い", "東京都港区", "").st, "none");
  assert.equal(m("株式会社ひかり", "愛知県", "").h.no, "1000000000006", "閉鎖していない法人を先にする");
  assert.equal(m("有限会社ひかり", "愛知県", "").h.no, "1000000000004", "法人格の組でしぼる");
});

// ---------------- 組み立て ----------------
const HJ = [
  H("2000000000001", "株式会社山田製作所", "東京都", "千代田区"),
  H("2000000000002", "株式会社ミナトホールディングス", "東京都", "港区"),
  H("2000000000003", "株式会社ミナト", "東京都", "港区"),
  H("2000000000004", "株式会社旧名商事", "東京都", "新宿区", { closeDate: "2024-04-01", successor: "2000000000005" }),
  H("2000000000005", "株式会社新名商事", "東京都", "新宿区"),
];
const D = 86400e3, T0 = Date.parse("2026-12-01");
const ROWS = [
  /* 0 */ { co: "株式会社山田製作所", tel: "03-3201-1111", addr: "東京都千代田区丸の内1-1", url: "https://www.yamada-ss.co.jp/", at: T0 },
  /* 1 */ { co: "山田製作所", tel: "03-3201-1111", at: T0 },                                    // 法人格なし・同じ電話 → 同じ法人
  /* 2 */ { co: "株式会社山田製作所 大阪支店", tel: "06-6201-2222", addr: "大阪府大阪市北区", at: T0 },   // 同じ法人の別の事業所
  /* 3 */ { co: "", tel: "03-3201-1111", at: T0 },                                               // 会社名の無い行 → 電話で山田製作所
  /* 4 */ { co: "株式会社青空商事", tel: "03-3201-3333", at: T0 + 3 * D },
  /* 5 */ { co: "株式会社青空商事", tel: "03-3201-3333", at: T0 + 2 * D },
  /* 6 */ { co: "株式会社みどり物産", tel: "03-3201-3333", at: T0 },                             // 行の数と新しさで青空商事が持ち主
  /* 7 */ { co: "株式会社北山", tel: "03-3201-4444", at: T0, neg: true },                        // 架電で「番号違い」
  /* 8 */ { co: "株式会社南川", tel: "03-3201-4444", at: T0 },
  /* 9 */ { co: "株式会社ミナトホールディングス", tel: "03-3201-5555", url: "https://minato.co.jp/", at: T0 },
  /* 10 */ { co: "株式会社ミナト", tel: "03-3201-5555", url: "https://www.minato.co.jp/", at: T0 },   // グループの代表番号 → 持株会社
  /* 11 */ { co: "株式会社甲商事", tel: "0120-444-555", at: T0 }, { co: "株式会社乙商事", tel: "0120-444-555", at: T0 }, { co: "株式会社丙商事", tel: "0120-444-555", at: T0 },
  /* 14 */ { co: "株式会社丁商事", tel: "0120-444-555", at: T0 }, { co: "株式会社戊商事", tel: "0120-444-555", at: T0 },   // 5社で共有 → 決めきれない
  /* 16 */ { co: "株式会社東山", tel: "03-3201-6666", at: T0 }, { co: "株式会社西山", tel: "03-3201-6666", at: T0 },   // 差がつかない → 決めきれない
  /* 18 */ { co: "株式会社春風", tel: "03-3201-7777", at: T0 }, { co: "株式会社秋風", tel: "03-3201-7777", at: T0 },   // SF に春風の番号
  /* 20 */ { co: "ネオキャリア", tel: "03-3201-8888", at: T0 }, { co: "株式会社お客", tel: "03-3201-8888", at: T0 },   // 自社の番号
  /* 22 */ { co: "株式会社旧名商事", tel: "03-3201-9991", at: T0 }, { co: "株式会社新名商事", tel: "03-3201-9992", at: T0 },   // 合併の承継
  /* 24 */ { co: "株式会社北山", tel: "03-3201-4445", at: T0 },
].map((r, i) => ({ id: String(i + 1), url: "", addr: "", neg: false, ...r }));
const b = await buildEntities(ROWS, { houjin: HJ, sfRecs: [{ company: "株式会社春風", phones: ["0332017777"] }], oldCompanyOfRow: (i) => (i < 3 ? "A" : String(i)) });
const corpOfRow = (i) => b.corps[b.corpOf[i]];
const telOwner = (tel) => { const p = b.phones.find((x) => x.tel === tel); return p ? b.corps[b.sites[p.site].corp] : null; };
await t("組み立て：1つの電話番号は1つの事業所（＝1法人）だけ", () => {
  const tels = b.phones.map((p) => p.tel); assert.equal(new Set(tels).size, tels.length);
  for (const o of b.open) assert.ok(!tels.includes(o.tel), "決めきれない番号は mc_phone に入れない");
});
await t("組み立て：法人番号で同定し、同じ法人の行・支店は1つの法人の別の事業所", () => {
  const c = corpOfRow(0); assert.equal(c.no, "2000000000001");
  assert.equal(corpOfRow(1), c); assert.equal(corpOfRow(2), c); assert.equal(corpOfRow(3), c, "会社名の無い行も電話で山田製作所へ");
  assert.notEqual(b.siteOf[0], b.siteOf[2]); assert.equal(b.sites[b.siteOf[2]].kind, "支店"); assert.equal(b.sites[b.siteOf[2]].pref, "大阪府");
  assert.equal(b.sites[b.siteOf[0]].skey, ""); assert.equal(b.sites[b.siteOf[0]].city, "千代田区");
  assert.equal(telOwner("0662012222"), c);
});
await t("組み立て：持ち主の決め方（行の数と新しさ・架電の番号違い・グループの代表・SF・自社）と、外した行", () => {
  assert.equal(telOwner("0332013333").name, "株式会社青空商事"); assert.equal(b.phones.find((x) => x.tel === "0332013333").how, "rows");
  assert.ok(b.drops.some((d) => d.row === 6 && d.tel === "0332013333"), "みどり物産の行からは外す");
  assert.equal(telOwner("0332014444").name, "株式会社南川"); assert.equal(b.phones.find((x) => x.tel === "0332014444").how, "callresult");
  assert.equal(telOwner("0332015555").name, "株式会社ミナトホールディングス"); assert.equal(b.phones.find((x) => x.tel === "0332015555").how, "group");
  assert.equal(telOwner("0332017777").name, "株式会社春風"); assert.equal(b.phones.find((x) => x.tel === "0332017777").how, "sf");
  assert.equal(telOwner("0332018888").own, true); assert.ok(b.drops.some((d) => d.row === 21));
  assert.equal(corpOfRow(7), corpOfRow(24), "番号違いと言われても、会社（北山）はそのまま");
});
await t("組み立て：決めきれない番号（5社で共有・差がつかない）は候補と理由を残す", () => {
  const o1 = b.open.find((o) => o.tel === "0120444555"); assert.ok(o1); assert.equal(o1.corps.length, 5); assert.match(o1.why, /5社/);
  const o2 = b.open.find((o) => o.tel === "0332016666"); assert.ok(o2); assert.match(o2.why, /根拠が足りない/);
  assert.equal(b.stats.phonesShared.open, 2); assert.ok(b.stats.phonesShared.openExamples.length === 2);
});
await t("組み立て：法人どうしの関係（持株会社・ドメイン・合併の承継）に向き・種類・出どころ", () => {
  const no = (c) => b.corps[c].no;
  const hd = b.rels.filter((e) => no(e.p) === "2000000000002" && no(e.c) === "2000000000003");
  assert.ok(hd.length >= 1); assert.ok(hd.every((e) => e.kind === "holding")); assert.ok(hd.some((e) => e.src === "phone" || e.src === "domain" || e.src === "name"));
  const sc = b.rels.find((e) => e.kind === "successor"); assert.ok(sc); assert.equal(no(sc.p), "2000000000005"); assert.equal(no(sc.c), "2000000000004"); assert.equal(sc.src, "houjin");
  assert.ok(b.stats.relations.byKind["持株会社と子会社"] >= 1); assert.ok(b.stats.relations.bySrc["法人番号データ"] >= 1);
});
await t("組み立て：数字（法人番号の割合・事業所・前後の会社数・番号の共有の前後）", () => {
  const s = b.stats;
  assert.equal(s.rows, ROWS.length); assert.ok(s.corps.withNo >= 5); assert.ok(s.houjin.rowsMatched >= 5);
  assert.ok(s.sites.total > s.corps.after - 1); assert.equal(s.sites.byKind["支店"], 1);
  assert.equal(s.phonesShared.contestedBefore, 7); assert.equal(s.phonesShared.decided, 5);
  assert.ok(s.phonesShared.oldShared >= 6, "段階2の会社で数えた、1番号に複数社の番号");
  assert.equal(s.noName, 1); assert.equal(s.own, 1);
});

await t("組み立て：同じ社名の別の県の法人へは、社名だけでまとめない（候補が複数・所在地や市外局番の県が違う行）／名前の無い行は同じ電話どうしで1つ", async () => {
  const hj = [H("5000000000001", "株式会社山田工業", "東京都", "千代田区"), H("5000000000002", "株式会社山田工業", "大阪府", "大阪市北区"), H("5000000000003", "株式会社山田工業", "大阪府", "堺市堺区")];
  const rs = [
    { co: "株式会社山田工業", tel: "03-3201-2001", addr: "東京都千代田区丸の内1-1" },   // 東京の法人
    { co: "株式会社山田工業", tel: "06-6201-2002", addr: "大阪府大阪市中央区" },       // 大阪に候補が2つ → 決まらない
    { co: "株式会社山田工業", tel: "06-6201-2003" },                                  // 市外局番が大阪・兵庫 → 決まらない
    { co: "株式会社山田工業", tel: "090-3456-7001" },                                 // 所在地なし → 決まらない
    { co: "", tel: "045-201-3001" }, { co: "", tel: "045-201-3001" },                 // 名前の無い2行・同じ電話
  ].map((r, i) => ({ id: String(i + 1), url: "", addr: "", neg: false, at: T0, ...r }));
  const x = await buildEntities(rs, { houjin: hj });
  const c0 = x.corps[x.corpOf[0]]; assert.equal(c0.no, "5000000000001");
  for (const i of [1, 2, 3]) assert.notEqual(x.corpOf[i], x.corpOf[0], `行 ${i} は東京の山田工業にまとめない`);
  assert.equal(x.stats.houjin.attachedByName, 0);
  assert.equal(x.corpOf[4], x.corpOf[5]); assert.equal(x.open.length, 0);
});

// ---------------- 同じ番号・同じ社名は1社に／まとめすぎない（2026-12-25） ----------------
const build = (hj, rs, opt = {}) => buildEntities(rs.map((r, i) => ({ id: String(i + 1), url: "", addr: "", neg: false, at: T0, ...r })), { houjin: hj, ...opt });
await t("同じ番号・同じ社名：同名の法人が全国に複数あって決まらない行も、その番号の法人にまとまる。ほかの番号の行は動かない", async () => {
  const hj = [H("6000000000001", "株式会社アオラック", "北海道", "札幌市"), H("6000000000002", "株式会社アオラック", "北海道", "旭川市"), H("6000000000003", "株式会社アオラック", "愛知県", "豊田市")];
  const x = await build(hj, [
    { co: "株式会社アオラック", tel: "0565-31-1001", addr: "愛知県豊田市1" }, { co: "(株)アオラック", tel: "0565-31-1001" },
    { co: "株式会社アオラック", tel: "011-201-1001", addr: "北海道札幌市中央区1" }, { co: "(株)アオラック", tel: "011-201-1001" },
    { co: "(株)アオラック", tel: "011-201-1009" } ]);
  const no = (i) => x.corps[x.corpOf[i]].no;
  assert.equal(no(0), "6000000000003"); assert.equal(no(1), "6000000000003"); assert.equal(no(2), "6000000000001"); assert.equal(no(3), "6000000000001");
  assert.equal(no(4), "", "番号の違う行は、どの法人か決まらないまま"); assert.equal(x.open.length, 0); assert.equal(x.stats.phonesShared.contestedBefore, 0);
});
await t("同じ番号に、同じ社名の別の法人番号が2つ：所在地まで合った行が両方にあれば、まとめない", async () => {
  const hj = [H("6100000000001", "株式会社アオブレイン", "東京都", "港区"), H("6100000000002", "株式会社アオ・ブレイン", "神奈川県", "横浜市")];
  const both = await build(hj, [{ co: "株式会社アオブレイン", tel: "03-3201-6101", addr: "東京都港区1" }, { co: "株式会社アオ・ブレイン", tel: "03-3201-6101", addr: "神奈川県横浜市1" }]);
  assert.equal(new Set(both.corpOf).size, 2);
  const weak = await build(hj, [{ co: "株式会社アオブレイン", tel: "03-3201-6101" }, { co: "株式会社アオ・ブレイン", tel: "03-3201-6101", addr: "神奈川県横浜市1" }]);
  assert.equal(new Set(weak.corpOf).size, 1); assert.equal(weak.corps[0].no, "6100000000002", "市外局番だけで付いた行は、所在地まで合った法人へ");
  const yk = await build([hj[0], H("6100000000003", "有限会社アオブレイン", "神奈川県", "横浜市")], [{ co: "株式会社アオブレイン", tel: "03-3201-6101" }, { co: "有限会社アオブレイン", tel: "03-3201-6101", addr: "神奈川県横浜市1" }]);
  assert.equal(new Set(yk.corpOf).size, 2, "法人格の違う登記はまとめない");
});
await t("書き方の違いだけなら1社・支店とグループ会社は別・地名だけの一致で関係を作らない", async () => {
  const x = await build([], [
    { co: "日青(株)(旧：日青アルミ工業(株))", tel: "011-201-2001" }, { co: "日青株式会社", tel: "011-201-2001" },
    { co: "株式会社青葉屋", tel: "011-201-2002" }, { co: "株式会社青葉屋物流", tel: "011-201-2002" },
    { co: "北海道北海道庁", tel: "011-201-2003" }, { co: "北海道アオゾラ株式会社", tel: "011-201-2003" }, { co: "北海道道路青葉株式会社", tel: "011-201-2003" } ]);
  assert.equal(x.corpOf[0], x.corpOf[1]); assert.notEqual(x.corpOf[2], x.corpOf[3]); assert.equal(new Set([4, 5, 6].map((i) => x.corpOf[i])).size, 3);
  assert.equal(x.rels.length, 1); assert.equal(x.rels[0].p, x.corpOf[2]); assert.equal(x.rels[0].kind, "parent");
});
await t("まとめすぎない：部署に見える名前の別会社・医療法人と株式会社は、同じ番号でも別の法人のまま", async () => {
  const x = await build([H("6300000000001", "株式会社青葉", "東京都", "港区")], ["株式会社青葉", "株式会社青葉企画", "青葉人材", "青葉オフィス", "医療法人青葉", "青葉総務部"].map((co, i) => ({ co, tel: "03-3201-6301", addr: i ? "" : "東京都港区1" })));
  assert.equal(new Set(x.corpOf).size, 5); assert.equal(x.corpOf[5], x.corpOf[0], "部署だけの違いは同じ会社");
});
await t("法人格の組：法人番号の無い医療法人と株式会社は、番号が同じでも違っても別／法人格の無い行が間にあってもつながらない／株式と有限は同じ会社", async () => {
  const x = await build([], [{ co: "株式会社青葉", tel: "03-3201-6401" }, { co: "医療法人青葉", tel: "03-3201-6401" }, { co: "医療法人青葉", tel: "03-3201-6402" }, { co: "青葉", tel: "03-3201-6401" }, { co: "有限会社青葉", tel: "03-3201-6401" }]);
  assert.notEqual(x.corpOf[0], x.corpOf[1]); assert.equal(x.corpOf[1], x.corpOf[2]); assert.equal(x.corpOf[0], x.corpOf[4]); assert.equal(new Set(x.corpOf).size, 2);
  const hj = [H("6400000000001", "株式会社青葉", "東京都", "港区"), H("6400000000002", "株式会社青葉", "東京都", "新宿区")];
  const y = await build(hj, [{ co: "株式会社青葉", tel: "03-3201-6403", addr: "東京都港区1" }, { co: "有限会社青葉", tel: "03-3201-6403" }, { co: "株式会社青葉(元青葉商店)", tel: "03-3201-6403" }]);
  assert.equal(new Set(y.corpOf).size, 1); assert.equal(y.rels.length, 0);
});
await t("地名：法人番号データの市区町村が、組み立てのグループの見分けに使われる", async () => {
  const x = await build([H("6500000000001", "株式会社白樺", "東京都", "青葉郡白梅町")], ["白梅町水道サービス", "白梅町開発", "白梅町青葉運輸", "白梅町青葉建設"].map((co) => ({ co, tel: "03-3201-6501" })));
  assert.deepEqual(x.rels.map((e) => [x.corps[e.p].name, x.corps[e.c].name, e.kind]), [["白梅町青葉運輸", "白梅町青葉建設", "group"]]);
});
await t("社名が1字の会社：法人格の組・県が違えば別の会社。同じ番号なら書き方が違っても1社", async () => {
  const x = await build([], [{ co: "株式会社梓", tel: "03-3201-6601" }, { co: "医療法人梓", tel: "03-3201-6601" }, { co: "株式会社梓", tel: "06-6201-6602" }, { co: "(株)梓", tel: "03-3201-6601", addr: "神奈川県横浜市1" }, { co: "有限会社梓", tel: "03-3201-6601" }, { co: "株式会社椿", tel: "03-3201-6601" }]);
  const c = x.corpOf; assert.notEqual(c[0], c[1]); assert.notEqual(c[0], c[2]); assert.equal(c[0], c[3]); assert.equal(c[0], c[4]); assert.notEqual(c[0], c[5]); assert.equal(x.stats.houjin.shortNames, 6);
  const y = await build([], [...["株式会社○", "株式会社〇", "株式会社×", "株式会社A", "株式会社1", "株式会社様"].map((co) => ({ co, tel: "03-3201-6603" })), { co: "株式会社白樺", tel: "03-3201-6603" }, { co: "株式会社梓", tel: "03-3201-6604" }, { co: "株式会社梓", tel: "03-3201-6605" }]);
  assert.equal(y.stats.houjin.shortNames, 2); assert.equal(new Set(y.corpOf.slice(0, 7)).size, 1, "伏せ字は社名なしとして、同じ番号の会社へ"); assert.notEqual(y.corpOf[7], y.corpOf[8], "番号の違う1字の会社はまとめない");
});
await t("持株会社：同じ社名の会社が全国に複数あるときは、同じ県にちょうど1つのときだけ結ぶ／役所のドメインが同じだけの会社は結ばない", async () => {
  const hj = [H("6200000000001", "株式会社アオハラホールディングス", "大阪府", "大阪市"), H("6200000000002", "株式会社アオハラ", "大阪府", "大阪市"), H("6200000000003", "株式会社アオハラ", "東京都", "港区")];
  const x = await build(hj, [{ co: hj[0].name, tel: "06-6201-1001", addr: "大阪府大阪市1" }, { co: hj[1].name, tel: "06-6201-1002", addr: "大阪府大阪市1" }, { co: hj[2].name, tel: "03-3201-1003", addr: "東京都港区1" },
    { co: "株式会社赤松", tel: "03-3201-1004", url: "https://www.city.aoba.lg.jp/a" }, { co: "株式会社白梅", tel: "03-3201-1005", url: "https://www.city.aoba.lg.jp/b" }]);
  assert.deepEqual(x.rels.map((e) => [e.kind, x.corps[e.p].no, x.corps[e.c].no]), [["holding", "6200000000001", "6200000000002"]]);
});

await t("旧社名の注記：同じ番号の旧社名の会社は1社に。別の番号だけの会社・別の法人番号の会社・持株会社になった会社はまとめない", async () => {
  const hj = [H("6500000000001", "株式会社アオックス", "東京都", "港区"), H("6500000000002", "赤松精機株式会社", "東京都", "港区"), H("6500000000003", "白梅ホールディングス株式会社", "東京都", "港区")], at = "東京都港区1";
  const x = await build(hj, [{ co: "株式会社アオックス", tel: "03-3201-6501", addr: at }, { co: "(株)アオックス(旧社名：青葉電機(株))", tel: "03-3201-6501" }, { co: "青葉電機株式会社", tel: "03-3201-6501" },
    { co: "株式会社アオックス(旧社名：赤松精機(株))", tel: "03-3201-6502", addr: at }, { co: "赤松精機株式会社", tel: "03-3201-6502", addr: at },
    { co: "白梅ホールディングス株式会社(旧社名：白梅電機(株))", tel: "03-3201-6503", addr: at }, { co: "白梅電機株式会社", tel: "03-3201-6503" }]);
  assert.equal(x.corpOf[2], x.corpOf[0]); assert.notEqual(x.corpOf[4], x.corpOf[3], "別の法人番号"); assert.notEqual(x.corpOf[6], x.corpOf[5], "持株会社");
  const y = await build(hj, [{ co: "(株)アオックス(旧社名：青葉電機(株))", tel: "03-3201-6504", addr: at }, { co: "青葉電機株式会社", tel: "03-3201-6505" }]); assert.notEqual(y.corpOf[0], y.corpOf[1], "番号が違えばまとめない");
  const z = await build([hj[1]], [{ co: "株式会社アオガキ(旧社名：赤松精機(株))", tel: "03-3201-6506" }, { co: "赤松精機株式会社", tel: "03-3201-6506", addr: at }, { co: "株式会社アオガキ", tel: "06-6201-6507" }]); assert.notEqual(z.corpOf[0], z.corpOf[1], "旧社名の法人がいまもある"); assert.equal(z.corps[z.corpOf[2]].no, "");
  const v = await build([], [{ co: "株式会社アオガキ(旧社名：青葉電機(株))", tel: "03-3201-6508" }, { co: "青葉電機株式会社", tel: "03-3201-6508" }, { co: "青葉電機株式会社", tel: "092-201-6509" }]); assert.equal(v.corpOf[1], v.corpOf[0]); assert.notEqual(v.corpOf[2], v.corpOf[0], "ほかの番号の行は動かさない");
});
await t("閉鎖した会社が持ち主：承継した会社・1つだけの営業中の会社へ移す。営業中が2社・相手に法人番号が無い・ほかの県の閉鎖では動かさない", async () => {
  const shut = (no, name, pref, city, successor = null) => ({ ...H(no, name, pref, city), closeDate: "2024-04-01", closeCause: "11", successor }), tel = "03-3201-6601", at = "東京都港区1";
  const own = async (hj, cos, sf) => { const x = await build(hj, cos.map((c) => (typeof c === "string" ? { co: c, tel, addr: at } : { tel, ...c })), { sfRecs: [{ company: sf, phones: [tel] }] }), p = x.phones.find((e) => e.how !== "only"); return p ? [x.corps[x.sites[p.site].corp].name, p.how] : ["", "open"]; };
  const A = shut("6600000000001", "株式会社アオゾラ", "東京都", "港区"), B = H("6600000000002", "赤松物産株式会社", "東京都", "港区"), C = H("6600000000003", "白梅精機株式会社", "東京都", "港区");
  assert.deepEqual(await own([A, B], ["株式会社アオゾラ", "赤松物産株式会社"], "株式会社アオゾラ"), ["赤松物産株式会社", "closed"]);
  assert.deepEqual(await own([{ ...A, successor: C.no }, B, C], ["株式会社アオゾラ", "赤松物産株式会社", "白梅精機株式会社"], "株式会社アオゾラ"), ["白梅精機株式会社", "closed"]);
  assert.deepEqual(await own([A, B, C], ["株式会社アオゾラ", "赤松物産株式会社", "白梅精機株式会社"], "株式会社アオゾラ"), ["株式会社アオゾラ", "sf"]);
  assert.deepEqual(await own([{ ...A, successor: "6600000000009" }, B], ["株式会社アオゾラ", "赤松物産株式会社"], "株式会社アオゾラ"), ["株式会社アオゾラ", "sf"], "承継先がこの番号に無い");
  assert.deepEqual(await own([A, B], ["株式会社アオゾラ", "赤松物産株式会社", "黒松商店", "黒松商店"], "株式会社アオゾラ"), ["株式会社アオゾラ", "sf"], "法人番号の無い会社の行の方が多い");
  assert.deepEqual(await own([{ ...A, pref: "福岡県" }, B], [{ co: "株式会社アオゾラ" }, "赤松物産株式会社"], "株式会社アオゾラ"), ["株式会社アオゾラ", "sf"], "所在地まで合っていない閉鎖");
  assert.deepEqual(await own([A], ["株式会社アオゾラ", "赤松物産株式会社"], "株式会社アオゾラ"), ["株式会社アオゾラ", "sf"]);
  assert.deepEqual(await own([A, B], ["株式会社アオゾラ", "赤松物産株式会社"], "赤松物産株式会社"), ["赤松物産株式会社", "sf"]);
});
await t("関係：求人サイトのように共用のドメインでは作らない／持株は名前だけなら同じ県のときだけ", async () => {
  const u = "https://www.aobajobs-kyujin.jp/x", x = await build([], [{ co: "青葉工業株式会社", tel: "03-3201-6701", url: u }, { co: "赤松工業株式会社", tel: "03-3201-6702", url: u }, { co: "アオゾラ建設株式会社", tel: "03-3201-6703", url: "https://aozora-g.co.jp/" }, { co: "アオゾラ不動産株式会社", tel: "03-3201-6704", url: "https://aozora-g.co.jp/" },
    { co: "株式会社白梅ホールディングス", tel: "03-3201-6705" }, { co: "株式会社白梅", tel: "092-201-6706" }, { co: "株式会社黒松ホールディングス", tel: "03-3201-6707" }, { co: "株式会社黒松", tel: "03-3201-6708" }]);
  assert.deepEqual(x.rels.map((e) => [e.kind, e.src, e.p, e.c].join()).sort(), [["group", "domain", x.corpOf[2], x.corpOf[3]].join(), ["holding", "name", x.corpOf[6], x.corpOf[7]].join()].sort());
});

// ---------------- 国税庁の CSV の1行 ----------------
await t("国税庁の CSV の1行を読む（法人番号・名前・種別・所在地・閉鎖・承継先・ふりがな）", () => {
  const f = new Array(30).fill("");
  f[COL.no] = "2000000000004"; f[COL.name] = "株式会社旧名商事"; f[COL.kind] = "301"; f[COL.pref] = "東京都"; f[COL.city] = "新宿区";
  f[COL.closeDate] = "2024-04-01"; f[COL.closeCause] = "11"; f[COL.successor] = "2000000000005"; f[COL.kana] = "キュウメイショウジ";
  const r = recOf(f); assert.equal(r.no, "2000000000004"); assert.equal(r.nkey, N.houjinKey("株式会社旧名商事").full); assert.equal(r.successor, "2000000000005");
  assert.equal(r.closeDate, "2024-04-01"); assert.equal(r.kkey, "k:" + N.foldText("キュウメイショウジ"));
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
process.exit(failed ? 1 : 0);
