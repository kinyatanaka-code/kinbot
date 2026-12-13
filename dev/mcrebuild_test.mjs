// データの作り直し（段階0）の計算の試験（2026-12-13）。DB なし：server/mcrebuild.js の groupCompanies・compareRules・memberConflicts・urlHost
//   使い方：node dev/mcrebuild_test.mjs
import assert from "node:assert/strict";
import { groupCompanies, compareRules, memberConflicts, urlHost } from "../server/mcrebuild.js";
import { companyKeyOf } from "../server/mcmodel_company.js";

let ok = 0;
const t = (name, fn) => { try { fn(); ok++; console.log("ok  ", name); } catch (e) { console.error("FAIL", name, "\n", e.message); process.exitCode = 1; } };
const R = (co, tel = "", dom = "", lid = "") => ({ co, ck: companyKeyOf(co), tel, dom, lid });

t("urlHost：www・http・パスを落とす／読めなければ空", () => {
  assert.equal(urlHost("https://www.Example.co.jp/about?x=1"), "example.co.jp");
  assert.equal(urlHost("example.com:8080/a"), "example.com");
  assert.equal(urlHost(""), ""); assert.equal(urlHost("会社のサイト"), ""); assert.equal(urlHost("localhost"), "");
});

t("旧：会社名の鍵か電話が同じなら1社（今の統合と同じ）", () => {
  const rows = [R("株式会社あいう", "0311112222"), R("あいう（株）", ""), R("い商事", "0311112222"), R("う工業", "0399990000")];
  const g = groupCompanies(rows, { rule: "old" });
  assert.equal(g.groups, 2);   // あいう＋あいう（株）＋い商事 / う工業
});

t("新：コールセンターの番号（3社以上が共有）は鎖にならない", () => {
  const rows = [R("A社", "0120000001"), R("B社", "0120000001"), R("C社", "0120000001"), R("D社", "0120000001"), R("E社", "0355556666")];
  const old = groupCompanies(rows, { rule: "old" }), nu = groupCompanies(rows, { rule: "new" });
  assert.equal(old.groups, 2);   // A〜D が1つの鎖
  assert.equal(nu.groups, 5);    // 全部別
  assert.equal(nu.excluded.length, 1);
});

t("新：2社だけが共有する電話は同じ会社（名前の揺れ）", () => {
  const rows = [R("東京商事", "0311112222"), R("トウキョウ商事", "0311112222")];
  assert.equal(groupCompanies(rows, { rule: "new" }).groups, 1);
});

t("新（2026-12-14 決定）：ドメインは名前の芯も同じときだけつながる。SFのリードIDではつながらない", () => {
  const rows = [R("株式会社甲山【本店】", "", "kouyama.co.jp"), R("甲山株式会社", "0311112222", "kouyama.co.jp"), R("甲山ホールディングス", "0311112222"),
    R("乙川", "", "", "00Q000000000001"), R("乙川商店", "", "", "00Q000000000001")];
  assert.equal(groupCompanies(rows, { rule: "old" }).groups, 4);   // 甲山【本店】／甲山＋ホールディングス（電話）／乙川／乙川商店
  const g = groupCompanies(rows, { rule: "new" });
  assert.equal(g.groups, 4);   // 甲山【本店】＋甲山（ドメイン・名前の芯が同じ）／ 甲山ホールディングス（親会社として関係に残る）／ 乙川 ／ 乙川商店
  assert.equal(g.root[1], 0);
  assert.equal(g.relations.length, 1); assert.equal(g.relations[0].kind, "parent");
});

t("新：グループ共通のドメイン（3社以上）は使わない", () => {
  const rows = ["a", "b", "c"].map((x) => R(x + "支店", "", "group.co.jp"));
  assert.equal(groupCompanies(rows, { rule: "new" }).groups, 3);
});

