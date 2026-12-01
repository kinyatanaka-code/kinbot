// 夜の窓（server/mcnight.js）の試験：重い裏の処理を日本時間 21:00〜翌7:00 だけに動かす（2026-12-02 福井さん Item 26）
//
// 何を確かめるか：
//   A. 判定（DB なし）：窓の内外・始まりと終わりの境目・夜ごとの数え始め・環境変数で時刻を変える・設定の間違いは既定に戻す・
//      管理者が押す重い処理は窓の外では断る（force=1 で通す）・状態の1行・媒体の読み取りが「止める合図」で切れ目に止まる・
//      見張り／朝の通知／リサイクル／録音の読み取りは窓を通していない・判定そのものが重くない
//   B. 本物のサーバーと手元の DB：
//      窓の外＝先回りの企業調査・ATS 推定・精査・インテント・まとめて頼まれたマイナビの調べは動かない。
//              人が開いた1社の企業調査・マイナビの調べ、精査の「今すぐ1回」、リサイクルの見回り、見張りは動く。
//              重い API（SF の読み直し・試し・結びつけ・充足率の夜の処理・媒体の読み取り・過去失注・紐づけの調べ）は 409 で断り、force=1 で通る。
//      窓の中＝止めていた分が動き出す。ATS の1晩の上限を超えない。
//      媒体＝読んでいる途中で朝になると切れ目で止まり（中断・続きの印）、次の夜に続きから読み切る。全リードへの書き込みも同じ。
//      状態＝/api/mccall/night・MQL の状態・充足率の返事に「止まっている／動いている／次に動く時刻」が入る。
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから始める。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（kinbot-demo/dev/demo など）> node dev/mcnight_test.mjs
//         （A だけなら PGlite は要らない：MCNIGHT_TEST_NODB=1 node dev/mcnight_test.mjs）
import net from "node:net";
import { readFileSync } from "node:fs";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8437, PG_PORT = 18437;
const NODB = process.env.MCNIGHT_TEST_NODB === "1";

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
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_|^MC_MEDIA/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_RESEARCH_DAILY: "50", MCCALL_RESEARCH_DAY_KEEP: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_QUALITY_AUTOSTART: "0",
  MCCALL_ATS_AUTOSTART: "0", MCCALL_ATS_DAILY: "2", MC_MEDIA_OFF: "1",   // 媒体の定期の見回りは止め、読み取りは試験から直接呼ぶ
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 5).join("\n    ")}`); }
}
const src = (f) => readFileSync(path.join(ROOT, "server", f), "utf8");
const mod = (f) => import(pathToFileURL(path.join(ROOT, "server", f)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 60000, step = 300) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } };

// ====================== A. 判定（DB なし） ======================
const N = await mod("mcnight.js");
const J = (s) => new Date(`${s}+09:00`);   // 日本時間で書く
const clearWin = () => { delete process.env.MCCALL_NIGHT_START; delete process.env.MCCALL_NIGHT_END; delete process.env.MCCALL_NIGHT_OFF; };

await t("A1 既定は 21:00〜翌7:00：21:00 ちょうどから中・7:00 ちょうどから外", () => {
  clearWin();
  const w = N.nightWindow(); assert.equal(w.from, "21:00"); assert.equal(w.to, "7:00"); assert.equal(w.overnight, true);
  for (const [at, want] of [["2026-12-02T20:59:59", false], ["2026-12-02T21:00:00", true], ["2026-12-02T23:59:59", true], ["2026-12-03T00:00:00", true],
    ["2026-12-03T06:59:59", true], ["2026-12-03T07:00:00", false], ["2026-12-03T09:30:00", false], ["2026-12-03T12:00:00", false], ["2026-12-03T18:00:00", false]]) {
    assert.equal(N.inNight(J(at)), want, at);
  }
});
await t("A2 夜ごとの数え始め：0時をまたいでも同じ夜（1日の上限を2日分使わない）。昼は直前の夜から数える", () => {
  clearWin();
  assert.equal(N.nightSince(J("2026-12-02T23:00:00")).toISOString(), J("2026-12-02T21:00:00").toISOString());
  assert.equal(N.nightSince(J("2026-12-03T03:00:00")).toISOString(), J("2026-12-02T21:00:00").toISOString());
  assert.equal(N.nightKey(J("2026-12-02T23:00:00")), "2026-12-02");
  assert.equal(N.nightKey(J("2026-12-03T03:00:00")), "2026-12-02");
  assert.equal(N.nightKey(J("2026-12-03T21:00:00")), "2026-12-03");
  assert.equal(N.nightUntil(J("2026-12-03T03:00:00")).toISOString(), J("2026-12-03T07:00:00").toISOString());
  assert.equal(N.nightSince(J("2026-12-03T12:00:00")).toISOString(), J("2026-12-02T21:00:00").toISOString());
  assert.equal(N.nightNext(J("2026-12-03T12:00:00")).toISOString(), J("2026-12-03T21:00:00").toISOString());
  assert.equal(N.jstHourNow(J("2026-12-03T03:10:00")), 3);
});
await t("A3 環境変数で時刻を変えられる。読めない形・長さ0は既定に戻す。MCCALL_NIGHT_OFF=1 で窓を使わない", () => {
  clearWin(); process.env.MCCALL_NIGHT_START = "22:30"; process.env.MCCALL_NIGHT_END = "5";
  assert.equal(N.inNight(J("2026-12-02T22:29:00")), false); assert.equal(N.inNight(J("2026-12-02T22:30:00")), true);
  assert.equal(N.inNight(J("2026-12-03T04:59:00")), true); assert.equal(N.inNight(J("2026-12-03T05:00:00")), false);
  //   日をまたがない窓（1:00〜4:00）も使える
  process.env.MCCALL_NIGHT_START = "1:00"; process.env.MCCALL_NIGHT_END = "4:00";
  assert.equal(N.inNight(J("2026-12-03T00:30:00")), false); assert.equal(N.inNight(J("2026-12-03T02:00:00")), true); assert.equal(N.inNight(J("2026-12-03T04:00:00")), false);
  assert.equal(N.nightWindow().overnight, false);
  process.env.MCCALL_NIGHT_START = "よる"; process.env.MCCALL_NIGHT_END = "25:99";
  assert.equal(N.nightWindow().from, "21:00"); assert.equal(N.nightWindow().to, "7:00");
  process.env.MCCALL_NIGHT_START = "9:00"; process.env.MCCALL_NIGHT_END = "9:00";
  assert.equal(N.inNight(J("2026-12-03T12:00:00")), false, "長さ0の設定で一日じゅう動かない・止まらないこと");
  assert.equal(N.inNight(J("2026-12-03T22:00:00")), true);
  clearWin(); process.env.MCCALL_NIGHT_OFF = "1";
  assert.equal(N.inNight(J("2026-12-03T12:00:00")), true);
  assert.match(N.nightLine(J("2026-12-03T12:00:00")), /夜の窓は使っていません/);
  clearWin();
});
await t("A4 管理者が押す重い処理：窓の外では断る（次に動く時刻と force=1 を伝える）・force=1 で通す・窓の中は通す", () => {
  clearWin(); N._test.setNow(J("2026-12-03T10:00:00"));
  const why = N.nightRefuse({ query: {}, body: {} }, "SF 立ち上げの試し");
  assert.match(why, /SF 立ち上げの試し/); assert.match(why, /業務時間中は始めません/); assert.match(why, /21:00〜翌7:00/); assert.match(why, /12\/3 21:00/); assert.match(why, /force=1/);
  assert.equal(N.nightRefuse({ query: { force: "1" } }, "x"), ""); assert.equal(N.nightRefuse({ body: { force: true } }, "x"), "");
  let sent = null; const res = { status(c) { sent = { code: c }; return this; }, json(j) { sent.body = j; } };
  assert.equal(N.nightDeny({ query: {}, body: {} }, res, "充足率の夜の処理"), true);
  assert.equal(sent.code, 409); assert.equal(sent.body.night, true); assert.equal(sent.body.canForce, true); assert.ok(sent.body.nextAt);
  N._test.setNow(J("2026-12-03T23:00:00"));
  assert.equal(N.nightRefuse({ query: {} }, "x"), ""); assert.equal(N.nightDeny({ query: {} }, res, "x"), false);
  N._test.setNow(null);
});
await t("A5 状態の1行：外＝止まっている・次に動く時刻／中＝動いている・止まる時刻。処理ごとの様子も返す（読めなくても落ちない）", () => {
  clearWin();
  N.regNightJob("t-ok", "試験の処理", () => ({ running: true, note: "3社を読んでいます" }));
  N.regNightJob("t-ng", "こわれた処理", () => { throw new Error("読めない"); });
  const d = N.nightState(J("2026-12-03T10:00:00"));
  assert.equal(d.inWindow, false); assert.match(d.text, /夜の窓の外なので止まっています/); assert.match(d.text, /次に動くのは 12\/3 21:00/);
  assert.equal(d.nextStart, J("2026-12-03T21:00:00").toISOString());
  assert.deepEqual(d.jobs.find((x) => x.key === "t-ok"), { key: "t-ok", label: "試験の処理", running: true, note: "3社を読んでいます" });
  assert.match(d.jobs.find((x) => x.key === "t-ng").note, /様子を読めませんでした/);
  const e = N.nightState(J("2026-12-03T23:30:00"));
  assert.equal(e.inWindow, true); assert.match(e.text, /夜の窓の中なので動いています/); assert.match(e.text, /12\/4 7:00 にきりのよい所で止まり/);
  assert.equal(N.nightState(J("2026-12-03T10:00:00"), { jobs: false }).jobs, undefined);
});
await t("A6 媒体の読み取り：止める合図でページ・会社の切れ目に止まる。合図のあとの区切りの印は残さない（読み飛ばした先から始めないため）", async () => {
  const { collect } = await mod("mcmediacollect.js");
  const { StopNow, makeFetcher } = await mod("mcmediafetch.js");
  let stop = false; const marks = []; const items = [];
  const adapter = { kind: "list", expect: 4, async *list(ctx) {
    yield { name: "試験アルファ株式会社", key: "a" }; yield { name: "試験ベータ株式会社", key: "b" };
    await ctx.checkpoint("p2");
    stop = true;                                                     // ここで朝になる
    try { await ctx.get("https://media.example.jp/page3"); } catch {}   // 取得の失敗を握りつぶす媒体でも、読み切ったことにしない
    await ctx.checkpoint("p3");
    yield { name: "試験ガンマ株式会社", key: "c" };
  } };
  let fetched = 0;
  const r = await collect(adapter, { shouldStop: () => stop, onItem: async (it) => { items.push(it.key); }, onCheckpoint: async (m) => { marks.push(m); }, fetchImpl: async () => { fetched++; throw new Error("取りに行ってはいけない"); } });
  assert.equal(r.ok, true); assert.equal(r.stopped, "window"); assert.equal(r.n, 2); assert.deepEqual(items, ["a", "b"]); assert.deepEqual(marks, ["p2"]); assert.equal(fetched, 0);
  //   握りつぶさない媒体（StopNow がそのまま上がる）も「止めた」であって失敗にしない
  stop = false;
  const r2 = await collect({ kind: "list", async *list(ctx) { yield { name: "試験デルタ株式会社", key: "d" }; stop = true; await ctx.get("https://media.example.jp/x"); yield { name: "試験イプシロン株式会社", key: "e" }; } },
    { shouldStop: () => stop, fetchImpl: async () => { throw new Error("取りに行ってはいけない"); } });
  assert.equal(r2.ok, true); assert.equal(r2.stopped, "window"); assert.equal(r2.n, 1);
  await assert.rejects(makeFetcher({ shouldStop: () => true, fetchImpl: async () => { throw new Error("x"); } }).get("https://media.example.jp/"), StopNow);
  //   合図が無ければ今までどおり読み切る
  const r3 = await collect({ kind: "list", async *list() { yield { name: "試験ゼータ株式会社", key: "z" }; } }, {});
  assert.equal(r3.stopped, ""); assert.equal(r3.n, 1);
});
await t("A7 業務時間中も動かすもの（見張り・朝の目標の通知・リサイクルの見回り・BALES の結果の取り込み・録音の読み取り）は、夜の窓を通していない", () => {
  for (const f of ["mcwatch.js", "mcgoal.js", "mcrecycle.js", "mcbalessync.js", "mcmailsequence.js"]) assert.ok(!/mcnight/.test(src(f)), `${f} が夜の窓を読んでいます`);
  const play = src("mcplay.js");
  const rec = play.slice(play.indexOf("async function recPump"), play.indexOf("// ---- 折り返しの着信"));
  assert.ok(rec.length > 500 && !/inNight|researchAheadOk/.test(rec), "録音の読み取り（アポの録音を当日に見るのに要る）が夜の窓で止まります");
  //   逆に、夜だけにした処理は必ず共通の判定を通している（処理ごとに時刻を持たない）
  for (const f of ["mcplay.js", "mcats.js", "mccutweb.js", "mcintent.js", "mcmedia.js", "mcquality.js", "mcsfsync.js", "mcapojob.js", "mchist.js", "mcfill.js", "mclinkfix.js", "mccall.js"]) assert.ok(/from "\.\/mcnight\.js"/.test(src(f)), `${f} が夜の窓を通していません`);
  assert.match(src("mcapojob.js"), /if \(!inNight\(\)\) return;/);
});
await t("A8 重さ：判定は軽い（30人が架電中に何度通っても、サーバーを止めない）", async () => {
  clearWin();
  await perf("夜の窓の判定 1万回", () => { let k = 0; for (let i = 0; i < 10000; i++) if (N.inNight()) k++; return k; }, { ms: 300 });
  await perf("夜の窓の状態 1000回", () => { for (let i = 0; i < 1000; i++) N.nightState(); }, { ms: 300 });
});

if (NODB) { console.log(`\n${n}件 ok / ${failed}件 NG（DB つきの試験は回していません）`); process.exit(failed ? 1 : 0); }

// ====================== B. 本物のサーバーと手元の DB ======================
//   本物の時計のまま、窓のほうを動かす（DB の時刻と食い違わないように）。「夜」＝いまを含む窓／「昼」＝いまを含まない窓
const jstMin = () => { const j = new Date(Date.now() + 9 * 3600e3); return j.getUTCHours() * 60 + j.getUTCMinutes(); };
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
const setNight = () => { const m = jstMin(); process.env.MCCALL_NIGHT_START = hm(m - 60); process.env.MCCALL_NIGHT_END = hm(m + 180); };
const setDay = () => { const m = jstMin(); process.env.MCCALL_NIGHT_START = hm(m + 240); process.env.MCCALL_NIGHT_END = hm(m + 300); };
setDay();   // 昼のうちにサーバーを起こす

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
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = () => {}; console.warn = () => {}; console.error = () => {};
await mod("index.js");
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await sleep(500); }
await sleep(3000);
console.log = quiet.log;
const [PL, ATS, MQ, IT, MD, MC, W] = await Promise.all(["mcplay.js", "mcats.js", "mcquality.js", "mcintent.js", "mcmedia.js", "mccall.js", "mcwatch.js"].map(mod));
const { MEDIA } = await mod("mcmediacatalog.js");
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
const soft = (who, method, url, body) => call(who, method, url, body, { ok: false });
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");
await call(A, "GET", "/api/mccall/cutweb");
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('夜の窓 試験','{}') RETURNING id`)).rows[0].id;
const lead = async (key, company, phone, info = null) =>
  (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, info, seg) VALUES ($1,'csv',$2,$3,$4,'{}',$5,'{}') RETURNING id`, [L1, key, company, phone, info ? JSON.stringify(info) : null])).rows[0].id;
const hot = await lead("h", "株式会社いますぐ商事", "03-3211-4455");
const ahead = await lead("a", "株式会社さきまわり工業", "03-3211-4456");
const bg = await lead("b", "株式会社あとまわし物産", "03-3211-4457");
const webs = [];
for (let i = 1; i <= 3; i++) webs.push(await lead(`w${i}`, `株式会社サイトあり第${i}製作所`, `03-3211-446${i}`, { web: `https://www.ats${i}-shiken.example.jp/` }));
const researched = async (ids) => (await q(`SELECT id FROM mc_call_leads WHERE id = ANY($1::int[]) AND research_at IS NOT NULL`, [ids])).rows.map((r) => r.id).sort();
const atsRead = async () => (await q(`SELECT count(*)::int AS n FROM mc_ats WHERE COALESCE(site,'') <> ''`)).rows[0].n;
const fakeGet = async (url) => ({ html: `<html><head><title>採用情報</title></head><body><h1>採用情報</h1><p>ご応募はメールでお送りください。</p><a href="/recruit/">採用ページ</a></body></html>`, finalUrl: url });

