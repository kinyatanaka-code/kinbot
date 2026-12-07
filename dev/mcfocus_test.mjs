// 「架電中に意識すること」の帯（server/mcfocus.js）の試験（2026-12-07）
//   GET はだれでも・PUT は管理者だけ・300字・3行まで・空にすると帯が消える・保存は settings の mcFocus
//   使い方：dev/mcgrppush_test.mjs と同じ（MCCALL_TEST_PGLITE で PGlite の場所を教える）  node dev/mcfocus_test.mjs
import { perf, rowsOf } from "./mcperf.mjs";
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8714, PG_PORT = 18714;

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



await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, M = MORI_U.email;
const tryCall = async (...a) => { try { await call(...a); return 200; } catch (e) { return Number(/→ (\d+)/.exec(e.message)[1]); } };

await t("最初は空（だれでも読める・管理者かどうかも分かる）", async () => {
  const a = await call(A, "GET", "/api/mccall/focus"), m = await call(M, "GET", "/api/mccall/focus");
  assert.equal(a.text, ""); assert.equal(a.admin, true); assert.equal(m.admin, false);
});
await t("管理者でない人は書き換えられない（403）", async () => {
  assert.equal(await tryCall(M, "PUT", "/api/mccall/focus", { text: "勝手に書く" }), 403);
  assert.equal((await call(A, "GET", "/api/mccall/focus")).text, "");
});
await t("管理者は書ける。だれでも読める・変えた人は管理者にだけ返す", async () => {
  await call(A, "PUT", "/api/mccall/focus", { text: "最初の5秒で名乗る\n相手の課題を聞く" });
  const m = await call(M, "GET", "/api/mccall/focus"), a = await call(A, "GET", "/api/mccall/focus");
  assert.equal(m.text, "最初の5秒で名乗る\n相手の課題を聞く"); assert.equal(m.by, undefined);
  assert.equal(a.by, A);
  const st = (await q(`SELECT data->'mcFocus' AS f FROM settings WHERE id=1`)).rows[0].f;
  assert.equal(st.text, m.text); assert.equal(st.by, A);
});
await t("300字ちょうどは通り、301字は断る", async () => {
  await call(A, "PUT", "/api/mccall/focus", { text: "あ".repeat(300) });
  assert.equal(await tryCall(A, "PUT", "/api/mccall/focus", { text: "あ".repeat(301) }), 400);
  assert.equal((await call(A, "GET", "/api/mccall/focus")).text.length, 300);
});
await t("改行は3行まで（4行は断る・末尾の空行は数えない）", async () => {
  await call(A, "PUT", "/api/mccall/focus", { text: "1\n2\n3\n\n" });
  assert.equal(await tryCall(A, "PUT", "/api/mccall/focus", { text: "1\n2\n3\n4" }), 400);
  assert.equal((await call(A, "GET", "/api/mccall/focus")).text, "1\n2\n3");
});
await t("空にすると文言が消える（帯ごと出さない合図）", async () => {
  await call(A, "PUT", "/api/mccall/focus", { text: "   " });
  assert.equal((await call(M, "GET", "/api/mccall/focus")).text, "");
});

console.log(`\n${n} 件ok / ${failed} 件NG`);
await pool.end(); process.exit(failed ? 1 : 0);
