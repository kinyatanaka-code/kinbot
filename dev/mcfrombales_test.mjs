// from-bales（BALES から写す）と from-bales-assign（割り振り）を直接たたく試験。取り込んだ列・件数・重複の判定が Lead 経由でも前と同じことを確かめる
// 使い方：MCCALL_TEST_PGLITE=（PGlite の場所） node dev/mcfrombales_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8398, PG_PORT = 18398;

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
  // 企業調査の Web 検索は返事をしない（調べ終わらない会社を作り、「調査中でも出る」ことを確かめる）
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
const MORI_U = { email: "mori@test.local", name: "森 康晴" }, NAITO_U = { email: "naito@test.local", name: "内藤 頼郁亜" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_RESEARCH_DAILY: "1200", MCCALL_RESEARCH_CONC: "1",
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
const quiet = console.log; console.log = () => {};   // サーバーの起動ログは試験の結果を読みにくくするので止める
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
console.log = quiet;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

// ---------- 呼び出しの道具 ----------
const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${t.slice(0, 300)}`);
  return j;
}
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${e.message.split("\n").join("\n    ")}`); }
}


// ---------- 準備 ----------
for (const u of [ADMIN, MORI_U, NAITO_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email, NAITO = NAITO_U.email;
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
await call(A, "GET", "/api/mccall/lists");          // MOCHICALL の表を作らせる
const LB = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ($1,'試験のリスト','done','[]',now(),null)`, [LB]);
const SFID = "00Qabcdefghijklm";
//   [行, 会社名, 電話, 担当者, hot, SF リード ID]
const ROWS = [["r1", "株式会社 試験アルファ", "03-5600-0001", "山田", 3, SFID], ["r2", "株式会社 試験ベータ", "03-5600-0002", "", 2, null], ["r3", "株式会社 試験ガンマ", "03-5600-0003", "鈴木", 0, null]];
let seq = 0;
for (const [k, cn, tel, nm, hot, lid] of ROWS)
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, seq, hot, sf) SELECT $1,$2,$3,run_at,$4,$5,$6::jsonb FROM mochica_bales_lists WHERE list_key=$1`,
    [LB, k, JSON.stringify({ companyName: cn, companyTel1: tel, targetName: nm }), seq++, hot, lid ? JSON.stringify({ lead: { id: lid } }) : null]);
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "写し先1", members: [MORI, NAITO] })).id;
const L2 = (await call(A, "POST", "/api/mccall/lists", { name: "写し先2", members: [MORI, NAITO] })).id;
const lead = async (sk) => (await q(`SELECT * FROM mc_call_leads WHERE src='bales' AND src_key=$1`, [sk])).rows[0];

await t("from-bales：3件入る。会社名・電話・担当者・SF リード ID・ホット度が行のとおり入る", async () => {
  const r = await call(A, "POST", `/api/mccall/lists/${L1}/from-bales`, { listKey: LB });
  assert.equal(r.added, 3, JSON.stringify(r)); assert.equal(r.dup, 0);
  const a = await lead(`${LB}|r1`);
  assert.equal(a.company, "株式会社 試験アルファ"); assert.equal(a.phone, "03-5600-0001"); assert.equal(a.person, "山田");
  assert.equal(a.sf_lead_id, SFID); assert.equal(a.hot, 3); assert.equal(a.list_id, L1); assert.equal(a.assigned_to, null);
  assert.equal((await lead(`${LB}|r2`)).sf_lead_id, null);
});
await t("from-bales：もう一度押しても増えない（同じ行は対象から外れる）", async () => {
  const before = +(await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count;
  const r = await call(A, "POST", `/api/mccall/lists/${L1}/from-bales`, { listKey: LB });
  assert.equal(r.added, 0); assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count, before);
});
await t("from-bales：同じ会社が別の行にあれば重複で入らない（会社名＋電話）", async () => {
  const LB2 = "bales:試験2";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ($1,'試験のリスト2','done','[]',now(),null)`, [LB2]);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, seq, hot) SELECT $1,'x1',$2,run_at,0,1 FROM mochica_bales_lists WHERE list_key=$1`, [LB2, JSON.stringify({ companyName: "株式会社 試験アルファ", companyTel1: "03-5600-0001" })]);
  const r = await call(A, "POST", `/api/mccall/lists/${L2}/from-bales`, { listKey: LB2 });
  assert.equal(r.added, 0, JSON.stringify(r)); assert.equal(r.dup, 1);
});
await t("from-bales-assign：新しい行は交互に配って入れ、すでにあるものは担当だけ付け替える", async () => {
  const LB3 = "bales:試験3";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ($1,'試験のリスト3','done','[]',now(),null)`, [LB3]);
  for (const [k, cn, tel, hot] of [["a1", "株式会社 試験デルタ", "03-5700-0001", 3], ["a2", "株式会社 試験イプシロン", "03-5700-0002", 2]])
    await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, seq, hot) SELECT $1,$2,$3,run_at,0,$4 FROM mochica_bales_lists WHERE list_key=$1`, [LB3, k, JSON.stringify({ companyName: cn, companyTel1: tel, targetName: "田中" }), hot]);
  const r = await call(A, "POST", "/api/mccall/from-bales-assign", { listKey: LB3, rowKeys: ["a1", "a2"], listId: L2, members: [MORI, NAITO] });
  assert.equal(r.added, 2, JSON.stringify(r));
  const a1 = await lead(`${LB3}|a1`), a2 = await lead(`${LB3}|a2`);
  assert.equal(a1.assigned_to, MORI); assert.equal(a2.assigned_to, NAITO); assert.equal(a1.person, "田中"); assert.equal(a1.hot, 3);
  const r2 = await call(A, "POST", "/api/mccall/from-bales-assign", { listKey: LB3, rowKeys: ["a1"], listId: L2, members: [NAITO] });
  assert.equal(r2.added, 0); assert.equal(r2.moved, 1); assert.equal((await lead(`${LB3}|a1`)).assigned_to, NAITO);
});

console.log(`\n${n}件 ok・${failed}件 NG`);
await pool.end(); process.exit(failed ? 1 : 0);
