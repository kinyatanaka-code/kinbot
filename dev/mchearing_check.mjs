// server/mchearing.js（アポの必須ヒアリング・ヒアリングのメール）の確かめ。node dev/mchearing_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { atsSplit, atsJoin, atsIsUsing, ATS_NAMES, shown, apoCheck, apoContact, cleanHearing, mergeHearing, hearingLines, mailDefaults, hearMailBody, HEAR_ITEMS, BUDGET_NONE, PRIORITY_ENTRY } from "../server/mchearing.js";

const C = { pains: ["母集団が集まらない", "特に困っていない"], who: ["新卒", "中途", "パート・アルバイト"] };
let n = 0; const t = (name, fn) => { fn(); n++; console.log("ok", name); };
// 2026-12-01 の型（カレンダーの型）：アポに要るのは 基本情報3つ（担当者名・メール・電話）＋27卒採用状況（Must）の4つ
const full = { name: "山田", mail: "yamada@example.co.jp", tel: "03-1234-5678", target: 5, hired: 2, contact: 120, need: "困りごと：母集団が集まらない" };

t("32項目（基本3・必須4・任意9・前の型16。2026-12-01 にカレンダーの型へそろえた）", () => {
  assert.equal(HEAR_ITEMS.length, 32);
  for (const [g, n] of [["basic", 3], ["req", 4], ["more", 9], ["old", 16]]) assert.equal(HEAR_ITEMS.filter((x) => x.group === g).length, n, g);
});
t("そろっていればアポにできる", () => assert.deepEqual(apoCheck(full, {}, C).block, []));
t("空ならすべて足りない", () => {
  const b = apoCheck({}, {}, C).block;
  assert.deepEqual(b, ["担当者氏名", "担当者メール", "担当者電話", "採用目標人数", "内定承諾人数", "接触人数", "27卒の課題"]);
});
t("内定承諾0人・接触0人は「聞けた」に数える", () => assert.deepEqual(apoCheck({ ...full, hired: 0, contact: 0 }, {}, C).block, []));
t("前の型の項目（優先課題・予算・採用対象・検討時期）では止めない・知らせない", () => {
  const r = apoCheck({ ...full, target: 2, contact: 10, priority: PRIORITY_ENTRY, budget3m: BUDGET_NONE }, {}, C);
  assert.deepEqual(r.block, []); assert.deepEqual(r.warn, []);
  assert.deepEqual(apoCheck({ ...full, when: "未定" }, {}, C).block, []);
});
t("名前は漢字が要る・仮置きは数えない", () => {
  assert.ok(apoCheck({ ...full, name: "yamada" }, {}, C).block.includes("担当者氏名（漢字で）"));
  assert.ok(apoCheck({ ...full, name: "" }, { name: "担当者" }, C).block.includes("担当者氏名"));
  assert.deepEqual(apoCheck({ ...full, name: "" }, { name: "佐藤" }, C).block, []);
});
t("メール・電話はヒアリングが空なら会社の情報・かけた番号で埋まる", () => {
  assert.deepEqual(apoCheck({ ...full, mail: "", tel: "" }, { mail: "a@b.jp", tel: "0312345678" }, C).block, []);
  assert.ok(apoCheck({ ...full, tel: "123" }, {}, C).block.includes("担当者電話"));
});
t("前に自由に書いた採用ニーズは27卒の課題に数える。無ければ足りない", () => {
  assert.deepEqual(apoCheck({ ...full, need: "エンジニアが採れない" }, {}, C).block, []);
  assert.deepEqual(apoCheck({ ...full, need: "ほしい人：新卒" }, {}, C).block, ["27卒の課題"]);
});
t("cleanHearing は選択肢にない値・崩れたメールを入れない", () => {
  const h = cleanHearing({ budget3m: "たぶんある", mail: "abc", contact: "１２０人", when: "13月", gender: "女性", note: "  長い\n備考 " });
  assert.equal(h.budget3m, ""); assert.equal(h.mail, ""); assert.equal(h.contact, 120); assert.equal(h.when, ""); assert.equal(h.gender, "女性"); assert.equal(h.note, "長い\n備考");
  assert.equal(cleanHearing({}), null);
});
t("mergeHearing は空で前の値を消さない", () => {
  const m = mergeHearing({ contact: 50, ats: "利用している" }, cleanHearing({ contact: "", ats: "", role: "人事部長" }));
  assert.equal(m.contact, 50); assert.equal(m.ats, "利用している"); assert.equal(m.role, "人事部長");
});
t("記録の本文は、いまの型で出し分けに合う項目だけ（前の型の項目は出さない）", () => {
  const L = hearingLines({ ...full, ats: "利用している", atsRenew: "2027年3月", line: "利用していない", priority: PRIORITY_ENTRY }, C).join("\n");
  assert.match(L, /接触人数：120名/); assert.match(L, /27卒の課題：母集団が集まらない/); assert.match(L, /更新時期：2027年3月/);
  assert.doesNotMatch(L, /優先課題/, "前の型の項目は繰り返さない");
  assert.doesNotMatch(hearingLines({ ...full, ats: "利用していない", atsRenew: "2027年3月" }, C).join("\n"), /更新時期/, "採用管理ツールを使っていないなら更新時期は出さない");
});
t("メールの既定は、必須でまだ聞けていない項目（性別などは聞かない）", () => {
  const d = mailDefaults({ contact: 100, target: 2 }, C);
  assert.deepEqual(d, ["hired", "need_pains"]);
  const body = hearMailBody({ company: "テスト株式会社", person: "山田", sender: "福井", keys: [...d, "gender"] });
  assert.match(body, /山田様/); assert.match(body, /1. 27卒の現在の内定承諾人数/); assert.doesNotMatch(body, /性別/);
});
// ---- apoContact：先方の担当者・メール・電話を1つの関数で決める（2026-12-01 Item 24。前は mccall.js に同じ名前が2つあり、必須確認の補いが効いていなかった） ----
const noContact = { ...full, name: "", mail: "", tel: "" };   // 必須4はそろっているが、担当者の基本3を画面で入れていない
t("受付で聞いた名前・かけた番号・直した会社のメールがあれば、必須確認が補われる", () => {
  const lead = { person: "担当者", phone: "03-1111-2222", gate: { name: "佐藤様" }, info: { email: "saiyo@example.co.jp" }, hearing: null };
  const c = apoContact(lead, null, "");
  assert.equal(c.name, "佐藤"); assert.equal(c.tel, "03-1111-2222"); assert.equal(c.mail, "saiyo@example.co.jp");
  assert.deepEqual(apoCheck(noContact, c, C).block, []);
  // 今回の記録で聞いた名前・今回かけた番号（まだ保存していない値）が先
  const now = apoContact(lead, { name: "鈴木" }, "0120-000-111");
  assert.equal(now.name, "鈴木"); assert.equal(now.tel, "0120-000-111");
  // 会社の情報のメールは、直した値（info.email）→ 連絡先の1件目
  assert.equal(apoContact({ info: { contacts: [{ name: "a" }, { email: "b@example.jp" }] } }).mail, "b@example.jp");
  // 受付で聞いていなければ、元のデータの担当者（仮置きでない名前）
  assert.equal(apoContact({ person: "高橋 一郎", phone: "0311112222" }).name, "高橋 一郎");
});
t("受付で聞いた名前・かけた番号が無いときは補わない（今どおり、画面で聞いて入れる）", () => {
  const c = apoContact({ person: "採用担当者", phone: "", gate: null, info: {} }, null, "");
  assert.equal(c.name, ""); assert.equal(c.tel, ""); assert.equal(c.mail, "");
  const b = apoCheck(noContact, c, C).block;
  for (const x of ["担当者氏名", "担当者メール", "担当者電話"]) assert.ok(b.includes(x), x);
  // 仮置きの名前（「担当者」）を受付で聞いた名前として数えない。漢字でない名前は「漢字で」と聞き直す
  assert.ok(apoCheck(noContact, apoContact({ gate: { name: "担当者" }, phone: "0311112222", info: { email: "a@b.jp" } }), C).block.includes("担当者氏名"));
  assert.ok(apoCheck(noContact, apoContact({ gate: { name: "sato" }, phone: "0311112222", info: { email: "a@b.jp" } }), C).block.includes("担当者氏名（漢字で）"));
  // ヒアリング欄に入れた値があれば、そちらが先（補う値で上書きしない）
  const r = apoCheck(full, apoContact({ gate: { name: "佐藤" }, phone: "0399998888", info: { email: "x@y.jp" } }), C);
  assert.equal(r.name, "山田"); assert.equal(r.mail, "yamada@example.co.jp"); assert.equal(r.tel, "03-1234-5678");
});
t("予定・知らせに出す担当者とメールは、ヒアリングで確かめた値が先（11/30 の決まりはそのまま）", () => {
  const g = { person: "古田", data: { "担当者メール": "old@example.jp" }, gate: { name: "受付の田中さん" }, lead_gate: { name: "中村" }, hearing: { name: "山田 花子様", mail: "ｙａｍａｄａ@example.co.jp" }, lead_hearing: { name: "前の人", mail: "mae@example.jp" } };
  assert.deepEqual([apoContact(g).person, apoContact(g).email], ["山田 花子", "yamada@example.co.jp"]);
  // 記録のヒアリングが空なら、リードに残っているヒアリング
  assert.deepEqual([apoContact({ ...g, hearing: null }).person, apoContact({ ...g, hearing: null }).email], ["前の人", "mae@example.jp"]);
  // ヒアリングに無ければ 受付（記録 → リード）→ 元のデータ。メールは元のデータ
  const g2 = { ...g, hearing: null, lead_hearing: { mail: "こわれた値" } };
  assert.equal(apoContact(g2).person, "受付の田中"); assert.equal(apoContact(g2).email, "old@example.jp");
  assert.equal(apoContact({ ...g2, gate: null }).person, "中村"); assert.equal(apoContact({ ...g2, gate: null, lead_gate: null }).person, "古田");
  assert.deepEqual(apoContact(null), { person: "", email: "", name: "", mail: "", tel: "" });
});
t("apoContact はこの1つだけ（mccall.js・mcedit.js に同じ名前の関数や、補う値の書き写しを置かない）", () => {
  for (const f of ["mccall.js", "mcedit.js", "mcaporec.js"]) {
    const src = fs.readFileSync(new URL(`../server/${f}`, import.meta.url), "utf8");
    assert.ok(!/function\s+apoContact\s*\(|(const|let|var)\s+apoContact\s*=/.test(src), `${f} に apoContact の定義がある（mchearing.js の1つを使う）`);
  }
  const call = fs.readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
  assert.match(call, /import \{[^}]*\bapoContact\b[^}]*\} from "\.\/mchearing\.js"/);
  assert.match(call, /apoCheck\(hearing \|\| lead\.hearing, apoContact\(lead, gate, b\.phone\), NEED_CHOICES\)/, "記録のときの必須確認が apoContact の補う値を使っている");
});
// 2026-12-07 s10：採用管理ツールを「使っている」ときのツール名（記録は「利用している：HRMOS」の形）
t("ats：ツール名つきの値を読み書きできる（名前は20字まで・「／」は除く）", () => {
  assert.deepEqual(atsSplit("利用している：HRMOS"), { state: "利用している", name: "HRMOS" });
  assert.deepEqual(atsSplit("利用している"), { state: "利用している", name: "" });
  assert.deepEqual(atsSplit("利用していない"), { state: "利用していない", name: "" });
  assert.deepEqual(atsSplit("利用していない：HRMOS"), { state: "利用していない", name: "" }, "使っていないなら名前は持たない");
  assert.deepEqual(atsSplit("なんでも"), { state: "", name: "" });
  assert.equal(atsJoin({ state: "利用している", name: "HERP" }), "利用している：HERP");
  assert.equal(atsJoin({ state: "利用している", name: "" }), "利用している");
  assert.equal(atsSplit("利用している：あ／い" + "う".repeat(30)).name.length, 20);
  assert.ok(!atsSplit("利用している：あ／い").name.includes("／"));
  assert.ok(atsIsUsing("利用している：sonar") && atsIsUsing("利用している") && !atsIsUsing("利用していない") && !atsIsUsing(""));
});
t("ats：cleanHearing は名前つきを残し、選択肢にない言葉は捨てる。mergeHearing で名前が消えない", () => {
  assert.equal(cleanHearing({ ats: "利用している：HRMOS", name: "山田" }).ats, "利用している：HRMOS");
  assert.equal(cleanHearing({ ats: "利用している：" + "あ".repeat(40), name: "山田" }).ats.length, "利用している：".length + 20);
  assert.equal(cleanHearing({ ats: "ほげ", name: "山田" }).ats, "");
  assert.equal(cleanHearing({ ats: "利用していない：HRMOS", name: "山田" }).ats, "利用していない");
  assert.equal(mergeHearing({ ats: "利用している：HRMOS" }, cleanHearing({ ats: "", name: "山田" })).ats, "利用している：HRMOS");
  assert.ok(ATS_NAMES.includes("HRMOS") && ATS_NAMES.includes("MOCHICA") && !ATS_NAMES.includes("その他"));
  assert.deepEqual(HEAR_ITEMS.find((x) => x.k === "ats").names, ATS_NAMES, "画面へ渡す候補");
});
t("ats：名前つきでも「更新時期」は出る・本文にも名前が出る・使っていないなら出ない", () => {
  const rn = HEAR_ITEMS.find((x) => x.k === "atsRenew");
  assert.equal(shown(rn, { ats: "利用している：HRMOS" }), true);
  assert.equal(shown(rn, { ats: "利用している" }), true);
  assert.equal(shown(rn, { ats: "利用していない" }), false);
  assert.equal(shown(rn, {}), false);
  const L = hearingLines({ ...full, ats: "利用している：HRMOS", atsRenew: "2027年3月" }, C).join("\n");
  assert.ok(L.includes("利用している：HRMOS") && L.includes("2027年3月"), L);
});
t("ats：SF への写し（readInputs）は名前つきでも壊れず、勝手に書かない・使っていないは今までどおり", async () => {
  const SFF = await import("../server/mcsffill.js");
  assert.equal(SFF.readInputs({ hearing: { ats: "利用している：HRMOS" } }).some((x) => x.api === "ATS__c"), false);
  assert.equal(SFF.readInputs({ hearing: { ats: "利用していない" } }).some((x) => x.api === "ATS__c" && x.value === "無し"), true);
});
// 2026-12-07 s12：アポに必要な4つ（担当者名・メール・採用目標人数・内定承諾人数）が無いと通らず、そろえば通る
t("アポ必須：担当者名・メール・採用目標人数・内定承諾人数が1つでも無いと止まり、足りない名前が出る", () => {
  for (const [k, label] of [["name", "担当者氏名"], ["mail", "担当者メール"], ["target", "採用目標人数"], ["hired", "内定承諾人数"]]) {
    const h = { ...full, [k]: k === "target" || k === "hired" ? null : "" };
    assert.deepEqual(apoCheck(h, {}, C).block, [label], k);
  }
  assert.ok(apoCheck({ ...full, mail: "abc" }, {}, C).block.includes("担当者メール"), "形が崩れたメールは通らない");
  assert.deepEqual(apoCheck(full, {}, C).block, []);
  const src = fs.readFileSync(new URL("../public/mccall.js", import.meta.url), "utf8");
  assert.ok(src.includes("アポに必要：${m.join(\"・\")}"), "足もとに足りない項目を出す");
});
t("アポ以外の結果では必須ヒアリングを確かめない（サーバーはアポのときだけ apoCheck を呼ぶ）", () => {
  const call = fs.readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
  const i = call.indexOf("apoCheck(hearing || lead.hearing");
  assert.ok(i > 0 && /outcome\s*===\s*"apo"/.test(call.slice(Math.max(0, i - 1500), i)));
});
console.log(`${n}件 ok`);
