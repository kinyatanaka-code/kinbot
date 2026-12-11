// かけるリスト（毎朝の切り出しをやめた今日の分）の試験（2026-12-09 福井さん「今日かけるリストと、かけるリストを1つにする」）
//
// 何を確かめるか（server/db.js mcTodayHold・mcBalesToday）：
//   a. 切り出さない：手持ちが250件（今日かけられる会社）なら、今日の分も250件（前は200件で切っていた）。info.v は 18
//   b. 並び：アポ確率の高い順（0.1%きざみ）→ 同じきざみの中は接続率の高い順。先頭から上位が並ぶ
//   c. 直近14日以内にかけた会社（BALES の最終架電・MOCHICALL の最終架電）は入らない。15日前なら入る。約束の掛け直し（次回アクションが今日以前）は14日以内でも入る
//   d. かけるリストの残り（left）＝今日の分から今日かけた会社を引いた数。かけると減る
//   e. 今日かけた会社は、作り直しても今日の分に残る（かけた数が消えない）
//   f. 補充（300件までの配り）は今までどおり：枠に空きがあれば未割り振りから配る。配った会社にも14日以内にかけた会社は混ざらない
//   h. 重さ：手持ち300〜600件の人の今日の分を作る時間
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入っているフォルダ> node dev/mccalllist_test.mjs
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8641, PG_PORT = 18641;
// 重さの上限：手元の PGlite は DB の処理もサーバーの流れの中で動くので、止まりの上限は広く取り、全体の時間で見る（dev/mcreport_team_test.mjs と同じ考え方）
const PERF_MS = 8000, PERF_BLOCK = 8000, REBUILD_MS = 2000, REBUILD_BIG_MS = 5000;   // 補充あり（候補3万件を読む）は PGlite で約3秒・補充なしの作り直しは約0.5秒かかるので、それぞれ2倍以上の余裕を取る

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


