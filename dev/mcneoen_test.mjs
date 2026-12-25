// 架電画面の「ネオキャリアとの接点」（server/mcneoen.js の shapeNeoen）の試験（2026-12-21 福井さん）。
//   node dev/mcneoen_test.mjs
//   ① NEOEN の中身の形（ok・none・many・読み込み待ち・まとめ読みだけ）を画面で出す形に直せること
//   ② 接点がとても多い会社（社員2,000人・履歴5,000件）でも、1社を開くたびの整形でサーバーを止めないこと（50ms まで）
import assert from "node:assert/strict";
import { shapeNeoen } from "../server/mcneoen.js";
import { perf, rowsOf } from "./mcperf.mjs";

let ng = 0;
const t = (name, fn) => { try { fn(); console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

t("読み込み待ち（中身なし）は null", () => {
  assert.equal(shapeNeoen(null), null);
  assert.equal(shapeNeoen({ status: "queued", data: null }), null);
  assert.equal(shapeNeoen({ status: "err", data: {} }), null);
});
t("読み直し待ちでも前の中身があれば ok で出す", () => {
  const r = shapeNeoen({ status: "queued", data: { pick: { total: 2, last: "2026-01-02" } } });
  assert.equal(r.status, "ok"); assert.equal(r.total, 2); assert.equal(r.last, "2026/01/02");
});
t("全部そろった会社：事業部を回数の多い順・履歴は同じ日同じ人を1つに・取引履歴", () => {
  const r = shapeNeoen({ status: "ok", fetched_at: "2026-12-20T01:00:00Z", data: {
    pick: { total: 12, units: 2, last: "2026-11-02", industry: "製造業" }, attach: { rank: "A", deal: "あり", dealUnits: "マイナビ:2025-03" },
    parts: { head: { first: "2021-04-01" },
      people: [{ name: "山田", abbr: "HR", unit: "HR事業部", n: 5, last: "2026-11-02" }, { name: "佐藤", abbr: "MC", unit: "MC事業部", n: 7, last: "2026-10-01" }],
      pairs: [{ person: "鈴木部長", unit: "HR事業部", n: 3, last: "2026-11-02" }],
      history: [{ date: "2026-11-02", time: "10:00", name: "山田", unit: "HR事業部" }, { date: "2026-11-02", time: "11:00", name: "山田", unit: "HR事業部" }] } } });
  assert.equal(r.rank, "A"); assert.match(r.rankText, /2つ以上/);
  assert.deepEqual(r.unitTags.map((u) => u.k), ["MC", "HR"]);
  assert.equal(r.history.length, 1); assert.equal(r.history[0].unit, "HR");
  assert.equal(r.contacts[0].name, "鈴木部長");
  assert.deepEqual(r.deals, ["あり", "マイナビ（〜2025-03）"]);
  assert.equal(r.first, "2021/04/01");
});
t("まとめ読みだけの会社：事業部の名前・一番よく会っている人・件名からの推定", () => {
  const r = shapeNeoen({ status: "ok", data: { pick: { total: 3 }, attach: { rank: "C", unitNames: "HR事業部・MC事業本部", top: "田中", contact: "高橋様" } } });
  assert.deepEqual(r.unitTags.map((u) => u.k), ["HR", "MC"]);
  assert.equal(r.people[0].top, true); assert.equal(r.contacts[0].guess, true);
});
t("接点なし・取引履歴「なし」は出さない", () => {
  const r = shapeNeoen({ status: "none", data: { attach: { deal: "なし" } } });
  assert.equal(r.status, "none"); assert.deepEqual(r.deals, []);
});
t("似た名前が多い：候補は4社まで", () => {
  const r = shapeNeoen({ status: "many", data: { cands: rowsOf(10, (i) => ({ name: `A${i}社`, total: i })) } });
  assert.equal(r.cands.length, 4);
});
t("長い名前は切る（画面を崩さない）", () => {
  const r = shapeNeoen({ status: "ok", data: { pick: { total: 1 }, parts: { people: [{ name: "x".repeat(500), n: 1 }] } } });
  assert.ok(r.people[0].name.length <= 40);
});

// ② 重さ：大きな会社（社員2,000人・先方の組3,000・履歴5,000件）を30人が続けて開いた分
const big = { status: "ok", data: { pick: { total: 5000 }, attach: {}, parts: {
  people: rowsOf(2000, (i) => ({ name: `社員${i}`, abbr: `U${i % 40}`, unit: `事業部${i % 40}`, n: i % 17, last: `2026-${String(1 + (i % 12)).padStart(2, "0")}-01` })),
  pairs: rowsOf(3000, (i) => ({ person: `先方${i % 300}`, unit: `事業部${i % 40}`, n: 1, last: `2025-${String(1 + (i % 12)).padStart(2, "0")}-10` })),
  history: rowsOf(5000, (i) => ({ date: `2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, time: "10:00", name: `社員${i % 500}`, unit: `事業部${i % 40}` })) } } };
try {
  await perf("NEOEN の大きな会社1社の整形", () => shapeNeoen(big), { ms: 50 });
  //   30人が開くのは別々の頼みなので、1回ごとにサーバーを手放す（止まる長さは1回分だけ）
  await perf("30人が続けて開く（大きな会社×30）", async () => { for (let i = 0; i < 30; i++) { shapeNeoen(big); await new Promise((r) => setImmediate(r)); } }, { ms: 600 });
} catch (e) { ng++; console.log("NG   重さ", e.message); }

console.log(ng ? `\nNG ${ng}件` : "\nすべて OK");
process.exit(ng ? 1 : 0);
