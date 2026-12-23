// かけるリストと残りの架け先をそろえる（タスク16）・残りの架け先でない会社の没収（タスク19）の試験（2026-12-07 福井さん）
//
// 何を確かめるか：
//   1. 同じ式：人の画面の「かけるリスト」（mcBalesStages の call）＝表の件数（mcBalesRows）＝担当の総数（mcOwnedAll・300件の上限）、
//      かけるリスト＝残りの架け先（can）＋かけられない（cant＝アポ済み＋お断り＋SF の状態）。メンバー別のカード（/api/mccall/callsplit）も同じ数。
//      集計用の写し（facts）でも元の表でも同じ。ほかのリストの担当（SF リードの補充・渡した印）も入る
//   2. 没収の下見：かけられない会社のうち、アポ・今日の分／今日かけた・追いかけ（BALES の予定・MOCHICALL の掛け直し）・ナーチャリングは外さない。
//      下見は何も変えない。管理者だけ。confirm の無い POST・下見と件数が違う POST は何も変えない
//   3. 確定：下見の件数＝外れた件数。外したのは未割り振り（assign_prev に why=seize・元の担当）・渡した印と配った印は消える。2回押しても二重にならない
//   4. 戻す：元の担当・渡した印・配った印に戻る。ほかの人に配られた会社は戻さない。2回押しても増えない。全員まとめても同じ
//   5. 重さ：リード3万件・30人（dev/mcperf.mjs）で、メンバー別のカード・人の画面・下見・確定が Node を止めない
//
// 使い方：node dev/mcseize_test.mjs
//   親のプロセスで PGlite（MCCALL_TEST_PGLITE か dev/demo）をポート 8625 に立て、試験は子のプロセスで本物のサーバー（ポート 8615）を起こして走らせる
//   （同じプロセスで PGlite を動かすと、perf の「止まった時間」に DB の時間が入るため）
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8615, PG_PORT = 8625;

