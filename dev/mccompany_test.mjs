// データの作り直し（段階2：会社に番号）の計算の試験（2026-12-14）。DB なし
//   server/mcmodel_company.js の companyRelation／server/mcrebuild.js の groupCompanies（決まった決まり）・blockedDomain・memberConflicts／
//   server/mccompany.js の assignCompanyIds／server/mccompanylink.js の groupByCompany／server/mcmodel_owner.js の resolveCompanyOwner
//   使い方：node dev/mccompany_test.mjs
import assert from "node:assert/strict";
import { companyKeyOf, companyRelation, companyCore } from "../server/mcmodel_company.js";
import { groupCompanies, compareRules, blockedDomain, memberConflicts, BLOCK_DOMAINS } from "../server/mcrebuild.js";
import { assignCompanyIds } from "../server/mccompany.js";
import { groupByCompany, companyReadMode, setCompanyReadMode } from "../server/mccompanylink.js";
import { resolveCompanyOwner, holdHandoffPrefer, setHoldHandoffPrefer, HOLD_HANDOFF_DEFAULT } from "../server/mcmodel_owner.js";

let ok = 0;
const t = (name, fn) => { try { fn(); ok++; console.log("ok  ", name); } catch (e) { console.error("FAIL", name, "\n", e.stack || e.message); process.exitCode = 1; } };
const R = (co, tel = "", dom = "") => ({ co, ck: companyKeyOf(co), tel, dom });
const rel = (a, b) => companyRelation(a, b);

t("名前の芯：法人の種類・かっこの注記・記号を外す（支店の言葉が入ったかっこは残す）", () => {
  assert.equal(companyCore("株式会社三和【スーパーsanwa】"), "三和");
  assert.equal(companyCore("(株)三和"), "三和");
  assert.equal(companyCore("社会福祉法人 青藍会"), "青藍会");
  assert.equal(companyCore("全国農業協同組合連合会（徳島県本部）"), "全国農業協同組合連合会徳島県本部");
  assert.equal(companyKeyOf("株式会社三和【スーパーsanwa】"), "三和【スパsanwa】");   // DB の鍵（companyKeyOf）は変えていない
});

t("関係の見分け：段階0の上位に出た組（支店・支店どうし・親子・グループ・同じ会社）", () => {
  assert.deepEqual(rel("日本赤十字社", "日本赤十字社愛知県支部事務局"), { kind: "branch", top: "a" });
  assert.equal(rel("トヨタモビリティパーツ株式会社四国統括支社", "トヨタモビリティパーツ株式会社東京支社").kind, "branch_sib");
  assert.deepEqual(rel("株式会社綜合キャリアオプションBPS事業本部", "株式会社綜合キャリアオプション"), { kind: "branch", top: "b" });
  assert.deepEqual(rel("パナソニック株式会社", "パナソニックスイッチングテクノロジーズ株式会社"), { kind: "parent", top: "a" });
  assert.deepEqual(rel("積水ハウスリフォームグループ", "積水ハウス株式会社"), { kind: "parent", top: "b" });
  assert.deepEqual(rel("株式会社市進ホールディングス", "株式会社市進"), { kind: "parent", top: "a" });   // 持株会社が親会社
  assert.equal(rel("クボタ空調株式会社", "クボタメンブレン株式会社").kind, "group");
  assert.equal(rel("株式会社三和【スーパーsanwa】", "株式会社三和").kind, "same");
  assert.equal(rel("株式会社ABC 東京本社", "ABC株式会社").kind, "same");
  assert.equal(rel("サンテクノ株式会社", "三友工業株式会社").kind, "");   // 名前からは分からない
  assert.equal(rel("東京商事", "トウキョウ商事").kind, "");
  assert.equal(rel("", "A社").unknown, true);
});

t("除外リストのドメイン：そのものと下のドメイン（求人サイト・貸し場所）。ふつうの会社のドメインは使う", () => {
  for (const d of ["i-note.jp", "job.mynavi.jp", "tenshoku.mynavi.jp", "sites.google.com", "abc.jimdofree.com", "x.com"]) assert.equal(blockedDomain(d), true, d);
  for (const d of ["abc.co.jp", "box.com", "panasonic.com", "jrc.or.jp", ""]) assert.equal(blockedDomain(d), false, d);
  assert.ok(BLOCK_DOMAINS.includes("i-note.jp") && BLOCK_DOMAINS.includes("mynavi.jp"));
});

