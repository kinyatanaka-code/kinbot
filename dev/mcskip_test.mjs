// 飛ばした会社が、飛ばした本人の「かける」に二度と出ないか（2026-12-02 福井さん「飛ばした企業は今後出てこないように」）
//   ・本人が飛ばした会社は出ない／ほかの人が飛ばした会社は出る
//   ・飛ばしたあとに本人がかけて記録した会社は、また出る（約束を消さない・押し間違えの戻し方）。取り消した記録では戻らない
//   ・今日の分を選ぶとき（db.js mcSkippedKeys と同じ式）は、MOCHICALL の担当の人が飛ばした会社だけを外す
//   ・現場の量（リード3万件・架電5万件・飛ばした5千件）で、「かける」の条件を足しても重くならない
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcskip_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { perf, SCALE } from "./mcperf.mjs";
import { mcSkippedSql } from "../server/db.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
let PGlite;
try { ({ PGlite } = await import(pathToFileURL(createRequire(path.join(pgDir, "package.json")).resolve("@electric-sql/pglite")).href)); }
catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const db = await PGlite.create();
const q = (s, p) => db.query(s, p);

// 本番と同じ形の表（使う列だけ）と索引（mccall.js で作るもの）
await db.exec(`
  CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, dup_of INT, assigned_to TEXT, done BOOLEAN NOT NULL DEFAULT false, last_at TIMESTAMPTZ);
  CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE mc_call_skips (id SERIAL PRIMARY KEY, lead_id INT, list_id INT, caller TEXT, created_at TIMESTAMPTZ DEFAULT now());
  CREATE INDEX ix_mc_call_leads_srckey ON mc_call_leads(src_key);
  CREATE INDEX ix_mc_call_logs_lead ON mc_call_logs(lead_id, created_at DESC);
  CREATE INDEX ix_mc_call_skips_day ON mc_call_skips(created_at);
  CREATE INDEX ix_mc_call_skips_lead ON mc_call_skips(lead_id, caller);`);

const A = "a@example.com", B = "b@example.com";
// 1 本人が飛ばした／2 ほかの人が飛ばした／3 飛ばしたあとに本人がかけた／4 かけたあとに飛ばした／5 飛ばしたあとにかけたが取り消した／6 何もしていない
//   7 ほかの人が飛ばしたあとに、その人以外（本人）がかけた → 本人には出る
for (let i = 1; i <= 7; i++) await q(`INSERT INTO mc_call_leads (id, list_id, src, src_key, assigned_to) VALUES ($1, 1, 'bales', $2, $3)`, [i, `L|r${i}`, i === 2 ? B : A]);
const t = (min) => new Date(Date.now() - min * 60e3);
await q(`INSERT INTO mc_call_skips (lead_id, list_id, caller, created_at) VALUES (1,1,$1,$3),(2,1,$2,$3),(3,1,$1,$4),(4,1,$1,$3),(5,1,$1,$4),(7,1,$2,$4)`, [A, B, t(10), t(30)]);
await q(`INSERT INTO mc_call_logs (lead_id, caller, undone, created_at) VALUES (3,$1,false,$2),(4,$1,false,$3),(5,$1,true,$2),(7,$1,false,$2)`, [A, t(5), t(60)]);

const visibleTo = async (who) => (await q(`SELECT id FROM mc_call_leads WHERE NOT ${mcSkippedSql("mc_call_leads.id", "$1")} ORDER BY id`, [who])).rows.map((r) => r.id);
assert.deepEqual(await visibleTo(A), [2, 3, 6, 7], "A には、A が飛ばした会社（1・4・5）だけが出ない");
console.log("ok 本人が飛ばした会社は出ない・ほかの人が飛ばした会社は出る");
console.log("ok 飛ばしたあとに本人がかけた会社はまた出る・取り消した記録では戻らない");
assert.deepEqual(await visibleTo(B), [1, 3, 4, 5, 6], "B には、B が飛ばした会社（2・7）が出ない");
console.log("ok 人ごとに分かれている");

// 今日の分を選ぶとき（db.js mcSkippedKeys と同じ式）：担当の人が飛ばした会社の印を返す。重複でまとめたリードは、まとめ先で見る
await q(`INSERT INTO mc_call_leads (id, list_id, src, src_key, dup_of, assigned_to) VALUES (8, 1, 'bales', 'L|r8', 1, NULL)`);
const keysSql = `SELECT c.src_key FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id)
    WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) AND k.assigned_to IS NOT NULL AND ${mcSkippedSql("k.id", "k.assigned_to")}`;
