// MOCHICALL の「かける」（架電リスト）が、現場の量・人数で重くならないかの試験（2026-12-02 福井さん
//   「MOCHICALL が重くて架電リストが表示されない。サーバー負荷を中心に調べて、軽く・安定して動くように」）
//
// なぜ要るか：手元の数件のデータでは「かける」はすぐ出るが、本番は BALES の行が十数万・リードが数万・
//   インターン30人が同時に開く。朝いっせいに開いたときと、1件かけるたびに読み直すときに、
//   サーバー（イベントループ）と DB が詰まらないかを、本物のサーバーで測る。
//
// 作り：DB（PGlite）・サーバー・試験の3つを別のプロセスで動かす。
//   同じプロセスに置くと、DB の時間が「サーバーが止まった時間」に混ざって、どこが重いのか分からなくなるため。
//   PGlite は1本の流れで1つずつ問い合わせを返す（本番の PostgreSQL より遅い）。上限はそのぶん広めにし、前後の比べで見る。
//
// 使い方：MCCALL_TEST_PG=<embedded-postgres を入れたフォルダ> node dev/mccall_queue_perf_test.mjs
//   本物の PostgreSQL（npm の embedded-postgres。リポジトリには入れない）で測る。作業用フォルダで
//     npm install --no-audit --no-fund embedded-postgres@17.12.0-beta.19
//   PGlite（MCCALL_TEST_PGLITE）は同時に何本もつなぐと問い合わせが混ざって失敗するので、30人同時の試験には使えない
import { fork } from "node:child_process";
import net from "node:net";
import os from "node:os";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { performance } from "node:perf_hooks";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8461, PG_PORT = 18461;
const ROLE = process.argv[2] || "main";
const N_USERS = 30, MAIN_ROWS = 30000, BIG_ROWS = 100000, HOLD = 300;
const DB_URL = `postgres://postgres:test-pg@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;

// ===================== DB のプロセス =====================
if (ROLE === "db" && process.env.MCCALL_TEST_PG) {
  const req = createRequire(path.join(process.env.MCCALL_TEST_PG, "package.json"));
  const EmbeddedPostgres = (await import(pathToFileURL(req.resolve("embedded-postgres")).href)).default;
  const dir = path.join(os.tmpdir(), `mcq-pg-${PG_PORT}-${process.pid}`);
  //   MCQ_EXPLAIN=<ミリ秒>：それより遅い問い合わせの実行計画を MCQ_EXPLAIN_LOG のファイルに残す（どこで全部の行を読んでいるかを見るため）
  const ex = Number(process.env.MCQ_EXPLAIN || 0), exLog = process.env.MCQ_EXPLAIN_LOG || path.join(os.tmpdir(), "mcq-explain.log");
  const fs = await import("node:fs");
  const epg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "test-pg", port: PG_PORT, persistent: false,
    onLog: ex ? (m) => fs.appendFileSync(exLog, String(m) + "\n") : () => {}, onError: ex ? (m) => fs.appendFileSync(exLog, String(m) + "\n") : () => {},
    postgresFlags: ["-c", "max_connections=100", "-c", "shared_buffers=256MB",
      ...(ex ? ["-c", "shared_preload_libraries=auto_explain", "-c", `auto_explain.log_min_duration=${ex}`, "-c", "auto_explain.log_analyze=on", "-c", "auto_explain.log_nested_statements=on"] : [])] });
  await epg.initialise(); await epg.start();
  const bye = async () => { try { await epg.stop(); } catch {} process.exit(0); };
  process.on("disconnect", bye); process.on("SIGTERM", bye);
  process.send("ready");
  await new Promise(() => {});
}
if (ROLE === "db") {
  const req = createRequire(path.join(process.env.MCCALL_TEST_PGLITE, "package.json"));
  const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
  const { PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href);
  const db = await PGlite.create();
  const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
  await pgs.start();
  process.send("ready");
  await new Promise(() => {});
}

// ===================== サーバーのプロセス =====================
if (ROLE === "server") {
  // 外への通信を断る（SF・Google・検索などを呼ばない）
  const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0)$/i;
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    let o = args[0]; if (Array.isArray(o)) o = o[0];
    let host = "localhost", pipe = false;
    if (o && typeof o === "object") { if (o.path) pipe = true; else host = String(o.host || "localhost"); }
    else if (typeof o === "string" && !/^\d+$/.test(o)) pipe = true;
    else if (typeof args[1] === "string") host = args[1];
    if (pipe || LOCAL.test(host.replace(/^\[|\]$/g, ""))) return origConnect.apply(this, args);
    process.nextTick(() => this.destroy(new Error(`試験のため外部（${host}）にはつなぎません`)));
    return this;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (LOCAL.test(url.hostname)) return realFetch(input, init);
    throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
  };
  const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
  register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
    if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
    return n(s, c); }`));
  // どの SQL が時間を食っているか（MCQ_PROF=1 のときだけ）。SQL の頭ごとに回数と合計の時間を数え、試験のプロセスに渡す
  if (process.env.MCQ_PROF) {
    const pgm = (await import("pg")).default;
    const stats = new Map();
    const note = (sql, ms) => { const k = sql.replace(/\s+/g, " ").trim().slice(0, 140); const s = stats.get(k) || { n: 0, ms: 0, max: 0 }; s.n++; s.ms += ms; s.max = Math.max(s.max, ms); stats.set(k, s); };
    const oq = pgm.Client.prototype.query;
    pgm.Client.prototype.query = function (text, ...rest) {
      const sql = typeof text === "string" ? text : text && text.text; const t = performance.now();
      if (sql && typeof rest[rest.length - 1] === "function") { const cb = rest.pop(); return oq.call(this, text, ...rest, (e, r) => { note(sql, performance.now() - t); cb(e, r); }); }
      const r = oq.call(this, text, ...rest);
      if (sql && r && typeof r.then === "function") r.then(() => note(sql, performance.now() - t), () => note(sql, performance.now() - t));
      return r;
    };
    //   表を作り替える命令（ALTER・CREATE）が2回以上動いていたら、上位に入らなくても出す（表に鍵がかかり、ほかの読み込みを止めるため）
    process.on("message", (m) => { if (m === "prof") { const all = [...stats.entries()].sort((a, b) => b[1].ms - a[1].ms);
      process.send({ prof: [...all.slice(0, 14), ...all.slice(14).filter(([k, v]) => /^(ALTER|CREATE)/i.test(k) && v.n > 1)] }); stats.clear(); } });
  }
  process.chdir(ROOT);
  process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
  console.log = () => {}; console.warn = () => {};
  await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
  await new Promise(() => {});
}

