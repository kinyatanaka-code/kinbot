// 自分のリスト（server/mclistopen.js）の DB の試験（2026-12-18 福井さん「リストを見せる人の表が白紙。絞り込みと実際のデータを」）
//
// 何を確かめるか（本物の SQL を手元の使い捨ての DB で流す）：
//   A. SF から取り込んだ行（行の鍵＝SF のリード ID）に、別の取り込みから入った MOCHICALL のリードが SF のリード ID で結びつく
//      ・src_key（リストの鍵|行の鍵）でも結びつく・重複でまとめたリードより本物を出す・いちばん新しいメモ（取り消した記録は見ない）
//   B. 架電結果で絞る（mcBalesRows の mco）：結果の key・「-」（まだかけていない）・件数とページの行が合う。写し（facts）と元の表で同じ答え
//   C. 渡さなければ今までどおり（件数が変わらない）
//   D. 重さ：200件の記録を読む・3,000行から絞る
//
// 使い方：使い捨ての PostgreSQL（PGlite のソケットでよい）につないで走らせる。表を空にするので、本番には絶対につながないこと（localhost 以外は断る）。
//   DATABASE_URL=postgres://postgres@localhost:54406/postgres?sslmode=disable node dev/mclistopen_db_test.mjs
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const url = process.env.DATABASE_URL || "";
if (!/^postgres(ql)?:\/\/[^/]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) { console.error("DATABASE_URL に、手元（localhost）の使い捨ての PostgreSQL を指定してください。本番にはつながないでください"); process.exit(2); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const say = console.log; console.log = () => {}; console.warn = () => {};
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
const { dbCallsOf, shapeRow } = await import(pathToFileURL(path.join(ROOT, "server/mclistopen.js")).href);
const { perf } = await import(pathToFileURL(path.join(ROOT, "dev/mcperf.mjs")).href);
await db.initDb();
const pool = db.dbPool();
await db.mcBalesLists(); await db.ensureMcFlowRows(); await db.mcBalesFactsReady();
await pool.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, src TEXT, src_key TEXT, company TEXT, sf_lead_id TEXT, dup_of INT,
  last_outcome TEXT, last_at TIMESTAMPTZ, next_at TIMESTAMPTZ, attempts INT NOT NULL DEFAULT 0, done BOOLEAN NOT NULL DEFAULT false, assigned_to TEXT)`);
await pool.query(`CREATE TABLE IF NOT EXISTS mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, memo TEXT, outcome TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await pool.query(`TRUNCATE mochica_bales_rows`);
await pool.query(`TRUNCATE mochica_bales_lists, mochica_bales_uni, mochica_bales_uni_sig, mc_flow_rows, mc_flow_meta, mochica_bales_handoff, mc_call_leads, mc_call_logs`);
console.log = say;

// ---------- 作り物のデータ（会社名などはすべて作り物） ----------
//   sf:main … SF の主のリスト（行の鍵＝SF のリード ID・ステージや架電結果の項目は無い）。所有者は operatorName。3,000行のうち A さんが 1,000行
const N = 3000, LK = "sf:main";
const sfId = (g) => "00Q" + String(g).padStart(15, "0");
await pool.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, total, got, count, cols, view, run_at, done_at)
  VALUES ($1, 'SF リード', 'sf', 'done', $2, $2, $2, '[]', '[]', date_trunc('milliseconds', now()), now())`, [LK, N]);
await pool.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, raw, run_at)
  SELECT $1, $2 || lpad(g::text, 15, '0'), jsonb_build_object('companyName', '作り物会社' || g, 'companyTel1', '03-0000-' || g, 'targetName', '担当' || g,
    'operatorName', CASE WHEN g % 3 = 0 THEN 'A' ELSE 'B' END, 'status', '未対応', 'sfLeadId', $2 || lpad(g::text, 15, '0'), 'leadSources.0.name', 'CRM'), '{}'::jsonb,
    (SELECT run_at FROM mochica_bales_lists WHERE list_key = $1)
  FROM generate_series(1, $3) g`, [LK, "00Q", N]);
await db.mcBalesFactsReady?.();
//   MOCHICALL のリード：g が 3 の倍数（A さんの行）のうち、
//     g%9=0 → SF のリード ID で結びつく（別の CSV の取り込みから入った）・担当者不在
//     g%9=3 → src_key で結びつく・アポ獲得
//     g%9=6 → リードなし（まだかけていない）
await pool.query(`INSERT INTO mc_call_leads (src, src_key, company, sf_lead_id, last_outcome, last_at, next_at, attempts)
  SELECT 'bales', 'csv:other|' || g, '作り物会社' || g, '00Q' || lpad(g::text, 15, '0'), 'absent', now() - interval '1 day', now() + interval '1 day', 2
  FROM generate_series(9, $1, 9) g`, [N]);
