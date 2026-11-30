// 利用ATSの推定を全リードで回す仕組み（server/mcats.js）の試験（2026-11-30 福井さん「ASUMO の利用ATS推定システムを MOCHICALL に移植」）
//
// 何を確かめるか：
//   A. 1社の判定（通信なし・偽のサイト）：新卒の証拠がある ATS の画面に行き着いた会社は ATS 名／メールで受ける会社は「無し」／
//      ATS の画面に新卒の証拠が無ければ空（それらしい値を出さない）／読めない会社は「失敗」（3日後に読み直す）／公式サイトの決め方
//   B. 本物のサーバーと手元の DB：調べる会社は SF の利用中ATS が空・公式サイトが分かる会社だけ・同じ会社は1回、
//      保存した値が切り口「競合 ATS の利用」に出る（SF の値・架電で聞いた値が先）、読めなかった日に前の値を消さない、
//      状態の API・始める／止める（管理者だけ）・1社だけ試す（外につながらなくても落ちない）
//
// 判定の規則そのものは dev/mcats_*.test.mjs（ASUMO の試験126件を移したもの）で見ている。
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから起動する。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（dev/demo など）> node dev/mcats_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8396, PG_PORT = 18396;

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
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0",
  MCCALL_CUTWEB: "0", MCCALL_INTENT: "0",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}

// ====================== A. 1社の判定（通信なし） ======================
const M = await import(pathToFileURL(path.join(ROOT, "server", "mcats.js")).href);
const NOW = new Date("2026-11-30T10:00:00+09:00");
const PAGES = {
  // 新卒の応募画面（sonar）に卒年がある → sonarATS
  "https://www.sonar-co.co.jp/": `<html><body><a href="/recruit/">採用情報</a></body></html>`,
  "https://www.sonar-co.co.jp/recruit/": `<html><body><h2>新卒採用</h2><a href="https://sonarco-recruit.snar.jp/index.aspx">エントリー</a></body></html>`,
  "https://sonarco-recruit.snar.jp/index.aspx": `<html><body>2028年新卒採用 プレエントリー受付中</body></html>`,
  // ATS の画面に新卒の証拠が無い → 書かない
  "https://www.login-co.co.jp/": `<html><body><a href="/recruit/">採用情報</a></body></html>`,
  "https://www.login-co.co.jp/recruit/": `<html><body><h2>新卒採用</h2><a href="https://loginco-recruit.snar.jp/index.aspx">エントリー</a></body></html>`,
  "https://loginco-recruit.snar.jp/index.aspx": `<html><body>ログイン</body></html>`,
  // メールで受ける → 無し（連絡先は架空）
  "https://www.mail-co.co.jp/": `<html><body><a href="/recruit/">採用情報</a></body></html>`,
  "https://www.mail-co.co.jp/recruit/": `<html><body><section><h2>新卒採用エントリー</h2><p>ご応募は採用担当 saiyo@mail-co.co.jp までメールにてお願いいたします。</p></section></body></html>`,
};
const fakeGet = (calls = []) => async (url) => { calls.push(url); const h = PAGES[url]; return h == null ? { finalUrl: url, error: "http-404" } : { html: h, finalUrl: url, status: 200 }; };

