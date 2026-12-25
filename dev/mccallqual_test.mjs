// コール分析の「定性面」の試験（2026-12-18 餌取さん：Zoom Phone の文字起こしから、アポにならない行動を文章に。書くのは管理者の Claude）
//
// 確かめること（DB・通信を使わない純関数と、画面・コネクタのつながり）：
//   ・文字起こしの行を「話し手：中身」にし、字数の上限で切る（空の行は落とす）
//   ・①担当者につながるまで／②つながったあと で、Claude に渡す「見るところ」が変わる
//   ・書かれた分析を決まった形にそろえる（5つまで・長すぎる文を切る・形が違えば null）
//   ・1人・1段を書いても、ほかの人・ほかの段は残る（上書きはその人・その段だけ）
//   ・人の指定は、メールでも名前でもよい（2人に当たる名前は選ばない）
//   ・サーバーも画面も AI を呼ばない。コネクタの道具 mochicall_callqual があり、書くのは confirm=true のときだけ
// 使い方：node dev/mccallqual_test.mjs
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { transcriptText, qualGuide, qualClean, mergeQual, pickMember, QUAL_MAX } from "../server/mccallqual.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
let ok = 0, ng = 0;
const t = (name, fn) => { try { fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

t("文字起こし：話し手：中身の行にし、空の行は落とす", () => {
  const s = transcriptText([{ who: "小賀坂", text: "お世話に  なっております" }, { who: "", text: "はい" }, { who: "受付", text: "" }]);
  assert.equal(s, "小賀坂：お世話に なっております\n（話し手不明）：はい");
});
t("文字起こし：上限の字数で切って、切ったことが分かる", () => {
  const s = transcriptText([{ who: "a", text: "あ".repeat(100) }], 20);
  assert.ok(s.endsWith("…（以下略）")); assert.equal(transcriptText(null), "");
});
t("見るところ：①は担当者につながるまで、②はつながったあと。決まりと書く形が入る", () => {
  const g = qualGuide("gate"), p = qualGuide("person");
  assert.ok(g.includes("担当者（採用の担当者・決める人）につながるまで")); assert.ok(p.includes("担当者につながったあと"));
  for (const x of [g, p]) { assert.ok(x.includes("想像で足さない") && x.includes("会社名・人名は書かない") && x.includes("overview") && x.includes("items")); }
});
t("分析：決まった形にそろえる（5つまで・空の行動は落とす・本数は数字・長すぎる文は切る）", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ act: `行動${i}`, why: "なぜ", fix: "次は", n: "3" }));
  const o = qualClean({ overview: "まとめ", items: [{ act: "", why: "x" }, ...items] });
  assert.equal(o.items.length, 5); assert.equal(o.items[0].act, "行動0"); assert.equal(o.items[0].n, 3);
  assert.equal(qualClean({ overview: "あ".repeat(1000) }).overview.length, 600);
  assert.equal(qualClean(null), null); assert.equal(qualClean({}), null);
});
t("書く：1人・1段だけ上書きし、ほかの人・段は残す。コールの多い順に並ぶ", () => {
  const rg = { from: "2026-12-01", to: "2026-12-18", fromM: "2026-12", toM: "2026-12" };
  let r = mergeQual(null, { rg, who: "a@x", name: "足立", calls: 10, k: "gate", analysis: { overview: "A1", items: [] }, n: 5, by: "e@x" });
  r = mergeQual(r, { rg, who: "b@x", name: "森", calls: 50, k: "person", analysis: { overview: "B2", items: [] }, n: 7 });
  r = mergeQual(r, { rg, who: "a@x", name: "足立", calls: 10, k: "person", analysis: { overview: "A2", items: [] }, n: 3 });
  const r2 = mergeQual(r, { rg, who: "a@x", name: "足立", calls: 10, k: "gate", analysis: { overview: "A1new", items: [] }, n: 6 });
  assert.deepEqual(r2.members.map((m) => m.name), ["森", "足立"]);
  const a = r2.members.find((m) => m.who === "a@x");
  assert.equal(a.gate.overview, "A1new"); assert.equal(a.gate.n, 6); assert.equal(a.person.overview, "A2");
  assert.equal(r.members.find((m) => m.who === "a@x").gate.overview, "A1", "前の答えは書き換えない（写しを作る）");
  assert.equal(r2.src, "claude"); assert.equal(r2.fromM, "2026-12");
});
t("人の指定：メールでも名前でも。空白は無視・2人に当たる名前は選ばない", () => {
  const ms = [{ who: "a@x", name: "足立 太郎" }, { who: "b@x", name: "森" }, { who: "c@x", name: "森田" }];
  assert.equal(pickMember(ms, "A@x").who, "a@x");
  assert.equal(pickMember(ms, "足立太郎").who, "a@x");
  assert.equal(pickMember(ms, "足立").who, "a@x");
  assert.equal(pickMember(ms, "森").who, "b@x", "名前がそろう人を先に選ぶ");
  assert.equal(pickMember(ms, "森田").who, "c@x");
  assert.equal(pickMember([{ who: "a@x", name: "森A" }, { who: "b@x", name: "森B" }], "森"), null);
  assert.equal(pickMember(ms, ""), null);
});
t("読む本数の上限は30本", () => { assert.equal(QUAL_MAX, 30); });
t("AI を呼ばない：サーバー・画面に Gemini の呼び出しも、AI を回す POST も無い", () => {
  const sv = read("server/mccallqual.js"), sc = read("public/mccallstats.js");
  for (const s of [sv, sc]) { assert.ok(!/generativelanguage|callLLM|askGemini|callqual\/run/.test(s)); }
  assert.ok(!sc.includes('method: "POST"'), "画面は読むだけ");
});
t("コネクタ：mochicall_callqual があり、書くのは confirm=true のときだけ。監査にも残す", () => {
  const m = read("server/mcshobomcp.js");
  assert.ok(m.includes('name: "mochicall_callqual"'));
  const h = m.slice(m.indexOf('if (name === "mochicall_callqual")'), m.indexOf('if (name === "mochicall_fill_stats")'));
  assert.ok(/if \(a\.confirm !== true\) return \{ note: "下見です/.test(h));
  assert.ok(h.indexOf('a.confirm !== true') < h.indexOf('"PUT", "/api/mccall/callqual/member"'));
  assert.ok(read("server/mcaudit.js").includes('mochicall_callqual: "MCPでコール分析の定性面を作る"'));
  assert.ok(read("server/mccall.js").includes("registerMcCallQual(app, { adminOnly, nameMap, me })"));
});
t("画面：日付の下に定量面・定性面のタブ。Claude に頼む文（期間入り）とコピー", () => {
  const s = read("public/mccallstats.js");
  assert.ok(s.includes(">定量面</button>") && s.includes(">定性面</button>") && s.indexOf("data-cview") > s.indexOf("la-head"));
  assert.ok(s.includes("kinbot の mochicall_callqual で、${per}のコール分析の定性面を全員分作って") && s.includes("data-qcopy"));
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