// ---------- 親：PGlite を立てて、子で試験を走らせる ----------
if (!process.env.MCSEIZE_CHILD) {
  const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
  let PGlite, PGLiteSocketServer;
  try {
    const req = createRequire(path.join(pgDir, "package.json"));
    ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
    ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
  } catch {
    console.error(`PGlite が見つかりません（${pgDir}）。作業用フォルダに @electric-sql/pglite と @electric-sql/pglite-socket を入れて、MCCALL_TEST_PGLITE で場所を教えてください。`);
    process.exit(2);
  }
  const db = await PGlite.create();
  const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
  await pgs.start();
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { stdio: "inherit",
    env: { ...process.env, MCSEIZE_CHILD: "1", MCSEIZE_DB: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable` } });
  const code = await new Promise((r) => child.on("exit", r));
  await pgs.stop().catch(() => {});
  process.exit(code ?? 1);
}

// ---------- 子：外への通信を断る ----------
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

// ---------- 環境変数（鍵は全部消して、手元の DB だけにつなぐ） ----------
const DBURL = process.env.MCSEIZE_DB;
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, MORI_U = { email: "mori@test.local", name: "森 康晴" };
process.env.MC_MUST_OFF ??= "1";   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: DBURL, SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_RESEARCH_CONC: "1",
});
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const say = console.log; if (!process.env.MCSEIZE_DEBUG) { console.log = () => {}; console.warn = () => {}; console.error = () => {}; }
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
//   試験そのものの失敗（準備の SQL など）で止まらずに終わる（サーバーが uncaughtException を拾って動き続け、試験が待ち続けるため）
process.on("uncaughtException", (e) => { if (String(e && e.stack).includes("mcseize_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
process.on("unhandledRejection", (e) => { if (String(e && e.stack).includes("mcseize_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
const T0 = Date.now(), step = (m) => say(`  …${m}（${((Date.now() - T0) / 1000).toFixed(1)}秒）`);
step("サーバーが起きました");
const { perf, SCALE } = await import("./mcperf.mjs");
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: DBURL, max: 2 });
const q = (s, p) => pool.query(s, p);
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);

const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) { const e = new Error(`${method} ${url} → ${r.status} ${t.slice(0, 300)}`); e.status = r.status; e.body = j; throw e; }
  return j;
}
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; say(`ok  ${name}`); }
  catch (e) { failed++; say(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}

// ---------- 準備 ----------
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（件数がずれるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: "test-pass-1", displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email;
step("人を登録しました");
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
step("リスト管理の表ができました");
await call(A, "GET", "/api/mccall/callsplit");      // MOCHICALL の表（mc_call_leads など）も作らせる
step("MOCHICALL の表ができました");
const LK = "bales:没収", SFK = "sf:没収", CSK = "csv:没収";
const cols = JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }, { key: "lastLeadStageName" }, { key: "callResult" }]);
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,'すべてのリード','bales','done',$2, now() - interval '1 hour'), ($3,'SF リード','sf','done',$2, now() - interval '2 hours'), ($4,'CSV','csv','done',$2, now() - interval '3 hours')`, [LK, cols, SFK, CSK]);
await db.mcBalesSeize({ name: "（表を作らせるだけ）", dry: true });   // 今日の分・配った印の表を作らせる（下で直接入れるため）
const runOf = async (k) => (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [k])).rows[0].run_at;
const RUN = await runOf(LK), RUN_SF = await runOf(SFK), RUN_CS = await runOf(CSK);
const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const NM = "没収 一郎", NB = "没収 三郎", REJ = "担当者接触：お断り", APO = "担当者接触：アポ獲得";
let seq = 0;
const put = (lk, run, k, d, { asg = null, sf = null } = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, seq, sf) VALUES ($1,$2,$3,$4,1,$5,$6,$7)`,
  [lk, k, JSON.stringify({ companyName: `株式会社 ${k}`, companyTel1: `03-${String(5000 + seq).padStart(4, "0")}-${String(1000 + seq).slice(-4)}`, lastLeadStageName: "01：新規", numberOfEmployees: "300", ...d }), run, asg, seq++, sf || d.callResult === REJ ? JSON.stringify(sf || { sum: { status: "アーカイブ" } }) : null]);   // 2026-12-23：お断りだけでは外さなくなったので、お断りの見本は SF もアーカイブにして「かけられない会社」にする
// 一郎さん（BALES の所有者）：残りの架け先20・お断り6（r5 は BALES の予定・r6 は MOCHICALL の掛け直しで追いかけ）・SF でアーカイブ3（s3 はジャッジ）・アポ2・
//   今日かけた t1・今日の分の t2（どちらもお断り）・コネクト情報でお断りの n1・kinbot で一郎さんに割り振ったお断りの x1（BALES の所有者は別の人）・リサイクル1（数えない）
for (let i = 1; i <= 20; i++) await put(LK, RUN, `c${i}`, { operatorName: NM });
for (let i = 1; i <= 6; i++) await put(LK, RUN, `r${i}`, { operatorName: NM, callResult: REJ, ...(i === 5 ? { "nextActions.0.id": "na5", "nextActions.0.reservedAt": new Date(Date.now() + 3 * 86400e3).toISOString(), "nextActions.0.isDone": "false" } : {}) });
for (let i = 1; i <= 3; i++) await put(LK, RUN, `s${i}`, { operatorName: NM, ...(i === 3 ? { lastLeadStageName: "ジャッジ" } : {}) }, { sf: { sum: { status: "アーカイブ" } } });
for (let i = 1; i <= 2; i++) await put(LK, RUN, `a${i}`, { operatorName: NM, callResult: APO }, { sf: { sum: { status: "アーカイブ" } } });
await put(LK, RUN, "t1", { operatorName: NM, callResult: REJ, lastCalledAt: `${day}T10:00:00+09:00` });
await put(LK, RUN, "t2", { operatorName: NM, callResult: REJ });
await put(LK, RUN, "n1", { operatorName: NM, callResult: REJ, lastLeadStageName: "コネクト情報獲得" });
await put(LK, RUN, "x1", { operatorName: "別 二郎", callResult: REJ }, { asg: NM });
await put(LK, RUN, "rc1", { operatorName: NM, callResult: REJ, lastLeadStageName: "リサイクル" });
// ほかのリスト：SF リードを補充で配った2件（担当の名前だけ。sf2 はお断りで配った印あり）・CSV から渡した2件（担当は空・渡した印。h2 はお断り）
await put(SFK, RUN_SF, "sf1", {}, { asg: NM });
await put(SFK, RUN_SF, "sf2", { callResult: REJ }, { asg: NM });
await q(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) VALUES ($1,'sf2',$2,'auto:2026-12-06')`, [SFK, NM]);
await put(CSK, RUN_CS, "h1", {});
await put(CSK, RUN_CS, "h2", { callResult: REJ });
await q(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email, added_by) VALUES ($1,'h1',$2,'ichiro@test.local','kanri@test.local'), ($1,'h2',$2,'ichiro@test.local','kanri@test.local')`, [CSK, NM]);
// 三郎さん：残りの架け先2・お断り3
for (let i = 1; i <= 2; i++) await put(LK, RUN, `b${i}`, { operatorName: NB });
for (let i = 1; i <= 3; i++) await put(LK, RUN, `bx${i}`, { operatorName: NB, callResult: REJ });
// MOCHICALL の掛け直しの約束（r6）・今日の分（t2）
const L1 = (await q(`INSERT INTO mc_call_lists (name) VALUES ('没収の試験') RETURNING id`)).rows[0].id;
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, next_at, next_why) VALUES ($1,'bales',$2,'株式会社 r6','03-1111-2222', now() + interval '2 days', '記録した人が決めた時刻')`, [L1, `${LK}|r6`]);
await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, ext, info) VALUES ($1,$2,$3,'["t2","c1"]','[]','{"v":999}')`, [LK, `operatorName|${NM}`, day]);
await call(A, "PUT", "/api/mochica/bales/members", { members: [NM, NB] });
step("試験のデータを入れました");

const stg = (val) => db.mcBalesStages(LK, { col: "operatorName", val });
const rowsN = async (val, stgF) => (await db.mcBalesRows(LK, { col: "operatorName", val, stg: stgF, limit: 1 })).total;
const split = async (who = A) => (await call(who, "GET", "/api/mccall/callsplit?fresh=1"));
const splitOf = async (nm) => ((await db.mcBalesCallSplitAll()).items.find((x) => x.v === nm) || { call: 0, can: 0, cant: 0 });
const row = async (lk, k) => (await q(`SELECT assign_name, assign_email, assign_prev FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [lk, k])).rows[0];
const marks = async () => ({ ho: (await q(`SELECT row_key, member FROM mochica_bales_handoff WHERE list_key=$1 ORDER BY 1`, [CSK])).rows, hd: (await q(`SELECT row_key, member, src FROM mochica_bales_hold WHERE list_key=$1 ORDER BY 1`, [SFK])).rows });

