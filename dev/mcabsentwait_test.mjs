// 不在の自動の掛け直しと今日の100件の試験（2026-12-07 福井さん：タスク10・タスク9）。決まりは server/mctodayout.js（wait）
//   確かめること：
//   ① 前日までの不在で、自動の掛け直しの時刻が今日の後ろ（まだ来ていない）の会社は、今日の100件の枠に入れない・pin しない
//   ② その時刻が来たら「かける」に出る（今日の分の印が無くても、本人の掛け直しとして）。ほかの人には出ない
//   ③ 人が決めた掛け直し（WHY_HUMAN）と BALES の追いかけ（次回アクション）は今までどおり入る。担当が本人でない会社も今までどおり入る
//   ④ today.left（今日の残り）は、時刻がまだ来ていない会社を数えない
//   ⑤ タスク9：引き継ぎの手持ちが上限を超えて担当を外すとき、自動の掛け直しが残っている会社（時刻がまだ・14日以内にかけた）は外さない
//   ⑥ 現場の量（リード3万件・架電5万件・30人）で重くない
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcabsentwait_test.mjs（ポートは 8614。MCTE_PORT で変えられる）
process.env.MC_TODAY_N = "100";   // 今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8614), PG_PORT = PORT + 10000;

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
const MORI = "mori@test.local", NAITO = "naito@test.local", OSAWA = "osawa@test.local";
const USERS = [ADMIN, { email: MORI, name: "森 康晴" }, { email: NAITO, name: "内藤 頼郁亜" }, { email: OSAWA, name: "瑛太 大沢" }];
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
} catch (e) {
  console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。（${e.message}）`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();

// ---------- 決まりだけの関数（サーバーを起こす前に） ----------
const { todayOutWhy } = await import(pathToFileURL(path.join(ROOT, "server", "mctodayout.js")).href);
const { WHY_HUMAN } = await import(pathToFileURL(path.join(ROOT, "server", "mccadence.js")).href);
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); }
}
const DAY = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }), NOW = Date.now(), day0 = Date.parse(`${DAY}T00:00:00+09:00`);
//   今日のうちの、まだ来ていない時刻（23時台に回したときも今日のうちに収める）
const LATER = Math.min(NOW + 2 * 3600e3, day0 + 86400e3 - 90e3);
if (LATER <= NOW + 30e3) { console.error("日本時間の 23:58 を過ぎているので、今日のうちの時刻が作れません。日付が変わってから回してください"); process.exit(2); }
const AUTO = "担当者に届かなかったので、次の営業日に掛け直し（1/8回）";
await t("決まり：本人の担当の自動の掛け直しで時刻がまだなら wait。人の約束・BALES の追いかけ・本人でない・時刻が来た・明日以降は今までどおり", () => {
  const at = new Date(LATER);
  assert.equal(todayOutWhy({}, { mine: true, next_at: at, next_why: AUTO }, DAY, NOW), "wait");
  assert.equal(todayOutWhy({}, { mine: true, next_at: at, next_why: WHY_HUMAN }, DAY, NOW), "", "人が決めた掛け直しは入れる");
  assert.equal(todayOutWhy({ fu: true }, { mine: true, next_at: at, next_why: AUTO }, DAY, NOW), "", "BALES の追いかけは入れる");
  assert.equal(todayOutWhy({}, { mine: false, next_at: at, next_why: AUTO }, DAY, NOW), "", "本人の担当と確かめられない会社は入れる");
  assert.equal(todayOutWhy({}, { next_at: at, next_why: AUTO }, DAY, NOW), "", "担当を調べていない（今までの呼び方）なら入れる");
  assert.equal(todayOutWhy({}, { mine: true, next_at: new Date(NOW - 60e3), next_why: AUTO }, DAY, NOW), "", "時刻が来た掛け直しは入れる");
  assert.equal(todayOutWhy({}, { mine: true, next_at: new Date(day0 + 86400e3 + 60e3), next_why: AUTO }, DAY, NOW), "later", "明日以降は今までどおり later");
  assert.equal(todayOutWhy({}, { mine: true, next_at: at, next_why: AUTO, rej: new Date(NOW - 10 * 86400e3) }, DAY, NOW), "reject", "断られた会社は今までどおり reject");
});
await t("重さ：決まりの関数をリード3万件ぶん回しても、サーバーを50ms以上止めない", async () => {
  const its = rowsOf(SCALE.leads, (i) => ({ sk: `k|${i}`, cr: i % 7 ? "" : "不在", lc: NOW - i * 1000, nd: "", fu: i % 13 === 0 }));
  const mcs = rowsOf(SCALE.leads, (i) => ({ mine: i % 2 === 0, next_at: new Date(i % 3 ? LATER : NOW - 60e3), next_why: i % 5 ? AUTO : WHY_HUMAN, last_at: new Date(NOW - 86400e3) }));
  const c = await perf(`今日の分に入れない会社の判定 ${SCALE.leads}件`, async () => { let w = 0; for (let i = 0; i < its.length; i++) if (todayOutWhy(its[i], mcs[i], DAY, NOW) === "wait") w++; return w; }, { ms: 300 });
  assert.ok(c > 0);
});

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
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験が長くかかると途中でリードが足され、件数がずれるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);

const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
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
const OWN = "森 康晴";
const ins = (k, p, extra = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p) VALUES ($1,$2,$3,$4,2,$5,$6)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 ${k}商事`, companyTel1: `03-1109-${k.slice(1).padStart(4, "0")}`, operatorName: OWN, ...extra }), run, OWN, p]);
// 森さんの手持ち110件（今日の分100件＋残り10件）。m003 は BALES の次回アクション（追いかけ）が今日のこのあと、m004 はコネクト情報獲得（pin）
for (let i = 1; i <= 110; i++) { const k = `m${String(i).padStart(3, "0")}`;
  await ins(k, (200 - i) / 1000, i === 3 ? { "nextActions.0.id": "na1", "nextActions.0.reservedAt": new Date(LATER).toISOString(), "nextActions.0.isDone": "false" }
    : i === 4 ? { lastLeadStageName: "コネクト情報獲得" } : {}); }