// ---------- 昼（窓の外） ----------
await t("B1 状態：管理者は /api/mccall/night で「止まっている・次に動く時刻・処理ごとの様子」を見られる（管理者だけ）", async () => {
  const r = await call(A, "GET", "/api/mccall/night");
  assert.equal(r.inWindow, false); assert.match(r.text, /夜の窓の外なので止まっています/); assert.match(r.text, /次に動くのは/); assert.ok(Date.parse(r.nextStart) > Date.now());
  const keys = r.jobs.map((x) => x.key);
  for (const k of ["research", "ats", "intent", "quality", "mql", "apo", "mynavi", "sflaunch", "media"]) assert.ok(keys.includes(k), `処理の一覧に ${k} がありません（${keys.join(",")}）`);
  assert.equal((await soft(U, "GET", "/api/mccall/night")).status, 403);
});
await t("B2 状態：MQL の状態（道具 mochicall_mql）と充足率（道具 mochicall_fill_stats）の返事にも入る。処理ごとの様子は管理者だけ", async () => {
  const m = await call(A, "GET", "/api/mccall/mql/status");
  assert.equal(m.night.inWindow, false); assert.match(m.night.text, /止まっています/); assert.ok(Array.isArray(m.night.jobs));
  const f = await call(A, "GET", "/api/mccall/fill/stats");
  assert.match(f.night.text, /止まっています/); assert.ok(Array.isArray(f.night.jobs));
  const fu = await call(U, "GET", "/api/mccall/fill/stats");
  assert.match(fu.night.text, /止まっています/); assert.equal(fu.night.jobs, undefined);
});
await t("B3 昼：重い API は 409 で断る（理由・次に動く時刻・force=1 を伝える）", async () => {
  const deny = async (method, url, body) => { const r = await soft(A, method, url, body); assert.equal(r.status, 409, `${method} ${url} → ${r.status} ${JSON.stringify(r).slice(0, 200)}`); assert.equal(r.night, true); assert.equal(r.canForce, true); assert.match(r.error, /業務時間中は始めません/); assert.match(r.error, /force=1/); };
  await deny("POST", "/api/mccall/mql/refresh", {});
  await deny("GET", "/api/mccall/sf-launch/plan");
  await deny("GET", "/api/mccall/sf-launch/plan?fresh=1");
  await deny("POST", "/api/mccall/sf-launch/link", {});
  await deny("POST", "/api/mccall/fill/run", {});
  await deny("POST", "/api/mccall/media/run", { id: MEDIA.find((m) => true).id }).catch(async (e) => {
    // 一覧を読めない媒体が先頭のときは 400 が先に返る。読める媒体で確かめ直す
    const st = await call(A, "GET", "/api/mccall/media"); const m = st.media.find((x) => x.kind === "list"); assert.ok(m, String(e.message)); await deny("POST", "/api/mccall/media/run", { id: m.id });
  });
  await deny("POST", "/api/mccall/media/refresh", {});
  await deny("POST", "/api/mccall/pastlost-import", {});
  await deny("GET", "/api/mccall/sf-link");
  await deny("POST", "/api/mccall/sf-link/fix", { auto: true });
  //   コネクタの試し（bg=1）は断らずに返す：新しく作らず、理由を startError に入れる
  const bgp = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1");
  assert.equal(bgp.started, false); assert.match(bgp.startError, /業務時間中は始めません/); assert.equal(bgp.job.running, false);
});
await t("B4 昼：force=1 を付ければ管理者は今すぐ動かせる（充足率の夜の処理）", async () => {
  const r = await call(A, "POST", "/api/mccall/fill/run?force=1", {});
  assert.equal(r.ok, true); assert.ok(r.at);
  assert.equal((await soft(U, "POST", "/api/mccall/fill/run?force=1", {})).status, 403, "force は管理者だけ");
});
await t("B5 昼：人が開いて待っている1社の企業調査はすぐ動く。先回り（頼まれた分・まだ調べていない会社）は動かない", async () => {
  PL.researchSoon([ahead]);                       // 先回りで頼まれた分（充足率・インテントの材料探しと同じ頼み方）
  PL.researchSoon([hot], { wait: true });         // 架電者が開いた会社
  assert.deepEqual(await until(async () => { const r = await researched([hot]); return r.length ? r : null; }, 90000), [hot], "開いた会社が調べられていません");
  await sleep(2500);
  assert.deepEqual(await researched([ahead, bg, ...webs]), [], "昼なのに先回りの企業調査が動きました");
  const st = PL.researchState(); assert.equal(st.ahead, 1); assert.equal(st.aheadOk, false);
  assert.equal(PL.researchHeadN(), 3, "昼に「かける」の先頭から先に頼むのは3社まで");
});
await t("B6 昼：マイナビの調べ。人が開いた1社はすぐ・まとめて頼まれた分は夜まで持っておく", async () => {
  assert.equal(await MC.mynaviEnqueue(["株式会社さきまわり工業", "株式会社あとまわし物産"]), 2);
  assert.equal(await MC.mynaviEnqueue(["株式会社いますぐ商事"], { wait: true }), 1);
  assert.ok(await until(async () => (await q(`SELECT 1 FROM mc_mynavi WHERE company = '株式会社いますぐ商事'`)).rows.length, 60000), "開いた会社のマイナビの調べが動いていません");
  await sleep(1500);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_mynavi WHERE company IN ('株式会社さきまわり工業','株式会社あとまわし物産')`)).rows[0].n, 0, "昼なのにまとめての調べが動きました");
  assert.equal(MC.mynaviQueueState().held, 2);
});
await t("B7 昼：利用 ATS の推定・リードの精査・インテントは動かない。精査の「今すぐ1回」（管理者）は動く", async () => {
  await call(A, "POST", "/api/mccall/ats/switch", { on: true });
  await ATS.atsPump({ get: fakeGet }); await sleep(1500);
  assert.equal(await atsRead(), 0, "昼なのに ATS の推定が動きました");
  await call(A, "POST", "/api/mccall/quality/switch", { on: true });
  assert.equal(await MQ.qualityPump(), null);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mc_lead_quality`)).rows[0].n, 0, "昼なのに精査が動きました");
  await IT.intentPump(); await sleep(800);
  const is = await IT.intentState(); assert.equal(is.queue, 0); assert.equal(is.running, 0); assert.equal(is.companies, 0, "昼なのにインテントが動きました");
  const one = await call(A, "POST", "/api/mccall/quality/run", {});
  assert.equal(one.ok, true); assert.ok(one.last.audited >= 6, JSON.stringify(one.last));
});
await t("B8 昼：業務時間中も動かすもの（リサイクルの見回り・見張り）は止まらない", async () => {
  const r = await call(A, "POST", "/api/mccall/recycle", { run: true });
  assert.equal(r.ok, true); assert.ok("revived" in r || "holding" in r, JSON.stringify(r).slice(0, 200));
  await W.tick();   // 落ちずに回る（SF・Chat はつながっていないので、知らせは出ない）
  assert.ok(Array.isArray(W.watchState().log));
});

