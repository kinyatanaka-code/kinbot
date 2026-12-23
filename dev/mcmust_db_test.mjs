// 必須の証拠（新卒媒体の掲載・従業員100名以上・直近30日のお断り。server/mcmust.js）を、本物のサーバーと DB（PGlite）で確かめる（2026-12-11 福井さん
//   「かけるリストを、リストの均等化と接続率・アポ率の最大化を、新卒媒体掲載・従業員数100名以上・直近1か月でコールで断られた企業を除くを、エビデンス込みで必須項目として配って」）
//   確かめること：証拠がそろう会社だけを3人に同じ件数ずつ配る／証拠が無い手持ちは今日の分に入れない／条件に合わない持ちを抜く（下見・確定・戻す）／
//     証拠の一覧（JSON・CSV）／条件を切れば前と同じに配る
//   使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mcmust_db_test.mjs（ポートは 8463。MCMUST_PORT で変えられる）



import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCMUST_PORT || 8463), PG_PORT = PORT + 10000;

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

// ---------- 会社を入れる ----------
const RUN = (await q("SELECT run_at FROM mochica_bales_lists WHERE list_key=$1", [LK])).rows[0].run_at;
const G = { st: "有", media: [{ id: "mynavi", name: "マイナビ2027", url: "https://job.mynavi.jp/27/pc/search/corp000/outline.html" }] };
let tel = 1000;
async function co(key, { emp = "", grad = false, owner = "", ap = 0.02, rej = false, nur = false } = {}) {
  tel++;
  const d = { companyName: `株式会社 ${key}商事`, companyTel1: `03-5555-${String(tel).slice(-4)}`, operatorName: owner, ...(emp ? { numberOfEmployees: emp } : {}), ...(nur ? { lastLeadStageName: "ジャッジ" } : {}) };
  await q("INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p, assign_name) VALUES ($1,$2,$3,$4,1,$5,$6)", [LK, key, JSON.stringify(d), RUN, ap, owner || null]);
  if (grad || rej) {
    const id = (await q("INSERT INTO mc_call_leads (src, src_key, company, phone, newgrad) VALUES ('bales', $1, $2, $3, $4) RETURNING id", [`${LK}|${key}`, d.companyName, d.companyTel1, grad ? JSON.stringify(G) : null])).rows[0].id;
    if (rej) await q("INSERT INTO mc_call_logs (lead_id, caller, outcome, created_at) VALUES ($1, 'iwanami@test.local', 'reject', now() - interval '5 days')", [id]);
  }
}
const pad = (i) => String(i).padStart(3, "0");
for (let i = 1; i <= 30; i++) await co(`e${pad(i)}`, { emp: "200", grad: true, ap: 0.05 - i * 0.0005 });   // 証拠がそろう：配る
for (let i = 1; i <= 30; i++) await co(`n${pad(i)}`, { emp: "200", ap: 0.09 });                           // 新卒媒体の証拠が無い（アポ確率は高い）：配らない
for (let i = 1; i <= 10; i++) await co(`s${pad(i)}`, { grad: true, ap: 0.09 });                           // 従業員数の証拠が無い：配らない
for (let i = 1; i <= 5; i++) await co(`w${pad(i)}`, { emp: "80", grad: true, ap: 0.09 });                 // 従業員99名以下：配らない
for (let i = 1; i <= 5; i++) await co(`r${pad(i)}`, { emp: "200", grad: true, rej: true, ap: 0.09 });     // 5日前に断られた：配らない
for (let i = 1; i <= 10; i++) await co(`m${pad(i)}`, { emp: "300", owner: P3[0], ap: 0.01 });             // 森さんの手持ち・新卒媒体の証拠が無い：今日の分に入れない
for (let i = 1; i <= 5; i++) await co(`k${pad(i)}`, { emp: "300", grad: true, owner: P3[0], ap: 0.01 });  // 森さんの手持ち・証拠がそろう：残す
//   2026-12-14 抜け道を閉じる：ナーチャリングでも従業員100名以上の証拠が無ければ今日の分に入れない（前は確かめずに入れていた）。
//   （99名以下と読める会社は、その前の「従業員99名以下を外す」で外れる）
await co("u001", { grad: true, owner: P3[0], ap: 0.01, nur: true });
await co("u002", { emp: "300", grad: true, owner: P3[0], ap: 0.01, nur: true });
const yday = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const tday = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
await q("CREATE TABLE IF NOT EXISTS mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, info JSONB, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, owner_key, day))");
for (const m of P3) await q("INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, info) VALUES ($1,$2,$3,'[]','{}') ON CONFLICT DO NOTHING", [LK, `operatorName|${m}`, yday]);
const enc = encodeURIComponent;
const rebuild = (owner) => call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
const todayOf = async (m) => (await q("SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3", [LK, `operatorName|${m}`, tday])).rows[0] || { keys: [], info: {} };
const held = async (m) => (await q("SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2 ORDER BY 1", [LK, m])).rows.map((r) => r.row_key);

