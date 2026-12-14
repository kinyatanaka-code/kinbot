// 今日の分の日中の補充の試験（2026-12-08 福井さん「日中に補充しなおす仕組みを構築して」「今日かけるは200件に」）。決まりは server/db.js mcBalesTodayTopUp・server/mccall.js maybeTopUp
//   確かめること：今日の分は200件／残りが60件を切ると足す（入れた会社は動かさない・重ならない）／手持ちが尽きたら足せない／1日4回まで
//   使い方：node dev/mctodaymix_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
process.env.MC_TOPUP_GAP_MS = "1";   // 残りを数える間隔を短くする（本番は3分）
process.env.MC_TODAY_N = "100";   // 今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8402), PG_PORT = PORT + 10000;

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
process.env.MC_MUST_OFF ??= "1";   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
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

const { pickByMix, cleanMix, mixKeyOk, rowsOf } = await import(pathToFileURL(path.join(ROOT, "server", "mctodaymix.js")).href);

// ---------- 準備 ----------
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "既存のトーク" }] });
await call(A, "GET", "/api/mochica/bales/lists");
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const OWN = "森 康晴", OWN2 = "内藤 賴郁亜", ALL = "*";
const ins = (k, owner, p, hot) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 ${k}商事`, companyTel1: `03-1${String(k.charCodeAt(0)).padStart(3, "0")}-${k.slice(1).padStart(4, "0")}`, operatorName: owner }), run, hot, owner, p]);
// 森さんの手持ち130件：m001〜m030 ホット・m031〜m070 ウォーム・m071〜m130 コールド。アポ確率は番号の小さい順に高い
const K = (i) => `m${String(i).padStart(3, "0")}`;
for (let i = 1; i <= 260; i++) await ins(K(i), OWN, (300 - i * 0.001), i <= 30 ? 3 : i <= 70 ? 2 : 1);
for (let i = 1; i <= 5; i++) await ins(`n00${i}`, OWN2, 0.05, 2);
const sk = (k) => `${LK}|${k}`, enc = encodeURIComponent, MQ = "/api/mccall/today-mix";
const today = async (owner = OWN) => { const r = (await q(`SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, owner])).rows[0]; return { keys: new Set(r.keys), info: r.info }; };
const rebuild = (owner = OWN) => call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
const has = (keys, a, b) => { for (let i = a; i <= b; i++) if (!keys.has(K(i))) return `${K(i)} が無い`; return ""; };
const wait = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 300)); } };
await t("今日の分は200件で作られる（手持ち260件から）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue"); assert.equal(j.today.n, 200);
  const { keys, info } = await today(); assert.equal(keys.size, 200); assert.equal(info.topups || 0, 0);
});
await t("残りが60件以上あるうちは足さない", async () => {
  await call(MORI, "GET", "/api/mccall/queue"); await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await today()).keys.size, 200);
});
await t("かけ進めて残りが60件を切ると、足りない分を手持ちから足す（入れた会社は残り・重ならない）", async () => {
  const before = (await today()).keys;
  // 今日の分のうち150件を「今日かけた（次の時刻なし）」にする → 残り50件
  const ids = (await q(`SELECT id FROM mc_call_leads WHERE today_day IS NOT NULL AND assigned_to = $1 ORDER BY id LIMIT 150`, [MORI])).rows.map((r) => r.id);
  assert.equal(ids.length, 150);
  await q(`UPDATE mc_call_leads SET last_at = now() WHERE id = ANY($1::int[])`, [ids]);
  await call(MORI, "GET", "/api/mccall/queue");
  const got = await wait(async () => { const x = await today(); return x.keys.size > 200 ? x : null; });
  assert.ok(got, "足された");
  assert.equal(got.keys.size, 260, "手持ち260件のうち、まだ入れていない60件が足される"); assert.equal(got.info.topups, 1); assert.equal(got.info.n, 260);
  for (const k of before) assert.ok(got.keys.has(k), "入れていた会社は残る");
});
await t("足した分は、次に「かける」を読むと出る", async () => {
  const j = await wait(async () => { const r = await call(MORI, "GET", "/api/mccall/queue"); return r.today && r.today.n === 260 ? r : null; });
  assert.ok(j, "今日の分が260件になる");
  const n = (await q(`SELECT count(*)::int AS n FROM mc_call_leads WHERE today_day IS NOT NULL AND assigned_to = $1 AND NOT done`, [MORI])).rows[0].n; assert.equal(n, 260);
});
await t("手持ちが尽きたら、それ以上は足せない（回数は増えない）", async () => {
  const ids = (await q(`SELECT id FROM mc_call_leads WHERE today_day IS NOT NULL AND assigned_to = $1 AND last_at IS NULL ORDER BY id LIMIT 100`, [MORI])).rows.map((r) => r.id);
  await q(`UPDATE mc_call_leads SET last_at = now() WHERE id = ANY($1::int[])`, [ids]);
  await call(MORI, "GET", "/api/mccall/queue"); await new Promise((r) => setTimeout(r, 2500));
  const x = await today(); assert.equal(x.keys.size, 260); assert.equal(x.info.topups, 1);
});

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
