// 過去の架電メモからのまとめての更新（server/mcmemofacts.js の backfillMemoFacts・undoMemoFactsRun）を DB で試す。
//   MCCALL_TEST_PGLITE=<@electric-sql/pglite を入れたフォルダ> node dev/mcmemofacts_db_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { backfillMemoFacts, undoMemoFactsRun, listMemoFacts } from "../server/mcmemofacts.js";
import { perf, SCALE } from "./mcperf.mjs";

const base = process.env.MCCALL_TEST_PGLITE; if (!base) { console.log("MCCALL_TEST_PGLITE が無いので飛ばします"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(base, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const P = () => ({ query: async (sql, params) => { const r = await db.query(sql, (params || []).map((v) => (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : v))); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } });
const PAINS = [["母集団形成", "母集団|応募が(少|来)|集まらな"], ["内定辞退", "内定.{0,4}辞退|辞退"]];
const CHOICES = { pains: ["母集団形成", "内定辞退", "その他", "特に困っていない"], who: ["新卒", "中途"] };

await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, hearing JSONB);
  CREATE TABLE mc_call_logs (id BIGSERIAL PRIMARY KEY, lead_id INT, created_at TIMESTAMPTZ, caller TEXT, memo TEXT, undone BOOLEAN NOT NULL DEFAULT false);`);
// 1：空の会社に古いメモ→新しいメモ（新しいほうが残る）
// 2：12/20 に手で入れた検討時期のある会社に、12/10 の古いメモ（上書きしない）と 12/21 の新しいメモ（上書き）
// 3：取り消した記録のメモは読まない
await db.query(`INSERT INTO mc_call_leads (id, hearing) VALUES (1, NULL), (2, '{"when":"4月","at":"2026-12-20T00:00:00Z","by":"hand@x"}'), (3, NULL)`);
await db.query(`INSERT INTO mc_call_logs (lead_id, created_at, caller, memo, undone) VALUES
  (1, '2026-11-01T01:00:00Z', 'a@x', '3月から検討。5名採用予定', false),
  (1, '2026-12-01T01:00:00Z', 'b@x', '6月から検討に変わった', false),
  (2, '2026-12-10T01:00:00Z', 'a@x', '5月から検討。母集団形成に困っている', false),
  (2, '2026-12-21T01:00:00Z', 'b@x', '7月から検討', false),
  (3, '2026-12-21T01:00:00Z', 'b@x', '8月から検討', true)`);

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log("ok", name); };
const H = async (id) => (await db.query(`SELECT hearing FROM mc_call_leads WHERE id=$1`, [id])).rows[0].hearing;

await t("下見（dry）は書かない", async () => {
  const r = await backfillMemoFacts(P, { dry: true, run: "dry", pains: PAINS, choices: CHOICES });
  assert.equal(r.leadsChanged, 2); assert.equal(await H(1), null);
});
await t("実行：新しいメモが残る・手で入れたあとの古いメモでは上書きしない・空欄は埋める・取り消した記録は読まない", async () => {
  const r = await backfillMemoFacts(P, { dry: false, run: "r1", pains: PAINS, choices: CHOICES });
  const h1 = await H(1), h2 = await H(2);
  assert.equal(h1.when, "6月"); assert.equal(h1.target, 5); assert.equal(h1.by, "b@x");
  assert.equal(h2.when, "7月");                                   // 12/21 のメモは 12/20 の手入力より新しい
  assert.equal(h2.need, "困りごと：母集団形成");                   // 空欄だったので 12/10 のメモでも埋める
  assert.equal(h2.at, "2026-12-21T01:00:00.000Z");
  assert.equal(await H(3), null);
  assert.equal(r.leadsChanged, 2);
  const log = (await db.query(`SELECT lead_id, k, old_v, new_v FROM mc_memo_facts_log WHERE run='r1' ORDER BY lead_id, k`)).rows;
  assert.deepEqual(log.map((x) => [x.lead_id, x.k, x.old_v, x.new_v]), [[1, "target", "", "5"], [1, "when", "", "6月"], [2, "need", "", "困りごと：母集団形成"], [2, "when", "4月", "7月"]]);
});
await t("2回目は何も変えない（同じ回を重ねても安全）", async () => {
  const r = await backfillMemoFacts(P, { dry: false, run: "r2", pains: PAINS, choices: CHOICES });
  assert.equal(r.changes, 0);
});
await t("項目だけ戻す（k）：その項目だけが前の値に戻り、ほかの項目と一覧は残る", async () => {
  const r = await undoMemoFactsRun(P, "r1", { k: "need" });
  assert.equal(r.back, 1); assert.equal((await H(2)).need, undefined); assert.equal((await H(2)).when, "7月");
  const rows = await listMemoFacts(P, { run: "r1" });
  assert.equal(rows.length, 4); assert.equal(rows.filter((x) => x.undone).length, 1);
  await db.query(`UPDATE mc_call_leads SET hearing = hearing || '{"need":"困りごと：母集団形成"}'::jsonb WHERE id=2`);   // 次の試験のため元に
  await db.query(`UPDATE mc_memo_facts_log SET undone=false WHERE run='r1'`);
});
await t("戻す：その回の値のままの欄だけ前の値へ（あとで人が直した欄は触らない）", async () => {
  await db.query(`UPDATE mc_call_leads SET hearing = hearing || '{"target":8}'::jsonb WHERE id=1`);   // 人が 5→8 に直した
  const r = await undoMemoFactsRun(P, "r1");
  assert.equal(r.kept, 1); assert.equal(r.back, 3);
  const h1 = await H(1), h2 = await H(2);
  assert.equal(h1.when, undefined); assert.equal(h1.target, 8);
  assert.equal(h2.when, "4月"); assert.equal(h2.need, undefined);
});

// 重さ：本番の量（履歴5万件・3万社）で一括更新が何秒か・1回にサーバーを止める長さ
await db.exec(`TRUNCATE mc_call_leads; TRUNCATE mc_call_logs; TRUNCATE mc_memo_facts_log;`);
const L = Math.round(SCALE.leads / 3), G = Math.round(SCALE.history / 3);   // PGlite は同じ Node で動き DB の時間も入るので、3分の1の量で測る
await db.query(`INSERT INTO mc_call_leads (id, hearing) SELECT g, NULL FROM generate_series(1, ${L}) g`);
await db.query(`INSERT INTO mc_call_logs (lead_id, created_at, caller, memo) SELECT (g % ${L}) + 1, now() - (g || ' minutes')::interval, 'a@x',
  (ARRAY['担当者不在のため再架電','6月から検討。27卒は5名採用予定','受付ブロック','母集団形成に困っている。LINEは使っていない'])[(g % 4) + 1] FROM generate_series(1, ${G}) g`);
await perf(`一括更新（${L}社・メモ${G}件）`, async () => { await db.exec(`UPDATE mc_call_leads SET hearing=NULL`); await backfillMemoFacts(P, { dry: true, run: "dry", pains: PAINS, choices: CHOICES }); }, { ms: 30000, block: 200, runs: 1 });
console.log(`\n${n} 件の試験に通りました`);
