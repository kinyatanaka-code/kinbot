// グループの会社が架けるリストのどの条件で落ちたかを数える（server/mcflow.js flowWhyOf。2026-12-15 福井さん「過去失注 A・B が弾かれる条件を精査」）を確かめる。
//   確かめること：
//     ① SF のリード ID（15けた）→ 会社名の鍵の順で統合リードに結びつき、同じ会社の重複リードは1社で数える。結びつかない会社は miss に出る
//     ② 落ちた理由（drop）と、条件1つだけを外したら入る数（lift）が合う。外せない禁止（lock）は lift に出ない
//     ③ まとめて外す（combo）ときも、アポ済み・お断りは残す
//     ④ 本番の量（統合リード13万件・グループ2,000件）で重くない
//   使い方：node dev/mcflowwhy_test.mjs
import assert from "node:assert/strict";
import { flowWhyOf, flowRowsOf, flowJudge, forceStage, FORCE_DROP } from "../server/mcflow.js";
import { ICP_DEFAULT, cleanCfg, compileCond, FLOW_KAKERU } from "../server/mcicp.js";
import { perf } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

const cfg = cleanCfg(ICP_DEFAULT);
const fn = compileCond(cfg.cond).fn;
//   売れる形・点は通る会社（採用6〜10名・新卒・従業員100〜299人・製造業・失注リサイクル）
const A = { hires: "6〜10名", hiresN: 8, needs: ["新卒"], emp: "100〜299人", industry: "製造業", source: "失注リサイクル" };
const item = (i, flags, extra = {}) => ({ l: "L", k: `r${i}`, pre: flags ? { flags } : null, a: { ...A, ...(extra.a || {}) }, base: extra.base || {}, lid: extra.lid || "", ck: extra.ck || "", st: 0 });

const items = [
  item(1, null, { lid: "00Q000000000001AAA", ck: "かぶしきがいしゃいち" }),               // かけるリストに入る
  item(2, ["arch"], { lid: "00Q000000000002AAA" }),                                          // アーカイブ・リサイクルだけで落ちる
  item(3, ["arch", "evGrad"], { ck: "さん" }),                                               // 2つで落ちる（1つ外しても入らない）
  item(4, ["ng"], { lid: "00Q000000000004AAA" }),                                            // 禁止（外せない）
  item(5, ["meet"], { lid: "00Q000000000005AAA" }),                                           // お断り（まとめて外すときも残す）
  item(6, null, { lid: "00Q000000000006AAA", base: { days_since_call: 10 } }),               // 最近かけた
];
const leads = [
  { company: "一", lid: "00Q000000000001", ck: "" },          // 15けたで結びつく
  { company: "一（重複）", lid: "00Q000000000001AAA", ck: "" }, // 同じ会社の別リード → 1社
  { company: "二", lid: "00Q000000000002AAA", ck: "" },
  { company: "三", lid: "", ck: "さん" },                      // 会社名の鍵で結びつく
  { company: "四", lid: "00Q000000000004AAA", ck: "" },
  { company: "五", lid: "00Q000000000005AAA", ck: "" },
  { company: "六", lid: "00Q000000000006AAA", ck: "" },
  { company: "どこにもない会社", lid: "00Q999999999999", ck: "ない" },
];