// ---------- 夜（窓の中） ----------
setNight();
await t("B9 夜：状態が「動いている・止まる時刻」に変わり、重い API が通る", async () => {
  const r = await call(A, "GET", "/api/mccall/night");
  assert.equal(r.inWindow, true); assert.match(r.text, /夜の窓の中なので動いています/); assert.match(r.text, /にきりのよい所で止まり/);
  const rf = await call(A, "POST", "/api/mccall/mql/refresh", {});
  assert.ok(rf.started || rf.running);
  const st = await until(async () => { const s = await call(A, "GET", "/api/mccall/mql/status"); return !s.running && s.last && /手で読み直し/.test(s.last.why || "") ? s : null; }, 60000);
  assert.ok(st, "夜の読み直しが終わりません"); assert.equal(st.night.inWindow, true); assert.equal(st.last.stopped, undefined);
  const bgp = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1");
  assert.ok(!/業務時間中/.test(bgp.startError || ""), bgp.startError);
  await call(A, "POST", "/api/mccall/sf-launch/plan/stop", {});
});
await t("B10 夜：止めていた先回りの企業調査・まとめてのマイナビの調べが動き出す", async () => {
  PL.researchSoon([]);                                  // 本番では1分ごとの見回りが呼ぶ
  await MC.mynaviEnqueue(["株式会社サイトあり第1製作所"]);   // 本番では夜の1分ごとの合図（onNightTick）が流し始める
  const all = [hot, ahead, bg, ...webs].sort((a, b) => a - b);
  assert.deepEqual((await until(async () => { const r = await researched(all); return r.length === all.length ? r : null; }, 120000)).sort((a, b) => a - b), all, "夜になっても先回りの企業調査が動きません");
  assert.equal(PL.researchState().ahead, 0);
  assert.ok(await until(async () => (await q(`SELECT count(*)::int AS n FROM mc_mynavi WHERE company IN ('株式会社さきまわり工業','株式会社あとまわし物産')`)).rows[0].n === 2, 60000), "夜になってもまとめてのマイナビの調べが動きません");
  assert.equal(MC.mynaviQueueState().held, 0);
  assert.equal(PL.researchHeadN(), 12);
});
await t("B11 夜：ATS の推定・精査・インテントが動く。ATS は1晩の上限（試験では2社）で止まる", async () => {
  await ATS.atsPump({ get: fakeGet });
  assert.equal(await until(async () => ((await atsRead()) >= 2 ? await atsRead() : 0), 60000), 2, "夜になっても ATS の推定が動きません");
  await sleep(1500); await ATS.atsPump({ get: fakeGet }); await sleep(1500);
  assert.equal(await atsRead(), 2, "1晩の上限を超えて読みました");
  const r = await MQ.qualityPump(); assert.ok(r && !r.error, JSON.stringify(r)); assert.ok(r.audited >= 6);
  await IT.intentPump();
  assert.ok(await until(async () => { const s = await IT.intentState(); return s.queue + s.running + s.companies > 0; }, 30000), "夜になってもインテントが動きません");
});