await pool.query(`INSERT INTO mc_call_leads (src, src_key, company, sf_lead_id, last_outcome, last_at, attempts, done)
  SELECT 'bales', $1 || '|00Q' || lpad(g::text, 15, '0'), '作り物会社' || g, NULL, 'apo', now() - interval '2 day', 1, true
  FROM generate_series(3, $2, 9) g`, [LK, N]);
//   g=9 には、重複でまとめた古いリード（もっと新しくかけた）も付ける → 本物（dup_of が空）を出す
const real9 = (await pool.query(`SELECT id FROM mc_call_leads WHERE sf_lead_id = $1`, [sfId(9)])).rows[0].id;
await pool.query(`INSERT INTO mc_call_leads (src, src_key, sf_lead_id, dup_of, last_outcome, last_at, attempts) VALUES ('bales', 'csv:old|9', $1, $2, 'reject', now(), 5)`, [sfId(9), real9]);
await pool.query(`INSERT INTO mc_call_logs (lead_id, memo, created_at) VALUES ($1, '古いメモ', now() - interval '3 day'), ($1, '新しいメモ', now() - interval '1 day'), ($1, '取り消したメモ', now())`, [real9]);
await pool.query(`UPDATE mc_call_logs SET undone = true WHERE memo = '取り消したメモ'`);

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log("ok", name); };
const own = { col: "operatorName", val: "A" };

await t("A. SF のリード ID・src_key で結びつく・重複より本物・新しいメモ", async () => {
  const got = await db.mcBalesRows(LK, { ...own, limit: 9 });   // g=3,6,9,...,27
  const m = await dbCallsOf(got.rows);
  const at = (g) => m.get(`${LK}|${sfId(g)}`);
  assert.equal(at(9).last_outcome, "absent", "SF のリード ID で結びつく。dup_of のある reject（もっと新しい）ではなく本物");
  assert.equal(at(9).memo, "新しいメモ", "取り消した記録は見ない");
  assert.equal(at(3).last_outcome, "apo", "src_key で結びつく"); assert.equal(at(6), undefined, "リードが無い行は空");
  const s9 = shapeRow(got.rows.find((r) => r.__k === sfId(9)), Date.now(), at(9));
  assert.equal(s9.result, "担当者不在"); assert.equal(s9.tries, 2); assert.ok(s9.next && s9.lastAt); assert.equal(s9.sfStatus, "未対応");
  assert.equal(shapeRow(got.rows.find((r) => r.__k === sfId(3)), Date.now(), at(3)).next, "", "終わったリードの次の日時は出さない");
});

await t("B. 架電結果で絞る：件数とページの行が合う・写しと元の表で同じ", async () => {
  const cnt = async (mco, q = "") => { const r = await db.mcBalesRows(LK, { ...own, mco, q, limit: 5000 }); return [r.total, r.rows.length, r.rows]; };
  const [na] = await cnt("absent"); const [nap] = await cnt("apo"); const [nnone] = await cnt("-"); const [nboth, , rboth] = await cnt("absent|-");
  assert.equal(na, Math.floor(N / 9)); assert.equal(nap, Math.floor((N - 3) / 9) + 1); assert.equal(nnone, 1000 - na - nap);
  assert.equal(nboth, na + nnone); assert.ok(rboth.every((r) => Number(r.__k.slice(3)) % 9 !== 3), "アポの行は入らない");
  //   元の表を通る道（q を付けると写しを使わない）でも同じ数になる
  const [qa] = await cnt("absent", "作り物"); assert.equal(qa, na, "写し（facts）と元の表で同じ答え");
  const [none2] = await cnt("blocked"); assert.equal(none2, 0);
});

await t("C. 渡さなければ今までどおり", async () => {
  assert.equal((await db.mcBalesRows(LK, { ...own, limit: 1 })).total, 1000);
  assert.equal((await db.mcBalesRows(LK, { ...own, limit: 1, mco: "" })).total, 1000);
});

await t("D. 重さ", async () => {
  const page = (await db.mcBalesRows(LK, { ...own, limit: 200 })).rows;
  await perf("200件の MOCHICALL の記録を読む", () => dbCallsOf(page), { ms: 2000, block: 2000 });
  await perf("1,000件の担当から架電結果で絞る（件数＋1ページ）", () => db.mcBalesRows(LK, { ...own, mco: "absent|-", limit: 100 }), { ms: 3000, block: 3000 });
});

console.log(`\n${ok} 件すべて ok`);
process.exit(0);