await t("A1 新卒の証拠がある ATS の画面に行き着いた会社は ATS 名（根拠は応募画面）", async () => {
  const r = await M.judgeCompany({ company: "株式会社ソナー", site: "https://www.sonar-co.co.jp/" }, { get: fakeGet(), now: NOW });
  assert.equal(r.value, "sonarATS", r.reason); assert.match(r.evidence, /snar\.jp/); assert.equal(r.failed, false); assert.ok(r.pages >= 2);
});
await t("A2 ATS の画面に新卒の証拠が無ければ空（それらしい値を出さない）", async () => {
  const r = await M.judgeCompany({ company: "株式会社ログイン", site: "https://www.login-co.co.jp/" }, { get: fakeGet(), now: NOW });
  assert.equal(r.value, null, r.reason); assert.ok(r.reason);
});
await t("A3 メールで受ける会社は「無し」", async () => {
  const r = await M.judgeCompany({ company: "株式会社メール", site: "https://www.mail-co.co.jp/" }, { get: fakeGet(), now: NOW });
  assert.equal(r.value, "無し", r.reason);
});
await t("A4 読めない会社は失敗（値なし）・取得係が例外を投げても落ちない", async () => {
  const r = await M.judgeCompany({ company: "株式会社読めない", site: "https://www.nothing.co.jp/" }, { get: fakeGet(), now: NOW });
  assert.equal(r.value, null); assert.equal(r.failed, true);
  const r2 = await M.judgeCompany({ company: "株式会社例外", site: "https://www.throw.co.jp/" }, { get: async () => { throw new Error("boom"); }, now: NOW });
  assert.equal(r2.value, null); assert.equal(r2.failed, true);
});
await t("A5 公式サイトの決め方：媒体・法人情報・検索のページは使わず、入口（ドメイン直下）から読む", () => {
  assert.equal(M.siteOf(["https://job.mynavi.jp/28/pc/search/corp1/outline.html", "https://info.gbiz.go.jp/hojin/x", "www.acme.co.jp/about"]), "https://www.acme.co.jp/");
  assert.equal(M.siteOf(["https://www.acme.co.jp/company/profile.html"]), "https://www.acme.co.jp/");
  assert.equal(M.siteOf(["", "なし", "https://www.wantedly.com/companies/x"]), "");
});
await t("A6 politeGet の答え（{ error }）を判定の取得係の形（{ err }）に直す", async () => {
  const f = M.fetcherOf(async () => ({ finalUrl: "https://x.jp/", blocked: true, error: "robots-disallow" }));
  assert.deepEqual(await f("https://x.jp/"), { err: "robots-disallow" });
  const g = M.fetcherOf(async () => ({ html: "<p>a</p>", finalUrl: "https://x.jp/a", status: 200 }));
  assert.deepEqual(await g("https://x.jp/"), { html: "<p>a</p>", finalUrl: "https://x.jp/a" });
});

// ====================== B. 本物のサーバーと手元の DB ======================
const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch {
  console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();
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
const jar = {};
async function call(who, method, url, body, { ok = true } = {}) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");   // リスト管理の表を作らせる（属性の計算が読む）
await call(A, "GET", "/api/mccall/ats");            // 推定の表を作らせる
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('ATS 試験','{}') RETURNING id`)).rows[0].id;
const LS = (await q(`INSERT INTO mc_call_lists (name, members, stock) VALUES ('保管 試験','{}',true) RETURNING id`)).rows[0].id;
const lead = async (list, key, company, phone, data = {}, info = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, info) VALUES ($1,'csv',$2,$3,$4,$5,$6) RETURNING id`,
  [list, key, company, phone, JSON.stringify(data), JSON.stringify(info)])).rows[0].id;
await lead(L1, "a1", "株式会社ソナー", "03-1000-0001", {}, { web: "https://www.sonar-co.co.jp/recruit/" });
await lead(LS, "a1b", "株式会社ソナー", "03-1000-0002", {}, { web: "www.sonar-co.co.jp" });         // 同じ会社が保管のリストにも（1回だけ）
await lead(L1, "a2", "株式会社メール", "03-1000-0003", {}, { web: "https://www.mail-co.co.jp/" });
await lead(L1, "a3", "株式会社SFあり", "03-1000-0004", { 利用中ATS: "HRMOS" }, { web: "https://www.sfari.co.jp/" });   // SF に値がある会社は読まない
await lead(L1, "a4", "株式会社サイトなし", "03-1000-0005", {}, { web: "https://job.mynavi.jp/28/pc/search/corp9/outline.html" });
await lead(L1, "a5", "株式会社ログイン", "03-1000-0006", {}, { web: "https://www.login-co.co.jp/" });
await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 属性（seg）を計算させる
const cutVals = async (k) => { const d = await call(A, "POST", "/api/mccall/cuts", { filters: {} }); return Object.fromEntries(((d.cuts.find((c) => c.k === k) || {}).items || []).map((x) => [x.v, x.n])); };