t("段階0のおかしいつながりがなくなる：SFのリードID・i-note.jp・支店・親子・グループはまとめない", () => {
  const rows = [
    R("株式会社パパス"), R("桔梗ヶ原病院"),   // 前は SF のリード ID でつながっていた（今はリード ID を読まない）
    R("中部ホームサービス株式会社", "", "i-note.jp"), R("森永製菓株式会社", "", "i-note.jp"),
    R("日本赤十字社", "", "jrc.or.jp"), R("日本赤十字社愛知県支部事務局", "", "jrc.or.jp"),
    R("トヨタモビリティパーツ株式会社四国統括支社", "", "toyota-mp.co.jp"), R("トヨタモビリティパーツ株式会社東京支社", "", "toyota-mp.co.jp"),
    R("パナソニック株式会社", "", "panasonic.com"), R("パナソニックスイッチングテクノロジーズ株式会社", "", "panasonic.com"),
    R("積水ハウスリフォームグループ", "", "sekisuihouse.co.jp"), R("積水ハウス株式会社", "", "sekisuihouse.co.jp"),
    R("サンテクノ株式会社", "", "sanyu-group.com"), R("三友工業株式会社", "", "sanyu-group.com"),
    R("株式会社明電舎", "", "meidensha.co.jp"), R("明電システムソリューション株式会社", "", "meidensha.co.jp"),
  ];
  const g = groupCompanies(rows, { rule: "new" });
  assert.equal(g.groups, rows.length, "どれもまとまらない");
  const byKind = {}; for (const r of g.relations) byKind[r.kind] = (byKind[r.kind] || 0) + 1;
  assert.deepEqual(byKind, { branch: 1, branch_sib: 1, parent: 2, group: 2 });   // i-note.jp は関係にもしない
  const red = g.relations.find((r) => r.kind === "branch");
  assert.equal(rows[red.p].co, "日本赤十字社"); assert.equal(rows[red.c].co, "日本赤十字社愛知県支部事務局");
  const seki = g.relations.find((r) => r.kind === "parent" && rows[r.c].co.startsWith("積水"));
  assert.equal(rows[seki.p].co, "積水ハウス株式会社");
  assert.equal(g.blocked[0].domain, "i-note.jp");
});

t("ドメイン：名前の芯が同じならまとまる（会社名の一部も同じ）。名前が読めない行はつながない", () => {
  const g = groupCompanies([R("株式会社三和【スーパーsanwa】", "", "sanwa.co.jp"), R("株式会社三和", "", "sanwa.co.jp"), R("株式会社四葉", "", "yotsuba.co.jp"), R("", "", "yotsuba.co.jp")], { rule: "new" });
  assert.equal(g.groups, 3); assert.equal(g.root[1], 0); assert.equal(g.root[3], 3); assert.equal(g.relations.length, 0);
});

t("電話：支店・親子と分かる2社はまとめず関係に、名前が無関係なら今までどおり同じ会社", () => {
  const g = groupCompanies([R("日本赤十字社", "0311110000"), R("日本赤十字社 埼玉県支部", "0311110000"), R("東京商事", "0322220000"), R("トウキョウ商事", "0322220000")], { rule: "new" });
  assert.equal(g.groups, 3); assert.equal(g.root[3], 2);
  assert.equal(g.relations.length, 1); assert.equal(g.relations[0].kind, "branch");
});

t("3社以上で共有して使わない電話でも、支店・親子の関係だけは拾う（グループ・支店どうしは拾わない）", () => {
  const rows = [R("日本赤十字社", "0300000000"), R("日本赤十字社埼玉県支部", "0300000000"), R("日本赤十字社千葉県支部", "0300000000"), R("無関係商事", "0300000000")];
  const g = groupCompanies(rows, { rule: "new" });
  assert.equal(g.groups, 4); assert.equal(g.excluded.length, 1);
  assert.equal(g.relations.length, 2);   // 本社→埼玉・本社→千葉（埼玉と千葉の支店どうしは拾わない）
  assert.ok(g.relations.every((r) => r.kind === "branch" && rows[r.p].co === "日本赤十字社"));
});

t("compareRules：除外した鍵（電話・ドメイン・除外リスト）と関係の数・上位が出る", () => {
  const rows = [R("A社", "0120000001"), R("B社", "0120000001"), R("C社", "0120000001"),
    R("中部ホームサービス", "", "i-note.jp"), R("森永製菓", "", "i-note.jp"), R("パナソニック", "", "panasonic.com"), R("パナソニック産機", "", "panasonic.com")];
  const c = compareRules(rows);
  assert.equal(c.excludedKeys.byKind["電話"], 1); assert.equal(c.excludedKeys.byKind["除外リストのドメイン"], 1);
  assert.equal(c.relations.total, 1); assert.equal(c.relations.byKind["親会社・子会社"], 1);
  assert.equal(c.relations.top[0].top, "パナソニック"); assert.equal(c.relations.top[0].other, "パナソニック産機");
  assert.ok(!c.params.keys.includes("SFのリードID"));
});

t("番号の引き継ぎ：同じまとまりは同じ番号・分かれたら多い方が引き継ぐ・まとまったら少ない方の番号は retired", () => {
  const prev = new Map([["1", "10"], ["2", "10"], ["3", "10"], ["4", "20"], ["5", "30"], ["6", "30"]]);
  // 会社0＝行1,2（10 を引き継ぐ）／会社1＝行3（10 から分かれた・新しい番号）／会社2＝行4,5,6（20 と 30 がまとまった→ 30 が多い）／会社3＝行7（新しい）
  const { idOf, retired } = assignCompanyIds([["1", "2"], ["3"], ["4", "5", "6"], ["7"]], prev);
  assert.deepEqual(idOf, ["10", null, "30", null]);
  assert.deepEqual(retired, [{ id: "20", intoGroup: 2 }]);
  // もう一度同じまとまりなら、何も変わらない
  const again = assignCompanyIds([["1", "2"], ["4", "5", "6"]], prev);
  assert.deepEqual(again.idOf, ["10", "30"]);
});

