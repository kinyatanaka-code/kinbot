// インターン生全員の今日の分をまとめてそろえるか（server/mctodayall.js）を、本物のサーバーと DB（PGlite）で確かめる
//   （2026-12-10 福井さん「すべてのインターン生に割り振られたリストのリードの均等化という結果が欲しい」）
//   確かめること：だれも「かける」を開いていなくても全員に同じ件数・同じ質で配る／交互に配る／管理者だけ・確認つき／毎朝の自動のスイッチ／重さ
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mctodayall_test.mjs



import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCALL_PORT || 8457), PG_PORT = PORT + 10000;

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
const USERS = [ADMIN, { email: MORI, name: "森 康晴" }, { email: NAITO, name: "内藤 賴郁亜" }, { email: CHO, name: "趙 彩娟" }];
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
const { rotateByDay, autoDue } = await import(pathToFileURL(path.join(ROOT, "server", "mctodayall.js")).href);
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "GET", "/api/mochica/bales/lists");
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const P3 = ["森 康晴", "内藤 賴郁亜", "趙 彩娟"];
// 未割り振り（所有者も担当も空）の会社 POOL 件。アポ確率は番号の小さい順に高い
const POOL = Number(process.env.MCALL_POOL || 1800);
const K = (i) => `u${String(i).padStart(4, "0")}`;
const P = (i) => 0.06 - i * 0.00003;
for (let s = 1; s <= POOL; s += 300) {
  const ks = [], ds = [], ps = [];
  for (let i = s; i < s + 300 && i <= POOL; i++) { ks.push(K(i)); ds.push(JSON.stringify({ companyName: `株式会社 ${K(i)}商事`, companyTel1: `03-2${String(i).padStart(3, "0").slice(-3)}-${String(i).padStart(4, "0")}`, operatorName: "" })); ps.push(P(i)); }
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p) SELECT $1, k, d::jsonb, $2, 1, p FROM unnest($3::text[], $4::text[], $5::real[]) AS t(k, d, p)`, [LK, run, ks, ds, ps]);
}
// 所有者の名前（BALES の担当者）として3人の名前を出しておく（名前とアカウントを結びつけるため）。アポ確率はいちばん低くして、配る会社の比べに混ざらないようにする
for (const [i, m] of P3.entries()) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p) VALUES ($1,$2,$3,$4,1,0.0001)`,
  [LK, `own${i}`, JSON.stringify({ companyName: `株式会社 本人${i}`, companyTel1: `06-1000-000${i}`, operatorName: m }), run]);
// だれも、ここ7日に今日の分を作っていない（＝前の作り方なら、最初に開いた人が上位を全部取る状態）
const heldBy = async (m) => (await q(`SELECT r.row_key AS k, r.apo_p AS p FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.assign_name = $2 AND r.row_key LIKE 'u%'`, [LK, m])).rows;
const stat = (rows) => ({ n: rows.length, p: rows.reduce((t, x) => t + Number(x.p), 0) });
const waitDone = async () => { for (let i = 0; i < 240; i++) { const g = await call(A, "GET", "/api/mccall/today/all"); if (!g.running) return g; await new Promise((r) => setTimeout(r, 500)); } throw new Error("終わりませんでした"); };