await db.mcBalesFactsReady();
// ---------- 1. 同じ式 ----------
await t("1. かけるリスト（人の画面）＝表の件数＝残りの架け先＋かけられない。メンバー別のカードも同じ数（写しでも元の表でも）", async () => {
  for (const fx of [true, false]) {
    db.mcBalesFactsUse(fx);
    const s = await stg(NM);
    assert.equal(s.call, 39, `かけるリスト ${s.call}（写し ${fx}）`);
    assert.deepEqual({ can: s.can, cant: s.cant, sf: s.cant_sf, flow: s.cant_flow }, { can: 22, cant: 17, sf: 17, flow: 0 }, `内訳（写し ${fx}）`);
    assert.equal(s.cant_sf + s.cant_flow, s.cant, "内訳を足すとかけられない件数");
    assert.equal(s.added, 4, "ほかのリストの担当（SF の補充2・CSV の渡した印2）");
    assert.equal(await rowsN(NM, "call"), s.call, `表の件数とカードが違う（写し ${fx}）`);
    const c = await splitOf(NM);
    assert.deepEqual({ call: c.call, can: c.can }, { call: s.call, can: s.can }, `メンバー別のカード（写し ${fx}）`);
  }
  db.mcBalesFactsUse(null);
  //   担当の総数を300件にそろえる処理（GET /api/mccall/hold-cap の人ごとの総数）は 2026-12-10 にやめたので、ここでは見ない
  const j = await split(A); assert.equal(j.admin, true); assert.equal((j.items.find((x) => x.v === NM) || {}).can, 22);
  assert.equal((await split(MORI)).admin, false, "管理者でない人に admin が付いた");
  //   SFリードソースの「残りの架け先」も同じ決まり（主のリストの分だけ：c1〜c20）
  const src = await db.mcBalesSources(LK, { col: "operatorName", val: NM });
  assert.equal(src.reduce((s2, x) => s2 + x.active, 0), 20, JSON.stringify(src));
});

