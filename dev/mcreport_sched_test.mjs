// MOCHICALL のレポートの「日程打診」の数の試験（2026-12-07 福井さん）
//
// 何を確かめるか：
//   1. 数（totals.sched）が server/mccallana.js の classifyLog の数え方（schedule）と一致する
//      （アポ・通話の判定 rec.sched が true/false・判定が無いときはメモの言葉・メモの下ごしらえ）
//   2. 前の期間（prevTotals.sched）も同じ式で数える
//   3. 1本ずつの一覧の sched の印が、集計と同じ
//   4. 現場の量（履歴5万件・30人）で重くない
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcreport_sched_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8704, PG_PORT = 18704;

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

const { classifyLog } = await import(pathToFileURL(path.join(ROOT, "server", "mccallana.js")).href);
// メモの言葉のいろいろ（打診あり・なし・「アポ取れず」の除外・全角・電話番号だけの行・決まった書き出しの行）
const MEMOS = [null, "", "不在", "日程を打診したが断られた", "候補日をお伝えした", "アポ取れず", "アポ獲得", "１２/１５ 商談 お願いした", "０３−１２３４−５６７８\n不在", "┗日程調整。\n不在", "ご都合を伺った", "興味なし", "商談設定", "アポ とれず\n日程確認"];
const COLS = ["none", "gate", "person"];
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, memo, rec, apo_at, created_at)
  SELECT l.id, l.list_id, $1, (ARRAY['none','gate','person'])[1 + (i % 3)],
    (ARRAY['no_answer','follow','reject','apo'])[1 + (i % 4)], ($2::text[])[1 + (i % ${MEMOS.length})],
    CASE i % 6 WHEN 0 THEN '{"sched":{"asked":true}}'::jsonb WHEN 1 THEN '{"sched":{"asked":false}}'::jsonb WHEN 2 THEN '{"sched":{"asked":null,"done":false}}'::jsonb WHEN 3 THEN '{"status":"none"}'::jsonb ELSE NULL END,
    CASE WHEN i % 17 = 0 THEN now() ELSE NULL END,
    now() - ((i % 3) || ' days')::interval - interval '30 minutes' - (i || ' seconds')::interval
  FROM generate_series(1, 400) i JOIN mc_call_leads l ON l.src_key = 'k' || (1 + i)`, ["sched@test.local", MEMOS]);
await q(`UPDATE mc_call_logs SET memo=NULL WHERE memo=''`).catch(() => {});
const rep = (who, qs) => call(who, "GET", `/api/mccall/report/calls?${new URLSearchParams(qs)}`);
const ymd = (d) => d.toISOString().slice(0, 10);
const dayStr = (k) => ymd(new Date(Date.now() + 9 * 3600e3 - k * 86400e3));
// 期間の記録を全部読んで、JS の classifyLog で数える（正解）
const expect = async (k1, k2, who) => {
  const rows = (await q(`SELECT outcome, apo_at, memo, rec, reach, hearing, reason FROM mc_call_logs g WHERE NOT undone AND created_at >= ${day0} - interval '${k1} days' AND created_at < ${day0} - interval '${k2 - 1} days'${who ? " AND lower(caller)=$1" : ""}`, who ? [who] : [])).rows;
  return rows.filter((r) => classifyLog(r).schedule).length;
};

await t("日程打診の数が classifyLog の数え方と一致する（1人・3日）", async () => {
  const j = await rep(A, { from: dayStr(2), to: dayStr(0), user: "sched@test.local" });
  assert.ok(j.totals.sched > 0 && j.totals.sched < j.totals.calls, `sched=${j.totals.sched} calls=${j.totals.calls}`);
  assert.equal(j.totals.sched, await expect(2, 0, "sched@test.local"));
});
await t("チーム全体（user=all）でも一致する", async () => {
  const j = await rep(A, { from: dayStr(2), to: dayStr(0), user: "all" });
  assert.equal(j.totals.sched, await expect(2, 0));
});
await t("前の期間（prevTotals.sched）も同じ数え方", async () => {
  const j = await rep(A, { from: dayStr(10), to: dayStr(8), user: "all" });
  assert.equal(j.prevTotals.sched, await expect(13, 11));
  assert.ok(j.prevTotals.sched > 0);
});
await t("1本ずつの印が集計と同じ", async () => {
  const j = await rep(A, { from: dayStr(2), to: dayStr(0), user: "sched@test.local" });
  assert.equal(j.items.filter((x) => x.sched).length, j.totals.sched);
});
await t("言葉ごとの判定（メモだけの記録）", async () => {
  const one = async (memo, extra = {}) => {
    const id = (await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, memo, rec, created_at)
      SELECT id, list_id, 'one@test.local', 'person', 'follow', $1, $2::jsonb, now() FROM mc_call_leads WHERE src_key='k1999' RETURNING id`, [memo, extra.rec ? JSON.stringify(extra.rec) : null])).rows[0].id;
    const j = await rep(A, { from: dayStr(0), to: dayStr(0), user: "one@test.local" });
    await q(`DELETE FROM mc_call_logs WHERE id=$1`, [id]);
    return j.totals.sched;
  };
  assert.equal(await one("日程を打診した"), 1);
  assert.equal(await one("ｱﾎﾟ獲得"), 1, "半角カナ→全角（NFKC）");
  assert.equal(await one("アポ取れず"), 0);
  assert.equal(await one("┗日程調整。"), 0, "決まった書き出しの行は数えない");
  assert.equal(await one("日程を打診した", { rec: { sched: { asked: false } } }), 0, "通話の判定が false ならメモの言葉より優先");
  assert.equal(await one("不在", { rec: { sched: { asked: true } } }), 1);
});
await t(`重さ：日程打診を足したレポート（履歴${SCALE.history.toLocaleString()}件・${SCALE.users}人）`, async () => {
  const month = { from: dayStr(30), to: dayStr(0), user: "all" };
  await perf("チーム全体・31日（1人が開く）", () => rep(A, month), { ms: 1000, block: 1000 });
  await perf("チーム全体・31日（3人が同時に開く）", () => Promise.all([0, 1, 2].map(() => rep(A, month))), { ms: 3000, block: 1000 });
  // いちばん重い場合：3本に1本にメモがあり、通話の判定が1件も無い（メモの言葉で数える。全部にメモを付けるとさらに重いが、現場はそこまで書かない）
  await q(`UPDATE mc_call_logs SET memo = '担当者不在。折り返し依頼あり。来週あらためて電話する。採用は他社で進めている様子。' || CASE WHEN id % 2 = 0 THEN '日程を打診したが保留。' ELSE '' END || E'\n０３−１２３４−５６７８', rec = NULL WHERE created_at > now() - interval '70 days' AND id % 3 = 0`);
  await perf("3本に1本にメモあり（半分に日程の言葉）・通話の判定なし（1人が開く）", () => rep(A, month), { ms: 2500, block: 2500 });   // 試験用の PGlite は本番の PostgreSQL より数倍遅く、メモの無い今のレポートでも 0.6 秒止まる。メモの言葉の判定ぶんだけ余裕を見る
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
