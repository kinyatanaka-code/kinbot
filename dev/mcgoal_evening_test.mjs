// 夕方の「メンバー別の実績と目標の比べ」（2026-12-07 福井さん・タスク22）の試験
//   確かめること：①オフ（既定）のときは送らない ②オンで 18:30 より前は送らない・後なら1回だけ（2回呼んでも1回）
//     ③土日・休業日は送らない ④休みの人は本文に出ない ⑤本文の数字が actualOf（実績）・planDay（目標）と合う ⑥30人分の本文づくりが軽い
//   DB は PGlite、Chat・見張り・シフト表は偽物（本物の Chat には何も届かない）。
//   MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mcgoal_evening_test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log("skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）がありません"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };

let settings = {};
const sent = { person: [], targets: [], watch: [] };
const S = (p) => pathToFileURL(path.resolve(import.meta.dirname, "../server", p)).href;
mock.module(S("db.js"), { namedExports: {
  dbPool: () => pool, TODAY_N: 100, listMembers: async () => [], listChatTargets: async () => [],
  getSettings: async () => settings, saveSettings: async (p) => { settings = { ...settings, ...p }; },
} });
mock.module(S("chat.js"), { namedExports: {
  notifyPerson: async (to, text) => { sent.person.push({ to, text }); return { ok: true }; },
  notifyTargets: async (text, ids) => { sent.targets.push({ ids, text }); return { ok: true, sent: ids.length }; },
} });
mock.module(S("mcwatch.js"), { namedExports: { addWatchJob: () => {}, sendWatch: async (kind, text) => { sent.watch.push({ kind, text }); return true; } } });
const SHIFTS = { hoursByType: { A: 5, B: 3.5 }, apoTargetHours: 2.5, shifts: {
  "森康晴": { "2026-12-01": "A", "2026-12-05": "A" }, "趙彩娟": { "2026-12-01": "B" }, "内藤頼郁亜": { "2026-12-01": "off" } } };
mock.module(S("mcdash.js"), { namedExports: { _loadShifts: async () => SHIFTS, MCDASH_ROSTER: [] } });
mock.module(S("mcteam.js"), { namedExports: { teamOf: () => "mochica", teamLabel: () => "MOCHICA" } });

const G = await import(S("mcgoal.js"));
await db.exec(`CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, reach TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());`);
const MORI = "mori@test.local", CHO = "cho@test.local", NAITO = "naito@test.local";
G._test.setCtx({ P: () => pool, people: async () => [{ email: MORI, name: "森 康晴" }, { email: CHO, name: "趙 彩娟" }, { email: NAITO, name: "内藤 頼郁亜" }],
  readSheet: async () => [], jpHolidays: {}, gapSql: (w) => `SELECT lower(g.caller) AS caller, NULL::float AS gap FROM mc_call_logs g WHERE ${w}` });
const jt = (s) => new Date(s + "+09:00");
// 12/1（火）：森さん 30コール（担当者3・アポ1）、趙さん 10コール（担当者1）
async function logs(caller, n, nPerson, nApo) {
  for (let i = 0; i < n; i++) await db.query(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) VALUES (1,$1,$2,$3,$4)`,
    [caller, i < nPerson ? "person" : "none", i < nApo ? "apo" : "no_answer", new Date(jt("2026-12-01T10:00:00").getTime() + i * 60e3)]);
}
await logs(MORI, 30, 3, 1); await logs(CHO, 10, 1, 0);

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${e.message.split("\n").join("\n    ")}`); } }
const d = "2026-12-01";
const reset = () => { sent.person.length = sent.targets.length = sent.watch.length = 0; };

