// 今日かける100件の枠の割合に、段で見るの「そのほか」を足した試験（2026-12-07 福井さん タスク12「段ごとに今日かける枠の配分比率を」）。決まりは server/mctodaymix.js
//   確かめること：
//   ・「そのほか」を30％にすると、段で見るの『そのほか』の会社がちょうど30件入る（段で見るの表＝/rows?uni=1&tier=other の会社とだけ一致する）
//   ・割合を決めていない人・今までのグループだけで割合を決めた人の100件は、変える前と後で同じ会社になる
//     （MIX_TIER_BASE=<ファイル> を付けて、変える前に1回（書く）・変えたあとに1回（比べる）回す）
//   ・30人分の100件づくりが、今までのグループだけのときと比べて重くならない
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mctodaymix_tier_test.mjs（ポートは 8616。MCTE_PORT で変えられる）
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8616), PG_PORT = PORT + 10000;
const BASE_FILE = process.env.MIX_TIER_BASE || "";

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
const MORI = "mori@test.local", NAITO = "naito@test.local", CHO = "cho@test.local", OSAWA = "osawa@test.local";
const USERS = [ADMIN, { email: MORI, name: "森 康晴" }, { email: NAITO, name: "内藤 頼郁亜" }, { email: CHO, name: "彩娟 趙" }, { email: OSAWA, name: "瑛太 大沢" }];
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
} catch {
  console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();

// ---------- 本物のサーバーを起動 ----------
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = console.log; console.log = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));   // 表（settings など）ができるのを待つ
console.log = quiet;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験の途中でリードが足され、件数がずれるため。dev/mcgrppush_test.mjs と同じ）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);

const jar = {};
async function raw(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  return { status: r.status, j };
}
async function call(who, method, url, body) { const r = await raw(who, method, url, body); if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.j).slice(0, 300)}`); return r.j; }
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); }
}

const { pickByMix, cleanMix, mixKeyOk, MIX_GROUPS } = await import(pathToFileURL(path.join(ROOT, "server", "mctodaymix.js")).href);
const { perf, rowsOf, SCALE } = await import(pathToFileURL(path.join(HERE, "mcperf.mjs")).href);
//   変える前のコードには「そのほか」が無い。そのときは比べる元を書くだけにする
const HAS_TIER = mixKeyOk("tother");
console.log(HAS_TIER ? "（変えたあとのコードで回しています）" : "（変える前のコードで回しています：「そのほか」の試験は飛ばします）");

// ---------- 1. 決まりだけ ----------
if (HAS_TIER) await t("グループの一覧：「そのほか（段で見る）」がリサイクルのすぐ後ろにあり、割合として保存できる。説明に段で見ると同じ数え方と書いてある", () => {
  const ks = MIX_GROUPS.map((g) => g.k), g = MIX_GROUPS.find((x) => x.k === "tother");
  assert.equal(ks.indexOf("tother"), ks.indexOf("revive") + 1);
  assert.equal(g.label, "そのほか（段で見る）"); assert.match(g.from, /段で見るの『そのほか』と同じ数え方/); assert.equal(g.ref, true);
  assert.deepEqual(cleanMix([{ g: "tother", n: 30 }, { g: "nur", n: 70 }]).items, [{ g: "tother", n: 30 }, { g: "nur", n: 70 }]);
  //   今までのグループの鍵・順は変えていない（保存してある割合がそのまま読めるように）
  assert.deepEqual(ks.filter((k) => k !== "tother"), ["pl", "hot", "warm", "cold", "nur", "revive", "heat", "heatmax", "when0", "resch", "cal", "line", "event", "ats", "intent"]);
});

// ---------- 準備 ----------
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
//   MOCHICALL の表（mc_call_leads など）を作らせる（dev/mctodaymix_test.mjs と同じ）
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "既存のトーク" }] });
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const OWN = "森 康晴", OWN2 = "内藤 賴郁亜", OWN3 = "試験 三郎", ALL = "*";
let seq = 0;
const ins = (k, owner, p, hot, ex = {}) => { seq++; return q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 ${k}商事`, companyTel1: `03-2${String(seq).padStart(3, "0")}-${String(seq * 7 % 10000).padStart(4, "0")}`, operatorName: owner, ...ex }), run, hot, owner, p]); };
const P2 = (i) => String(i).padStart(2, "0");
// 森さん：段で見るの『そのほか』80社（o01〜o80：新規・担当者未接触・ステージなし など）と、ナーチャリング75社（j01〜j75）。
//   j01〜j03 はコネクト情報獲得（本人の分は必ず入る＝pin）。アポ確率は o と j が交互になるように並べる（o01 が一番高い）
const OTHER_STG = [{ lastLeadStageName: "新規" }, { lastLeadStageName: "担当者未接触", callResult: "受付ブロック" }, {}, { lastLeadStageName: "担当者接触", callResult: "不在" }];
for (let i = 1; i <= 80; i++) await ins(`o${P2(i)}`, OWN, 0.5 - i * 0.005, (i % 3) + 1, OTHER_STG[i % 4]);
for (let i = 1; i <= 75; i++) await ins(`j${P2(i)}`, OWN, 0.4975 - i * 0.005, (i % 3) + 1,
  i <= 3 ? { lastLeadStageName: "コネクト情報獲得" } : i <= 40 ? { lastLeadStageName: "ジャッジ" } : i <= 60 ? { lastLeadStageName: "担当者接触", callResult: "担当者接触：営業フォロー" } : { lastLeadStageName: "新規", callResult: "資料送付" });