await t("証拠がそろう会社だけを、3人に同じ件数ずつ配る（証拠の無い会社・30日以内に断られた会社はアポ確率が高くても配らない）", async () => {
  for (const m of P3) await rebuild(m);
  const all = [];
  for (const m of P3) { const t0 = await todayOf(m); all.push(...t0.keys); }
  const bad = all.filter((k) => !/^[ek]|^u002$/.test(k));
  assert.deepEqual(bad, [], `証拠の無い会社が今日の分に入っている：${bad.join(",")}`);
  const dealt = [];
  for (const m of P3) dealt.push((await held(m)).filter((k) => k.startsWith("e")).length);
  console.log(`    配った件数：${P3.map((m, i) => `${m} ${dealt[i]}件`).join("／")}`);
  assert.deepEqual(dealt, [10, 10, 10]);
  const left = (await q("SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND COALESCE(assign_name,'') = '' ORDER BY 1", [LK])).rows.map((r) => r.row_key);
  assert.ok(left.every((k) => /^[nswr]/.test(k)), `残っているのは証拠の無い会社だけ：${left.slice(0, 5).join(",")}`);
});
await t("未割り振りのカードの見込み：残っているのは証拠の無い会社だけなので0件（補充と同じ決まりで数える）", async () => {
  const j = await call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&blank=1`);
  assert.equal(j.n, 0, JSON.stringify(j.free_out));
  //   2026-12-14 から、証拠の無い会社は流れの判定でかけるリストの外になり、補充の候補（must の判定の前）に入らない。流れの判定で外れていることを見る
  const fo = +(await q("SELECT count(*) FROM mc_flow_rows WHERE list_key=$1 AND st < 4 AND row_key ~ '^[nswr]'", [LK])).rows[0].count;
  assert.ok(j.free_out.must >= 40 || fo >= 40, `証拠がそろわないので数えなかった会社 ${JSON.stringify(j.free_out)}・流れで外れた ${fo}`);
});
await t("森さんの手持ちのうち、証拠が無い会社は今日の分に入れない（担当は付けたまま）・数を info.must に出す", async () => {
  const t0 = await todayOf(P3[0]);
  assert.ok(!t0.keys.some((k) => k.startsWith("m")), "m の会社が入っている");
  assert.equal(t0.keys.filter((k) => k.startsWith("k")).length, 5);
  assert.ok(!t0.keys.includes("u001"), "従業員数の証拠の無いナーチャリングが入っている");
  assert.ok(t0.keys.includes("u002"), "従業員300名のナーチャリングは残す");
  assert.equal(t0.info.must.hold, 11);
  //   補充の候補の証拠の無い会社は、2026-12-14 から流れの判定（かけるリストの外）で先に外れる。どちらかで外れていればよい
  const fo = +(await q("SELECT count(*) FROM mc_flow_rows WHERE list_key=$1 AND st < 4 AND row_key ~ '^[nswr]'", [LK])).rows[0].count;
  assert.ok(t0.info.must.refill >= 45 || fo >= 45, `補充の候補から外した数 ${t0.info.must.refill}・流れで外れた ${fo}`);
  assert.equal((await held(P3[0])).filter((k) => k.startsWith("m")).length, 10, "担当は消さない");
});
// 2026-12-23 福井さん：管理者の例外（条件に関係なくかける）の会社は、従業員数の証拠が無くても今日の分から外さない
await t("管理者の例外に登録した会社は、従業員数の証拠が無くても今日の分に入れる。例外を外すと元に戻る", async () => {
  const recount = () => call(A, "GET", "/api/mccall/flow?fresh=1");
  await recount();
  await q("INSERT INTO mc_flow_force (ckey, company) VALUES ($1,'株式会社 u001商事')", [dbm.normCompanyKey("株式会社 u001商事")]);
  await recount();
  assert.equal(+(await q("SELECT count(*) FROM mc_flow_forced WHERE row_key='u001'")).rows[0].count, 1, "数え直しで例外の印が付かない");
  await rebuild(P3[0]); const a = await todayOf(P3[0]);
  await q("DELETE FROM mc_flow_force");
  await recount();
  await rebuild(P3[0]); const b = await todayOf(P3[0]);
  assert.ok(a.keys.includes("u001"), "例外の会社が外れている"); assert.equal(a.info.must.hold, 0, "数え直したあと、証拠で外れる会社は手前の流れの判定で外れるので、ここで外すのは0件");
  assert.ok(!a.keys.some((k) => k.startsWith("m")), "例外でない会社まで入った");
  assert.ok(!b.keys.includes("u001"), "例外を外したのに残っている");
});
// 2026-12-22 福井さん「断り以外は30日に」：断りの90日は、最後の結果が不在でも架電記録から読む（mustCheck の rejAt・posAt）
await t("断られた日・前向きに話せた日を90日分読む。30日の断りの印は31日目に消える", async () => {
  const { mustCheck } = await import(pathToFileURL(path.join(ROOT, "server", "mcmust.js")).href);
  const logs = { z001: [["reject", 60], ["absent", 40]], z002: [["blocked", 60], ["follow", 45]], z003: [["reject", 100]], z004: [["reject", 80], ["blocked", 10]] };
  for (const [k, ls] of Object.entries(logs)) {
    await co(k, { emp: "200", grad: true, ap: 0.001 });
    const id = (await q("SELECT id FROM mc_call_leads WHERE src_key = $1", [`${LK}|${k}`])).rows[0].id;
    for (const [o, d] of ls) await q("INSERT INTO mc_call_logs (lead_id, caller, outcome, created_at) VALUES ($1, 'iwanami@test.local', $2, now() - $3::int * interval '1 day')", [id, o, d]);
  }
  const r = await mustCheck(dbm.dbPool(), Object.keys(logs).map((k) => ({ l: LK, k })), { on: { rej30: true, evGrad: true, evEmp: true } });
  const v = (k) => r.get(`${LK}|${k}`), days = (ms) => Math.round((Date.now() - ms) / 86400e3);
  assert.equal(days(v("z001").rejAt), 60); assert.equal(v("z001").posAt, 0); assert.ok(v("z001").ok, "60日前の断りは30日の印には当たらない");
  assert.equal(days(v("z002").rejAt), 60); assert.equal(days(v("z002").posAt), 45);
  assert.equal(v("z003").rejAt, 0, "90日より前の断りは見ない");
  assert.equal(days(v("z004").rejAt), 10); assert.deepEqual(v("z004").flags, ["rej30"]); assert.match(v("z004").ev.rej.how, /受付/);
  await q("DELETE FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'z%'", [LK]);
});
await t("証拠の一覧：人ごとの件数（全部 OK）・1社ずつの媒体の URL と従業員数の出どころ・CSV・管理者だけ", async () => {
  const j = await call(A, "GET", `/api/mccall/must?member=${enc(P3[0])}`);
  const me = j.people.find((p) => p.name === P3[0]);
  assert.equal(me.ng, 0); assert.equal(me.ok, me.n);
  const r = j.rows.find((x) => x.co.includes("k001"));
  assert.equal(r.ev.grad.media[0].url, G.media[0].url); assert.equal(r.ev.emp.src, "BALES の従業員数"); assert.equal(r.ev.rej, null);
  const c = await realFetch(`${base}/api/mccall/must?csv=1`, { headers: { cookie: jar[A] } });
  assert.match(c.headers.get("content-type"), /text\/csv/);
  const buf = Buffer.from(await c.arrayBuffer()), txt = buf.toString("utf8");
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "Excel 用の BOM");
  assert.match(txt, /マイナビ2027/); assert.match(txt, /BALES の従業員数/);
  assert.equal(txt.trim().split("\r\n").length, 1 + 36, "見出し＋今日の分の36社（ナーチャリングの u002 を含む）");
  await call(MORI, "POST", "/api/login", { email: MORI, password: PASS }).catch(() => {});
  assert.equal((await raw(MORI, "GET", "/api/mccall/must")).status, 403, "管理者だけ");
});
await t("条件に合わない持ちを抜く（must）：下見は森さんの m 10件だけ・k は残す・確定で未割り振りに戻る", async () => {
  const pv = await call(A, "GET", `/api/mccall/seize?member=${enc(P3[0])}&must=1`);
  assert.equal(pv.must, true); assert.equal(pv.n, 10); assert.equal(pv.mustWhy.evGrad, 10); assert.equal(pv.mustWhy.evEmp, undefined);
  const r = await call(A, "POST", "/api/mccall/seize", { member: P3[0], must: true, confirm: true, expect: pv.n });
  assert.equal(r.released, 10);
  const h = await held(P3[0]);
  assert.ok(!h.some((k) => k.startsWith("m")), "m が抜けていない");
  assert.equal(h.filter((k) => k.startsWith("k")).length, 5, "証拠がそろう手持ちは残す");
});
await t("抜いたのは「戻す」で元の担当に戻せる", async () => {
  const u = await call(A, "GET", `/api/mccall/seize?undo=1&member=${enc(P3[0])}`);
  assert.equal(u.n, 10);
  await call(A, "POST", "/api/mccall/seize", { undo: true, member: P3[0], confirm: true, expect: u.n });
  assert.equal((await held(P3[0])).filter((k) => k.startsWith("m")).length, 10);
});
//   2026-12-15 福井さん「従業員数100名以下を全件、小賀坂から条件を見直して抜いて」：small は 99名以下と読めた会社を、ナーチャリングでも抜く。
//   従業員数が分からないだけの会社（u001・x003）は抜かない。must のままならナーチャリングは残す
await t("従業員99名以下を抜く（small）：ナーチャリングでも抜く・分からないだけの会社と100名以上は残す・戻せる", async () => {
  await co("x001", { emp: "50", grad: true, owner: P3[0], nur: true });
  await co("x002", { emp: "10～50人", owner: P3[0], nur: true });
  await co("x003", { grad: true, owner: P3[0], nur: true });
  await co("x004", { emp: "300", grad: true, owner: P3[0], nur: true });
  const mp = await call(A, "GET", `/api/mccall/seize?member=${enc(P3[0])}&must=1`);
  assert.equal(mp.n, 10, "must ではナーチャリングの x は抜かない（m の10件だけ）");
  const pv = await call(A, "GET", `/api/mccall/seize?member=${enc(P3[0])}&small=1`);
  assert.equal(pv.small, true); assert.equal(pv.n, 2, "x001・x002 の2件 " + JSON.stringify(pv));
  assert.equal(pv.unknown, 2, "分からないのは u001・x003"); assert.equal(pv.hit.nurture, 2);
  assert.ok(pv.sample.every((s) => /^従業員 /.test(s.mw)), "見本に従業員数の証拠を出す");
  const r = await call(A, "POST", "/api/mccall/seize", { member: P3[0], small: true, confirm: true, expect: pv.n });
  assert.equal(r.released, 2);
  const h = await held(P3[0]);
  assert.ok(!h.includes("x001") && !h.includes("x002"), "99名以下が抜けていない");
  assert.ok(h.includes("x003") && h.includes("x004") && h.includes("u001"), "分からない・100名以上は残す");
  const u = await call(A, "GET", `/api/mccall/seize?undo=1&member=${enc(P3[0])}`);
  assert.equal(u.n, 2);
  await call(A, "POST", "/api/mccall/seize", { undo: true, member: P3[0], confirm: true, expect: u.n });
  assert.ok((await held(P3[0])).includes("x001"), "戻すで元の担当に戻る");
});
await t("重さ：1人 1,000社の持ち（本番の小賀坂さん 992社）で、small の下見が Node を長く止めない", async () => {
  const { perf } = await import("./mcperf.mjs");
  for (let i = 1; i <= 1000; i++) await q("INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, apo_p, assign_name) VALUES ($1,$2,$3,$4,1,0.01,$5)",
    [LK, `p${String(i).padStart(4, "0")}`, JSON.stringify({ companyName: `株式会社 p${i}`, companyTel1: `06-4444-${String(i).padStart(4, "0")}`, operatorName: P3[2], numberOfEmployees: i % 3 ? "300" : "40" }), RUN, P3[2]]);
  const pv = await perf(`従業員99名以下を抜くの下見 1人（1,000社）`, () => dbm.mcBalesSeize({ name: P3[2], small: true, dry: true }), { ms: 15000 });
  assert.equal(pv.n, 333, JSON.stringify({ ...pv, people: 0 }));
});
await t("条件を切る（MC_MUST_OFF=1）と、前と同じく証拠の無い会社も配る", async () => {
  process.env.MC_MUST_OFF = "1";
  try {
    await rebuild(P3[1]);
    const h = await held(P3[1]);
    assert.ok(h.some((k) => /^[ns]/.test(k)), "証拠の無い会社も配られる");
  } finally { delete process.env.MC_MUST_OFF; }
});

console.log(`
${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
