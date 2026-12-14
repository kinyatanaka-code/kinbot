// 自分のかけるリストを作り直す試験（2026-12-10 福井さん「かけるリストの割り振り直しをインターン生の MOCHICALL 画面からできるように」）。
//   決まりは server/mccall.js の /api/mccall/today/rebuild。
//   確かめること：本人が作り直せる／作り直した中身がすぐ「かける」に出る／ほかの人の分は動かない／10分に1回まで／所有者が結びつかない人は理由を返す／重さ
//   使い方：node dev/mcselfrebuild_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8436), PG_PORT = PORT + 10000;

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
const OWN = "森 康晴", OWN2 = "内藤 頼郁亜";
// 森さん 3,000件・内藤さん 50件を BALES の主のリストに入れる（森さんの分は現場の1人の持ちより多めにして重さを測る）
await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p)
  SELECT $1, 'm' || lpad(i::text, 5, '0'), jsonb_build_object('companyName', '株式会社 森' || i || '商事', 'companyTel1', '03-1' || lpad(i::text, 7, '0'), 'operatorName', $3::text), $2, 1 + (i % 3), $3, 0.3 - i * 0.00001
  FROM generate_series(1, 3000) AS i`, [LK, run, OWN]);
await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p)
  SELECT $1, 'n' || lpad(i::text, 5, '0'), jsonb_build_object('companyName', '株式会社 内藤' || i || '商事', 'companyTel1', '03-2' || lpad(i::text, 7, '0'), 'operatorName', $3::text), $2, 2, $3, 0.05
  FROM generate_series(1, 50) AS i`, [LK, run, OWN2]);
const todayOf = async (owner) => (await q(`SELECT keys, info, made_at FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, owner])).rows[0] || null;
const R = "/api/mccall/today/rebuild";

let first = null;
await t("「かける」を開くと、今日の分（かけるリスト）ができる", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue"); assert.ok(j.today && j.today.n > 0, "森さんの今日の分がある");
  await call(NAITO, "GET", "/api/mccall/queue");
  first = await todayOf(OWN); assert.ok(first, "森さんの今日の分が DB にある"); assert.ok(await todayOf(OWN2), "内藤さんの今日の分が DB にある");
});
let naitoAt = null;
await t("本人が作り直せる（作り直した時刻が変わり、件数が返る・ほかの人の分は動かない）", async () => {
  //   内藤さんは持ちが50件なので、「かける」を開いたあと裏で日中の補充（maybeTopUp）が走る。それが終わってから時刻を覚える
  await new Promise((r) => setTimeout(r, 4000));
  naitoAt = (await todayOf(OWN2)).made_at.getTime();
  await new Promise((r) => setTimeout(r, 50));
  const j = await perf("自分のかけるリストの作り直し（3,000件の持ち）", () => call(MORI, "POST", R), { runs: 1, ms: 5000, block: 1000 });
  assert.equal(j.ok, true); assert.ok(j.n > 0, `作り直した件数 ${j.n}`);
  const now = await todayOf(OWN); assert.ok(now.made_at.getTime() > first.made_at.getTime(), "作り直した");
  assert.equal((await todayOf(OWN2)).made_at.getTime(), naitoAt, "内藤さんの分はそのまま");
});
await t("作り直した中身が、すぐ「かける」に出る（今日の印が本人に付いている）", async () => {
  const keys = (await todayOf(OWN)).keys.map((k) => `${LK}|${k}`);
  const n = (await q(`SELECT count(*)::int AS n FROM mc_call_leads WHERE src='bales' AND src_key = ANY($1) AND assigned_to=$2 AND today_day IS NOT NULL`, [keys, MORI])).rows[0].n;
  assert.ok(n > 0, `今日の印が付いた会社 ${n}件`);
  const j = await call(MORI, "GET", "/api/mccall/queue"); assert.ok((j.items || []).length > 0, "かける会社が出る");
});
await t("続けて押すと断る（10分に1回まで）", async () => {
  const r = await raw(MORI, "POST", R); assert.equal(r.status, 429); assert.match(r.j.error, /分たってから/);
});
await t("ほかの人（内藤さん）は自分の分を作り直せる（森さんの待ちとは別）", async () => {
  const j = await call(NAITO, "POST", R); assert.equal(j.ok, true);
  assert.ok((await todayOf(OWN2)).made_at.getTime() > naitoAt);
});
await t("リスト管理の所有者が結びつかない人には、理由を返す（何も作らない）", async () => {
  const r = await raw(OSAWA, "POST", R); assert.equal(r.status, 409); assert.match(r.j.error, /結びついていません/);
});
await t("ログインしていなければ断る", async () => {
  const r = await realFetch(base + R, { method: "POST" }); assert.equal(r.status, 401);
});

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