//   今日の候補に入らない会社：対象外（従業員30名）・リサイクル・アーカイブ（段で見るでは、そのほかに入らない）
for (let i = 1; i <= 5; i++) await ins(`x${P2(i)}`, OWN, 0.9, 3, { lastLeadStageName: "新規", numberOfEmployees: "30" });
for (let i = 1; i <= 3; i++) await ins(`r${P2(i)}`, OWN, 0.9, 3, { lastLeadStageName: "リサイクル" });
for (let i = 1; i <= 3; i++) await ins(`a${P2(i)}`, OWN, 0.9, 3, { lastLeadStageName: "アーカイブ" });
// 内藤さん（今までのグループだけで割合を決める人）・三郎さん（割合を決めない人）
for (let i = 1; i <= 60; i++) await ins(`n${P2(i)}`, OWN2, 0.3 - i * 0.003, (i % 3) + 1, i % 2 ? { lastLeadStageName: "ジャッジ" } : { lastLeadStageName: "新規" });
for (let i = 1; i <= 140; i++) await ins(`s${String(i).padStart(3, "0")}`, OWN3, 0.4 - i * 0.002, (i % 3) + 1, i % 3 ? { lastLeadStageName: "新規" } : { lastLeadStageName: "担当者接触", callResult: "資料送付" });