// ---------- 2. 下見 ----------
let pv;
await t("2. 没収の下見：外すのはお断り・SF の状態の9件（アポ・今日・追いかけ・ナーチャリングは外さない）。下見は何も変えない・管理者だけ", async () => {
  await assert.rejects(() => call(MORI, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}`), /403/);
  pv = await call(A, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}`);
  const s = await stg(NM);
  assert.deepEqual({ call: pv.call, can: pv.can, cant: pv.cant }, { call: s.call, can: s.can, cant: s.cant }, "下見とかけるリストの内訳が違う");
  assert.deepEqual(pv.why, { apo: 2, rej: 12, sf: 3, can: 0 });
  assert.deepEqual(pv.keep, { apo: 2, today: 2, follow: 2, nurture: 2, other: 0 });
  assert.equal(pv.n, 9); assert.deepEqual(pv.by, { rej: 7, sf: 2, can: 0 });
  assert.ok(pv.sample.length === 5 && pv.sample.every((x) => x.co && (x.why === "rej" || x.why === "sf")), JSON.stringify(pv.sample));
  assert.equal((await stg(NM)).call, 39, "下見で担当が変わった");
});

await t("2b. confirm の無い POST・下見と件数が違う POST・管理者でない POST は何も変えない", async () => {
  await assert.rejects(() => call(A, "POST", "/api/mccall/seize", { member: NM }), /400/);
  await assert.rejects(() => call(MORI, "POST", "/api/mccall/seize", { member: NM, confirm: true, expect: 9 }), /403/);
  const e = await call(A, "POST", "/api/mccall/seize", { member: NM, confirm: true, expect: 8 }).catch((x) => x);
  assert.equal(e.status, 409, String(e.message)); assert.equal(e.body.n, 9);
  assert.equal((await stg(NM)).call, 39, "断ったのに担当が変わった");
});

