// 今日かけるリストに入れない会社の試験（2026-12-06 福井さん：90日以内に断られた・次にかける日が先・検討時期待ち）。決まりは server/mctodayout.js
//   使い方：node dev/mctodayout_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
process.env.MC_TODAY_N = "100";   // 今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8398), PG_PORT = PORT + 10000;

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

const { todayOutWhy } = await import(pathToFileURL(path.join(ROOT, "server", "mctodayout.js")).href);

// ---------- 1. 決まりだけの関数 ----------
const DAY = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }), NOW = Date.now(), ago = (d) => new Date(NOW - d * 86400e3), day0 = Date.parse(`${DAY}T00:00:00+09:00`);
await t("決まり：90日以内の担当者のお断り・30日以内の受付での断りは入れない。過ぎたら入れる。あとで前向きに話せていれば入れる（受付は 2026-12-09 に90日→30日）", () => {
  assert.equal(todayOutWhy({}, { rej: ago(10) }, DAY, NOW), "reject");
  //   2026-12-14 福井さん「受付ブロックも90日にそろえる」：受付での断りも90日（受付ブロックの掛け直しの間 BLOCK.days＝RECENT_DAYS）
  assert.equal(todayOutWhy({}, { blk: ago(89) }, DAY, NOW), "gate");
  assert.equal(todayOutWhy({}, { blk: ago(91) }, DAY, NOW), "", "受付ブロックから90日たったら入れる（90日後の掛け直しと同じ間）");
  assert.equal(todayOutWhy({}, { rej: ago(91) }, DAY, NOW), "");
  //   2026-12-14：前向きに話せた記録（5日前）も「最後にかけた日」に入るので、お断りでは外さないが直近90日の recent で外す
  assert.equal(todayOutWhy({}, { rej: ago(30), pos: ago(5) }, DAY, NOW), "recent");
  assert.equal(todayOutWhy({}, { rej: ago(95), pos: ago(91) }, DAY, NOW), "");
  assert.equal(todayOutWhy({}, { blk: ago(40), rej: ago(10) }, DAY, NOW), "reject", "新しいほうの断りを理由にする");
  assert.equal(todayOutWhy({ cr: "受付ブロック", lc: NOW - 10 * 86400e3 }, null, DAY, NOW), "gate", "BALES の受付ブロック");
  assert.equal(todayOutWhy({ cr: "受付NG", lc: NOW - 10 * 86400e3 }, null, DAY, NOW), "gate", "BALES の受付NG も同じ");
  //   2026-12-14 福井さん「90日にそろえる」：BALES の受付ブロックも90日は gate
  assert.equal(todayOutWhy({ cr: "受付ブロック", lc: NOW - 31 * 86400e3 }, null, DAY, NOW), "gate");
  assert.equal(todayOutWhy({ cr: "受付ブロック", lc: NOW - 91 * 86400e3 }, null, DAY, NOW), "");
  assert.equal(todayOutWhy({ cr: "不在" , lc: NOW - 100 * 86400e3 }, null, DAY, NOW), "");
});
await t("決まり：MOCHICALL で終わりにした会社（アポ・番号違い・90日より前のお断りなど）は fin で入れない。お断り・受付ブロックは reject・gate を先に見る（2026-12-09）", () => {
  assert.equal(todayOutWhy({}, { fin: true }, DAY, NOW), "fin");
  assert.equal(todayOutWhy({}, { fin: true, rej: ago(10) }, DAY, NOW), "reject", "90日以内のお断りは reject で数える");
  assert.equal(todayOutWhy({}, { fin: true, rej: ago(100) }, DAY, NOW), "fin", "90日より前のお断りで終わった会社も入れない");
  assert.equal(todayOutWhy({}, { fin: false }, DAY, NOW), "");
});
await t("決まり：直近90日（今日より前。2026-12-14 に14日→90日）に、商談も含めた活動（BALES の最終活動・最終架電・MOCHICALL の最終架電）がある会社は入れない（2026-12-09）", () => {
  assert.equal(todayOutWhy({ la: day0 - 3600e3 }, null, DAY, NOW), "recent", "昨日の最終活動");
  assert.equal(todayOutWhy({ la: day0 - 30 * 86400e3 }, null, DAY, NOW), "recent", "ちょうど30日前の0時は入る（2026-12-14 14日→90日）");
  assert.equal(todayOutWhy({ la: day0 - 30 * 86400e3 - 1 }, null, DAY, NOW), "", "30日より前は入れる");
  assert.equal(todayOutWhy({ lc: day0 - 2 * 86400e3 }, null, DAY, NOW), "recent", "BALES の最終架電");
  assert.equal(todayOutWhy({}, { last_at: ago(0.0001 + (NOW - day0) / 86400e3 + 1) }, DAY, NOW), "recent", "MOCHICALL の最終架電（昨日）");
  assert.equal(todayOutWhy({ la: day0 + 60e3 }, null, DAY, NOW), "", "今日の活動は数えない（今日かけた会社は done が見る）");
  assert.equal(todayOutWhy({ la: day0 - 3600e3, fu: true }, null, DAY, NOW), "", "BALES の追いかけ（人の約束）は外さない");
  assert.equal(todayOutWhy({ la: 0, lc: 0 }, { last_at: null }, DAY, NOW), "", "活動が無ければ入れる");
});
await t("決まり：SF で商談が立った会社（名簿の理由「SF商談あり」）は sfapo、ほかの禁止は ban。BALES の行で当てた理由も見る（2026-12-09）", () => {
  assert.equal(todayOutWhy({ ban: "SF商談あり（進行中：01：アポ獲得）" }, null, DAY, NOW), "sfapo", "まだ MOCHICALL に入っていない BALES の行");
  assert.equal(todayOutWhy({}, { ban: "SF商談あり（受注：08：受注処理完了）" }, DAY, NOW), "sfapo", "MOCHICALL のリード");
  assert.equal(todayOutWhy({ ban: "SF：アポ禁" }, null, DAY, NOW), "ban");
  assert.equal(todayOutWhy({}, { ban: true }, DAY, NOW), "ban", "理由が分からない禁止は ban のまま");
  assert.equal(todayOutWhy({ ban: false }, null, DAY, NOW), "");
  assert.equal(todayOutWhy({ sfprev: true }, null, DAY, NOW), "sfapo", "SF の前回の結果がアポ獲得（BALES の行）");
  assert.equal(todayOutWhy({}, { sfprev: true }, DAY, NOW), "sfapo", "SF の前回の結果がアポ獲得（MOCHICALL のリード）");
});
await t("決まり：次にかける日が明日以降なら入れない。今日のうちの時刻・過ぎた時刻は入れる。検討時期待ちは入れない", () => {
  assert.equal(todayOutWhy({}, { next_at: new Date(day0 + 86400e3 + 60e3) }, DAY, NOW), "later");
  assert.equal(todayOutWhy({}, { next_at: new Date(day0 + 86400e3 - 60e3) }, DAY, NOW), "", "今日の23:59は入れる");
  assert.equal(todayOutWhy({}, { next_at: ago(3) }, DAY, NOW), "");
  assert.equal(todayOutWhy({ nd: "2999-01-01" }, null, DAY, NOW), "later", "BALES の次回アクション日が先");
  assert.equal(todayOutWhy({ nd: "2999-01-01" }, { last_at: ago(100) }, DAY, NOW), "", "MOCHICALL でかけたあとは BALES の予定日で外さない（100日前＝直近90日の外）");
  assert.equal(todayOutWhy({ nd: DAY }, null, DAY, NOW), "");
  assert.equal(todayOutWhy({}, { whold: true }, DAY, NOW), "when");
  assert.equal(todayOutWhy({}, null, DAY, NOW), "");
});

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
const OWN = "森 康晴";
const ins = (k, p, extra = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p) VALUES ($1,$2,$3,$4,2,$5,$6)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 ${k}商事`, companyTel1: `03-1109-${k.slice(1).padStart(4, "0")}`, operatorName: OWN, ...extra }), run, OWN, p]);
// 森さんの手持ち110件（今日の分100件＋残り10件）。m007 は BALES で10日前に受付ブロック、m008 は BALES の次回アクションが5日後
for (let i = 1; i <= 110; i++) { const k = `m${String(i).padStart(3, "0")}`;
  await ins(k, (200 - i) / 1000, i === 7 ? { callResult: "受付ブロック", lastCalledAt: ago(10).toISOString() } : i === 8 ? { "nextActions.0.id": "na1", "nextActions.0.reservedAt": new Date(NOW + 5 * 86400e3).toISOString(), "nextActions.0.isDone": "false" } : {}); }
const sk = (k) => `${LK}|${k}`;
const todayKeys = async () => { const r = (await q(`SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, OWN])).rows[0]; return { keys: new Set(r.keys), info: r.info }; };
const rebuild = () => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(OWN)}&rebuild=1`);
const leadId = async (k) => (await q(`SELECT id FROM mc_call_leads WHERE src_key=$1`, [sk(k)])).rows[0].id;
const logAt = async (k, outcome, d) => q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) VALUES ($1,$2,$3,$4,$5)`, [await leadId(k), MORI, outcome === "blocked" ? "gate" : "person", outcome, ago(d)]);

