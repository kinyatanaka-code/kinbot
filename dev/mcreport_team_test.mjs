// MOCHICALL のレポートを「チーム全体」で見る試験（2026-12-01 福井さん「レポートの表示をチーム全体でも」）
//
// 何を確かめるか：
//   1. 管理者が user=all で読むと、全員の架電が並び、1本ずつにかけた人の名前が付く
//   2. 上の数（コール・担当者と話せた・アポ…）は一覧の上限（1,000本）を超えても全件で数える
//   3. かける人が user=all を送っても、自分の分しか見えない（MOCHICA 全体は管理者だけ）
//   4. リストで絞っても、チーム全体の数が合う
//   5. 現場の量（履歴5万件・30人）で、チーム全体の1か月を読んでも重くない
//
// 使い方：node dev/mcreport_team_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8391, PG_PORT = 18391;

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


// ---------- 準備：30人ぶんの架電の記録（履歴5万件）を入れる ----------
for (const u of [ADMIN, INTERNS[0], INTERNS[1]]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, I0 = INTERNS[0].email;
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "試験リスト1", members: [] })).id;
const L2 = (await call(A, "POST", "/api/mccall/lists", { name: "試験リスト2", members: [] })).id;
// 会社は2,000社（同じ会社に何度もかける）。かける人は30人（試験のインターン2人＋ほか28人）
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone)
  SELECT CASE WHEN i % 2 = 0 THEN $1::int ELSE $2::int END, 'csv', 'k' || i, '株式会社 試験' || i, '03-0000-' || lpad(i::text, 4, '0') FROM generate_series(1, 2000) i`, [L1, L2]);
const callers = [I0, INTERNS[1].email, ...Array.from({ length: SCALE.users - 2 }, (_, k) => `c${k}@test.local`)];
// 今日の分は 30人×60本＝1,800本（一覧の上限 1,000本を超える）。残りは過去30日に散らす
const TODAY = 30 * 60;
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, hours_ask, created_at)
  SELECT l.id, l.list_id, ($1::text[])[1 + (i % 30)],
    (ARRAY['none','gate','person','none','gate'])[1 + (i % 5)],
    CASE WHEN i % 5 = 2 THEN (ARRAY['apo','reject','follow','doc_send'])[1 + ((i / 5) % 4)] WHEN i % 5 = 4 THEN 'absent' ELSE 'no_answer' END,
    CASE WHEN i % 10 = 4 THEN '午前' ELSE NULL END,
    CASE WHEN i <= $2 THEN date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo' + ((i % 600) || ' seconds')::interval
         ELSE now() - ((1 + i % 30) || ' days')::interval END
  FROM generate_series(1, $3) i JOIN mc_call_leads l ON l.src_key = 'k' || (1 + i % 2000)`, [callers, TODAY, SCALE.history]);
// 取り消した記録は数えない
await q(`UPDATE mc_call_logs SET undone=true WHERE id IN (SELECT id FROM mc_call_logs WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo' ORDER BY id LIMIT 7)`);
// 飛ばした会社：同じ会社を2人が飛ばしても1社
await q(`INSERT INTO mc_call_skips (lead_id, list_id, caller, created_at) SELECT l.id, l.list_id, ($1::text[])[1 + (i % 30)], date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo' + (i || ' seconds')::interval
  FROM generate_series(1, 40) i JOIN mc_call_leads l ON l.src_key = 'k' || (1 + i % 25)`, [callers]);
const jst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const day0 = `date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`;
const cnt = async (extra = "", p = []) => (await q(`SELECT count(*)::int n FROM mc_call_logs g WHERE NOT undone AND created_at >= ${day0}${extra}`, p)).rows[0].n;
const rep = (who, qs) => call(who, "GET", `/api/mccall/report/calls?${new URLSearchParams({ from: jst, to: jst, ...qs })}`);