// ---------- 3. 確定 ----------
await t("3. 確定：下見の件数＝外れた件数。未割り振り（why=seize・元の担当）へ。渡した印・配った印は消える。外さない会社はそのまま。2回押しても二重にならない", async () => {
  const r = await call(A, "POST", "/api/mccall/seize", { member: NM, confirm: true, expect: pv.n });
  assert.equal(r.released, pv.n);
  const s = await stg(NM);
  assert.deepEqual({ call: s.call, can: s.can, cant: s.cant }, { call: 30, can: 22, cant: 8 }, "外したあとの内訳");
  assert.equal(await rowsN(NM, "call"), 30);
  for (const [lk, k, n0] of [[LK, "r1", ""], [LK, "s1", ""], [LK, "x1", NM], [SFK, "sf2", NM], [CSK, "h2", ""]]) {
    const x = await row(lk, k);
    assert.equal(x.assign_name, "__none__", `${k} が外れていない`);
    assert.equal(x.assign_prev.why, "seize"); assert.equal(x.assign_prev.m, NM); assert.equal(x.assign_prev.n, n0, `${k} の元の担当の控え`);
  }
  assert.equal((await row(SFK, "sf2")).assign_prev.hd.s, "auto:2026-12-06", "配った印を控えていない");
  assert.equal((await row(CSK, "h2")).assign_prev.ho.m, NM, "渡した印を控えていない");
  for (const k of ["r5", "r6", "s3", "n1", "a1", "t1", "t2", "c1"]) assert.equal((await row(LK, k)).assign_name, null, `外さない ${k} が外れた`);
  const m = await marks();
  assert.deepEqual(m.ho.map((x) => x.row_key), ["h1"], "h2 の渡した印が残っている"); assert.deepEqual(m.hd, [], "sf2 の配った印が残っている");
  assert.ok((await q(`SELECT 1 FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK, `operatorName|${NM}`, day])).rowCount, "今日の分が作り直しで消えた");
  //   メンバー別のカードと監査ログ
  const c = await splitOf(NM); assert.deepEqual({ call: c.call, can: c.can }, { call: 30, can: 22 });
  let au = null;   // 監査ログは書き終わりを待たずに返すので、少し待って読む
  for (let i = 0; i < 20 && !au; i++) { au = (await q(`SELECT actor, params FROM mc_audit_log WHERE action LIKE '残りの架け先でない会社を没収した%' ORDER BY id DESC LIMIT 1`)).rows[0]; if (!au) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(au && au.actor === A && au.params.n === 9, JSON.stringify(au));
  //   2回目
  const p2 = await call(A, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}`); assert.equal(p2.n, 0);
  const r2 = await call(A, "POST", "/api/mccall/seize", { member: NM, confirm: true, expect: 0 }); assert.equal(r2.released, 0);
  assert.equal((await stg(NM)).call, 30);
});

// ---------- 4. 戻す ----------
await t("4. 戻す：下見（ほかの人に配られた1件は戻せない）→ 元の担当・渡した印・配った印に戻る。2回押しても増えない", async () => {
  await q(`UPDATE mochica_bales_rows SET assign_name = $1 WHERE list_key=$2 AND row_key='r4'`, [NB, LK]);   // 外したあと三郎さんに配られた
  const u0 = await call(A, "GET", `/api/mccall/seize?undo=1&member=${encodeURIComponent(NM)}`);
  assert.deepEqual({ n: u0.n, gone: u0.gone }, { n: 8, gone: 1 });
  assert.equal((await stg(NM)).call, 30, "戻す下見で変わった");
  const u = await call(A, "POST", "/api/mccall/seize", { undo: true, member: NM, confirm: true, expect: u0.n });
  assert.equal(u.n, 8); assert.equal(u.handoff, 1); assert.equal(u.hold, 1);
  assert.equal((await row(LK, "r1")).assign_name, null); assert.equal((await row(LK, "x1")).assign_name, NM);
  assert.equal((await row(SFK, "sf2")).assign_name, NM); assert.equal((await row(CSK, "h2")).assign_name, null);
  assert.equal((await row(LK, "r4")).assign_name, NB, "ほかの人に配られた会社を戻した");
  assert.equal((await row(LK, "r1")).assign_prev, null, "控えが残っている");
  const m = await marks();
  assert.deepEqual(m.ho.map((x) => [x.row_key, x.member]), [["h1", NM], ["h2", NM]]); assert.deepEqual(m.hd.map((x) => [x.row_key, x.member, x.src]), [["sf2", NM, "auto:2026-12-06"]]);
  const s = await stg(NM); assert.equal(s.call, 38); assert.equal(s.cant, 16);
  const u2 = await call(A, "POST", "/api/mccall/seize", { undo: true, member: NM, confirm: true }); assert.equal(u2.n, 0);
});

await t("4b. 全員まとめて：メンバー別の2人分を下見→確定→戻す（件数がそろう）", async () => {
  const p = await call(A, "GET", "/api/mccall/seize?all=1");
  const want = { [NM]: 8, [NB]: 4 };   // 一郎さん：r4 が三郎さんに移った分だけ減る。三郎さん：お断り3＋r4
  assert.deepEqual(Object.fromEntries(p.people.map((x) => [x.name, x.n])), want, JSON.stringify(p.people));
  assert.equal(p.n, 12);
  const r = await call(A, "POST", "/api/mccall/seize", { all: true, confirm: true, expect: p.n }); assert.equal(r.released, 12);
  assert.equal((await stg(NB)).cant, 0);
  const u0 = await call(A, "GET", "/api/mccall/seize?undo=1&all=1"); assert.equal(u0.n, 12);
  const u = await call(A, "POST", "/api/mccall/seize", { undo: true, all: true, confirm: true, expect: 12 }); assert.equal(u.n, 12);
  assert.equal((await row(LK, "r4")).assign_name, NB, "三郎さんから外した r4 は三郎さんに戻る");
  assert.equal((await stg(NM)).call, 38); assert.equal((await stg(NB)).call, 6);
});

await t("4c. 全部抜く（wide・2026-12-08）：かけられる会社も抜く。アポ・今日かけた・追いかけ・ナーチャリングは残す。今日の分に入っているだけの会社は抜く。戻すで戻る", async () => {
  const p = await call(A, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}&wide=1`);
  const k = p.keep, kept = k.apo + k.today + k.follow + k.nurture + k.other;
  assert.equal(p.wide, true); assert.equal(p.n, p.call - kept, JSON.stringify(p));
  assert.equal(k.today, 1, "今日かけた t1 だけ残す（今日の分に入っているだけの t2・c1 は抜く）");
  assert.ok(p.by.can >= 15, `かけられる会社も抜く：${JSON.stringify(p.by)}`);
  const n0 = await call(A, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}`);
  assert.ok(p.n > n0.n, "全部抜くは、没収より多く抜く");
  await assert.rejects(() => call(MORI, "GET", `/api/mccall/seize?member=${encodeURIComponent(NM)}&wide=1`), /403/);
  const r = await call(A, "POST", "/api/mccall/seize", { member: NM, wide: true, confirm: true, expect: p.n }); assert.equal(r.released, p.n);
  for (const x of ["c1", "c2", "t2"]) assert.equal((await row(LK, x)).assign_name, "__none__", `${x} は抜く`);
  for (const x of ["t1", "a1", "r5", "n1", "s3"]) assert.notEqual((await row(LK, x)).assign_name, "__none__", `${x} は残す`);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK, `operatorName|${NM}`, day])).rows[0].n, 0, "今日の分は作り直し（消える）");
  const u0 = await call(A, "GET", `/api/mccall/seize?undo=1&member=${encodeURIComponent(NM)}`); assert.equal(u0.n, p.n);
  const u = await call(A, "POST", "/api/mccall/seize", { undo: true, member: NM, confirm: true, expect: u0.n }); assert.equal(u.n, p.n);
  assert.equal((await row(LK, "c1")).assign_name, null, "c1 は元の担当（BALES の所有者のまま）に戻る");
  assert.equal((await stg(NM)).call, p.call);
});

