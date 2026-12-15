// 同じ会社の別の行も、代表の行（統合リード）が条件外なら条件外にする（server/mcicp.js companyCap）の試験。
//   2026-12-15 福井さん「足立のかけるリストがかける条件に満たさないものが多い」：BALES の主の行がお断り・最近かけたで外れても、
//   同じ会社の ASUMO の行は印が無いので通っていた。  node dev/mcflowcomp_test.mjs
import assert from "node:assert/strict";
import { companyCap, FLOW_KAKERU } from "../server/mcicp.js";
import { MQL_WHY } from "../server/mcmql.js";
import { perf } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK", name); } catch (e) { ng++; console.log("NG", name, "\n ", e.message); } };
const mk = (rows) => ({ st: rows.map((r) => r.st), drop: rows.map((r) => r.drop || ""), uni: rows.map((r) => !!r.uni), ck: rows.map((r) => r.ck || ""), tel: rows.map((r) => r.tel || ""), pass: rows.map((r) => !!r.pass) });

await t("代表の行がお断りなら、同じ会社名の ASUMO の行も条件外", () => {
  const a = mk([{ st: 1, drop: "お断り", uni: true, ck: "山田工業", tel: "0311112222" }, { st: 4, uni: false, ck: "山田工業", tel: "0399998888" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 1);
  assert.equal(a.st[1], 1); assert.equal(a.drop[1], "お断り");
});
await t("代表の行が通っていれば、別の行はそのまま", () => {
  const a = mk([{ st: 4, uni: true, ck: "山田工業" }, { st: 5, uni: false, ck: "山田工業" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 0); assert.equal(a.st[1], 5);
});
await t("電話の理由（番号が無い）は行ごと：別の行に番号があれば外さない", () => {
  const a = mk([{ st: 1, drop: MQL_WHY.phone_none, uni: true, ck: "山田工業" }, { st: 4, uni: false, ck: "山田工業", tel: "0311112222" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 0); assert.equal(a.st[1], 4);
});
await t("リード元の理由も行ごと", () => {
  const a = mk([{ st: 1, drop: MQL_WHY.source, uni: true, ck: "山田工業" }, { st: 4, uni: false, ck: "山田工業" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 0);
});
await t("電話だけ同じで会社名が違う2社はつながない", () => {
  const a = mk([{ st: 1, drop: "お断り", uni: true, ck: "山田工業", tel: "0311112222" }, { st: 4, uni: false, ck: "鈴木商事", tel: "0311112222" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 0);
});
await t("会社名の無い行は電話でつなぐ", () => {
  const a = mk([{ st: 1, drop: "最終架電から90日以内", uni: true, ck: "山田工業", tel: "0311112222" }, { st: 4, uni: false, ck: "", tel: "0311112222" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 1); assert.equal(a.drop[1], "最終架電から90日以内");
});
await t("条件外にした行は pass（売れる形の例外）の印も外す", () => {
  const a = mk([{ st: 1, drop: "アーカイブ・リサイクル", uni: true, ck: "山田工業" }, { st: 4, uni: false, ck: "山田工業", pass: true }]);
  companyCap(a, FLOW_KAKERU); assert.equal(a.pass[1], false);
});
await t("代表の行（uni）自身は書き換えない", () => {
  const a = mk([{ st: 4, uni: true, ck: "山田工業" }, { st: 1, drop: "お断り", uni: false, ck: "山田工業" }]);
  assert.equal(companyCap(a, FLOW_KAKERU), 0); assert.equal(a.st[0], 4);
});
await t("重さ：本番の量（30万行・統合13万社）を1回で", async () => {
  const N = 300000, rows = [];
  for (let i = 0; i < N; i++) rows.push({ st: i % 3 ? 1 : 4, drop: i % 3 ? "お断り" : "", uni: i < 134000, ck: `会社${i % 134000}`, tel: String(300000000 + (i % 134000)).padStart(10, "0") });
  const a = mk(rows);
  //   流れの数え直しは6時間に1回の裏の処理（1回だけ動く処理の枠）。30万行の1回の回し切りで 300ms までを目安にする
  await perf("同じ会社の行をそろえる 30万行", () => companyCap(a, FLOW_KAKERU), { ms: 300 });
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