const keys = (await q(keysSql, [["L|r1", "L|r2", "L|r3", "L|r4", "L|r5", "L|r6", "L|r7", "L|r8"]])).rows.map((r) => r.src_key).sort();
assert.deepEqual(keys, ["L|r1", "L|r2", "L|r4", "L|r5", "L|r8"], "担当の人が飛ばした会社だけ（2 は担当 B が飛ばした・7 は担当 A でなく B が飛ばしたので外さない）");
console.log("ok 今日の分を選ぶときは、担当の人が飛ばした会社だけを外す");

// 現場の量：リード3万件・架電5万件・飛ばした5千件（30人で分けた）。「かける」の候補300件を選ぶのと、今日の分の300件を調べるのを測る
await db.exec(`TRUNCATE mc_call_leads, mc_call_logs, mc_call_skips`);
const N = SCALE.leads, users = Array.from({ length: SCALE.users }, (_, i) => `u${i}@example.com`);
await q(`INSERT INTO mc_call_leads (id, list_id, src, src_key, assigned_to) SELECT i, 1 + i % 10, 'bales', 'L|r' || i, 'u' || (i % ${users.length}) || '@example.com' FROM generate_series(1, ${N}) i`);
await q(`INSERT INTO mc_call_logs (lead_id, caller, created_at) SELECT 1 + (i * 7) % ${N}, 'u' || (i % ${users.length}) || '@example.com', now() - (i || ' minutes')::interval FROM generate_series(1, ${SCALE.history}) i`);
await q(`INSERT INTO mc_call_skips (lead_id, list_id, caller, created_at) SELECT 1 + (i * 37) % ${N}, 1, 'u' || ((1 + (i * 37) % ${N}) % ${users.length}) || '@example.com', now() - (i || ' seconds')::interval FROM generate_series(1, 5000) i`);
await db.exec(`ANALYZE`);
const u0 = users[1];
const hid = +(await q(`SELECT count(*) FROM mc_call_leads WHERE assigned_to = $1 AND ${mcSkippedSql("mc_call_leads.id", "$1")}`, [u0])).rows[0].count;
assert.ok(hid > 0, "試験のデータに、本人が飛ばした会社がある");
// PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。止まった時間の上限は広げ、全体の時間で判定する
const queueSql = `SELECT id FROM mc_call_leads WHERE list_id = ANY($1::int[]) AND NOT done AND dup_of IS NULL AND (assigned_to IS NULL OR assigned_to = $2)
  AND NOT ${mcSkippedSql("mc_call_leads.id", "$2")} ORDER BY id LIMIT 300`;
const got = await perf(`「かける」の候補300件（リード${N}件・飛ばした5,000件）`, async () => (await q(queueSql, [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], u0])).rows, { ms: 300, block: 300 });
assert.equal(got.length, 300);
const skipped = new Set((await q(`SELECT lead_id FROM mc_call_skips WHERE caller = $1`, [u0])).rows.map((r) => r.lead_id));
const called = new Set((await q(`SELECT DISTINCT lead_id FROM mc_call_logs WHERE caller = $1`, [u0])).rows.map((r) => r.lead_id));
assert.ok(got.every((r) => !skipped.has(r.id) || called.has(r.id)), "候補に、本人が飛ばしてそのあとかけていない会社が混ざらない");
const allKeys = (await q(`SELECT src_key FROM mc_call_leads WHERE assigned_to = $1 ORDER BY id LIMIT 300`, [u0])).rows.map((r) => r.src_key);
await perf("今日の分の300件から飛ばした会社を探す", async () => (await q(keysSql, [allKeys])).rows, { ms: 300, block: 300 });
// 30人が同時に「かける」を開いたとき（PGlite は1本の流れなので人数分の足し算になる。本番では並んで動く）
await perf(`${users.length}人が同時に「かける」を開く`, () => Promise.all(users.map((u) => q(queueSql, [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], u]))), { ms: 3000, block: 3000, runs: 1 });
console.log(`ok 現場の量で重くない（本人が飛ばして外れた会社 ${hid}件）`);
await db.close();
