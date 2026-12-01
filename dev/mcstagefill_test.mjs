// リードの状況を SF の入力規則で断られても埋めて動かす（server/mcstagefill.js）の確かめ（2026-12-01 福井さん）
//   node dev/mcstagefill_test.mjs
import assert from "node:assert/strict";
import { parseSfErrors, blankFieldsOf, neededFields, fitValue, writeStatusWithFill } from "../server/mcstagefill.js";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";

let n = 0; const ok = (name, fn) => Promise.resolve(fn()).then(() => { n++; console.log(`ok ${name}`); });

// SF の返事の形（sfUpdateRecord が投げる文）
const sfErr = (arr) => new Error(`SF update 400: ${JSON.stringify(arr).slice(0, 300)}`);
const RULE = "FIELD_CUSTOM_VALIDATION_EXCEPTION";

// Lead の項目の定義（describe）と入力規則の見本
const FIELDS = [
  { name: "Status", label: "リード状況", type: "picklist", updateable: true, picklistValues: [{ value: "ジャッジ" }, { value: "リサイクル" }] },
  { name: "Field1__c", label: "お断り理由", type: "picklist", updateable: true, picklistValues: [{ value: "時期が合わない", active: true }, { value: "予算がない", active: true }] },
  { name: "Recycle_Date__c", label: "リサイクル日", type: "date", updateable: true },
  { name: "Recycle_Reason__c", label: "リサイクル理由", type: "picklist", updateable: true, picklistValues: [{ value: "長期不在", active: true }] },
  { name: "Website", label: "Web サイト", type: "url", updateable: true, length: 255 },
  { name: "Formula__c", label: "数式", type: "string", updateable: false },
  { name: "OwnerId", label: "所有者", type: "reference", updateable: true },
];
const RULES = [
  { name: "Judge_Reason", message: "ジャッジにするにはお断り理由を入れてください", displayField: "", formula: 'AND(ISPICKVAL(Status, "ジャッジ"), ISBLANK(TEXT(Field1__c)))' },
  { name: "Recycle_Need", message: "リサイクルにはリサイクル日とリサイクル理由が必要です", displayField: "Status", formula: 'AND(ISPICKVAL(Status,"リサイクル"), OR(ISNULL(Recycle_Date__c), ISPICKVAL(Recycle_Reason__c, "")))' },
];
// SF のまね：入力規則を式どおりに確かめる小さな偽物
function fakeSf(start = {}) {
  const rec = { ...start }; const writes = [];
  return { rec, writes, deps: {
    describe: async () => ({ fields: FIELDS }),
    rules: async () => RULES,
    readLead: async (apis) => Object.fromEntries(apis.map((a) => [a, rec[a] ?? null])),
    update: async (f) => {
      const next = { ...rec, ...f }; const errs = [];
      if (next.Status === "ジャッジ" && !next.Field1__c) errs.push({ message: RULES[0].message, errorCode: RULE, fields: [] });
      if (next.Status === "リサイクル" && (!next.Recycle_Date__c || !next.Recycle_Reason__c)) errs.push({ message: RULES[1].message, errorCode: RULE, fields: ["Status"] });
      if (errs.length) throw sfErr(errs);
      writes.push(f); Object.assign(rec, f);
    },
  } };
}

