// 切り口タブの「担当接続率」「接続からのアポ率」（server/mccuts.js の apoRate().conn）の試験
//   （2026-12-01 福井さん「リスト管理全件で今コールからのアポ率を表示してる。同様にコールからの担当接続率と接続からのアポ率も数字を出して」）
//
// 何を確かめるか：
//   A. MOCHICALL で記録した前回の結果：担当者と話せた結果（アポ・お断り・営業フォロー・資料送付）だけが担当接続になる
//   B. Bales の架電結果（前回の結果が Bales のほうが新しいリード）：「担当者接触：〜」「担当者接触ニーズなし」「資料送付」が担当接続
//   C. 受付でも言われる結果（問い合わせ・アプローチ禁止・窓口一本化）と、受付・不在・コールのみ・使われていない番号は担当接続にしない
//   D. いつも アポ ≦ 担当接続 ≦ 架電（接続からのアポ率が 100% を超えない・接続率が 100% を超えない）
//   E. 重さ：リード3万件（現場の量）で、18の切り口ぶん値ごとに数えても重くない（担当接続を足す前と比べる）
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。サーバーは立てない。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mccuts_rates_test.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

for (const k of Object.keys(process.env)) if (/^DATABASE_URL$|KEY|TOKEN|SECRET/.test(k)) delete process.env[k];
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
if (!PGLITE_DIR) { console.error("MCCALL_TEST_PGLITE に PGlite の入ったフォルダを指定してください"); process.exit(1); }
const { PGlite } = await import(pathToFileURL(createRequire(path.join(PGLITE_DIR, "package.json")).resolve("@electric-sql/pglite")).href);
const { apoRate } = await import("../server/mccuts.js");

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); console.log("ok", name); } catch (e) { failed++; console.error("NG", name, "\n  ", e.message); } };