await t("作ったとき：BALES で受付ブロック（10日前）・次回アクションが5日後の会社は、最初から今日の分に入らない", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue"); assert.equal(j.today.n, 100, JSON.stringify(j.today).slice(0, 200));
  const { keys, info } = await todayKeys();
  assert.ok(!keys.has("m007") && !keys.has("m008")); assert.ok(keys.has("m001") && keys.has("m101") && keys.has("m102"), "空いた枠は手持ちの次の会社が埋める");
  assert.deepEqual(info.today_out, { n: 2, reject: 0, gate: 1, later: 1, when: 0, recent: 0, sfapo: 0, hide: 0, ban: 0, done: 0, fin: 0, out: 0 });
});
await t("MOCHICALL の記録で外れる：お断り（10日前）・受付ブロック（20日前）・掛け直しが明日以降・検討時期待ち。100日前のお断り・あとで営業フォローは外れない。今日の23:59の自動の掛け直しは、時刻が来るまで枠に入れない（wait・2026-12-07。くわしくは dev/mcabsentwait_test.mjs）", async () => {
  await logAt("m001", "reject", 10); await logAt("m002", "blocked", 20); await logAt("m003", "reject", 100);
  await logAt("m004", "reject", 30); await logAt("m004", "follow", 20);
  await q(`UPDATE mc_call_leads SET next_at = now() + interval '3 days', next_why = '自動の掛け直し' WHERE src_key = $1`, [sk("m005")]);
  await q(`UPDATE mc_call_leads SET next_at = $2, next_why = '自動の掛け直し' WHERE src_key = $1`, [sk("m006"), new Date(day0 + 86400e3 - 60e3)]);
  const mo = ((new Date(NOW + 9 * 3600e3).getUTCMonth() + 6) % 12) + 1;   // 6か月先の月
  await q(`UPDATE mc_call_leads SET hearing = $2 WHERE src_key = $1`, [sk("m009"), JSON.stringify({ when: `${mo}月`, at: new Date().toISOString() })]);
  await rebuild();
  const { keys, info } = await todayKeys();
  for (const k of ["m001", "m002", "m005", "m006", "m007", "m008", "m009"]) assert.ok(!keys.has(k), `${k} は入らない`);
  for (const k of ["m003", "m010"]) assert.ok(keys.has(k), `${k} は入る`);
  //   m004：30日前にお断り→20日前に営業フォロー。前向きに話せたのでお断りでは外さないが、直近90日にかけているので recent（2026-12-14 14日→90日）
  assert.ok(!keys.has("m004"), "m004 は直近90日にかけたので入らない");
  //   m007（BALES で10日前に受付ブロック）は、流れを数えたあとはかけるリストの条件外（最近かけた90日）で手持ちに入らないので、ここには数えない（2026-12-14）
  assert.deepEqual(info.today_out, { n: 6, reject: 1, gate: 1, later: 2, when: 1, recent: 1, sfapo: 0, hide: 0, ban: 0, done: 0, fin: 0, out: 0 }, JSON.stringify(info.today_out)); assert.equal(keys.size, 100);
  assert.equal(info.today_wait, 1, "m006 は today_out ではなく today_wait に数える");
  // 手持ち・担当は変えない（消さない）
  //   手持ち（hold）はかけるリストの会社だけなので、条件外の m007 を除いた109件。担当は110件のまま（下の数）
  assert.equal(info.hold, 109);
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2`, [LK, OWN])).rows[0].count, 110);
  // 「かける」からも今日の印が外れる
  await call(MORI, "GET", "/api/mccall/queue");
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key = ANY($1) AND today_day IS NOT NULL`, [["m001", "m002", "m005", "m009"].map(sk)])).rows[0].count, 0);
});
await t("戻る：お断りから90日を過ぎる・掛け直しの日が来ると、次の作り直しから入る", async () => {
  await q(`UPDATE mc_call_logs SET created_at = $2 WHERE lead_id = $1 AND outcome = 'reject'`, [await leadId("m001"), ago(91)]);
  await q(`UPDATE mc_call_leads SET next_at = now() - interval '1 minute' WHERE src_key = $1`, [sk("m005")]);
  await rebuild();
  const { keys, info } = await todayKeys();
  assert.ok(keys.has("m001") && keys.has("m005")); assert.ok(!keys.has("m002"));
  assert.deepEqual(info.today_out, { n: 4, reject: 0, gate: 1, later: 1, when: 1, recent: 1, sfapo: 0, hide: 0, ban: 0, done: 0, fin: 0, out: 0 }, JSON.stringify(info.today_out));
});
await t("管理者は外れる件数を数えられる（下見）。インターン生は見られない", async () => {
  const j = await call(A, "GET", "/api/mccall/today-out");
  const m = j.members.find((x) => x.name === OWN); assert.ok(m, JSON.stringify(j).slice(0, 300));
  assert.deepEqual(m.out, { n: 4, reject: 0, gate: 1, later: 1, when: 1, recent: 1, sfapo: 0, hide: 0, ban: 0, done: 0, fin: 0, out: 0 }, JSON.stringify(m.out)); assert.equal(j.total.gate, 1); assert.equal(j.days, 90);
  assert.equal((await raw(MORI, "GET", "/api/mccall/today-out")).status, 403);
});

