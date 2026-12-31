// MOCHICALL のレポートをチーム（餌取・斎藤）で分けて見る試験（2026-12-07 福井さん「チームで分けられるように」）
// 確かめること：チームで絞った数＝そのチームの人たちの合計／チーム別の表の合計＝チーム全体／前の期間も同じ／一覧もチームの人だけ／かける人には効かない／重さ
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcreport_team_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8720, PG_PORT = 18720;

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
const KEYS = { calls: "", person: " AND reach='person'", apo: " AND outcome='apo'", reject: " AND outcome='reject'", absent: " AND outcome='absent'", absentHrs: " AND outcome='absent' AND hours_ask='午前'" };

// ---------- チームの用意：メンバー管理のチーム欄（餌取15人・斎藤の別表記10人・チーム無し5人） ----------
const mem = (email, team) => q(`INSERT INTO members (email, name, team, businesses, roles) VALUES ($1, $2, $3, '["MOCHICA"]', '["is"]') ON CONFLICT (email) DO UPDATE SET team=EXCLUDED.team`, [email, "試験 " + email.split("@")[0], team]);
const EG = callers.slice(0, 15), SA = callers.slice(15, 25), NO = callers.slice(25);
for (const e of EG) await mem(e, "餌取チーム");
for (const [k, e] of SA.entries()) await mem(e, k % 2 ? "斎藤チーム" : "齊藤チーム");
await new Promise((r) => setTimeout(r, 500));
const inList = (arr) => ` AND lower(caller)=ANY(ARRAY[${arr.map((e) => `'${e}'`).join(",")}])`;
const TEAMS = { "team:餌取": EG, "team:斎藤": SA };
// 「いる時間を聞けた」＝時間帯を選んだ不在＋（未入力は、数え始めた日時 2026-11-30 21:49:00+09 より後の記録だけ）。サーバーの決まり（mccall.js absHrsX）と同じ式で確かめる。
//   前は「前の期間は数え始める前の日付」と決め打ちしていて、日がたつと（2026-12-14 ごろから）この試験だけ落ちていた（2027-01-01 に直した）
const KEYS2 = { ...KEYS, absentHrs: " AND outcome='absent' AND (hours_ask IN ('午前','昼','午後','夕方','指定') OR (hours_ask IS NULL AND created_at >= '2026-11-30 21:49:00+09'))" };

await t("チームで絞った数＝そのチームの人たちの合計（前の期間も）", async () => {
  for (const [u, list] of Object.entries(TEAMS)) {
    const j = await rep(A, { from: dayStr(6), to: dayStr(0), user: u });
    assert.equal(j.team, true);
    for (const [k, x] of Object.entries(KEYS2)) {
      assert.equal(j.totals[k], await direct(6, 0, x + inList(list)), `${u} 今 ${k}`);
      assert.equal(j.prevTotals[k], await direct(13, 7, x + inList(list)), `${u} 前 ${k}`);
    }
    assert.ok(j.totals.calls > 0);
    assert.equal(j.teamTable, null, "チームで絞ったときは表を出さない");
  }
});
await t("チーム別の表の合計＝チーム全体、各行＝チームで絞った数", async () => {
  const all = await rep(A, { from: dayStr(6), to: dayStr(0), user: "all" });
  assert.deepEqual(all.teamTable.map((r) => r.key), ["餌取", "斎藤", ""]);
  for (const f of ["calls", "reached", "person", "apo", "sched", "absent"]) assert.equal(all.teamTable.reduce((s, r) => s + r[f], 0), all.totals[f], f);   // absent＝担当者不在もチーム別に出す（2027-01-01）
  assert.equal(all.teamTable[2].calls, await direct(6, 0, inList(NO)), "チーム無し");
  for (const [u, row] of [["team:餌取", all.teamTable[0]], ["team:斎藤", all.teamTable[1]]]) {
    const j = await rep(A, { from: dayStr(6), to: dayStr(0), user: u });
    for (const f of ["calls", "reached", "person", "apo", "sched"]) assert.equal(row[f], j.totals[f], `${u} ${f}`);
  }
});
await t("一覧もチームの人だけ（user=team:〜）", async () => {
  const j = await rep(A, { from: dayStr(0), to: dayStr(0), user: "team:餌取" });
  assert.ok(!j.more && j.items.length === j.totals.calls && j.items.length > 0);
  const ids = (await q(`SELECT id FROM mc_call_logs g WHERE NOT undone AND created_at >= ${day0} AND created_at < ${day0} + interval '1 day'${inList(EG)}`)).rows.map((r) => r.id).sort((a, b) => a - b);
  assert.deepEqual(j.items.map((x) => x.id).sort((a, b) => a - b), ids);
});
await t("かける人には効かない（user=team:〜でも自分の分）", async () => {
  const m = await rep(I0, { from: dayStr(6), to: dayStr(0), user: "team:餌取" });
  assert.equal(m.totals.calls, await direct(6, 0, ` AND lower(caller)='${I0}'`));
  assert.equal(m.teamTable, null);
});
await t(`重さ：チーム別の表つきのレポート（履歴${SCALE.history.toLocaleString()}件・${SCALE.users}人）`, async () => {
  const month = { from: dayStr(30), to: dayStr(0), user: "all" };
  await perf("チーム全体・31日（表つき・1人が開く）", () => rep(A, month), { ms: 1500, block: 1000 });
  await perf("チーム全体・31日（3人が同時に開く）", () => Promise.all([0, 1, 2].map(() => rep(A, month))), { ms: 4000, block: 1000 });
  await perf("餌取チーム・31日", () => rep(A, { ...month, user: "team:餌取" }), { ms: 1500, block: 1000 });
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
