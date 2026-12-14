// データの作り直し（段階2：会社に番号）の計算の試験（2026-12-14）。DB なし
//   server/mcmodel_company.js の companyRelation／server/mcrebuild.js の groupCompanies（決まった決まり）・blockedDomain・memberConflicts／
//   server/mccompany.js の assignCompanyIds／server/mccompanylink.js の groupByCompany／server/mcmodel_owner.js の resolveCompanyOwner
//   使い方：node dev/mccompany_test.mjs
import assert from "node:assert/strict";
import { companyKeyOf, companyRelation, companyCore, isPlaceholderName } from "../server/mcmodel_company.js";
import { groupCompanies, compareRules, blockedDomain, memberConflicts, BLOCK_DOMAINS, rowSkipKind } from "../server/mcrebuild.js";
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

t("電話：支店・親子と分かる2社はまとめず関係に、名前に共通点が無ければ別の会社で「電話が同じ」（2026-12-14 オーナー決定）", () => {
  const g = groupCompanies([R("日本赤十字社", "0311110000"), R("日本赤十字社 埼玉県支部", "0311110000"), R("東京商事", "0322220000"), R("トウキョウ商事", "0322220000")], { rule: "new" });
  assert.equal(g.groups, 4); assert.notEqual(g.root[3], g.root[2]);
  assert.deepEqual(g.relations.map((r) => r.kind).sort(), ["branch", "phone"]);
});

t("電話：会社名に共通点がある（芯が同じ・終わりの1字だけ違う・かなの違い）ときだけ同じ会社。共通点が無い組は分けて phone", () => {
  assert.equal(rel("山田商事", "山田商会").near, true);
  assert.equal(rel("山田製作所", "株式会社山田製作").near, true);   // 片方が1字だけ長い
  assert.equal(rel("社会福祉法人ともいき福祉会", "社会福祉法人トモイキ福祉会").kind, "same");   // ひらがなとカタカナの違い
  assert.equal(rel("株式会社一高", "横田石油株式会社").kind, ""); assert.ok(!rel("株式会社一高", "横田石油株式会社").near);
  const rows = [R("株式会社一高", "0311000011"), R("横田石油株式会社", "0311000011"),           // 本番の例：電話だけが同じ→別の会社
    R("株式会社ジャナ通信社", "0322000022"), R("AIQVE ONE株式会社", "0322000022"),
    R("山田商事", "0333000033"), R("山田商会", "0333000033"),                                     // 終わりの1字だけ違う→同じ会社
    R("社会福祉法人ともいき福祉会", "0344000044"), R("社会福祉法人トモイキ福祉会", "0344000044")];  // かなの違い→同じ会社
  const g = groupCompanies(rows, { rule: "new" });
  assert.notEqual(g.root[0], g.root[1]); assert.notEqual(g.root[2], g.root[3]);
  assert.equal(g.root[5], g.root[4]); assert.equal(g.root[7], g.root[6]);
  assert.equal(g.groups, 6);
  assert.equal(g.phoneSplit.count, 2); assert.equal(g.phoneOnly.count, 1);
  const ph = g.relations.filter((r) => r.kind === "phone").map((r) => `${rows[r.p].co}|${rows[r.c].co}`).sort();
  assert.deepEqual(ph, ["株式会社ジャナ通信社|AIQVE ONE株式会社", "株式会社一高|横田石油株式会社"]);
  assert.ok(g.relations.every((r) => r.via === "t"));
  const c = compareRules(rows);
  assert.equal(c.phoneSplit.count, 2); assert.equal(c.relations.byKind["電話が同じ（会社名に共通点なし）"], 2);
  // 前の決まり（old）では4組とも同じ会社だった
  assert.equal(groupCompanies(rows, { rule: "old" }).groups, 4);
});

t("電話：会社名の無い行が先に並んでいても、その行を通して名前の違う2社をまとめない（会社の名前で比べる）", () => {
  const rows = [R("[[Unknown]]", "0355000055"), R("株式会社一高", "0355000055"), R("横田石油株式会社", "0355000055")];
  const g = groupCompanies(rows, { rule: "new", shareMax: 10 });   // 3社以上の共有の除外に頼らずに確かめる
  assert.equal(g.root[1], g.root[0]);           // 会社名の無い行は一高につながる
  assert.notEqual(g.root[2], g.root[0]);        // 横田石油は別の会社
  assert.equal(g.relations.length, 1); assert.equal(g.relations[0].kind, "phone");
  assert.equal(rows[g.rep[g.root[0]]].co, "株式会社一高");
});