await t("「かける」が出さない会社（お客さまの引用・リサイクル待ち）と、今日もうかけた会社は、作り直した今日の分に入らない。かけ済みは今日の分に残る（2026-12-07）", async () => {
  await call(MORI, "GET", "/api/mccall/queue");   // 今日の分を「かける」に入れて、リードを作る
  const before = (await todayKeys()).keys;
  assert.ok(before.has("m020") && before.has("m021") && before.has("m022"), "前の今日の分には入っている");
  // m020：お客さまの引用が付いて掛け直しが済んでいない／m021：リサイクル待ち／m022：今日もうかけて次の時刻なし
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, customer_quote, created_at) VALUES ($1,$2,'person','callback_req','お願いします',now())`, [await leadId("m020"), MORI]);
  await q(`UPDATE mc_call_leads SET recycle_at = now() WHERE src_key = $1`, [sk("m021")]);
  await q(`UPDATE mc_call_leads SET last_at = now(), next_at = NULL WHERE src_key = $1`, [sk("m022")]);
  await rebuild();
  const { keys, info } = await todayKeys();
  assert.ok(info.today_out.hide >= 1 && info.today_out.done >= 1, JSON.stringify(info.today_out));
  assert.ok(keys.has("m022"), "かけ済みの会社は今日の分に残る（かけた数がずれないように）");
  assert.ok(info.kept_called >= 1);
  assert.ok(!keys.has("m020"), "引用が付いた会社は入らない");
  // 「かける」に出す会社だけで100件（かけ済みの m022 は数えない）
  const left = +(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key = ANY($1) AND last_at IS NULL`, [[...keys].map(sk)])).rows[0].count;
  assert.ok(left >= 100 - 7, `かけられる会社が100件近く入っている：${left}`);
});

