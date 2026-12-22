// AI利用状況（server/mcaiuse.js）の試験（2026-12-22 福井さん）
//   確かめること：MOCHICA のキーの分だけを数える・DOC のキーの分は混ぜない・一覧の合計が ai_usage とそろう（二重に書かない）・
//   index.js が先に DB へ移した分も一覧に出る・書けなかった分は次の回に書く・管理者でない人は見られない・鍵を返さない・重くない
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node --experimental-test-module-mocks dev/mcaiuse_test.mjs
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, rowsOf } from "./mcperf.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const S = (p) => pathToFileURL(path.join(ROOT, p)).href;
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK ", name); } catch (e) { ng++; console.log("NG ", name, "\n   ", e && e.stack ? e.stack.split("\n").slice(0, 5).join("\n    ") : e); } };

for (const k of ["SHOBO_GEMINI_PRICE", "SHOBO_GEMINI_SEARCH_USD", "AI_USD_JPY", "SHOBO_GEMINI_MONTHLY_LIMIT_JPY", "SHOBO_GEMINI_ENABLED", "MCCS_FACE_AI"]) delete process.env[k];
process.env.MOCHCA_GEMINI_API_KEY = "dummy-secret-7788";
globalThis.fetch = async () => new Response(JSON.stringify({ modelVersion: "gemini-3.6-flash", usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 50 } }), { status: 200 });   // 本物の Gemini は呼ばない

const PGL = process.env.MCCALL_TEST_PGLITE || "";
let db = null;
if (PGL) { const req = createRequire(path.join(PGL, "package.json")); const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href); db = new PGlite(); }
const pool = { query: (s, p) => db.query(s, p).then((r) => ({ ...r, rowCount: r.affectedRows || r.rows.length })), connect: async () => ({ query: pool.query, release() {} }) };
const realDb = await import(S("server/db.js") + "?real=1");
//   ai_usage の書き足しは db.js と同じ決まり（同じ日・機能・モデルは足す）
let failAdd = 0;
const mk = () => pool.query(`CREATE TABLE IF NOT EXISTS ai_usage (day DATE NOT NULL, feature TEXT NOT NULL, via TEXT NOT NULL DEFAULT '', model TEXT NOT NULL, calls INT DEFAULT 0, in_text BIGINT DEFAULT 0, in_audio BIGINT DEFAULT 0, in_other BIGINT DEFAULT 0, out_tokens BIGINT DEFAULT 0, thoughts BIGINT DEFAULT 0, search INT DEFAULT 0, errors INT DEFAULT 0, PRIMARY KEY (day, feature, via, model))`);
const aiUsageAdd = async (rows) => { for (const r of rows) { if (failAdd > 0) { failAdd--; throw new Error("DB の一時的な失敗"); }
  await pool.query(`INSERT INTO ai_usage VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (day, feature, via, model) DO UPDATE SET calls = ai_usage.calls + EXCLUDED.calls, in_text = ai_usage.in_text + EXCLUDED.in_text, out_tokens = ai_usage.out_tokens + EXCLUDED.out_tokens, thoughts = ai_usage.thoughts + EXCLUDED.thoughts, search = ai_usage.search + EXCLUDED.search, errors = ai_usage.errors + EXCLUDED.errors`,
    [r.day, r.feature, r.via || "", r.model, r.calls, r.inText, r.inAudio, r.inOther, r.out, r.thoughts, r.search, r.errors]); } return rows.length; };
mock.module(S("server/db.js"), { namedExports: { ...realDb, dbPool: () => (db ? pool : null), aiUsageAdd, aiUsageList: async () => { await mk(); return []; } } });
const gf = await import(S("server/gemini_failover.js"));
const M = await import(S("server/mcaiuse.js"));
const { jstDay } = await import(S("server/mcnormalize.js"));
const today = jstDay();
const row = (o) => ({ day: today, feature: "SHOBO:judgeSchedule", via: "schedPump", model: "gemini-3.6-flash", calls: 1, in_text: 0, in_audio: 0, in_other: 0, out_tokens: 0, thoughts: 0, search: 0, errors: 0, ...o });