// ---------- 5. 重さ ----------
await t(`5. 重さ：リード ${SCALE.leads}件・${SCALE.users}人（1人280件）で、カード・人の画面・下見・確定が Node を止めない`, async () => {
  const BIG = "bales:没収大";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,'すべてのリード（大）','bales','done',$2, now())`, [BIG, cols]);
  const run = await runOf(BIG);
  const people = Array.from({ length: SCALE.users }, (_, i) => `重さ ${String(i + 1).padStart(2, "0")}`);
  const per = 280;
  //   1人280件（お断り1割・SF アーカイブ5%・アポ2%・ジャッジ5%）＋残りは所有者なし
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, seq, sf)
    SELECT $1, 'g' || g, jsonb_build_object('companyName', '株式会社 重さ' || g, 'companyTel1', '03' || lpad(g::text, 8, '0'), 'numberOfEmployees', '300',
        'operatorName', CASE WHEN g <= $3::int * $4::int THEN ($2::text[])[1 + (g - 1) / $4::int] ELSE '' END,
        'lastLeadStageName', CASE WHEN g % 20 = 3 THEN 'ジャッジ' WHEN g % 50 = 7 THEN 'リサイクル' ELSE '01：新規' END,
        'callResult', CASE WHEN g % 10 = 1 THEN '${REJ}' WHEN g % 50 = 2 THEN '${APO}' ELSE '' END),
      $5, 1, 100000 + g, CASE WHEN g % 20 = 5 OR g % 10 = 1 OR g % 50 = 2 THEN '{"sum":{"status":"アーカイブ"}}'::jsonb END
    FROM generate_series(1, $6::int) g`, [BIG, people, people.length, per, run, SCALE.leads]);
  await q(`ANALYZE`);
  await call(A, "PUT", "/api/mochica/bales/members", { members: people });
  const P0 = people[0];
  //   新しい取り込みなので、ここからはこのリストが主のリスト
  assert.equal(await db.mcBalesMainKey(), BIG);
  const stgB = (val) => db.mcBalesStages(BIG, { col: "operatorName", val });
  const s0 = await stgB(P0); assert.ok(s0.call > 250 && s0.cant > 30, JSON.stringify({ call: s0.call, cant: s0.cant }));
  console.log = say;   // perf の結果（何件で何ms）を出す
  await perf(`メンバー別のカード（/api/mccall/callsplit の数え方）${SCALE.leads}件・${people.length}人`, () => db.mcBalesCallSplitAll(), { ms: 15000 });
  await perf(`人の画面のかけるリストと内訳（/stages）1人`, () => stgB(P0), { ms: 15000 });
  const one = await perf(`没収の下見 1人（${per}件）`, () => db.mcBalesSeize({ name: P0, dry: true }), { ms: 8000 });
  const all = await perf(`没収の下見 全員（${people.length}人）`, () => db.mcBalesSeize({ all: true, dry: true }), { ms: 60000 });
  assert.equal(all.people.find((x) => x.name === P0).n, one.n);
  const done = await perf(`没収の確定 全員（${all.n}件）`, () => db.mcBalesSeize({ all: true, expect: all.n }), { ms: 60000, runs: 1 });
  assert.equal(done.released, all.n, "下見と外れた件数が違う");
  const u0 = await perf(`戻す下見 全員`, () => db.mcBalesSeizeUndo({ all: true, dry: true }), { ms: 15000 });
  assert.equal(u0.n, all.n);
  //   時刻と追いかけ・ナーチャリングで絞って戻す（2026-12-15）：先の時刻なら0件・前からなら全部・keep は追いかけ・ナーチャリングの分だけ
  assert.equal((await db.mcBalesSeizeUndo({ all: true, dry: true, since: Date.now() + 3600e3 })).n, 0, "先の時刻から外した会社は無い");
  assert.equal((await db.mcBalesSeizeUndo({ all: true, dry: true, since: Date.now() - 3600e3, until: Date.now() + 3600e3 })).n, all.n);
  const uk = await perf(`戻す下見 追いかけ・ナーチャリングだけ`, () => db.mcBalesSeizeUndo({ all: true, dry: true, keep: true, since: Date.now() - 3600e3 }), { ms: 15000 });
  assert.ok(uk.n <= all.n, "keep は外した分より多くならない");
  const u = await perf(`戻す 全員（${u0.n}件）`, () => db.mcBalesSeizeUndo({ all: true, expect: u0.n }), { ms: 30000, runs: 1 });
  assert.equal(u.n, all.n);
  //   全部抜く（wide・2026-12-08）：1人280件のほぼ全部を見るので、没収より重い。全員分の下見→確定→戻す
  const wAll = await perf(`全部抜くの下見 全員（${people.length}人）`, () => db.mcBalesSeize({ all: true, wide: true, dry: true }), { ms: 60000 });
  assert.ok(wAll.n > all.n, "全部抜くは没収より多い");
  const wDone = await perf(`全部抜くの確定 全員（${wAll.n}件）`, () => db.mcBalesSeize({ all: true, wide: true, expect: wAll.n }), { ms: 90000, runs: 1 });
  assert.equal(wDone.released, wAll.n);
  const wu = await perf(`全部抜くを戻す 全員`, () => db.mcBalesSeizeUndo({ all: true, expect: wAll.n }), { ms: 60000, runs: 1 });
  assert.equal(wu.n, wAll.n);
  console.log = () => {};
  assert.equal((await stgB(P0)).call, s0.call, "戻したあとの件数が元と違う");
  assert.equal((await db.mcBalesCallSplitAll()).items.find((x) => x.v === P0).call, s0.call, "メンバー別のカードと人の画面が違う");
});

say(`\n${n}/${n + failed} 件 通りました`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