await t("直近30日に活動（商談など）がある会社は、作り直した今日の分に入らない。45日前の活動・活動なしは入る（2026-12-09・12-14 に14日→90日）", async () => {
  const before = (await todayKeys()).keys;
  assert.ok(["m030", "m031", "m032", "m033"].every((k) => before.has(k)), "前の今日の分には入っている");
  const setData = (k, o) => q(`UPDATE mochica_bales_rows SET data = data || $3::jsonb WHERE list_key = $1 AND row_key = $2`, [LK, k, JSON.stringify(o)]);
  await setData("m030", { lastActivityAt: ago(1).toISOString(), lastActivityTypeText: "商談" });   // 商談（BALES の最終活動）
  await setData("m031", { lastCalledAt: ago(3).toISOString() });                                  // BALES の最終架電
  await q(`UPDATE mc_call_leads SET last_at = $2, next_at = NULL WHERE src_key = $1`, [sk("m032"), ago(2)]);   // MOCHICALL の最終架電
  await setData("m033", { lastActivityAt: ago(45).toISOString() });                               // 45日前は入る（2026-12-22 に90日→30日）
  await rebuild();
  const { keys, info } = await todayKeys();
  for (const k of ["m030", "m031", "m032"]) assert.ok(!keys.has(k), `${k} は直近の活動があるので入らない`);
  assert.ok(keys.has("m033"), "45日前の活動は入る");
  assert.ok(info.today_out.recent >= 3, JSON.stringify(info.today_out));
});

