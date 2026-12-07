// MOCHICALL のレポート「不在でいる時間を聞けた」の分子と分母の試験（2026-12-07 福井さん「0.0%（0/178件）の根拠は？」）
//
// 確かめること：時間帯のボタン・時刻を自分で選んだ記録（指定）は数え、「聞けず」（自動の掛け直し）は数えない。取り消した記録・不在以外も数えない。前の期間も同じ式。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcabshrs_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8705, PG_PORT = 18705;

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
// PGlite の場所は、下で MCCALL_ の環境変数を消す前に読んでおく（消したあとに読むと、指定しても効かない）
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
// 名簿の8名を、わざと名簿と違う書き方で登録する（異体字・姓名の順・空白・添え書き）
const INTERNS = [
  ["mori@test.local", "森 康晴"], ["cho@test.local", "彩娟 趙"], ["shige@test.local", "重永　浩汰"], ["naito@test.local", "内藤 頼郁亜"],
  ["koga@test.local", "小賀坂和也（インターン）"], ["osawa@test.local", "瑛太 大沢"], ["iwa@test.local", "岩浪 大己"], ["adachi@test.local", "足立瞬弥"],
].map(([email, name]) => ({ email, name }));
const OUTSIDER = { email: "yamamoto@test.local", name: "山本 次郎" };
// 名前では名簿に当たらない人（ローマ字の表示名）。メールで登録すると判定される
const ROMAJI = { email: "raia@test.local", name: "Raia Naito" };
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



// 起動から120秒後の「BALES のリストを SHOBO へ移す」を止める（試験の途中でリードが足されないように）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, INTERNS[0]]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, I0 = INTERNS[0].email;
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "試験リスト1", members: [] })).id;
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone)
  SELECT $1::int, 'csv', 'k' || i, '株式会社 試験' || i, '03-0000-' || lpad(i::text, 4, '0') FROM generate_series(1, 20) i`, [L1]);
const lead = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 ORDER BY id LIMIT 1`, [L1])).rows[0].id;
const day0 = `date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`;
// [結果, hours_ask, 取り消し, 何日前, 件数]。今の期間（今日〜2日前）と前の期間（3〜5日前）に同じ形で入れる
const ROWS = [["absent", "午前", false, 1], ["absent", "夕方", false, 1], ["absent", "指定", false, 1], ["absent", null, false, 1],
  ["absent", "聞けず", false, 1], ["absent", "聞けず", false, 1], ["absent", "指定", true, 1], ["no_answer", "午前", false, 1]];
for (const [days, mul] of [[1, 1], [4, 2]]) for (const [oc, h, un, _d] of ROWS) for (let i = 0; i < mul; i++)
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, hours_ask, undone, created_at) VALUES ($1,$2,$3,'gate',$4,$5,$6, ${day0} - ($7 || ' days')::interval + interval '12 hours')`, [lead, L1, I0, oc, h, un, String(days)]);
const ymd = (d) => d.toISOString().slice(0, 10);
const jstNow = new Date(Date.now() + 9 * 3600e3);
const dayStr = (k) => ymd(new Date(jstNow.getTime() - k * 86400e3));
await t("今の期間：分母＝不在4+聞けず2＝6、分子＝午前・夕方・指定・空＝4（取り消し・不在以外は数えない）", async () => {
  const j = await call(A, "GET", `/api/mccall/report/calls?${new URLSearchParams({ from: dayStr(2), to: dayStr(0), user: "all" })}`);
  assert.equal(j.totals.absent, 6); assert.equal(j.totals.absentHrs, 4);
  assert.equal(j.prevTotals.absent, 12); assert.equal(j.prevTotals.absentHrs, 8, "前の期間も同じ式（2倍）");
});
await t("画面の一覧の hoursAsk が出る（ボタン・指定）", async () => {
  const j = await call(A, "GET", `/api/mccall/report/calls?${new URLSearchParams({ from: dayStr(2), to: dayStr(0), user: "all" })}`);
  const hs = j.items.filter((x) => x.outcome === "absent").map((x) => x.hoursAsk).sort();
  assert.deepEqual(hs, ["", "午前", "夕方", "指定", "聞けず", "聞けず"].sort());
});
await t("記録の送信：時刻を選んだ不在は「指定」・自動は「聞けず」で残り、gate.hours を汚さない", async () => {
  const src = fs.readFileSync(path.join(ROOT, "public", "mccall.js"), "utf8");
  assert.ok(src.includes('f.nextAt ? "指定" : "聞けず"'));
  const sv = fs.readFileSync(path.join(ROOT, "server", "mccall.js"), "utf8");
  assert.ok(sv.includes('["聞けず", "指定"].includes(hoursAsk)'));
});
console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
