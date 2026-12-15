// 役割で配り直す計画（server/mcroledeal.js rolePlan）の確かめ（2026-12-15 福井さん）
//   node dev/mcroledeal_test.mjs
import assert from "node:assert/strict";
import { rolePlan, isNoName, topBalancePlan } from "../server/mcroledeal.js";
import { perf, rowsOf } from "./mcperf.mjs";

const R = [{ name: "足立 瞬弥", owner: "足立" }, { name: "小賀坂和也", owner: "小賀坂" }, { name: "重永浩汰", owner: "重永 浩汰" }, { name: "内藤賴郁亜", owner: "内藤 賴郁亜" }, { name: "森康晴", owner: "森康晴" }];
let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const SRC = ["ASUMO全リスト", "失注リサイクル", "soraプロジェクト", "アウトバウンド", "KIJI"];
let seq = 0; const mk = (who, n, f = {}) => rowsOf(n, (i) => ({ id: `${who || "free"}-${seq++}`, who, s: SRC[Math.floor(rnd() * 5)], pl: rnd() < 0.2, p: rnd() * 0.02, cn: null, noName: rnd() < 0.5, fix: rnd() < 0.05, must: false, ...f }));
const rows = [...mk("小賀坂和也", 2800, { noName: true }), ...mk("内藤賴郁亜", 1400), ...mk("足立 瞬弥", 140), ...mk("森康晴", 200), ...mk(null, 300), ...mk(null, 20, { must: true, fix: false, pl: true })];

// ① 件数がそろう・役割の割合が高い・動かさない会社は動かない・行き来がない
{
  const r = await rolePlan(R, rows, { target: 500 });
  const a = Object.fromEntries(r.after.map((x) => [x.who, x]));
  for (const x of r.after) assert.ok(Math.abs(x.n - r.target) <= Math.max(5, x.fixed - r.target), `${x.who} の件数がおおむね目標（${x.n}）`);
  assert.ok(a["足立 瞬弥"].pl / a["足立 瞬弥"].n > 0.8, `足立さんは過去失注が中心（${a["足立 瞬弥"].pl}/${a["足立 瞬弥"].n}）`);
  assert.ok(a["小賀坂和也"].noName / a["小賀坂和也"].n > 0.9, "小賀坂さんは担当者名なしが中心");
  const ps = r.after.map((x) => x.p).sort((x, y) => y - x); assert.equal(a["重永浩汰"].p, ps[0], "重永さんの見込みアポ率がいちばん高い");
  const fixIds = new Set(rows.filter((x) => x.fix && x.who).map((x) => x.id));
  assert.ok(!r.plan.some((m) => fixIds.has(m.id)), "動かさない会社は計画に入らない");
  const pairs = new Set(r.plan.filter((m) => m.from && m.to).map((m) => `${m.from}→${m.to}`));
  for (const k of pairs) { const [f, t] = k.split("→"); assert.ok(!pairs.has(`${t}→${f}`), `行き来がない（${k}）`); }
  assert.equal(r.plan.filter((m) => rows.find((x) => x.id === m.id).must).length, 20, "担当のいないコネクト情報の会社は全部配る");
  console.log(`ok 役割で配る（動く ${r.moved}件・${r.moves.slice(0, 4).map((x) => `${x.k} ${x.n}`).join("・")}）`);
}
// ①-2 重永さんの持ちのアポ確率が低くても、見込みはいちばん高くなる（12/15 の下見で7人中7位だった）
{
  const r = await rolePlan(R, [...rows, ...mk("重永浩汰", 600, { p: 0.0005 })], { target: 500 });
  const ps = r.after.map((x) => x.p).sort((x, y) => y - x), me = r.after.find((x) => x.who === "重永浩汰");
  assert.equal(me.p, ps[0], `重永さんがいちばん高い（${me.p}）`);
  const pairs = new Set(r.plan.filter((m) => m.from && m.to).map((m) => `${m.from}→${m.to}`));
  for (const k of pairs) { const [f, t] = k.split("→"); assert.ok(!pairs.has(`${t}→${f}`), `行き来がない（${k}）`); }
  console.log("ok 重永さんの持ちが低いとき");
}
// ①-3 重永さんの分だけ、母集団の割合に近づける（ほかの人は触らない・件数は同じ・動かさない会社は手放さない）
{
  const pop = [...mk("重永浩汰", 400, { s: "ASUMO全リスト", pl: false, p: 0.01 }), ...mk("重永浩汰", 20, { s: "ASUMO全リスト", fix: true }), ...mk("足立 瞬弥", 300, { pl: true }),
    ...mk(null, 3000, {}), ...mk(null, 300, { s: "失注リサイクル", pl: true, p: 0.015 })];
  const r = await topBalancePlan(R, pop);
  const me = r.after.find((x) => x.who === "重永浩汰"), was = r.before.find((x) => x.who === "重永浩汰");
  assert.equal(me.n, was.n, "件数は同じ");
  assert.ok(r.compare.pastLost.after > r.compare.pastLost.before, "過去失注の割合が母集団へ近づく");
  const asumo = r.compare.sources.find((x) => x.s === "ASUMO全リスト");
  assert.ok(Math.abs(asumo.after - asumo.pop) < Math.abs(asumo.before - asumo.pop), "ASUMO の割合が母集団へ近づく");
  assert.ok(!r.plan.some((m) => m.from && m.from !== "重永浩汰") && !r.plan.some((m) => m.to && m.to !== "重永浩汰"), "ほかの人は触らない");
  const fixIds = new Set(pop.filter((x) => x.fix && x.who).map((x) => x.id)); assert.ok(!r.plan.some((m) => fixIds.has(m.id)), "動かさない会社は手放さない");
  console.log(`ok 重永さんの分だけ入れ替える（ASUMO ${asumo.before}→${asumo.after}%（母集団 ${asumo.pop}）・過去失注 ${r.compare.pastLost.before}→${r.compare.pastLost.after}%）`);
}
// ② 担当者名の判定
{
  assert.equal(isNoName({ named: false, person: "山田" }), true, "印が無ければ分からない");
  assert.equal(isNoName({ named: true, person: "[未指定]" }), true);
  assert.equal(isNoName({ named: true, person: "ご担当者様" }), true);
  assert.equal(isNoName({ named: true, person: "山田様" }), false);
  console.log("ok 担当者名の判定");
}
// ③ 重さ：1万件
{
  const big = rowsOf(10000, (i) => ({ id: `b${i}`, who: i % 3 ? R[i % 5].name : null, s: SRC[i % 5], pl: i % 7 === 0, p: (i % 97) / 5000, noName: i % 2 === 0, fix: i % 31 === 0, must: false }));
  await perf("役割の計画（1万件・5人）", () => rolePlan(R, big), { ms: 3000 });
}
console.log("すべて ok");
