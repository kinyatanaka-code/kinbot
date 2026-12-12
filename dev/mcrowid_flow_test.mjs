// データの作り直し（段階1・単位1）の流れの試験（2026-12-13）：行の id・リードの row_id を、4手（空で足す→埋める→既定値→索引・外部キー）で付ける
//   確かめること：列を足す前の状態／force で1回進める（小さい束で途中で止め→続きから）／行の id が全部入って重複しない／リードの row_id が src_key と一致する／
//   リード・行があとから入っても row_id が付く／行を消すとリードは残り row_id が空になる／索引・外部キーが有効／新旧の結合の件数が一致／フラグは一致しているときだけ新にできる／ヘルパーの式が新旧で同じ結果
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcrowid_flow_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCROWID_TEST_PORT || 8461), PG_PORT = PORT + 10000;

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
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_|^MC_MEDIA/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
const jstMin = () => { const j = new Date(Date.now() + 9 * 3600e3); return j.getUTCHours() * 60 + j.getUTCMinutes(); };
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_QUALITY_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0", MC_MEDIA_OFF: "1",
  MCCALL_NIGHT_START: hm(jstMin() + 240), MCCALL_NIGHT_END: hm(jstMin() + 300),   // 昼（窓の外）にしておく
});

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 5).join("\n    ")}`); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, step = 300) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } };

const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const db = await PGlite.create();
await new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 }).start();
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = () => {}; console.warn = () => {}; console.error = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await sleep(500); }
await sleep(3000);
console.log = quiet.log; console.error = quiet.error;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => Promise.race([pool.query(s, p), new Promise((_, rej) => setTimeout(() => rej(new Error("SQL が20秒で返りません: " + String(s).slice(0, 80))), 20000))]);
const jar = {};
async function call(who, method, url, body, { ok = true } = {}) {
  const r = await realFetch(base + url, { signal: AbortSignal.timeout(20000), method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
const soft = (who, method, url, body) => call(who, method, url, body, { ok: false });
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");


// ---------- データを仕込む（番号を付ける前の状態） ----------
const LK = "bales:番号の試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, count, total, got) VALUES ($1,'番号の試験','bales','done', now(), 25, 25, 25)`, [LK]);
for (let i = 1; i <= 25; i++) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK, `r${i}`, JSON.stringify({ companyName: `試験会社${i}`, companyTel1: `03-0000-${String(1000 + i)}` })]);
await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'a|b',$2::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK, JSON.stringify({ companyName: "鍵に縦棒の会社" })]);   // 行の鍵に | が入る行
await until(async () => (await q(`SELECT to_regclass('mc_call_leads') AS a, to_regclass('mc_call_lists') AS b`)).rows[0].b, 60000); await sleep(2000);
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('番号の試験','{}') RETURNING id`)).rows[0].id;
const lead = async (src, key, co) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, seg) VALUES ($1,$2,$3,$4,'0300000000','{}','{}') RETURNING id`, [L1, src, key, co])).rows[0].id;
const ids = {};
for (let i = 1; i <= 20; i++) ids[`r${i}`] = await lead("bales", `${LK}|r${i}`, `試験会社${i}`);   // 20件はつながる
ids.pipe = await lead("bales", `${LK}|a|b`, "鍵に縦棒の会社");
ids.orphan = await lead("bales", `${LK}|zzz`, "行が無いリード");        // 行が無い（空のまま）
ids.csv = await lead("csv", "0300000009", "CSV のリード");              // bales ではない

const M = await import(pathToFileURL(path.join(ROOT, "server", "mcrowid.js")).href);
const L = await import(pathToFileURL(path.join(ROOT, "server", "mcrowlink.js")).href);
const colExists = async (t, c) => (await q(`SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`, [t, c])).rowCount > 0;

