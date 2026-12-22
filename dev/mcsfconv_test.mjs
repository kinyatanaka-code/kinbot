// コンバート済みの SF リードの付け替え（server/mcsfconv.js）と、紐づけの修復の判定（server/mclinkfix.js judgeLink）の試験（2026-12-21 福井さん）
//
// 何を確かめるか（生活協同組合くまもと：5月に失注で終わった商談のコンバート済みリードに結びつき、12月の架電が商談に付いていた）：
//   1. 付け替え先の選び方：会社名が同じ・コンバートしていない・禁止でないもの。電話も同じ → 新しく触られた の順。電話だけ同じは選ばない
//   2. 商談が進行中なら付け替えない（open）。終わっていれば既存へ（relink）、無ければ作る（created）。業種が無い・禁止なら作らずに理由を返す
//   3. 紐づけの修復：コンバート済みで商談が終わったものを「converted」として見つける。進行中・読めていないものは触らない。架電が終わったものは作らない
//   4. 重さ：候補 50件 × 2,000回の選び方が十分速い（夜の修復で数千件を見るため）
// SF・DB には一切つながない（SF の問い合わせ・作成は偽物。DB を使う swapConverted はここでは呼ばない）。
// 使い方：node dev/mcsfconv_test.mjs
import assert from "node:assert/strict";
import { pickActive, resolveConverted, taskToConverted, coCore, _test } from "../server/mcsfconv.js";
import { judgeLink } from "../server/mclinkfix.js";

