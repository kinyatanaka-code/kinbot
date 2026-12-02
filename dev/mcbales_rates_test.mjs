// リスト管理「段で見る」の3つの率（コール→アポ・コール→接続・接続→アポ）の試験
//   （2026-12-02 福井さん「コールからのアポ率・コールからの接続率・接続からのアポ率を、すべての段からのリスト管理画面で表示」）
//
// 何を確かめるか：
//   A. 担当接続の決まりが切り口タブ（server/mccuts.js の apoRate().conn）と同じ：同じ架電結果を、段（server/db.js）と切り口で同じに分ける
//   B. 生リードのカードどうしで数え方がそろう：主のリスト（mcBalesStages の total_）と取り込みごと（mcBalesTiers の per）が同じ数
//   C. どの段でも アポ ≦ 担当接続 ≦ 架電（接続率・接続からのアポ率が 100% を超えない）：統合リード・架けるリスト・温度・ステージ・取り込みごと・出どころ
//   D. 写し（mochica_bales_facts）と元の表で同じ答え（担当接続の式の中のアポの判定が、写しの列 f_apo に置きかわっても変わらない）
//   E. 重さ：リード3万件（現場の量）で5段・主のリスト・出どころを数えても重くない（Node を止めない・全体の時間も上限の中）
//
// 本番に何も届かないように：手元（localhost）の使い捨てのデータベースだけにつなぐ。中の表を空にして作り物のデータを入れる。
// 使い方：DATABASE_URL=postgres://postgres@localhost:<ポート>/postgres node dev/mcbales_rates_test.mjs
//   （PGlite を localhost に立てるときは、pglite-socket の PGLiteSocketServer を別のプロセスで立ててからつなぐ）
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { perf, SCALE } from "./mcperf.mjs";

const url = process.env.DATABASE_URL || "";
if (!/^postgres(ql)?:\/\/[^/]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) { console.error("DATABASE_URL に、手元（localhost）の使い捨ての PostgreSQL を指定してください。本番にはつなぎません。"); process.exit(2); }
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET/.test(k)) delete process.env[k];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const say = console.log; console.log = () => {}; console.warn = () => {}; console.error = () => {};
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
const { apoRate } = await import(pathToFileURL(path.join(ROOT, "server/mccuts.js")).href);
await db.initDb();
const pool = db.dbPool();
await db.mcBalesLists(); await db.ensureMcFlowRows(); await db.mcBalesFactsReady();
await pool.query(`TRUNCATE mochica_bales_rows`);
await pool.query(`TRUNCATE mochica_bales_lists, mochica_bales_uni, mochica_bales_uni_sig, mc_flow_rows, mc_flow_meta, mochica_bales_handoff`);

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); say("ok", name); } catch (e) { failed++; say("NG", name, "\n  ", e.message); } };

// 担当者と話せた結果（true）・話せていない結果（false）・未架電（null）。Bales の架電結果の書き方で
const RESULTS = [["担当者接触：アポ獲得", true], ["担当者接触：お断り", true], ["担当者接触：営業フォロー", true], ["担当者接触ニーズなし", true], ["資料送付", true],
  ["受付ブロック", false], ["担当者不在", false], ["コールのみ", false], ["現在使われていない", false], ["問い合わせ", false], ["受付でお断り", false],
  ["アプローチ禁止", false], ["窓口一本化", false], ["", null]];
