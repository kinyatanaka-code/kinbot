// グループの会社が架けるリストのどの条件で落ちたかを数える（server/mcflow.js flowWhyOf。2026-12-15 福井さん「過去失注 A・B が弾かれる条件を精査」）を確かめる。
//   確かめること：
//     ① SF のリード ID（15けた）→ 会社名の鍵の順で統合リードに結びつき、同じ会社の重複リードは1社で数える。結びつかない会社は miss に出る
//     ② 落ちた理由（drop）と、条件1つだけを外したら入る数（lift）が合う。外せない禁止（lock）は lift に出ない
//     ③ まとめて外す（combo）ときも、アポ済み・お断りは残す
//     ④ 本番の量（統合リード13万件・グループ2,000件）で重くない
//   使い方：node dev/mcflowwhy_test.mjs
import assert from "node:assert/strict";
import { flowWhyOf } from "../server/mcflow.js";
import { ICP_DEFAULT, cleanCfg, compileCond } from "../server/mcicp.js";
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
  item(5, ["rej"], { lid: "00Q000000000005AAA" }),                                           // お断り（まとめて外すときも残す）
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
  assert.equal(d["お断り"], 1);
  assert.equal(d["最終架電から90日以内"], 1);
  const l = Object.fromEntries(R.lift.map((x) => [x.why, x.n]));
  assert.equal(l["アーカイブ・リサイクル"], 1, "2つで落ちる会社は数えない");
  assert.equal(l["お断り"], 1);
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

console.log(`\n${ok} OK / ${ng} NG`);
if (ng) process.exit(1);
