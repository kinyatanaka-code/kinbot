// かけられるリストを MOCHICALL に入れる（2026-11-30 福井さん）の試験
//   1. 数える：架けるリスト（流れの st 4 以上）で MOCHICALL に無い行だけ（架けるリストの外・もう入っている行は数えない）
//   2. 入れる：元のリストごとの保管のリストへ。同じ会社がもう MOCHICALL にあれば入れず、覚えて数から外す
//   3. もう一度押しても増えない・インサイドは使えない
// 使い方：MCCALL_TEST_PGLITE=C:/Users/shofu/kinbot-demo/dev/demo node dev/mccallable_import_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8397, PG_PORT = 18397;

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
for (const u of [ADMIN, MORI_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email;
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
await call(A, "GET", "/api/mccall/lists");          // MOCHICALL の表を作らせる
//   流れの印は手で入れる（数え直しが走らないように、数えた時刻も今にしておく）
await q(`CREATE TABLE IF NOT EXISTS mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, icp SMALLINT, band TEXT, drop TEXT, uni BOOLEAN, PRIMARY KEY (list_key, row_key))`);
await q(`CREATE TABLE IF NOT EXISTS mc_flow_meta (id INT PRIMARY KEY, made_at TIMESTAMPTZ, n INT, ms INT, cfg_at TIMESTAMPTZ)`);
await q(`INSERT INTO mc_flow_meta (id, made_at, n, ms) VALUES (1, now(), 0, 0) ON CONFLICT (id) DO UPDATE SET made_at = now()`);
const LB = "bales:全部", LC = "csv:統合";
for (const [lk, name, src] of [[LB, "すべてのリード", null], [LC, "全リード統合_試験", "csv"]])
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, src) VALUES ($1,$2,'done','[]',now(),$3)`, [lk, name, src]);
//   [リスト, 行, 会社名, 電話, 流れの段]
const ROWS = [
  [LB, "b1", "株式会社 試験アルファ", "03-5500-0001", 4],   // 入る（架けるリスト＝st 4 以上）
  [LB, "b2", "株式会社 試験ベータ", "03-5500-0002", 5],     // 入る
  [LB, "b3", "株式会社 試験ガンマ", "03-5500-0003", 1],     // 架けるリストの外 → 数えない
  [LB, "b4", "株式会社 試験デルタ", "03-5500-0004", 4],     // もう MOCHICALL にある（同じ行）→ 数えない
  [LC, "c1", "株式会社 試験イプシロン", "03-5500-0005", 4], // CSV のリスト → 新しい保管のリストに入る
  [LC, "c2", "株式会社 試験ゼータ", "03-5500-0006", 4],     // 同じ会社が別の取り込みで MOCHICALL にある → 入れず、覚える
];
let seq = 0;
for (const [lk, k, cn, tel, st] of ROWS) {
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, seq) SELECT $1,$2,$3,run_at,$4 FROM mochica_bales_lists WHERE list_key=$1`, [lk, k, JSON.stringify({ companyName: cn, companyTel1: tel }), seq++]);
  await q(`INSERT INTO mc_flow_rows (list_key, row_key, st) VALUES ($1,$2,$3)`, [lk, k, st]);
}
//   すでに MOCHICALL にあるリード（b4 は同じ行・ゼータは CSV からの別の取り込み）
const L0 = (await call(A, "POST", "/api/mccall/lists", { name: "今のリスト", members: [MORI] })).id;
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,'株式会社 試験デルタ','03-5500-0004')`, [L0, `${LB}|b4`]);
await call(A, "POST", `/api/mccall/lists/${L0}/from-csv`, { rows: [{ company: "株式会社 試験ゼータ", phone: "03-5500-0006" }] });

const waitDone = async () => { for (let i = 0; i < 120; i++) { const s = await call(A, "GET", "/api/mccall/callable-import"); if (!s.running) return s; await new Promise((r) => setTimeout(r, 500)); } throw new Error("終わりませんでした"); };

await t("インサイドは数も見られない・押せない（管理者だけ）", async () => {
  await assert.rejects(call(MORI, "GET", "/api/mccall/callable-import"), /403/);
  await assert.rejects(call(MORI, "POST", "/api/mccall/callable-import", {}), /403/);
});
await t("数える：架けるリスト（st 4 以上）で MOCHICALL に無い行だけ（ゼータは押すまで分からないので数に入る）", async () => {
  const s = await call(A, "GET", "/api/mccall/callable-import");
  assert.equal(s.n, 4, JSON.stringify(s.missing));
  const by = Object.fromEntries(s.missing.map((x) => [x.list_key, x.n]));
  assert.deepEqual(by, { [LB]: 2, [LC]: 2 });
});
let S;
await t("入れる：3件入れ、同じ会社が入っている1件は入れない", async () => {
  await call(A, "POST", "/api/mccall/callable-import", {});
  S = await waitDone();
  assert.equal(S.last.added, 3, JSON.stringify(S.last)); assert.equal(S.last.dup, 1); assert.equal(S.last.banned, 0); assert.ok(!S.last.error, S.last.error);
});
await t("入れ先：元のリストごとの保管のリスト（だれの「かける」にも出ない）", async () => {
  const r = (await q(`SELECT c.src_key, l.stock, l.bales_key, l.name FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.src_key LIKE ANY($1) ORDER BY 1`, [[`${LB}|%`, `${LC}|%`]])).rows;
  const added = r.filter((x) => x.stock);
  assert.deepEqual(added.map((x) => x.src_key).sort(), [`${LB}|b1`, `${LB}|b2`, `${LC}|c1`].sort());
  assert.ok(added.every((x) => x.bales_key === x.src_key.split("|")[0]), JSON.stringify(added));
  assert.ok(added.some((x) => /全リード統合_試験/.test(x.name)), JSON.stringify(added));
});
await t("入れたあとは「入っていない」が0件・外した1件は「同じ会社が入っている」で数える", async () => {
  const s = await call(A, "GET", "/api/mccall/callable-import");
  assert.equal(s.n, 0, JSON.stringify(s.missing)); assert.equal(s.skipped.dup, 1);
});
await t("もう一度押しても増えない", async () => {
  const before = +(await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count;
  await call(A, "POST", "/api/mccall/callable-import", {}); const s = await waitDone();
  assert.equal(s.last.added, 0); assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count, before);
});

console.log(`\n${n}件 ok・${failed}件 NG`);
await pool.end(); process.exit(failed ? 1 : 0);
