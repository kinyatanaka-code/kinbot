// データの作り直し（段階2・会社に番号）の流れの試験（2026-12-14）：本物のサーバーと PGlite で、夜の番号付け→確かめ→読み先のフラグ→架電画面の関係のある会社を通す
//   確かめること：表ができる／昼（窓の外）は動かない・管理者以外は 403／段階1の行の番号が揃うまで待つ／force で番号が付く／
//   支店・親子は別の会社で関係として残る（電話・ドメイン）／除外リストのドメインではつながない／番号の引き継ぎ・まとまった番号の印／
//   hold と handoff の食い違いは handoff の人が担当・hold の人は履歴／check=company_id が ok／フラグは ok のときだけ新にでき、統合リードの数が変わる／
//   リードの詳細に関係のある会社が出る（無い会社は空）／道具の引数
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mccompany_flow_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCCOMPANY_TEST_PORT || 8471), PG_PORT = PORT + 10000;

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
  const r = await realFetch(base + url, { signal: AbortSignal.timeout(30000), method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
const soft = (who, method, url, body) => call(who, method, url, body, { ok: false });
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");

// ---------- データを仕込む ----------
//   東京商事（同じ会社が2行）／日本赤十字社と大阪府支部（ドメインが同じ・支店）／積水ハウスとリフォーム（電話が同じ・親子）／
//   求人サイトのドメインを共有する2社（つながない）／合併の試験の2社（あとで電話を同じにする）
const LK = "bales:会社の番号の試験";
const ROWS = [
  ["r1", "東京商事株式会社", "03-1111-1111", "https://www.tokyo-shoji.example.jp/"],
  ["r2", "株式会社東京商事", "03-1111-1111", ""],
  ["r3", "日本赤十字社", "03-2222-0001", "https://www.jrc.or.jp/"],
  ["r4", "日本赤十字社 大阪府支部", "06-2222-0002", "https://www.jrc.or.jp/osaka/"],
  ["r5", "積水ハウス株式会社", "06-3333-0001", ""],
  ["r6", "積水ハウスリフォーム株式会社", "06-3333-0001", ""],
  ["r7", "甲野工務店", "03-4444-0001", "https://kono.i-note.jp/"],
  ["r8", "乙川製作所", "03-4444-0002", "https://otokawa.i-note.jp/"],
  ["r9", "合併前商事", "03-5555-0001", ""],
  ["r10", "まるで別の運送", "03-5555-0002", ""],
  ["r13", "株式会社一高", "03-6666-0001", ""],          // 電話だけが同じで会社名に共通点が無い2社（2026-12-14 オーナー決定：別の会社にして「電話が同じ」）
  ["r14", "横田石油株式会社", "03-6666-0001", ""],
];
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, count, total, got) VALUES ($1,'会社の番号の試験','bales','done', now(), $2, $2, $2)`, [LK, ROWS.length]);
for (const [k, co, tel, url] of ROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK, k, JSON.stringify({ companyName: co, companyTel1: tel, companyUrl: url })]);
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);   // 本物は持ち越しを初めて使うときに作る
await q(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) VALUES ($1,'r1','田中','test')`, [LK]);
await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email) VALUES ($1,'r2','山田','y@test.local')`, [LK]);
await until(async () => (await q(`SELECT to_regclass('mc_call_leads') AS a, to_regclass('mc_call_lists') AS b`)).rows[0].b, 60000); await sleep(2000);
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('会社の番号の試験', $1) RETURNING id`, [[A, U]])).rows[0].id;
const LX = (await q(`INSERT INTO mc_call_lists (name, members, closed) VALUES ('閉じたリスト', $1, true) RETURNING id`, [[A, U]])).rows[0].id;
const lead = async (key, co, list = L1) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, seg) VALUES ($1,'bales',$2,$3,'0300000000','{}','{}') RETURNING id`, [list, `${LK}|${key}`, co])).rows[0].id;
const ids = {};
for (const [k, co] of ROWS) ids[k] = await lead(k, co);
ids.r6closed = await lead("r6", "積水ハウスリフォーム（閉じたリスト）", LX);

const C = await import(pathToFileURL(path.join(ROOT, "server", "mccompany.js")).href);
const CL = await import(pathToFileURL(path.join(ROOT, "server", "mccompanylink.js")).href);
const RID = await import(pathToFileURL(path.join(ROOT, "server", "mcrowid.js")).href);
const DB = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
const cidOf = async (k) => { const r = (await q(`SELECT m.company_id::text AS c FROM mochica_bales_rows r JOIN mc_company_row m ON m.row_id = r.id WHERE r.list_key=$1 AND r.row_key=$2`, [LK, k])).rows[0]; return r ? r.c : null; };
const relOf = async (a, b) => (await q(`SELECT kind, via FROM mc_company_rel WHERE (a=$1 AND b=$2) OR (a=$2 AND b=$1)`, [a, b])).rows[0] || null;
const runAll = async (opt = {}) => { let r; for (let i = 0; i < 30; i++) { r = await C.companyStep({ force: true, maxMs: 20e3, ...opt }); if (r.done) return r; if (/いま動いています/.test(r.note)) await sleep(500); } return r; };

await t("番号を付ける前でもリードの詳細は開け、関係は空。表もそのとき用意される／既定の読み先は旧・担当の決めは handoff", async () => {
  const d = await call(A, "GET", `/api/mccall/leads/${ids.r3}`); assert.deepEqual(d.rel, { items: [], more: 0, phone: [], phoneMore: 0 });
  assert.deepEqual(await C.relatedOfLead({ row_id: 999999, list_id: L1 }), { items: [], more: 0, phone: [], phoneMore: 0 });   // 行の番号があっても、会社の番号がまだ無ければ空
  const t1 =(await q(`SELECT to_regclass('mc_company') AS a, to_regclass('mc_company_row') AS b, to_regclass('mc_company_rel') AS c`)).rows[0];
  assert.ok(t1.a && t1.b && t1.c);
  assert.equal(CL.companyReadMode(), "uni");
  const r = await call(A, "GET", "/api/mccall/company"); assert.equal(r.mode, "uni"); assert.equal(r.prefer, "handoff");
});
await t("昼（窓の外）は動かない・管理者以外は 403", async () => {
  assert.equal((await soft(U, "GET", "/api/mccall/company?check=1")).status, 403);
  assert.equal((await soft(U, "POST", "/api/mccall/company/step")).status, 403);
  assert.equal((await soft(A, "POST", "/api/mccall/company/step")).status, 409);
  const r = await C.companyStep({}); assert.equal(r.done, false); assert.match(r.note, /夜の窓の外/);
});
await t("段階1の行の番号が揃うまでは待つ（確かめは ok にならない）", async () => {
  const r = await C.companyStep({ force: true }); assert.equal(r.done, false); assert.match(r.note, /行の番号/);
  assert.equal((await C.companyCheck()).ok, false);
});
await t("段階1を済ませてから force で番号が付き、確かめが ok になる", async () => {
  let r; for (let i = 0; i < 40; i++) { r = await RID.rowIdStep({ force: true, maxMs: 5000 }); if (r.done) break; }
  assert.equal(r.done, true, `段階1が終わりません：${r.note}`);
  const c0 = await C.companyCheck(); assert.equal(c0.ok, false); assert.match(c0.note, /まだ番号を付けていません/);
  const s = await runAll(); assert.equal(s.done, true, s.note);
  const c = await C.companyCheck();
  assert.equal(c.ok, true, JSON.stringify(c.live)); assert.equal(c.live.rows_without_company, 0); assert.equal(c.live.rows_to_gone_company, 0);
  assert.equal(c.last.done, true); assert.ok(c.last.numbering.companies >= 9);
});
await t("同じ会社は1つの番号・支店と親子は別の番号で関係として残る（電話・ドメイン）", async () => {
  const [c1, c2, c3, c4, c5, c6] = await Promise.all(["r1", "r2", "r3", "r4", "r5", "r6"].map(cidOf));
  assert.ok(c1 && c1 === c2, "東京商事の2行は同じ会社");
  assert.notEqual(c3, c4); assert.notEqual(c5, c6);
  const a = await relOf(c3, c4); assert.ok(a, "日本赤十字社と大阪府支部に関係がある"); assert.equal(a.kind, "branch"); assert.equal(a.via, "d");
  const b = await relOf(c5, c6); assert.ok(b, "積水ハウスとリフォームに関係がある"); assert.equal(b.kind, "parent"); assert.equal(b.via, "t");
  const last = (await C.companyCheck()).last;
  assert.ok(last.relations.total >= 2); assert.ok(last.excludedKeys.byKind["除外リストのドメイン"] >= 1, JSON.stringify(last.excludedKeys));
});
await t("電話だけが同じで会社名に共通点の無い2社は別の番号で、「電話が同じ」（kind=phone）の関係で結ぶ", async () => {
  const [c13, c14] = await Promise.all(["r13", "r14"].map(cidOf));
  assert.ok(c13 && c14); assert.notEqual(c13, c14);
  const r = await relOf(c13, c14); assert.ok(r, "一高と横田石油に関係がある"); assert.equal(r.kind, "phone"); assert.equal(r.via, "t");
  const last = (await C.companyCheck()).last;
  assert.equal(last.phoneSplit.count, 1); assert.equal(last.relations.byKind["電話が同じ（会社名に共通点なし）"], 1);
  assert.equal((await C.companyCheck()).live.relations["電話が同じ（会社名に共通点なし）"], 1);
});
await t("除外リストのドメイン（i-note.jp）を共有する2社は、つながず関係も作らない", async () => {
  const [c7, c8] = await Promise.all(["r7", "r8"].map(cidOf));
  assert.notEqual(c7, c8); assert.equal(await relOf(c7, c8), null);
});
await t("hold と handoff が別の人：既定は handoff の人が担当・hold の人は履歴（数字にも出る）", async () => {
  const hh = (await C.companyCheck()).last.holdHandoff;
  assert.equal(hh.holdVsHandoffDiffer, 1); assert.equal(hh.resolved.prefer, "handoff"); assert.equal(hh.resolved.ownerFromHandoff, 1); assert.equal(hh.resolved.historyKept, 1);
  assert.equal(hh.samples[0].owner, "山田"); assert.deepEqual(hh.samples[0].history.map((x) => x.member || x), ["田中"]);
});
await t("2回目の番号付け：番号は引き継がれ、まとまった会社の番号には移った先の印が付く（消さない）", async () => {
  const before = Object.fromEntries(await Promise.all(ROWS.map(async ([k]) => [k, await cidOf(k)])));
  // 合併の試験：別の運送を、合併前商事と電話が同じで名前の終わりの1字だけ違う「合併前商会」にする（書き方の揺れとみなして1社にまとまる）。新しい行も1つ足す
  //   （2026-12-14 から、電話だけが同じで会社名に共通点の無い2社はまとめない。下の一高と横田石油）
  await q(`UPDATE mochica_bales_rows SET data = data || '{"companyTel1":"03-5555-0001","companyName":"合併前商会"}'::jsonb WHERE list_key=$1 AND row_key='r10'`, [LK]);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'r11','{"companyName":"東京商事","companyTel1":"03-1111-1111"}'::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK]);
  await RID.rowIdStep({ force: true });
  const c1 = await C.companyCheck(); assert.equal(c1.ok, false, "番号の無い行があるうちは ok にならない"); assert.match(c1.note, /番号の無い行/);
  const s = await runAll({ fresh: true }); assert.equal(s.done, true, s.note);
  for (const k of ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"]) assert.equal(await cidOf(k), before[k], `${k} の番号が変わらない`);
  assert.equal(await cidOf("r11"), before.r1, "あとから入った東京商事も同じ番号");
  assert.equal(await cidOf("r10"), before.r9, "まとまった会社は合併前商事の番号を使う");
  const g = (await q(`SELECT gone_at, merged_into::text AS m FROM mc_company WHERE id=$1`, [before.r10])).rows[0];
  assert.ok(g && g.gone_at, "まとまった番号は消さずに印を付ける"); assert.equal(g.m, before.r9);
  const c = await C.companyCheck(); assert.equal(c.ok, true, c.note); assert.ok(c.last.numbering.keptIds >= 8); assert.equal(c.last.numbering.retiredIds, 1);
});
await t("リードの詳細に関係のある会社が出る（呼び名つき・閉じたリストは出さない）／関係が無い会社は空", async () => {
  const d3 = await call(A, "GET", `/api/mccall/leads/${ids.r3}`);
  assert.deepEqual(d3.rel.items.map((x) => [x.label, x.lead_id]), [["支店", ids.r4]]);
  const d4 = await call(A, "GET", `/api/mccall/leads/${ids.r4}`);
  assert.deepEqual(d4.rel.items.map((x) => [x.label, x.company]), [["本社", "日本赤十字社"]]);
  const d5 = await call(A, "GET", `/api/mccall/leads/${ids.r5}`);
  assert.deepEqual(d5.rel.items.map((x) => [x.label, x.lead_id]), [["子会社", ids.r6]], "閉じたリストのリードではなく、いまのリストのリードへ");
  const d6 = await call(A, "GET", `/api/mccall/leads/${ids.r6}`); assert.equal(d6.rel.items[0].label, "親会社");
  const d1 = await call(A, "GET", `/api/mccall/leads/${ids.r1}`); assert.deepEqual(d1.rel, { items: [], more: 0, phone: [], phoneMore: 0 });
  assert.deepEqual(await C.relatedOfLead({ row_id: null, list_id: L1 }), { items: [], more: 0, phone: [], phoneMore: 0 });
  // 「電話が同じ」（会社名に共通点が無い別の会社）は、親子・支店とは分けて phone で返す（2026-12-14 オーナー決定。画面では電話の印の見出しで分けて出す）
  const d13 = await call(A, "GET", `/api/mccall/leads/${ids.r13}`);
  assert.deepEqual(d13.rel.items, []); assert.deepEqual(d13.rel.phone.map((x) => [x.label, x.lead_id, x.company]), [["電話が同じ", ids.r14, "横田石油株式会社"]]);
  const d14 = await call(A, "GET", `/api/mccall/leads/${ids.r14}`);
  assert.deepEqual(d14.rel.phone.map((x) => x.lead_id), [ids.r13]);
});
await t("フラグ：管理者だけ・確かめが通らないと新にできない・新にすると統合リードが会社の番号で分かれ、旧に戻せる", async () => {
  assert.equal((await soft(U, "PUT", "/api/mccall/company/mode", { mode: "company" })).status, 403);
  assert.equal((await soft(A, "PUT", "/api/mccall/company/mode", { mode: "zzz" })).status, 400);
  const old = await DB.mcBalesUniEnsure();
  // 番号の無い行を1つ足して、わざと確かめを通らなくする
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,'r12','{"companyName":"番号まだ商店"}'::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK]);
  const bad = await soft(A, "PUT", "/api/mccall/company/mode", { mode: "company" });
  assert.equal(bad.status, 409); assert.match(bad.error, /確かめが通っていません/); assert.equal(CL.companyReadMode(), "uni");
  await q(`DELETE FROM mochica_bales_rows WHERE list_key=$1 AND row_key='r12'`, [LK]);
  assert.equal((await call(A, "PUT", "/api/mccall/company/mode", { mode: "company" })).mode, "company"); assert.equal(CL.companyReadMode(), "company");
  const nu = await DB.mcBalesUniEnsure();
  // 旧は積水ハウスとリフォーム、一高と横田石油を電話で1社にしていた。新は親子・「電話が同じ」で分ける（ほかは同じ）
  assert.equal(nu.uni, old.uni + 2, `旧 ${old.uni}社 → 新 ${nu.uni}社`);
  assert.equal((await call(A, "PUT", "/api/mccall/company/mode", { mode: "uni" })).mode, "uni");
  assert.equal((await DB.mcBalesUniEnsure()).uni, old.uni, "旧に戻すと前の数に戻る");
});
await t("道具 mochicall_rebuild_check：check=company_id で読める／companyRead・ownerPrefer は confirm 無しでは変えない／管理者だけ", async () => {
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcshobomcp.js")).href);
  const r = await S.shoboMcpCall("mochicall_rebuild_check", { check: "company_id" }, { user: A, isAdmin: true });
  const ck = r.check || r; assert.equal(ck.ok, true, JSON.stringify(r).slice(0, 300)); assert.ok(ck.last && ck.last.numbering);
  const no = await S.shoboMcpCall("mochicall_rebuild_check", { companyRead: "company" }, { user: A, isAdmin: true });
  assert.match(no.note, /confirm=true/); assert.equal(CL.companyReadMode(), "uni");
  const p0 = await S.shoboMcpCall("mochicall_rebuild_check", { ownerPrefer: "hold" }, { user: A, isAdmin: true });
  assert.match(p0.note, /confirm=true/);
  const p1 = await S.shoboMcpCall("mochicall_rebuild_check", { ownerPrefer: "hold", confirm: true }, { user: A, isAdmin: true });
  assert.equal(p1.prefer, "hold");
  // hold にした次の番号付けでは、担当は hold の人・handoff の人が履歴になる
  const s = await runAll({ fresh: true }); assert.equal(s.done, true, s.note);
  const hh = (await C.companyCheck()).last.holdHandoff; assert.equal(hh.resolved.prefer, "hold"); assert.equal(hh.samples[0].owner, "田中");
  const p2 = await call(A, "PUT", "/api/mccall/company/owner-prefer", { prefer: "handoff" }); assert.equal(p2.prefer, "handoff");
  await assert.rejects(() => S.shoboMcpCall("mochicall_rebuild_check", { check: "company_id" }, { user: U }), /管理者/);
});
await t("段階1のフラグ（rowLink）には触っていない", async () => {
  const L = await import(pathToFileURL(path.join(ROOT, "server", "mcrowlink.js")).href);
  assert.equal(L.rowLinkMode(), "src_key");
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
