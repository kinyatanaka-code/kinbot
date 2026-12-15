// インサイドの「SF を埋めた件数」「断りから切り返した回数」の試験（2026-12-15 福井さん）
//   PGlite に MOCHICALL の記録と SF を埋めた記録を本番より多めに入れ、loadCallAna が人別に数えるか・重くないかを見る。
//   回し方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccallana_sffill_test.mjs
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, SCALE } from "./mcperf.mjs";
import { loadCallAna } from "../server/mccallana.js";

const base = process.env.MCCALL_TEST_PGLITE;
if (!base) { console.log("SKIP: MCCALL_TEST_PGLITE が無い"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(base, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
await db.exec(`CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, caller TEXT, phone TEXT, reach TEXT, outcome TEXT, reason TEXT, memo TEXT, hearing JSONB, apo_at TIMESTAMPTZ, rec JSONB, biz TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ);
  CREATE INDEX ON mc_call_logs(created_at);
  CREATE TABLE mc_sf_fills (id SERIAL PRIMARY KEY, log_id INT, lead_id INT, caller TEXT, field TEXT, kind TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  CREATE INDEX ON mc_sf_fills(log_id);`);
// 記録 5万件（30人・12月の15日間）。担当者と話せた記録の1/4に、切り返しの判定を付ける
const N = SCALE.history, people = SCALE.users;
await db.query(`INSERT INTO mc_call_logs (caller, phone, reach, outcome, memo, hearing, rec, biz, undone, created_at)
  SELECT 'u' || (i % ${people}) || '@x.jp', '03' || lpad(i::text, 8, '0'), CASE WHEN i % 5 = 0 THEN 'person' ELSE 'none' END, CASE WHEN i % 5 = 0 THEN 'reject' ELSE 'absent' END, '', '{}'::jsonb,
    CASE WHEN i % 20 = 0 THEN jsonb_build_object('sched', jsonb_build_object('asked', false, 'refused', true, 'rebut', i % 40 = 0)) ELSE '{}'::jsonb END,
    CASE WHEN i % 97 = 0 THEN 'kinbot' ELSE 'MOCHICA' END, i % 101 = 0, timestamptz '2026-12-01 00:00+09' + (i % 15) * interval '1 day' + (i % 600) * interval '1 minute'
  FROM generate_series(1, ${N}) i`);
// SF を埋めた記録：3万件（1記録に2項目ずつ・一部は取り消し）
await db.query(`INSERT INTO mc_sf_fills (log_id, lead_id, caller, field, kind, undone)
  SELECT (i / 2) + 1, (i / 2) % 9000, 'x', 'f' || (i % 2), 'new', i % 53 = 0 FROM generate_series(0, ${SCALE.leads - 1}) i`);

const deps = { db, roster: [], members: new Set(), callerPerson: async (e) => "人" + e.split("@")[0], sfOwner: async () => { throw new Error("SF なし"); }, sfQueryAll: async () => [] };
let D;
// PGlite は同じ Node の中で動くので DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。止まった時間は広げ、全体の時間で見る
await perf(`インサイドの数（記録 ${N}件・SF を埋めた ${SCALE.leads}件・${people}人）`, async () => { D = await loadCallAna(deps, { from: "2026-12-01", to: "2026-12-15" }); }, { ms: 5000, block: 5000, runs: 1 });

// 期待値を SQL で別に数える
const exp = (await db.query(`SELECT lower(g.caller) AS c, count(f.id)::int AS n, count(DISTINCT f.lead_id)::int AS l FROM mc_sf_fills f JOIN mc_call_logs g ON g.id=f.log_id
  WHERE NOT f.undone AND NOT g.undone AND g.biz='MOCHICA' GROUP BY 1`)).rows;
let bad = 0;
const ok = (c, m) => { if (!c) { bad++; console.log("NG", m); } else console.log("OK", m); };
ok(D.sources["SF を埋めた記録"]?.status === "ok", "SF を埋めた記録を読めた：" + D.sources["SF を埋めた記録"]?.note);
const e0 = exp.find((r) => r.c === "u1@x.jp"), p0 = D.byPerson["人u1"];
ok(p0 && p0.sfFill === e0.n && p0.sfLeads === e0.l, `人ごとの SF を埋めた件数・会社（${p0?.sfFill}/${e0.n}・${p0?.sfLeads}/${e0.l}）`);
ok(D.total.sfFill === exp.reduce((s, r) => s + r.n, 0), `合計（${D.total.sfFill}）`);
const reb = (await db.query(`SELECT count(*) FILTER (WHERE (rec->'sched'->>'rebut')::boolean)::int AS r, count(*) FILTER (WHERE rec ? 'sched')::int AS j FROM mc_call_logs WHERE NOT undone AND biz='MOCHICA'`)).rows[0];
ok(D.total.rRebut === reb.r && D.total.rRefCall === reb.j && D.total.rRebJudged === reb.j, `切り返し ${D.total.rRebut}/${reb.r}・断られた ${D.total.rRefCall}/${reb.j}`);
process.exit(bad ? 1 : 0);