t("新：1回でつながる社数に上限（2社ずつのつながりが連なっても cap を超えない）", () => {
  // 隣どうしが電話で2社ずつ共有：1-2, 2-3, 3-4 …（どの電話も2社だけなので除外されない）。上限が無ければ全部が1つの鎖になる
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(R(`会社${i}`, `03000000${String(i).padStart(2, "0")}`));
  for (let i = 0; i < 11; i++) rows.push(R(`会社${i + 1}`, `03000000${String(i).padStart(2, "0")}`.replace(/\d$/, "") + String(i).slice(-1)));   // 会社i+1 を会社i の電話にも結ぶ
  const noCap = groupCompanies(rows, { rule: "new", cap: 999 }), cap3 = groupCompanies(rows, { rule: "new", cap: 3 });
  assert.ok(cap3.groups > noCap.groups, `上限で止まる（${cap3.groups} > ${noCap.groups}）`);
  assert.ok(cap3.capped > 0);
});

t("新：会社名の鍵が同じ行は、上限があってもまとまる", () => {
  const rows = Array.from({ length: 20 }, () => R("同じ株式会社"));
  assert.equal(groupCompanies(rows, { rule: "new", cap: 2 }).groups, 1);
});

t("compareRules：新しくつながった組・分かれた会社・除外した鍵・関係が出る", () => {
  const rows = [R("株式会社甲山", "0311112222", "kouyama.co.jp"), R("甲山株式会社【採用】", "", "kouyama.co.jp"), R("甲山システムズ", "", "kouyama.co.jp".replace("kouyama", "kouyama-sys")),
    R("A社", "0120000001"), R("B社", "0120000001"), R("C社", "0120000001")];
  const c = compareRules(rows);
  assert.equal(c.old.companies, 4); assert.equal(c.new.companies, 5); assert.equal(c.diff, 1);
  assert.equal(c.newlyJoinedPairs, 1);   // 甲山と甲山【採用】が同じドメイン・同じ名前の芯でつながった
  assert.equal(c.top[0].via[0], "会社URLのドメイン");
  assert.equal(c.split.oldCompanies, 1);   // A・B・C の鎖が分かれた
  assert.equal(c.split.top[0].parts, 3);
  assert.equal(c.excludedKeys.byKind["電話"], 1);
  assert.equal(c.relations.total, 0);
});

t("memberConflicts：hold と handoff が別の人／同じ人／1社複数人", () => {
  const root = [0, 0, 2, 3, 3];
  const holds = [{ i: 0, member: "田中" }, { i: 2, member: "佐藤" }, { i: 3, member: "鈴木" }];
  const hands = [{ i: 1, member: "山田" }, { i: 2, member: "佐藤" }, { i: 4, member: "鈴木" }, { i: 4, member: "高橋" }];
  const m = memberConflicts(root, holds, hands, (i) => "社" + i);
  assert.equal(m.holdVsHandoffDiffer, 2);   // 0:田中 vs 山田、3:鈴木 vs 鈴木+高橋
  assert.equal(m.handoffManyPeople, 1);
  assert.equal(m.samples.length, 2);
  const none = memberConflicts(root, [{ i: 2, member: "佐藤" }], [{ i: 2, member: "佐藤" }]);
  assert.equal(none.holdVsHandoffDiffer, 0); assert.equal(none.anyManyPeople, 0);
});

t("17万行でも数秒で終わる", () => {
  const rows = []; let s = 7; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 170000; i++) rows.push(R(`会社${Math.floor(rnd() * 120000)}`, rnd() < 0.8 ? String(Math.floor(rnd() * 150000)).padStart(10, "3") : "", rnd() < 0.3 ? `d${Math.floor(rnd() * 60000)}.jp` : ""));
  const t0 = Date.now(); const c = compareRules(rows); const ms = Date.now() - t0;
  console.log(`      170000行：旧${c.old.companies}社／新${c.new.companies}社／${ms}ms`);
  assert.ok(ms < 15000);
});

console.log(`\n${ok} 件 通りました${process.exitCode ? "（失敗あり）" : ""}`);
