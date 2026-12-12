// 値オブジェクト（server/mcmodel_*.js）の試験。DB・通信なし。node dev/mcmodel_test.mjs
// 「今の関数と同じ結果」を守るため、下の legacy* は元の実装を写した固定の見本（元を直しても、この見本は変えない）。
import assert from "node:assert/strict";
import { JstDate, jstYmd } from "../server/mcmodel_jst.js";
import { OwnerName, NONE_KEY, assignedName } from "../server/mcmodel_owner.js";
import { RowKey } from "../server/mcmodel_rowkey.js";
import { PhoneNumber, phoneKeyOf, phoneTail10 } from "../server/mcmodel_phone.js";
import { CompanyName, companyKeyOf } from "../server/mcmodel_company.js";
import { Temperature, hotLabel } from "../server/mcmodel_temperature.js";
import { hireBand, empBand, empSmall99 } from "../server/mcmodel_band.js";
import { Industry } from "../server/mcmodel_industry.js";
import { Lead } from "../server/mcmodel_lead.js";
import { LeadRepository } from "../server/mcmodel_leadrepo.js";
import { GroupRepository } from "../server/mcmodel_grouprepo.js";
import { McStage } from "../server/mcmodel_stage.js";
import { LeadSource, BLANK_SOURCE_LABEL } from "../server/mcmodel_leadsource.js";

let n = 0, ng = 0;
const pending = [];
const fail = (name, e) => { ng++; console.log("NG", name, "\n   ", String(e.message).split("\n")[0]); };
const t = (name, fn) => { n++; try { const r = fn(); if (r && r.then) pending.push(r.catch((e) => fail(name, e))); } catch (e) { fail(name, e); } };

