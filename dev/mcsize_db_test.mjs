// 従業員数・採用人数の調べ（server/mcsize.js）の DB まわりの試験（2026-12-08 福井さん「従業員数を全件埋める・採用目標も調べる」）
//
// 何を確かめるか（本物のサーバーと手元の PGlite。外への通信は全部断る）：
//   B1 調べる会社は、かけるリストで従業員数か採用人数が分からない会社だけ・同じ会社は1回・保管のリストは入れない
//   B2 見つかった従業員数は、同じ会社のすべてのリードの research.employees に写る（企業調査の値があれば上書きしない）・出どころの URL も残る
//   B3 見つかった採用人数は、切り口「採用人数」に出る（HIRE_EST が mc_size を読む）
//   B4 一度調べた会社は次に選ばない・見つからなかった回で前の値を消さない
//   B5 数えの API（管理者だけ）・人が調べた値の取り込みは出どころの URL が要る
//   B12 検索なしの採用人数の道（server/mchires.js）に渡す新卒媒体・メールのドメイン・読んだ記録（mc_hires_free）
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcsize_db_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";


const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8397, PG_PORT = 18397;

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
  MCCALL_CUTWEB: "0", MCCALL_INTENT: "0", MCCALL_SIZE: "0",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}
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
await call(A, "GET", "/api/mccall/ats");            // MOCHICALL の表を作らせる（mcats_test と同じ）
const M = await import(pathToFileURL(path.join(ROOT, "server", "mcsize.js")).href);
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('従業員 試験','{}') RETURNING id`)).rows[0].id;
const LS = (await q(`INSERT INTO mc_call_lists (name, members, stock) VALUES ('保管 試験','{}',true) RETURNING id`)).rows[0].id;
const lead = async (list, key, company, data = {}, research = null) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, research) VALUES ($1,'csv',$2,$3,'03-1000-0000',$4,$5) RETURNING id`,
  [list, key, company, JSON.stringify(data), research ? JSON.stringify(research) : null])).rows[0].id;
const a1 = await lead(L1, "a1", "株式会社アルファ");
const a2 = await lead(L1, "a2", "株式会社アルファ");                                  // 同じ会社がもう1行
await lead(L1, "b1", "株式会社ベータ", { 従業員数: "250" });                           // 元の行に従業員数がある（採用人数だけ分からない）
const c1 = await lead(L1, "c1", "株式会社ガンマ", {}, { employees: "80名", at: "x" }); // 企業調査の人数がある
await lead(LS, "s1", "株式会社保管だけ");                                             // 保管のリストだけ
await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 属性（seg）を計算させる
const cutVals = async (k) => { const d = await call(A, "POST", "/api/mccall/cuts", { filters: {} }); return Object.fromEntries(((d.cuts.find((c) => c.k === k) || {}).items || []).map((x) => [x.v, x.n])); };

