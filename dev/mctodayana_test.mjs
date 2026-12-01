// かけ先分析タブ（server/mctodayana.js）の足し上げの確かめと、現場の量で重くないかの確かめ（2026-12-01 福井さん）
//   node dev/mctodayana_test.mjs
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";
import { aggregateAna } from "../server/mctodayana.js";

const defs = [
  { k: "hot", no: 2, label: "ホット度", order: ["ホット", "ウォーム", "コールド"] },
  { k: "segments", no: 8, label: "採用区分", multi: true, none: "不明" },
  { k: "pref", no: 16, label: "都道府県", top: 2 },
];
const R = (who, l, k, calls, person, apo, x, has = true) => ({ who, l, k, calls, person, apo, x, has });
const rows = [
  R("福井", "L", "1", 2, 1, 1, { hot: "ホット", segments: ["新卒", "中途"], pref: "東京都" }),
  R("福井", "L", "2", 0, 0, 0, { hot: "コールド", segments: [], pref: "大阪府" }),
  R("田中", "L", "3", 1, 0, 0, { hot: "ウォーム", segments: ["新卒"], pref: "東京都" }),
  R("田中", "L", "1", 2, 1, 1, { hot: "ホット", segments: ["新卒", "中途"], pref: "東京都" }),   // 福井と同じ会社（2人の今日の分に入った）
  R("田中", "X", "9", 0, 0, 0, {}, false),   // MOCHICALL のリードに結びつかない
  R("田中", "L", "4", 0, 0, 0, { hot: "コールド", segments: ["新卒"], pref: "愛知県" }),
];

// 全員：同じ会社は1回だけ
const a = aggregateAna(rows, defs);
assert.equal(a.total.n, 5); assert.equal(a.total.called, 2); assert.equal(a.total.person, 1); assert.equal(a.total.apo, 1); assert.equal(a.total.nolead, 1); assert.equal(a.total.calls, 3);
const hot = a.cuts.find((c) => c.k === "hot").items;
assert.deepEqual(hot.map((x) => x.v), ["ホット", "ウォーム", "コールド"]);   // 並びは order のとおり
assert.deepEqual(hot.map((x) => [x.n, x.called]), [[1, 1], [1, 1], [2, 0]]);
const seg = a.cuts.find((c) => c.k === "segments").items;
assert.equal(seg.find((x) => x.v === "新卒").n, 3); assert.equal(seg.find((x) => x.v === "不明").n, 1);   // 値が無い会社は none に
const pref = a.cuts.find((c) => c.k === "pref").items;
assert.equal(pref.length, 3); assert.ok(pref[2].rest); assert.equal(pref[2].label, "そのほか 1種類");   // top を超えたら「そのほか」
// メンバー：田中の分だけ（福井と重なる会社も田中の分として数える）
const b = aggregateAna(rows, defs, "田中");
assert.equal(b.total.n, 4); assert.equal(b.total.called, 2); assert.equal(b.total.nolead, 1);
assert.deepEqual(b.members.map((m) => [m.who, m.n, m.called]), [["田中", 4, 2], ["福井", 2, 1]]);
console.log("ok 足し上げ");

// 重さ：30人 × 手持ちの上限300件（今日の分は100件だが、多い方で測る）× 切り口21本。開くたび・メンバーを変えるたびに走る
const D = rowsOf(21, (i) => ({ k: `c${i}`, no: i + 1, label: `切り口${i}`, multi: i % 7 === 0, top: 12 }));
const big = rowsOf(SCALE.users * 300, (i) => R(`人${i % SCALE.users}`, "L", String(i), i % 3 ? 0 : 1, i % 9 ? 0 : 1, i % 40 ? 0 : 1,
  Object.fromEntries(D.map((c, j) => [c.k, c.multi ? [`値${(i + j) % 5}`, `値${(i * j) % 4}`] : `値${(i * (j + 1)) % 30}`]))));
await perf(`かけ先分析の足し上げ 全員 ${big.length}件×${D.length}切り口`, () => aggregateAna(big, D), { ms: 200 });
await perf(`かけ先分析の足し上げ 1人で絞る ${big.length}件×${D.length}切り口`, () => aggregateAna(big, D, "人3"), { ms: 200 });
console.log("done");