await t("未割り振りの印は db.js の BALES_NONE と mcmodel_owner.js の NONE_KEY が同じ（手書きを1か所にした印の見張り）・所有者の優先順は割り振り→追加した印→BALES の所有者", async () => {
  const { NONE_KEY, resolveOwner } = await import(pathToFileURL(path.join(ROOT, "server/mcmodel_owner.js")).href);
  assert.equal(db.BALES_NONE, NONE_KEY);
  assert.equal(resolveOwner({ assign: "割 一", handoff: "追 二", bales: "ベ 三" }), "割 一");
  assert.equal(resolveOwner({ assign: NONE_KEY, handoff: "追 二", bales: "ベ 三" }), "追 二", "未割り振りの印は担当に数えない");
  assert.equal(resolveOwner({ assign: "", handoff: "", bales: "ベ 三" }), "ベ 三");
  assert.equal(resolveOwner({}), "");
});
// ---------- a〜e ----------
//   補充はインターン生の名簿の人だけに配る（2026-12-10）。この試験の人は名簿に無い名前なので、配ってよい人として渡す
db.setFairPeople(async () => ["全部 一郎", "直近 二郎", "残り 三郎", "補充 四郎", "多数 五郎", "量 300", "量 450", "量 600", "量 甲", "量 乙", "量 丙", "量 丁"]);
const N1 = "全部 一郎", E1 = "all1@test.local", L1 = await newList("bales:cl-a");
const DAYS = (d) => new Date(Date.now() - d * 86400e3).toISOString();
await t("a. 切り出さない：今日かけられる会社250件は、今日の分も250件。b. 並びはアポ確率→接続率", async () => {
  // アポ確率を 0.30 → 0.05 まで段々に付ける（250件）。先頭が最も高い
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p)
    SELECT $1::text, 'a' || i::text, jsonb_build_object('companyName', '株式会社 全部' || i::text, 'companyTel1', '03-' || lpad((7000 + i)::text, 4, '0') || '-0001', $2::text, $3::text),
      (SELECT run_at FROM mochica_bales_lists WHERE list_key = $1), 2, $3::text, 0.30 - (i * 0.001)
    FROM generate_series(1, 250) i`, [L1, COL, N1]);
  const j = await build(L1, N1);
  assert.equal(j.v, 22, JSON.stringify(j).slice(0, 300));
  assert.equal(j.keys.length + (j.ext || []).length, 250, `切り出されている：n=${j.n}`);
  assert.equal(j.n, 250);
  assert.equal(j.usable, 250);
  // 並び：先頭は apo_p が最も高い a1。a1, a2, a3 … の順（0.1%きざみなので順どおり）
  assert.deepEqual(j.keys.slice(0, 5), ["a1", "a2", "a3", "a4", "a5"], `並びが違う：${j.keys.slice(0, 8)}`);
  for (let i = 1; i < j.keys.length; i++) assert.ok(Number(j.keys[i].slice(1)) > Number(j.keys[i - 1].slice(1)), "アポ確率の高い順になっていない");
  assert.deepEqual(j.order.slice(0, 3), [`${L1}|a1`, `${L1}|a2`, `${L1}|a3`], "今日の分の並び（order）が無い・違う");
  assert.equal(j.order.length, 250);
});
const N2 = "直近 二郎", L2 = await newList("bales:cl-b");
await t("c. 直近14日以内にかけた会社は入らない（BALES・MOCHICALL どちらの記録でも）。15日前なら入る。次回アクションが今日以前なら14日以内でも入る", async () => {
  await addRows(L2, "ok", 1, 20, { owner: N2, assign: N2 });                                                        // 一度もかけていない
  await addRows(L2, "o15", 1, 10, { owner: N2, assign: N2, extra: { lastCalledAt: DAYS(15), callResult: "不在" } });     // 15日前＝入る
  await addRows(L2, "b5", 1, 10, { owner: N2, assign: N2, extra: { lastCalledAt: DAYS(5), callResult: "不在" } });      // BALES で5日前＝入らない
  await addRows(L2, "m3", 1, 10, { owner: N2, assign: N2 });                                                          // MOCHICALL で3日前＝入らない
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, last_at) SELECT $1, 'bales', $2::text || '|m3' || i::text, '株式会社 m3' || i::text, '09' || lpad(i::text, 9, '0'), 'x@test.local', now() - interval '3 days' FROM generate_series(1, 10) i`, [STOCK, L2]);
  const nd = new Date(Date.now() - 3600e3).toISOString();
  await addRows(L2, "d5", 1, 5, { owner: N2, assign: N2, extra: { lastCalledAt: DAYS(5), callResult: "営業フォロー", "nextActions.0.id": "1", "nextActions.0.reservedAt": nd, "nextActions.0.isDone": "false" } });   // 5日前だが約束の日が来ている＝入る
  const j = await build(L2, N2);
  const ks = new Set(j.keys);
  assert.ok(![...ks].some((k) => /^(b5|m3)/.test(k)), `直近にかけた会社が入っている：${[...ks].filter((k) => /^(b5|m3)/.test(k)).length}件`);
  assert.equal([...ks].filter((k) => /^ok/.test(k)).length, 20); assert.equal([...ks].filter((k) => /^o15/.test(k)).length, 10, "15日前にかけた会社は入る");
  assert.equal([...ks].filter((k) => /^d5/.test(k)).length, 5, "約束の日が来ている会社は14日以内でも入る");
  assert.equal(j.today_out.recent, 20, `recent の数：${JSON.stringify(j.today_out)}`);
});
const N3 = "残り 三郎", L3 = await newList("bales:cl-c");
await t("d・e. 残り（left）は、今日かけた会社を引いた数。作り直しても、かけた会社は今日の分に残る", async () => {
  await addRows(L3, "x", 1, 30, { owner: N3, assign: N3 });
  const j0 = await db.mcBalesToday(L3, { col: COL, val: N3, rebuild: true, withLeft: true });
  assert.equal(j0.n, 30); assert.equal(j0.left, 30);
  // 5社を今日かけた（BALES の最終架電が今日）
  const today = new Date().toISOString();
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastCalledAt', $2::text, 'callResult', '不在') WHERE list_key = $1 AND row_key IN ('x1','x2','x3','x4','x5')`, [L3, today]);
  const j1 = await db.mcBalesToday(L3, { col: COL, val: N3, withLeft: true });
  assert.equal(j1.n, 30); assert.equal(j1.left, 25, `かけた5社を引いた25件のはず：left=${j1.left}`);
  // 作り直す：かけた5社は今日の分に残る（かけた数が消えない）。作り直した分は今日かけた会社を外さないので 30 のまま
  const j2 = await db.mcBalesToday(L3, { col: COL, val: N3, rebuild: true, withLeft: true });
  assert.equal(j2.n, 30, `かけた会社が消えた：n=${j2.n}`); assert.equal(j2.left, 25);
  // 明日になれば、かけた5社は「直近にかけた」で入らない（判定のしかた）
  assert.ok(j2.keys.includes("x1"));
});
// ---------- f. 補充：件数の目標なし（2026-12-10 上限の撤廃）。配れる会社は全部配る ----------
const N4 = "補充 四郎", L4 = await newList("bales:cl-d");
await t("f. 手持ちが200件でも300件で止めず、配れる会社を全部配る。配る候補のうち14日以内にかけた会社は配らない", async () => {
  await addRows(L4, "own", 1, 200, { owner: N4, assign: N4 });
  await addRows(L4, "rc", 1, 150, { apo: 0.5, extra: { lastCalledAt: DAYS(4), callResult: "不在" } });   // 高いアポ確率だが4日前にかけた会社
  await addRows(L4, "gd", 1, 200, { apo: 0.1 });
  const j = await build(L4, N4);
  assert.equal(j.refilled, 200, JSON.stringify(j).slice(0, 400));
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2 AND row_key LIKE 'rc%'`, [L4, N4])).rows[0].n, 0, "直近にかけた会社に担当が付いた");
  assert.equal(await owned(L4, N4), 400); assert.equal(j.n, 400);
});
// ---------- g. 直近にかけた会社が多くても、補充は止まらない ----------
const N5 = "多数 五郎", L5 = await newList("bales:cl-e");
await t("g. 直近14日以内にかけた会社を500件持っていても補充は止まらない（配れる会社を全部配る）", async () => {
  await addRows(L5, "rc", 1, 500, { owner: N5, assign: N5, extra: { lastCalledAt: DAYS(5), callResult: "不在" } });   // 5日前にかけた会社（直近）
  await addRows(L5, "nw", 1, 100, { owner: N5, assign: N5 });                                                         // まだかけていない会社
  await addRows(L5, "pl", 1, 400, { apo: 0.1 });                                                                      // 未割り振りの候補
  const j = await build(L5, N5);
  assert.equal(j.hold_free, 500, `直近にかけた500件が枠の外になっていない：${JSON.stringify(j).slice(0, 300)}`);
  assert.equal(j.refilled, 400, `補充が400件（候補の全部）にならない：${JSON.stringify(j).slice(0, 300)}`);
  assert.equal(j.n, 500, `かけるリストが500件（まだかけていない100＋補充400）にならない：n=${j.n}`);
  assert.ok(!j.keys.some((k) => /^rc/.test(k)), "直近にかけた会社が入っている");
  assert.equal(await owned(L5, N5), 1000);   // 担当は外れない（直近にかけた500件も持ったまま）
  assert.equal(j.today_out.recent, 500);
});
// ---------- h. 重さ ----------
const LP = await newList("bales:cl-perf");
await t(`h. 重さ：手持ち300〜600件の人の今日の分（切り出さない）を作る（未割り振りの候補 ${SCALE.leads.toLocaleString()}件・直近にかけた会社を含む）`, async () => {
  await addRows(LP, "pl", 1, SCALE.leads - 4000, { apo: 0.05 }); await addRows(LP, "rc", 1, 4000, { apo: 0.3, extra: { lastCalledAt: DAYS(3), callResult: "不在" } });
  //   ふだん動いている人を7人にする（本番のインサイドの人数）。配れる会社は人数で分ける（2026-12-10）ので、1人で3万件を全部取る場面にはしない
  const yd = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  for (const nm of ["量 300", "量 450", "量 600", "量 甲", "量 乙", "量 丙", "量 丁"]) await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}') ON CONFLICT DO NOTHING`, [LP, `${COL}|${nm}`, yd]);
  for (const size of [300, 450, 600]) {
    const nm = `量 ${size}`;
    await addRows(LP, `n${size}x`, 1, size, { owner: nm, assign: nm });
    const first = await perf(`かけるリスト 手持ち${size}件（初回・補充あり）`, () => build(LP, nm), { ms: PERF_MS, block: PERF_BLOCK, runs: 1 });
    assert.ok(first.n >= Math.min(size, 300) - 1, `件数が少ない：${first.n}`);
    //   手持ちの上限をなくした（2026-12-10）ので、この場面では候補2.6万件を7人で分けて1人約3,700件を持つ。作り直しは手持ちの件数にほぼ比例するので、
    //   この量では上限を5秒にする（PGlite は DB の時間も止まった時間に入る。本番の今の配れる候補は約4,500件＝1人数百件で、手持ち600件の頃の重さと同じくらい）
    await perf(`かけるリスト 手持ち${size}件・作り直し`, () => build(LP, nm), { ms: REBUILD_BIG_MS, block: PERF_BLOCK, runs: 3 });
    await perf(`かけるリスト 手持ち${size}件・残りの数（画面）`, () => db.mcBalesToday(LP, { col: COL, val: nm, withLeft: true }), { ms: 1500, block: PERF_BLOCK, runs: 3 });
  }
});
console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