let picked;
await t("B1 調べる会社は、分からない値がある会社だけ・同じ会社は1回・保管のリストは入れない", async () => {
  picked = await M.pickCompanies(20);
  const names = picked.map((x) => x.company).sort();
  assert.deepEqual(names, ["株式会社アルファ", "株式会社ガンマ", "株式会社ベータ"].sort(), JSON.stringify(names));
  const beta = M.targetOf(picked.find((x) => x.company === "株式会社ベータ"));
  assert.equal(beta.have.emp.n, -1, "元の行に従業員数があれば従業員数は調べない");
  assert.equal(beta.have.hires, null);
  const alpha = M.targetOf(picked.find((x) => x.company === "株式会社アルファ"));
  assert.equal(alpha.have.emp, null);
});
await t("B2 見つかった従業員数は同じ会社のすべてのリードに写る（企業調査の値は上書きしない）", async () => {
  await M.saveSize(picked.find((x) => x.company === "株式会社アルファ").k, "株式会社アルファ",
    { emp: { n: 320, src: "公式サイト（会社概要）", url: "https://alpha.example.jp/company/" }, hires: { n: 8, year: "2027年卒", kind: "新卒・募集人数", src: "マイナビ2027", url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html" }, tried: ["Web検索（従業員数）"] });
  for (const id of [a1, a2]) {
    const r = (await q(`SELECT research FROM mc_call_leads WHERE id=$1`, [id])).rows[0].research;
    assert.equal(r.employees, "320名"); assert.equal(r.empUrl, "https://alpha.example.jp/company/"); assert.equal(r.empBy, "公式サイト（会社概要）");
  }
  await M.saveSize(picked.find((x) => x.company === "株式会社ガンマ").k, "株式会社ガンマ", { emp: { n: 999, src: "x", url: "https://g.example.jp/" }, hires: null, tried: [] });
  assert.equal((await q(`SELECT research->>'employees' AS e FROM mc_call_leads WHERE id=$1`, [c1])).rows[0].e, "80名");
});
await t("B3 見つかった採用人数が切り口「採用人数」に出る（6〜10名）", async () => {
  const v = await cutVals("hires");
  assert.equal(v["6〜10名"], 2, JSON.stringify(v));   // アルファの2行
});
await t("B4 一度調べた会社は次に選ばない・見つからなかった回で前の値を消さない", async () => {
  const again = (await M.pickCompanies(20)).map((x) => x.company);
  assert.ok(!again.includes("株式会社アルファ"), JSON.stringify(again));
  const k = picked.find((x) => x.company === "株式会社アルファ").k;
  await M.saveSize(k, "株式会社アルファ", { emp: null, hires: null, tried: ["gBizINFO"] });
  const s = (await q(`SELECT emp, hires, tries FROM mc_size WHERE ckey=$1`, [k])).rows[0];
  assert.equal(s.emp, 320); assert.equal(s.hires, 8); assert.equal(s.tries, 2);
});
await t("B5 数えの API は管理者だけ・ICP の判定（従業員100名以上・採用6名以上）", async () => {
  assert.equal((await call(U, "GET", "/api/mccall/size/stats", null, { ok: false })).status, 403);
  const s = await call(A, "GET", "/api/mccall/size/stats?fresh=1");
  assert.equal(s.all.n, 4, JSON.stringify(s.all));   // アルファ2・ベータ・ガンマ（保管は入らない）
  assert.equal(s.all.emp, 4);                         // アルファ2（調べた）・ベータ（元の行）・ガンマ（企業調査）
  assert.equal(s.all.icpIn, 2);                       // アルファ（320名・8名）
  assert.equal(s.all.icpOut, 1);                      // ガンマ（80名）
});
await t("B6 人が調べた値の取り込みは出どころの URL が要る", async () => {
  const r = await call(A, "POST", "/api/mccall/size/import", { rows: [{ company: "株式会社ベータ", hires: 12, hiresKind: "新卒・募集人数", hiresYear: "2027年卒", hiresSrc: "リクナビ2027" }, { company: "株式会社ベータ", hires: 12, hiresUrl: "https://job.rikunabi.com/2027/company/r1/", hiresKind: "新卒・募集人数", hiresYear: "2027年卒", hiresSrc: "リクナビ2027" }] });
  assert.equal(r.saved, 1); assert.equal(r.ng.length, 1);
  const v = await cutVals("hires");
  assert.equal(v["11〜20名"], 1, JSON.stringify(v));
});

await t("B7 マイナビの番号を残し、企業ページを読んだ結果は分からなかった項目だけに入る（読んだ時刻も入る）", async () => {
  const k = picked.find((x) => x.company === "株式会社ベータ").k;
  await M.saveSize(k, "株式会社ベータ", { emp: null, hires: null, tried: ["Web検索（従業員数）"], mynaviId: "123", pri: 0 });
  let s = (await q(`SELECT mynavi_id, pri, mynavi_at FROM mc_size WHERE ckey=$1`, [k])).rows[0];
  assert.equal(s.mynavi_id, "123"); assert.equal(s.pri, 0); assert.equal(s.mynavi_at, null);
  //   読む順番（2026-12-25 オーナー）：今日の分 → 担当あり → いまのかけるリスト → ほか。保存した順位（pri）や古さより先に見る
  await q(`INSERT INTO mc_size (ckey, company, mynavi_id, pri, at) VALUES ('zr-else','ほか','901',0, now() - interval '9 days'), ('zr-call','かける','902',3, now() - interval '3 days'), ('zr-own','担当','903',3, now()), ('zr-today','今日','904',3, now())`);
  M._testMynavi.setRanks({ "zr-call": 2, "zr-own": 1, "zr-today": 0 });
  //   （読んだ印を付けないあいだは列を作り直して同じ会社を返すので、待っている会社の数だけ取る）
  const wait = Number((await q(`SELECT count(*) AS n FROM mc_size WHERE mynavi_id IS NOT NULL AND mynavi_at IS NULL AND (hires IS NULL OR emp IS NULL)`)).rows[0].n);
  const order = []; for (let i = 0; i < wait; i++) order.push((await M._testMynavi.next(false)).ckey);
  assert.deepEqual(order.filter((x) => /^zr-/.test(x)), ["zr-today", "zr-own", "zr-call", "zr-else"]);
  //   ほかの処理が先に読み終えた会社は飛ばす
  M._testMynavi.setRanks({ "zr-today": 0, "zr-own": 1 }); assert.equal((await M._testMynavi.next(false)).ckey, "zr-today");
  await q(`UPDATE mc_size SET mynavi_at = now() WHERE ckey = 'zr-own'`); assert.notEqual((await M._testMynavi.next(false)).ckey, "zr-own");
  await q(`DELETE FROM mc_size WHERE ckey LIKE 'zr-%'`);
  //   本物の順位も作れる（かけるリストのリードが入る）
  M._testMynavi.setRanks(null); const ranks = await M.mynaviRanks(); assert.ok(ranks.size > 0 && [...ranks.values()].every((v) => [0, 1, 2].includes(v)), JSON.stringify([...ranks]));
  M._testMynavi.setRanks({});
  await M.saveMynavi(k, { url: "https://job.mynavi.jp/27/pc/search/corp123/outline.html", year: "27", emp: 260, planned: null, hired: { n: 9, year: "2026" } });
  s = (await q(`SELECT emp, hires, hires_kind, hires_year, mynavi_at FROM mc_size WHERE ckey=$1`, [k])).rows[0];
  assert.equal(s.emp, 260); assert.equal(s.hires, 12, "人が入れた 12 名は上書きしない"); assert.ok(s.mynavi_at);
});

// 2026-12-14 検索に止められる動きの直し・夜ごとの伸びの数え
await t("B7b 同名の会社を見分けるために開くマイナビのページ：かけるリストの会社と同名で所在地が空の行だけ・一度開いたら60日は選ばない（2026-12-25）", async () => {
  const D = await import(pathToFileURL(path.join(ROOT, "server", "mcmedia.js")).href);
  await D.newgradOf({ company: "表を作らせる会社" });
  const old = (await q(`SELECT newgrad FROM mc_call_leads WHERE id=$1`, [c1])).rows[0].newgrad;
  await q(`UPDATE mc_call_leads SET newgrad=$2::jsonb WHERE id=$1`, [c1, JSON.stringify({ st: null, note: "試験", amb: ["job-mynavi"] })]);
  const k = D.mediaKey("株式会社ガンマ"), z = D.mediaKey("株式会社アルファ");
  await q(`INSERT INTO mc_media_corpus (media, item, mkey, company, pref, phone) VALUES ('job-mynavi','z1',$1,'ガンマ','',''), ('job-mynavi','z2',$1,'ガンマ','','0312345678'), ('job-mynavi','z3',$1,'ガンマ','東京都',''), ('job-mynavi','z4',$2,'アルファ','','')`, [k, z]);
  assert.deepEqual((await D.mynaviFillTargets(90)).sort(), ["z1", "z2"], "所在地がある行・同名の印の無い会社は開かない");
  await D.mynaviFillSave("z1", {}); await D.mynaviFillSave("z2", { pref: "大阪府" });
  assert.deepEqual(await D.mynaviFillTargets(90), []);
  assert.deepEqual((await q(`SELECT pref, phone FROM mc_media_corpus WHERE item='z2'`)).rows[0], { pref: "大阪府", phone: "0312345678" });
  await q(`DELETE FROM mc_media_corpus WHERE item LIKE 'z%'`); await q(`UPDATE mc_call_leads SET newgrad=$2::jsonb WHERE id=$1`, [c1, old ? JSON.stringify(old) : null]);
});
await t("B8 検索に止められた回は、前に当たった道を消さずに足し、休みが明けたら調べ直す（retryAt）", async () => {
  const k = picked.find((x) => x.company === "株式会社ベータ").k;
  const before = (await q(`SELECT tried FROM mc_size WHERE ckey=$1`, [k])).rows[0].tried.tried;
  const at = Date.now() + 15 * 60e3;
  await M.saveSize(k, "株式会社ベータ", { emp: null, hires: null, tried: ["gBizINFO", "検索に止められた（あとで調べ直す）"], wait: true, retryAt: at });
  const s = (await q(`SELECT tried, next_at, emp, hires FROM mc_size WHERE ckey=$1`, [k])).rows[0];
  for (const x of [...before, "gBizINFO", "検索に止められた（あとで調べ直す）"]) assert.ok(s.tried.tried.includes(x), JSON.stringify(s.tried));
  assert.ok(Math.abs(new Date(s.next_at).getTime() - at) < 2000, String(s.next_at));
  assert.equal(s.emp, 260); assert.equal(s.hires, 12, "前の値は消さない");
  //   ふつうに調べ終えた回は、その回の道だけにする（止められた印が残り続けない）
  await M.saveSize(k, "株式会社ベータ", { emp: null, hires: null, tried: ["Web検索（従業員数）"] });
  assert.deepEqual((await q(`SELECT tried FROM mc_size WHERE ckey=$1`, [k])).rows[0].tried.tried, ["Web検索（従業員数）"]);
});
await t("B9 検索の休み中は、検索なしで進められる会社だけ選ぶ・skip の会社は選ばない・担当だけ（owned）", async () => {
  await q(`DELETE FROM mc_size`);
  await lead(L1, "d1", "株式会社デルタ");                 // 従業員数も採用人数も分からない
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  const all = (await M.pickCompanies(20)).map((x) => x.company).sort();
  assert.deepEqual(all, ["株式会社アルファ", "株式会社ガンマ", "株式会社ベータ", "株式会社デルタ"].sort(), JSON.stringify(all));
  //   アルファ・ガンマ・ベータは従業員数が分かっていて採用人数だけ足りない（マイナビも分からない）→ 検索が要るので休み中は選ばない
  const ns = await M.pickCompanies(20, { noSearch: true });
  assert.deepEqual(ns.map((x) => x.company), ["株式会社デルタ"], JSON.stringify(ns.map((x) => x.company)));
  //   skip の会社は選ばない（かけるリストに残りが無いので全件＝保管のリストへ広がる）
  const sk = await M.pickCompanies(20, { noSearch: true, skip: [ns[0].k] });
  assert.deepEqual(sk.map((x) => x.company), ["株式会社保管だけ"]);
  assert.deepEqual(await M.pickCompanies(20, { owned: true }), [], "担当がいる会社は無い");
});
await t("B12 検索なしの採用人数の道（2026-12-15）：新卒媒体・メールのドメインがある会社は検索の休み中も選ぶ・読んだ会社は30日選ばない", async () => {
  //   ベータ：メールの社名ドメインがある（フリーメールでない）。ガンマ：新卒媒体（マイナビ以外）の企業ページがある。アルファ：どちらも無い
  await q(`UPDATE mc_call_leads SET data = data || '{"email":"info@beta-corp.co.jp"}'::jsonb WHERE company = '株式会社ベータ'`);
  await q(`UPDATE mc_call_leads SET newgrad = '{"media":[{"id":"onecareer","url":"https://www.onecareer.jp/companies/1/recruitment_courses"},{"id":"gakujo","url":"https://www.gakujo.ne.jp/"}]}'::jsonb WHERE company = '株式会社ガンマ'`);
  await q(`UPDATE mc_call_leads SET data = data || '{"email":"someone@gmail.com"}'::jsonb WHERE company = '株式会社アルファ'`);
  const ns = await M.pickCompanies(20, { noSearch: true });
  assert.deepEqual(ns.map((x) => x.company).sort(), ["株式会社デルタ", "株式会社ベータ", "株式会社ガンマ"].sort(), JSON.stringify(ns.map((x) => x.company)));
  const beta = M.targetOf(ns.find((x) => x.company === "株式会社ベータ"));
  assert.equal(beta.mailDomain, "beta-corp.co.jp"); assert.equal(beta.freeDone, false);
  const gamma = M.targetOf(ns.find((x) => x.company === "株式会社ガンマ"));
  assert.deepEqual(gamma.media, ["https://www.onecareer.jp/companies/1/recruitment_courses"], "サイトの入口だけの URL は入れない");
  //   読んだ記録を残すと、30日は検索なしの道で選ばない（同じサイトを毎晩読まない）
  const { saveFree } = await import("../server/mchires.js");
  await saveFree(gamma.ckey, "株式会社ガンマ", { hires: null, few: { few: true, text: "採用予定人数 若干名" }, pages: 2, tried: ["新卒媒体（www.onecareer.jp）"] });
  const ns2 = await M.pickCompanies(20, { noSearch: true });
  assert.ok(!ns2.some((x) => x.company === "株式会社ガンマ"), JSON.stringify(ns2.map((x) => x.company)));
  const all = await M.pickCompanies(20);
  assert.equal(M.targetOf(all.find((x) => x.company === "株式会社ガンマ")).freeDone, true, "検索が使える夜は選ぶが、検索なしの道はもう読まない");
  //   若干名は採用人数に入れない・数えには few として出る
  await saveFree(gamma.ckey, "株式会社ガンマ", { hires: null, few: null, pages: 1, tried: [] });
  const f = (await q(`SELECT n, few FROM mc_hires_free WHERE ckey=$1`, [gamma.ckey])).rows[0];
  assert.equal(f.n, null); assert.equal(f.few.few, true, "前の若干名は、次に見つからなかっただけでは消さない");
  const st = await M.sizeStats({ fresh: true });
  assert.equal(st.hiresFree.tried, 1); assert.equal(st.hiresFree.few, 1); assert.equal(st.hiresFree.found, 0);
});
await t("B13 ほかの処理が読んだページの使い回し（2026-12-16）：掲載調べの控え・インテントの記録で埋め、足りたらマイナビを読まない", async () => {
  const H = await import("../server/mchires.js");
  //   掲載調べが開いたマイナビの会社概要から控える（通信なし）
  const html = `<html><h1>株式会社オメガ</h1><table><tr><th>従業員</th><td>300名</td></tr></table> 過去3年間の新卒採用者数（男女別） 2026年 8 名 4 名 12 名 2025年 5 名 5 名 10 名</html>`;
  assert.equal(await H.stashFromHtml("https://job.mynavi.jp/28/pc/search/corp777/outline.html", html, { corp: "777", src: "試験", facts: M.mynaviFacts }), true);
  const pg = (await q(`SELECT n, emp, year, kind FROM mc_hires_page WHERE corp = '777'`)).rows[0];
  assert.deepEqual(pg, { n: 12, emp: 300, year: "2026年", kind: "新卒・採用実績" });
  //   マイナビの列の順番待ちの2社：オメガ（控えあり）・シグマ（インテントの記録で採用人数だけ分かる）
  await q(`INSERT INTO mc_size (ckey, company, mynavi_id, tried, at, next_at) VALUES ('zz-omega', '株式会社オメガ', '777', '{"tried":[]}', now(), now() + interval '90 days'),
    ('zz-sigma', '株式会社シグマ', '888', '{"tried":[]}', now(), now() + interval '90 days') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO mc_intent_media (ckey, name, url, fp, state) VALUES ('zz-sigma', '株式会社シグマ', 'https://job.mynavi.jp/27/pc/search/corp888/outline.html', 'x',
    '{"v":1,"faces":{},"evidence":{"卒年面":{"27卒":{"募集人数":{"下限":7,"上限":9,"表記":"7〜9名"}}}}}'::jsonb) ON CONFLICT (ckey) DO NOTHING`);
  const r = await M.reuseDrain();
  assert.ok(r.hires >= 2, JSON.stringify(r));
  const rows = Object.fromEntries((await q(`SELECT ckey, hires, emp, hires_src, mynavi_at IS NOT NULL AS read FROM mc_size WHERE ckey IN ('zz-omega','zz-sigma')`)).rows.map((x) => [x.ckey, x]));
  assert.equal(rows["zz-omega"].hires, 12); assert.equal(rows["zz-omega"].emp, 300); assert.equal(rows["zz-omega"].read, true, "足りたのでマイナビは読まない");
  assert.equal(rows["zz-sigma"].hires, 7); assert.equal(rows["zz-sigma"].emp, null); assert.equal(rows["zz-sigma"].read, false, "従業員数がまだなのでマイナビの列に残す");
  assert.match(rows["zz-sigma"].hires_src, /インテントの読み取り/);
  //   もう一度回しても、入っている値は変えない
  await M.reuseDrain();
  assert.equal((await q(`SELECT hires FROM mc_size WHERE ckey='zz-omega'`)).rows[0].hires, 12);
  //   数えに出る
  const st = await M.sizeStats({ fresh: true });
  assert.ok(st.reuse.pages.mynavi >= 1 && st.reuse.hires >= 2, JSON.stringify(st.reuse));
});
await t("B13b 控えたマイナビのページが同じ名前の別の会社なら使わない（2026-12-18・問合せ先のメール）", async () => {
  const H = await import("../server/mchires.js");
  const html = `<html><h1>株式会社デルタ</h1><table><tr><th>従業員</th><td>900名</td></tr></table> 募集人数 30名 問合せ先 採用担当 recruit@delta-other.co.jp</html>`;
  assert.equal(await H.stashFromHtml("https://job.mynavi.jp/28/pc/search/corp999/outline.html", html, { corp: "999", src: "試験", facts: M.mynaviFacts }), true);
  assert.match((await q(`SELECT mails FROM mc_hires_page WHERE corp = '999'`)).rows[0].mails || "", /delta-other\.co\.jp/);
  //   リードの会社のメールは別のドメイン
  const id = await lead(L1, "d9", "株式会社デルタ");
  await q(`UPDATE mc_call_leads SET seg = '{"ckey":"zz-delta"}'::jsonb, info = '{"email":"info@delta-real.co.jp"}'::jsonb WHERE id = $1`, [id]);
  await q(`INSERT INTO mc_size (ckey, company, mynavi_id, tried, at, next_at) VALUES ('zz-delta', '株式会社デルタ', '999', '{"tried":[]}', now(), now() + interval '90 days') ON CONFLICT DO NOTHING`);
  await M.reuseDrain();
  const r = (await q(`SELECT hires, emp, mynavi_id FROM mc_size WHERE ckey = 'zz-delta'`)).rows[0];
  assert.equal(r.hires, null, "別の会社の募集人数は入れない"); assert.equal(r.emp, null, "別の会社の従業員数は入れない");
  assert.equal(r.mynavi_id, null, "マイナビの列も読みに行かない");
  //   同じドメインなら使う
  await q(`UPDATE mc_call_leads SET info = '{"email":"info@delta-other.co.jp"}'::jsonb WHERE id = $1`, [id]);
  await q(`UPDATE mc_size SET mynavi_id = '999' WHERE ckey = 'zz-delta'`);
  await M.reuseDrain();
  const r2 = (await q(`SELECT hires, emp FROM mc_size WHERE ckey = 'zz-delta'`)).rows[0];
  assert.equal(r2.hires, 30); assert.equal(r2.emp, 900);
  //   数え：媒体ごとの当たり率と、採用人数が分からない会社の媒体（2026-12-18）
  await q(`INSERT INTO mc_hires_free (ckey, company, n, src, pages, tried) VALUES ('zz-oc1','株式会社オーシー', 15, 'www.onecareer.jp（新卒媒体の企業ページ）', 1, '["新卒媒体（www.onecareer.jp）"]'),
    ('zz-oc2','株式会社オーシー2', NULL, NULL, 2, '["新卒媒体（www.onecareer.jp）","採用ページ（公式サイト）"]') ON CONFLICT (ckey) DO NOTHING`);
  const st = await M.sizeStats({ fresh: true });
  const oc = st.hiresFree.byMedia.find((x) => x.host === "www.onecareer.jp");
  assert.deepEqual({ tried: oc.tried, hit: oc.hit }, { tried: 2, hit: 1 }, JSON.stringify(st.hiresFree.byMedia));
  assert.ok(st.hiresFree.left.n >= 1 && st.hiresFree.left.none <= st.hiresFree.left.n, JSON.stringify(st.hiresFree.left));
});
await t("B10 夜ごとの伸び（emp_at・hires_at・mynavi_at を夜の窓で数える）・管理者だけ", async () => {
  const k = picked.find((x) => x.company === "株式会社アルファ").k;
  await M.saveSize(k, "株式会社アルファ", { emp: { n: 320, src: "gBizINFO（国の法人情報）", url: "https://info.gbiz.go.jp/" }, hires: null, tried: ["gBizINFO"] });
  const r = await M.sizeNights(2);
  assert.equal(r.nights.length, 2);
  //   いまが夜の窓の中なら今夜、外なら次の夜には入らない（since〜until の外）。どちらかの数が合っていればよい
  const now = Date.now(), n0 = r.nights[0], inWin = now >= Date.parse(n0.since) && now < Date.parse(n0.until);
  assert.equal(inWin ? n0.emp : n0.emp + 0, inWin ? 1 : 0, JSON.stringify(n0));
  if (inWin) assert.equal(n0.by.emp.gBizINFO, 1);
  assert.equal((await call(U, "GET", "/api/mccall/size/nights", null, { ok: false })).status, 403);
  assert.equal((await call(A, "GET", "/api/mccall/size/nights?n=1")).nights.length, 1);
});
await t("B11 重さ：mc_size 3万行で夜ごとの伸び（3夜分）を数える", async () => {
  const { perf } = await import("./mcperf.mjs");
  await q(`INSERT INTO mc_size (ckey, company, emp, emp_src, emp_at, hires, hires_src, hires_at, mynavi_at, at, tried)
    SELECT 'p' || g, '会社' || g, CASE WHEN g % 2 = 0 THEN 120 END, CASE WHEN g % 4 = 0 THEN 'gBizINFO（国の法人情報）' ELSE 'マイナビ2027（会社概要）' END,
      now() - (g % 72) * interval '1 hour', CASE WHEN g % 3 = 0 THEN 8 END, 'マイナビ2027', now() - (g % 72) * interval '1 hour', CASE WHEN g % 5 = 0 THEN now() END, now() - (g % 72) * interval '1 hour',
      '{"tried":["gBizINFO"]}'::jsonb FROM generate_series(1, 30000) g ON CONFLICT DO NOTHING`);
  //   PGlite は同じプロセスで動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では入らない）。全体の時間で見る
  await perf("夜ごとの伸び 3夜（mc_size 3万行）", () => M.sizeNights(3), { ms: 3000, block: 3000 });
  //   読んだページの使い回し（夜ごとに1回）：3万行のうち控えのある行だけを見る
  await perf("読んだページの使い回し（mc_size 3万行）", () => M.reuseDrain(), { ms: 5000, block: 5000 });
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