await t("部品：1人目は日ごとに替わる・人数が同じなら全員が並ぶ", async () => {
  const xs = ["a", "b", "c"];
  const d1 = rotateByDay(xs, "2026-12-10"), d2 = rotateByDay(xs, "2026-12-11");
  assert.deepEqual([...d1].sort(), xs); assert.notEqual(d1[0], d2[0]);
  assert.deepEqual(rotateByDay(["a"], "2026-12-10"), ["a"]);
});
await t("部品：毎朝の自動は平日の8:30を過ぎてから・同じ日に2回は動かない", async () => {
  const at = (s) => new Date(`${s}+09:00`);
  assert.equal(autoDue(at("2026-12-10T08:29:00"), "").due, false);
  assert.equal(autoDue(at("2026-12-10T08:31:00"), "").due, true);
  assert.equal(autoDue(at("2026-12-10T10:00:00"), "2026-12-10").due, false);
  assert.equal(autoDue(at("2026-12-12T09:00:00"), "", (k, wd) => wd === 0 || wd === 6).due, false, "土曜は動かない");
});
await t("管理者だけ・確認の印が無いとそろえない", async () => {
  assert.equal((await raw(MORI, "POST", "/api/mccall/today/all", { confirm: true })).status, 403);
  assert.equal((await raw(A, "POST", "/api/mccall/today/all", {})).status, 400);
  assert.equal((await heldBy(P3[0])).length, 0);
});
let ms = 0;
await t("だれも開いていなくても、配れる会社を全部、全員で同じ件数ずつ配る（手持ちの300件の上限は 2026-12-10 になくした）", async () => {
  const t0 = Date.now();
  const r = await call(A, "POST", "/api/mccall/today/all", { confirm: true }); assert.equal(r.ok, true);
  const g = await waitDone(); ms = Date.now() - t0;
  assert.equal(g.last.ok, true, JSON.stringify(g.last));
  assert.equal(g.last.people.length, 3, JSON.stringify(g.last));
  for (const p of g.last.people) assert.ok(!p.error, `${p.name}：${p.error}`);
  const s = []; for (const m of P3) s.push(stat(await heldBy(m)));
  console.log(`    ${P3.map((m, i) => `${m} ${s[i].n}件・見込み ${s[i].p.toFixed(2)}`).join("／")}（${ms}ms）`);
  for (const x of s) assert.equal(x.n, POOL / 3);   // 上限が無いので、配れる会社（POOL 件）を3人で同じ件数ずつ
  const v = s.map((x) => x.p); assert.ok(Math.max(...v) / Math.min(...v) < 1.01, `見込みアポの差が1%未満（${(Math.max(...v) / Math.min(...v)).toFixed(3)}倍）`);
});
await t("上位の会社を1件ずつ交互に配っている（上から30社が10社ずつ・同じ人は3つおき）", async () => {
  const sets = []; for (const m of P3) sets.push(new Set((await heldBy(m)).map((x) => x.k)));
  const res = sets.map(() => new Set()), cnt = sets.map(() => 0);
  for (let i = 1; i <= 30; i++) { const w = sets.findIndex((s) => s.has(K(i))); assert.ok(w >= 0, `${K(i)} がだれにも配られていない`); res[w].add((i - 1) % 3); cnt[w]++; }
  assert.deepEqual(cnt, [10, 10, 10]); for (const r of res) assert.equal(r.size, 1);
});
await t("全員の「かける」（今日かけるリスト）に入っている", async () => {
  const r = (await q(`SELECT assigned_to, count(*)::int AS n FROM mc_call_leads l JOIN mc_call_lists x ON x.id = l.list_id AND x.today_src WHERE today_day IS NOT NULL GROUP BY 1`)).rows;
  const m = new Map(r.map((x) => [x.assigned_to, x.n]));
  for (const e of [MORI, NAITO, CHO]) assert.ok((m.get(e) || 0) >= 150, `${e}：${m.get(e) || 0}件`);
});
await t("もう一度そろえても、件数は変わらない（配れる会社はもう残っていない・配りすぎない）", async () => {
  await call(A, "POST", "/api/mccall/today/all", { confirm: true }); await waitDone();
  for (const m of P3) assert.equal((await heldBy(m)).length, POOL / 3);
});
await t("毎朝の自動のスイッチ（既定はオフ）", async () => {
  assert.equal((await call(A, "GET", "/api/mccall/today/all")).auto, false);
  await call(A, "POST", "/api/mccall/today/all", { auto: true }); assert.equal((await call(A, "GET", "/api/mccall/today/all")).auto, true);
  await call(A, "POST", "/api/mccall/today/all", { auto: false }); assert.equal((await call(A, "GET", "/api/mccall/today/all")).auto, false);
});
await t("重さ：3人分（候補 " + POOL + " 件）を PGlite で60秒以内", async () => { assert.ok(ms < 60000, `${ms}ms`); });

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