await t("番号を付ける前：列も決まりも無い／確かめは「まだありません」と言う", async () => {
  assert.equal(await colExists("mochica_bales_rows", "id"), false);
  const r = await M.rowIdCheck(); assert.equal(r.ok, false); assert.match(r.note, /列がまだありません/);
});
await t("昼（窓の外）は動かない・管理者以外は 403・force で通る", async () => {
  assert.equal((await soft(U, "POST", "/api/mccall/rowid/step")).status, 403);
  assert.equal((await soft(A, "POST", "/api/mccall/rowid/step")).status, 409);
  const r = await M.rowIdStep({}); assert.equal(r.done, false); assert.match(r.note, /夜の窓の外/);
});
await t("force で小さい束（5行）・短い時間で途中まで進め、続きから最後まで進む", async () => {
  // 1回目：束を5行にして、時間切れ（maxMs=1）で止める
  const r1 = await M.rowIdStep({ force: true, batch: 5, maxMs: 1 });
  assert.equal(r1.done, false);
  assert.equal(await colExists("mochica_bales_rows", "id"), true); assert.equal(await colExists("mc_call_leads", "row_id"), true);
  // 続きを何度か（途中で止まっても、id が空の行から続く）
  let r = r1; for (let i = 0; i < 40 && !r.done; i++) r = await M.rowIdStep({ force: true, batch: 5, maxMs: 2000 });
  assert.equal(r.done, true, `最後まで進みません：${r.step} ${r.note}`);
});
await t("行の id が全部入り、重複しない。既定値があり、あとから入る行にも付く", async () => {
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE id IS NULL`)).rows[0].n, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM (SELECT id FROM mochica_bales_rows GROUP BY id HAVING count(*)>1) d`)).rows[0].n, 0);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'late1','{}'::jsonb, now())`, [LK]);
  assert.ok((await q(`SELECT id FROM mochica_bales_rows WHERE row_key='late1'`)).rows[0].id != null);
  // 取り込み直し（同じ鍵の上書き）で id が変わらない
  const before = (await q(`SELECT id FROM mochica_bales_rows WHERE row_key='r1' AND list_key=$1`, [LK])).rows[0].id;
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'r1','{"companyName":"直した"}'::jsonb, now()) ON CONFLICT (list_key,row_key) DO UPDATE SET data = EXCLUDED.data`, [LK]);
  assert.equal((await q(`SELECT id FROM mochica_bales_rows WHERE row_key='r1' AND list_key=$1`, [LK])).rows[0].id, before);
});
await t("リードの row_id：行があるリードは付き、行が無い・bales でないリードは空", async () => {
  const g = async (id) => (await q(`SELECT row_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0].row_id;
  for (let i = 1; i <= 20; i++) assert.ok((await g(ids[`r${i}`])) != null, `r${i}`);
  assert.ok((await g(ids.pipe)) != null, "行の鍵に | が入る行にもつながる");
  assert.equal(await g(ids.orphan), null); assert.equal(await g(ids.csv), null);
});
await t("索引・外部キーが有効（無効な索引が残らない）", async () => {
  const ix = (await q(`SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname IN ('mochica_bales_rows_id_uq','ix_mc_call_leads_row_id')`)).rows;
  assert.equal(ix.length, 2); assert.ok(ix.every((x) => x.indisvalid));
  const fk = (await q(`SELECT convalidated, confdeltype FROM pg_constraint WHERE conname='mc_call_leads_row_fk'`)).rows[0];
  assert.equal(fk.convalidated, true); assert.equal(fk.confdeltype, "n");   // n＝ON DELETE SET NULL
});
await t("両方に書く：リードがあとから入る・行があとから入る・src_key を変える", async () => {
  const late = await lead("bales", `${LK}|late1`, "あとから入るリード");
  assert.equal((await q(`SELECT row_id = (SELECT id FROM mochica_bales_rows WHERE row_key='late1') AS ok FROM mc_call_leads WHERE id=$1`, [late])).rows[0].ok, true);
  const first = await lead("bales", `${LK}|late2`, "行より先に入るリード");
  assert.equal((await q(`SELECT row_id FROM mc_call_leads WHERE id=$1`, [first])).rows[0].row_id, null);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'late2','{}'::jsonb, now())`, [LK]);
  assert.equal((await q(`SELECT row_id = (SELECT id FROM mochica_bales_rows WHERE row_key='late2') AS ok FROM mc_call_leads WHERE id=$1`, [first])).rows[0].ok, true);
  await q(`UPDATE mc_call_leads SET src_key=$2 WHERE id=$1`, [first, `${LK}|r21`]);
  assert.equal((await q(`SELECT row_id = (SELECT id FROM mochica_bales_rows WHERE row_key='r21') AS ok FROM mc_call_leads WHERE id=$1`, [first])).rows[0].ok, true);
  await q(`UPDATE mc_call_leads SET src_key=$2 WHERE id=$1`, [first, `${LK}|late2`]);
});
await t("行を消してもリードは残り、row_id が空になる", async () => {
  await q(`DELETE FROM mochica_bales_rows WHERE list_key=$1 AND row_key='late2'`, [LK]);
  const r = (await q(`SELECT row_id FROM mc_call_leads WHERE src_key=$1`, [`${LK}|late2`])).rows[0];
  assert.ok(r && r.row_id == null);
});
await t("新旧の結合の件数が一致する（確かめが ok）", async () => {
  const c = await M.rowIdCheck();
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.lead_to_row_old, c.lead_to_row_new); assert.equal(c.row_to_lead_old, c.row_to_lead_new); assert.ok(c.lead_to_row_new >= 22);
  const r = await call(A, "GET", "/api/mccall/rowid?check=1"); assert.equal(r.mode, "src_key"); assert.equal(r.check.ok, true);
});
await t("ヘルパーの式：新旧どちらで結んでも、同じ行の組が返る", async () => {
  const pairs = async (mode) => (await q(`SELECT c.id AS cid, r.row_key FROM mc_call_leads c JOIN mochica_bales_rows r ON ${L.rowOfLead("c", "r", { mode })} ORDER BY 1`)).rows.map((x) => `${x.cid}:${x.row_key}`);
  const pairs2 = async (mode) => (await q(`SELECT c.id AS cid, r.row_key FROM mochica_bales_rows r JOIN mc_call_leads c ON ${L.leadOfRow("c", "r", { mode })} ORDER BY 1`)).rows.map((x) => `${x.cid}:${x.row_key}`);
  assert.deepEqual(await pairs("id"), await pairs("src_key")); assert.deepEqual(await pairs2("id"), await pairs2("src_key"));
  assert.ok((await pairs("id")).length >= 22);
});
await t("フラグ：食い違いがあるあいだは新にできない。揃っていれば新にでき、旧に戻せる（管理者だけ）", async () => {
  assert.equal((await soft(U, "PUT", "/api/mccall/rowid/mode", { mode: "id" })).status, 403);
  await q(`UPDATE mc_call_leads SET row_id = NULL WHERE id=$1`, [ids.r2]);   // わざと食い違わせる
  const bad = await soft(A, "PUT", "/api/mccall/rowid/mode", { mode: "id" });
  assert.equal(bad.status, 409); assert.match(bad.error, /確かめが通っていません/); assert.equal(L.rowLinkMode(), "src_key");
  await q(`UPDATE mc_call_leads c SET row_id = (SELECT id FROM mochica_bales_rows WHERE row_key='r2') WHERE id=$1`, [ids.r2]);
  assert.equal((await call(A, "PUT", "/api/mccall/rowid/mode", { mode: "id" })).mode, "id"); assert.equal(L.rowLinkMode(), "id");
  assert.equal((await call(A, "GET", "/api/mccall/rowid")).mode, "id");
  assert.equal((await call(A, "PUT", "/api/mccall/rowid/mode", { mode: "src_key" })).mode, "src_key");
});
await t("道具 mochicall_rebuild_check：check=row_id で確かめが読める／rowLink は confirm 無しでは変えない／管理者だけ", async () => {
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcshobomcp.js")).href);
  const r = await S.shoboMcpCall("mochicall_rebuild_check", { check: "row_id" }, { user: A, isAdmin: true });
  assert.equal(r.mode, "src_key"); assert.equal(r.check.ok, true);
  const no = await S.shoboMcpCall("mochicall_rebuild_check", { rowLink: "id" }, { user: A, isAdmin: true });
  assert.match(no.note, /confirm=true/); assert.equal(L.rowLinkMode(), "src_key");
  const yes = await S.shoboMcpCall("mochicall_rebuild_check", { rowLink: "id", confirm: true }, { user: A, isAdmin: true });
  assert.equal(yes.mode, "id"); assert.equal(L.rowLinkMode(), "id");
  await S.shoboMcpCall("mochicall_rebuild_check", { rowLink: "src_key", confirm: true }, { user: A, isAdmin: true });
  await assert.rejects(() => S.shoboMcpCall("mochicall_rebuild_check", { check: "row_id" }, { user: U }), /管理者/);
});
await t("モジュール先頭の定数（WHO・ASG・EMP_SRC）も、フラグを変えるとすぐ効き、新旧どちらでも同じ値を返す", async () => {
  const Cuts = await import(pathToFileURL(path.join(ROOT, "server", "mccuts.js")).href), Size = await import(pathToFileURL(path.join(ROOT, "server", "mcsize.js")).href);
  await q(`UPDATE mochica_bales_rows SET assign_name = '担当A', data = data || '{"numberOfEmployees":"123"}'::jsonb WHERE list_key = $1 AND row_key IN ('r1','r2','r3')`, [LK]);
  const run = async (mode) => { L.setRowLinkMode(mode); const sql = `SELECT c.id, ${Cuts.WHO} AS who, (${Size.EMP_SRC}) AS e FROM mc_call_leads c WHERE c.src = 'bales' ORDER BY c.id`; return { sql, rows: (await q(sql)).rows.map((x) => `${x.id}:${x.who}:${x.e}`) }; };
  const a = await run("src_key"), b = await run("id"); L.setRowLinkMode("src_key");
  assert.ok(a.sql.includes("src_key") && !a.sql.includes("row_id"), "旧は src_key で結ぶ"); assert.ok(b.sql.includes("row_id"), "新は row_id で結ぶ（定数が読み込み時に固まっていない）");
  assert.deepEqual(a.rows, b.rows); assert.ok(a.rows.some((x) => x.includes("担当A")) && a.rows.some((x) => x.endsWith(":123")));
  assert.ok(`${Cuts.WHO}`.includes("COALESCE") && String(Cuts.WHO) === `${Cuts.WHO}`);
});
await t("もう一度進めても何も壊れない（揃っていれば何もせず done）", async () => {
  const r = await M.rowIdStep({ force: true }); assert.equal(r.done, true);
  assert.equal((await M.rowIdCheck()).ok, true);
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