const db = new PGlite();
await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, last_at TIMESTAMPTZ, last_outcome TEXT, seg JSONB)`);
const A = apoRate();
// 1件ずつ：MOCHICALL の結果（key）か、Bales の結果（名前）を入れて、apo・called・conn を読む
const one = async ({ mc, ext }) => {
  await db.exec(`DELETE FROM mc_call_leads`);
  await db.query(`INSERT INTO mc_call_leads (last_at, last_outcome, seg) VALUES ($1, $2, $3)`,
    [mc ? "2026-12-01T10:00:00+09:00" : null, mc || null, JSON.stringify(ext ? { extResult: ext, extLast: "2026-11-01T10:00:00+09:00" } : {})]);
  const r = (await db.query(`SELECT (${A.apo}) AS apo, (${A.called}) AS called, (${A.conn}) AS conn FROM mc_call_leads c ${A.join}`)).rows[0];
  return { apo: !!r.apo, called: !!r.called, conn: !!r.conn };
};

await t("A. MOCHICALL の担当者と話せた結果は担当接続（アポは アポにも入る）", async () => {
  assert.deepEqual(await one({ mc: "apo" }), { apo: true, called: true, conn: true });
  for (const k of ["reject", "follow", "doc_send"]) assert.deepEqual(await one({ mc: k }), { apo: false, called: true, conn: true }, k);
});
await t("B. Bales の担当者接触・資料送付は担当接続", async () => {
  assert.deepEqual(await one({ ext: "担当者接触：アポ獲得" }), { apo: true, called: true, conn: true });
  for (const v of ["担当者接触：お断り", "担当者接触：営業フォロー", "担当者接触ニーズなし", "資料送付"]) assert.deepEqual(await one({ ext: v }), { apo: false, called: true, conn: true }, v);
});
await t("C. 受付・不在・つながらない・受付でも言われる結果は担当接続にしない", async () => {
  for (const k of ["no_answer", "busy", "voicemail", "invalid", "closed", "absent", "blocked", "callback_req", "inquiry", "ban", "single"])
    assert.deepEqual(await one({ mc: k }), { apo: false, called: true, conn: false }, k);
  for (const v of ["受付ブロック", "担当者不在", "コールのみ", "現在使われていない", "問い合わせ", "受付でお断り"])
    assert.deepEqual(await one({ ext: v }), { apo: false, called: true, conn: false }, v);
  assert.deepEqual(await one({}), { apo: false, called: false, conn: false }, "未架電");
});
await t("C2. MOCHICALL のほうが新しければ MOCHICALL の結果、Bales のほうが新しければ Bales の結果で数える", async () => {
  await db.exec(`DELETE FROM mc_call_leads`);
  await db.query(`INSERT INTO mc_call_leads (last_at, last_outcome, seg) VALUES ('2026-11-01T10:00:00+09:00', 'absent', $1), ('2026-12-01T10:00:00+09:00', 'follow', $2)`,
    [JSON.stringify({ extResult: "担当者接触：お断り", extLast: "2026-11-20T10:00:00+09:00" }), JSON.stringify({ extResult: "受付ブロック", extLast: "2026-11-20T10:00:00+09:00" })]);
  const r = (await db.query(`SELECT count(*) FILTER (WHERE ${A.conn})::int AS conn FROM mc_call_leads c ${A.join}`)).rows[0];
  assert.equal(r.conn, 2, "どちらも新しいほうが担当者と話せた結果");
});

// 現場の量のリード（結果をいろいろ混ぜる）
const MC = ["apo", "reject", "follow", "doc_send", "no_answer", "absent", "blocked", "invalid", "inquiry", null];
const EXT = ["担当者接触：アポ獲得", "担当者接触：お断り", "担当者不在", "受付ブロック", "コールのみ", "資料送付", "担当者接触ニーズなし", "問い合わせ", ""];
await db.exec(`DELETE FROM mc_call_leads`);
const rows = rowsOf(SCALE.leads, (i) => { const mc = MC[i % MC.length], ext = EXT[(i * 7) % EXT.length];
  return [mc ? new Date(Date.UTC(2026, 10, 1 + (i % 30))).toISOString() : null, mc,
    JSON.stringify({ extResult: ext, extLast: ext ? new Date(Date.UTC(2026, 10, 1 + (i * 7 % 30))).toISOString() : "", source: `S${i % 9}`, pref: `P${i % 47}`, hot: String(i % 3), k3: `K${i % 12}`, k4: `Q${i % 5}`, k5: `R${i % 20}` })]; });
await db.query(`INSERT INTO mc_call_leads (last_at, last_outcome, seg) SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::jsonb[])`,
  [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])]);

await t(`D. ${SCALE.leads}件で アポ ≦ 担当接続 ≦ 架電（値ごとにも）`, async () => {
  const r = (await db.query(`SELECT seg->>'source' AS v, count(*) FILTER (WHERE ${A.apo})::int AS apo, count(*) FILTER (WHERE ${A.called})::int AS called, count(*) FILTER (WHERE ${A.conn})::int AS conn
    FROM mc_call_leads c ${A.join} GROUP BY 1`)).rows;
  assert.ok(r.length > 1);
  for (const x of r) { assert.ok(x.apo <= x.conn, `${x.v}: アポ ${x.apo} > 担当接続 ${x.conn}`); assert.ok(x.conn <= x.called, `${x.v}: 担当接続 ${x.conn} > 架電 ${x.called}`); }
  const sum = (k) => r.reduce((a, x) => a + x[k], 0);
  assert.ok(sum("apo") < sum("conn") && sum("conn") < sum("called"), "全体では アポ ＜ 担当接続 ＜ 架電");
});

await t(`E. 重さ：リード ${SCALE.leads}件 × 18の切り口で値ごとに数える（担当接続を足しても、足す前より遅くしない）`, async () => {
  const keys = ["source", "pref", "hot", "k3", "k4", "k5"];
  const L = `(${(await import("../server/mccall.js")).SEG_DIMS.lastResult.sql})`;
  //   足す前＝前回の結果の式をアポ・架電の2か所に書いていた形
  const before = async () => { for (let i = 0; i < 18; i++) await db.query(`SELECT seg->>'${keys[i % keys.length]}' AS v, count(*) AS n, count(*) FILTER (WHERE ${L} ~ 'アポ獲得') AS apo, count(*) FILTER (WHERE ${L} <> '未架電') AS called
    FROM mc_call_leads c GROUP BY 1 ORDER BY 2 DESC LIMIT 120`); };
  const after = async () => { for (let i = 0; i < 18; i++) await db.query(`SELECT seg->>'${keys[i % keys.length]}' AS v, count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn
    FROM mc_call_leads c ${A.join} GROUP BY 1 ORDER BY 2 DESC LIMIT 120`); };
  // PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では止まらない）。全体の時間で判定する
  const t0 = performance.now(); await perf("足す前（式を2か所・18の切り口・3万件）", before, { ms: 8000, block: 8000 }); const b = performance.now() - t0;
  const t1 = performance.now(); await perf("足したあと（式は1行1回・担当接続つき・18の切り口・3万件）", after, { ms: 8000, block: 8000 }); const a = performance.now() - t1;
  assert.ok(a < b * 1.2, `足したあと ${a.toFixed(0)}ms が足す前 ${b.toFixed(0)}ms より 2割以上遅い`);
});

console.log(`\n${n - failed}/${n} 件 通りました`);
process.exit(failed ? 1 : 0);
