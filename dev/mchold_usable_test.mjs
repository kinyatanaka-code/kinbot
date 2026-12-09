// 手持ち300件の枠の数え方の試験（2026-12-07 福井さん「今日かけられる会社が300件になるように、外れる会社は枠から出して補充で新しい会社を配って」）
//
// 何を確かめるか（server/db.js mcTodayHold）：
//   a. 手持ち300件のうち約100件が「今日かけられない会社」（飛ばした・直近90日以内に断られた）のとき、その会社は手持ちに残る（担当は外れない）が、
//      枠には数えず、補充で未割り振りの会社が約100件追加で配られる。info の hold_use≒300・hold_free≒100・usable≒300 になる
//   b. 補充の候補に「断られて90日以内」の会社を混ぜておいても、その会社には担当が付かない（高いアポ確率でも配らない・選び直しで良い会社が配られる）
//   c. 飛ばした会社が HOLD_N（300）件を超えて多い人でも、担当の総数は 300 + 300 を超えない
//   d. 設定 mcHoldCapOff が true のときは今までどおり（飛ばした会社も枠に数え、補充は増えない）
//   e. 飛ばしも断りも無い人は今までと同じ件数（d の止めた状態で同じデータを作っても同じ件数になる）
//   f. 重さ：本番の量（手持ち300〜600件・未割り振りの候補 SCALE.leads 件・1人ずつ順に）で今日の分を作る時間を測る
//
// なぜ試験ごとに別のリスト・別の人にするか：補充の候補（未割り振り）は同じリストの中の取り合いなので、場面ごとにリストを分けて、
//   前の場面の配り先が次の場面の件数を狂わせないようにするため
//
// 使い方：dev/mccall_today_test.mjs と同じ（PGlite は dev/demo か MCCALL_TEST_PGLITE）
//   MCCALL_TEST_PGLITE=<PGlite の入っているフォルダ> node dev/mchold_usable_test.mjs
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8630, PG_PORT = 18630;
// 重さの上限：手元の PGlite は DB の処理もサーバーの流れの中で動くので、止まりの上限は広く取り、全体の時間で見る（dev/mcreport_team_test.mjs と同じ考え方）
const PERF_MS = 8000, PERF_BLOCK = 8000, REBUILD_MS = 2000;   // 補充あり（候補3万件を読む）は PGlite で約3秒・補充なしの作り直しは約0.5秒かかるので、それぞれ2倍以上の余裕を取る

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
// PGlite の場所は、下で MCCALL_ の環境変数を消す前に読んでおく（消したあとに読むと、指定しても効かない）
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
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
const db0 = await PGlite.create();
const pgs = new PGLiteSocketServer({ db: db0, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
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
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);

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

// ---------- 準備 ----------
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験が長くかかると途中でリードが足され、件数がずれるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
await call(ADMIN.email, "POST", "/api/register", { email: ADMIN.email, password: PASS, displayName: ADMIN.name });
const A = ADMIN.email;
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
// 飛ばした・断られた記録を持たせるための MOCHICALL のリスト（保管の扱い。かける画面とは関係ない）
//   MOCHICALL の表は API を1回呼ぶと作られる（起動直後に直接 SQL で入れると表がまだ無い）
const STOCK = (await call(A, "POST", "/api/mccall/lists", { name: "手持ち枠の試験用", members: [] })).id;
await q(`UPDATE mc_call_lists SET stock = true WHERE id = $1`, [STOCK]);
const COL = "operatorName";
const AGO10 = new Date(Date.now() - 10 * 86400e3).toISOString();   // 10日前（90日以内）

// 場面ごとに別のリスト（候補の取り合いを避ける）
async function newList(key) {
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,$1,'done',$2,now())`, [key, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: COL }])]);
  return key;
}
// BALES の行を a〜b 番まで作る。owner＝BALES の所有者、assign＝kinbot の担当（手持ちは両方に人の名前）、extra＝最終架電結果などの追加の項目
let PH = 0;   // 電話番号を重ならせない通し番号（「03-0123-4567」の形にする。形が違うと「かける」に出す条件（MQL）で外れて手持ちが0件になる）
async function addRows(lk, pfx, a, b, { owner = "", assign = null, extra = {}, apo = null, spread = false } = {}) {
  const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [lk])).rows[0].run_at;
  const ph = (PH += 1000000);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p)
    SELECT $1::text, $2::text || i::text, jsonb_build_object('companyName', '株式会社 ' || $2::text || i::text, 'companyTel1', '03-' || lpad((($3::bigint + i) / 10000)::text, 4, '0') || '-' || lpad((($3::bigint + i) % 10000)::text, 4, '0'), 'operatorName', $4::text) || $5::jsonb, $6::timestamptz, 2, $7::text, CASE WHEN $11::boolean THEN (i % 1000) / 10000.0 ELSE $8::float8 END
    FROM generate_series($9::int, $10::int) i`, [lk, pfx, ph, owner, JSON.stringify(extra), run, assign, apo, a, b, spread]);
}
// 飛ばした会社：MOCHICALL のリードを本人の担当で作り、飛ばした記録（mc_call_skips）を入れる
//   （db.js mcSkippedKeys は MOCHICALL のリードの担当と、飛ばした人が同じものを「飛ばした」とみなす）
async function addMc(lk, pfx, a, b, email) {
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to)
    SELECT $1, 'bales', $2::text || '|' || $3::text || i::text, '株式会社 ' || $3::text || i::text, '09' || lpad(i::text, 9, '0'), $4::text FROM generate_series($5::int, $6::int) i`, [STOCK, lk, pfx, email, a, b]);
}
async function addSkips(lk, pfx, email) {
  await q(`INSERT INTO mc_call_skips (lead_id, list_id, caller) SELECT id, list_id, assigned_to FROM mc_call_leads WHERE src = 'bales' AND src_key LIKE $1 AND assigned_to = $2`, [`${lk}|${pfx}%`, email]);
}
// 担当者に断られた記録（MOCHICALL の架電の記録 outcome = reject を10日前に）
async function addRejects(lk, pfx, email) {
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, created_at) SELECT id, list_id, $2::text, 'contact', 'reject', $3::timestamptz FROM mc_call_leads WHERE src = 'bales' AND src_key LIKE $1`, [`${lk}|${pfx}%`, email, AGO10]);
}
const GATE = { callResult: "受付ブロック：窓口", lastCalledAt: AGO10 };   // BALES の最終架電結果が受付ブロックで、最終架電が10日前＝受付で断られて90日以内
const owned = async (lk, nm) => +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2`, [lk, nm])).rows[0].count;
const build = (lk, nm) => db.mcBalesToday(lk, { col: COL, val: nm, rebuild: true });

// ---------- a. 今日かけられない約100件は枠に数えず、補充で約100件足す ----------
const NA = "岩浪 大己", EA = "iwa-hold@test.local", LA = await newList("bales:hu-a");
await t("a. 手持ち300件のうち100件（飛ばし40・受付で断り30・担当者に断り30）は手持ちに残り、枠には数えず、補充で未割り振りが100件足される", async () => {
  await addRows(LA, "sk", 1, 40, { owner: NA, assign: NA }); await addMc(LA, "sk", 1, 40, EA); await addSkips(LA, "sk", EA);
  await addRows(LA, "gt", 1, 30, { owner: NA, assign: NA, extra: GATE });
  await addRows(LA, "rj", 1, 30, { owner: NA, assign: NA }); await addMc(LA, "rj", 1, 30, EA); await addRejects(LA, "rj", EA);
  await addRows(LA, "nm", 1, 200, { owner: NA, assign: NA });
  await addRows(LA, "pl", 1, 400, { apo: 0.1 });   // 未割り振りの候補
  assert.equal(await owned(LA, NA), 300);
  const j = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LA)}/today?col=${COL}&val=${encodeURIComponent(NA)}&rebuild=1`);
  assert.equal(j.refilled, 100, `補充が100件にならない：${JSON.stringify(j).slice(0, 500)}`);
  assert.equal(j.hold_free, 100, JSON.stringify(j).slice(0, 500));
  assert.equal(j.hold_use, 300, JSON.stringify(j).slice(0, 500));
  assert.equal(j.hold, 400); assert.equal(j.v, 21);
  assert.equal(j.usable, 300, `今日の分に入れられる会社が300件にならない：usable=${j.usable}`);
  assert.equal(j.n, 100);
  // 外れた会社も担当は外れない（手持ちに残る）／補充の100件に担当が付く
  assert.equal(await owned(LA, NA), 400, "担当の総数が 手持ち300＋補充100 になっていない");
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2 AND (row_key LIKE 'sk%' OR row_key LIKE 'gt%' OR row_key LIKE 'rj%')`, [LA, NA])).rows[0].n, 100, "外れた会社の担当が外れた");
  // 今日の分に外れた会社は入らない
  // もう一度作り直しても増えない（枠がいっぱいなので補充しない）
  const j2 = await build(LA, NA);
  assert.ok(!j2.keys.some((k) => /^(sk|gt|rj)/.test(k)), "今日の分に今日かけられない会社が入っている");
  assert.equal(j2.refilled, 0, JSON.stringify(j2).slice(0, 300)); assert.equal(j2.usable, 300); assert.equal(await owned(LA, NA), 400);
});

// ---------- b. 補充の候補に断られて90日以内の会社を混ぜても、配られない ----------
const NB = "断 花子", EB = "dan-hold@test.local", LB = await newList("bales:hu-b");
await t("b. 補充の候補の「断られて90日以内」（受付60・担当者60。アポ確率は高い）は配られず、担当が付かない。足りない分は良い会社が配られる", async () => {
  await addRows(LB, "nm", 1, 250, { owner: NB, assign: NB });
  await addRows(LB, "bg", 1, 60, { apo: 0.5, extra: GATE });                                   // 受付で断り（90日以内）
  await addRows(LB, "br", 1, 60, { apo: 0.5 }); await addMc(LB, "br", 1, 60, null);
  await addRejects(LB, "br", EB);                                                                // 担当者に断り（90日以内）
  await addRows(LB, "gd", 1, 300, { apo: 0.1 });
  const j = await build(LB, NB);
  assert.equal(j.refilled, 50, JSON.stringify(j).slice(0, 400));
  const bad = (await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND assign_name IS NOT NULL AND (row_key LIKE 'bg%' OR row_key LIKE 'br%')`, [LB])).rows[0].n;
  assert.equal(bad, 0, `断られた会社 ${bad}件に担当が付いた`);
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2 AND row_key LIKE 'gd%'`, [LB, NB])).rows[0].n, 50, "良い会社が50件配られていない");
  assert.equal(await owned(LB, NB), 300); assert.equal(j.usable, 300, JSON.stringify(j).slice(0, 300));
});

// ---------- c. 飛ばした会社が300件を超えても担当の総数は 300+300 まで ----------
const NC1 = "多飛 一郎", EC1 = "ctb1-hold@test.local", LC1 = await newList("bales:hu-c1");
await t("c1. 手持ち500件のうち400件を飛ばした人：枠の外に置けるのは300件まで。補充は100件で、担当の総数は600件", async () => {
  await addRows(LC1, "sk", 1, 400, { owner: NC1, assign: NC1 }); await addMc(LC1, "sk", 1, 400, EC1); await addSkips(LC1, "sk", EC1);
  await addRows(LC1, "nm", 1, 100, { owner: NC1, assign: NC1 });
  await addRows(LC1, "pl", 1, 500, { apo: 0.1 });
  const j = await build(LC1, NC1);
  assert.equal(j.hold_free, 300, JSON.stringify(j).slice(0, 400));   // 枠の外に置けるのは HOLD_N まで
  assert.equal(j.refilled, 100, JSON.stringify(j).slice(0, 400));
  const o = await owned(LC1, NC1);
  assert.ok(o <= 600, `担当の総数が600件を超えた：${o}`); assert.equal(o, 600);
});
const NC2 = "多飛 二郎", EC2 = "ctb2-hold@test.local", LC2 = await newList("bales:hu-c2");
await t("c2. 手持ち700件のうち650件を飛ばした人：総数が300+300を超えた分は担当を外して未割り振りへ戻し、補充はしない（総数600件）", async () => {
  await addRows(LC2, "sk", 1, 650, { owner: NC2, assign: NC2 }); await addMc(LC2, "sk", 1, 650, EC2); await addSkips(LC2, "sk", EC2);
  await addRows(LC2, "nm", 1, 50, { owner: NC2, assign: NC2 });
  await addRows(LC2, "pl", 1, 500, { apo: 0.1 });
  assert.equal(await owned(LC2, NC2), 700);
  const j = await build(LC2, NC2);
  const o = await owned(LC2, NC2);
  assert.ok(o <= 600, `担当の総数が600件を超えた：${o}（${JSON.stringify(j).slice(0, 300)}）`); assert.equal(o, 600);
  assert.equal(j.refilled, 0, JSON.stringify(j).slice(0, 300)); assert.equal(j.hold_free, 300);
  // 何度作り直しても総数は増えない
  await build(LC2, NC2); assert.equal(await owned(LC2, NC2), 600);
});

// ---------- e. 飛ばしも断りも無い人は今までと同じ（d の止めた状態と同じ件数になる） ----------
const NE1 = "通常 三郎", LE1 = await newList("bales:hu-e1");
let E1 = null;
await t("e. 飛ばしも断りも無い人（手持ち250件・候補100件）：補充は50件で、枠に数える手持ち300・外れる会社0・今日の分100件", async () => {
  await addRows(LE1, "nm", 1, 250, { owner: NE1, assign: NE1 }); await addRows(LE1, "pl", 1, 100, { apo: 0.1 });
  const j = await build(LE1, NE1); E1 = j;
  assert.equal(j.refilled, 50, JSON.stringify(j).slice(0, 300)); assert.equal(j.hold, 300); assert.equal(j.hold_use, 300); assert.equal(j.hold_free, 0);
  assert.equal(j.usable, 300); assert.equal(j.n, 100); assert.equal(await owned(LE1, NE1), 300);
});

// ---------- d. mcHoldCapOff が true のときは今までどおり ----------
const ND = "停 次郎", ED = "tei-hold@test.local", LD = await newList("bales:hu-d");
const NE2 = "通常 四郎", LE2 = await newList("bales:hu-e2");
await t("d. 設定 mcHoldCapOff が true：飛ばした100件も枠に数え、補充は増えない（hold_free 0・usable 200）。e と同じデータは e と同じ件数になる", async () => {
  await db.saveSettings({ mcHoldCapOff: true });
  try {
    await addRows(LD, "sk", 1, 100, { owner: ND, assign: ND }); await addMc(LD, "sk", 1, 100, ED); await addSkips(LD, "sk", ED);
    await addRows(LD, "nm", 1, 200, { owner: ND, assign: ND }); await addRows(LD, "pl", 1, 300, { apo: 0.1 });
    const j = await build(LD, ND);
    assert.equal(j.refilled, 0, JSON.stringify(j).slice(0, 400)); assert.equal(j.hold_free, 0); assert.equal(j.hold_use, 300); assert.equal(j.hold, 300);
    assert.equal(j.usable, 200, JSON.stringify(j).slice(0, 400)); assert.equal(await owned(LD, ND), 300, "止めているのに補充した／担当が変わった");
    // e と同じデータ：止めた状態でも件数は同じ（今までと同じ件数になることの確かめ）
    await addRows(LE2, "nm", 1, 250, { owner: NE2, assign: NE2 }); await addRows(LE2, "pl", 1, 100, { apo: 0.1 });
    const k = await build(LE2, NE2);
    for (const f of ["refilled", "hold", "hold_use", "hold_free", "usable", "n"]) assert.equal(k[f], E1[f], `止めた状態と ${f} が違う：止め ${k[f]}／通常 ${E1[f]}`);
  } finally { await db.saveSettings({ mcHoldCapOff: false }); }
});

// ---------- f. 重さ ----------
//   本番の量：手持ち 200（比べる基準：飛ばし無し）・300・450・600 件の人を1人ずつ順に作る（飛ばした会社は 0・100・250・250 件。現場の岩浪さんは312件のうち約219件が外れる形）。補充の候補は未割り振り SCALE.leads 件（1割は断られて90日以内）。
//   手元の PGlite は DB の処理もこのサーバーの流れの中で動くので、「止まった最長」は DB の時間を含む。全体の時間で判定し、止まりの上限は広げる
const LP = await newList("bales:hu-perf");
await t(`f. 重さ：未割り振りの候補${SCALE.leads.toLocaleString()}件から、手持ち200・300・450・600件の人の今日の分を1人ずつ作る（補充あり・補充なしの作り直し）`, async () => {
  const bad = Math.round(SCALE.leads / 10);
  //   断られた会社も、そうでない会社と同じアポ確率の散らばり方にする（現場では断られた会社だけが必ず先に並ぶことはない）
  await addRows(LP, "pl", 1, SCALE.leads - bad, { spread: true });
  await addRows(LP, "pg", 1, bad, { spread: true, extra: GATE });
  //   [手持ち, うち飛ばし, 補充の期待]：200＋飛ばし0 は枠に100件の空きがあるだけの基準。600＋飛ばし250 は枠に数える手持ちが350件で300を超えるので、切る・担当を外す側の重さを見る
  for (const [size, sk, want] of [[200, 0, 100], [300, 100, 100], [450, 250, 100], [600, 250, 0]]) {
    const nm = `重 ${size}`, em = `perf${size}@test.local`;
    await addRows(LP, `s${size}x`, 1, sk, { owner: nm, assign: nm }); await addMc(LP, `s${size}x`, 1, sk, em); await addSkips(LP, `s${size}x`, em);
    await addRows(LP, `n${size}x`, 1, size - sk, { owner: nm, assign: nm });
    //   1回目：補充あり（飛ばした分の枠が空いて候補から配る）。1回しか測れない（2回目は配り終わっている）
    const first = await perf(`手持ち${size}件（うち飛ばし${sk}件）・補充あり`, () => build(LP, nm), { ms: PERF_MS, block: PERF_BLOCK, runs: 1 });
    const F = (({ refilled, n, hold, hold_use, hold_free, usable, released }) => ({ refilled, n, hold, hold_use, hold_free, usable, released }))(first);
    console.log(`    手持ち${size}件：${JSON.stringify(F)}`);
    assert.equal(first.refilled, want, JSON.stringify(F)); assert.equal(first.n, 100, JSON.stringify(F));
    assert.ok(await owned(LP, nm) <= 600, "総数が600件を超えた");
    //   2回目以降：補充なしの作り直し（毎朝の作り直し・何度開いても同じ）
    await perf(`手持ち${size}件・補充なしの作り直し`, () => build(LP, nm), { ms: REBUILD_MS, block: PERF_BLOCK, runs: 3 });
  }
});
//   いちばん悪い場合：候補の上位（アポ確率の高いほう）が全部「断られて90日以内」で、選び直しを4回しても良い会社に届かないとき。
//   時間の上限だけ見る（このとき補充が0件になる点は、報告に出す＝同じ会社が毎日上位に並ぶと補充が止まり続けるため）
const LW = await newList("bales:hu-worst");
await t(`f2. 重さ（最悪）：候補${SCALE.leads.toLocaleString()}件のうち上位3,000件が断られた会社のとき、手持ち300件（飛ばし100件）の人の今日の分を作る`, async () => {
  await addRows(LW, "pl", 1, SCALE.leads - 3000, { apo: 0.05 }); await addRows(LW, "pg", 1, 3000, { apo: 0.3, extra: GATE });
  await addRows(LW, "sk", 1, 100, { owner: "最悪 太郎", assign: "最悪 太郎" }); await addMc(LW, "sk", 1, 100, "worst@test.local"); await addSkips(LW, "sk", "worst@test.local");
  await addRows(LW, "nm", 1, 200, { owner: "最悪 太郎", assign: "最悪 太郎" });
  const w = await perf("最悪：上位が全部断られた会社・手持ち300件", () => build(LW, "最悪 太郎"), { ms: PERF_MS, block: PERF_BLOCK, runs: 1 });
  console.log(`    最悪の場合の補充：${w.refilled}件（手持ちの空き 100件）・今日の分 ${w.n}件`);
  assert.equal(w.n, 100);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