await t("SF でアポを取った会社（商談が進行中）は、まだ MOCHICALL に入っていない BALES の行でも今日の分に入らない。電話で当たる禁止も同じ（2026-12-09）", async () => {
  // m111・m112：見込みが高く、今日の分に必ず入る会社。管理者の作り直しはリードを作らないので、MOCHICALL にはまだ無い
  await ins("m111", 0.9); await ins("m112", 0.89);
  await rebuild();
  let { keys } = await todayKeys();
  assert.ok(keys.has("m111") && keys.has("m112"), "禁止が無ければ入る");
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key = ANY($1)`, [[sk("m111"), sk("m112")]])).rows[0].count, 0, "MOCHICALL にはまだ無い");
  // m111：SF の商談から入った名簿（書き方の違う会社名）／m112：電話で当たる、ほかの禁止
  await q(`INSERT INTO approach_bans (company, phone, reason, source, sf_id) VALUES ('m111商事株式会社', '', 'SF商談あり（進行中：01：アポ獲得）', 'sf', '001TEST'), ('別の名前', '03-1109-0112', 'SF：アポ禁', 'sf', '00QTEST')`);
  const { loadApproachBans } = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
  await loadApproachBans(true);
  await rebuild();
  let info; ({ keys, info } = await todayKeys());
  assert.ok(!keys.has("m111"), "SF でアポを取った会社は入らない");
  assert.ok(!keys.has("m112"), "電話で当たる禁止も入らない");
  assert.ok(info.today_out.sfapo >= 1 && info.today_out.ban >= 1, JSON.stringify(info.today_out));
  const j = await call(A, "GET", "/api/mccall/today-out");
  assert.ok(j.why.sfapo && j.total.sfapo >= 1, JSON.stringify(j.total));
});

await t("SF のリードの初回商談日が今日以降の会社は入らない：リードの ID・会社名で当てる。前回の結果がアポ獲得なだけ（m040）では外さない（2026-12-23）", async () => {
  // m113：BALES の行に付いた SF のリードの ID で当たる／m114：会社名（書き方違い）で当たる／m115：当たらない
  await ins("m113", 0.88, { "sfRelatedLinkInfo.sfRelatedLinks.0.url": "https://x.my.salesforce.com/lightning/r/Lead/00QA9000003TES1MAC/view" });
  await ins("m114", 0.87); await ins("m115", 0.86);
  await rebuild();
  let { keys } = await todayKeys();
  assert.ok(["m113", "m114", "m115"].every((k) => keys.has(k)), "一覧が無ければ入る");
  const { setSfPrevApoForTest } = await import(pathToFileURL(path.join(ROOT, "server", "mctodayout.js")).href);
  setSfPrevApoForTest([{ Id: "00QA9000003TES1MAC", Company: "別名の会社", Phone: "" }, { Id: "00QA9000003TES2MAC", Company: "m114商事株式会社", Phone: "" }]);
  // MOCHICALL のリード（m040）：SF の控えの前回の結果がアポ獲得。コンバート済み（m041）は外さない
  await q(`UPDATE mc_call_leads SET sfx = $2 WHERE src_key = $1`, [sk("m040"), JSON.stringify({ last_action_status__c: "担当者接触：アポ獲得" })]);
  await q(`UPDATE mc_call_leads SET sfx = $2 WHERE src_key = $1`, [sk("m041"), JSON.stringify({ last_action_status__c: "担当者接触：アポ獲得", IsConverted: true })]);
  await rebuild();
  let info; ({ keys, info } = await todayKeys());
  for (const k of ["m113", "m114"]) assert.ok(!keys.has(k), `${k} は入らない`);
  for (const k of ["m115", "m040", "m041"]) assert.ok(keys.has(k), `${k} は入る`);
  assert.ok(info.today_out.sfapo >= 2, JSON.stringify(info.today_out));
  setSfPrevApoForTest([]);
});

await t("受付ブロックで終わりにした会社を一度だけ戻す：90日（2026-12-14 に30日→90日）たっていなければ90日後に掛け直し・たっていればふつうの会社に。終わった会社は今日の分の枠を取らない（2026-12-09）", async () => {
  const { reviveBlocked } = await import(pathToFileURL(path.join(ROOT, "server", "mccall.js")).href);
  const seen = (r, a) => JSON.stringify({ at: a.toISOString(), kind: "final", result: r });
  const set = (k, v) => q(`UPDATE mc_call_leads SET done = true, next_at = NULL, next_why = NULL, last_outcome = $2, last_at = $3, bales_seen = $4 WHERE src_key = $1`, [sk(k), v.o || null, v.at, v.bs || null]);
  await set("m070", { o: "blocked", at: ago(10) });                                   // MOCHICALL の受付ブロック（10日前）→ 20日後に掛け直し
  await set("m071", { o: "blocked", at: ago(45) });                                   // 45日前 → ふつうの会社に戻す
  await set("m072", { o: "reject", at: ago(45) });                                    // お断りで終わり → 戻さない
  await set("m073", { o: null, at: ago(50), bs: seen("受付ブロック", ago(50)) });       // BALES の受付ブロックで終わり → 戻す
  await set("m074", { o: null, at: ago(50), bs: seen("受付ブロック：お断り", ago(50)) }); // お断りが付いている → 戻さない
  await set("m075", { o: "blocked", at: ago(50), bs: seen("お断り", ago(40)) });       // あとで BALES でお断り → 戻さない
  // 起動のときに済んだ印が付いているので、外してから（本番では初回の起動で1回だけ動く）
  await q(`DELETE FROM mc_lead_keys WHERE kind='_v' AND k='blk1'`);
  const r = await reviveBlocked();
  assert.ok(r && r.revived === 3 && r.later === 3, JSON.stringify(r));   // 2026-12-14 から間は90日：10日前・45日前・50日前のどれもまだ90日たっていない
  assert.equal(await reviveBlocked(), null, "2回目は何もしない");
  const L = Object.fromEntries((await q(`SELECT src_key, done, next_at, next_why FROM mc_call_leads WHERE src_key = ANY($1)`, [["m070", "m071", "m072", "m073", "m074", "m075"].map(sk)])).rows.map((x) => [x.src_key.split("|")[1], x]));
  assert.equal(L.m070.done, false); const d70 = (new Date(L.m070.next_at) - ago(10)) / 86400e3; assert.ok(d70 >= 89.5 && d70 < 93, `90日後（時間帯を変えるので少し前後・土日なら次の平日） ${d70}`); assert.match(L.m070.next_why, /受付ブロック：90日後/);
  assert.equal(L.m071.done, false); assert.ok(L.m071.next_at, "45日前は90日後に掛け直し");
  assert.equal(L.m073.done, false); assert.ok(L.m073.next_at, "50日前は90日後に掛け直し");
  for (const k of ["m072", "m074", "m075"]) assert.equal(L[k].done, true, `${k} は終わりのまま`);
  await rebuild();
  const { keys, info } = await todayKeys();
  for (const k of ["m070", "m071", "m072", "m073", "m074", "m075"]) assert.ok(!keys.has(k), `${k} は入らない（90日後の掛け直し待ち・終わり）`);
  assert.ok(info.today_out.fin >= 3 && info.today_out.later >= 3, JSON.stringify(info.today_out));
});

await t("受付ブロックを記録すると、終わりにせず90日後（2026-12-14 に30日→90日）に掛け直し。それまで「かける」にも今日の分にも出ない（2026-12-09）", async () => {
  const meta = await call(MORI, "GET", "/api/mccall/meta");
  const it = (await call(MORI, "GET", "/api/mccall/queue")).items[0]; assert.ok(it, "かける会社がある");
  await call(MORI, "GET", `/api/mccall/leads/${it.id}?lock=1`);
  const r = await call(MORI, "POST", `/api/mccall/leads/${it.id}/log`, { reach: "gate", outcome: "blocked", reason: meta.gateReasons[0], sfPick: {} });
  assert.equal(r.done, false, "終わりにしない"); assert.ok(r.nextAt, "掛け直しが入る");
  const dd = (new Date(r.nextAt) - Date.now()) / 86400e3; assert.ok(dd >= 89.5 && dd < 93, `90日後 ${dd}`);
  const L = (await q(`SELECT done, next_why, src_key FROM mc_call_leads WHERE id=$1`, [it.id])).rows[0];
  assert.equal(L.done, false); assert.match(L.next_why, /受付ブロック：90日後/);
  assert.ok(!(await call(MORI, "GET", "/api/mccall/queue")).items.some((x) => x.id === it.id), "90日たつまで「かける」に出ない");
  //   今日の分からは翌日の作り直しで外れる（今日かけた会社は今日の分に残す決まり＝2026-12-07。外れる決まり gate・later は上の「決まり」の試験で見ている）
});

await t("同じ会社の別のリード（電話が違うので重複の印なし）で断られた会社は、今日の分に入らない。売れる形（pass）でも30日以内なら入れない（2026-12-15 熊平製作所）", async () => {
  const { coKeyOk } = await import(pathToFileURL(path.join(ROOT, "server", "mctodayout.js")).href);
  assert.equal(coKeyOk("株式会社熊平製作所"), coKeyOk("株式会社 熊平製作所")); assert.ok(coKeyOk("株式会社熊平製作所"));
  assert.equal(coKeyOk("株式会社AB"), "", "3文字に満たない名前は使わない（同じ名前の別の会社をまちがえて外さない）");
  await rebuild();
  const before = (await todayKeys()).keys;
  //   今日の分に入っている会社から、ほかの試験で触っていない2社を選ぶ
  const [A1, A2] = [...before].filter((k) => /^m\d{3}$/.test(k) && +k.slice(1) >= 80).sort().slice(-2); assert.ok(A1 && A2, [...before].join(","));
  //   別のリスト・別の電話で、同じ会社のリードを作る（取り込み口の重複の鍵は「会社名＋電話など」なので、電話が違えば別のリードになる）
  const other = async (k, phone) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'csv',$2,$3,$4) RETURNING id`, [L1, `other-${k}`, `株式会社${k}商事`, phone])).rows[0].id;
  const o40 = await other(A1, "082-251-2111"), o41 = await other(A2, "082-251-2112");
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) VALUES ($1,$2,'person','reject',$3)`, [o40, MORI, ago(1)]);
  //   A2 は売れる形の印（pass）付き。別のリードで5日前に断られた → 30日以内なので入れない
  await q(`CREATE TABLE IF NOT EXISTS mc_flow_pass (list_key TEXT, row_key TEXT)`).catch(() => {});
  await q(`INSERT INTO mc_flow_pass (list_key, row_key) VALUES ($1, $2)`, [LK, A2]).catch(() => {});
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) VALUES ($1,$2,'person','reject',$3)`, [o41, MORI, ago(5)]);
  await new Promise((ok) => setTimeout(ok, 31e3));   // 会社ごとの記録は30秒だけ覚えるので、覚えた分が切れるのを待つ
  await rebuild();
  const { keys, info } = await todayKeys();
  assert.ok(!keys.has(A1), "同じ会社の別のリードで昨日断られた会社は入らない");
  assert.ok(!keys.has(A2), "pass でも、同じ会社で5日前に断られた会社は入らない");
  assert.ok(info.today_out.reject >= 2, JSON.stringify(info.today_out));
  //   管理者の例外（2026-12-22 福井さん「お断りの決まりは越えて載せて、直近14日は外したままで」）：
  //   A2 は20日前のお断り → 載る。A1 は昨日のお断り → 14日以内なので例外でも載らない
  await q(`UPDATE mc_call_logs SET created_at = $2 WHERE lead_id = $1`, [o41, ago(20)]);
  await q(`INSERT INTO mc_flow_pass (list_key, row_key) VALUES ($1, $2)`, [LK, A1]);
  for (const k of [A1, A2]) await q(`INSERT INTO mc_flow_forced (list_key, row_key) VALUES ($1, $2)`, [LK, k]);
  await new Promise((ok) => setTimeout(ok, 31e3));
  await rebuild();
  const f = await todayKeys();
  assert.ok(f.keys.has(A2), "例外の会社は、20日前に断られていても載る");
  assert.ok(!f.keys.has(A1), "例外の会社でも、昨日動きがあれば載らない");
  await q(`DELETE FROM mc_flow_forced WHERE list_key = $1 AND row_key = ANY($2::text[])`, [LK, [A1, A2]]);
  await q(`DELETE FROM mc_flow_pass WHERE list_key = $1 AND row_key = ANY($2::text[])`, [LK, [A1, A2]]);
});

