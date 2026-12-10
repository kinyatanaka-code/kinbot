// 毎朝の補充を人の間で公平に配るかを、本物のサーバーと DB（PGlite）で確かめる（2026-12-10 福井さん「リストの均等化と接続率、アポ率の最大化」）
//   確かめること：3人が順に開いても同じ件数・同じ質／交互に配る／今日の分は1本の並び／選び方の API はやめた／重さ
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcfair_db_test.mjs



import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCFAIR_PORT || 8433), PG_PORT = PORT + 10000;

// ---------- 外への通信を断る ----------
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
const SEARCH = /(^|\.)(search\.yahoo\.co\.jp|duckduckgo\.com|bing\.com)$/;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  if (SEARCH.test(url.hostname)) return new Promise(() => {});
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
// 餌取チーム＝森・内藤・趙／斎藤チーム＝大沢（名簿の既定のチーム）
const MORI = "mori@test.local", NAITO = "naito@test.local", CHO = "cho@test.local", OSAWA = "osawa@test.local";
const USERS = [ADMIN, { email: MORI, name: "森 康晴" }, { email: NAITO, name: "内藤 頼郁亜" }, { email: CHO, name: "彩娟 趙" }, { email: OSAWA, name: "瑛太 大沢" }];
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "1200", MCCALL_RESEARCH_CONC: "1",
});

// ---------- 手元のデータベース（PGlite・メモリの中だけ） ----------
const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch {
  console.error(`PGlite が見つかりません（${pgDir}）。先に  cd dev/demo && npm install  を実行するか、MCCALL_TEST_PGLITE で場所を教えてください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();

// ---------- 本物のサーバーを起動 ----------
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = console.log; console.log = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
console.log = quiet;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);
const { WHY_HUMAN } = await import(pathToFileURL(path.join(ROOT, "server", "mccadence.js")).href);

const jar = {};
async function raw(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  return { status: r.status, j };
}
async function call(who, method, url, body) { const r = await raw(who, method, url, body); if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.j).slice(0, 300)}`); return r.j; }
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); }
}

// ---------- 準備 ----------
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
//   MOCHICALL の表（mc_call_leads など）は、最初のリストを作るときにできる
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "GET", "/api/mochica/bales/lists");
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const P3 = ["森 康晴", "内藤 賴郁亜", "趙 彩娟"];
// 未割り振り（所有者も担当も空）の会社 POOL 件。アポ確率は番号の小さい順に高い
const POOL = Number(process.env.MCFAIR_POOL || 1800);
const K = (i) => `u${String(i).padStart(4, "0")}`;
const P = (i) => 0.06 - i * 0.00003;
for (let s = 1; s <= POOL; s += 300) {
  const ks = [], ds = [], ps = [];
  for (let i = s; i < s + 300 && i <= POOL; i++) { ks.push(K(i)); ds.push(JSON.stringify({ companyName: `株式会社 ${K(i)}商事`, companyTel1: `03-2${String(i).padStart(3, "0").slice(-3)}-${String(i).padStart(4, "0")}`, operatorName: "" })); ps.push(P(i)); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p) SELECT $1, k, d::jsonb, $2, 1, p FROM unnest($3::text[], $4::text[], $5::real[]) AS t(k, d, p)`, [LK, run, ks, ds, ps]);
}
// 3人とも昨日は今日の分を作っていた（＝ふだん動いている人）
const yday = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, info JSONB, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, owner_key, day))`);   // サーバーは最初に今日の分を作るときに表を作るので、先に同じ形で作っておく
for (const m of P3) await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}')`, [LK, `operatorName|${m}`, yday]);
const enc = encodeURIComponent;
const rebuild = (owner) => call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
const heldBy = async (m) => (await q(`SELECT r.row_key AS k, r.apo_p AS p FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.assign_name = $2`, [LK, m])).rows;
const stat = (rows) => ({ n: rows.length, p: rows.reduce((t, x) => t + Number(x.p), 0) });

const got = {};
await t("朝：3人が順に開くと、1人目は3人おき・2人目は2人おき・3人目は残りから取る", async () => {
  for (const m of P3) { const j = await rebuild(m); got[m] = { info: j }; }
  assert.equal(got[P3[0]].info.fair_n, 3); assert.equal(got[P3[1]].info.fair_n, 2); assert.equal(got[P3[2]].info.fair_n, 1);
});
await t("3人とも300件ずつ・見込みアポ（アポ確率の合計）がそろう", async () => {
  const s = []; for (const m of P3) s.push(stat(await heldBy(m)));
  console.log(`    ${P3.map((m, i) => `${m} ${s[i].n}件・見込み ${s[i].p.toFixed(2)}`).join("／")}`);
  for (const x of s) assert.equal(x.n, 300);
  const v = s.map((x) => x.p); assert.ok(Math.max(...v) / Math.min(...v) < 1.01, `差が1%未満（${(Math.max(...v) / Math.min(...v)).toFixed(3)}倍）`);
});
await t("交互に配っている（1人目は1・4・7…番目、2人目は2・5・8…番目）", async () => {
  const a = new Set((await heldBy(P3[0])).map((x) => x.k)), b = new Set((await heldBy(P3[1])).map((x) => x.k)), c = new Set((await heldBy(P3[2])).map((x) => x.k));
  for (let i = 1; i <= 30; i++) { const who = a.has(K(i)) ? 0 : b.has(K(i)) ? 1 : c.has(K(i)) ? 2 : -1; assert.equal(who, (i - 1) % 3, `${K(i)} は ${P3[(i - 1) % 3]} に`); }
});
await t("今日の分は アポ確率の高い順（1本の並び）で、選び方の名残（mode）を持たない", async () => {
  const r = (await q(`SELECT info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day <> $3`, [LK, `operatorName|${P3[0]}`, yday])).rows[0].info;
  assert.equal(r.mode, undefined); assert.equal(r.mode_label, undefined);
  const ord = r.order.map((s) => s.split("|").pop());
  assert.deepEqual(ord.slice(0, 5), [K(1), K(4), K(7), K(10), K(13)]);
});
await t("選び方を変える API はやめた（410）・優先順位は引き継ぎの順だけ", async () => {
  const r = await raw(A, "POST", "/api/mccall/today-mode", { member: P3[0], mode: "full" }); assert.equal(r.status, 410);
  const g = await call(A, "GET", "/api/mccall/today-mode"); assert.equal(g.off, true);
  const p = await call(A, "GET", "/api/mccall/alloc-prio"); assert.equal(p.modes, undefined); assert.ok(p.handover);
  const s = await call(A, "PUT", "/api/mccall/alloc-prio", { handover: p.handover }); assert.ok(s.ok);
});
await t("重さ：1人分の作り直し（候補 " + POOL + " 件）", async () => {
  await q(`UPDATE mochica_bales_rows SET assign_name = NULL WHERE list_key = $1 AND assign_name = $2`, [LK, P3[0]]);
  await q(`DELETE FROM mochica_bales_hold WHERE member = $1`, [P3[0]]);
  const t0 = Date.now(); const j = await rebuild(P3[0]); const ms = Date.now() - t0;
  console.log(`    作り直し ${ms}ms（補充 ${j.refilled}件・${j.fair_n}人おき）`);
  assert.ok(ms < 15000, "PGlite でも15秒以内");
});

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