const sk = (k) => `${LK}|${k}`;
const todayKeys = async () => { const r = (await q(`SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, OWN])).rows[0]; return { keys: new Set(r.keys), info: r.info }; };
const rebuild = () => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(OWN)}&rebuild=1`);
const leadId = async (k) => (await q(`SELECT id FROM mc_call_leads WHERE src_key=$1`, [sk(k)])).rows[0].id;
const yesterday = new Date(NOW - 86400e3);

let TID = 0, IDS = {};
await t("準備：森さんの今日の分が100件でき、m001〜m004 が入る（コネクト情報獲得・BALES の追いかけは pin）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue");
  assert.ok(j.today, JSON.stringify(j).slice(0, 300)); assert.equal(j.today.n, 100); TID = j.today.list;
  const { keys, info } = await todayKeys();
  for (const k of ["m001", "m002", "m003", "m004", "m005", "m006"]) assert.ok(keys.has(k), `${k} が入っていない`);
  assert.equal(info.pin, 2, "m003（追いかけ）・m004（コネクト情報獲得）が pin");
  for (const k of ["m001", "m002", "m003", "m004", "m005", "m006"]) IDS[k] = await leadId(k);
  await q(`UPDATE mc_call_leads SET research='{"status":"ok"}', research_at=now() WHERE list_id=$1`, [TID]);
});
await t("①③ 作り直し：自動の掛け直しの時刻がまだの会社（m001・コネクト情報獲得の m004）は入らない。人の約束・BALES の追いかけ・本人でない会社・時刻が来た会社は入る", async () => {
  // 前日に不在 → 自動の掛け直しが今日のこのあと
  await q(`UPDATE mc_call_leads SET next_at=$2, next_why=$3, last_at=$4, last_outcome='absent', miss_streak=1 WHERE id = ANY($1)`, [[IDS.m001, IDS.m004], new Date(LATER), AUTO, yesterday]);
  // 人が決めた掛け直し（今日のこのあと）
  await q(`UPDATE mc_call_leads SET next_at=$2, next_why=$3, last_at=$4 WHERE id=$1`, [IDS.m002, new Date(LATER), WHY_HUMAN, yesterday]);
  // BALES の追いかけ（次回アクションが今日のこのあと）で、MOCHICALL では前日に不在の自動の掛け直しが入っている
  await q(`UPDATE mc_call_leads SET next_at=$2, next_why=$3, last_at=$4 WHERE id=$1`, [IDS.m003, new Date(LATER), AUTO, yesterday]);
  // 担当が森さんでない（内藤さんが不在を記録した）会社：時刻が来ても森さんの掛け直しとしては出ないので、今までどおり今日の分に入れる
  await q(`UPDATE mc_call_leads SET next_at=$2, next_why=$3, last_at=$4, assigned_to=$5 WHERE id=$1`, [IDS.m005, new Date(LATER), AUTO, yesterday, NAITO]);
  // 自動の掛け直しで、時刻がもう来た会社
  await q(`UPDATE mc_call_leads SET next_at=now() - interval '5 minutes', next_why=$2, last_at=$3 WHERE id=$1`, [IDS.m006, AUTO, yesterday]);
  await rebuild();
  const { keys, info } = await todayKeys();
  for (const k of ["m001", "m004"]) assert.ok(!keys.has(k), `${k} は入らない`);
  for (const k of ["m002", "m003", "m005", "m006"]) assert.ok(keys.has(k), `${k} は入る`);
  assert.equal(keys.size, 100, "空いた枠は手持ちの次の会社が埋める"); assert.ok(keys.has("m101") && keys.has("m102"));
  assert.equal(info.today_wait, 2);
  assert.deepEqual(info.today_out, { n: 0, reject: 0, gate: 0, later: 0, when: 0, recent: 0, hide: 0, ban: 0, done: 0 }, "今日かけても仕方のない会社（today_out）とは別に数える");
  assert.equal(info.pin, 1, "pin は BALES の追いかけ（m003）だけ。時刻がまだの m004 は pin で押し込まない");
  // 担当・手持ちは変えない（消さない）
  assert.equal(info.hold, 110);
  const r = (await q(`SELECT id, assigned_to, next_at, today_day FROM mc_call_leads WHERE id = ANY($1)`, [[IDS.m001, IDS.m004]])).rows;
  assert.ok(r.every((x) => x.assigned_to === MORI && x.next_at), "担当と掛け直しの時刻はそのまま");
});
let LEFT0 = 0;
await t("④ today.left：時刻がまだ来ていない会社（今日の分にある人の約束 m002・追いかけ m003・m005）は残りに数えない。「このあと」には数える", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const r = (await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE next_at > now())::int AS fut,
      count(*) FILTER (WHERE (last_at IS NULL OR last_at < $3) AND (next_at IS NULL OR next_at <= now()))::int AS left FROM mc_call_leads
    WHERE list_id=$1 AND assigned_to=$2 AND today_day=$4 AND NOT done AND dup_of IS NULL`, [TID, MORI, new Date(day0), DAY])).rows[0];
  assert.equal(r.n, 100); assert.equal(r.fut, 3, "m002・m003・m005");
  assert.equal(j.today.left, r.left); assert.equal(j.today.left, 100 - 3, "時刻がまだの3件だけ外れる（時刻が来た m006 は残りに入る）");
  LEFT0 = j.today.left;
  assert.ok(Number(j.later) >= 5, `このあと出る会社（m001〜m005）：${j.later}`);
  const ids = new Set(j.items.map((x) => x.id));
  for (const k of ["m001", "m002", "m003", "m004", "m005"]) assert.ok(!ids.has(IDS[k]), `${k} はまだ出ない`);
  assert.ok(ids.has(IDS.m006), "時刻が来た m006 は出る");
});
await t("② 時刻が来たら：今日の分に入れなかった m001・m004 も森さんの「かける」に出る（ほかの人には出ない）", async () => {
  await q(`UPDATE mc_call_leads SET next_at = now() - interval '1 minute' WHERE id = ANY($1)`, [[IDS.m001, IDS.m004]]);
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const ids = new Set(j.items.map((x) => x.id));
  assert.ok(ids.has(IDS.m001) && ids.has(IDS.m004), `出ない：${JSON.stringify(j.items.slice(0, 5).map((x) => [x.id, x.company]))}`);
  const r = (await q(`SELECT today_day FROM mc_call_leads WHERE id = ANY($1)`, [[IDS.m001, IDS.m004]])).rows;
  assert.ok(r.every((x) => !x.today_day), "今日の分の印は無いまま（本人の掛け直しとして出ている）");
  assert.equal(j.today.left, LEFT0, "今日の分ではないので、残りの数は変わらない");
  const jn = await call(NAITO, "GET", "/api/mccall/queue");
  const nid = new Set(jn.items.map((x) => x.id));
  assert.ok(!nid.has(IDS.m001) && !nid.has(IDS.m004), "内藤さんには出ない");
});
await t("③ 次の朝の作り直しでは、時刻が過ぎた会社として今日の分に入る（m005 は森さんの今日の分になって担当が森さんに移ったので、今度は入れない側）", async () => {
  await rebuild();
  const { keys, info } = await todayKeys();
  assert.ok(keys.has("m001") && keys.has("m004")); assert.equal(info.pin, 2);
  assert.equal((await q(`SELECT assigned_to FROM mc_call_leads WHERE id=$1`, [IDS.m005])).rows[0].assigned_to, MORI);
  assert.ok(!keys.has("m005")); assert.equal(info.today_wait, 1);
});
await t("管理者の下見（/api/mccall/today-out）にも、時刻がまだの数（wait）が出る", async () => {
  await q(`UPDATE mc_call_leads SET next_at=$2 WHERE id=$1`, [IDS.m001, new Date(LATER)]);
  const j = await call(A, "GET", "/api/mccall/today-out");
  const m = j.members.find((x) => x.name === OWN); assert.ok(m, JSON.stringify(j).slice(0, 300));
  assert.equal(m.wait, 2, "m001・m005"); assert.equal(j.wait, 2); assert.equal(m.out.n, 0);
});

// ---------- ⑤ タスク9：引き継ぎの手持ちの上限で担当を外すとき ----------
await t("⑤ 手持ちの上限（300件）で引き継ぎの担当を外すとき、自動の掛け直しが残っている会社（時刻がまだ・BALES で14日以内にかけた）は外さない", async () => {
  // 大沢さん：引き継ぎでない手持ち300件＋引き継ぎ4件＝304件（4件はみ出す）
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to) SELECT $1, 'csv', 'os' || g, '株式会社 大沢' || g, '03-2000-' || lpad(g::text, 4, '0'), $2 FROM generate_series(1, 300) g`, [L1, OSAWA]);
  const h = async (k, nextAt, why, lastAt) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, handover_at, next_at, next_why, last_at)
      VALUES ($1, 'csv', $2, $3, '03-3000-0001', $4, now() - interval '30 days', $5, $6, $7) RETURNING id`, [L1, k, `株式会社 引継${k}`, OSAWA, nextAt, why, lastAt])).rows[0].id;
  const h1 = await h("h1", new Date(NOW + 30 * 86400e3), "担当者に8回続けてつながらなかったので、いったん休ませて45日後に時期を変えて再開（8/8回）", new Date(NOW - 20 * 86400e3));   // 休ませ中（時刻がまだ）
  const h2 = await h("h2", new Date(NOW - 86400e3), "BALESで10:00に架電（不在）・次の営業日に掛け直し", new Date(NOW - 2 * 86400e3));   // BALES で2日前にかけた（MOCHICALL の記録は無い）
  const h3 = await h("h3", new Date(NOW - 86400e3), AUTO, new Date(NOW - 20 * 86400e3));   // 20日前にかけたきり（時刻は過ぎている）
  const h4 = await h("h4", null, null, null);   // 予定なし
  await call(A, "POST", "/api/mccall/nurture-handover");
  const r = new Map((await q(`SELECT id, assigned_to FROM mc_call_leads WHERE id = ANY($1)`, [[h1, h2, h3, h4]])).rows.map((x) => [x.id, x.assigned_to]));
  assert.equal(r.get(h1), OSAWA, "休ませ中の自動の掛け直しは外さない");
  assert.equal(r.get(h2), OSAWA, "BALES で14日以内にかけた自動の掛け直しは外さない");
  assert.equal(r.get(h3), null, "20日前にかけたきりの会社は今までどおり外す");
  assert.equal(r.get(h4), null, "予定の無い会社は今までどおり外す");
});

// ---------- ⑥ 現場の量 ----------
await t("⑥ 重さ：リード3万件・架電5万件で、今日の分の作り直し・「かける」の残りの数え方・30人が同時に開く", async () => {
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why, last_at, today_day)
    SELECT CASE WHEN g % 3 = 0 THEN $1::int ELSE $2::int END, 'csv', 'load' || g, '株式会社 負荷' || g, '03-4' || lpad(g::text, 7, '0'),
      CASE WHEN g % 30 = 0 THEN $3::text ELSE 'user' || (g % 30) || '@test.local' END,
      CASE WHEN g % 4 = 0 THEN now() + (g % 600) * interval '1 minute' WHEN g % 4 = 1 THEN now() - interval '1 hour' END,
      CASE WHEN g % 8 = 0 THEN $4::text ELSE $5::text END, now() - interval '1 day', CASE WHEN g % 3 = 0 THEN $6::text END
    FROM generate_series(1, $7::int) g`, [TID, L1, MORI, WHY_HUMAN, AUTO, DAY, SCALE.leads]);
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at)
    SELECT l.id, COALESCE(l.assigned_to, 'x@test.local'), 'gate', 'absent', now() - (g % 40) * interval '1 day'
    FROM generate_series(1, $1::int) g JOIN mc_call_leads l ON l.src_key = 'load' || (1 + g % $2::int)`, [SCALE.history, SCALE.leads]);
  //   PGlite は試験のプロセスの中で1本の流れで動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では別のプロセス）。止まった時間は全体の時間と同じ上限で見る
  const b = await perf(`今日の100件の作り直し（MOCHICALL のリード${SCALE.leads}件・架電${SCALE.history}件）`, () => rebuild(), { ms: 5000, block: 5000, runs: 1 });
  assert.ok(b);
  const leftSql = `SELECT count(*) FILTER (WHERE (last_at IS NULL OR last_at < $4) AND (next_at IS NULL OR next_at <= now())) AS left FROM mc_call_leads
    WHERE list_id=$1 AND assigned_to=$2 AND today_day=$3 AND NOT done AND dup_of IS NULL`;
  await perf("今日の残りの数え方（next_at がまだの会社を除く）", () => q(leftSql, [TID, MORI, DAY, new Date(day0)]), { ms: 300, block: 300 });
  await perf(`${SCALE.users}人が同時に今日の残りを数える`, () => Promise.all(rowsOf(SCALE.users, (i) => q(leftSql, [TID, i ? `user${i}@test.local` : MORI, DAY, new Date(day0)]))), { ms: 3000, block: 3000, runs: 1 });
  const j = await perf("森さんの「かける」を開く（今日の残り・このあとの数を含む）", () => call(MORI, "GET", "/api/mccall/queue"), { ms: 5000, block: 5000, runs: 1 });
  assert.ok(j.today && Number.isFinite(j.today.left));
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
