// MOCHICALL のレポートで「前の期間」と比べる試験（2026-12-07 福井さん「過去の自分と比べる」「不在の指標」）
//
// 何を確かめるか：
//   1. prevTotals が「直前の同じ長さの期間」の数と一致する（1日・3日・チーム全体・人・リスト絞り）
//   2. 前の期間の取り消した記録は数えない・境界（from の前日の終わり／from の初め）で重ならない
//   3. 担当者不在（absent）の件数が totals と prevTotals の両方に入る
//   4. 画面の「先週」「先月」の日付の出し方が正しい（月またぎ・年またぎ・月曜／日曜の日）
//   5. 現場の量（履歴5万件・30人）で、前の期間を足しても重くない
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcreport_prev_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8612, PG_PORT = 18612;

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
  SELECT $1::int, 'csv', 'k' || i, '株式会社 試験' || i, '03-0000-' || lpad(i::text, 4, '0') FROM generate_series(1, 2000) i`, [L1]);
const callers = [I0, ...Array.from({ length: SCALE.users - 1 }, (_, k) => `c${k}@test.local`)];
// 日本時間の今日の0時を基準に「n日前の昼」へ記録を散らす（0〜40日前）。種類は決まった順で回す
const day0 = `date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`;
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, hours_ask, created_at)
  SELECT l.id, l.list_id, ($1::text[])[1 + (i % 30)],
    (ARRAY['none','gate','person','none','gate'])[1 + (i % 5)],
    CASE WHEN i % 5 = 2 THEN (ARRAY['apo','reject','follow','doc_send'])[1 + ((i / 5) % 4)] WHEN i % 5 = 4 THEN 'absent' ELSE 'no_answer' END,
    CASE WHEN i % 10 = 4 THEN '午前' ELSE NULL END,
    ${day0} - ((i % 41) || ' days')::interval + interval '12 hours'
  FROM generate_series(1, $2) i JOIN mc_call_leads l ON l.src_key = 'k' || (1 + i % 2000)`, [callers, SCALE.history]);
// 前の期間の中の取り消した記録は数えない
await q(`UPDATE mc_call_logs SET undone=true WHERE id IN (SELECT id FROM mc_call_logs WHERE created_at >= ${day0} - interval '4 days' AND created_at < ${day0} - interval '3 days' ORDER BY id LIMIT 5)`);
const ymd = (d) => d.toISOString().slice(0, 10);
const jstNow = new Date(Date.now() + 9 * 3600e3);
const dayStr = (k) => ymd(new Date(jstNow.getTime() - k * 86400e3));
const rep = (who, qs) => call(who, "GET", `/api/mccall/report/calls?${new URLSearchParams(qs)}`);
// 期間 [k1日前, k2日前]（k1>=k2）の数。SQL で直接数えて、API の答えと突き合わせる
const direct = async (k1, k2, extra = "", p = []) => (await q(`SELECT count(*)::int n FROM mc_call_logs g WHERE NOT undone AND created_at >= ${day0} - interval '${k1} days' AND created_at < ${day0} - interval '${k2 - 1} days'${extra}`, p)).rows[0].n;
const KEYS = { calls: "", person: " AND reach='person'", apo: " AND outcome='apo'", reject: " AND outcome='reject'", absent: " AND outcome='absent'", absentHrs: " AND outcome='absent' AND (hours_ask IN ('午前','昼','午後','夕方','指定') OR (hours_ask IS NULL AND created_at >= '2026-11-30 21:49:00+09'))" };
// absentHrs の式は server/mccall.js の absHrsX と同じ（時間帯ボタン＋「指定」＋11/30 21:49 以後の空。「聞けず」は数えない）