await t("管理者が user=all で読むと、全員の架電が並び、かけた人の名前が付く", async () => {
  const j = await rep(A, { user: "all" });
  assert.equal(j.team, true); assert.equal(j.whoName, "チーム全体");
  assert.equal(j.items.length, 1000); assert.equal(j.more, true);
  assert.ok(new Set(j.items.map((x) => x.by)).size >= 25, "いろいろな人の架電が並ぶ");
  assert.ok(j.items.some((x) => x.by === INTERNS[0].name), "登録した名前で出る");
  assert.ok(j.skips.length > 0 && j.skips.every((x) => x.by), "飛ばした会社にもだれかが付く");
});
await t("上の数は一覧の上限（1,000本）を超えても全件で数える", async () => {
  const j = await rep(A, { user: "all" });
  assert.equal(j.totals.calls, await cnt());
  assert.equal(j.totals.calls, TODAY - 7, "取り消した7本は数えない");
  assert.equal(j.totals.person, await cnt(` AND reach='person'`));
  assert.equal(j.totals.reached, await cnt(` AND reach IN ('gate','person')`));
  assert.equal(j.totals.apo, await cnt(` AND outcome='apo'`));
  assert.equal(j.totals.absentHrs, await cnt(` AND outcome='absent' AND hours_ask='午前'`));
  assert.equal(j.totals.firms, (await q(`SELECT count(DISTINCT c.company)::int n FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE NOT undone AND g.created_at >= ${day0}`)).rows[0].n);
  assert.equal(j.skipped, 25, "同じ会社を何人が飛ばしても1社");
});
await t("1人を選んだときは今までどおりその人だけ（名前の札は付けない）", async () => {
  const j = await rep(A, { user: I0 });
  assert.equal(j.team, false); assert.equal(j.who, I0);
  assert.equal(j.totals.calls, await cnt(` AND lower(caller)=$1`, [I0]));
  assert.equal(j.items.length, j.totals.calls); assert.equal(j.more, false);
  assert.ok(j.items.every((x) => x.by === undefined));
});
await t("かける人が user=all を送っても、自分の分しか見えない", async () => {
  const j = await rep(I0, { user: "all" });
  assert.equal(j.team, false); assert.equal(j.who, I0);
  assert.equal(j.totals.calls, await cnt(` AND lower(caller)=$1`, [I0]));
  assert.ok(j.items.every((x) => x.by === undefined));
});
await t("リストで絞っても、チーム全体の数が合う", async () => {
  const j = await rep(A, { user: "all", list: String(L2) });
  assert.equal(j.totals.calls, await cnt(` AND list_id=$1`, [L2]));
  assert.ok(j.items.every((x) => x.list === "試験リスト2"));
  assert.equal(j.skipped, (await q(`SELECT count(DISTINCT lead_id)::int n FROM mc_call_skips WHERE list_id=$1`, [L2])).rows[0].n);
});
// 重さ：チーム全体の1か月（履歴5万件）を読む。管理者が開くものなので、1人で開く・3人が同時に開くの2つで測り、今までの1人の表示と比べる。
//   試験の DB（PGlite）は同じ Node の中で1本の流れで動くので、DB の処理も「止まった時間」に数えられ、3人同時は1人の3倍になる
//   （本番の PostgreSQL は別のサーバーで動き、同時の頼みも並べてさばく）。そのため止まった時間の上限は DB の分を見込んで広げ、
//   1人で開いたときの全体の時間（1秒）で判定する
await t(`重さ：チーム全体の1か月（履歴${SCALE.history.toLocaleString()}件・${SCALE.users}人）を読む`, async () => {
  const month = new URLSearchParams({ from: new Date(Date.now() + 9 * 3600e3 - 31 * 86400e3).toISOString().slice(0, 10), to: jst, user: "all" });
  const one = new URLSearchParams({ from: month.get("from"), to: jst, user: I0 });
  await perf("（比べる元・今までの表示）1人・31日", () => call(A, "GET", `/api/mccall/report/calls?${one}`), { ms: 1000, block: 1000 });
  await perf("チーム全体・31日（1人が開く）", () => call(A, "GET", `/api/mccall/report/calls?${month}`), { ms: 1000, block: 1000 });
  await perf("チーム全体・31日（3人が同時に開く）", () => Promise.all([0, 1, 2].map(() => call(A, "GET", `/api/mccall/report/calls?${month}`))), { ms: 3000, block: 1000 });
  const j = await call(A, "GET", `/api/mccall/report/calls?${month}`);
  assert.equal(j.totals.calls, (await q(`SELECT count(*)::int n FROM mc_call_logs WHERE NOT undone`)).rows[0].n);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