// ---- 元の実装（見本） ----
const digits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");
const legacyPhoneKey = (v) => { let d = digits(v); if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2); return d.length >= 9 ? d : ""; };           // mccall.js:470
const legacyTail10Mql = (v) => { let d = String(v || "").normalize("NFKC").replace(/[^0-9]/g, ""); if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2); return d.length >= 9 ? d.slice(-10) : ""; }; // mcmql.js:101
const legacyTel10Cuts = (v) => { const d = String(v || "").normalize("NFKC").replace(/[^0-9]/g, ""); if (d.length < 10) return ""; const t = d.slice(-10); return /^(\d)\1+$/.test(t) ? "" : t; };   // mccuts.js:267
const legacyCompanyKey = (name) => String(name || "").normalize("NFKC").toLowerCase()
  .replace(/株式会社|有限会社|合同会社|合資会社|合名会社|\(株\)|\(有\)|\(同\)|㈱|㈲/g, "")
  .replace(/[\s・,.、。'"「」()（）\-ー‐]/g, "");                                                                                              // mccall.js:458

const PHONES = ["03-1234-5678", "０３－１２３４－５６７８", "+81 3 1234 5678", "+81-90-1234-5678", "090-1234-5678", "0120-123-456", "0800123456", "123", "", null, undefined,
  "0000000000", "1111111111", "03 (1234) 5678 内線12", "81312345678", "8101234567", "abc", "０９０１２３４５６７８"];
const NAMES = ["株式会社テスト", "テスト（株）", "(株)テスト", "㈱テスト", "ﾃｽﾄ株式会社", "Ａｂｃ　Ｃｏ．", "有限会社 山田・商店", "合同会社A", "社会福祉法人あおぞら", "一般社団法人ねこ", "A", "株式会社", "", null, "ＮＴＴ-データ", "コーヒー　ショップ", "  株式会社  テスト  "];

t("PhoneNumber.key は今の phoneKey と全入力で同じ", () => { for (const p of PHONES) assert.equal(phoneKeyOf(p), legacyPhoneKey(p), `入力 ${p}`); });
t("PhoneNumber.tail10 は mcmql の tail10 と同じ（同一数字の繰り返しだけ空）", () => {
  for (const p of PHONES) { const a = phoneTail10(p), b = legacyTail10Mql(p); const rep = /^(\d)\1+$/.test(b || "x"); assert.equal(a, rep ? "" : b, `入力 ${p}`); }
});
t("PhoneNumber.tail10 は mccuts の tel10 と、10 桁以上では同じ（違うのは +81 形式だけ＝今回の統一で直る所）", () => { for (const p of PHONES) if (digits(p).length >= 10 && !/^81/.test(digits(p))) assert.equal(phoneTail10(p), legacyTel10Cuts(p), `入力 ${p}`); });
t("PhoneNumber の基本", () => {
  assert.equal(PhoneNumber.parse("+81 90-1234-5678").digits, "09012345678");
  assert.equal(PhoneNumber.parse("123").isValid, false);
  assert.equal(PhoneNumber.parse(null), PhoneNumber.NONE);
  assert.equal(PhoneNumber.parse("0120-123-456").isFree, true);
  assert.equal(PhoneNumber.parse("03-1234-5678").equals(PhoneNumber.parse("+81312345678")), true);
  assert.equal(PhoneNumber.parse("").equals(PhoneNumber.parse("")), false);   // 空どうしは同じ番号ではない
});

t("CompanyName.key は今の companyKey と全入力で同じ", () => { for (const s of NAMES) assert.equal(companyKeyOf(s), legacyCompanyKey(s), `入力 ${s}`); });
t("CompanyName の基本", () => {
  assert.equal(CompanyName.of("株式会社テスト").same("テスト（株）"), true);
  assert.equal(CompanyName.of("A").isUsable, false);          // 2 文字未満は鍵にしない
  assert.equal(CompanyName.of("A").same("A"), false);
  assert.equal(CompanyName.of(null).key, "");
});

t("JstDate", () => {
  assert.equal(jstYmd(Date.parse("2026-12-09T15:30:00Z")), "2026-12-10");     // UTC 15:30 は JST では翌日
  assert.equal(jstYmd(Date.parse("2026-12-09T14:59:59Z")), "2026-12-09");
  assert.equal(jstYmd("読めない"), "");                                          // 0 にしない
  assert.equal(jstYmd(null), "");
  assert.equal(JstDate.fromMs(new Date("2026-01-01T00:00:00Z")).ymd, "2026-01-01");
});
t("OwnerName", () => {
  assert.equal(OwnerName.of(NONE_KEY).isNone, true);
  assert.equal(OwnerName.of("").isNone, true);
  assert.equal(OwnerName.of(null).isNone, true);
  assert.equal(OwnerName.of("山田 太郎").same("山田　太郎"), true);          // 全角空白も同じ人
  assert.equal(OwnerName.of("Ａ").same("a"), true);
  assert.equal(OwnerName.NONE.same(OwnerName.NONE), false);                  // 未割り振りどうしは同じ人ではない
});
t("RowKey は '|' が入っても往復できる", () => {
  for (const [l, k] of [["l1", "r1"], ["l|x", "r|y"], ["a%b", "c%7Cd"], ["l", "12"]]) {
    const r = RowKey.parse(RowKey.of(l, k).toString());
    assert.equal(r.listKey, l); assert.equal(r.rowKey, k);
  }
  assert.equal(RowKey.of("", "x"), null); assert.equal(RowKey.parse("nobar"), null);
});
t("Temperature は今の 3/2/他 と同じ。NULL は未判定", () => {
  const legacy = (hot) => { const h = Number(hot) || 0; return h >= 3 ? "ホット" : h === 2 ? "ウォーム" : "コールド"; };    // mcflow.js:111 ほか
  for (const h of [3, 4, 2, 1, 0, null, undefined, "", "3", "2", "x", NaN, -1]) assert.equal(hotLabel(h), legacy(h), `入力 ${h}`);
  assert.equal(Temperature.of(null).isJudged, false);
  assert.equal(Temperature.of(0).isJudged, true);
  assert.equal(Temperature.of(3).cls, "hot");
});
t("帯", () => {
  assert.equal(hireBand(2), "1〜2名"); assert.equal(hireBand(51), "51名以上"); assert.equal(hireBand(0), null);
  assert.equal(empBand("120名"), "100〜299人"); assert.equal(empBand("50～100人未満"), "30〜99人"); assert.equal(empBand("～20人未満"), "1〜29人"); assert.equal(empBand("不明"), null);
  assert.equal(empSmall99("99名"), true); assert.equal(empSmall99("100名"), false); assert.equal(empSmall99("50名以上"), null); assert.equal(empSmall99("～50人未満"), true); assert.equal(empSmall99(""), null);
});
t("McStage", () => {
  assert.equal(McStage.parse("01：新規").isKakeru, true);
  assert.equal(McStage.parse("LS:99 アーカイブ").isArchive, true);
  assert.equal(McStage.parse("リサイクル").isRecycle, true);
  assert.equal(McStage.parse("独自の値"), McStage.UNKNOWN);
  assert.equal(McStage.parse("05：コンバート").isKakeru, false);
});
t("LeadSource", () => {
  assert.equal(LeadSource.of("なし").label, BLANK_SOURCE_LABEL);
  assert.equal(LeadSource.of("").isBlank, true);
  assert.equal(LeadSource.of(" Ｂｏｘｉｌ ").value, "Boxil");
});

t("assignedName は未割り振りの印を空にする（名前はそのまま）", () => { assert.equal(assignedName("__none__"), ""); assert.equal(assignedName(null), ""); assert.equal(assignedName(""), ""); assert.equal(assignedName("山田 太郎"), "山田 太郎"); });
t("Industry", () => {
  const opts = [{ value: "IT・通信", label: "IT・通信" }, { value: "製造", label: "製造" }];
  assert.equal(Industry.pick(opts, { id: 1, words: ["IT・通信"] }).value, "IT・通信");
  assert.equal(Industry.pick(opts, { id: 1, words: ["IT・通信"] }).isDecided, true);
  assert.equal(Industry.pick(null, { id: 1, words: ["x"] }).isDecided, false);          // 選択肢が読めなければ決めない
  assert.equal(Industry.of("  ").isDecided, false);
  assert.equal(Industry.of("製造").value, "製造");
});
t("Lead.fromCsv は今の CSV 取り込みと同じ cols を作る", () => {
  const l = Lead.fromCsv({ company: " <b>株式会社テスト</b> ", phone: "０３-1234-5678", person: "山田", sfLeadId: "00Qabcdefghijklm", extra: { 部署: "営業", 空: "" } });
  assert.deepEqual(l.toCols(5), { list_id: 5, src: "csv", src_key: "0312345678", company: "株式会社テスト", phone: "０３-1234-5678", person: "山田", sf_lead_id: "00Qabcdefghijklm", data: { 部署: "営業" } });
  assert.equal(l.isBad, false);
  assert.equal(Lead.fromCsv({ company: "", phone: "123" }).isBad, true);                    // 会社名なし・電話 9 桁未満
  assert.equal(Lead.fromCsv({ company: "", phone: "03-1234-5678" }).isBad, false);
  assert.equal(Lead.fromCsv({ company: "株式会社甲乙", phone: "" }).toCols(1).src_key, "co:甲乙");   // 電話が無ければ会社名の鍵
  assert.equal(Lead.fromCsv({ company: "A", sfLeadId: "bad" }).sfLink.isLinked, false);
});
t("Lead.fromDoc は今の DOC 取り込みと同じ cols・ctx を作る", () => {
  const l = Lead.fromDoc({ id: 7, company: "乙商事", person: "鈴木", phone: "03-1111-2222", email: "a@b.jp", lead_id: "00Qabcdefghijklm" }, { moveId: 9 });
  assert.deepEqual(l.toCols(3), { list_id: 3, src: "doc", src_key: "7", company: "乙商事", phone: "03-1111-2222", person: "鈴木", sf_lead_id: "00Qabcdefghijklm", cross_from: "DOC", cross_id: 9 });
  assert.deepEqual(l.ctxData, { email: "a@b.jp" });
});
t("Lead.fromBales / fromSf / toApi / toSfLead", () => {
  const b = Lead.fromBales({ company_name: "丙工業", personalTel: "090-1111-2222", targetName: "佐藤" });
  assert.equal(b.company.raw, "丙工業"); assert.equal(b.contact.person, "佐藤"); assert.equal(b.rawPhone, "090-1111-2222");
  const s = Lead.fromSf({ Id: "00Qabcdefghijklm", Company: "丁株式会社", LastName: "高橋", Phone: "+81 3 1234 5678", LeadSource: "なし", Status: "01：新規" });
  assert.equal(s.sfLink.leadId, "00Qabcdefghijklm"); assert.equal(s.contact.phone.digits, "0312345678"); assert.equal(s.source.isBlank, true); assert.equal(s.stage.isKakeru, true);
  assert.equal(s.toApi().stage, "01"); assert.equal(s.toApi().source, "（未記録）");
  assert.equal(b.toSfLead("012xxxx").LastName, "佐藤"); assert.equal(Lead.fromBales({ companyName: "X" }).toSfLead("r").LastName, "ご担当者");
});
t("LeadRepository は addLeadUnique に今と同じ形で渡す", async () => {
  const calls = []; const repo = new LeadRepository(async (cols, ctx) => { calls.push([cols, ctx]); return { added: true, id: 1 }; });
  const r = await repo.insertUnique(Lead.fromCsv({ company: "戊己商会", phone: "06-1234-5678", extra: { k: "v" } }), 4);
  assert.equal(r.added, true); assert.equal(calls[0][0].list_id, 4); assert.deepEqual(calls[0][1], { data: { k: "v" } });
  assert.throws(() => new LeadRepository(null));
});
t("Lead.fromBalesRow は今の from-bales と同じ cols・ctx を作る", () => {
  const r = { row_key: "r9", hot: 3, lid: "00Qabcdefghijklm", data: { companyName: "甲商事", companyTel1: "03-1234-5678", targetName: "山田" } };
  const c = { next_at: "2026-12-10T00:00:00Z", attempts: 2 };
  const l = Lead.fromBalesRow(r, { listKey: "L1", carry: c, nextWhy: "追いかけ" });
  assert.deepEqual(l.toCols(8), { list_id: 8, src: "bales", src_key: "L1|r9", company: "甲商事", phone: "03-1234-5678", person: "山田", sf_lead_id: "00Qabcdefghijklm", hot: 3, next_at: c.next_at, next_why: "追いかけ", attempts: 2 });
  assert.equal(l.ctxData, r.data);
  assert.deepEqual(l.banArgs, { company: "甲商事", phone: "03-1234-5678", leadId: "00Qabcdefghijklm" });
  const a = Lead.fromBalesRow({ ...r, lid: null }, { listKey: "L1", carry: c, assignedTo: "u@example.test" });
  assert.equal(a.toCols(8).sf_lead_id, null); assert.equal(a.toCols(8).assigned_to, "u@example.test");
  assert.equal(Lead.fromBalesRow({ ...r, lid: "形が違う" }, { listKey: "L1", carry: c }).toCols(1).sf_lead_id, "形が違う");   // 今の呼び出しはそのまま渡していた
});
t("Lead.fromSfRow は今の SF 取り込みと同じ cols・ctx を作る", () => {
  const row = { company: "乙工業", phone: "06-1111-2222", person: "鈴木", sf_lead_id: "00Qabcdefghijklm", hot: 2, data: { k: "v" } };
  const l = Lead.fromSfRow(row, { Id: "00Qabcdefghijklm123456" });
  assert.deepEqual(l.toCols(4), { list_id: 4, src: "sf", src_key: "00Qabcdefghijklm12", company: "乙工業", phone: "06-1111-2222", person: "鈴木", sf_lead_id: "00Qabcdefghijklm", data: { k: "v" }, hot: 2 });
  assert.deepEqual(l.ctxData, { k: "v" });
});
t("Lead.fromBalesParts は今の BALES 取り込み（追いかけ・引き継ぎ・大量割り振り）と同じ cols・ctx を作る", () => {
  const at = new Date("2026-12-10T00:00:00Z");
  const a = Lead.fromBalesParts({ company: "戊商事", phone: "03-9999-0000", person: "高橋", srcKey: "L|k1", lid: "形が違う", extra: { hot: 1, assigned_to: "u@x.test", next_at: at, next_why: "なぜ", handover_at: at, handover_owner: "o" } });
  assert.deepEqual(a.toCols(7), { list_id: 7, src: "bales", src_key: "L|k1", company: "戊商事", phone: "03-9999-0000", person: "高橋", sf_lead_id: "形が違う", hot: 1, assigned_to: "u@x.test", next_at: at, next_why: "なぜ", handover_at: at, handover_owner: "o" });
  assert.deepEqual(a.ctxData, {});
  const s = (lid) => Lead.fromBalesParts({ company: "己", phone: "1", srcKey: "k", lid, strictLid: true }).toCols(1).sf_lead_id;   // 大量割り振りは形が正しいときだけ
  assert.equal(s("00Qabcdefghijklm"), "00Qabcdefghijklm"); assert.equal(s("形が違う"), null); assert.equal(s(null), null);
  assert.equal(Lead.fromBalesParts({ company: "己", phone: "1", srcKey: "k", lid: "", extra: {} }).toCols(1).sf_lead_id, null);
});
t("GroupRepository は渡された関数にそのまま委ねる（読みと書きの入口が名前で分かれている）", async () => {
  const log = []; const repo = new GroupRepository({ find: async (id) => (log.push(["find", id]), { id }), members: async (id) => (log.push(["members", id]), {}), balesKeys: async (f) => (log.push(["keys", f]), []), syncImportLink: async (im, o) => (log.push(["sync", im, o]), null) });
  await repo.find(3); await repo.members(3); await repo.balesKeys({ a: 1 }); await repo.syncImportLink({ l: "x" }, { fresh: true });
  assert.deepEqual(log.map((x) => x[0]), ["find", "members", "keys", "sync"]); assert.deepEqual(log[3][2], { fresh: true });
});
await Promise.all(pending);
console.log(`mcmodel_test: ${n - ng}/${n} 合格`);
process.exit(ng ? 1 : 0);