await t("1日（今日）の前の期間は昨日1日分", async () => {
  const j = await rep(A, { from: dayStr(0), to: dayStr(0), user: "all" });
  for (const [k, x] of Object.entries(KEYS)) assert.equal(j.prevTotals[k], await direct(1, 1, x), k);
  assert.equal(j.totals.calls, await direct(0, 0));
});
await t("3日（5〜3日前）の前の期間は8〜6日前の3日分で、取り消した記録を数えない", async () => {
  const j = await rep(A, { from: dayStr(5), to: dayStr(3), user: "all" });
  for (const [k, x] of Object.entries(KEYS)) assert.equal(j.prevTotals[k], await direct(8, 6, x), k);
  const j2 = await rep(A, { from: dayStr(3), to: dayStr(1), user: "all" });   // 4日前を含む期間の「今の数」は、取り消した5本を数えない
  assert.equal(j2.totals.calls, await direct(3, 1));
  const j3 = await rep(A, { from: dayStr(3), to: dayStr(3), user: "all" });   // その前の期間＝4日前の1日（取り消し5本が入る日）
  assert.equal(j3.prevTotals.calls, await direct(4, 4));
  assert.ok(j3.prevTotals.calls < (await q(`SELECT count(*)::int n FROM mc_call_logs WHERE created_at >= ${day0} - interval '4 days' AND created_at < ${day0} - interval '3 days'`)).rows[0].n);
});
await t("担当者不在の件数（absent）が今の期間と前の期間の両方に入る", async () => {
  const j = await rep(A, { from: dayStr(6), to: dayStr(0), user: "all" });
  assert.ok(j.totals.absent > 0 && j.prevTotals.absent > 0);
  assert.equal(j.totals.absent, await direct(6, 0, KEYS.absent));
  assert.equal(j.prevTotals.absent, await direct(13, 7, KEYS.absent));
});
await t("1人・リストで絞っても、前の期間は同じ絞りで数える", async () => {
  const j = await rep(A, { from: dayStr(6), to: dayStr(0), user: I0, list: String(L1) });
  assert.equal(j.prevTotals.calls, await direct(13, 7, ` AND lower(caller)=$1 AND list_id=$2`, [I0, L1]));
  const m = await rep(I0, { from: dayStr(6), to: dayStr(0), user: "all" });   // かける人は user=all でも自分の分
  assert.equal(m.prevTotals.calls, await direct(13, 7, ` AND lower(caller)=$1`, [I0]));
});
await t("前の期間に記録が無くても prevTotals は 0 で返る（画面は「前の期間 0」）", async () => {
  const j = await rep(A, { from: dayStr(0), to: dayStr(0), user: "nobody@test.local" });
  assert.equal(j.prevTotals.calls, 0);
});
await t("画面の「先週」「先月」の日付（月曜・日曜・月またぎ・年またぎ）", async () => {
  // public/mccall.js の drawReport と同じ式
  const f = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const wk = (n) => [f(new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7) - 7)), f(new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7) - 1))];
  const mo = (n) => [f(new Date(n.getFullYear(), n.getMonth() - 1, 1)), f(new Date(n.getFullYear(), n.getMonth(), 0))];
  assert.deepEqual(wk(new Date(2026, 11, 7)), ["2026-11-30", "2026-12-06"], "月曜の日");
  assert.deepEqual(wk(new Date(2026, 11, 6)), ["2026-11-23", "2026-11-29"], "日曜の日");
  assert.deepEqual(wk(new Date(2026, 11, 9)), ["2026-11-30", "2026-12-06"], "水曜の日");
  assert.deepEqual(wk(new Date(2027, 0, 1)), ["2026-12-21", "2026-12-27"], "年またぎ（金曜）");
  assert.deepEqual(mo(new Date(2026, 11, 7)), ["2026-11-01", "2026-11-30"]);
  assert.deepEqual(mo(new Date(2027, 0, 15)), ["2026-12-01", "2026-12-31"], "年またぎ");
  assert.deepEqual(mo(new Date(2026, 2, 31)), ["2026-02-01", "2026-02-28"], "うるう年でない2月");
  assert.deepEqual(mo(new Date(2028, 2, 1)), ["2028-02-01", "2028-02-29"], "うるう年の2月");
  // 先月・先週の期間は、サーバーが受け付ける62日以内
  const r = await rep(A, { from: "2026-11-01", to: "2026-11-30", user: "all" });
  assert.equal(ymd(new Date(new Date(r.prevFrom).getTime() + 9 * 3600e3)), "2026-10-02", "30日の前の期間は10/2〜10/31");
});
await t(`重さ：前の期間を足したレポート（履歴${SCALE.history.toLocaleString()}件・${SCALE.users}人）`, async () => {
  const month = { from: dayStr(30), to: dayStr(0), user: "all" };
  await perf("チーム全体・31日（1人が開く）", () => rep(A, month), { ms: 1000, block: 1000 });
  await perf("チーム全体・31日（3人が同時に開く）", () => Promise.all([0, 1, 2].map(() => rep(A, month))), { ms: 3000, block: 1000 });
  const j = await rep(A, month);
  assert.ok(j.prevTotals.calls > 0);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
