// かけるリストの定義を1つにしたこと（2026-12-14 福井さん「かけるリストをすべて一つの定義で数字をそろえて」）を確かめる。
//   確かめること：
//     ① 「最近かけた」の日数が、今日の分（mccallable.js callableWhy）・流れ（mcicp.js recentOut）・配る（mcflow.js PICK_RECENT_DAYS）で同じ30日（2026-12-22 に90日→30日。断りだけ90日）
//     ② 前に180日で保存した設定が残っていても、30日で判定する（画面の日数は読むだけ）
//     ③ リスト管理の件数の式（balesCallableSql に kakeru を渡したもの）が、流れで条件外と判定された会社を数えない・まだ判定していない会社は数える
//     ④ 没収・追いかけ用の式（kakeru を渡さない）は前と同じ（流れの判定を見ない）
//     ⑤ 本番の量（リード3万件）で、件数の式が重くない
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mckakeone_test.mjs（PGlite が無ければ③〜⑤は飛ばす）
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { RECENT_DAYS, callableWhy, balesCallableSql, flowInSql } from "../server/mccallable.js";
import { ICP_DEFAULT, cleanCfg, recentOut } from "../server/mcicp.js";
import { perf, SCALE } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK  ", name); } catch (e) { ng++; console.log("NG  ", name, "\n     ", e.message); } };
const DAY = 86400e3, NOW = Date.parse("2026-12-14T03:00:00Z"), TODAY = "2026-12-14";

// ① 日数が1つ
await t("① 最近かけた日数は 30 日で、流れの既定も同じ", () => {
  assert.equal(RECENT_DAYS, 30);
  assert.equal(ICP_DEFAULT.kp.recentDays, RECENT_DAYS);
});
await t("① 配るときの日数も同じ（mcflow.js を読み込まずに、書いてある式で確かめる）", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../server/mcflow.js", import.meta.url), "utf8");
  assert.match(src, /export const PICK_RECENT_DAYS = RECENT_DAYS\b/);
  assert.doesNotMatch(src, /parseInt\(b\.recentDays/, "画面から送られた日数を使っていない");
});
await t("① 今日の分：20日前にかけた会社は外し、60日前は入れる", () => {
  assert.equal(callableWhy({ lc: NOW - 20 * DAY }, null, TODAY, NOW), "recent");
  assert.equal(callableWhy({ lc: NOW - 60 * DAY }, null, TODAY, NOW), "");
  //   約束の掛け直し（BALES の次回アクションが今日以前）は30日以内でも入れる（前と同じ例外）
  assert.equal(callableWhy({ lc: NOW - 20 * DAY, nd: "2026-12-13" }, null, TODAY, NOW), "");
});
await t("① 流れ：20日前は外し、60日前は入れる（検討時期が来月なら20日前でも入れる）", () => {
  const cfg = cleanCfg({});
  assert.equal(recentOut({ days_since_call: 20 }, cfg), "最終架電から30日以内");
  assert.equal(recentOut({ days_since_call: 60 }, cfg), "");
  assert.equal(recentOut({ days_since_call: 20, budget_month_offset: 1 }, cfg), "");
});
await t("① 断られた会社は90日のまま（今日の分・流れ・受付ブロックの掛け直し）", async () => {
  const cw = (it, m) => callableWhy(it, m, TODAY, NOW), at = (d) => new Date(NOW - d * DAY), cfg = cleanCfg({});
  assert.equal(cw({ cr: "担当者接触：お断り", lc: NOW - 60 * DAY }, null), "reject", "BALES の結果だけがお断り");
  assert.equal(cw({ cr: "受付ブロック", lc: NOW - 60 * DAY }, null), "gate");
  assert.equal(cw({}, { rej: at(60), last_at: at(60) }), "reject");
  assert.equal(cw({ pass: true }, { rej: at(60), last_at: at(60) }), "reject", "売れる形の例外でも、断られて90日は出さない（前は最近かけたの90日で止まっていた）");
  assert.equal(cw({ pass: true }, { rej: at(60), last_at: at(40) }), "reject", "断りのあとに不在をはさんでも消えない");
  assert.equal(cw({ pass: true }, { rej: at(100), last_at: at(100) }), "");
  assert.equal(cw({ pass: true, force: true }, { rej: at(20), last_at: at(20) }), "", "管理者の例外は14日のまま");
  assert.equal(cw({}, { rej: at(60), pos: at(40), last_at: at(40) }), "", "断りのあとに前向きに話せて30日あけば入れる");
  assert.equal(cw({ cr: "受付：担当者不在", lc: NOW - 60 * DAY }, null), "");
  assert.equal(recentOut({ days_since_call: 60, refused_days: 60 }, cfg), "断られてから90日以内");
  assert.equal(recentOut({ days_since_call: 40, refused_days: 60 }, cfg), "断られてから90日以内");
  assert.equal(recentOut({ days_since_call: 100, refused_days: 100 }, cfg), "");
  assert.equal(recentOut({ days_since_call: 60, refused_days: 60, budget_month_offset: 1 }, cfg), "", "検討時期の例外は前と同じ");
  //   使われていない番号も90日（2026-12-22 福井さん）
  assert.equal(cw({ cr: "現在使われていない番号", lc: NOW - 60 * DAY }, null), "recent");
  assert.equal(cw({ cr: "現在使われていない番号", lc: NOW - 100 * DAY }, null), "");
  assert.equal(recentOut({ days_since_call: 60, last_result: "使われていない番号" }, cfg), "使われていない番号と分かってから90日以内");
  assert.equal(recentOut({ days_since_call: 100, last_result: "使われていない番号" }, cfg), "");
  assert.equal(recentOut({ days_since_call: 60, last_result: "受付：担当者不在" }, cfg), "");
  assert.equal((await import("../server/mccadence.js")).BLOCK.days, 90);
});
// ② 前に保存した日数を読まない
await t("② 180日で保存した設定が残っていても 30 日で判定する", () => {
  const cfg = cleanCfg({ kp: { recentDays: 180, whenM: 1, hires: 6 } });
  assert.equal(cfg.kp.recentDays, 30);
  assert.equal(recentOut({ days_since_call: 60 }, cfg), "", "60日前は 30日を過ぎているので入れる（前の180日なら外れていた）");
});

