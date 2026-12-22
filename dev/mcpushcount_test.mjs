// 施策（グループを今日かけるリストに入れる）の成果の数え方と、下見の理由の試験（2026-12-22 福井さん「MOCHICALL の施策が機能するように全部修正して」）
//
// 何を確かめるか（本物のサーバーを手元の DB で起動して、画面と同じ API で通す）：
//   1. 下見に、条件から外れた理由と件数が出る
//   2. 確定 → 本人の「かける」に実際に出る
//   3. 施策分析：かけた結果・まとめた先でかけた分を数え、かけ終わり・入れ直しでも消えない。人が止めたら除く
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcpushcount_test.mjs（ポート 8763・18763）
process.env.MC_TODAY_N = "100";
import crypto from "node:crypto";
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.T_PORT || 8763), PG_PORT = PORT + 10000;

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
process.env.MC_MUST_OFF ??= "1";   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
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


// ---------- 準備：人・リスト管理（Bales）の取り込み ----------
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験が長くかかると途中でリードが足され、件数がずれるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U, NAITO_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email, NAITO = NAITO_U.email;
// 名簿（ダッシュボードのインサイド）にメールを結ぶ：入れる相手は名簿の人だけ
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "森康晴", email: MORI });
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "内藤賴郁亜", email: NAITO });
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:施策", sha = (s) => crypto.createHash("sha1").update(s).digest("hex");
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'施策',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const MORI_N = "森 康晴", NAITO_N = "内藤 賴郁亜";
let seq = 0;
const put = (k, cn, tel, { sid = "", extra = {}, asg = null } = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, sf, run_at, hot, assign_name, seq, apo_p) VALUES ($1,$2,$3,$4,$5,1,$6,$7,0.05)`,
  [LK, k, JSON.stringify({ companyName: cn, companyTel1: tel, businessCategory: "金属製造", numberOfEmployees: "150", "leadSources.0.name": "失注リサイクル", ...extra }), JSON.stringify(sid ? { lead: { id: sid } } : {}), run, asg, seq++]);
await put("9001", "森の持ち1", "03-7000-9001", { asg: MORI_N, extra: { operatorName: MORI_N } });
await put("9002", "内藤の持ち1", "03-7000-9002", { asg: NAITO_N, extra: { operatorName: NAITO_N } });
const L = (await call(A, "POST", "/api/mccall/lists", { name: "試験のリスト", members: [] })).id;
await call(A, "PUT", `/api/mccall/lists/${L}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
const lead = async (rk, cn, tel, sid) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, sf_lead_id) VALUES ($1,'bales',$2,$3,$4,$5) RETURNING id`, [L, `${LK}|${rk}`, cn, tel, sid || null])).rows[0].id;
const keys = async (rk, cn, tel) => { const id = rk; await q(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ('co', $1, $3), ('tel', $2, $3) ON CONFLICT DO NOTHING`, [cn, tel.replace(/\D/g, ""), id]); };
const ID = {};
const mk = async (n, cn, tel, { lsid = "", rsid = "", rtel = tel, key = sha(n), extra = {} } = {}) => { await put(n, cn, rtel, { sid: rsid, extra }); ID[n] = await lead(key, cn, tel, lsid); await keys(ID[n], cn, tel); };
await mk("1001", "施策社ア", "03-7100-0001", { key: "1001" });
await mk("1002", "施策社イ", "03-7100-0002", { key: "1002" });
await mk("1004", "施策社エ", "03-7100-0004", { key: "1004", extra: { callResult: "担当者接触：お断り" } });   // 条件外 → 入れない
await mk("1005", "施策社オ", "03-7100-0005", { key: "1005" });
//   起動の直後に裏で始まる数え（会社を入れる前の行を読んでいる）に相乗りすると、判定の無い会社が残る。全部に判定が付くまで数え直す
for (let i = 0; i < 20; i++) {
  await call(A, "GET", "/api/mccall/flow?fresh=1");
  const r = (await q(`SELECT (SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1)::int AS a, (SELECT count(*) FROM mc_flow_rows WHERE list_key=$1)::int AS b`, [LK])).rows[0];
  if (r.a === r.b) break; await new Promise((ok) => setTimeout(ok, 1000));
}
console.log("準備ができました");
const GID = (await call(A, "POST", "/api/mccall/cuts/saved", { name: "過去失注の施策", filters: { q: "施策社" } })).item.id;
const shown = async () => new Set((await call(MORI, "GET", "/api/mccall/queue")).items.map((x) => x.id));
const meas = async () => { const j = await call(A, "GET", "/api/mccall/measana?fresh=1&wait=1"), g = j.groups; return [...g.on, ...g.off, ...g.idle].find((x) => x.id === GID) || null; };

let PV, R1;
await t("下見：条件から外れた会社の理由と件数が出る", async () => {
  PV = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, people: [MORI] });
  const s = JSON.stringify({ ...PV, per: 0 });
  assert.equal(PV.placed, 3, s); assert.equal(PV.skip.notCallable, 1, s);
  assert.equal(PV.why.length, 1, s); assert.equal(PV.why[0].n, 1, s); assert.ok(PV.why[0].why, s);
});
await t("確定すると、本人の「かける」に施策の会社が出る。条件外は出ない", async () => {
  R1 = await call(A, "POST", "/api/mccall/flow/push/run", { token: PV.token });
  const s = await shown();
  assert.ok(s.has(ID["1001"]) && s.has(ID["1002"]) && s.has(ID["1005"]), `出ていない：${[...s]} / ${JSON.stringify(ID)}`);
  assert.ok(!s.has(ID["1004"]), "条件外の会社が出ている");
});
const log = (id, outcome) => q(`WITH g AS (INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, biz) VALUES ($1,$2,$3,'person',$4,'MOCHICA') RETURNING 1) UPDATE mc_call_leads SET last_at = now(), last_outcome = $4 WHERE id = $1`, [id, L, MORI, outcome]);
await t("施策分析：施策の会社の架電を数える。まとめた先のリードでかけた分も数える", async () => {
  await log(ID["1001"], "apo"); await log(ID["1002"], "reject");
  //   オは、あとから見つかった重複としてまとめられ、まとめた先でかけた
  const to = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'csv','m1','まとめ先','03-7100-8888') RETURNING id`, [L])).rows[0].id;
  await q(`UPDATE mc_call_leads SET dup_of=$2 WHERE id=$1`, [ID["1005"], to]); await log(to, "follow");
  const g = await meas(); assert.ok(g, "グループが出ていない");
  assert.equal(g.calls, 3, JSON.stringify(g)); assert.equal(g.apo, 1);
});
await t("施策分析：かけ終わりで自動で止まっても成果が残る。入れ直しても前の分が残る。人が止めたら除く", async () => {
  await q(`UPDATE mc_grp_push SET stop_at = now(), stop_by = 'かけ終わり' WHERE id=$1`, [R1.id]);
  assert.equal(((await meas()) || {}).calls, 3, "かけ終わったら成果が消えた");
  await q(`UPDATE mc_grp_push SET stop_by = '入れ直し（管理者）' WHERE id=$1`, [R1.id]);
  const nx = (await q(`INSERT INTO mc_grp_push (group_id, name, n) VALUES ($1,'過去失注の施策',0) RETURNING id`, [GID])).rows[0].id;
  assert.equal(((await meas()) || {}).calls, 3, "入れ直したら前の成果が消えた");
  await q(`UPDATE mc_grp_push SET stop_at = now(), stop_by = $2 WHERE id=$1`, [nx, A]);
  assert.equal(await meas(), null, "人が止めた施策が残っている（止めた分は除く決め）");
});
console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