await ok("返事を1件ずつに分ける（JSON）", () => {
  const e = parseSfErrors(sfErr([{ message: "理由を入れて", errorCode: RULE, fields: ["Field1__c"] }]).message);
  assert.deepEqual(e, [{ code: RULE, message: "理由を入れて", fields: ["Field1__c"] }]);
});
await ok("返事が300字で切れていても拾う", () => {
  const long = "あ".repeat(120);
  const e = parseSfErrors(sfErr([{ message: long, errorCode: RULE, fields: [] }, { message: long, errorCode: RULE, fields: [] }]).message);
  assert.ok(e.length >= 1 && e[0].message.startsWith("あ"));
});
await ok("式から空を見ている項目を読む", () => {
  assert.deepEqual(blankFieldsOf(RULES[1].formula).sort(), ["Recycle_Date__c", "Recycle_Reason__c"]);
  assert.deepEqual(blankFieldsOf('AND(ISPICKVAL(Status,"x"), LEN(Title)=0, TEXT(Industry)="")').sort(), ["Industry", "Title"]);
  assert.deepEqual(blankFieldsOf("ISBLANK(Status)"), []);   // 状況そのものは埋めない
});
await ok("文言が同じ入力規則から項目を割り出す（返事に fields が無いとき）", () => {
  const m = neededFields([{ code: RULE, message: RULES[0].message, fields: [] }], RULES);
  assert.deepEqual([...m.keys()], ["Field1__c"]);
});
await ok("型に合わない値は入れない", () => {
  const pick = FIELDS[1];
  assert.equal(fitValue(pick, "時期が合わない"), "時期が合わない");
  assert.equal(fitValue(pick, "知らない値"), null);
  assert.equal(fitValue({ type: "date" }, "", { today: "2026-12-01" }), "2026-12-01");
  assert.equal(fitValue({ type: "email" }, "abc"), null);
  assert.equal(fitValue({ type: "int" }, "30人"), 30);
});
await ok("通るときは1回で終わり、分かっている値を読みに行かない", async () => {
  const sf = fakeSf(); let asked = 0;
  const r = await writeStatusWithFill("ジャッジ", sf.deps, { known: () => { asked++; return {}; }, today: "2026-12-01" });
  // ジャッジは理由が空なので断られる → 入力欄を返す（何も書かない）
  assert.equal(r.ok, false); assert.equal(sf.writes.length, 0); assert.equal(asked, 1);
  assert.deepEqual(r.need.map((x) => x.api), ["Field1__c"]);
  assert.ok(r.need[0].options.length === 2);
  const sf2 = fakeSf({ Field1__c: "予算がない" }); let asked2 = 0;
  const r2 = await writeStatusWithFill("ジャッジ", sf2.deps, { known: () => { asked2++; return {}; } });
  assert.equal(r2.ok, true); assert.equal(asked2, 0); assert.deepEqual(sf2.writes, [{ Status: "ジャッジ" }]);
});
await ok("架電の記録で埋めて、状況と一緒に1回で書く", async () => {
  const sf = fakeSf();
  const r = await writeStatusWithFill("ジャッジ", sf.deps, { known: { Field1__c: { value: "時期が合わない", src: "12/01 の架電の記録" } } });
  assert.equal(r.ok, true);
  assert.deepEqual(sf.writes, [{ Field1__c: "時期が合わない", Status: "ジャッジ" }]);
  assert.equal(r.filled[0].label, "お断り理由"); assert.equal(r.filled[0].src, "12/01 の架電の記録");
});
await ok("日付は今日で埋め、選択肢が分からなければ自動の値も見せて聞く", async () => {
  const sf = fakeSf();
  const r = await writeStatusWithFill("リサイクル", sf.deps, { known: {}, today: "2026-12-01" });
  assert.equal(r.ok, false); assert.equal(sf.writes.length, 0);
  const by = Object.fromEntries(r.need.map((x) => [x.api, x]));
  assert.ok(by.Recycle_Reason__c && !by.Recycle_Reason__c.value);
  assert.equal(by.Recycle_Date__c.value, "2026-12-01"); assert.equal(by.Recycle_Date__c.src, "今日の日付");
  // 画面で入れた値で書き直す
  const r2 = await writeStatusWithFill("リサイクル", sf.deps, { fills: { Recycle_Reason__c: "長期不在", Recycle_Date__c: "2026-12-01", OwnerId: "005x", Formula__c: "x" } });
  assert.equal(r2.ok, true);
  assert.deepEqual(sf.writes, [{ Recycle_Reason__c: "長期不在", Recycle_Date__c: "2026-12-01", Status: "リサイクル" }]);   // 所有者・数式は書かない
});
await ok("自動の変更（ask:false）は入力欄を返さずに理由を投げる", async () => {
  const sf = fakeSf();
  await assert.rejects(writeStatusWithFill("ジャッジ", sf.deps, { known: {}, ask: false }), (e) => e.rule && /お断り理由/.test(e.message));
});
await ok("入力規則以外で断られたら、そのまま投げる", async () => {
  const sf = fakeSf(); sf.deps.update = async () => { throw sfErr([{ message: "bad value", errorCode: "INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST", fields: ["Status"] }]); };
  await assert.rejects(writeStatusWithFill("ジャッジ", sf.deps, {}), (e) => !e.rule && /INVALID_OR_NULL/.test(e.message));
});
await ok("空でないのに止められた（値の組み合わせの決まり）は理由を返す", async () => {
  const sf = fakeSf({ Field1__c: "予算がない" }); sf.deps.update = async () => { throw sfErr([{ message: RULES[0].message, errorCode: RULE, fields: [] }]); };
  await assert.rejects(writeStatusWithFill("ジャッジ", sf.deps, {}), (e) => e.rule && /断られました/.test(e.message));
});

// ---- 重さ：入力規則 120 件（SF で読める上限）・項目 800 個のリードで、インサイド30人が同時に状況を変えても止まらないか ----
const BIG_FIELDS = [...FIELDS, ...rowsOf(800, (i) => ({ name: `X${i}__c`, label: `項目${i}`, type: i % 3 ? "string" : "picklist", updateable: true, length: 255, picklistValues: rowsOf(40, (k) => ({ value: `v${k}`, active: true })) }))];
const BIG_RULES = [...RULES, ...rowsOf(118, (i) => ({ name: `R${i}`, message: `決まり${i}：項目${i}を入れてください`, displayField: "", formula: `AND(ISPICKVAL(Status,"x${i}"), ${rowsOf(20, (k) => `ISBLANK(X${(i + k) % 800}__c)`).join(", ")})` }))];
const big = () => { const sf = fakeSf(); sf.deps.describe = async () => ({ fields: BIG_FIELDS }); sf.deps.rules = async () => BIG_RULES; return sf; };
await perf(`入力規則 ${BIG_RULES.length} 件・項目 ${BIG_FIELDS.length} 個で 1 件埋めて書く`, async () => {
  const sf = big(); const r = await writeStatusWithFill("ジャッジ", sf.deps, { known: { Field1__c: { value: "時期が合わない", src: "架電" } } }); assert.equal(r.ok, true);
}, { ms: 50, block: BUDGET.blockMs });
await perf(`${SCALE.users} 人が同時に変える`, async () => {
  await Promise.all(rowsOf(SCALE.users, () => { const sf = big(); return writeStatusWithFill("リサイクル", sf.deps, { known: {}, today: "2026-12-01" }); }));
}, { ms: 300, block: BUDGET.blockMs });
console.log(`done ${n} 件`);
