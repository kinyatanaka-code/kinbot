// 毎朝の補充を人の間で公平に配るかを、本物のサーバーと DB（PGlite）で確かめる（2026-12-10 福井さん「リストの均等化と接続率、アポ率の最大化」）
//   確かめること：配れる会社を全部、人の間で同じ件数・同じ質で交互に配る（300件の上限なし）／断られた会社は配らない／日中の作り直しで残りを1人で取らない／
//     翌朝、手を付けていない会社を戻して配り直す（かけた・ナーチャリング・アポは残す）／かけるリストへの追加に上限なし／上限・選び方の API はやめた／重さ
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcfair_db_test.mjs



import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCFAIR_PORT || 8433), PG_PORT = PORT + 10000;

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
// 餌取チーム＝森・内藤・趙／斎藤チーム＝大沢（名簿の既定のチーム）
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
  console.error(`PGlite が見つかりません（${pgDir}）。先に  cd dev/demo && npm install  を実行するか、MCCALL_TEST_PGLITE で場所を教えてください。`);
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
await new Promise((r) => setTimeout(r, 3000));
console.log = quiet;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);
const { WHY_HUMAN } = await import(pathToFileURL(path.join(ROOT, "server", "mccadence.js")).href);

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

// ---------- 準備 ----------
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
//   MOCHICALL の表（mc_call_leads など）は、最初のリストを作るときにできる
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "GET", "/api/mochica/bales/lists");
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const P3 = ["森 康晴", "内藤 賴郁亜", "趙 彩娟"];
//   補充はインターン生の名簿の人だけに配る（2026-12-10）。試験で使う人を「配ってよい人」として渡す（重さの5人は名簿に無い名前）
const dbm = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
const PEOPLE = [...P3, "山田 一郎", "佐藤 二郎", "鈴木 三郎", "高橋 四郎", "田中 五郎"];
dbm.setFairPeople(async () => PEOPLE);
// 未割り振り（所有者も担当も空）の会社 POOL 件。アポ確率は番号の小さい順に高い
const POOL = Number(process.env.MCFAIR_POOL || 1800);
const K = (i) => `u${String(i).padStart(4, "0")}`;
const P = (i) => 0.06 - i * 0.00003;
//   受付で断られた見本の日：「最近かけた」（RECENT_DAYS）より前で、断られた会社を出さない日数（OUT_DAYS）の内。日数は決まりの側から読む（20日前と決め打ちで、12/22 に日数を変えたとき落ちたため）
const CB = await import(pathToFileURL(path.join(ROOT, "server", "mccallable.js")).href), AGO_D = CB.RECENT_DAYS + 5; assert.ok(AGO_D < CB.OUT_DAYS, "見本の日を決められない（決まりの日数が変わった）");
const AGO20 = new Date(Date.now() - AGO_D * 86400e3).toISOString();
const insRows = async (lk, from, to, { owner = "", assign = null, extra = {}, key = K, pf = P, tel = (i) => `03-${String(2000 + (i % 7000)).padStart(4, "0")}-${String(i).padStart(4, "0").slice(-4)}` } = {}) => {
  for (let s = from; s <= to; s += 300) {
    const ks = [], ds = [], ps = [];
    for (let i = s; i < s + 300 && i <= to; i++) { ks.push(key(i)); ds.push(JSON.stringify({ companyName: `株式会社 ${key(i)}商事`, companyTel1: tel(i), operatorName: owner, ...extra })); ps.push(pf(i)); }
    await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p, assign_name) SELECT $1, k, d::jsonb, $2, 1, p, $6 FROM unnest($3::text[], $4::text[], $5::real[]) AS t(k, d, p)`,
      [lk, (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [lk])).rows[0].run_at, ks, ds, ps, assign]);
  }
};
await insRows(LK, 1, POOL);
// 受付で断られて間もない会社（アポ確率はいちばん高い）：配らない
await insRows(LK, 1, 30, { key: (i) => `g${String(i).padStart(3, "0")}`, extra: { callResult: "受付ブロック：窓口", lastCalledAt: AGO20 }, pf: () => 0.09 });
// 森さんはすでに自分の会社（BALES の所有者）を400件持っている：前は300件を超えているので補充されなかった
//   電話番号は配る会社（u…）と重ならないようにする（同じ番号の会社は1日1社だけにした 2026-12-14 の決まりで、森さんの今日の分と重なって数が変わらないように）
await insRows(LK, 1, 400, { key: (i) => `m${String(i).padStart(4, "0")}`, owner: P3[0], assign: P3[0], pf: () => 0.001, tel: (i) => `06-${String(5000 + i).padStart(4, "0")}-${String(i).padStart(4, "0")}` });
// 3人とも昨日は今日の分を作っていた（＝ふだん動いている人）
const yday = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const tday = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, info JSONB, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, owner_key, day))`);   // サーバーは最初に今日の分を作るときに表を作るので、先に同じ形で作っておく
for (const m of P3) await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}')`, [LK, `operatorName|${m}`, yday]);
const enc = encodeURIComponent;
const rebuild = (owner, lk = LK) => call(A, "GET", `/api/mochica/bales/lists/${enc(lk)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
//   自動で配った会社（補充）だけを数える
const dealt = async (m, lk = LK) => (await q(`SELECT r.row_key AS k, r.apo_p AS p FROM mochica_bales_rows r JOIN mochica_bales_hold h ON h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = r.assign_name AND h.src LIKE 'auto:%'
  WHERE r.list_key = $1 AND r.assign_name = $2`, [lk, m])).rows;
const stat = (rows) => ({ n: rows.length, p: rows.reduce((t, x) => t + Number(x.p), 0) });
const gap = (v) => Math.max(...v) / Math.min(...v);
//   未割り振りのカード（2026-12-11 福井さん「未割り振りの見込みアポが、配っているメンバーより大きいのはなぜ」→ メンバーと同じ決まりで数える）
const blank = (lk = LK) => call(A, "GET", `/api/mochica/bales/lists/${enc(lk)}/today?col=operatorName&blank=1`);
await t("未割り振りのカード（朝の前）：配れる会社を全部数えた平均（受付で断られた会社・所有者のいる会社は入れない・上位150件で切らない）・数えるだけで配らない", async () => {
  const j = await blank();
  assert.equal(j.free, true);
  assert.equal(j.n, POOL, JSON.stringify(j.free_out));
  let s = 0; for (let i = 1; i <= POOL; i++) s += P(i);
  assert.ok(Math.abs(j.exp - s / POOL) < 1e-6, `平均 ${j.exp} ≠ ${s / POOL}（前は上位150件と受付で断られた会社の平均で高く出ていた）`);
  assert.ok(j.free_out.out >= 30, `受付で断られた30件を外す ${JSON.stringify(j.free_out)}`);
  const n = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'u%' AND COALESCE(assign_name,'') <> ''`, [LK])).rows[0].count;
  assert.equal(n, 0, "数えるだけで配らない");
});

