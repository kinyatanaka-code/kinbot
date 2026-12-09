// 「かけられる会社」の決まり（server/mccallable.js）の試験（2026-12-09 福井さん「今日かけるリストと、かけるリストを1つにする」）
//
// 何を確かめるか（DB は使わない。決まりだけを確かめる）：
//   a. 直近14日以内にかけた会社は入れない（recent）。15日前なら入れる・今日かけた会社は外さない（かけた数が消えないように）
//   b. 約束の掛け直し（MOCHICALL の次の時刻・BALES の次回アクションが今日以前・追いかけ）は14日以内でも入れる
//   c. ほかの理由（アポ禁・断り・次にかける日が先 など）が先に当たる。理由の順は今までどおり
//   d. 3か所（リスト管理の件数 bCanCall・今日の分の判定 todayOutWhy・「かける」の並び queueBaseSql）が借りる式・理由の名前が1か所にある
//   e. 重さ：判定は1万社でも一瞬
//
// 使い方：node dev/mccallable_rules_test.mjs
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { perf } from "./mcperf.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const M = await import(pathToFileURL(path.join(ROOT, "server", "mccallable.js")).href);
const TO = await import(pathToFileURL(path.join(ROOT, "server", "mctodayout.js")).href);
const { callableWhy, RECENT_DAYS, CALLABLE_WHY, TODAY_OUT_REASONS, SLOT_REASONS, balesCallableSql, calledTodaySql, emptyOutCount, lastTouchMs } = M;

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${e.message.split("\n").join("\n    ")}`); }
}
// 2026-12-09 12:00（日本時間）。今日の0時は 2026-12-09T00:00+09:00
const DAY = "2026-12-09", NOW = Date.parse("2026-12-09T12:00:00+09:00"), D0 = Date.parse("2026-12-09T00:00:00+09:00");
const ago = (d) => NOW - d * 86400e3;

await t("a. 直近14日以内にかけた会社は recent・15日前なら入れる・今日かけた会社は外さない", () => {
  assert.equal(RECENT_DAYS, 14);
  assert.equal(callableWhy({ lc: ago(5) }, null, DAY, NOW), "recent", "BALES の最終架電が5日前");
  assert.equal(callableWhy({}, { last_at: ago(13) }, DAY, NOW), "recent", "MOCHICALL のリードの last_at が13日前");
  assert.equal(callableWhy({}, { lg: ago(2) }, DAY, NOW), "recent", "MOCHICALL の架電記録が2日前");
  assert.equal(callableWhy({ lc: ago(20), cr: "不在" }, { last_at: ago(15) }, DAY, NOW), "", "15日前なら入れる");
  assert.equal(callableWhy({}, null, DAY, NOW), "", "一度もかけていない会社は入れる");
  assert.equal(callableWhy({ lc: D0 + 3600e3 }, null, DAY, NOW), "", "今日かけた会社は外さない（かけた数が消えない）");
  assert.equal(lastTouchMs({ lc: ago(9) }, { last_at: ago(4), lg: ago(7) }), ago(4), "3つの控えのいちばん新しいもの");
  assert.equal(lastTouchMs({}, {}), 0);
});
await t("b. 約束の掛け直し・次回アクションが今日以前・追いかけは、14日以内でも入れる", () => {
  assert.equal(callableWhy({ lc: ago(3), nd: "2026-12-09" }, null, DAY, NOW), "", "BALES の次回アクションが今日");
  assert.equal(callableWhy({ lc: ago(3), nd: "2026-12-01" }, null, DAY, NOW), "", "BALES の次回アクションが過ぎている");
  assert.equal(callableWhy({ lc: ago(3), fu: true }, null, DAY, NOW), "", "BALES の追いかけ");
  assert.equal(callableWhy({}, { last_at: ago(2), next_at: new Date(NOW - 3600e3) }, DAY, NOW), "", "時刻が来た MOCHICALL の掛け直し");
  assert.equal(callableWhy({}, { last_at: ago(2), next_at: new Date(NOW + 3600e3) }, DAY, NOW), "", "今日のうちの掛け直し（自動でも、本人の担当でなければ外さない）");
  // 次回アクションが明日以降で、MOCHICALL でまだかけていない会社は、いままでどおり later（recent より先）
  assert.equal(callableWhy({ lc: ago(3), nd: "2026-12-20" }, null, DAY, NOW), "later");
});
await t("c. ほかの理由が先に当たる（アポ禁・今日もうかけた・断り・次にかける日が先・検討時期待ち）", () => {
  assert.equal(callableWhy({ lc: ago(3) }, { ban: true }, DAY, NOW), "ban");
  assert.equal(callableWhy({ lc: ago(3) }, { done: true }, DAY, NOW), "done");
  assert.equal(callableWhy({ lc: ago(3) }, { rej: new Date(ago(3)) }, DAY, NOW), "reject", "断りは recent より先");
  assert.equal(callableWhy({ cr: "受付ブロック：窓口", lc: ago(3) }, null, DAY, NOW), "gate");
  assert.equal(callableWhy({}, { last_at: ago(3), next_at: new Date(D0 + 86400e3 + 60e3) }, DAY, NOW), "later");
  assert.equal(callableWhy({ lc: ago(3) }, { whold: true }, DAY, NOW), "when");
  assert.equal(callableWhy({ lc: ago(3) }, { qout: true }, DAY, NOW), "out");
  assert.equal(callableWhy({}, { mine: true, last_at: ago(1), next_at: new Date(NOW + 3600e3), next_why: "auto" }, DAY, NOW, { humanWhy: "human" }), "wait");
});
await t("c1. 本番側の決まり：SF でアポ獲得済み（名簿の「SF商談あり」・SF の前回の結果）は sfapo、MOCHICALL で終わりにした会社は fin、受付ブロックは gateDays 日以内（既定90日）", () => {
  assert.equal(callableWhy({}, { ban: "SF商談あり（進行中：04）" }, DAY, NOW), "sfapo");
  assert.equal(callableWhy({ ban: "SF商談あり（受注）" }, null, DAY, NOW), "sfapo");
  assert.equal(callableWhy({}, { ban: "他社と契約済み" }, DAY, NOW), "ban");
  assert.equal(callableWhy({}, { sfprev: true }, DAY, NOW), "sfapo");
  assert.equal(callableWhy({}, { fin: true }, DAY, NOW), "fin");
  assert.equal(callableWhy({}, { fin: true, rej: new Date(ago(10)) }, DAY, NOW), "reject", "90日以内のお断りは reject で数える");
  assert.equal(callableWhy({}, { blk: new Date(ago(40)) }, DAY, NOW, { gateDays: 30 }), "", "受付ブロックから30日たったら入れる");
  assert.equal(callableWhy({}, { blk: new Date(ago(40)) }, DAY, NOW), "gate", "gateDays を渡さなければ90日");
  assert.equal(callableWhy({ cr: "受付NG", lc: ago(10) }, null, DAY, NOW, { gateDays: 30, blockRe: /受付(ブロック|NG)/ }), "gate");
  assert.equal(callableWhy({ la: ago(3) }, null, DAY, NOW), "recent", "BALES の最終活動（商談など）も直近に数える");
});
await t("c2. mctodayout.js の todayOutWhy は同じ決まりを返す（recent も）・数える入れ物に recent がある", () => {
  assert.equal(TO.todayOutWhy({ lc: ago(5) }, null, DAY, NOW), "recent");
  assert.equal(TO.todayOutWhy({ lc: ago(20) }, null, DAY, NOW), "");
  assert.equal(TO.OUT_DAYS, 90);
  const c = TO.todayOutCount(new Map([["a", "recent"], ["b", "reject"], ["c", "recent"]]));
  assert.deepEqual([c.n, c.recent, c.reject], [3, 2, 1]);
  assert.deepEqual(Object.keys(emptyOutCount()).sort(), ["ban", "done", "fin", "gate", "hide", "later", "n", "out", "recent", "reject", "sfapo", "when"]);
});
await t("d. 理由の名前は1か所：今日の分の判定・slotAudit の理由は、すべて CALLABLE_WHY にある", () => {
  for (const k of [...Object.keys(TODAY_OUT_REASONS), ...Object.keys(SLOT_REASONS)]) assert.ok(CALLABLE_WHY[k], `${k} の説明が無い`);
  assert.deepEqual(Object.keys(TO.TODAY_OUT_WHY), Object.keys(TODAY_OUT_REASONS));   // 受付ブロックの日数の入った説明だけ、mctodayout.js が差し替える
  assert.ok(CALLABLE_WHY.recent.includes("14"));
  for (const k of ["reject", "gate", "later", "when", "wait", "hide", "ban", "sfapo", "done", "fin", "out", "recent"]) assert.ok(TODAY_OUT_REASONS[k], `今日の分の理由に ${k} が無い`);
});
await t("d2. 3か所が決まりを1か所から借りている（式を写し直していない）", () => {
  const db = fs.readFileSync(path.join(ROOT, "server/db.js"), "utf8"), mc = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8"), to = fs.readFileSync(path.join(ROOT, "server/mctodayout.js"), "utf8");
  assert.ok(/balesCallableSql\(/.test(db), "bCanCall が mccallable.js を使っていない");
  assert.ok(!/お断り'`;\s*\n\}/.test(db) || /balesCallableSql/.test(db));
  assert.ok(/calledTodaySql\(/.test(mc) && /calledTodaySql\(/.test(to), "「かける」の並びと今日の分の判定が同じ式（今日もうかけた）を使っていない");
  assert.ok(/callableWhy\(/.test(to), "todayOutWhy が callableWhy を使っていない");
  assert.ok(/SLOT_REASONS/.test(mc), "slotAudit の理由が1か所を使っていない");
  // 式の中身
  const s = balesCallableSql({ call: "CALL", apo: "APO" });
  assert.ok(s.includes("CALL AND NOT APO") && s.includes("アーカイブ|リサイクル") && s.includes("お断り"));
  const c = calledTodaySql("k.", "X");
  assert.ok(c.includes("k.next_at IS NULL") && c.includes("k.last_at IS NOT NULL") && c.includes("k.last_at >= X"), "NULL の守り（IS NOT NULL）が無い");
});
await t("e. 重さ：判定は1万社でも一瞬", async () => {
  const items = Array.from({ length: 10000 }, (_, i) => ({ it: { lc: ago(i % 30), nd: i % 7 ? "" : "2026-12-10", cr: i % 11 ? "不在" : "受付ブロック" }, mc: i % 3 ? { last_at: ago(i % 40) } : null }));
  const c = await perf("かけられるかの判定 1万社", async () => { let w = 0; for (const x of items) if (callableWhy(x.it, x.mc, DAY, NOW)) w++; return w; }, { ms: 50 });
  assert.ok(c !== undefined);
});
console.log(`\n${n} ok / ${failed} NG`);
process.exit(failed ? 1 : 0);