const cols = JSON.stringify(["companyName", "companyTel1", "operatorName", "lastLeadStageName", "callResult", "numberOfEmployees"].map((key) => ({ key, n: 1 })));
const addList = async (key, name, rows, hoursAgo) => {
  await pool.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, total, got, count, cols, run_at, done_at) VALUES ($1,$2,'bales','done',$3,$3,$3,$4, date_trunc('milliseconds', now() - ($5 || ' hours')::interval), now())`,
    [key, name, rows, cols, String(hoursAgo)]);
};
// g 行目：架電結果は RESULTS を順に回す。従業員数 80 は対象外、97 行に1つはアプローチ禁止、31 行に1つは同じ取り込みの中の重複（どれも率から省く）
const addRows = (key, count, { plain = false } = {}) => pool.query(`
  INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, ng, dup_of)
  SELECT $1, 'r' || g, jsonb_build_object(
      'companyName', CASE WHEN g % 9 = 0 THEN '株式会社サンプル' || (g / 9 % 2000) ELSE 'テスト商事' || $1 || g END,
      'companyTel1', '03' || lpad(((g * 7919) % 100000000)::text, 8, '0'),
      'operatorName', (ARRAY['山田太郎','佐藤花子','鈴木一郎',''])[1 + g % 4],
      'lastLeadStageName', (ARRAY['新規','担当者未接触','コネクト情報獲得','ジャッジ','リサイクル','アーカイブ'])[1 + g % 6],
      'callResult', ($3::text[])[1 + g % array_length($3::text[], 1)],
      'numberOfEmployees', CASE WHEN $4 THEN '300' ELSE (ARRAY['300','80','1000人以上','不明'])[1 + (g / 3) % 4] END,
      'leadSources.0.name', (ARRAY['展示会','ウェビナー','資料請求'])[1 + g % 3]),
    l.run_at, (g % 4)::smallint, CASE WHEN NOT $4 AND g % 97 = 0 THEN true END, CASE WHEN NOT $4 AND g % 31 = 0 THEN 'r' || (g - 1) END
  FROM generate_series(1, $2::int) g, mochica_bales_lists l WHERE l.list_key = $1`, [key, count, RESULTS.map(([v]) => v), plain]);

// ---------- A. 決まりが切り口タブと同じ ----------
await addList("bales:one", "結果1つずつ", RESULTS.length, 9);
await addRows("bales:one", RESULTS.length, { plain: true });
await t("A. 担当接続は 担当者接触・お断り・営業フォロー・ニーズなし・資料送付・アポ。受付・不在・受付でも言われる結果は数えない（切り口タブと同じ分け方）", async () => {
  const A = apoRate();
  for (const [v, want] of RESULTS) {
    if (want == null) continue;
    const r = (await pool.query(`SELECT (${A.conn.split("ar.lr").join("$1::text")}) AS c`, [v])).rows[0];
    assert.equal(!!r.c, want, `切り口タブで「${v}」の担当接続が ${want} でない`);
  }
  const s = await db.mcBalesStages("bales:one");
  const want = RESULTS.filter(([, w]) => w).length, called = RESULTS.filter(([v]) => v).length;
  assert.equal(s.total_conn, want, `担当接続 ${s.total_conn} 件（${want} 件のはず）`);
  assert.equal(s.total_apo, 1); assert.equal(s.total_called, called);
});

// ---------- 現場の量（3万件）を入れる ----------
const BIG = [["bales:main", "すべてのリード", Math.round(SCALE.leads * 0.6), 3], ["bales:b2", "展示会リスト", Math.round(SCALE.leads * 0.25), 2], ["bales:b3", "SF リード", Math.round(SCALE.leads * 0.15), 1]];
for (const [key, name, count, h] of BIG) { await addList(key, name, count, h); await addRows(key, count); }
await pool.query(`INSERT INTO mc_flow_rows (list_key, row_key, st, icp, band, uni) SELECT list_key, row_key, (ARRAY[1,4,4,5,6])[1 + (hashtext(row_key) & 2147483647) % 5], 50, 'B', true FROM mochica_bales_rows`);
await pool.query(`INSERT INTO mc_flow_meta (id, made_at, n, ms, v) VALUES (1, now(), 1, 1, 99)`);
await pool.query(`ANALYZE`);
const T = await db.mcBalesTiers();   // 1回目は統合リードを作るので、測るのは2回目から

const le = (x, where) => { assert.ok(x.apo <= x.conn, `${where}：アポ ${x.apo} ＞ 担当接続 ${x.conn}`); assert.ok(x.conn <= x.called, `${where}：担当接続 ${x.conn} ＞ 架電 ${x.called}`); };
const KEYS = ["h_hot", "h_warm", "h_cold", "s_nurture", "s_recycle", "s_archive", "s_other"];

await t("B. 主のリストのカード（/stages の total_）と取り込みごと（5段の per）が同じ数", async () => {
  for (const [key] of [["bales:one"], ...BIG]) {
    const s = await db.mcBalesStages(key), p = T.per.find((x) => x.list_key === key);
    assert.ok(p, `${key} が取り込みごとに無い`);
    assert.deepEqual({ apo: p.apo, called: p.called, conn: p.conn }, { apo: s.total_apo, called: s.total_called, conn: s.total_conn }, key);
  }
});

await t(`C. ${SCALE.leads}件で、どの段も アポ ≦ 担当接続 ≦ 架電（接続率・接続からのアポ率が 100% を超えない）`, async () => {
  le({ apo: T.apo, called: T.called, conn: T.conn }, "統合リード");
  assert.ok(T.mql && T.mql.total > 0, "架けるリストが数えられていない");
  le(T.mql, "架けるリスト");
  for (const k of KEYS) {
    le({ apo: T[`${k}_apo`], called: T[`${k}_called`], conn: T[`${k}_conn`] }, `統合リード ${k}`);
    le({ apo: T.mql[`${k}_apo`], called: T.mql[`${k}_called`], conn: T.mql[`${k}_conn`] }, `架けるリスト ${k}`);
  }
  //   温度・ステージを足すと、統合リード全体の担当接続と同じ数になる（分けた数の合計がそろう）
  assert.equal(["h_hot", "h_warm", "h_cold"].reduce((a, k) => a + T[`${k}_conn`], 0), T.conn, "温度の担当接続の合計");
  assert.equal(["s_nurture", "s_recycle", "s_archive", "s_other"].reduce((a, k) => a + T[`${k}_conn`], 0), T.conn, "ステージの担当接続の合計");
  for (const p of T.per) le(p, `取り込み ${p.list_key}`);
  const src = await db.mcBalesSources("bales:main");
  assert.ok(src.length > 1);
  for (const x of src) le(x, `出どころ ${x.v}`);
  assert.ok(T.conn > T.apo && T.conn < T.called, "全体では アポ ＜ 担当接続 ＜ 架電");
});

await t("D. 写しと元の表で、担当接続の数が同じ", async () => {
  const pick = (x) => ({ conn: x.conn, mql: x.mql.conn, ...Object.fromEntries(KEYS.map((k) => [k, x[`${k}_conn`]])), per: x.per.map((p) => p.conn) });
  db.mcBalesFactsUse(false); const raw = await db.mcBalesTiers(); const rawS = await db.mcBalesStages("bales:main");
  db.mcBalesFactsUse(true); const fx = await db.mcBalesTiers(); const fxS = await db.mcBalesStages("bales:main");
  db.mcBalesFactsUse(null);
  assert.deepEqual(pick(fx), pick(raw));
  assert.equal(fxS.total_conn, rawS.total_conn);
});

await t("D2. DOC の生リードのカード：リストごとにアポ・架電・担当接続を数え、控えを使う2回目も新しい率になる", async () => {
  //   MOCHICALL のリードの表は、試験に要る列だけで作る（本物は server/mccall.js の ensure が作る）
  await pool.query(`CREATE TABLE IF NOT EXISTS mc_call_lists (id SERIAL PRIMARY KEY, name TEXT NOT NULL, biz TEXT NOT NULL DEFAULT 'MOCHICA', closed BOOLEAN NOT NULL DEFAULT false)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, biz TEXT NOT NULL DEFAULT 'MOCHICA', src TEXT NOT NULL, src_key TEXT, company TEXT, phone TEXT,
    last_at TIMESTAMPTZ, last_outcome TEXT, seg JSONB, dup_of INT, created_at TIMESTAMPTZ DEFAULT now())`);
  await pool.query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS seg JSONB`); await pool.query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS dup_of INT`);
  const lid = (await pool.query(`INSERT INTO mc_call_lists (name) VALUES ('DOC から') RETURNING id`)).rows[0].id;
  //   apo（アポ）・reject（お断り＝話せた）・absent（不在）・未架電 を1件ずつ
  await pool.query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, last_at, last_outcome, seg) VALUES
    ($1,'doc','d1','ドク商事1','0311111111', now(), 'apo', '{}'), ($1,'doc','d2','ドク商事2','0311111112', now(), 'reject', '{}'),
    ($1,'doc','d3','ドク商事3','0311111113', now(), 'absent', '{}'), ($1,'doc','d4','ドク商事4','0311111114', NULL, NULL, '{}')`, [lid]);
  const { docTier } = await import(pathToFileURL(path.join(ROOT, "server/mccuts.js")).href);
  const d = await docTier("t1"); const l = d.lists.find((x) => x.id === lid);
  assert.deepEqual({ n: l.n, apo: l.apo, called: l.called, conn: l.conn }, { n: 4, apo: 1, called: 3, conn: 2 });
  await pool.query(`UPDATE mc_call_leads SET last_at = now(), last_outcome = 'follow' WHERE src_key = 'd3'`);   // 件数は同じ（控えの鍵は変わらない）
  const l2 = (await docTier("t1")).lists.find((x) => x.id === lid);
  assert.equal(l2.conn, 3, "かけたあとも、控えの古い率のまま");
});

await t(`E. 重さ：リード ${SCALE.leads}件で5段・主のリスト・出どころを数えても Node を止めない`, async () => {
  //   DB は別のプロセス（手元の PGlite）なので、ここで測る「止まった時間」は kinbot の Node だけの分。全体の時間は PGlite が本番より遅いので広めに取る
  //   （5段の答えは server/mcbalescache.js が控えるので、開いた人数ぶん数え直すことはない）
  console.log = say;   // perf の結果（何件で何ms）を出す
  await perf(`5段（統合リード・架けるリスト・温度・ステージ・取り込みごと）${SCALE.leads}件`, () => db.mcBalesTiers(), { ms: 20000 });
  await perf(`主のリストのカード（/stages）${BIG[0][2]}件`, () => db.mcBalesStages("bales:main"), { ms: 8000 });
  await perf(`SFリードソース（/sources）${BIG[0][2]}件`, () => db.mcBalesSources("bales:main"), { ms: 8000 });
});

say(`\n${n - failed}/${n} 件 通りました`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