// ---------- 媒体：読んでいる途中で朝になる → 止まる → 次の夜に続きから ----------
const mid = MEDIA[0].id; let onMid = null;
MD._setAdapterForTest(mid, { kind: "list", expect: 4, async *list(ctx) {
  if (ctx.resume !== "p2") {
    yield { name: "試験よるアルファ株式会社", key: "na", pref: "東京都", grad: "28卒" }; yield { name: "試験よるベータ株式会社", key: "nb" };
    await ctx.checkpoint("p2");
    if (onMid) onMid();
    try { await ctx.get("https://media.example.jp/page3"); } catch {}
    await ctx.checkpoint("p3");
  }
  yield { name: "試験よるガンマ株式会社", key: "nc" }; yield { name: "試験よるデルタ株式会社", key: "nd" };
} });
const lastRun = async () => (await q(`SELECT status, n, resume, error FROM mc_media_runs WHERE media=$1 ORDER BY id DESC LIMIT 1`, [mid])).rows[0];
const corpus = async () => (await q(`SELECT item FROM mc_media_corpus WHERE media=$1 ORDER BY item`, [mid])).rows.map((r) => r.item);
await t("B12 媒体：読んでいる途中で朝（7:00）になると、切れ目で止まり、読めた会社と続きの印を残す（失敗・少なすぎるにしない）", async () => {
  await MD.mediaStatus();
  onMid = () => setDay();
  const r = await MD.runMedia(mid);
  assert.equal(r.status, "aborted"); assert.equal(r.stopped, "window"); assert.equal(r.n, 2);
  const run = await lastRun();
  assert.equal(run.status, "aborted"); assert.equal(run.resume, "p2", "朝になったあとの印（p3）が残っています"); assert.match(run.error, /夜の窓/);
  assert.deepEqual(await corpus(), ["na", "nb"]);
  //   朝のうちは、全リードへの書き込みも始めない（続きは次の夜）
  const rf = await MD.refreshLeads(); assert.equal(rf.stopped, true); assert.equal(rf.seen, 0); assert.equal(MD.refreshOwed(), true);
});
await t("B13 媒体：次の夜（21:00）に、続きの印から読み切る。全リードへの書き込みも終わる", async () => {
  onMid = null; setNight();
  const r = await MD.runMedia(mid);
  assert.equal(r.status, "ok"); assert.equal(r.n, 2, "続きではなく最初から読み直しています");
  assert.deepEqual(await corpus(), ["na", "nb", "nc", "nd"]);
  assert.equal((await lastRun()).resume, null);
  const rf = await MD.refreshLeads(); assert.ok(!rf.stopped); assert.ok(rf.seen >= 6); assert.equal(MD.refreshOwed(), false);
});
await t("B14 媒体：管理者が force で昼に始めた読み取り（allDay）は、最後まで読む", async () => {
  setDay(); onMid = null;
  await q(`DELETE FROM mc_media_corpus WHERE media=$1`, [mid]);
  const r = await MD.runMedia(mid, { by: A, allDay: true });
  assert.equal(r.status, "ok"); assert.equal(r.n, 4);
  const rf = await MD.refreshLeads({ allDay: true }); assert.ok(!rf.stopped);
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