await t("重さ：受付ブロックを戻す処理（起動のとき1回だけ）は、リード3万件・うち受付ブロックで終わり1万件でも数秒", async () => {
  const { perf, SCALE } = await import("./mcperf.mjs");
  const { reviveBlocked } = await import(pathToFileURL(path.join(ROOT, "server", "mccall.js")).href);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, done, last_outcome, last_at)
    SELECT $1, 'perf', 'p' || g, '株式会社 重さ' || g, g % 3 = 0, CASE WHEN g % 3 = 0 THEN 'blocked' ELSE 'absent' END, now() - (g % 60) * interval '1 day' FROM generate_series(1, $2) g`, [L1, SCALE.leads]);
  await q(`DELETE FROM mc_lead_keys WHERE kind='_v' AND k='blk1'`);
  let r;
  await perf(`受付ブロックを戻す（リード ${SCALE.leads}件）`, async () => { r = await reviveBlocked(); }, { ms: 10000, block: 10000, runs: 1 });
  assert.equal(r.revived, SCALE.leads / 3, JSON.stringify(r));
  await q(`DELETE FROM mc_call_leads WHERE src = 'perf'`);
});

await t("流れの数え直しで、管理者の例外に登録した会社の行だけに例外の印（mc_flow_forced）が付く。もともと条件に合っていた会社にも付き、商談の予定がある会社には付かない（2026-12-22・12-23）", async () => {
  const F = await import(pathToFileURL(path.join(ROOT, "server", "mcflow.js")).href), M = await import(pathToFileURL(path.join(ROOT, "server", "mcmodel_company.js")).href);
  const rows = (await q(`SELECT row_key AS k, data->>'companyName' AS co FROM mochica_bales_rows WHERE list_key = $1 ORDER BY row_key LIMIT 3`, [LK])).rows;
  await F.flowRun("試験：例外なし", {});
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_flow_forced`)).rows[0].n, 0);
  for (const r of rows) await q(`INSERT INTO mc_flow_force (ckey, company) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [M.companyKeyOf(r.co), r.co]);
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastOpportunity.startedAt', $3::text) WHERE list_key = $1 AND row_key = $2`, [LK, rows[2].k, new Date(Date.now() + 5 * 86400e3).toISOString()]);
  const st0 = (await q(`SELECT row_key AS k, st FROM mc_flow_rows WHERE list_key = $1 AND row_key = ANY($2::text[])`, [LK, rows.map((r) => r.k)])).rows;
  await F.flowRun("試験：例外あり", {});
  const got = (await q(`SELECT row_key AS k FROM mc_flow_forced ORDER BY 1`)).rows.map((r) => r.k);
  console.log("      例外の前の段", JSON.stringify(st0), "→ 印", got.join(","));
  assert.deepEqual(got, [rows[0].k, rows[1].k]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_flow_pass WHERE row_key = ANY($1::text[])`, [got])).rows[0].n, 2);
});

await t("重さ：判定は3000社でも一瞬。手持ち110件の今日の分の作り直しも数秒以内（PGlite は1本の流れなので止まった時間は広げて見る）", async () => {
  const { perf, rowsOf } = await import("./mcperf.mjs");
  const mcs = { hide: true, ban: false, done: false };
  const its = rowsOf(3000, (i) => ({ sk: `${LK}|x${i}`, cr: "", lc: 0, nd: "" }));
  await perf("今日の分の判定 3000社", async () => { let c = 0; for (const it of its) if (todayOutWhy(it, mcs, day0 ? new Date(day0 + 9 * 3600e3).toISOString().slice(0, 10) : "", NOW)) c++; assert.equal(c, 3000); }, { ms: 50 });
  await perf("今日の分の作り直し（手持ち110件・判定にリードの行を読む）", () => rebuild(), { ms: 5000, block: 5000, runs: 1 });
  //   同じ会社の記録を会社名ごとにまとめて読む（2026-12-15）。直近90日の架電記録が3万件あっても数秒以内
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company) SELECT $1, 'perf2', 'q' || g, '株式会社 重さ二' || g FROM generate_series(1, 3000) g`, [L1]);
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) SELECT l.id, $1, 'person', CASE WHEN g % 4 = 0 THEN 'reject' ELSE 'absent' END, now() - (g % 89) * interval '1 day'
    FROM generate_series(1, 30000) g JOIN mc_call_leads l ON l.src = 'perf2' AND l.src_key = 'q' || (1 + g % 3000)`, [MORI]);
  await new Promise((ok) => setTimeout(ok, 31e3));
  await perf("今日の分の作り直し（直近90日の架電記録3万件を会社名でまとめる）", () => rebuild(), { ms: 5000, block: 5000, runs: 1 });
  await q(`DELETE FROM mc_call_logs WHERE lead_id IN (SELECT id FROM mc_call_leads WHERE src = 'perf2')`); await q(`DELETE FROM mc_call_leads WHERE src = 'perf2'`);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