const enc = encodeURIComponent, MQ = "/api/mccall/today-mix";
const today = async (owner) => { const r = (await q(`SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, owner])).rows[0]; return { keys: new Set(r.keys), info: r.info }; };
const rebuild = (owner) => call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
const sorted = (s) => [...s].sort();
const range = (pre, a, b) => rowsOf(b - a + 1, (i) => `${pre}${P2(a + i)}`);

// ---------- 2. 変える前と後で同じ（割合を決めていない人・今までのグループだけの人） ----------
const now = {};
await t("割合を決めていない人の100件と、今までのグループだけで決めた人の100件・下見（変える前と後で比べる元を集める）", async () => {
  await rebuild(OWN); now.own0 = sorted((await today(OWN)).keys); assert.equal(now.own0.length, 100);
  await rebuild(OWN3); const s = await today(OWN3); now.three = sorted(s.keys); assert.equal(s.info.mix, null); assert.equal(now.three.length, 100);
  const j = await call(A, "PUT", MQ, { member: OWN2, items: [{ g: "nur", n: 40 }, { g: "hot", n: 30 }, { g: "cold", n: 20 }], rebuild: true });
  assert.deepEqual(j.rebuilt.map((r) => r.member), [OWN2]);
  const t2 = await today(OWN2); now.two = sorted(t2.keys);
  now.twoMix = { rows: t2.info.mix.rows.map((r) => [r.g, r.pct, r.want, r.got, r.avail, r.label]), fill: t2.info.mix.fill, fillBy: t2.info.mix.fillBy, pins: t2.info.mix.pins, short: t2.info.mix.short };
  const p = (await call(A, "POST", `${MQ}/preview`, { member: OWN, items: [{ g: "nur", n: 50 }, { g: "cold", n: 30 }] })).preview;
  now.prev = { rows: p.rows.map((r) => [r.g, r.pct, r.want, r.got, r.avail, r.label]), n: p.n, fill: p.fill, fillBy: p.fillBy, pins: p.pins, pinFree: p.pinFree };
  const g = await call(A, "GET", `${MQ}?member=${enc(OWN)}`);
  now.avail = g.groups.filter((x) => x.k !== "tother").map((x) => [x.k, x.label, x.kind, x.avail]);
  now.hold = [g.hold, g.cand];
  //   三郎さん・森さんは割合が無いので、今までの選び方の内訳も同じはず
  now.ownInfo = (({ cats, hold, pin }) => ({ cats, hold, pin }))((await today(OWN)).info);
});
if (BASE_FILE && !HAS_TIER) { writeFileSync(BASE_FILE, JSON.stringify(now, null, 1)); console.log(`比べる元を書きました：${BASE_FILE}`); }
if (BASE_FILE && HAS_TIER) await t("変える前と後で同じ：割合を決めていない人（森・三郎）・今までのグループだけの人（内藤）の100件、下見、使える件数", () => {
  assert.ok(existsSync(BASE_FILE), `比べる元がありません（${BASE_FILE}）。変える前のコードで先に回してください`);
  const b = JSON.parse(readFileSync(BASE_FILE, "utf8"));
  for (const k of ["own0", "three", "two", "twoMix", "prev", "avail", "hold", "ownInfo"]) assert.deepEqual(now[k], b[k], `${k} が変わりました`);
});

// ---------- 3. 「そのほか」を選ぶ ----------
if (HAS_TIER) {
  //   段で見るの『そのほか』の表（リスト管理 → 段で見る → そのほか）の会社
  const tierRows = async (tier) => new Set((await call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/rows?uni=1&tier=${tier}&limit=5000`)).rows.filter((r) => r.__l === LK).map((r) => r.__k));
  let OTH, NUR;
  await t("段で見るの表：森さんの o01〜o80 だけが『そのほか』、j01〜j75（コネクト情報も）が『ナーチャリング』。対象外・リサイクル・アーカイブはどちらでもない", async () => {
    OTH = await tierRows("other"); NUR = await tierRows("nurture");
    const mine = (s, pre) => [...s].filter((k) => k.startsWith(pre)).sort();
    assert.deepEqual(mine(OTH, "o"), range("o", 1, 80)); assert.deepEqual(mine(OTH, "j"), []); assert.deepEqual([...OTH].filter((k) => /^[xra]/.test(k)), []);
    assert.deepEqual(mine(NUR, "j"), range("j", 1, 75)); assert.deepEqual(mine(NUR, "o"), []);
  });
  await t("窓：「そのほか（段で見る）」が今までのグループと同じ一覧に出て、使える件数＝段で見るの『そのほか』の森さんの会社の数（80）", async () => {
    const g = await call(A, "GET", `${MQ}?member=${enc(OWN)}`), ks = g.groups.map((x) => x.k), x = g.groups.find((y) => y.k === "tother");
    assert.equal(ks.indexOf("tother"), ks.indexOf("revive") + 1);
    assert.equal(x.label, "そのほか（段で見る）"); assert.equal(x.kind, "ref"); assert.equal(x.avail, 80); assert.match(x.from, /段で見るの『そのほか』と同じ数え方/);
    assert.equal(g.groups.find((y) => y.k === "nur").avail, 75, "ナーチャリングは今までどおり（コネクト情報も含む）");
    assert.deepEqual(g.err, []);
    const d = await call(A, "GET", MQ); assert.ok(d.groups.find((y) => y.k === "tother"), "全員の既定の画面にも出る");
  });
  await t("「そのほか」30％・ナーチャリング70％：段で見るの『そのほか』の会社がちょうど30件（アポ確率の高い o01〜o30）、残り70件はナーチャリング", async () => {
    const j = await call(A, "PUT", MQ, { member: OWN, items: [{ g: "tother", n: 30 }, { g: "nur", n: 70 }], rebuild: true });
    assert.equal(j.sum, 100);
    const { keys, info } = await today(OWN), ks = [...keys];
    assert.equal(keys.size, 100);
    assert.deepEqual(info.mix.rows.map((r) => [r.g, r.pct, r.want, r.got, r.avail, r.label]), [["tother", 30, 30, 30, 80, "そのほか（段で見る）"], ["nur", 70, 70, 70, 75, "ナーチャリング"]]);
    assert.equal(info.mix.fill, 0); assert.equal(info.mix.pins, 3); assert.equal(info.mix.pinFree, 0); assert.deepEqual(info.mix.err, []);
    const inOth = ks.filter((k) => OTH.has(k)).sort();
    assert.deepEqual(inOth, range("o", 1, 30), "段で見るの『そのほか』の会社は o01〜o30 の30件だけ");
    assert.deepEqual(ks.filter((k) => !OTH.has(k)).sort(), range("j", 1, 70), "ほかの70件はナーチャリング（コネクト情報の3件を含む）");
    assert.ok(ks.every((k) => OTH.has(k) || NUR.has(k)));
  });
  await t("「そのほか」30％だけ：そのほかの行で30件（o01〜o30）を取り、足りない70％はほかの会社からアポ確率の順で埋める", async () => {
    const p = (await call(A, "POST", `${MQ}/preview`, { member: OWN, items: [{ g: "tother", n: 30 }] })).preview;
    assert.deepEqual(p.rows.map((r) => [r.g, r.want, r.got, r.avail]), [["tother", 30, 30, 80]]); assert.equal(p.n, 100); assert.equal(p.pinFree, 3); assert.equal(p.fill, 67);
    await call(A, "PUT", MQ, { member: OWN, items: [{ g: "tother", n: 30 }], rebuild: true });
    const { keys, info } = await today(OWN);
    assert.equal(keys.size, 100); assert.equal(info.mix.rows[0].got, 30); assert.ok(range("o", 1, 30).every((k) => keys.has(k)));
    assert.ok([...keys].filter((k) => OTH.has(k)).length >= 30, "埋めた分にも、そのほかの会社が入ることはある（約30件以上）");
  });
  await t("割合を外すと、森さんの100件は割合を決める前と同じ会社に戻る。内藤さん（今までのグループ）・三郎さん（割合なし）も変わらない", async () => {
    await call(A, "POST", `${MQ}/clear`, { member: OWN, rebuild: true });
    assert.deepEqual(sorted((await today(OWN)).keys), now.own0); assert.equal((await today(OWN)).info.mix, null);
    await rebuild(OWN2); assert.deepEqual(sorted((await today(OWN2)).keys), now.two);
    await rebuild(OWN3); assert.deepEqual(sorted((await today(OWN3)).keys), now.three);
  });
}