// ③〜⑤ SQL を PGlite で確かめる
const PGL = process.env.MCCALL_TEST_PGLITE;
if (!PGL) console.log("SKIP③〜⑤（MCCALL_TEST_PGLITE が無い）");
else {
  const { PGlite } = await import(pathToFileURL(path.join(PGL, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  await db.exec(`CREATE TABLE mochica_bales_rows (list_key TEXT, row_key TEXT, data JSONB, sf JSONB, PRIMARY KEY (list_key, row_key));
    CREATE TABLE mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, PRIMARY KEY (list_key, row_key));`);
  //   db.js と同じ形の式（ステージ・アポ獲得）。中身は db.js の BALES_STG.call と BAPO を簡単にしたもの
  const call = `COALESCE(r.data->>'lastLeadStageName','') !~ '(アーカイブ|リサイクル)'`, meet = `(COALESCE(r.data->>'meet','') = 'y')`;
  const CAN = balesCallableSql({ call, meet, kakeru: 4 }), ALIVE = balesCallableSql({ call, meet });
  const cnt = async (w) => Number((await db.query(`SELECT count(*) AS n FROM mochica_bales_rows r WHERE ${w}`)).rows[0].n);
  await db.exec(`INSERT INTO mochica_bales_rows VALUES
    ('L','a','{"callResult":""}','{}'),            -- 流れで st=4（かけるリスト）
    ('L','b','{"callResult":""}','{}'),            -- 流れで st=1（条件外：最近かけた・証拠なしなど）
    ('L','c','{"callResult":""}','{}'),            -- まだ判定していない（取り込んだばかり）
    ('L','d','{"callResult":"担当者お断り"}','{}'),  -- 昔のお断り（2026-12-23 から外さない）
    ('L','e','{"callResult":"アポ獲得"}','{}'),      -- 昔のアポ（2026-12-23 から外さない）
    ('L','g','{"callResult":"アポ獲得","meet":"y"}','{}'),  -- 今日以降の商談の予定がある
    ('L','f','{"lastLeadStageName":"アーカイブ"}','{}');
    INSERT INTO mc_flow_rows VALUES ('L','a',4),('L','b',1),('L','d',4),('L','e',6),('L','f',1),('L','g',6);`);
  await t("③ かけるリストの式：流れの条件外(b)を数えず、判定前(c)は数える", async () => {
    const rows = (await db.query(`SELECT r.row_key FROM mochica_bales_rows r WHERE ${CAN} ORDER BY 1`)).rows.map((x) => x.row_key);
    assert.deepEqual(rows, ["a", "c", "d", "e"]);
  });
  await t("④ 没収・追いかけの式は流れを見ない（a〜e。商談の予定 g とアーカイブ f だけ外す）", async () => {
    const rows = (await db.query(`SELECT r.row_key FROM mochica_bales_rows r WHERE ${ALIVE} ORDER BY 1`)).rows.map((x) => x.row_key);
    assert.deepEqual(rows, ["a", "b", "c", "d", "e"]);
  });
  await t("③ 持ち＝かけるリスト＋外（商談の予定・SF・条件外）が足し算で合う", async () => {
    const all = await cnt(call), can = await cnt(CAN), flowOut = await cnt(`${call} AND ${ALIVE} AND NOT (${CAN})`);
    const meetN = await cnt(`${call} AND ${meet}`);
    assert.equal(all, can + meetN + flowOut, `持ち ${all} ＝ かけるリスト ${can} ＋ 商談の予定 ${meetN} ＋ 条件外 ${flowOut}`);
    assert.equal(flowOut, 1);
  });
  await t("③ flowInSql は別名を変えても使える", async () => {
    assert.match(flowInSql("x.", 4), /fx\.list_key = x\.list_key/);
  });
  // ⑤ 本番の量
  const N = SCALE.leads;
  await db.exec(`DELETE FROM mochica_bales_rows; DELETE FROM mc_flow_rows;
    INSERT INTO mochica_bales_rows SELECT 'L', 'k' || i, jsonb_build_object('callResult', CASE WHEN i % 7 = 0 THEN 'お断り' ELSE '' END,
      'lastLeadStageName', CASE WHEN i % 11 = 0 THEN 'アーカイブ' ELSE 'ジャッジ' END), '{}'::jsonb FROM generate_series(1, ${N}) i;
    INSERT INTO mc_flow_rows SELECT 'L', 'k' || i, CASE WHEN i % 3 = 0 THEN 1 ELSE 4 END FROM generate_series(1, ${N}) i WHERE i % 5 <> 0;`);
  await t(`⑤ リード${N.toLocaleString()}件で、かけるリストの件数を数える式が重くない`, async () => {
    const r = await perf(`かけるリストの件数（${N}件）`, () => cnt(CAN), { ms: 3000, block: 3000, runs: 3 });
    assert.ok(r == null || typeof r === "object" || typeof r === "number");
  });
  await db.close();
}
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