t("番号の引き継ぎ：電話だけで1社だった会社が分かれたら、行の多い方が前の番号・分かれた方に新しい番号", () => {
  const rows = [R("株式会社一高", "0311000011"), R("株式会社一高", ""), R("横田石油株式会社", "0311000011")];
  const old = groupCompanies(rows, { rule: "old" }); assert.equal(old.groups, 1);
  const g = groupCompanies(rows, { rule: "new" });
  const groups = new Map(); rows.forEach((_, i) => { const r = g.root[i]; if (!groups.has(r)) groups.set(r, []); groups.get(r).push(String(i + 1)); });
  const prev = new Map([["1", "500"], ["2", "500"], ["3", "500"]]);   // 前の晩は3行とも会社 500
  const { idOf, retired } = assignCompanyIds([...groups.values()], prev);
  assert.deepEqual(idOf, ["500", null]); assert.deepEqual(retired, []);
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

// ---- 2026-12-14 段階2の直し（本番の数字で見つかった4つ） ----
t("行の見分け：自社・テスト・会社名なし（本物の会社は巻き込まない）", () => {
  for (const s of ["株式会社ネオキャリア インサイドセールス部", "株式会社ネオキャリア リーベルキャリア事業部", "ネオキャリア", "NEO CAREER Co.,Ltd."]) assert.equal(rowSkipKind(s), "own", s);
  for (const s of ["テスト企業", "テスト山田", "ロープレ練習", "【確認用】ロープレ", "会社名", "ダミー"]) assert.equal(rowSkipKind(s), "test", s);
  for (const s of ["[[Unknown]]", "", "不明", "（不明）", "-", "株式会社"]) assert.equal(rowSkipKind(s), "noname", JSON.stringify(s));
  for (const s of ["川崎重工業株式会社", "株式会社テストテック", "ゴルフ練習場株式会社", "コンテスト企画", "株式会社NA"]) assert.equal(rowSkipKind(s), "", s);
  assert.equal(isPlaceholderName(companyKeyOf("[[Unknown]]")), true);   // 鍵の形でも同じ答え
});

t("自社の電話：自社の部署と川崎重工業が親子・支店にならない／テストの電話で別の会社がまとまらない", () => {
  const rows = [
    R("川崎重工業株式会社", "0300000001"), R("川崎重工業株式会社", "0311112222"),
    R("株式会社ネオキャリア", "0300000001"),                        // 自社の電話（川崎の行の電話欄にも入っていた）
    R("株式会社ネオキャリア インサイドセールス部", "0300000002", "neo-career.co.jp"),
    R("株式会社ネオキャリア 保育ひろば事業部", "0300000002"),
    R("テスト企業", "0399999999"), R("パナソニック ソリューションテクノロジー株式会社", "0399999999"), R("テスト山田", "0311112222"),
    R("株式会社ABC", "", "neo-career.co.jp"),                       // 自社のドメインはお客さまの行でも鍵にしない
  ];
  const g = groupCompanies(rows, { rule: "new" });
  const co = (i) => g.root[i];
  assert.notEqual(co(0), co(2)); assert.notEqual(co(0), co(6)); assert.equal(co(0), co(1));
  assert.equal(g.relations.length, 0, "自社・テストの行から関係を作らない");
  assert.equal(g.skipped.ownRows, 3); assert.equal(g.skipped.testRows, 2);
  assert.equal(g.skipped.rowsKeyRemoved, 4);   // 川崎×2（自社・テストの電話）・パナソニック（テストの電話）・ABC（自社のドメイン）
  // 前の決まり（自社・テストも鍵にする）だと、川崎と自社がまとまっていた
  const before = groupCompanies(rows, { rule: "old" });
  assert.equal(before.root[2], before.root[0]);
});

t("[[Unknown]]：仮置きの名前の行は1社にまとめない（電話の合う会社にだけつながる。上限にも当たらない）", () => {
  const rows = [R("[[Unknown]]", "0311110001"), R("[[Unknown]]", "0311110002"), R("[[Unknown]]", "0311110003"), R("[[Unknown]]", ""),
    R("三井不動産ビルマネジメント株式会社", "0311110001"), R("(株)ビッグビート", "0311110002"), R("株式会社オートアールズ", "0311110003"),
    R("株式会社JVCケンウッド・公共産業システム", "0311110004"), R("[[Unknown]]", "0311110004"), R("(株)リーガロイヤルホテル東京", "0311110005"), R("[[Unknown]]", "0311110005")];
  const g = groupCompanies(rows, { rule: "new" });
  assert.equal(g.capped, 0);
  assert.equal(g.root[4], g.root[0]); assert.equal(g.root[5], g.root[1]); assert.notEqual(g.root[0], g.root[1]);
  assert.equal(g.groups, 6);   // 5社＋電話の無い [[Unknown]] の行1つ
  assert.equal(g.skipped.noNameRows, 6);
  assert.equal(rows[g.rep[g.root[0]]].co, "三井不動産ビルマネジメント株式会社");   // 代表は名前の読める行（先に並んだ [[Unknown]] ではない）
  const old = groupCompanies(rows, { rule: "old" });
  assert.equal(old.groups, 1);   // 前は [[Unknown]] が名前の鍵で全部1社になり、電話で5社も巻き込んでいた
  // 統合リードを番号で作るときも、仮置きの名前ではつながない
  const root = groupByCompany([{ cid: null, ck: companyKeyOf("[[Unknown]]"), tel: "" }, { cid: null, ck: companyKeyOf("[[Unknown]]"), tel: "" }]);
  assert.deepEqual(root, [0, 1]);
});

t("関係の種類は2社の代表の名前で決める：名前に共通点の無い電話だけの組は「電話が同じ」（3社以上で共有の電話からは拾わない）", () => {
  const rows = [
    R("トーテックフロンティア株式会社", "0311000001"), R("ＴＯＴＯ株式会社", "0311000001"),   // 名前に共通点なし・電話だけ→別の会社で「電話が同じ」（2026-12-14 オーナー決定。前は同じ会社）
    R("ＴＯＴＯ株式会社", "0322000002"), R("TOTOエムテック(株)", "0322000002"),               // TOTO と TOTOエムテックは親子
    R("株式会社大京", "0333000003"), R("株式会社大京穴吹不動産", "0333000003"),               // 代表どうしも名前が似ている→親子のまま
  ];
  const g = groupCompanies(rows, { rule: "new" });
  assert.notEqual(g.root[1], g.root[0]); assert.equal(g.root[2], g.root[1]); assert.notEqual(g.root[3], g.root[1]);
  assert.equal(g.phoneOnly.count, 0); assert.equal(g.phoneSplit.count, 1);
  const kinds = g.relations.map((r) => `${rows[g.rep[r.p]].co}>${rows[g.rep[r.c]].co}:${r.kind}`).sort();
  assert.deepEqual(kinds, ["トーテックフロンティア株式会社>ＴＯＴＯ株式会社:phone", "ＴＯＴＯ株式会社>TOTOエムテック(株):parent", "株式会社大京>株式会社大京穴吹不動産:parent"].sort());
  assert.equal(g.relNoName, 1);
  const c = compareRules(rows);
  assert.equal(c.relations.byKind["電話が同じ（会社名に共通点なし）"], 1); assert.equal(c.relations.byKind["親会社・子会社"], 2);
  assert.equal(c.phoneOnlyJoins.count, 0); assert.equal(c.phoneSplit.count, 1); assert.equal(c.relations.noCommonName, 1);
  // 3社以上で共有して使わない電話：行どうしは親子でも、代表の名前に共通点が無ければ関係にしない
  //   （山田商会は終わりの1字だけ違う山田商事と電話でまとまり、代表は山田商事。山田商事と山田商会ホールディングスは名前からは決めかねる）
  const r2 = [R("山田商事", "0344000004"), R("山田商会", "0344000004"),
    R("山田商会", "0355000005"), R("山田商会ホールディングス", "0355000005"), R("無関係商事", "0355000005"), R("別の会社", "0355000005")];
  const g2 = groupCompanies(r2, { rule: "new" });
  assert.equal(g2.root[1], g2.root[0]); assert.equal(g2.root[2], g2.root[0]);
  assert.equal(g2.relations.length, 0); assert.equal(g2.relDropped, 1);
});

t("compareRules：会社の名前は代表の行・会社名の無い行は「（会社名なし）」・見分けた行の数と見本", () => {
  const rows = [R("[[Unknown]]", "0366000006"), R("株式会社甲山", "0366000006"), R("株式会社ネオキャリア", "0377000007"), R("株式会社乙川", "0377000007"), R("テスト企業", "")];
  const c = compareRules(rows);
  assert.equal(c.skipped.ownRows, 1); assert.equal(c.skipped.testRows, 1); assert.equal(c.skipped.noNameRows, 1); assert.equal(c.skipped.rowsKeyRemoved, 1);
  assert.deepEqual(c.skipped.ownTop, [{ company: "株式会社ネオキャリア", rows: 1 }]);
  assert.deepEqual(c.skipped.keyRemovedTop, [{ company: "株式会社乙川", rows: 1 }]);
  assert.ok(c.split.top.every((s) => s.into.every((x) => x !== "[[Unknown]]")));
});

t("17万行でも数秒で終わる（関係の見分けを入れても）", () => {
  const rows = []; let s = 11; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 170000; i++) { const k = Math.floor(rnd() * 120000); rows.push(R(rnd() < 0.05 ? `会社${k}東京支社` : `会社${k}`, rnd() < 0.8 ? String(Math.floor(rnd() * 150000)).padStart(10, "3") : "", rnd() < 0.3 ? `d${Math.floor(rnd() * 60000)}.jp` : "")); }
  const t0 = Date.now(); const c = compareRules(rows); const ms = Date.now() - t0;
  console.log(`      170000行：旧${c.old.companies}社／新${c.new.companies}社／関係${c.relations.total}組／${ms}ms`);
  assert.ok(ms < 20000);
});

// ---- 2026-12-14 同じ電話番号の会社を今日の分に2回入れない（db.js mcTelDedupe）----
const { mcTelDedupe } = await import("../server/db.js");
t("今日の分：同じ電話番号は並びの上の1社だけ・約束は必ず残す・ほかの人の今日の分の番号は入れない・番号の無い会社は外さない", () => {
  const ord = (a, b) => b.p - a.p;
  const I = (id, tel, p, x = {}) => ({ id, tel, p, ...x });
  const items = [I("一高", "0311000011", 0.05), I("横田石油", "0311000011", 0.08), I("ジャナ", "0322000022", 0.02, { fu: true }), I("AIQVE", "0322000022", 0.09),
    I("番号なし1", "", 0.01), I("番号なし2", "", 0.01), I("乙", "0333000033", 0.07), I("丙", "0344000044", 0.06)];
  const r = mcTelDedupe(items, ord, new Set(["0344000044"]));
  assert.deepEqual(r.items.map((x) => x.id), ["横田石油", "ジャナ", "番号なし1", "番号なし2", "乙"]);   // 元の並びのまま
  assert.equal(r.self, 2); assert.equal(r.other, 1);
  // ほかの人の番号でも、約束（追いかけ・グループ・コネクト情報）は残す
  const r2 = mcTelDedupe([I("丁", "0355000055", 0.1, { pin: true }), I("戊", "0355000055", 0.2, { grp: true })], ord, new Set(["0355000055"]));
  assert.equal(r2.items.length, 2); assert.equal(r2.other, 0);
  // 今日もうかけた会社（keep）は、並びが下でも残して番号を押さえる
  const called = I("己", "0366000066", 0.01), other = I("庚", "0366000066", 0.2);
  const r4 = mcTelDedupe([other, called], ord, null, new Set([called]));
  assert.deepEqual(r4.items.map((x) => x.id), ["己"]); assert.equal(r4.self, 1);
  // 重なりが無ければ何も変えない
  const r3 = mcTelDedupe(items.slice(4), ord); assert.equal(r3.items.length, 4); assert.equal(r3.self + r3.other, 0);
});

console.log(`\n${ok} 件 通りました${process.exitCode ? "（失敗あり）" : ""}`);