// ---------- 4. 重さ（30人分の100件づくり） ----------
//   決まりだけ（DB を使わない）：30人 × 手持ち300件で、割合どおりに選ぶのにサーバーを何 ms 止めるか（1回 50ms まで）
await t(`重さ：割合どおりに選ぶ（決まりだけ）${SCALE.users}人 × 手持ち300件（そのほか・ナーチャリング・ホット）`, async () => {
  const people = rowsOf(SCALE.users, (u) => {
    const items = rowsOf(300, (i) => ({ id: `${u}-${i}`, p: ((i * 37) % 300) / 1000, h: (i % 3) + 1, pin: i < 3 }));
    const tags = new Map([["tother", new Set(items.filter((x, i) => i % 2).map((x) => x.id))], ["nur", new Set(items.filter((x, i) => !(i % 2)).map((x) => x.id))], ["hot", new Set(items.filter((x) => x.h >= 3).map((x) => x.id))]]);
    return { items, tags };
  });
  const ord = (a, b) => b.p - a.p;
  const out = await perf(`割合どおりに選ぶ ${SCALE.users}人 × 300件`, () => people.map((x) => pickByMix({ items: x.items, rows: [{ g: "tother", n: 30 }, { g: "nur", n: 40 }, { g: "hot", n: 30 }], tags: x.tags, ord, total: 100 }).n), { ms: 300, block: 50 });
  assert.ok(out.every((v) => v === 100));
});
//   DB をふくむ：30人が手持ち300件ずつ（9,000社）。今日の分の作り直しを30人分、今までのグループだけのときと、「そのほか」を入れたときで比べる。
//   試験の DB（PGlite）は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では止まらない）。止まった時間は広げ、全体の時間で判定する（ほかの試験と同じ扱い）
await t(`重さ：${SCALE.users}人分の100件づくり（手持ち300件ずつ・9,000社）`, async () => {
  const names = rowsOf(SCALE.users, (i) => `負荷 ${P2(i + 1)}`);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p)
    SELECT $1, 'w' || u || '_' || i, jsonb_build_object('companyName', '負荷社' || u || '_' || i, 'companyTel1', '06-' || lpad(u::text, 4, '0') || '-' || lpad(i::text, 4, '0'), 'operatorName', '負荷 ' || lpad(u::text, 2, '0'),
      'lastLeadStageName', CASE WHEN i % 3 = 0 THEN 'ジャッジ' WHEN i % 3 = 1 THEN '新規' ELSE '担当者未接触' END),
      $2, (i % 3) + 1, '負荷 ' || lpad(u::text, 2, '0'), ((i * 37) % 300)::numeric / 1000
    FROM generate_series(1, $3::int) AS u, generate_series(1, 300) AS i`, [LK, run, SCALE.users]);
  const build = async () => { for (const nm of names) await rebuild(nm); };
  const timeOf = async (label, items) => {
    await call(A, "PUT", MQ, { member: ALL, items });
    await build();   // 1回目は手持ちの整理が入るので、2回目を測る
    const t0 = performance.now();
    await perf(label, build, { ms: 60000, block: 60000, runs: 1 });
    return performance.now() - t0;
  };
  const b0 = await timeOf(`（比べる元）${SCALE.users}人分の作り直し：今までのグループだけ（ナーチャリング40・ホット30・コールド30）`, [{ g: "nur", n: 40 }, { g: "hot", n: 30 }, { g: "cold", n: 30 }]);
  if (!HAS_TIER) return;
  const b1 = await timeOf(`${SCALE.users}人分の作り直し：そのほか30・ナーチャリング40・ホット30`, [{ g: "tother", n: 30 }, { g: "nur", n: 40 }, { g: "hot", n: 30 }]);
  const w = await today(names[0]);
  assert.deepEqual(w.info.mix.rows.map((r) => [r.g, r.got]), [["tother", 30], ["nur", 40], ["hot", 30]]);
  console.log(`    1人あたり：今まで ${(b0 / SCALE.users).toFixed(0)}ms → そのほかあり ${(b1 / SCALE.users).toFixed(0)}ms`);
  assert.ok(b1 <= b0 * 1.3 + 1000, `「そのほか」を入れると重くなりすぎ（今まで ${b0.toFixed(0)}ms → ${b1.toFixed(0)}ms）`);
  //   段の印を付けるところだけ（下見＝今日の分は作らない）：手持ち300件
  await perf("下見：そのほかの印を付けて数える（手持ち300件）", () => call(A, "POST", `${MQ}/preview`, { member: names[0], items: [{ g: "tother", n: 30 }] }), { ms: 1000, block: 1000 });
  await call(A, "POST", `${MQ}/clear`, { member: ALL });
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
