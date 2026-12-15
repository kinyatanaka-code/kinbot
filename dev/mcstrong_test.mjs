// 売れる形がはっきりした会社は、お断り・アーカイブ／リサイクルで外さない（2026-12-15 福井さん「新卒証拠あり、従業員100名以上、採用人数6名以上であるなら
//   お断りとアーカイブ・リサイクル条件は無視。アプローチ禁止は全件はじく」）を確かめる。
//   確かめること：
//     ① strongOk：新卒媒体と従業員100名以上の証拠がそろい（証拠を読めた会社だけ）、採用目標が6名以上と分かっている会社だけ
//     ② 流れ（preApply）：その会社はお断り・アーカイブで外さない。禁止・アポ済み・終わった・30日の断りは外す。MC_STRONG_OFF=1 で前に戻る
//     ③ 今日の分（callableWhy）：pass の会社は SF アーカイブと90日のお断りで外さない。従業員99名以下は外す
//     ④ 「かける」（queueOut）：pass の会社はアーカイブでも出す
//     ⑤ リスト管理の件数の式：かけるリストは pass の行を通す。没収・追いかけ用（kakeru なし）は前と同じ式
//     ⑥ 本番の量（統合リード13万件）で重くない
//   使い方：node dev/mcstrong_test.mjs
import assert from "node:assert/strict";
import { ICP_DEFAULT, cleanCfg, preApply, strongOk, queueOut, stageOf, FLOW_KAKERU } from "../server/mcicp.js";
import { callableWhy, balesCallableSql } from "../server/mccallable.js";
import { perf } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };
const cfg = cleanCfg(ICP_DEFAULT);
const A8 = { hires: "6〜10名", hiresN: 8, needs: ["新卒"], emp: "100〜299人", industry: "製造業", source: "失注リサイクル" };
const pre = (flags, mu = true) => ({ flags, other: "", mu });