t("統合リードを会社の番号で作る：番号の違う会社はつながない・番号の無い行は鍵でつながる・代表は先の行", () => {
  const rows = [
    { cid: "1", ck: "日本赤十字社", tel: "0300000000" }, { cid: "2", ck: "日本赤十字社埼玉県支部", tel: "0300000000" },   // 同じ電話でも番号が違う
    { cid: "1", ck: "日本赤十字社", tel: "" },                                                             // 同じ会社
    { cid: null, ck: "日本赤十字社", tel: "" },                                                            // 昼に入った行：会社名の鍵で 1 に
    { cid: null, ck: "新しい会社", tel: "0399990000" }, { cid: null, ck: "新しい会社ちがう名前", tel: "0399990000" },   // 番号の無い行どうしは電話でつながる
    { cid: null, ck: "日本赤十字社埼玉県支部", tel: "0300000000" },                                         // 2 と鍵が合う（1 とは電話で合うが、2 に先に入る）
  ];
  const root = groupByCompany(rows);
  assert.deepEqual(root, [0, 1, 0, 0, 4, 4, 1]);
});

t("フラグの既定は旧（uni）。新・旧に切り替えられる", () => {
  assert.equal(companyReadMode(), "uni");
  assert.equal(setCompanyReadMode("company"), "company"); assert.equal(setCompanyReadMode("uni"), "uni");
});

t("hold と handoff：既定は handoff の人が担当・hold の人は履歴。決めを hold に変えると逆になる", () => {
  assert.equal(HOLD_HANDOFF_DEFAULT, "handoff"); assert.equal(holdHandoffPrefer(), "handoff");
  const a = resolveCompanyOwner({ holds: [{ member: "福井" }], handoffs: [{ member: "内藤 賴郁亜" }] });
  assert.deepEqual(a, { owner: "内藤 賴郁亜", from: "handoff", differ: true, history: ["福井"] });
  const b = resolveCompanyOwner({ holds: [{ member: "福井" }], handoffs: [{ member: "内藤" }], prefer: "hold" });
  assert.equal(b.owner, "福井"); assert.deepEqual(b.history, ["内藤"]);
  // 同じ人（空白・全角半角の違い）は食い違いではない
  const c = resolveCompanyOwner({ holds: [{ member: "森 康晴" }], handoffs: [{ member: "森康晴" }] });
  assert.equal(c.differ, false); assert.deepEqual(c.history, []);
  // handoff が何人もいたら、いちばん新しい人
  const d = resolveCompanyOwner({ holds: [{ member: "森康晴" }], handoffs: [{ member: "森康晴", at: "2026-12-01" }, { member: "重永 浩汰", at: "2026-12-10" }] });
  assert.equal(d.owner, "重永 浩汰"); assert.equal(d.differ, true); assert.deepEqual(d.history, ["森康晴"]);
  // handoff が無ければ hold の人
  assert.equal(resolveCompanyOwner({ holds: [{ member: "足立" }] }).owner, "足立");
  setHoldHandoffPrefer("hold"); assert.equal(holdHandoffPrefer(), "hold"); setHoldHandoffPrefer("x"); assert.equal(holdHandoffPrefer(), "handoff");
});

t("memberConflicts：食い違う会社の担当の決め（handoff の数・履歴に残した数）", () => {
  const root = [0, 0, 2, 3, 3];
  const holds = [{ i: 0, member: "田中" }, { i: 2, member: "佐藤" }, { i: 3, member: "鈴木" }];
  const hands = [{ i: 1, member: "山田" }, { i: 2, member: "佐藤" }, { i: 4, member: "高橋" }];
  const m = memberConflicts(root, holds, hands, (i) => "社" + i);
  assert.equal(m.holdVsHandoffDiffer, 2);
  assert.deepEqual(m.resolved, { prefer: "handoff", ownerFromHandoff: 2, ownerFromHold: 0, historyKept: 2 });
  assert.equal(m.samples[0].owner, "山田"); assert.deepEqual(m.samples[0].history, ["田中"]);
});

t("17万行でも数秒で終わる（関係の見分けを入れても）", () => {
  const rows = []; let s = 11; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 170000; i++) { const k = Math.floor(rnd() * 120000); rows.push(R(rnd() < 0.05 ? `会社${k}東京支社` : `会社${k}`, rnd() < 0.8 ? String(Math.floor(rnd() * 150000)).padStart(10, "3") : "", rnd() < 0.3 ? `d${Math.floor(rnd() * 60000)}.jp` : "")); }
  const t0 = Date.now(); const c = compareRules(rows); const ms = Date.now() - t0;
  console.log(`      170000行：旧${c.old.companies}社／新${c.new.companies}社／関係${c.relations.total}組／${ms}ms`);
  assert.ok(ms < 20000);
});

console.log(`\n${ok} 件 通りました${process.exitCode ? "（失敗あり）" : ""}`);