// ---------- 純関数 ----------
await t("額：請求の目安は Google の値段表（3.6 flash は 0.75・0.75・3.75 USD／100万）、上限の数え方は設定の値段＋検索", () => {
  const o = { day: "2026-12-21", calls: 2, in_text: 1e6, in_audio: 1e6, out_tokens: 5e5, thoughts: 5e5, search: 2 }, c = M.costOf(row(o));
  assert.ok(Math.abs(c.jpy - 5.25 * 150) < 1e-9); assert.ok(Math.abs(c.watch - (4.5 + 2 * 0.014) * 150) < 1e-9);
  assert.equal(M.costOf(row({ ...o, day: "2027-01-01" })).jpy, 10.5 * 150, "来年1月からは2倍の値段");
  assert.equal(M.costOf(row({ day: "2026-12-21", calls: 3, errors: 3, search: 3 })).watch, 0, "失敗した検索はお金に数えない");
  assert.equal(M.costOf(row({ day: "2026-12-21", calls: 3, errors: 1, search: 3 })).search, 2); assert.equal(M.costOf(row({ day: "2026-12-23", calls: 1, search: 4 })).search, 4, "12/22 からは検索した回数がそのまま入る");
});
await t("額：検索は月5,000回まで無料。月ごとに超えた分だけ合計に足す", () => {
  const s = M.summarize([row({ day: "2026-11-30", calls: 4000, search: 4000 }), row({ day: "2026-12-01", calls: 5100, search: 5100 })]);
  assert.ok(Math.abs(s.total.searchJpy - 100 * 0.014 * 150) < 1e-9); assert.equal(s.total.jpy, s.total.searchJpy); assert.equal(s.total.search, 9100);
});
await t("額：見張り（shoboGeminiStatus）が数えた額と、同じ呼び出しから数えた額がそろう", async () => {
  gf.geminiUsageDrain(); const b0 = gf.shoboGeminiStatus();
  const call = (n) => gf.runAsShobo(() => fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=x", { method: "POST", body: n ? '{"tools":[{"google_search":{}}]}' : "{}" }));
  for (let i = 0; i < 300; i++) await call(i % 2); await new Promise((r) => setTimeout(r, 50));
  const rows = gf.geminiUsageDrain().map((r) => row({ ...r, in_text: r.inText, out_tokens: r.out }));
  const mine = rows.reduce((n, r) => n + M.costOf(r).watch, 0), st = gf.shoboGeminiStatus();
  assert.equal(st.calls - b0.calls, 300); assert.ok(Math.abs(mine - (st.spentJpy - b0.spentJpy)) <= 1, `${mine} / ${st.spentJpy}`);
});
await t("まとめ：DOC のキーの分は合計に混ぜず、別に出す。使っていない機能も出す", () => {
  const s = M.summarize([row({ calls: 5, in_text: 1000 }), row({ feature: "SHOBO:pick", via: "lookupIndustryPick", calls: 2 }), row({ feature: "mcCoFromTranscript", via: "mcCalMatchOne", model: "gemini-2.5-flash", calls: 9, in_text: 9e6 })], { from: today, to: today });
  assert.equal(s.total.calls, 7); assert.equal(s.docTotal.calls, 9); assert.equal(s.daily.length, 1); assert.equal(s.daily[0].calls, 7);
  assert.deepEqual(s.features.map((f) => f.label).sort(), ["日程を打診したかの判定", "業種の見立て（選ぶ）"].sort());
  assert.equal(s.doc[0].label, "文字起こしから会社名を読む"); assert.ok(s.unused.some((f) => f.label === "採用担当者の顔の切り抜き" && f.on === false));
  assert.equal(M.featureOf("SHOBO:newThing").label, "newThing", "知らない機能も名前のまま出す（落とさない）");
});
await t("期間：はじめは今月・逆さ・93日・ない日付は断る", () => {
  assert.deepEqual(M.rangeOf({}, "2026-12-22"), { from: "2026-12-01", to: "2026-12-22" });
  assert.ok(M.rangeOf({ from: "2026-12-22", to: "2026-12-01" }).error); assert.ok(M.rangeOf({ from: "2026-01-01", to: "2026-12-01" }).error); assert.ok(M.rangeOf({ from: "2026-02-31", to: "2026-03-01" }).error); assert.ok(M.rangeOf({ from: "x" }).error);
});

// ---------- DB と API ----------
if (!db) console.log("-- MCCALL_TEST_PGLITE が無いので、DB を使う試験は飛ばします");
else {
  const routes = new Map(), app = { get: (p, f) => routes.set(p, f) };
  const guard = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } };
  const isAdmin = (req) => req.user === "kanri", adminOnly = (fn) => guard(async (req, res) => { if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけ" }); await fn(req, res); });
  M.registerMcAiUse(app, { adminOnly, guard, isAdmin });
  const get = async (p, query = {}, user = "kanri") => { const o = { code: 200, h: {} }; const res = { status(c) { o.code = c; return res; }, json(b) { o.body = b; }, set(h) { Object.assign(o.h, h); return res; }, send(b) { o.body = b; } }; await routes.get(p)({ query, user }, res); return o; };
  const sum = async (w = "true") => (await pool.query(`SELECT COALESCE(sum(calls),0)::int AS n, count(*)::int AS r FROM mc_ai_log WHERE ${w}`)).rows[0];
  const U = (o) => ({ day: today, feature: "SHOBO:judgeSchedule", via: "schedPump", model: "gemini-3.6-flash", calls: 1, inText: 100, inAudio: 0, inOther: 0, out: 10, thoughts: 0, search: 0, errors: 0, ...o });

  await t("一覧：はじめの回は「まとめて」、そのあとは増えた分だけ。何度回しても二重に書かない", async () => {
    await mk(); await aiUsageAdd([U({ calls: 40 }), U({ feature: "analyzeMeeting", via: "x", calls: 99 }), U({ feature: "SHOBO:x", model: "anthropic:claude", calls: 7 }), U({ feature: "askBot", via: "mcAuditMiddleware", calls: 3 })]);
    await M.tick(); assert.deepEqual(await sum(), { n: 40, r: 1 }, "kinbot（DOC）と Claude の分は入れない"); assert.equal((await sum("bulk")).n, 40);
    await M.tick(); await M.tick(); assert.equal((await sum()).n, 40);
    await aiUsageAdd([U({ calls: 2, errors: 1 })]);   // index.js のほうが先に DB へ移した分
    await M.tick(); assert.deepEqual(await sum("NOT bulk"), { n: 2, r: 1 });
  });
  await t("一覧：同時に回しても1本にまとまる", async () => { await aiUsageAdd([U({ calls: 1 })]); await Promise.all([M.tick(), M.tick(), M.tick()]); assert.equal((await sum()).n, 43); });
  await t("書けなかったとき：次の回に書く（数えた分を失わない）", async () => {
    await gf.runAsShobo(() => fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=x", { method: "POST", body: "{}" })); await new Promise((r) => setTimeout(r, 20));
    failAdd = 1; await assert.rejects(M.tick()); assert.equal((await sum()).n, 43); await M.tick(); assert.equal((await sum()).n, 44);
  });
  await t("上限で送らなかった分も一覧に残る", async () => {
    process.env.SHOBO_GEMINI_ENABLED = "0";
    for (let i = 0; i < 3; i++) await gf.runAsShobo(() => fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=x", { method: "POST", body: "{}" }));
    delete process.env.SHOBO_GEMINI_ENABLED; await M.tick();
    const r = await get("/api/mccall/ai-use/log", { err: "1" }); assert.equal(r.body.items[0].blocked, 3); assert.equal(r.body.items.length, 2);
  });
  await t("API：管理者だけ・鍵は返さない・合計が ai_usage とそろう", async () => {
    for (const p of ["/api/mccall/ai-use", "/api/mccall/ai-use/log", "/api/mccall/ai-use/log.csv"]) assert.equal((await get(p, {}, "intern")).code, 403);
    assert.equal((await get("/api/mccall/ai-use/me", {}, "intern")).body.show, false); assert.equal((await get("/api/mccall/ai-use/me")).body.show, true);
    const r = await get("/api/mccall/ai-use"); assert.equal(r.code, 200, JSON.stringify(r.body)); assert.equal(r.body.total.calls, 44); assert.equal(r.body.month.calls, 44); assert.ok(r.body.logFrom); assert.ok(!/7788|dummy/.test(JSON.stringify(r.body)));
    assert.equal((await get("/api/mccall/ai-use", { from: "x" })).code, 400);
  });
  await t("記録：100行ずつ続きが読める・機能で絞れる・CSV は全部", async () => {
    await pool.query(`INSERT INTO mc_ai_log (day, feature, via, model, calls) SELECT $1::date, 'SHOBO:splitPhases', '', 'gemini-3.6-flash', 1 FROM generate_series(1, 230)`, [today]);
    const q = { keys: "SHOBO:splitPhases" }, ids = new Set(); let b = ""; for (let i = 0; i < 5; i++) { const r = (await get("/api/mccall/ai-use/log", { ...q, before: b })).body; r.items.forEach((x) => ids.add(x.id)); if (!r.more) break; b = String(r.items.at(-1).id); }
    assert.equal(ids.size, 230); const f = (await get("/api/mccall/ai-use/log", q)).body; assert.equal(f.rows, 230); assert.equal(f.items.length, 100);
    const c = await get("/api/mccall/ai-use/log.csv", q); assert.equal(c.body.split("\r\n").length, 231); assert.equal(c.body[0], "\ufeff");
  });
  await t("重さ：記録5万行・90日分でも、まとめ・一覧・1分ごとの書き足しが重くない", async () => {
    await pool.query(`INSERT INTO mc_ai_log (day, feature, via, model, calls) SELECT $1::date - (i % 90), 'SHOBO:judgeSchedule', 'schedPump', 'gemini-3.6-flash', 0 FROM generate_series(1, 50000) i`, [today]);
    await pool.query(`INSERT INTO ai_usage (day, feature, via, model, calls) SELECT $1::date - d, 'SHOBO:f' || f, 'v', 'gemini-3.6-flash', 5 FROM generate_series(2, 89) d, generate_series(1, 40) f`, [today]);
    const from = new Date(Date.parse(today) - 89 * 86400e3).toISOString().slice(0, 10);
    //   PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。全体の時間で見る
    await perf("1分ごとの書き足し（一覧5万行）", () => M.tick(), { ms: 1000, block: 1000 });
    await perf("まとめ 90日", () => get("/api/mccall/ai-use", { from, to: today }), { ms: 1000, block: 1000 });
    await perf("一覧 90日", () => get("/api/mccall/ai-use/log", { from, to: today }), { ms: 1000, block: 1000 });
  });
}
await t("重さ：集計 5,000行（90日×55機能）でサーバーを止めない", () => perf("集計 5,000行", async () => M.summarize(rowsOf(5000, (i) => row({ feature: `SHOBO:f${i % 55}`, day: `2026-1${i % 3}-01`, in_text: i })))));
console.log(`\n${ok} 件 OK・${ng} 件 NG`); process.exit(ng ? 1 : 0);