await t("① 証拠2つ＋採用6名以上 → strongOk", () => {
  assert.equal(strongOk(pre(["rej", "arch"]), A8, cfg), true);
  assert.equal(strongOk(pre(["rej"]), { ...A8, hiresN: null, hires: "11〜20名" }, cfg), true, "人数が無くても帯が6名以上なら");
});
await t("① 証拠が欠ける・読めない・人数が分からない・少ない → strongOk でない", () => {
  assert.equal(strongOk(pre(["rej", "evGrad"]), A8, cfg), false);
  assert.equal(strongOk(pre(["arch", "evEmp"]), A8, cfg), false);
  assert.equal(strongOk(pre(["rej"], false), A8, cfg), false, "証拠を読めなかった会社");
  assert.equal(strongOk(pre(["rej"]), { ...A8, hiresN: null, hires: null }, cfg), false);
  assert.equal(strongOk(pre(["rej"]), { ...A8, hiresN: 5, hires: "3〜5名" }, cfg), false);
});
await t("② 流れ：お断り・アーカイブだけなら架けるリストに入る", () => {
  assert.equal(preApply(pre(["rej", "arch"]), cfg, A8), null);
  assert.equal(stageOf(preApply(pre(["rej", "arch"]), cfg, A8), A8, cfg, () => true, {}).st >= FLOW_KAKERU, true);
  assert.deepEqual(preApply(pre(["rej", "arch"]), cfg), { st: 1, drop: "お断り" }, "a を渡さなければ前と同じ");
});
await t("② 流れ：禁止・アポ済み・終わった・30日の断り・商談中は外す", () => {
  assert.equal(preApply(pre(["ng", "rej"]), cfg, A8).drop, "アプローチ禁止（kinbot の名簿）");
  assert.equal(preApply(pre(["ban", "arch"]), cfg, A8).drop, "アプローチ禁止（SF）");
  assert.equal(preApply(pre(["apo", "rej"]), cfg, A8).drop, "アポ獲得済み");
  assert.equal(preApply(pre(["done", "rej"]), cfg, A8).drop, "MOCHICALL で終わった（お断り・アポなど）");
  assert.equal(preApply(pre(["rej", "rej30"]), cfg, A8).drop, "直近30日にコールで断られた（担当者・受付。検討時期の例外でも外す）");
  assert.equal(preApply(pre(["account", "arch"]), cfg, A8).drop, "商談中・利用中の会社（SF の取引先）");
});
await t("② 流れ：売れる形が分からない会社は前と同じく外す・MC_STRONG_OFF=1 で前に戻る", () => {
  assert.equal(preApply(pre(["rej"]), cfg, { ...A8, hiresN: null, hires: null }).drop, "お断り");
  process.env.MC_STRONG_OFF = "1";
  try { assert.equal(preApply(pre(["rej", "arch"]), cfg, A8).drop, "お断り"); } finally { delete process.env.MC_STRONG_OFF; }
});
const NOW = Date.parse("2026-12-15T03:00:00Z"), DAY = 86400e3;
await t("③ 今日の分：pass の会社は SF アーカイブと90日のお断りで外さない", () => {
  assert.equal(callableWhy({}, { qout: "arch" }, "2026-12-15", NOW), "out");
  assert.equal(callableWhy({ pass: true }, { qout: "arch" }, "2026-12-15", NOW), "");
  assert.equal(callableWhy({ pass: true }, { qout: "emp" }, "2026-12-15", NOW), "out", "従業員99名以下は外す");
  const rej = new Date(NOW - 60 * DAY).toISOString();
  assert.equal(callableWhy({}, { rej }, "2026-12-15", NOW), "reject");
  assert.equal(callableWhy({ pass: true }, { rej }, "2026-12-15", NOW), "recent", "お断りでは外さない（90日以内の動きは「最近かけた」で見る）");
  assert.equal(callableWhy({ pass: true }, { ban: "名簿" }, "2026-12-15", NOW), "ban", "禁止は外す");
  assert.equal(callableWhy({}, { qout: true }, "2026-12-15", NOW), "out", "前の形（真偽）も外す");
});
await t("④ 「かける」：pass の会社はアーカイブでも出す", () => {
  const r = { st_sf: "99：アーカイブ", emp_t: "300" };
  assert.equal(queueOut(r, { today: true }), "arch");
  assert.equal(queueOut({ ...r, fpass: true }, { today: true }), "");
  assert.equal(queueOut({ ...r, fpass: true, emp_t: "50" }, { today: true }), "emp");
});
await t("⑤ リスト管理の件数の式", () => {
  const call = "(r.data->>'stage') = 'x'", apo = "(r.data->>'apo') = 'y'";
  const old = `${call} AND COALESCE(r.sf->'sum'->>'status','') !~ '(アーカイブ|リサイクル)' AND COALESCE(r.data->>'callResult','') !~ 'お断り' AND NOT ${apo}`;
  assert.equal(balesCallableSql({ call, apo }), old, "没収・追いかけ用は前と同じ行を外す");
  const k = balesCallableSql({ call, apo, kakeru: 4 });
  assert.match(k, /to_jsonb\(fp\)->>'pass'/);
  assert.match(k, /^NOT \(r\.data->>'apo'\) = 'y' AND \(EXISTS/, "アポ獲得はいつも外す");
  assert.match(k, /fx\.st < 4/);
});
await t("⑥ 統合リード13万件で重くない", async () => {
  const items = Array.from({ length: 134000 }, (_, i) => ({ pre: pre(i % 2 ? ["rej", "arch"] : ["arch", "evGrad"]), a: A8 }));
  //   流れの数え直し（mcflow.js flowRun）は2,000件ずつ DB を読みながら判定するので、同じ区切りで測る
  const r = await perf("13万件の preApply（売れる形の判定つき・2,000件ずつ）", async () => {
    let n = 0;
    for (let i = 0; i < items.length; i += 2000) {
      for (const x of items.slice(i, i + 2000)) if (!preApply(x.pre, cfg, x.a)) n++;
      await new Promise((ok) => setImmediate(ok));
    }
    return n;
  }, { ms: 1500 });
  assert.equal(r, 67000);
});

console.log(`\n${ok} OK / ${ng} NG`);
if (ng) process.exit(1);