let R;
await t("① 結びつけ：SF の ID と会社名の鍵・重複は1社・結びつかない会社は miss", async () => {
  R = await flowWhyOf(leads, items, cfg, fn);
  assert.equal(R.leads, 8);
  assert.equal(R.companies, 6);
  assert.equal(R.how.lid, 6);
  assert.equal(R.how.ck, 1);
  assert.equal(R.miss, 1);
  assert.deepEqual(R.missSample, ["どこにもない会社"]);
  assert.equal(R.ok, 1);
  assert.equal(R.out, 5);
});
await t("② 落ちた理由と、1つ外したら入る数", async () => {
  const d = Object.fromEntries(R.drop.map((x) => [x.why, x.n]));
  assert.equal(d["アーカイブ・リサイクル"], 2);
  assert.equal(d["アプローチ禁止（kinbot の名簿）"], 1);
  assert.equal(d["商談の予定がある（今日以降の日付）"], 1);
  assert.equal(d["最終架電から30日以内"], 1);
  const l = Object.fromEntries(R.lift.map((x) => [x.why, x.n]));
  assert.equal(l["アーカイブ・リサイクル"], 1, "2つで落ちる会社は数えない");
  assert.equal(l["商談の予定がある（今日以降の日付）"], 1);
  assert.equal(l["最近かけた（日数と検討時期の例外は下の欄）"], 1);
  assert.equal(l["アプローチ禁止（kinbot の名簿）"], undefined, "外せない禁止は出さない");
});
await t("③ まとめて外しても、禁止とお断りは残す", async () => {
  const c = R.combo.find((x) => x.why.startsWith("かけてはいけない会社"));
  assert.equal(c.n, 3, "アーカイブだけ・アーカイブ＋証拠・最近かけた の3社");
  const ev = R.combo.find((x) => x.why.startsWith("必須の証拠"));
  assert.equal(ev.n, 0);
});
await t("④ 統合リード13万件・グループ2,000件で重くない", async () => {
  const big = Array.from({ length: 134000 }, (_, i) => item(i, i % 3 ? ["arch"] : null, { lid: `00Q${String(i).padStart(12, "0")}`, ck: `c${i}` }));
  const gl = Array.from({ length: 2000 }, (_, i) => ({ company: `会社${i}`, lid: `00Q${String(i * 50).padStart(12, "0")}`, ck: `c${i * 50}` }));
  const r = await perf("過去失注のグループ2,000件 × 統合リード13万件の精査", () => flowWhyOf(gl, big, cfg, fn), { ms: 2000 });
  assert.equal(r.companies, 2000);
});
await t("⑤ 1社ずつの一覧（rows=1）：当たった条件を全部出す・結びつかない会社も行に残す", async () => {
  const rows = await flowRowsOf(leads, items, cfg, fn);
  assert.equal(rows.length, leads.length, "リードの数だけ行がある（重複リードも1行ずつ）");
  const by = Object.fromEntries(rows.map((r) => [r.company, r]));
  assert.equal(by["一"].callable, true); assert.deepEqual(by["一"].all, []);
  assert.deepEqual(by["三"].all, ["アーカイブ・リサイクル", "新卒媒体の掲載の証拠が無い（必須）"], "2つの条件を両方出す");
  assert.equal(by["三"].callable, false);
  assert.ok(by["六"].all.some((w) => w.startsWith("最終架電から")), "最近かけたも出す");
  assert.equal(by["どこにもない会社"].found, false);
});
await t("⑥ 1社ずつの一覧も統合リード13万件・5,000行で重くない", async () => {
  const big = Array.from({ length: 134000 }, (_, i) => item(i, i % 3 ? ["arch"] : null, { lid: `00Q${String(i).padStart(12, "0")}`, ck: `c${i}` }));
  const gl = Array.from({ length: 5000 }, (_, i) => ({ company: `会社${i}`, lid: "", ck: `c${i * 20}` }));
  const r = await perf("取り込んだリスト5,000行 × 統合リード13万件の1社ずつの一覧", () => flowRowsOf(gl, big, cfg, fn), { ms: 2000 });
  assert.equal(r.length, 5000);
});
await t("⑦ 管理者の例外：禁止・アポ済み・商談中は入れず、ほかの条件外は架けるリストに上げて pass にする", async () => {
  const fx = [
    item(71, ["arch", "evEmp"], { ck: "れいがい1" }),   // 条件外 → 例外で入る
    item(72, ["ng"], { ck: "れいがい2" }),              // kinbot の禁止 → 入れない
    item(73, ["ban"], { ck: "れいがい3" }),             // SF の禁止 → 入れない
    item(74, ["meet"], { ck: "れいがい4" }),             // アポ済み → 入れない
    item(75, ["account", "evEmp"], { ck: "れいがい5" }),// 商談中 → 入れない
    item(76, ["arch"], { ck: "れいがい6" }),            // 例外の表に無い → 前と同じく外す
  ].map((x) => ({ ...x, fc: x.ck !== "れいがい6" }));
  const lz = fx.map((x) => ({ company: x.ck, lid: "", ck: x.ck }));
  const rows = await flowRowsOf(lz, fx, cfg, fn);
  const by = Object.fromEntries(rows.map((r) => [r.company, r]));
  assert.equal(by["れいがい1"].callable, true, "例外の会社は入る");
  assert.equal(by["れいがい1"].st, FLOW_KAKERU);
  for (const k of ["れいがい2", "れいがい3", "れいがい4", "れいがい5"]) { assert.equal(by[k].callable, false, `${k} は入れない`); assert.ok(by[k].never.length, `${k} に外す理由`); }
  assert.equal(by["れいがい6"].callable, false, "表に無い会社は前と同じ");
  const s = forceStage({ st: 1, drop: "お断り" }, { flags: ["rej"] }, true);
  assert.equal(s.forced, true); assert.equal(s.drop, FORCE_DROP);
  assert.equal(forceStage({ st: 1, drop: "x" }, { flags: ["rej"] }, false).st, 1, "表に無ければ変えない");
  assert.equal(forceStage({ st: 6, drop: "" }, null, true).forced, undefined, "もう入っている会社は触らない");
});
await t("⑧ 取り込んでいないリードの判定：会社で数え、当たった条件の全部とその条件だけの数を出す", async () => {
  const before = JSON.stringify(items);
  const r = await flowJudge([...leads.map((x) => ({ id: x.lid, company: x.company })), { id: "", company: "" }, null], items, cfg, fn);
  assert.equal(r.leads, 8, "会社名も ID も無い行は数えない");   // 「三」は ID が無く会社名の鍵も違うので miss
  assert.equal(r.companies, 5); assert.equal(r.callable, 1); assert.equal(r.out, 4); assert.equal(r.miss, 2);
  const w = Object.fromEntries(r.all.map((x) => [x.why, x]));
  assert.deepEqual([w["アーカイブ・リサイクル"].n, w["アーカイブ・リサイクル"].only], [1, 1]);
  assert.equal(r.rows.length, 8); assert.equal(JSON.stringify(items), before, "控えを書き換えない");
});
await t("⑨ 5,000件の判定 × 統合リード13万件で重くない", async () => {
  const big = Array.from({ length: 134000 }, (_, i) => item(i, i % 3 ? ["arch", "evEmp"] : null, { lid: `00Q${String(i).padStart(12, "0")}`, ck: `c${i}` }));
  const gl = Array.from({ length: 5000 }, (_, i) => ({ id: `00Q${String(i * 20).padStart(12, "0")}`, company: `会社${i}` }));
  const r = await perf("リード5,000件の判定 × 統合リード13万件", () => flowJudge(gl, big, cfg, fn), { ms: 3000 });
  assert.equal(r.companies, 5000);
});

console.log(`\n${ok} OK / ${ng} NG`);
if (ng) process.exit(1);
