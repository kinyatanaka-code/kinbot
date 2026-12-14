// データの作り直し（段階0）の流れの試験（2026-12-13）：本物のサーバー＋手元の PGlite で、管理者の API と道具を通す
//   確かめること：管理者だけ読める／昼（夜の窓の外）は新しく作らず断る・force で作る／結果が控えに残る／新旧の会社の数・新しくつながった組・
//   分かれた会社・除外した鍵・hold と handoff の食い違いが、仕込んだデータのとおりに出る／2回目は控えを返す。
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcrebuild_flow_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCREBUILD_TEST_PORT || 8451), PG_PORT = PORT + 10000;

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

const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_|^MC_MEDIA/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
const jstMin = () => { const j = new Date(Date.now() + 9 * 3600e3); return j.getUTCHours() * 60 + j.getUTCMinutes(); };
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_QUALITY_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0", MC_MEDIA_OFF: "1",
  MCCALL_NIGHT_START: hm(jstMin() + 240), MCCALL_NIGHT_END: hm(jstMin() + 300),   // 昼（窓の外）にしておく
});

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 5).join("\n    ")}`); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, step = 300) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } };

const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const db = await PGlite.create();
await new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 }).start();
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = () => {}; console.warn = () => {}; console.error = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await sleep(500); }
await sleep(3000);
console.log = quiet.log; console.error = quiet.error;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => Promise.race([pool.query(s, p), new Promise((_, rej) => setTimeout(() => rej(new Error("SQL が20秒で返りません: " + String(s).slice(0, 80))), 20000))]);
const jar = {};
async function call(who, method, url, body, { ok = true } = {}) {
  const r = await realFetch(base + url, { signal: AbortSignal.timeout(20000), method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
const soft = (who, method, url, body) => call(who, method, url, body, { ok: false });
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");

// ---------- データを仕込む ----------
const LK = "bales:試験リスト";
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, count, total, got) VALUES ($1,'試験リスト','bales','done', now(), 8, 8, 8)`, [LK]);
const rows = [
  ["r1", "東京商事株式会社", "03-1111-2222", "https://www.tokyo.example.jp/"], ["r2", "トウキョウ商事", "03-1111-2222", ""],
  ["r3", "甲製作所", "", "https://kou.example.jp/a"], ["r4", "甲ホールディングス", "", "https://www.kou.example.jp/b"],
  ["r5", "A社", "0120-000-001", ""], ["r6", "B社", "0120-000-001", ""], ["r7", "C社", "0120-000-001", ""], ["r8", "孤立商店", "06-2222-3333", ""],
];
for (const [k, co, tel, url] of rows) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK, k, JSON.stringify({ companyName: co, companyTel1: tel, companyUrl: url })]);
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
await q(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) VALUES ($1,'r1','田中','test')`, [LK]);
await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email) VALUES ($1,'r2','山田','y@test.local')`, [LK]);


// ---------- 試験 ----------
await t("管理者だけが読める", async () => {
  assert.equal((await soft(U, "GET", "/api/mccall/rebuild-check")).status, 403);
  assert.equal((await call(A, "GET", "/api/mccall/rebuild-check")).ok, true);
});
await t("昼（窓の外）は新しく作らず、前回の結果が無いと「夜に作る」と返す", async () => {
  const r = await call(A, "GET", "/api/mccall/rebuild-check?fresh=1");
  assert.equal(r.ready, false); assert.equal(r.job.running, false); assert.match(r.note, /夜の窓/);
});
let res;
await t("force で作る：結果が出る", async () => {
  await call(A, "GET", "/api/mccall/rebuild-check?fresh=1&force=1");
  const r = await until(async () => { const x = await call(A, "GET", "/api/mccall/rebuild-check"); return x.ready ? x : null; });
  assert.ok(r, "結果が出ませんでした"); res = r.result;
});
await t("新旧の会社の数：旧 5社（東京＋トウキョウ／甲／甲HD／A+B+C の鎖／孤立）・新 7社", async () => {
  // 旧：{r1,r2} {r3} {r4} {r5,r6,r7} {r8} = 5。新：{r1,r2} {r3} {r4} {r5} {r6} {r7} {r8} = 7
  //   （2026-12-14 段階2の決まり：ドメインは会社名も同じときだけ同じ会社。甲製作所と甲ホールディングスは名前が違うので、まとめずに関係として残す）
  assert.equal(res.rows, 8);
  assert.equal(res.old.companies, 5); assert.equal(res.new.companies, 7); assert.equal(res.diff, 2);
});
await t("甲製作所と甲ホールディングスはつながず、ドメインの関係（グループ）として残る／分かれた鎖／除外した電話", async () => {
  assert.equal(res.newlyJoinedPairs, 0);
  assert.equal(res.relations.total, 1); assert.equal(res.relations.byKind["グループ"], 1);
  assert.equal(res.split.oldCompanies, 1);
  assert.equal(res.excludedKeys.byKind["電話"], 1);
});
await t("hold と handoff が別の人を指している会社：新旧とも1社（東京商事）", async () => {
  assert.equal(res.holdHandoff.new.holdVsHandoffDiffer, 1);
  assert.equal(res.holdHandoff.new.samples[0].hold[0], "田中"); assert.equal(res.holdHandoff.new.samples[0].handoff[0], "山田");
  assert.equal(res.holdHandoff.oneCompanyOnePerson, false);
});
await t("控えが DB に残り、2回目（fresh なし）は作り直さず控えを返す", async () => {
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_rebuild_check`)).rows[0].n, 1);
  const r = await call(A, "GET", "/api/mccall/rebuild-check");
  assert.equal(r.ready, true); assert.equal(r.job.running, false); assert.equal(r.note, "");
});
await t("管理者でない人の道具（mcApi）は断られる／管理者は道具の名前で呼べる", async () => {
  const M = await import(pathToFileURL(path.join(ROOT, "server", "mcshobomcp.js")).href);
  assert.ok(M.SHOBO_TOOLS.some((x) => x.name === "mochicall_rebuild_check"));
  const r = await M.shoboMcpCall("mochicall_rebuild_check", {}, { user: A, isAdmin: true });
  assert.equal(r.ready, true); assert.equal(r.result.new.companies, 7);
  await assert.rejects(() => M.shoboMcpCall("mochicall_rebuild_check", {}, { user: U }), /管理者/);
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