let picked;
await t("B1 調べる会社は SF の利用中ATS が空で公式サイトが分かる会社だけ・同じ会社は1回", async () => {
  picked = await M.pickCompanies(20);
  assert.deepEqual(picked.map((x) => x.company).sort(), ["株式会社ソナー", "株式会社メール", "株式会社ログイン"].sort());
  assert.equal(picked.find((x) => x.company === "株式会社ソナー").site, "https://www.sonar-co.co.jp/");
  const ns = (await q(`SELECT site, reason FROM mc_ats WHERE company = '株式会社サイトなし'`)).rows[0];
  assert.ok(ns && ns.site === "", "サイトが分からない会社は印だけ付けて、しばらく選ばない");
  assert.ok(!(await M.pickCompanies(20)).some((x) => x.company === "株式会社サイトなし"));
});
await t("B2 保存した値が切り口「競合 ATS の利用」に出る（SF の値が先・無し は ATS なし側）", async () => {
  for (const c of picked) await M.saveCompany(c, await M.judgeCompany(c, { get: fakeGet(), now: NOW }));
  const v = await cutVals("competitor");
  assert.equal(v["競合 ATS を利用中（サイトで推定）"], 2, JSON.stringify(v));   // ソナー（2リスト）
  assert.equal(v["新卒の ATS なし（サイトで推定）"], 1, JSON.stringify(v));    // メール
  assert.equal(v["競合を利用中"], 1, JSON.stringify(v));                         // SF に HRMOS
  assert.equal(v["競合の印なし"], 2, JSON.stringify(v));                         // ログイン（分からない）・サイトなし
});
await t("B3 調べ終えた会社は次に選ばれない・読めなかった日に前の値を消さない", async () => {
  assert.equal((await M.pickCompanies(20)).length, 0);
  const s = picked.find((x) => x.company === "株式会社ソナー");
  await M.saveCompany(s, { value: null, vendor: "", reason: "http-503", evidence: "", grade: "", entry: "", pages: 0, failed: true });
  const row = (await q(`SELECT value, evidence, next_at FROM mc_ats WHERE ckey = $1`, [s.ckey])).rows[0];
  assert.equal(row.value, "sonarATS"); assert.match(row.evidence, /snar\.jp/);
  assert.ok(new Date(row.next_at) - Date.now() < 4 * 86400e3, "失敗は3日後に読み直す");
});
await t("B4 架電画面の「ひと目で」に出す推定（会社名で引く）", async () => {
  const a = await M.atsOfCompany("株式会社ソナー");
  assert.equal(a.value, "sonarATS"); assert.equal(a.none, false);
  assert.equal((await M.atsOfCompany("株式会社メール")).none, true);
  assert.equal(await M.atsOfCompany("株式会社どこにもない"), null);
});
await t("B5 状態の API：今日の数・内訳・最近の会社（管理者だけ）", async () => {
  const d = await call(A, "GET", "/api/mccall/ats?fresh=1");
  assert.equal(d.on, false, "MCCALL_ATS_AUTOSTART=0 では最初は止めておく");
  assert.equal(d.read, 3); assert.equal(d.noSite, 1); assert.equal(d.valued, 2);
  assert.equal(d.today, 3);
  assert.ok(d.byValue.some((x) => x.value === "sonarATS" && x.n === 1), JSON.stringify(d.byValue));
  assert.ok(d.recent.length === 3, JSON.stringify(d.recent.map((r) => r.company)));
  const ng = await call(U, "GET", "/api/mccall/ats", null, { ok: false });
  assert.ok(ng.status === 403 || ng.status === 401, `status ${ng.status}`);
});
await t("B6 始める／止めるは管理者だけ・MCCALL_ATS=0 のときは試すも読まない", async () => {
  const ng = await call(U, "POST", "/api/mccall/ats/switch", { on: true }, { ok: false });
  assert.ok(ng.status === 403 || ng.status === 401, `status ${ng.status}`);
  assert.equal((await call(A, "POST", "/api/mccall/ats/switch", { on: false })).on, false);
  process.env.MCCALL_ATS = "0";
  try { assert.equal((await call(A, "POST", "/api/mccall/ats/try", { company: "株式会社メール" }, { ok: false })).status, 400); }
  finally { delete process.env.MCCALL_ATS; }
});
await t("B7 1社だけ試す：範囲に無い会社は断る・外につながらなくても落ちずに保存する（前の値は残す）", async () => {
  assert.equal((await call(A, "POST", "/api/mccall/ats/try", { company: "株式会社どこにもない" }, { ok: false })).status, 404);
  const r = await call(A, "POST", "/api/mccall/ats/try", { company: "株式会社メール" });
  assert.equal(r.company, "株式会社メール"); assert.equal(r.failed, true, JSON.stringify(r));
  assert.equal((await M.atsOfCompany("株式会社メール")).value, "無し");
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
