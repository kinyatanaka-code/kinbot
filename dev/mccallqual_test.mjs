// コール分析の「定性面」の試験（2026-12-18 餌取さん：Zoom Phone の文字起こしから、アポにならない行動を文章に）
//
// 確かめること（DB・通信を使わない純関数と、画面のつながり）：
//   ・文字起こしの行を「話し手：中身」にし、字数の上限で切る（空の行は落とす）
//   ・①担当者につながるまで／②つながったあと で、AI への頼み方が変わる。通話の本数と名前が入る
//   ・AI の答えを決まった形にそろえる（5つまで・長すぎる文を切る・形が違えば null）
//   ・画面に「定量面」「定性面」のタブがあり、開くだけでは AI を呼ばない（POST は「分析する」を押したときだけ）
// 使い方：node dev/mccallqual_test.mjs
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { transcriptText, qualPrompt, qualClean, QUAL_MAX } from "../server/mccallqual.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let ok = 0, ng = 0;
const t = (name, fn) => { try { fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };

t("文字起こし：話し手：中身の行にし、空の行は落とす", () => {
  const s = transcriptText([{ who: "小賀坂", text: "お世話に  なっております" }, { who: "", text: "はい" }, { who: "受付", text: "" }]);
  assert.equal(s, "小賀坂：お世話に なっております\n（話し手不明）：はい");
});
t("文字起こし：上限の字数で切って、切ったことが分かる", () => {
  const s = transcriptText([{ who: "a", text: "あ".repeat(100) }], 20);
  assert.ok(s.endsWith("…（以下略）")); assert.equal(s.length, 20 + "…（以下略）".length);
  assert.equal(transcriptText(null), "");
});
t("頼み方：①は担当者につながるまで、②はつながったあと。名前と本数が入る", () => {
  const g = qualPrompt("gate", "森", ["受付：…", "受付：…"]), p = qualPrompt("person", "森", ["担当：…"]);
  assert.ok(g.includes("担当者（採用の担当者・決める人）につながるまで") && g.includes("通話 2 本") && g.includes("「森」さん"));
  assert.ok(p.includes("担当者につながったあと") && p.includes("通話 1 本") && p.includes("――― 通話1 ―――"));
  assert.ok(g.includes("想像で足さない"), "文字起こしだけを根拠にする");
});
t("AI の答え：決まった形にそろえる（5つまで・空の行動は落とす・本数は数字）", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ act: `行動${i}`, why: "なぜ", fix: "次は", n: "3" }));
  const o = qualClean({ overview: "まとめ", items: [{ act: "", why: "x" }, ...items] });
  assert.equal(o.overview, "まとめ"); assert.equal(o.items.length, 5); assert.equal(o.items[0].act, "行動0"); assert.equal(o.items[0].n, 3);
});
t("AI の答え：長すぎる文は切る・形が違えば null", () => {
  const o = qualClean({ overview: "あ".repeat(1000), items: [{ act: "い".repeat(1000) }] });
  assert.equal(o.overview.length, 400); assert.equal(o.items[0].act.length, 200);
  assert.equal(qualClean(null), null); assert.equal(qualClean({}), null); assert.equal(qualClean("x"), null);
});
t("読む本数の上限は30本", () => { assert.equal(QUAL_MAX, 30); });
t("画面：日付の下に定量面・定性面のタブ。開くだけでは AI を呼ばない", () => {
  const s = fs.readFileSync(path.join(ROOT, "public/mccallstats.js"), "utf8");
  assert.ok(s.includes('data-cview="quant"') && s.includes(">定量面</button>") && s.includes(">定性面</button>"));
  assert.ok(s.indexOf("data-cview") > s.indexOf("la-head"), "日付の行の下");
  // POST（AI を呼ぶ）は「分析する」ボタンの中だけ
  const posts = s.split("/api/mccall/callqual/run").length - 1; assert.equal(posts, 1);
  assert.ok(/b\.onclick = async \(\) => \{[\s\S]*?\/api\/mccall\/callqual\/run/.test(s));
  const m = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
  assert.ok(m.includes("registerMcCallQual(app, { adminOnly, nameMap, me })"));
});
t("サーバー：Gemini は mc*.js から呼ぶ（MOCHICA 専用キーに差し替わる）・GET では AI を呼ばない", () => {
  const s = fs.readFileSync(path.join(ROOT, "server/mccallqual.js"), "utf8");
  const get = s.slice(s.indexOf('app.get("/api/mccall/callqual"'), s.indexOf('app.post("/api/mccall/callqual/run"'));
  assert.ok(get && !get.includes("askGemini") && !get.includes("build("));
  assert.ok(/\/server\/mc(?!p\.js)[a-z]+\.js/.test("/x/server/mccallqual.js"), "MOCHICA の呼び出しと分かる名前");
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