const got = {};
await t("朝：3人が順に開くと、1人目は3人おき・2人目は2人おき・3人目は残りから取る", async () => {
  for (const m of P3) { const j = await rebuild(m); got[m] = j; }
  assert.equal(got[P3[0]].fair_n, 3); assert.equal(got[P3[1]].fair_n, 2); assert.equal(got[P3[2]].fair_n, 1);
});
await t("上限なし：配れる会社を全部、3人で同じ件数ずつ分ける（300件で止まらない・森さんの手持ち400件があっても同じ件数）", async () => {
  const s = []; for (const m of P3) s.push(stat(await dealt(m)));
  console.log(`    ${P3.map((m, i) => `${m} ${s[i].n}件・見込み ${s[i].p.toFixed(2)}`).join("／")}`);
  for (const x of s) assert.equal(x.n, POOL / 3);
  assert.ok(gap(s.map((x) => x.p)) < 1.01, `見込みアポの差が1%未満（${gap(s.map((x) => x.p)).toFixed(3)}倍）`);
  const left = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'u%' AND COALESCE(assign_name,'') = ''`, [LK])).rows[0].count;
  assert.equal(left, 0, "配れる会社は残らない");
});
await t("未割り振りのカード（朝のあと）：15分たつまでは前の数・たつと数え直して0件（配れる会社はもう配った）", async () => {
  assert.equal((await blank()).n, POOL, "15分たっていないので前の数のまま");
  await q(`UPDATE mochica_bales_today SET made_at = now() - interval '20 minutes' WHERE list_key=$1 AND owner_key='operatorName|' AND day=$2`, [LK, tday]);
  const j = await blank();
  assert.equal(j.n, 0, JSON.stringify(j.free_out)); assert.equal(j.exp, 0);
});
await t("受付で断られて間もない会社は、アポ確率が高くても配らない", async () => {
  const n = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND COALESCE(assign_name,'') <> ''`, [LK])).rows[0].count;
  assert.equal(n, 0);
});
await t("交互に配っている（1人目は1・4・7…番目、2人目は2・5・8…番目）", async () => {
  const sets = []; for (const m of P3) sets.push(new Set((await dealt(m)).map((x) => x.k)));
  for (let i = 1; i <= 30; i++) { const who = sets.findIndex((s) => s.has(K(i))); assert.equal(who, (i - 1) % 3, `${K(i)} は ${P3[(i - 1) % 3]} に`); }
});
await t("今日の分＝かけるリスト：300件で切らず全部（内藤さん600件）・アポ確率の高い順・選び方の名残（mode）なし", async () => {
  const r = (await q(`SELECT info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day = $3`, [LK, `operatorName|${P3[1]}`, tday])).rows[0].info;
  assert.equal(r.mode, undefined); assert.equal(r.mode_label, undefined); assert.equal(r.hold_target, undefined);
  assert.equal(r.n, POOL / 3);
  const ord = r.order.map((s) => s.split("|").pop());
  assert.deepEqual(ord.slice(0, 5), [K(2), K(5), K(8), K(11), K(14)]);
});
await t("日中に作り直しても、手持ちが十分ある人は新しく来た会社を取らない（まだ開いていない人の取り分を持っていかない）", async () => {
  await insRows(LK, 5001, 5300, { pf: () => 0.01 });   // 日中に新しく来た300件
  const j = await rebuild(P3[0]);
  assert.equal(j.fair_n, 3, "今日もう作った人の作り直しは、ふだん動いている人数おき");
  assert.equal(j.refilled, 0, "手持ちが十分なので補充しない");
  const n = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key >= 'u5001' AND row_key <= 'u5300' AND COALESCE(assign_name,'') = ''`, [LK])).rows[0].count;
  assert.equal(n, 300, "新しく来た300件は翌朝に配る（残っている）");
});
await t("昼間（もうだれかが今日の分を作ったあと）は、その日初めての作り直しでも戻さない（かけている途中のリストから会社を消さない）", async () => {
  //   本番に出した日の昼間と同じ形：配った印は前の日のもの・その日の戻しはまだ・でも今日の分はもう作ってある
  await q(`UPDATE mochica_bales_hold SET src = 'auto:' || $1 WHERE src LIKE 'auto:%'`, [yday]);
  await q(`UPDATE settings SET data = data - 'mcFairRecallDay' WHERE id = 1`);
  const before = []; for (const m of P3) before.push((await dealt(m)).length);
  await rebuild(P3[1]);
  const after = []; for (const m of P3) after.push((await dealt(m)).length);
  assert.deepEqual(after, before, "昼間に戻してしまった");
});
await t("翌朝：まだ手を付けていない会社は戻して配り直す。かけた・ナーチャリング・アポの会社は持ち主に残る", async () => {
  //   1日すすめる：今日作った分と配った印を昨日のことにする
  await q(`DELETE FROM mochica_bales_today WHERE list_key = $1 AND day = $2`, [LK, yday]);
  await q(`UPDATE mochica_bales_today SET day = $2 WHERE list_key = $1 AND day = $3`, [LK, yday, tday]);
  await q(`UPDATE mochica_bales_hold SET src = 'auto:' || $1, added_at = now() - interval '1 day' WHERE src LIKE 'auto:%'`, [yday]);
  await q(`UPDATE settings SET data = data - 'mcFairRecallDay' WHERE id = 1`);
  await q(`UPDATE settings SET data = data || $1 WHERE id = 1`, [JSON.stringify({ mcFairRecallDay: yday })]);
  //   内藤さんの上位5社は昨日かけた・1社は営業フォロー（ナーチャリング）・1社はアポ
  const mine = (await dealt(P3[1])).map((x) => x.k).sort();
  const called = mine.slice(0, 5), nur = mine[5], apo = mine[6];
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastCalledAt', to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00') WHERE list_key = $1 AND row_key = ANY($2::text[])`, [LK, called]);
  await q(`UPDATE mochica_bales_rows SET data = data || '{"callResult":"営業フォロー"}' WHERE list_key = $1 AND row_key = $2`, [LK, nur]);
  await q(`UPDATE mochica_bales_rows SET data = data || '{"callResult":"アポ獲得"}' WHERE list_key = $1 AND row_key = $2`, [LK, apo]);
  const before = (await q(`SELECT count(*) FROM mochica_bales_hold WHERE src LIKE 'auto:%'`)).rows[0].count;
  //   朝いちばん（趙さんが最初に開く）に戻して、3人が順に作る
  const order = [P3[2], P3[0], P3[1]];
  for (const m of order) got[m] = await rebuild(m);
  for (const k of [...called, nur, apo]) {
    const a = (await q(`SELECT assign_name FROM mochica_bales_rows WHERE list_key = $1 AND row_key = $2`, [LK, k])).rows[0].assign_name;
    assert.equal(a, P3[1], `${k} は内藤さんに残る`);
  }
  assert.equal(got[order[0]].fair_n, 3);
  const keep = new Set([...called, nur, apo]);
  const s = []; for (const m of P3) s.push(stat((await dealt(m)).filter((x) => !keep.has(x.k))));   // 内藤さんに残した7件は除いて比べる
  console.log(`    配った印 前の日 ${before}件 → 配り直し後 ${P3.map((m, i) => `${m} ${s[i].n}件・見込み ${s[i].p.toFixed(2)}`).join("／")}`);
  const nn = s.map((x) => x.n); assert.ok(Math.max(...nn) - Math.min(...nn) <= 1, `件数の差が1件以内（${nn.join("・")}）`);
  assert.ok(gap(s.map((x) => x.p)) < 1.02, `見込みアポの差が2%未満（${gap(s.map((x) => x.p)).toFixed(3)}倍）`);
});
await t("同じ日にもう一度作り直しても、配り直し（戻す）は2回動かない", async () => {
  const a0 = (await dealt(P3[0])).length;
  await rebuild(P3[0]);
  assert.equal((await dealt(P3[0])).length, a0);
});
await t("名簿にない名前（所有者の別の書き方など）で今日の分を作っても、その名前には配らない", async () => {
  await insRows(LK, 7001, 7300, { pf: () => 0.02 });
  const j = await rebuild("森康晴");   // 森さんの別の書き方（空白なし）も、名簿の名前と一字一句同じでなければ配らない
  assert.equal(j.refilled, 0, "別の書き方に配った");
  const j2 = await rebuild("所有者 だけ");   // 名簿にない名前
  assert.equal(j2.refilled, 0, JSON.stringify(j2).slice(0, 200));
  const n = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name = $2`, [LK, "所有者 だけ"])).rows[0].count;
  assert.equal(n, 0, "名簿にない名前に配った");
});
await t("12/10 の後始末：名簿にない名前へ配った会社を戻し、その名前の今日の分を消す（1回だけ）", async () => {
  const tday0 = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  if (tday0 !== "2026-12-10") { console.log("    （12/10 のときだけ確かめる）"); return; }
  //   読み取りで作られた形：名簿にない名前「足立」に配った印と担当、今日の分
  const ks = []; for (let i = 7101; i <= 7110; i++) ks.push(K(i));
  await q(`UPDATE mochica_bales_rows SET assign_name = '足立' WHERE list_key = $1 AND row_key = ANY($2::text[])`, [LK, ks]);
  await q(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) SELECT $1, k, '足立', 'auto:2026-12-10' FROM unnest($2::text[]) AS k ON CONFLICT (list_key, row_key) DO UPDATE SET member = EXCLUDED.member, src = EXCLUDED.src, added_at = now()`, [LK, ks]);
  await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1, 'operatorName|足立', '2026-12-10', '[]', '{}') ON CONFLICT DO NOTHING`, [LK]);
  await q(`UPDATE settings SET data = data - 'mcFairRepair1210b' WHERE id = 1`);
  const r = await dbm.mcFairRepair1210();
  assert.ok(r.back >= 10, JSON.stringify(r));
  const n = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key = $1 AND assign_name = '足立'`, [LK])).rows[0].count;
  assert.equal(n, 0);
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_today WHERE owner_key = 'operatorName|足立'`)).rows[0].count, 0);
  const m = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key = $1 AND assign_name = $2`, [LK, P3[0]])).rows[0].count;
  assert.ok(m > 0, "名簿の人の配りは戻さない");
  assert.equal((await dbm.mcFairRepair1210()).skipped, "済み", "2回目は動かない");
});
await t("かけるリストに追加：手持ちが多くても断らない（上限なし）", async () => {
  const items = []; for (let i = 6001; i <= 6050; i++) items.push({ l: LK, k: K(i) });
  await insRows(LK, 6001, 6050, { pf: () => 0.01 });
  const r = await call(A, "POST", "/api/mochica/bales/handoff", { member: P3[0], email: MORI, items });
  assert.equal(r.n, 50); assert.ok(!r.over); assert.equal(r.cap, undefined);
});
await t("300件にそろえる API はやめた（410）・選び方の API もやめた", async () => {
  assert.equal((await raw(A, "POST", "/api/mccall/hold-cap", {})).status, 410);
  assert.equal((await call(A, "GET", "/api/mccall/hold-cap")).off, true);
  assert.equal((await raw(A, "POST", "/api/mccall/today-mode", { member: P3[0], mode: "full" })).status, 410);
  const p = await call(A, "GET", "/api/mccall/alloc-prio"); assert.equal(p.modes, undefined); assert.equal(p.hold, undefined); assert.ok(p.handover);
});
await t("同じ電話番号の会社は、同じ日の今日の分に1社だけ（自分の分の中・ほかの人の今日の分と。約束〈コネクト情報〉は残す。2026-12-14 オーナー決定）", async () => {
  const LK3 = "bales:電話の重なり";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'電話の重なり','done',$2,now())`, [LK3, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
  const run3 = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK3])).rows[0].run_at;
  //   [行, 会社名, 電話, 持ち主, アポ確率, ほか]
  const R3 = [["a1", "株式会社一高", "03-7777-0001", P3[0], 0.05], ["a2", "横田石油株式会社", "03-7777-0001", P3[0], 0.08],   // 森さんの分の中で重なる→上の横田石油だけ
    ["a3", "甲商事", "03-7777-0002", P3[0], 0.04], ["b1", "乙運送", "03-7777-0002", P3[1], 0.09],                         // 森さんが先に作る→内藤さんの乙運送は入れない
    ["a4", "丁工業", "03-7777-0003", P3[0], 0.01, { lastLeadStageName: "コネクト情報獲得" }], ["b3", "戊建設", "03-7777-0003", P3[1], 0.09],   // 森さんのコネクト情報（約束）が番号を押さえる
    ["b2", "丙製作所", "03-7777-0004", P3[1], 0.03]];
  for (const [k, co, tel, m, p, ex] of R3) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p, assign_name) VALUES ($1,$2,$3::jsonb,$4,1,$5,$6)`,
    [LK3, k, JSON.stringify({ companyName: co, companyTel1: tel, operatorName: m, ...(ex || {}) }), run3, p, m]);
  const ordOf = async (m) => { const r = (await q(`SELECT info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK3, `operatorName|${m}`, tday])).rows[0]; return r ? r.info : null; };
  await rebuild(P3[0], LK3); await rebuild(P3[1], LK3);
  const mori = await ordOf(P3[0]), naito = await ordOf(P3[1]);
  const ks = (info) => info.order.filter((s) => s.startsWith(LK3 + "|")).map((s) => s.split("|").pop()).sort();   // ほかのリストの手持ち（bales:試験）も今日の分に入るので、このリストの分だけ見る
  const why = (i) => JSON.stringify({ order: i.order.filter((s) => s.startsWith(LK3)), tel_dup: i.tel_dup, out: i.today_out, wait: i.today_wait, hold: i.hold, usable: i.usable, pin: i.pin, mql: i.mql, emp: i.emp_out });
  assert.deepEqual(ks(mori), ["a2", "a3", "a4"], why(mori));
  assert.deepEqual(ks(naito), ["b2"], why(naito));
  assert.deepEqual(mori.tel_dup, { self: 1, other: 0 }); assert.deepEqual(naito.tel_dup, { self: 0, other: 2 });
  //   森さんがもう一度作り直しても変わらない（内藤さんの分に同じ番号は無いので）。外した会社の担当は変えない
  await rebuild(P3[0], LK3); assert.deepEqual(ks(await ordOf(P3[0])), ["a2", "a3", "a4"]);
  const an = (await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key IN ('a1','b1','b3')`, [LK3])).rows;
  assert.ok(an.every((x) => x.assign_name === (x.row_key === "a1" ? P3[0] : P3[1])), JSON.stringify(an));
  //   今日もうかけた会社の番号は押さえる：横田石油（a2）を今日かけて「終わり」（アポ獲得）にして作り直しても、同じ番号の一高（a1）は入らない
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastCalledAt', to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00', 'callResult', '担当者接触：アポ獲得') WHERE list_key=$1 AND row_key='a2'`, [LK3]);
  await rebuild(P3[0], LK3);
  assert.ok(!ks(await ordOf(P3[0])).includes("a1"), JSON.stringify((await ordOf(P3[0])).order.filter((s) => s.startsWith(LK3))));
});
await t("担当を外して未割り振りに戻した会社は、BALES の元の所有者が残っていても配る・作り直しで取り上げない。外していない人の会社は配らない（2026-12-22 福井さん）", async () => {
  const LK4 = "bales:外した会社";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'外した会社','done',$2,now())`, [LK4, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
  for (const m of P3) await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}')`, [LK4, `operatorName|${m}`, yday]);
  const tel = (h) => (i) => `03-${h}-${String(i).padStart(4, "0")}`;
  await insRows(LK4, 1, 30, { key: (i) => `rel${String(i).padStart(3, "0")}`, owner: "大沢 瑛太", assign: dbm.BALES_NONE, pf: () => 0.05, tel: tel("8801") });
  await q(`UPDATE mochica_bales_rows SET assign_prev = '{"n":"","why":"clear","m":"大沢 瑛太"}' WHERE list_key=$1 AND row_key LIKE 'rel%'`, [LK4]);
  await insRows(LK4, 1, 12, { key: (i) => `own${String(i).padStart(3, "0")}`, owner: "本田 花子", pf: () => 0.09, tel: tel("8802") });   // 担当を外していない人の会社
  const cnt = async (like) => (await q(`SELECT COALESCE(assign_name,'') AS a, count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE $2 GROUP BY 1 ORDER BY 1`, [LK4, like])).rows;
  assert.equal((await blank(LK4)).n, 30, "未割り振りの見込みに、外した会社が入っていない");
  for (const m of P3) await rebuild(m, LK4);
  const a = await cnt("rel%");
  assert.deepEqual(a.map((x) => x.n), [10, 10, 10], JSON.stringify(a)); assert.ok(a.every((x) => P3.includes(x.a)), JSON.stringify(a));
  assert.deepEqual(await cnt("own%"), [{ a: "", n: 12 }], "外していない人の会社を配ってしまった");
  //   もう一度作り直しても、配った会社はその人のまま（元の所有者の会社として取り上げない）
  for (const m of P3) await rebuild(m, LK4);
  assert.deepEqual(await cnt("rel%"), a, "作り直したら担当が変わった");
});
await t(`重さ：配れる会社 ${SCALE.leads.toLocaleString()}件を5人で分ける朝（1人ずつ順に作る）`, async () => {
  const LK2 = "bales:重さ";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'重さ','done',$2,now())`, [LK2, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
  await insRows(LK2, 1, SCALE.leads, { key: (i) => `w${String(i).padStart(5, "0")}`, pf: (i) => 0.05 * Math.exp(-i / 5000) });
  const P5 = PEOPLE.slice(3);   // 姓が同じだと同じ人の別の書き方とみなされるので、別の姓にする
  for (const m of P5) await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}')`, [LK2, `operatorName|${m}`, yday]);
  //   未割り振りのカード：配る前の3万件を数える（1回目は全部判定・2回目は覚えた分を読むだけ）
  const b0 = Date.now(), jb = await blank(LK2), bms = Date.now() - b0, b1 = Date.now(); await blank(LK2); const bms2 = Date.now() - b1;
  console.log(`    未割り振りのカード：配れる会社 ${jb.n.toLocaleString()}件を数える ${(bms / 1000).toFixed(1)}秒・2回目 ${(bms2 / 1000).toFixed(1)}秒`);
  assert.equal(jb.n, SCALE.leads);
  assert.ok(bms < 60000 && bms2 < 15000, "PGlite でも1回目60秒・2回目15秒以内");
  const ms = [];
  for (const m of P5) { const t0 = Date.now(); const j = await rebuild(m, LK2); ms.push(Date.now() - t0); assert.ok(j.refilled > 0); }
  const n = []; for (const m of P5) n.push((await dealt(m, LK2)).length);
  console.log(`    作る時間 ${ms.map((x) => `${(x / 1000).toFixed(1)}秒`).join("・")}（1人目は候補ぜんぶの判定をする）／配った件数 ${n.join("・")}`);
  assert.ok(Math.max(...n) - Math.min(...n) <= 1, "同じ件数ずつ");
  assert.ok(ms[0] < 60000 && Math.max(...ms.slice(1)) < 30000, "PGlite でも1人目60秒・2人目から30秒以内（判定は1日覚えるので2人目からは軽い）");
});

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