let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ok ${name}`); };

const CONV = { Id: "00QQ9000017eIeQMAU", IsConverted: true, Company: "生活協同組合くまもと", LastName: "牧下", Phone: "096-284-6008", Industry: "小売",
  ConvertedAccountId: "0011000001LquBHAAZ", ConvertedOpportunityId: "006Q900001eONaEIAW", ConvertedOpportunity: { IsClosed: true, StageName: "99：失注" } };
const A = { Id: "00QQ900001KmfrFMAR", Company: "生活協同組合くまもと", Phone: "096-284-6008", IsConverted: false, LastModifiedDate: "2026-10-06T06:54:19Z" };
const B = { Id: "00QQ900001AEQyrMAH", Company: "生活協同組合くまもと", Phone: "096-284-6008", IsConverted: false, LastModifiedDate: "2026-06-18T03:00:03Z" };

console.log("1. 付け替え先の選び方");
await ok("電話と会社名が同じで、新しく触られた方を選ぶ（くまもと）", () => {
  const r = pickActive(CONV, [B, A]); assert.equal(r.pick.Id, A.Id); assert.equal(r.why, "電話と会社名が同じ");
});
await ok("電話が同じものを、電話の違う新しいものより先に選ぶ", () => {
  const C = { ...A, Id: "00QQ900001XXXXXXXX", Phone: "03-1111-2222", LastModifiedDate: "2026-12-01T00:00:00Z" };
  assert.equal(pickActive(CONV, [C, B]).pick.Id, B.Id);
});
await ok("電話だけ同じ別の会社は選ばない・コンバート済みと自分自身も選ばない", () => {
  const other = { ...A, Company: "くまもと生協サービス株式会社" };
  assert.deepEqual(pickActive(CONV, [other, { ...A, IsConverted: true }, { ...CONV, IsConverted: false }]), {});
});
await ok("会社名のゆれ（株式会社・全角半角・空白）は同じとみなす", () => {
  assert.equal(coCore("株式会社 ＡＢＣ商事"), coCore("ABC商事（本社）"));
  const r = pickActive({ ...CONV, Company: "株式会社ABC" }, [{ ...A, Company: "ＡＢＣ 株式会社" }]); assert.equal(r.pick.Id, A.Id);
});
await ok("禁止のリードは選ばず、同じ会社が禁止だけなら ban を返す", () => {
  assert.equal(pickActive(CONV, [{ ...A, Ban_Type__c: "なし" }]).pick.Id, A.Id);
  const r = pickActive(CONV, [{ ...A, Ban_Type__c: "全面禁止" }]); assert.ok(!r.pick); assert.equal(r.ban.Id, A.Id);
});

console.log("2. SF で付け替え先を決める（SF は偽物）");
const fake = (conv, cands, { acctInd = "" } = {}) => {
  const calls = { q: [], mk: [] };
  _test.set({
    q: async (_o, soql) => { calls.q.push(soql);
      if (/FROM Lead WHERE Id=/.test(soql)) return { records: conv ? [conv] : [] };
      if (/FROM Account/.test(soql)) return { records: [{ Industry: acctInd }] };
      if (/IsConverted = false/.test(soql)) { assert.match(soql, /RecordType\.Name = 'Mochica（リード）'/); return { records: cands }; }
      throw new Error("想定外の問い合わせ " + soql); },
    mk: async (_o, obj, f) => { calls.mk.push({ obj, f }); return { id: "00QQ900009NEWLEAD1" }; },
    rt: async () => "012RT0000000001", uid: async () => "005USER00000001",
  });
  return calls;
};
await ok("商談が終わっていて同じ会社のリードがある → 既存へ（作らない）", async () => {
  const c = fake(CONV, [B, A]); const r = await resolveConverted("o", CONV.Id, { by: "x@example.com" });
  assert.equal(r.how, "relink"); assert.equal(r.id, A.Id); assert.equal(c.mk.length, 0);
});
await ok("商談が進行中 → 付け替えない（open）", async () => {
  const c = fake({ ...CONV, ConvertedOpportunity: { IsClosed: false, StageName: "03：提案" } }, [A]);
  const r = await resolveConverted("o", CONV.Id); assert.equal(r.how, "open"); assert.equal(r.stage, "03：提案"); assert.equal(c.q.length, 1);
});
await ok("コンバートしていない → そのまま（same）", async () => {
  fake({ ...CONV, IsConverted: false }, []); assert.equal((await resolveConverted("o", CONV.Id)).how, "same");
});
await ok("商談なし（取引先だけにコンバート）は終わったものとして扱う", async () => {
  fake({ ...CONV, ConvertedOpportunityId: null, ConvertedOpportunity: null }, [A]); assert.equal((await resolveConverted("o", CONV.Id)).how, "relink");
});
await ok("候補が無い → Mochica（リード）を作る（会社名・担当・電話・業種・持ち主）", async () => {
  const c = fake(CONV, []); const r = await resolveConverted("o", CONV.Id, { by: "x@example.com" });
  assert.equal(r.how, "created"); assert.equal(r.id, "00QQ900009NEWLEAD1");
  const f = c.mk[0].f; assert.equal(c.mk[0].obj, "Lead"); assert.equal(f.RecordTypeId, "012RT0000000001"); assert.equal(f.Company, "生活協同組合くまもと");
  assert.equal(f.LastName, "牧下"); assert.equal(f.Phone, "096-284-6008"); assert.equal(f.Industry, "小売"); assert.equal(f.OwnerId, "005USER00000001");
});
await ok("リードの業種が空なら取引先の業種で作る・どちらも空なら作らずに理由を返す", async () => {
  let c = fake({ ...CONV, Industry: "" }, [], { acctInd: "医療" }); await resolveConverted("o", CONV.Id); assert.equal(c.mk[0].f.Industry, "医療");
  c = fake({ ...CONV, Industry: "" }, [], { acctInd: "" });
  await assert.rejects(resolveConverted("o", CONV.Id), /業種が空.*SF にリードを作る/); assert.equal(c.mk.length, 0);
});
await ok("禁止の会社は作らない（リード自体が禁止・同じ会社が全部禁止）", async () => {
  let c = fake({ ...CONV, Ban_Type__c: "全面禁止" }, []); await assert.rejects(resolveConverted("o", CONV.Id), /アプローチ禁止/); assert.equal(c.mk.length, 0);
  c = fake(CONV, [{ ...A, Ban_Type__c: "電話禁止" }]); await assert.rejects(resolveConverted("o", CONV.Id), /アプローチ禁止（電話禁止）/); assert.equal(c.mk.length, 0);
});
await ok("SF に無い・ID でない・作成を断られた → 何が起きたか・どうすればいいかを返す", async () => {
  fake(null, []); await assert.rejects(resolveConverted("o", CONV.Id), /見つかりません.*結びつけ直してください/);
  await assert.rejects(resolveConverted("o", "006Q900001eONaEIAW"), /SF のリードの ID ではありません/);
  _test.set({ q: async (_o, s) => ({ records: /WHERE Id=/.test(s) ? [CONV] : [] }), mk: async () => { throw new Error("REQUIRED_FIELD_MISSING: 業種"); }, rt: async () => "012RT", uid: async () => "" });
  await assert.rejects(resolveConverted("o", CONV.Id), /SF に断られました（REQUIRED_FIELD_MISSING/);
});
await ok("会社名の引用符で SOQL が壊れない", async () => {
  const c = fake({ ...CONV, Company: "O'Neil 商事" }, []); await resolveConverted("o", CONV.Id);
  assert.ok(c.q.some((s) => s.includes("Company = 'O\\'Neil 商事'")));
});
_test.set({});

console.log("2b. 商談が進んでいるコンバート済みリードの活動（2026-12-18 岩浪さんの困ったボタン）");
const FLOW = 'SF task 400: [{"message":"「TODO_作成・編集時」処理失敗により… CANNOT_EXECUTE_FLOW_TRIGGER: … FIELD_CUSTOM_VALIDATION_EXCEPTION: SS02に上げるには初回商談対応者の入力が必要です。ExceptionCode"}]';
const tk = (lead, rules) => { const made = []; _test.set({ q: async () => ({ records: lead ? [lead] : [] }) });
  return { made, mk: async (_o, d) => { made.push(d); for (const [re, msg] of rules) if (re.test(d.WhatId || "")) throw new Error(msg); return { id: "00T1" }; } }; };
const D0 = { WhoId: CONV.Id, Subject: "s", Description: "本文" }, OPP = "0062r000004OizSAAS", ACC = "0012r00000D06eXAAR";
await ok("リードの取引先が空でも、商談の取引先に付け替えて書ける（株式会社Ling）", async () => {
  const t = tk({ ConvertedContactId: "0032r00000Aqp1HAAR", ConvertedAccountId: null, ConvertedOpportunityId: OPP, ConvertedOpportunity: { AccountId: ACC } }, [[/^006/, FLOW]]);
  assert.equal((await taskToConverted("o", D0, t.mk)).id, "00T1"); assert.deepEqual(t.made.map((d) => d.WhatId), [OPP, ACC]);
  assert.equal(t.made[1].WhoId, "0032r00000Aqp1HAAR"); assert.match(t.made[1].Description, /^本文\n（.*SS02に上げるには初回商談対応者/);
});
await ok("断られなければ商談に付けたまま・別のエラーは付け替えない", async () => {
  const lead = { ConvertedContactId: "003A", ConvertedAccountId: ACC, ConvertedOpportunityId: OPP, ConvertedOpportunity: { AccountId: ACC } };
  let t = tk(lead, []); await taskToConverted("o", D0, t.mk); assert.deepEqual(t.made.map((d) => d.WhatId), [OPP]);
  t = tk(lead, [[/^006/, "SF task 401: INVALID_SESSION_ID"]]); await assert.rejects(taskToConverted("o", D0, t.mk), /INVALID_SESSION/); assert.equal(t.made.length, 1);
});
await ok("取引先がどこにも無い・取引先でも断られたときは、読める日本語で返す", async () => {
  let t = tk({ ConvertedContactId: "003A", ConvertedAccountId: null, ConvertedOpportunityId: OPP, ConvertedOpportunity: null }, [[/^006/, FLOW]]);
  await assert.rejects(taskToConverted("o", D0, t.mk), (e) => /入力規則「SS02に上げるには初回商談対応者の入力が必要です」/.test(e.message) && !/SF task 400/.test(e.message));
  t = tk(null, []); await assert.rejects(taskToConverted("o", D0, t.mk), /コンバート先が SF で見つかりません/);
});
console.log("3. 紐づけの修復の判定（コンバート済み）");
const rec = (id, o = {}) => ({ type: "lead", id, company: "生活協同組合くまもと", phones: ["096-284-6008"], conv: false, ban: "", ...o });
const idx = (hits) => ({ index: { by: new Map(), convByAcct: new Map(), n: 0 }, recs: hits });
const byId = (hits) => new Map(hits.map((r) => [r.id.slice(0, 15), r]));
const T = (o = {}) => ({ company: "生活協同組合くまもと", phones: ["0962846008"], banned: false, sf_lead_id: CONV.Id, sf_acct_id: null, ...o });
const hits = [rec(CONV.Id, { conv: true })];
await ok("商談が終わったコンバート済み → converted（自動で探して作る）", () => {
  const x = judgeLink(T({ convOpen: false }), idx(hits), byId(hits));
  assert.equal(x.kind, "converted"); assert.equal(x.action, "recreate"); assert.equal(x.auto, true);
});
await ok("商談が進行中・まだ読めていない → 触らない", () => {
  assert.equal(judgeLink(T({ convOpen: true }), idx(hits), byId(hits)), null);
  assert.equal(judgeLink(T({}), idx(hits), byId(hits)), null);
});
await ok("架電が終わったリードは作らない（要確認）・禁止の会社も要確認", () => {
  const x = judgeLink(T({ convOpen: false, done: true }), idx(hits), byId(hits)); assert.equal(x.auto, false); assert.equal(x.action, "recreate");
  const y = judgeLink(T({ convOpen: false, banned: true }), idx(hits), byId(hits)); assert.equal(y.auto, false); assert.equal(y.action, "");
});
await ok("コンバートしていないリードは今までどおり問題なし", () => {
  const h = [rec(CONV.Id)]; assert.equal(judgeLink(T({ convOpen: false }), idx(h), byId(h)), null);
});

console.log("4. 重さ");
await ok("候補 50件 × 2,000回の選び方が 1.5秒以内", () => {
  const cands = Array.from({ length: 50 }, (_, i) => ({ ...A, Id: `00QQ9000${String(i).padStart(10, "0")}`, Phone: i % 7 ? "03-0000-0000" : A.Phone, LastModifiedDate: `2026-0${1 + (i % 9)}-01` }));
  const t0 = Date.now(); for (let i = 0; i < 2000; i++) pickActive(CONV, cands); const ms = Date.now() - t0;
  console.log(`    ${ms}ms`); assert.ok(ms < 1500, `${ms}ms`);
});

console.log(`\nすべて通りました（${pass}件）`);
process.exit(0);
