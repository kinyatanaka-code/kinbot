// インターン生の進捗とコンテンツ（server/mcintern.js・2026-12-25 福井さん）の試験
//
// 何を確かめるか：
//   1. 目標＝出勤時間×1時間の本数・目安＝いままでに働いた時間ぶん（休憩は進まない）・欠席の日は数えない・週と月の合計
//   2. インターン生にも全員の数字が返るが、メールアドレスは返らない。取り消した記録は数えない
//   3. コンテンツ：作る・直す・消す・戻すは管理者だけ。下書きはインターン生に見えない。貼った HTML は必ず隔離して返る
//   4. 本番の量（履歴5万件・30人が同時）で重くない
//
// 本番に何も届かない：DB は PGlite（メモリだけ）。シフト表は偽物。外への通信はしない。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcintern_test.mjs
//   画面を手で触るとき：DEMO=1 を付けると http://localhost:8391/mochica.html#intern が開いたままになる（?as=kanri で管理者）
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import express from "express";
import { perf, SCALE } from "./mcperf.mjs";

delete process.env.DATABASE_URL;   // 手元の設定に本番の DB が入っていても、つながないように
const HERE = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo"), "package.json"));
const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
const { _test, jstDay } = await import("../server/mcgoal.js");
const M = await import("../server/mcintern.js");
const DEMO = !!process.env.DEMO;

let n = 0; const ok = (name, fn) => Promise.resolve().then(fn).then(() => { n++; console.log("  ok ", name); }, (e) => { console.error("  NG ", name, "\n", e.message); process.exitCode = 1; });

// ---- 偽のシフト表・名簿・記録 ----
const NOW = DEMO ? new Date() : new Date("2026-12-16T06:30:00Z");   // 水曜 15:30（日本時間）
const today = jstDay(NOW), month = today.slice(0, 7);
const TYPES = { A: { h: 7, s: 600, e: 1080, bs: 780, be: 840 }, B: { h: 4, s: 840, e: 1080 }, C: { h: 5, s: 600, e: 900 } };
const sheet = (m, shifts) => ({ hoursByType: { ...Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.h])), "謎": 5 },
  spanByType: Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, { s: v.s, e: v.e, bs: v.bs ?? null, be: v.be ?? null }])), apoTargetHours: 3, shifts });
const NAMES = ["山田 一", "佐藤 二葉", "鈴木 三奈", "高橋 四郎", "田中 五月", "伊藤 六花", "渡辺 七海", "中村 八雲"];
const people = NAMES.map((name, i) => ({ name, email: `p${i + 1}@test.local`, row: null }));
const db = new PGlite();
const P = () => ({ query: (q, v) => db.query(q, v) });
await db.exec(`CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, caller TEXT, created_at TIMESTAMPTZ, reach TEXT, outcome TEXT, undone BOOLEAN NOT NULL DEFAULT false);
  CREATE INDEX ON mc_call_logs(created_at); CREATE TABLE inside_shifts (email TEXT, day DATE, absent BOOLEAN);`);
const add = (who, day, calls, apo = 0, x = {}) => db.query(`INSERT INTO mc_call_logs (caller, created_at, reach, outcome, undone) SELECT $1, ($2 || ' 10:05+09')::timestamptz + g * interval '3 minutes', CASE WHEN g % 10 = 0 THEN 'person' ELSE 'none' END, CASE WHEN g < $4 THEN 'apo' ELSE 'no_answer' END, $5 FROM generate_series(0, $3::int - 1) g`, [who, day, calls, apo, !!x.undone]);
const C = { P, people: async () => people, readSheet: async () => [], gapSql: () => "", jpHolidays: {} };
_test.setCtx(C);

const app = express(); app.use(express.json({ limit: "5mb" }));
const USERS = { p1: "p1@test.local", kanri: "kanri@test.local" }; let demoAs = "p1";
app.use((rq, rs, nx) => { const as = rq.get("x-as") || (DEMO ? demoAs : ""); rq.user = USERS[as] || ""; nx(); });
const isAdmin = (rq) => rq.user === USERS.kanri, me = (rq) => rq.user;
const guard = (fn) => async (rq, rs) => { try { if (!rq.user) return rs.status(401).json({ error: "ログインしてください" }); await fn(rq, rs); } catch (e) { console.error(e); rs.status(500).json({ error: e.message }); } };
const adminOnly = (fn) => guard(async (rq, rs) => (isAdmin(rq) ? fn(rq, rs) : rs.status(403).json({ error: "管理者だけ" })));
M.registerMcIntern(app, { P, guard, adminOnly, isAdmin, me, nameMap: async () => new Map([[USERS.kanri, "管理 花子"]]) });

