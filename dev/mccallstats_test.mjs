// リスト管理の「コール分析」の試験（2026-12-18 餌取さん：組織全体・週ごと・個人ごと・個人×週ごと、月単位で選ぶ）
//
// 確かめること（DB を使わない純関数だけ）：
//   ・月の範囲：今月は今日まで・終了月の最後の日・12か月まで・逆順や先の月はわけを返す
//   ・週は月曜はじまり、見出しは実際にかけた最初の日〜最後の日（W1（12/1〜12/4）の形）
//   ・個人はアポの多い順（同じならコールの多い順）、名簿の0本の人も③に並ぶ
//   ・リスト分析の右の「コール分析」タブに出す（mcbales.js が mcCallStats を呼ぶ）
// 使い方：node dev/mccallstats_test.mjs
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { callstatsRange, callstatsSpan, mondayOf, summarizeCalls } from "../server/mccallstats.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let ok = 0, ng = 0;
const t = (name, fn) => { try { fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };
const NOW = Date.parse("2026-12-18T10:00:00+09:00");

t("月の範囲：無ければ今月で、今日まで", () => {
  assert.deepEqual(callstatsRange("", "", NOW), { fromM: "2026-12", toM: "2026-12", from: "2026-12-01", to: "2026-12-18", months: 1 });
});
t("月の範囲：過去の月は最後の日まで（うるう年の2月も）", () => {
  assert.equal(callstatsRange("2026-11", "2026-11", NOW).to, "2026-11-30");
  assert.equal(callstatsRange("2024-02", "2024-02", NOW).to, "2024-02-29");
  const r = callstatsRange("2026-10", "2026-12", NOW); assert.equal(r.from, "2026-10-01"); assert.equal(r.to, "2026-12-18"); assert.equal(r.months, 3);
});
t("月の範囲：おかしな値・逆順・先の月・13か月以上はわけを返す", () => {
  assert.ok(callstatsRange("2026-13", "2026-12", NOW).error);
  assert.ok(callstatsRange("2026-12", "2026-11", NOW).error);
  assert.ok(callstatsRange("2027-01", "2027-01", NOW).error);
  assert.ok(callstatsRange("2025-12", "2026-12", NOW).error);
  assert.ok(!callstatsRange("2026-01", "2026-12", NOW).error);
});
t("期間：日付で頼まれたら日付のまま（1年まで）、月なら前と同じ。おかしな日付はわけを返す", () => {
  assert.deepEqual(callstatsSpan("2026-11-19", "2026-12-31", NOW), { fromM: "2026-11", toM: "2026-12", from: "2026-11-19", to: "2026-12-18", days: 30 });
  assert.deepEqual(callstatsSpan("2026-11", "2026-12", NOW), callstatsRange("2026-11", "2026-12", NOW)); assert.deepEqual(callstatsSpan("", "", NOW), callstatsRange("", "", NOW));
  for (const [f, t2] of [["2026-02-30", "2026-03-01"], ["2026-12-05", "2026-12-01"], ["2025-01-01", "2026-12-01"], ["2026-12-01", "2026-12"]]) assert.ok(callstatsSpan(f, t2, NOW).error, `${f}〜${t2}`);
});
t("週は月曜はじまり", () => {
  assert.equal(mondayOf("2026-12-01"), "2026-11-30");   // 火曜
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");   // 月曜
  assert.equal(mondayOf("2026-12-13"), "2026-12-07");   // 日曜
});
const rows = [
  { who: "a@x", d: "2026-12-01", calls: 10, conn: 2, apo: 1, rej: 1, tm: 3 },
  { who: "a@x", d: "2026-12-04", calls: 5, conn: 1, apo: 0 },
  { who: "b@x", d: "2026-12-02", calls: 20, conn: 4, apo: 1 },
  { who: "b@x", d: "2026-12-08", calls: 30, conn: 6, apo: 0 },
  { who: "c@x", d: "2026-12-11", calls: 8, conn: 2, apo: 2 },
];
const s = summarizeCalls({ rows, roster: ["Z@x", "a@x"], names: new Map([["a@x", "足立"], ["b@x", "森"], ["c@x", "岩浪"], ["z@x", "大沢"]]), reasons: [{ who: "a@x", k: "時期が先", n: 1 }, { who: "a@x", k: "他社", n: 4 }, { who: "a@x", k: null, n: 9 }] });
t("① 組織全体の合計", () => { assert.deepEqual(s.tot, { calls: 73, conn: 15, apo: 4, rej: 1, tm: 3 }); });
t("② 週ごと：古い順に W1・W2、見出しはかけた最初の日〜最後の日", () => {
  assert.deepEqual(s.weeks.map((w) => [w.label, w.calls, w.conn, w.apo]), [["W1（12/1〜12/4）", 35, 7, 2], ["W2（12/8〜12/11）", 38, 8, 2]]);
});
t("③ 個人：アポの多い順・同じならコールの多い順・名簿の0本の人も最後に並ぶ", () => {
  assert.deepEqual(s.members.map((m) => [m.name, m.calls, m.apo]), [["岩浪", 8, 2], ["森", 50, 1], ["足立", 15, 1], ["大沢", 0, 0]]);
});
t("③ 個人：かけた日数・お断り・時期一致・いちばん多いお断りの理由（理由なしは入れない）", () => {
  const a = s.members.find((m) => m.name === "足立"), z = s.members.find((m) => m.name === "大沢");
  assert.deepEqual([a.days, a.rej, a.tm, a.topRej], [2, 1, 3, { k: "他社", n: 4 }]); assert.deepEqual([z.days, z.topRej], [0, null]);
});
t("④ 個人×週：週の見出しは組織全体の週とそろう", () => {
  const b = s.members.find((m) => m.name === "森");
  assert.deepEqual(b.weeks.map((w) => [w.label, w.calls]), [["W1（12/1〜12/4）", 20], ["W2（12/8〜12/11）", 30]]);
});
t("記録が無いとき：空の表になる", () => {
  const e = summarizeCalls({ rows: [] }); assert.deepEqual(e.tot, { calls: 0, conn: 0, apo: 0, rej: 0, tm: 0 }); assert.equal(e.weeks.length, 0); assert.equal(e.members.length, 0);
});
t("画面：「分析」の中に「人」（前のコール分析）があり、そのタブで mcCallStats を呼ぶ（リスト分析の下には出さない）", () => {
  const b = fs.readFileSync(path.join(ROOT, "public/mcbales.js"), "utf8");
  // 2026-12-25 福井さん：4つの分析を「分析」タブの中の切り替えにまとめた
  assert.ok(/const ANA_TABS = \[[^]*?\{ k: "cana", label: "人"[^]*?コール分析[^]*?\];/.test(b), "分析の中の切り替えに入っている");
  assert.ok(b.includes(`homeTab === "cana" ? '<div data-cana>`), "コール分析のタブの中に出す");
  assert.ok(!b.includes('</div><div data-cana>'), "リスト分析の下には出さない");
  assert.ok(b.includes("window.mcCallStats.render(el)"));
  const h = fs.readFileSync(path.join(ROOT, "public/mochica.html"), "utf8");
  assert.ok(/<script src="\/mccallstats\.js\?v=/.test(h));
  const m = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
  assert.ok(m.includes("registerMcCallStats(app, { adminOnly, nameMap, whenAt: whenMonthsAtSql })"));
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
