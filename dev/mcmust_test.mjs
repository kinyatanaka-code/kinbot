// 必須の証拠（新卒媒体の掲載・従業員100名以上・直近30日のお断り。server/mcmust.js）の試験（2026-12-11 福井さん）
//   ① 決まりだけ（DB なし）：mustJudge・empRead
//   ② DB（PGlite）：mustCheck が BALES の行・MOCHICALL のリード・夜の調べ・マイナビ・架電記録から証拠を読み、外す・残すを正しく決めるか
//   ③ 重さ：現場の量（リード3万件）を一度に確かめて、サーバーを止めないか（dev/mcperf.mjs）
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcmust_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mustJudge, empRead, mustCheck, mustOn, mustOnReset, mustMemoClear, evText, MUST_WHY } from "../server/mcmust.js";
import { perf, SCALE } from "./mcperf.mjs";

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log("ok", name); };
const DAY = 86400e3, NOW = Date.parse("2026-12-11T10:00:00+09:00");
const ALL = { rej30: true, evGrad: true, evEmp: true };

// ---- ① 決まりだけ ----
await t("1a 従業員数の読み方（幅は下の数・上だけ分かる書き方・分からない）", () => {
  assert.deepEqual(empRead("100〜299人"), { lo: 100 });
  assert.deepEqual(empRead("1,200名"), { lo: 1200 });
  assert.deepEqual(empRead("～99人"), { hi: 99 });
  assert.deepEqual(empRead("50人未満"), { hi: 50 });   // 上だけ分かる書き方（2026-12-14 から empParse と同じ読み方）
  assert.equal(empRead("不明"), null); assert.equal(empRead("-"), null); assert.equal(empRead(""), null); assert.equal(empRead(null), null);
});
await t("1a2 読み違いを証拠にしない（2026-12-14 重永さんの「従業員不足」8件）", () => {
  assert.deepEqual(empRead("2020年設立・従業員50名"), { lo: 50 });   // 前は頭の 2020 を人数にしていた
  assert.equal(empRead("5020244"), null);                           // 数がつながった値（50名（2024年4月現在））は人数ではない
  assert.equal(empRead("1985"), null);                              // 単位の無い年に見える数は分からない
  assert.equal(empRead("3,000円"), null);
  assert.deepEqual(empRead("約30名"), { lo: 30 });
  const g = { st: "有", media: [{ name: "マイナビ" }] };
  assert.equal(mustJudge({ ng: g, emp_b: "2020年設立・従業員50名" }, ALL, NOW).ok, false);
  assert.equal(mustJudge({ ng: g, emp_s: 5020244 }, ALL, NOW).ok, false);
});
await t("1a3 出どころが食い違えば小さい方で外す（行は300名・夜の調べは45名）", () => {
  const g = { st: "有", media: [{ name: "マイナビ" }] };
  const v = mustJudge({ ng: g, emp_b: "300", emp_s: 45, emp_src: "SF" }, ALL, NOW);
  assert.equal(v.ok, false); assert.equal(v.ev.emp.n, 45); assert.deepEqual(v.flags, ["evEmp"]);
  assert.equal(mustJudge({ ng: g, emp_b: "～99人", emp_r: "150名" }, ALL, NOW).ok, false);
  assert.equal(mustJudge({ ng: g, emp_b: "～300人", emp_r: "150名" }, ALL, NOW).ok, true);   // 上だけ300は小さいとは言えない
  assert.equal(mustJudge({ ng: g, emp_b: "", emp_s: 120, emp_r: "100〜299人" }, ALL, NOW).ok, true);
});
await t("1b 証拠がそろった会社は通る（媒体の URL・従業員数の出どころ）", () => {
  const v = mustJudge({ ng: { st: "有", media: [{ id: "mynavi", name: "マイナビ2027", url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html" }] }, emp_b: "120", lsrc: "bales" }, ALL, NOW);
  assert.equal(v.ok, true); assert.deepEqual(v.flags, []);
  assert.equal(v.ev.grad.media[0].url, "https://job.mynavi.jp/27/pc/search/corp1/outline.html");
  assert.equal(v.ev.emp.src, "BALES の従業員数"); assert.equal(v.ev.emp.n, 120);
  const s = evText(v.ev); assert.match(s.grad, /マイナビ2027 https:/); assert.match(s.rej, /断りなし/);
});
await t("1c 分からない会社は外す（証拠が無い＝必須を満たさない）", () => {
  const v = mustJudge({}, ALL, NOW);
  assert.equal(v.ok, false); assert.deepEqual(v.flags, ["evGrad", "evEmp"]); assert.equal(v.why, MUST_WHY.evGrad);
});
await t("1d 従業員数は行の値→夜の調べ→企業調査の順。行に99人とあれば、夜の調べが300人でも外す", () => {
  const g = { st: "有", media: [{ name: "リクナビ" }] };
  assert.equal(mustJudge({ ng: g, emp_b: "99", emp_s: 300, emp_src: "gBizINFO（国の法人情報）" }, ALL, NOW).ok, false);
  const v = mustJudge({ ng: g, emp_b: "", emp_s: 300, emp_src: "gBizINFO（国の法人情報）", emp_url: "https://info.gbiz.go.jp/x" }, ALL, NOW);
  assert.equal(v.ok, true); assert.equal(v.ev.emp.src, "夜の調べ（gBizINFO（国の法人情報））"); assert.equal(v.ev.emp.url, "https://info.gbiz.go.jp/x");
  const r = mustJudge({ ng: g, emp_r: "100〜300名", emp_rby: "公式サイト" }, ALL, NOW);
  assert.equal(r.ok, true); assert.equal(r.ev.emp.src, "企業調査（公式サイト）");
  assert.equal(mustJudge({ ng: g, emp_r: "～99人" }, ALL, NOW).ok, false);
});
await t("1e マイナビの調べで掲載ありも新卒媒体の証拠にする。同名の別会社かも・長期インターンだけ（st が有でない）は証拠にしない", () => {
  assert.equal(mustJudge({ mn_st: "listed", mn_url: "https://job.mynavi.jp/a", emp_b: "200" }, ALL, NOW).ok, true);
  assert.equal(mustJudge({ ng: { st: "無", note: "長期インターンだけ" }, emp_b: "200" }, ALL, NOW).ok, false);
  assert.equal(mustJudge({ mn_st: "notfound", emp_b: "200" }, ALL, NOW).ok, false);
});
await t("1f 直近30日の断り（MOCHICALL の担当者・受付、BALES の最終架電結果）は外す。31日前は外さない", () => {
  const base = { ng: { st: "有", media: [] }, emp_b: "150" };
  const a = mustJudge({ ...base, rej_at: new Date(NOW - 10 * DAY), rej_kind: "reject", rej_by: "a@x" }, ALL, NOW);
  assert.deepEqual(a.flags, ["rej30"]); assert.match(a.ev.rej.how, /担当者のお断り/);
  assert.match(mustJudge({ ...base, rej_at: new Date(NOW - 3 * DAY), rej_kind: "blocked" }, ALL, NOW).ev.rej.how, /受付/);
  assert.deepEqual(mustJudge({ ...base, cr: "お断り（担当者）", lc: new Date(NOW - 29 * DAY).toISOString() }, ALL, NOW).flags, ["rej30"]);
  assert.equal(mustJudge({ ...base, cr: "お断り", lc: new Date(NOW - 31 * DAY).toISOString() }, ALL, NOW).ok, true);
});
await t("1g オフにした条件では外さない（設定のオン・オフ）", () => {
  assert.equal(mustJudge({}, { rej30: true, evGrad: false, evEmp: false }, NOW).ok, true);
  assert.deepEqual(mustJudge({}, { rej30: true, evGrad: true, evEmp: false }, NOW).flags, ["evGrad"]);
});
await t("1h 今日かけた・人が決めた掛け直しの会社は keep（持ちから抜かない印）", () => {
  assert.equal(mustJudge({ today: true }, ALL, NOW).keep, true);
  assert.equal(mustJudge({ promise: true }, ALL, NOW).keep, true);
  assert.equal(mustJudge({}, ALL, NOW).keep, false);
});

// ---- ② DB ----
const pgDir = process.env.MCCALL_TEST_PGLITE || "";
if (!pgDir) { console.log(`\n${ok}件 ok（DB の試験は MCCALL_TEST_PGLITE が無いので飛ばしました）`); process.exit(0); }
const req = createRequire(path.join(pgDir, "package.json"));
const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
const db = new PGlite();
const pool = { query: (sql, params) => db.query(sql, params) };
await db.exec(`
  CREATE TABLE mochica_bales_lists (list_key TEXT PRIMARY KEY, run_at TIMESTAMPTZ, src TEXT);
  CREATE TABLE mochica_bales_rows (list_key TEXT, row_key TEXT, run_at TIMESTAMPTZ, data JSONB, PRIMARY KEY (list_key, row_key, run_at));
  CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, src TEXT, src_key TEXT, dup_of INT, company TEXT, phone TEXT, seg JSONB, research JSONB, newgrad JSONB, last_at TIMESTAMPTZ, done BOOLEAN DEFAULT false, next_at TIMESTAMPTZ, next_why TEXT);
  CREATE INDEX ON mc_call_leads (src, src_key);
  CREATE TABLE mc_flow_cfg (id INT PRIMARY KEY, cfg JSONB NOT NULL);`);
const RUN = "2026-12-10T00:00:00Z";
await db.query(`INSERT INTO mochica_bales_lists VALUES ('bales:main', $1, 'bales'), ('csv:1', $1, 'csv')`, [RUN]);
const row = (l, k, d) => db.query(`INSERT INTO mochica_bales_rows VALUES ($1, $2, $3, $4)`, [l, k, RUN, d]);
const lead = async (sk, o = {}) => (await db.query(`INSERT INTO mc_call_leads (src, src_key, dup_of, seg, research, newgrad, last_at, next_at, next_why) VALUES ('bales', $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
  [sk, o.dup_of || null, o.seg || null, o.research || null, o.newgrad || null, o.last_at || null, o.next_at || null, o.next_why || null])).rows[0].id;
const G = { st: "有", media: [{ id: "rikunabi", name: "リクナビ2027", url: "https://job.rikunabi.com/2027/company/r1/" }] };
await row("bales:main", "1", { companyName: "そろった会社", numberOfEmployees: "250" }); await lead("bales:main|1", { newgrad: G, seg: { ckey: "c1" } });
await row("bales:main", "2", { companyName: "従業員が分からない会社" }); await lead("bales:main|2", { newgrad: G, seg: { ckey: "c2" } });
await row("bales:main", "3", { companyName: "夜の調べで分かった会社" }); await lead("bales:main|3", { seg: { ckey: "c3" } });
await row("bales:main", "4", { companyName: "先週断られた会社", numberOfEmployees: "300" }); const L4 = await lead("bales:main|4", { newgrad: G, seg: { ckey: "c4" } });
await row("bales:main", "5", { companyName: "MOCHICALL に無い会社", numberOfEmployees: "500" });
await row("csv:1", "a", { "会社名": "CSV の会社", "従業員数": "1,000名" }); const La = await lead("csv:1|a", { seg: { ckey: "ca" } });
await row("bales:main", "6", { companyName: "重複の会社", numberOfEmployees: "150" }); await lead("bales:main|6", { dup_of: La });   // 代表（csv:1|a）の証拠を使う
await row("bales:main", "7", { companyName: "約束がある会社" }); await lead("bales:main|7", { next_at: new Date(NOW + DAY), next_why: "記録した人が決めた時刻" });

await t("2a 夜の調べ・マイナビ・架電記録の表がまだ無くても判定できる（その証拠は無い扱い）", async () => {
  mustMemoClear();
  const m = await mustCheck(pool, [{ l: "bales:main", k: "1" }, { l: "bales:main", k: "3" }], { on: ALL, now: NOW });
  assert.equal(m.get("bales:main|1").ok, true);
  assert.deepEqual(m.get("bales:main|3").flags, ["evGrad", "evEmp"]);
});
await db.exec(`
  CREATE TABLE mc_size (ckey TEXT PRIMARY KEY, emp INT, emp_text TEXT, emp_src TEXT, emp_url TEXT);
  CREATE TABLE mc_mynavi (ckey TEXT PRIMARY KEY, data JSONB);
  CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, outcome TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  CREATE INDEX ON mc_call_logs (lead_id, created_at DESC);`);
await db.query(`INSERT INTO mc_size VALUES ('c3', 180, '180名', 'gBizINFO（国の法人情報）', 'https://info.gbiz.go.jp/hojin/ichiran?hojinBango=1')`);
await db.query(`INSERT INTO mc_mynavi VALUES ('c3', '{"status":"listed","url":"https://job.mynavi.jp/27/pc/corp3/"}'), ('ca', '{"status":"listed","url":"https://job.mynavi.jp/27/pc/corpa/"}')`);
await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, created_at) VALUES ($1, 'iwanami@example.com', 'reject', now() - interval '6 days'), ($1, 'x@example.com', 'reject', now() - interval '60 days')`, [L4]);
await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, undone, created_at) VALUES ($1, 'y@example.com', 'reject', true, now() - interval '2 days')`, [La]);   // 取り消した記録は数えない

await t("2b 各証拠の出どころを読む（BALES の列・夜の調べ・マイナビ・CSV・重複の代表）", async () => {
  mustMemoClear();
  const ks = ["1", "2", "3", "4", "5", "6", "7"].map((k) => ({ l: "bales:main", k })).concat([{ l: "csv:1", k: "a" }]);
  const m = await mustCheck(pool, ks, { on: ALL, humanWhy: "記録した人が決めた時刻" });
  const g = (k) => m.get(k);
  assert.equal(g("bales:main|1").ok, true); assert.equal(g("bales:main|1").cn, "そろった会社");
  assert.deepEqual(g("bales:main|2").flags, ["evEmp"]);
  const v3 = g("bales:main|3"); assert.equal(v3.ok, true); assert.equal(v3.ev.grad.how, "マイナビの調べ"); assert.match(v3.ev.emp.src, /gBizINFO/); assert.match(v3.ev.emp.url, /gbiz/);
  const v4 = g("bales:main|4"); assert.deepEqual(v4.flags, ["rej30"]); assert.equal(v4.ev.rej.by, "iwanami@example.com");
  assert.deepEqual(g("bales:main|5").flags, ["evGrad"]);   // MOCHICALL に無い＝新卒媒体を確かめていない
  const va = g("csv:1|a"); assert.equal(va.ok, true); assert.equal(va.ev.emp.src, "取り込んだ CSV の従業員数"); assert.equal(va.cn, "CSV の会社");
  const v6 = g("bales:main|6"); assert.equal(v6.ok, true); assert.equal(v6.ev.grad.media[0].name, "マイナビ");   // 代表の会社の証拠
  const v7 = g("bales:main|7"); assert.equal(v7.ok, false); assert.equal(v7.keep, true);   // 約束の掛け直しは抜かない印
});
await t("2c 設定（mc_flow_cfg の call）で条件を切れる・全部オフなら何も外さない・MC_MUST_OFF=1 で止まる", async () => {
  mustOnReset();
  assert.deepEqual(await mustOn(pool), ALL);   // 設定が無ければ全部オン
  await db.query(`INSERT INTO mc_flow_cfg VALUES (1, '{"call":{"evEmp":false}}')`);
  assert.deepEqual(await mustOn(pool, { force: true }), { rej30: true, evGrad: true, evEmp: false });
  mustMemoClear();
  const m = await mustCheck(pool, [{ l: "bales:main", k: "2" }]);
  assert.equal(m.get("bales:main|2").ok, true);
  await db.query(`UPDATE mc_flow_cfg SET cfg = '{"call":{"evEmp":false,"evGrad":false,"rej30":false}}'`);
  assert.equal(await mustOn(pool, { force: true }), null);
  assert.equal((await mustCheck(pool, [{ l: "bales:main", k: "2" }])).size, 0);
  process.env.MC_MUST_OFF = "1"; assert.equal(await mustOn(pool, { force: true }), null);
  assert.equal((await mustCheck(pool, [{ l: "bales:main", k: "2" }], { on: ALL })).size, 0); delete process.env.MC_MUST_OFF;
  await db.query(`DELETE FROM mc_flow_cfg`); mustOnReset();
});
await t("2d 読めなかったときは null（呼ぶ側で「配らない」に倒す）", async () => {
  mustMemoClear();
  const bad = { query: async (sql) => { if (/to_regclass/.test(sql)) return { rows: [{ r: "x" }] }; throw new Error("つながりません"); } };
  assert.equal(await mustCheck(bad, [{ l: "bales:main", k: "1" }], { on: ALL }), null);
});

await t("2e MOCHICALL に無い会社も、行の社名・電話・都道府県で新卒媒体の一覧とその場で突き合わせる・会社の鍵を行から作って夜の調べを引く", async () => {
  const { mediaKey } = await import("../server/mcmedia.js");
  const { ckeyOf } = await import("../server/mcseg.js");
  await db.exec(`CREATE TABLE mc_media_corpus (media TEXT NOT NULL, item TEXT NOT NULL, mkey TEXT NOT NULL, company TEXT, pref TEXT, phone TEXT, web TEXT, url TEXT, grad TEXT,
    first_at TIMESTAMPTZ DEFAULT now(), seen_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (media, item))`);
  const C8 = "株式会社 東和精密工業", C9 = "株式会社 北斗物流サービス", C10 = "株式会社 南風ホールディングス";
  await row("bales:main", "8", { companyName: C8, companyTel1: "03-1234-5678", companyAddress: "東京都千代田区1-1" });   // 従業員数の列なし・MOCHICALL に無い
  await row("bales:main", "9", { companyName: C9, numberOfEmployees: "300", companyAddress: "大阪府大阪市1-1" });
  await row("bales:main", "10", { companyName: C10, numberOfEmployees: "300" });
  await db.query(`INSERT INTO mc_media_corpus (media, item, mkey, company, pref, phone, url, grad) VALUES
    ('mynavi', 'a8', $1, $2, '東京都', '0312345678', 'https://job.mynavi.jp/27/pc/corp8/', '27卒'),
    ('rikunabi', 'a9', $3, $4, '福岡県', '', 'https://job.rikunabi.com/2027/company/r9/', '27卒'),
    ('career', 'a10', $5, $6, '', '', 'https://example.com/intern', '長期インターン')`,
    [mediaKey(C8), C8, mediaKey(C9), C9, mediaKey(C10), C10]);
  await db.query(`INSERT INTO mc_size VALUES ($1, 220, '220名', '公式サイト（会社概要）', 'https://towa.example.com/company')`, [ckeyOf(C8)]);
  mustMemoClear();
  const m = await mustCheck(pool, ["8", "9", "10"].map((k) => ({ l: "bales:main", k })), { on: ALL });
  const v8 = m.get("bales:main|8");
  assert.equal(v8.ok, true, JSON.stringify(v8));
  assert.match(v8.ev.grad.how, /電話/); assert.equal(v8.ev.grad.media[0].url, "https://job.mynavi.jp/27/pc/corp8/");
  assert.equal(v8.ev.emp.n, 220); assert.match(v8.ev.emp.src, /夜の調べ/); assert.equal(v8.ev.emp.url, "https://towa.example.com/company");
  assert.deepEqual(m.get("bales:main|9").flags, ["evGrad"], "所在地が違う同名の会社は証拠にしない");
  assert.deepEqual(m.get("bales:main|10").flags, ["evGrad"], "長期インターンだけは新卒の証拠にしない");
});

// ---- ③ 重さ：リード3万件をまとめて確かめる ----
await t(`3a 重さ：${SCALE.leads}件を一度に確かめる`, async () => {
  const N = SCALE.leads;
  await db.query(`INSERT INTO mochica_bales_rows SELECT 'bales:main', 'p' || g, $1, jsonb_build_object('companyName', '会社' || g, 'numberOfEmployees', (50 + g % 400)::text) FROM generate_series(1, $2) g`, [RUN, N]);
  await db.query(`INSERT INTO mc_call_leads (src, src_key, seg, newgrad) SELECT 'bales', 'bales:main|p' || g, jsonb_build_object('ckey', 'k' || g), CASE WHEN g % 3 = 0 THEN NULL ELSE '{"st":"有","media":[{"name":"マイナビ2027","url":"https://job.mynavi.jp/x"}]}'::jsonb END FROM generate_series(1, $1) g`, [N]);
  await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, created_at) SELECT id, 'a@example.com', 'reject', now() - interval '5 days' FROM mc_call_leads WHERE id % 50 = 0`);
  await db.query(`INSERT INTO mc_size SELECT 'k' || g, 150, '150名', '公式サイト（会社概要）', 'https://example.com' FROM generate_series(1, $1, 7) g ON CONFLICT DO NOTHING`, [N]);
  const ks = Array.from({ length: N }, (_, i) => ({ l: "bales:main", k: `p${i + 1}` }));
  mustMemoClear();
  //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。止まった時間の上限は広げて、全体の時間で見る
  const m = await perf(`必須の証拠 ${N}件`, async () => { mustMemoClear(); return mustCheck(pool, ks, { on: ALL }); }, { ms: 60000, block: 60000, runs: 1 });
  assert.equal(m.size, N);
  const okN = [...m.values()].filter((v) => v.ok).length;
  assert.ok(okN > 0 && okN < N, `通った ${okN}件`);
  //   2回目（2分のうち）は覚えた分を使うので速い
  await perf(`必須の証拠 ${N}件（覚えた分）`, () => mustCheck(pool, ks, { on: ALL }), { ms: 500, block: 200, runs: 1 });
});

console.log(`\n${ok}件 ok`);
await db.close();