// ===================== 試験のプロセス =====================
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
const childEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, MCCALL_TEST_PGLITE: pgDir, MCCALL_TEST_PG: process.env.MCCALL_TEST_PG || "", MCQ_EXPLAIN: process.env.MCQ_EXPLAIN || "", MCQ_EXPLAIN_LOG: process.env.MCQ_EXPLAIN_LOG || "", NODE_ENV: "test" };
const dbProc = fork(fileURLToPath(import.meta.url), ["db"], { env: childEnv, stdio: ["ignore", "ignore", "inherit", "ipc"] });
await new Promise((ok, ng) => { dbProc.once("message", ok); dbProc.once("exit", (c) => ng(new Error(`PGlite が起動できません（${c}）。MCCALL_TEST_PGLITE を確かめてください`))); });
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
const srvProc = fork(fileURLToPath(import.meta.url), ["server"], { env: { ...childEnv, PORT: String(PORT), DATABASE_URL: DB_URL, SESSION_SECRET: "test-session-secret",
  RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy", MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCQ_PROF: process.env.MCQ_PROF || "" }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
//   DB は「つながりが切れたら PostgreSQL を止めて終わる」ので、kill せず disconnect で知らせる（kill だと PostgreSQL が残る）
const stopAll = () => { try { srvProc.kill(); } catch {} try { if (dbProc.connected) dbProc.disconnect(); else dbProc.kill(); } catch {} };
process.on("exit", stopAll);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 240; i++) { try { if ((await fetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: DB_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

const jar = {};
async function call(who, method, url, body) {
  const r = await fetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${t.slice(0, 300)}`);
  return j;
}
// サーバーが止まっていないか：100ms ごとに軽い問い合わせ（/healthz）を投げ、返事の遅れを測る
function pinger() {
  let on = true, max = 0; const lat = [];
  (async () => { while (on) { const t = performance.now(); try { await fetch(`${base}/healthz`); } catch {} const d = performance.now() - t; lat.push(d); max = Math.max(max, d); await new Promise((r) => setTimeout(r, 100)); } })();
  return () => { on = false; lat.sort((a, b) => a - b); return { max: Math.round(max), p95: Math.round(lat[Math.floor(lat.length * 0.95)] || 0) }; };
}
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0); };
async function timed(fn) { const t = performance.now(); const out = await fn(); return { ms: performance.now() - t, out }; }
const results = [];
async function scenario(name, fn, { p95, max }) {
  const stop = pinger();
  const t0 = performance.now();
  const ms = await fn();
  const all = performance.now() - t0;
  const ping = stop();
  const line = { name, n: ms.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), max: Math.round(Math.max(...ms)), allMs: Math.round(all), pingMax: ping.max };
  results.push(line);
  console.log(`perf ${name}：${line.n}件 p50 ${line.p50}ms・p95 ${line.p95}ms・最長 ${line.max}ms（全体 ${line.allMs}ms・サーバーの返事の遅れ 最長 ${line.pingMax}ms）`);
  if (process.env.MCQ_PROF) {
    const m = await new Promise((r) => { srvProc.once("message", r); srvProc.send("prof"); });
    for (const [k, v] of m.prof) console.log(`   SQL 合計 ${Math.round(v.ms)}ms・${v.n}回・最長 ${Math.round(v.max)}ms：${k}`);
  }
  return { line, ok: line.p95 <= p95 && line.max <= max };
}

let failed = 0;
const fail = (m) => { failed++; console.log(`NG  ${m}`); };
try {
  // ---------- 準備：人・リスト・BALES の行（本番の量） ----------
  const USERS = Array.from({ length: N_USERS }, (_, i) => ({ email: `pf${String(i + 1).padStart(2, "0")}@test.local`, name: `試験 架電${String(i + 1).padStart(2, "0")}` }));
  for (const u of [ADMIN, ...USERS]) await call(u.email, "POST", "/api/register", { email: u.email, password: "test-pass-1", displayName: u.name });
  const A = ADMIN.email;
  const names = USERS.map((u) => u.name);
  //   30人とも MOCHICALL のインターン（メンバー設定の「MOCHICALLだけ」）。サーバーが名簿を覚える前（下の meta より前）に入れる
  await q(`INSERT INTO members (email, name, roles) SELECT e, n, '["mochicall"]'::jsonb FROM unnest($1::text[], $2::text[]) AS u(e, n)
    ON CONFLICT (email) DO UPDATE SET roles = EXCLUDED.roles`, [USERS.map((u) => u.email), names]);
  await call(A, "GET", "/api/mochica/bales/lists");   // BALES の表を作らせる
  await call(A, "GET", "/api/mccall/meta");            // 架電の表を作らせる
  await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
  const t0 = performance.now();
  //   主のリスト（BALES）3万行：1人1000行の所有。そのうち300行は kinbot で割り振った手持ち（assign_name）
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ('bales:main','主のリスト','done',$1, date_trunc('milliseconds', now()), 'bales')`,
    [JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }, { key: "callResult" }, { key: "lastLeadStageName" }])]);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, run_at, hot, assign_name, apo_p, data)
    SELECT 'bales:main', 'r' || i, (SELECT run_at FROM mochica_bales_lists WHERE list_key='bales:main'), 1 + (i % 3),
      CASE WHEN (i / $2) % 10 < ${Math.round((HOLD * N_USERS * 10) / MAIN_ROWS)} THEN ($1::text[])[1 + (i % $2)] ELSE NULL END, (i % 97) / 100.0,
      jsonb_build_object('companyName', '株式会社 試験' || i, 'companyTel1', '03-' || lpad((i % 10000)::text, 4, '0') || '-' || lpad((i / 10000)::text, 4, '0'),
        'operatorName', ($1::text[])[1 + (i % $2)], 'lastLeadStageName', (ARRAY['ナーチャリング','コネクト情報獲得','ジャッジ','新規'])[1 + (i % 4)],
        'callResult', (ARRAY['不在','受付ブロック','営業フォロー','資料送付'])[1 + (i % 4)], 'lastCalledAt', '2026-11-' || lpad((1 + i % 28)::text, 2, '0') || 'T10:00:00+09:00',
        'numberOfEmployees', (120 + i % 900)::text, 'address', '東京都千代田区試験町' || i, 'memo', repeat('メモの本文。', 40))
    FROM generate_series(0, ${MAIN_ROWS - 1}) i`, [names, N_USERS]);
  //   全リード統合（SF）のような大きいリスト10万行（本番は17万行）。主のリストではないが、同じ表に入っている
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ('sf:all','全リード統合','done','[]', date_trunc('milliseconds', now()) - interval '1 day', 'sf')`);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, run_at, hot, data)
    SELECT 'sf:all', 's' || i, (SELECT run_at FROM mochica_bales_lists WHERE list_key='sf:all'), 1, jsonb_build_object('companyName', '有限会社 統合' || i, 'companyTel1', '06-' || lpad((i % 10000)::text, 4, '0') || '-' || lpad((i / 10000)::text, 4, '0'), 'memo', repeat('統合の本文。', 60))
    FROM generate_series(0, ${BIG_ROWS - 1}) i`);
  //   架電のリスト：今日かけるリスト（トークあり）・BALES の保管・ふつうのリスト2本
  const lid = async (sql) => (await q(sql)).rows[0].id;
  const TID = await lid(`INSERT INTO mc_call_lists (name, members, created_by, today_src) VALUES ('今日かけるリスト（リスト管理）','{}','試験',true) RETURNING id`);
  const STOCK = await lid(`INSERT INTO mc_call_lists (name, members, stock, bales_key) VALUES ('BALES：主のリスト','{}',true,'bales:main') RETURNING id`);
  const L1 = await lid(`INSERT INTO mc_call_lists (name, members) VALUES ('ふつうのリスト1','{}') RETURNING id`);
  const L2 = await lid(`INSERT INTO mc_call_lists (name, members) VALUES ('ふつうのリスト2','{}') RETURNING id`);
  for (const l of [TID, L1, L2]) await call(A, "PUT", `/api/mccall/lists/${l}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
  //   リード：今日かけるリストに前の日までに入った分（手持ちの行）・保管の分・ふつうのリストの分
  const userArr = USERS.map((u) => u.email);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, hot, assigned_to, today_day, attempts, last_at, last_outcome)
    SELECT $1, 'bales', 'bales:main|r' || i, '株式会社 試験' || i, '03-' || lpad((i % 10000)::text, 4, '0') || '-' || lpad((i / 10000)::text, 4, '0'), 1 + (i % 3),
      ($2::text[])[1 + (i % ${N_USERS})], '2026-11-' || lpad((20 + i % 10)::text, 2, '0'), i % 5, now() - ((i % 40) || ' days')::interval, 'no_answer'
    FROM generate_series(0, 7499) i`, [TID, userArr]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, hot, attempts)
    SELECT $1, 'bales', 'bales:main|r' || i, '株式会社 試験' || i, '03-' || lpad((i % 10000)::text, 4, '0') || '-' || lpad((i / 10000)::text, 4, '0'), 1 + (i % 3), 0
    FROM generate_series(9000, 23999) i`, [STOCK]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, hot, attempts, next_at, next_why)
    SELECT CASE WHEN i % 2 = 0 THEN $1::int ELSE $2::int END, 'csv', 'c' || i, '合同会社 ふつう' || i, '045-' || lpad((i % 10000)::text, 4, '0') || '-0000', 1, i % 4,
      CASE WHEN i % 20 = 0 THEN now() + interval '2 hours' ELSE NULL END, CASE WHEN i % 20 = 0 THEN '不在のため' ELSE NULL END
    FROM generate_series(0, 9999) i`, [L1, L2]);
  await q(`UPDATE mc_call_leads SET research='{"status":"ok"}', research_at=now()`);
  const hasMql = (await q(`SELECT 1 FROM information_schema.columns WHERE table_name='mc_call_leads' AND column_name='mql'`)).rowCount > 0;
  if (hasMql) await q(`UPDATE mc_call_leads SET mql='{"ok":true,"v":2}'`);
  //   架電の記録5万件（電話番号つき）・相手が日時を指定した掛け直し300件・飛ばした記録500件
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, memo, created_at)
    SELECT c.id, c.list_id, ($1::text[])[1 + (g % ${N_USERS})], c.phone, CASE WHEN g % 7 = 0 THEN 'person' ELSE 'none' END,
      CASE WHEN g % 200 = 0 THEN 'apo' ELSE (ARRAY['no_answer','absent','reception','ng'])[1 + (g % 4)] END, '試験のメモ', now() - ((g % 90) || ' days')::interval - ((g % 600) || ' minutes')::interval
    FROM generate_series(0, 49999) g JOIN mc_call_leads c ON c.id = 1 + (g * 7919) % 32500`, [userArr]);
  await q(`UPDATE mc_call_logs SET customer_quote='明日の10時にお願いします', next_at = now() + ((id % 48) || ' hours')::interval WHERE id IN (SELECT min(id) FROM mc_call_logs GROUP BY lead_id ORDER BY 1 LIMIT 300)`).catch((e) => console.log("（掛け直しの列なし）", e.message));
  await q(`INSERT INTO mc_call_skips (lead_id, list_id, caller) SELECT 1 + (g * 31) % 32500, $2, ($1::text[])[1 + (g % ${N_USERS})] FROM generate_series(0, 499) g`, [userArr, TID]);
  //   DOC の架電先5万件（「DOC でも同じ番号」を探すときに読む）
  const DOCL = await lid(`INSERT INTO call_lists (name) VALUES ('DOC のリスト') RETURNING id`);
  await q(`INSERT INTO call_targets (list_id, company, phone) SELECT $1, '株式会社 DOC' || g, '0' || (3 + g % 7) || '-' || lpad((g % 10000)::text, 4, '0') || '-1111' FROM generate_series(0, 49999) g`, [DOCL]);
  await q(`ANALYZE`);
  console.log(`準備：BALES ${MAIN_ROWS + BIG_ROWS}行・リード ${(await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count}件・記録 ${(await q(`SELECT count(*) FROM mc_call_logs`)).rows[0].count}件（${Math.round((performance.now() - t0) / 1000)}秒）`);

  if (process.env.MCQ_DEBUG) {
    const u = USERS[0];
    const t = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent("bales:main")}/today?col=operatorName&val=${encodeURIComponent(u.name)}`);
    console.log("today", JSON.stringify(t).slice(0, 1500));
    const D = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
    for (const [k, w] of Object.entries({ all: "true", asg: "r.assign_name = $1", run: "r.run_at = l.run_at", mcu: `NOT ${D.BALES_MCU}`, out: `NOT ${D.BALES_OUT}`, call: D.BALES_STG.call, dup: "r.dup_of IS NULL", ng: "r.ng IS NOT TRUE" }))
      console.log("dbg", k, (await q(`SELECT count(*) FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key WHERE r.list_key='bales:main' AND r.assign_name = $1 AND ${w.replace(/(^|[^.\w])(data|sf)(->)/g, "$1r.$2$3")}`, [u.name]).catch((e) => ({ rows: [{ count: e.message }] }))).rows[0].count);
    const j = await call(u.email, "GET", "/api/mccall/queue");
    console.log("queue", JSON.stringify({ ...j, items: (j.items || []).length }).slice(0, 800));
    throw new Error("MCQ_DEBUG のためここで止めます");
  }
  // ---------- 1. 朝いっせいに「かける」を開く（今日の分をまだ作っていない） ----------
  const qOf = async (u) => { const r = await timed(() => call(u.email, "GET", "/api/mccall/queue")); return r; };
  let first = [];
  const s1 = await scenario("朝：30人がいっせいに「かける」を開く（今日の分をここで作る）", async () => {
    first = await Promise.all(USERS.map((u) => qOf(u)));
    return first.map((x) => x.ms);
  }, { p95: 60000, max: 90000 });
  const empty = first.filter((x) => !(x.out.items || []).length).length;
  if (empty) fail(`朝に「かける」が空の人が ${empty}人（${JSON.stringify(first.find((x) => !(x.out.items || []).length).out).slice(0, 300)}）`);
  else console.log(`ok  30人とも「かける」に会社が出た（1人目 ${first[0].out.items.length}社・今日の分 ${first[0].out.today ? first[0].out.today.n : "なし"}件）`);
  if (!s1.ok) fail("朝の「かける」が遅すぎる");

  // ---------- 2. 1件かけるたびの読み直し（今日の分はもうある） ----------
  const s2 = await scenario("かけるたび：30人が同時に「かける」を読み直す（3回）", async () => {
    const ms = [];
    for (let k = 0; k < 3; k++) ms.push(...(await Promise.all(USERS.map((u) => qOf(u)))).map((x) => x.ms));
    return ms;
  }, { p95: 8000, max: 15000 });
  if (!s2.ok) fail("読み直しの「かける」が遅すぎる");
  const s2b = await scenario("1人だけが「かける」を読み直す（ほかの人はいない）", async () => {
    const ms = []; for (let k = 0; k < 5; k++) ms.push((await qOf(USERS[k])).ms); return ms;
  }, { p95: 1500, max: 3000 });
  if (!s2b.ok) fail("1人の「かける」が遅すぎる");

  // ---------- 3. 会社を開く（先読みと開くので1件につき2回） ----------
  const s3 = await scenario("30人が同時に会社を開く（先読み＋開く）", async () => {
    const ms = [];
    const one = async (u, i) => { const it = first[i].out.items || []; for (const x of it.slice(0, 2)) ms.push((await timed(() => call(u.email, "GET", `/api/mccall/leads/${x.id}${x === it[1] ? "?lock=1" : ""}`))).ms); };
    await Promise.all(USERS.map(one));
    return ms;
  }, { p95: 8000, max: 15000 });
  if (!s3.ok) fail("会社を開くのが遅すぎる");

  // ---------- 4. 画面が60秒ごとに読む指定再架電・追いかけ ----------
  const s4 = await scenario("30人が同時に指定再架電・追いかけを読む（60秒ごとの読み込み）", async () => {
    const ms = [];
    await Promise.all(USERS.map(async (u) => { ms.push((await timed(() => call(u.email, "GET", "/api/mccall/callbacks"))).ms); ms.push((await timed(() => call(u.email, "GET", "/api/mccall/followups"))).ms); }));
    return ms;
  }, { p95: 8000, max: 15000 });
  if (!s4.ok) fail("指定再架電・追いかけが遅すぎる");

  // サーバーの返事が止まった時間（どれかの場面で 1 秒を超えたら、ほかの人の画面も止まっている）
  const worst = Math.max(...results.map((r) => r.pingMax));
  if (worst > 1500) fail(`サーバーが ${worst}ms 返事をしない時間があった（ほかの人の画面も止まる）`);
  else console.log(`ok  サーバーの返事の遅れは最長 ${worst}ms`);
} catch (e) { failed++; console.log("NG ", e.stack || e.message); }
finally {
  console.log(failed ? `\n${failed}件 NG` : "\nすべて ok");
  await pool.end().catch(() => {});
  const gone = new Promise((r) => { dbProc.once("exit", r); setTimeout(r, 15000); });
  stopAll(); await gone;
  process.exit(failed ? 1 : 0);
}
