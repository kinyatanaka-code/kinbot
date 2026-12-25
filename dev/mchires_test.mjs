// かけるリストの「採用目標が少ない」が、画面の採用人数と同じ出どころを全部見ているかを確かめる
//   （2026-12-15 福井さん「小賀坂さんのかけるリストに採用人数1〜2名が混じっていた」）。
//   確かめること：
//     ① hiresRead：架電で聞いた数があればそれ。無ければほかの出どころのいちばん小さい数
//     ② 夜の調べ（mc_size）や SF の採用人数だけが少ないと言っている会社も、流れの段4で外れる
//     ④ 本番の量（30万行）で重くない（流れは1回の数え直しで全部の行に1回ずつ呼ぶ）
//     ③ 流れ（mcflow.js）が、画面の採用人数の出どころ（mccall.js HIRE_EST・mccuts.js の hires）を全部読んでいる
//        （新しい出どころを画面にだけ足して、判定に足し忘れると落ちる）
//   使い方：node dev/mchires_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { perf } from "./mcperf.mjs";
import { hiresRead, icpAttrs, icpOut, cleanCfg, ICP_DEFAULT } from "../server/mcicp.js";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };
const cfg = cleanCfg(ICP_DEFAULT);

await t("① 聞いた数があればそれだけを見る", () => {
  assert.equal(hiresRead(8, 1, 2), 8);
  assert.equal(hiresRead("10", null, 1), 10);
});
await t("① 聞いた数が無ければ、いちばん小さい数", () => {
  assert.equal(hiresRead(null, null, 12, 2, undefined, 30), 2);
  assert.equal(hiresRead(0, "", 0, NaN), null, "どこにも無ければ分からない");
  assert.equal(hiresRead(NaN, 15), 15);
});
await t("② 夜の調べだけが2名と言っている会社は外れる", () => {
  // 前の読み方：企業調査・マイナビ・BALES の列が空だと「分からない」で通っていた
  const a = icpAttrs({ hires: hiresRead(null, null, null, null, null, 2, null) });
  assert.match(icpOut(a, cfg), /採用/);
});
await t("② 出どころの1つが多くても、ほかが少なければ外れる", () => {
  const a = icpAttrs({ hires: hiresRead(null, 6, null, 1) });
  assert.match(icpOut(a, cfg), /採用/);
});
await t("② 聞いた数が6名以上なら、ほかが少なくても外さない", () => {
  const a = icpAttrs({ hires: hiresRead(6, 1, 1) });
  assert.equal(icpOut(a, cfg), "");
});
await t("③ 流れが画面と同じ出どころを読んでいる", () => {
  const flow = fs.readFileSync(new URL("../server/mcflow.js", import.meta.url), "utf8");
  const call = fs.readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
  const est = (call.match(/export const HIRE_EST = `([^\n]+)`;/) || [])[1] || "";
  assert.ok(est, "mccall.js の HIRE_EST が見つからない");
  //   画面の出どころ → 流れで読んでいる印
  const need = [
    ["headcount", /research->>'headcount'/],
    ["plannedHires", /plannedHires/],
    ["mc_cut_web", /mc_cut_web/],
    ["mc_size", /mc_size/],
  ];
  for (const [k, re] of need) if (est.includes(k)) assert.match(flow, re, `画面は ${k} を見ているのに、流れは読んでいない`);
  assert.match(flow, /hiresSf/, "画面は SF の採用人数（hiresSf）を見ているのに、流れは読んでいない");
  assert.match(flow, /hiresRead\(/, "流れが hiresRead を使っていない");
  //   画面の出どころが増えたら、ここと mcflow.js の両方を直す（数が変わったら落とす）
  const n = (est.match(/COALESCE\(|\$\{/g) || []).length;
  assert.equal((est.match(/mc_size|plannedHires|WBR\(|RX\(/g) || []).length, 4, `HIRE_EST の出どころの数が変わった（${n}）。mcflow.js の採用人数の読み方にも足して、この試験を直す`);
});
await t("④ 重さ：30万行の採用人数を読む", async () => {
  await perf("採用人数を読む 30万行", () => { let x = 0; for (let i = 0; i < 300000; i++) x += hiresRead(i % 7 ? null : 8, i % 3, null, i % 11, "", 5) || 0; return x; }, { ms: 300 });
});
console.log(`\n${ok} ok / ${ng} NG`);
process.exit(ng ? 1 : 0);
