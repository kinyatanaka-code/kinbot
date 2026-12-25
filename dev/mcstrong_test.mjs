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
import { callableWhy, balesCallableSql, leadPassSql, setFlowPassReady } from "../server/mccallable.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };
const cfg = cleanCfg(ICP_DEFAULT);
const A8 = { hires: "6〜10名", hiresN: 8, needs: ["新卒"], emp: "100〜299人", industry: "製造業", source: "失注リサイクル" };
const pre = (flags, mu = true) => ({ flags, other: "", mu });

await t("① 証拠2つ＋採用6名以上 → strongOk", () => {
  assert.equal(strongOk(pre(["arch"]), A8, cfg), true);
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
  assert.deepEqual(preApply(pre(["arch"]), cfg), { st: 1, drop: "アーカイブ・リサイクル" }, "a を渡さなければアーカイブで外す");
});
await t("② 流れ：禁止・アポ済み・終わった・30日の断り・商談中は外す", () => {
  assert.equal(preApply(pre(["ng", "rej"]), cfg, A8).drop, "アプローチ禁止（kinbot の名簿）");
  assert.equal(preApply(pre(["ban", "arch"]), cfg, A8).drop, "アプローチ禁止（SF）");
  assert.equal(preApply(pre(["meet"]), cfg, A8).drop, "商談の予定がある（今日以降の日付）");
  assert.equal(preApply(pre(["done"]), cfg, A8).drop, "MOCHICALL で終わった（番号違い・窓口一本化など。お断り・アポは日数がたつと戻る）");
  assert.equal(preApply(pre(["rej", "rej30"]), cfg, A8).drop, "直近30日にコールで断られた（担当者・受付。検討時期の例外でも外す）");
  assert.equal(preApply(pre(["account", "arch"]), cfg, A8).drop, "商談中・利用中の会社（SF の取引先）");
});
await t("② 流れ：売れる形が分からない会社は前と同じく外す・MC_STRONG_OFF=1 で前に戻る", () => {
  assert.equal(preApply(pre(["arch"]), cfg, { ...A8, hiresN: null, hires: null }).drop, "アーカイブ・リサイクル");
  process.env.MC_STRONG_OFF = "1";
  try { assert.equal(preApply(pre(["arch"]), cfg, A8).drop, "アーカイブ・リサイクル"); } finally { delete process.env.MC_STRONG_OFF; }
});
const NOW = Date.parse("2026-12-15T03:00:00Z"), DAY = 86400e3;
await t("③ 今日の分：pass の会社は SF アーカイブと90日のお断りで外さない", () => {
  assert.equal(callableWhy({}, { qout: "arch" }, "2026-12-15", NOW), "out");
  assert.equal(callableWhy({ pass: true }, { qout: "arch" }, "2026-12-15", NOW), "");
  assert.equal(callableWhy({ pass: true }, { qout: "emp" }, "2026-12-15", NOW), "out", "従業員99名以下は外す");
  const rej = new Date(NOW - 60 * DAY).toISOString();
  assert.equal(callableWhy({}, { rej }, "2026-12-15", NOW), "reject");
  assert.equal(callableWhy({ pass: true }, { rej }, "2026-12-15", NOW), "reject", "断られて90日は pass でも出さない（2026-12-22 に「最近かけた」を30日にしたので、断りの90日で見る）");
  assert.equal(callableWhy({ pass: true }, { rej: new Date(NOW - 100 * DAY).toISOString() }, "2026-12-15", NOW), "", "90日を過ぎた断りでは外さない");
  assert.equal(callableWhy({ pass: true }, { ban: "名簿" }, "2026-12-15", NOW), "ban", "禁止は外す");
  assert.equal(callableWhy({}, { qout: true }, "2026-12-15", NOW), "out", "前の形（真偽）も外す");
});
await t("③ 管理者の例外：お断り・アーカイブでは外さず、直近だけ14日で見る。受付での断り・禁止・アポ済み・99名以下・先の約束は外す（2026-12-22）", () => {
  const D = "2026-12-15", ago = (n) => new Date(NOW - n * DAY).toISOString(), f = { force: true };
  assert.equal(callableWhy(f, { rej: ago(60) }, D, NOW), ""); assert.equal(callableWhy(f, { rej: ago(15) }, D, NOW), "", "15日前のお断り");
  assert.equal(callableWhy(f, { rej: ago(14) }, D, NOW), "recent", "14日前のお断り"); assert.equal(callableWhy({ ...f, la: NOW - 3 * DAY }, null, D, NOW), "recent");
  assert.equal(callableWhy({ ...f, la: NOW - 30 * DAY }, null, D, NOW), ""); assert.equal(callableWhy({ la: NOW - 30 * DAY }, null, D, NOW), "recent", "例外でない会社は90日のまま");
  assert.equal(callableWhy(f, { qout: "arch" }, D, NOW), ""); assert.equal(callableWhy(f, { qout: "emp" }, D, NOW), "out");
  assert.equal(callableWhy(f, { blk: ago(40) }, D, NOW), "gate"); assert.equal(callableWhy(f, { ban: "名簿" }, D, NOW), "ban"); assert.equal(callableWhy(f, { sfprev: true }, D, NOW), "sfapo");
  assert.equal(callableWhy(f, { next_at: new Date(NOW + 5 * DAY).toISOString() }, D, NOW), "later");
});
await t("④ 「かける」：pass の会社はアーカイブでも出す", () => {
  const r = { st_sf: "99：アーカイブ", emp_t: "300" };
  assert.equal(queueOut(r, { today: true }), "arch");
  assert.equal(queueOut({ ...r, fpass: true }, { today: true }), "");
  assert.equal(queueOut({ ...r, fpass: true, emp_t: "50" }, { today: true }), "emp");
});
await t("⑤ リスト管理の件数の式", () => {
  const call = "(r.data->>'stage') = 'x'", apo = "(r.data->>'apo') = 'y'";
  const old = `${call} AND COALESCE(r.sf->'sum'->>'status','') !~ '(アーカイブ|リサイクル)' AND NOT ${apo}`;
  assert.equal(balesCallableSql({ call, meet: apo }), old, "没収・追いかけ用：お断りでは外さない（2026-12-23）");
  setFlowPassReady(false);
  assert.match(balesCallableSql({ call, meet: apo, kakeru: 4 }), /\(FALSE OR \(/, "印の表ができるまでは pass を見ない（前と同じ行を外す）");
  setFlowPassReady(true);
  const k = balesCallableSql({ call, meet: apo, kakeru: 4 });
  assert.match(k, /FROM mc_flow_pass fp/);
  assert.match(k, /^NOT \(r\.data->>'apo'\) = 'y' AND \(EXISTS/, "商談の予定がある会社はいつも外す");
  assert.match(k, /fx\.st < 4/);
  process.env.MC_STRONG_OFF = "1";
  try { assert.match(balesCallableSql({ call, meet: apo, kakeru: 4 }), /\(FALSE OR \(/, "MC_STRONG_OFF=1 で前に戻る"); } finally { delete process.env.MC_STRONG_OFF; }
});
//   SQL を PGlite で確かめる（MCCALL_TEST_PGLITE が無ければ飛ばす）
const PGL = process.env.MCCALL_TEST_PGLITE;
if (!PGL) console.log("SKIP ⑤ SQL（MCCALL_TEST_PGLITE が無い）");
else await t("⑤ SQL：pass の行はアーカイブ・お断りでも数え、印の無い行・条件外の行・アポは数えない", async () => {
  const { PGlite } = await import(pathToFileURL(path.join(PGL, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  await db.exec(`CREATE TABLE mochica_bales_rows (list_key TEXT, row_key TEXT, data JSONB, sf JSONB);
    CREATE TABLE mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, icp SMALLINT, band TEXT, drop TEXT, uni BOOLEAN, PRIMARY KEY (list_key, row_key));
    CREATE TABLE mc_flow_pass (list_key TEXT, row_key TEXT, PRIMARY KEY (list_key, row_key));
    CREATE TABLE mc_call_leads (id INT, src TEXT, src_key TEXT);
    INSERT INTO mochica_bales_rows VALUES
      ('L','a','{"callResult":"お断り"}','{"sum":{"status":"99：アーカイブ"}}'),   -- pass あり → 数える
      ('L','b','{"callResult":"お断り"}','{}'),                                    -- 流れで条件外 → 数えない
      ('L','c','{}','{"sum":{"status":"リサイクル"}}'),                            -- pass あり・流れで条件外（st 1）→ 数えない
      ('L','d','{"apo":"y","callResult":"お断り"}','{}'),                          -- pass あり・商談の予定がある → 数えない
      ('L','e','{}','{}');                                                         -- ふつうの会社 → 数える
    INSERT INTO mc_flow_rows VALUES ('L','a',4,NULL,NULL,NULL,true),('L','b',1,NULL,NULL,'お断り',true),('L','c',1,NULL,NULL,'x',true),('L','d',4,NULL,NULL,NULL,true),('L','e',4,NULL,NULL,NULL,true);
    INSERT INTO mc_flow_pass VALUES ('L','a'),('L','c'),('L','d');
    INSERT INTO mc_call_leads VALUES (1,'bales','L|a'),(2,'bales','L|b'),(3,'sf','L|a');`);
  setFlowPassReady(true);
  const w = balesCallableSql({ call: "TRUE", meet: "(COALESCE(r.data->>'apo','') = 'y')", kakeru: 4 });
  const got = (await db.query(`SELECT r.row_key FROM mochica_bales_rows r WHERE ${w} ORDER BY 1`)).rows.map((x) => x.row_key);
  assert.deepEqual(got, ["a", "e"]);
  const old = balesCallableSql({ call: "TRUE", meet: "(COALESCE(r.data->>'apo','') = 'y')" });
  assert.deepEqual((await db.query(`SELECT r.row_key FROM mochica_bales_rows r WHERE ${old} ORDER BY 1`)).rows.map((x) => x.row_key), ["b", "e"], "没収・追いかけ用はアーカイブ・リサイクル・商談の予定だけを外す（お断りでは外さない）");
  const lp = (await db.query(`SELECT id, ${leadPassSql("t")} AS p FROM mc_call_leads t ORDER BY id`)).rows.map((x) => [x.id, x.p]);
  assert.deepEqual(lp, [[1, true], [2, false], [3, false]], "BALES から入ったリードだけ印を読む");
  await db.close();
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