if (DEMO) {
  const days = {}; const last = +M.rangeOf("month", today)[1].slice(8);
  NAMES.forEach((nm, i) => { days[nm] = {}; for (let d = 1; d <= last; d++) { const day = `${month}-${String(d).padStart(2, "0")}`, w = new Date(day + "T00:00:00Z").getUTCDay(); if (w && w < 6 && (day === today ? i < 6 : (d + i) % 3)) days[nm][day] = "ABC"[(d + i) % 3]; } days[nm][today] = i < 6 ? "AABCAB"[i] : "off"; });
  _test.setShifts(month, sheet(month, days));
  for (let i = 0; i < 8; i++) for (const [day, t] of Object.entries(days[NAMES[i]])) if (day <= today && t !== "off") await add(people[i].email, day, Math.round(TYPES[t].h * [15, 18, 11, 17, 21, 8, 14, 16][i] * (day === today ? 0.6 : 1)), (day.charCodeAt(9) + i) % 4);
  app.get("/api/me", (rq, rs) => rs.json({ username: rq.user, name: isAdmin(rq) ? "管理 花子" : NAMES[0], mcIntern: !isAdmin(rq) }));
  app.get("/mochica.html", (rq, rs, nx) => { if (rq.query.as) demoAs = String(rq.query.as); nx(); });
  app.use(express.static(path.join(HERE, "..", "public"))); app.use("/api", (rq, rs) => rs.status(404).json({ error: "デモにはありません" }));
  app.listen(8391, () => console.log("http://localhost:8391/mochica.html?as=p1#intern"));
} else {
  _test.setShifts("2026-12", sheet("2026-12", {
    "山田　一": { "2026-12-14": "A", "2026-12-15": "A", "2026-12-16": "A", "2026-12-17": "B", "2026-12-18": "off" },
    "佐藤二葉": { "2026-12-15": "A", "2026-12-16": "B" }, "鈴木三奈": { "2026-12-16": "off" }, "高橋四郎": { "2026-12-16": "謎" }, "だれか": { "2026-12-16": "A" } }));
  _test.setShifts("2026-11", sheet("2026-11", { "山田一": { "2026-11-30": "C" } })); _test.setShifts("2027-01", sheet("2027-01", {}));
  await add("p1@test.local", "2026-12-15", 100, 2); await add("P1@test.local", "2026-12-16", 60, 1); await add("p1@test.local", "2026-12-16", 9, 9, { undone: true });
  await add("p2@test.local", "2026-12-16", 30); await add("p5@test.local", "2026-12-16", 5);
  await db.query(`INSERT INTO inside_shifts VALUES ('p2@test.local','2026-12-15',true),('p1@test.local','2026-12-16',true)`);

  console.log("期間と時間");
  await ok("週は月曜〜日曜・月は1日〜末日", () => { assert.deepEqual(M.rangeOf("week", "2026-12-20"), ["2026-12-14", "2026-12-20"]); assert.deepEqual(M.rangeOf("month", "2028-02-10"), ["2028-02-01", "2028-02-29"]); assert.deepEqual(M.rangeOf("month", "2026-12-31"), ["2026-12-01", "2026-12-31"]); });
  await ok("働いた時間は休憩で進まず、始まる前は0・終わったら全部", () => { const s = { hours: 7, span: { s: 600, e: 1080, bs: 780, be: 840 } }; assert.deepEqual([500, 600, 720, 780, 810, 840, 900, 1080, 1300].map((m) => M.workedHours(s, m)), [0, 0, 2, 3, 3, 3, 4, 7, 7]); });
  const by = (v, i) => v.rows.find((r) => r.name === NAMES[i]);
  const D = await M.progress(P, "day", today, NOW), W = await M.progress(P, "week", today, NOW), Mo = await M.progress(P, "month", today, NOW);
  await ok("今日：目標 7時間×17本＝119・目安 4.5時間ぶん・取り消しは数えない", () => { const r = by(D, 0); assert.deepEqual(r.goal, { hours: 7, calls: 119, apo: 2.3 }); assert.deepEqual(r.due, { hours: 4.5, calls: 77, apo: 1.5 }); assert.deepEqual(r.actual, { calls: 60, person: 6, apo: 1 }); });
  await ok("欠席の印が残っていても、その日に記録があれば出勤とみなす（山田さんの今日）", () => assert.equal(by(D, 0).shift.absent, false));
  await ok("週：欠席の日は目標に入れない（佐藤さんの15日）", () => { assert.equal(by(W, 1).goal.hours, 4); assert.equal(by(W, 1).days.find((d) => d.d === "2026-12-15").ab, 1); });
  await ok("週：これからの日は目標に入り、目安には入らない", () => { assert.equal(by(W, 0).goal.hours, 25); assert.equal(by(W, 0).due.hours, 18.5); assert.equal(by(W, 0).actual.calls, 160); });
  await ok("月またぎの週は両方の月のシフトを読む", async () => { const v = await M.progress(P, "week", "2026-12-01", NOW); assert.equal(by(v, 0).goal.hours, 5); });
  await ok("時刻の分からないシフトは、目標は出して目安は出さない", () => { assert.equal(by(D, 3).goal.hours, 5); assert.equal(by(D, 3).due, null); });
  await ok("シフトが無くても架電があれば並ぶ・無い人は「出勤なし」へ", () => { assert.equal(by(D, 4).goal, null); assert.deepEqual(D.off.map((r) => [r.name, r.why]), [["鈴木 三奈", "休み"], ["伊藤 六花", "シフトなし"], ["渡辺 七海", "シフトなし"], ["中村 八雲", "シフトなし"]]); });
  await ok("月の合計が日の合計と合う", () => { const r = by(Mo, 0); assert.equal(r.goal.hours, 25); assert.equal(r.days.reduce((s, d) => s + d.c, 0), r.actual.calls); });

  console.log("コンテンツの中身の確かめ");
  const base = { month: "2026-12", title: "12月の勉強会" };
  await ok("HTML・囲みつき・埋め込みコード・URL を受け取る", () => {
    assert.equal(M.contentOf({ ...base, html: "<h1>あ</h1>" }).html, "<h1>あ</h1>"); assert.equal(M.contentOf({ ...base, html: "```html\n<p>い</p>\n```" }).html, "<p>い</p>");
    const id = "0a1b2c3d-1111-2222-3333-444455556666", e = M.contentOf({ ...base, html: `<iframe src="https://claude.site/public/artifacts/${id}/embed" width="100%"></iframe>` }); assert.equal(e.kind, "url");
    assert.equal(M.artifactUrl(`https://claude.ai/public/artifacts/${id}`).embed, `https://claude.site/public/artifacts/${id}/embed`); assert.equal(M.artifactUrl("https://claude.ai/code/artifact/abc").embed, "");
    assert.ok(M.contentOf({ ...base, html: `<div id=a></div>\n<script type="module">\nimport x from "https://esm.sh/x"\n</script>` }).html); });
  await ok("だめなものは理由つきで断る", () => { for (const b of [{ ...base, month: "2026-13", html: "<p>" }, { ...base, title: "", html: "<p>" }, { ...base, html: "" }, { ...base, html: "ただの文" }, { ...base, html: 'import React from "react";\nexport default function A(){return <div/>}' }, { ...base, html: "<p>" + "x".repeat(M.HTML_MAX) },
    ...["http://claude.ai/x", "https://evil.com/claude.ai", "https://claude.ai.evil.com/", "javascript:alert(1)", "https://a@claude.ai/"].map((url) => ({ ...base, kind: "url", url }))]) assert.ok(M.contentOf(b).error, JSON.stringify(b).slice(0, 80)); });
  await ok("ページにする：head に保存の差し替えを1回だけ入れ、<header> と取り違えない", () => { for (const h of ["<p>a</p>", "<!doctype html><html><head lang=ja><title>t</title></head><body></body></html>", "<html><body><header>x</header></body></html>"]) { const o = M.pageHtml(h); assert.equal(o.split("sessionStorage").length, 2); assert.ok(o.indexOf("sessionStorage") < o.search(/<body/)); assert.equal((o.match(/<html/g) || []).length, 1); } });

  console.log("API");
  const srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); const B = `http://127.0.0.1:${srv.address().port}`;
  const call = async (as, u, body) => { const r = await fetch(B + u, { method: body ? "POST" : "GET", headers: { "x-as": as, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { s: r.status, j, t, h: r.headers }; };
  const U = "/api/mccall/intern/contents";
  await ok("進捗：ログインなしは 401・インターン生に全員が返り、メールは入らない", async () => { assert.equal((await call("", "/api/mccall/intern/progress")).s, 401); const r = await call("p1", "/api/mccall/intern/progress?per=month&at=2026-12-16"); assert.equal(r.s, 200); assert.ok(r.j.rows.length > 1); assert.equal(r.j.rows.filter((x) => x.me).length, 1); assert.ok(!r.t.includes("@")); assert.equal((await call("p1", "/api/mccall/intern/progress?per=x&at=2026-99-99")).s, 200); });
  let id = 0, draft = 0;
  await ok("作れるのは管理者だけ", async () => { assert.equal((await call("p1", U, { ...base, html: "<p>x</p>" })).s, 403); const r = await call("kanri", U, { ...base, html: "<script>1</script>" }); assert.equal(r.s, 200); id = r.j.id; draft = (await call("kanri", U, { ...base, title: "下書き", html: "<p>d</p>", open: false })).j.id; });
  await ok("下書きは、一覧でも直の URL でもインターン生に見えない", async () => { assert.deepEqual((await call("p1", `${U}?month=2026-12`)).j.items.map((x) => x.id), [id]); assert.equal((await call("p1", `${U}/${draft}/view`)).s, 404); assert.equal((await call("kanri", `${U}/${draft}/view`)).s, 200); assert.equal((await call("p1", `${U}/${id}`)).s, 403); });
  await ok("貼った HTML は、直に開いても隔離される（allow-same-origin を付けない）", async () => { const r = await call("p1", `${U}/${id}/view`); assert.match(r.h.get("content-security-policy"), /^sandbox /); assert.doesNotMatch(r.h.get("content-security-policy"), /allow-same-origin|allow-top-navigation/); assert.match(r.h.get("content-type"), /text\/html/); });
  await ok("直す・消す・戻す", async () => { assert.equal((await call("kanri", U, { ...base, id, title: "直した", month: "2027-01", html: "<p>y</p>" })).s, 200); assert.equal((await call("p1", `${U}?month=2027-01`)).j.items[0].title, "直した"); assert.equal((await call("p1", `${U}/${id}/del`, {})).s, 403);
    assert.equal((await call("kanri", `${U}/${id}/del`, {})).s, 200); assert.equal((await call("p1", `${U}?month=2027-01`)).j.items.length, 0); assert.equal((await call("p1", `${U}/${id}/view`)).s, 404); assert.equal((await call("kanri", `${U}/${id}/del`, { undo: true })).s, 200); assert.equal((await call("p1", `${U}?month=2027-01`)).j.items.length, 1); assert.equal((await call("kanri", `${U}/abc/del`, {})).s, 404); });

  console.log("重さ");
  await db.query(`INSERT INTO mc_call_logs (caller, created_at, reach, outcome) SELECT 'p' || (g % 8 + 1) || '@test.local', '2026-12-01 09:00+09'::timestamptz + (g % 30) * interval '1 day' + (g % 500) * interval '1 minute', 'none', 'no_answer' FROM generate_series(1, ${SCALE.history}) g`);
  // PGlite は同じ流れの中で動くので「止まった時間」に DB の時間が入る（本番の PostgreSQL では別）。上限は全体の時間で見る
  await perf(`月の進捗（1か月に履歴 ${SCALE.history} 件）`, () => M.progress(P, "month", today, NOW), { ms: 600, block: 600 });
  await perf(`${SCALE.users}人が同時に開く`, () => Promise.all(Array.from({ length: SCALE.users }, () => call("p1", "/api/mccall/intern/progress?per=month"))), { ms: 1000, block: 600 });
  srv.close(); await db.close(); console.log(process.exitCode ? "NG があります" : `すべて通りました（${n}件）`);
}