await t("既定はオフ：18:30 を過ぎても送らない", async () => {
  reset(); assert.equal(G.GOAL_DEFAULT.eveningOn, false); assert.equal(G.GOAL_DEFAULT.eveningAt, 18 * 60 + 30);
  assert.equal(await G.checkEvening({ now: jt(`${d}T18:40:00`) }), false);
  assert.equal(sent.watch.length + sent.targets.length + sent.person.length, 0);
});
await t("オン：18:30 より前・21:00 以降は送らない／後なら1回だけ／本人には送らない", async () => {
  reset(); settings = { ...settings, mcGoal: { eveningOn: true } };
  assert.equal(await G.checkEvening({ now: jt(`${d}T18:20:00`) }), false);
  assert.equal(await G.checkEvening({ now: jt(`${d}T21:10:00`) }), false);
  assert.equal(sent.watch.length, 0);
  assert.equal(await G.checkEvening({ now: jt(`${d}T18:40:00`) }), true);
  assert.equal(await G.checkEvening({ now: jt(`${d}T18:50:00`) }), false, "2回呼んでも1回");
  assert.equal(sent.watch.length, 1, "通知先が空なら見張りの送り先へ1通"); assert.equal(sent.person.length, 0, "本人への1対1は送らない");
  assert.equal(settings.mcGoalEveningSent, d);
});
await t("通知先（to）を選んでいればチームの Chat へ1通", async () => {
  reset(); settings = { mcGoal: { eveningOn: true, to: ["7"] } };
  assert.equal(await G.checkEvening({ now: jt(`${d}T19:00:00`) }), true);
  assert.deepEqual(sent.targets.map((x) => x.ids), [["7"]]); assert.equal(sent.watch.length, 0);
});
await t("土日・休業日は送らない", async () => {
  reset(); settings = { mcGoal: { eveningOn: true }, closedDays: ["2026-12-03"] };
  assert.equal(await G.checkEvening({ now: jt("2026-12-05T18:40:00") }), false, "土曜");
  assert.equal(await G.checkEvening({ now: jt("2026-12-03T18:40:00") }), false, "休業日");
  assert.equal(sent.watch.length, 0);
});
await t("本文：休みの人は出ない・数字が実績（actualOf）と目標（planDay）に合う・合計つき", async () => {
  const b = await G.eveningBuild(d); const x = b.team;
  console.log(x.split("\n").map((l) => "      " + l).join("\n"));
  assert.doesNotMatch(x, /内藤/); assert.match(x, /出勤 2人/);
  const act = await G.actualOf(d, [MORI, CHO]);
  assert.deepEqual([act.get(MORI).calls, act.get(MORI).person, act.get(MORI).apo], [30, 3, 1]);
  const p = await G.planDay(d, { withActual: true }); const gm = p.rows.find((r) => r.email === MORI).goal, gc = p.rows.find((r) => r.email === CHO).goal;
  assert.ok(x.includes(`・森 康晴　コール 30/${gm.calls}（`) && x.includes(`接続 3/${gm.person}　アポ 1/${gm.apo}`), x);
  assert.ok(x.includes(`・趙 彩娟　コール 10/${gc.calls}（`) && x.includes(`接続 1/${gc.person}`), x);
  assert.ok(x.includes(`合計　コール 40/${gm.calls + gc.calls}（`) && x.includes("接続 4/"), x);
});
await t("重さ：30人分の夕方の本文づくり", async () => {
  const today = { day: d, shErr: "", rows: rowsOf(SCALE.users, (i) => ({ email: `u${i}@t`, name: `人${i}`, teamLabel: i % 2 ? "DOC" : "MOCHICA",
    goal: { hours: 5, calls: 85, person: 7, apo: 1.7, today: 100 }, actual: { calls: 40 + i, person: 3, apo: i % 3 } })) };
  const txt = await perf("夕方の本文（30人）", () => G.eveningText(today), { ms: 50, block: 50 });
  assert.equal(txt.split("\n").filter((l) => l.startsWith("・")).length, SCALE.users);
});
console.log(`\n${failed ? `${failed} 件 失敗` : "すべて通りました"}（通った ${n} 件）`);
process.exit(failed ? 1 : 0);
