// 今日かける100件の枠の割合（グループごとの％）の試験（2026-12-06・12-07 福井さん）。決まりは server/mctodaymix.js
//   確かめること：割合どおりに作られる／100％に足りないときの埋め方／全員の既定とメンバーごとの上書き／今日入れない会社が先に外れる／権限／作り直しで消えない／割合を外す
//   使い方：node dev/mctodaymix_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCTE_PORT || 8402), PG_PORT = PORT + 10000;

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
//   2026-12-10 福井さん「割り振り枠の概念はなくしてほしい」で、配分（割合）は今日の分の作り方に効かなくなった（db.js mcTodayHold は読まない）。
//   「配分どおりに今日の分ができる」ことを確かめる試験は、やめた機能なので飛ばす。部品（pickByMix など）と権限の試験は残す
const RETIRED = ["全員の既定を保存して作り直す", "作り直しても割合は消えない", "メンバーごとの上書き", "今日入れない会社（90日以内のお断り）は、割合より先に", "割合を外す"];
async function t(name, fn) {
  if (RETIRED.some((p) => name.startsWith(p))) { console.log(`skip ${name}（2026-12-10 配分をやめたので確かめない）`); return; }
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); }
}

const { pickByMix, cleanMix, mixKeyOk, rowsOf } = await import(pathToFileURL(path.join(ROOT, "server", "mctodaymix.js")).href);

// ---------- 1. 決まりだけの関数 ----------
await t("選び方：行を上から、当てはまる会社をアポ確率の順に件数まで。足りない分はほかの会社からアポ確率の順で埋める", () => {
  const items = ["a", "b", "c", "d", "e", "f", "g"].map((id, i) => ({ id, p: 1 - i / 10, h: i < 3 ? 3 : 1 })), ord = (x, y) => y.p - x.p;
  const tags = new Map([["hot", new Set(["a", "b", "c"])], ["cold", new Set(["d", "e", "f", "g"])], ["cal", new Set()]]);
  const r = pickByMix({ items, rows: [{ g: "cold", n: 2 }, { g: "hot", n: 1 }, { g: "cal", n: 2 }], tags, ord });
  assert.deepEqual(r.items.map((x) => x.id), ["d", "e", "a", "b", "c"]);   // コールド2・ホット1・カレンダー0 → 足りない2件は残りのアポ確率の順（b・c）
  assert.deepEqual(r.rows.map((x) => [x.g, x.want, x.got, x.avail]), [["cold", 2, 2, 4], ["hot", 1, 1, 3], ["cal", 2, 0, 0]]);
  assert.equal(r.fill, 2); assert.deepEqual(r.fillBy, { hot: 2, warm: 0, cold: 0 }); assert.equal(r.total, 5); assert.equal(r.short, 0);
  assert.equal(pickByMix({ items, rows: [{ g: "hot", n: 10 }], tags, ord }).short, 3, "候補が足りなければ、足りない数を返す");
  // 割合の合計が100％に足りないとき：行の合計（3件）より今日の件数（6件）が多ければ、残りはほかの会社で埋める
  const r2 = pickByMix({ items, rows: [{ g: "cold", n: 2 }, { g: "hot", n: 1 }], tags, ord, total: 6 });
  assert.equal(r2.n, 6); assert.equal(r2.fill, 3); assert.deepEqual(r2.items.map((x) => x.id), ["d", "e", "a", "b", "c", "f"]);
});
await t("選び方：本人のコネクト情報・追いかけ（pin）は必ず入り、当てはまる行の件数に数える", () => {
  const items = [{ id: "a", p: 0.9, h: 3 }, { id: "b", p: 0.8, h: 3 }, { id: "c", p: 0.1, h: 3, pin: true }, { id: "z", p: 0.05, h: 1, pin: true }], ord = (x, y) => y.p - x.p;
  const r = pickByMix({ items, rows: [{ g: "hot", n: 2 }], tags: new Map([["hot", new Set(["a", "b", "c"])]]), ord });
  // 合計は2件。必ず入れる2社（c はホットの行に数える・z はどの行にも当たらない）で合計に届くので、ホットの行はあと1件を取れない（今日の件数を守る）
  assert.deepEqual(r.items.map((x) => x.id).sort(), ["c", "z"]); assert.equal(r.pins, 2); assert.equal(r.pinFree, 1); assert.deepEqual(r.rows[0], { g: "hot", want: 2, got: 1, avail: 3 });
  const r3 = pickByMix({ items, rows: [{ g: "hot", n: 4 }], tags: new Map([["hot", new Set(["a", "b", "c"])]]), ord });
  assert.deepEqual(r3.items.map((x) => x.id).sort(), ["a", "b", "c", "z"]); assert.equal(r3.rows[0].got, 3);
});
await t("割合の確かめ：％で持つ。知らないグループ・同じグループ2行・0％だけ・合計が100％を超えるものは断る。100％に足りないのは通す", () => {
  assert.deepEqual(cleanMix([{ g: "hot", n: 30 }, { g: "cold", n: 0 }, { g: "gyokai:医療，福祉", n: 5 }]).items, [{ g: "hot", n: 30 }, { g: "gyokai:医療，福祉", n: 5 }]);
  assert.equal(cleanMix([{ g: "hot", n: 30 }, { g: "cold", n: 60 }]).sum, 90);
  assert.match(cleanMix([{ g: "nazo", n: 1 }]).error, /選べないグループ/); assert.match(cleanMix([{ g: "hot", n: 1 }, { g: "hot", n: 2 }]).error, /同じグループ/);
  assert.match(cleanMix([{ g: "hot", n: 0 }]).error, /1％以上/); assert.match(cleanMix([{ g: "hot", n: 60 }, { g: "cold", n: 50 }]).error, /100％を超えています/); assert.match(cleanMix([{ g: "hot", n: 120 }]).error, /0〜100/);
  assert.ok(mixKeyOk("saved:12") && mixKeyOk("roles:営業") && !mixKeyOk("gyokai:不明") && !mixKeyOk("saved:x"));
  assert.deepEqual(rowsOf([{ g: "hot", n: 25 }]), [{ g: "hot", n: 25, pct: 25 }], "今日の件数（100件）× ％");
});

// ---------- 準備 ----------
for (const u of USERS) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 既存1", phone: "03-0000-9001", person: "担当" }] });
await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "既存のトーク" }] });
await call(A, "GET", "/api/mochica/bales/lists");
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const OWN = "森 康晴", OWN2 = "内藤 賴郁亜", ALL = "*";
const ins = (k, owner, p, hot) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, apo_p) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 ${k}商事`, companyTel1: `03-1${String(k.charCodeAt(0)).padStart(3, "0")}-${k.slice(1).padStart(4, "0")}`, operatorName: owner }), run, hot, owner, p]);
// 森さんの手持ち130件：m001〜m030 ホット・m031〜m070 ウォーム・m071〜m130 コールド。アポ確率は番号の小さい順に高い
const K = (i) => `m${String(i).padStart(3, "0")}`;
for (let i = 1; i <= 130; i++) await ins(K(i), OWN, (300 - i) / 1000, i <= 30 ? 3 : i <= 70 ? 2 : 1);
for (let i = 1; i <= 5; i++) await ins(`n00${i}`, OWN2, 0.05, 2);
const sk = (k) => `${LK}|${k}`, enc = encodeURIComponent, MQ = "/api/mccall/today-mix";
const today = async (owner = OWN) => { const r = (await q(`SELECT keys, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key LIKE '%|' || $2`, [LK, owner])).rows[0]; return { keys: new Set(r.keys), info: r.info }; };
const rebuild = (owner = OWN) => call(A, "GET", `/api/mochica/bales/lists/${enc(LK)}/today?col=operatorName&val=${enc(owner)}&rebuild=1`);
const has = (keys, a, b) => { for (let i = a; i <= b; i++) if (!keys.has(K(i))) return `${K(i)} が無い`; return ""; };

await t("割合を決めていないときは、今までの選び方のまま（100件・割合の内訳なし）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue"); assert.equal(j.today.n, 100);
  await call(NAITO, "GET", "/api/mccall/queue"); assert.equal((await today(OWN2)).keys.size, 5);
  assert.equal((await today()).info.mix, null);
  // インテントの印（切り口の値）を、コールドの10社に付ける（m075〜m084）
  await q(`UPDATE mc_call_leads SET xd = COALESCE(xd, '{}'::jsonb) || '{"intent":"窓が開いている"}'::jsonb WHERE src_key = ANY($1)`, [Array.from({ length: 10 }, (_, i) => sk(K(75 + i)))]);
});
await t("権限：割合を見る・決める・外すのは管理者だけ（インターン生は 403）", async () => {
  assert.equal((await raw(MORI, "GET", `${MQ}?member=${enc(OWN)}`)).status, 403); assert.equal((await raw(MORI, "GET", MQ)).status, 403);
  assert.equal((await raw(MORI, "PUT", MQ, { member: OWN, items: [{ g: "hot", n: 10 }] })).status, 403);
  assert.equal((await raw(MORI, "PUT", MQ, { member: ALL, items: [{ g: "hot", n: 10 }] })).status, 403);
  assert.equal((await raw(MORI, "POST", `${MQ}/clear`, { member: OWN })).status, 403);
  assert.equal((await raw(MORI, "POST", `${MQ}/preview`, { member: OWN, items: [{ g: "hot", n: 10 }] })).status, 403);
});
await t("全員の既定の画面：グループの一覧とメンバーの一覧が出る。人の画面：使える件数がその人の手持ちで出る。カレンダーは枠だけ", async () => {
  const d = await call(A, "GET", MQ);
  assert.equal(d.member, ALL); assert.deepEqual(d.items, []); assert.deepEqual(d.members.map((m) => [m.name, m.own]).sort(), [[OWN, false], [OWN2, false]].sort());
  assert.ok(d.groups.find((g) => g.k === "hot") && d.groups.find((g) => g.k === "cal").empty); assert.equal(d.groups.find((g) => g.k === "hot").avail, null); assert.equal(d.n, 100);
  const j = await call(A, "GET", `${MQ}?member=${enc(OWN)}`), g = Object.fromEntries(j.groups.map((x) => [x.k, x]));
  assert.equal(g.hot.avail, 30); assert.equal(g.warm.avail, 40); assert.equal(g.cold.avail, 60); assert.equal(g.intent.avail, 10, JSON.stringify(j.err));
  assert.equal(g.cal.avail, 0); assert.equal(g.cal.kind, "new"); assert.equal(g.hot.kind, "ref"); assert.equal(g.heatmax.kind, "new");
  for (const k of ["pl", "nur", "revive", "heat", "when0", "resch", "line", "event", "ats"]) assert.ok(g[k], `${k} がある`);
  assert.equal(j.hold, 130); assert.deepEqual(j.items, []); assert.deepEqual(j.def, []); assert.equal(j.preview, null);
});
const ROWS = [{ g: "hot", n: 20 }, { g: "intent", n: 10 }, { g: "cold", n: 30 }, { g: "cal", n: 5 }];   // 合計65％（足りない35％と、カレンダーの5％ぶんは、ほかの会社で埋まる）
await t("下見：％から件数になり、グループごとの取れる件数と、ほかから埋める件数が出る（保存しない）。100％を超える割合は断る", async () => {
  const p = (await call(A, "POST", `${MQ}/preview`, { member: OWN, items: ROWS })).preview;
  assert.deepEqual(p.rows.map((r) => [r.label, r.pct, r.want, r.got]), [["ホット", 20, 20, 20], ["インテント", 10, 10, 10], ["コールド", 30, 30, 30], ["カレンダー", 5, 5, 0]]);
  assert.equal(p.n, 100); assert.equal(p.fill, 40); assert.equal(p.short, 0); assert.deepEqual(p.fillBy, { hot: 10, warm: 30, cold: 0 });
  assert.equal((await today()).info.mix, null, "下見では今日の分は変わらない");
  assert.equal((await raw(A, "POST", `${MQ}/preview`, { member: OWN, items: [{ g: "hot", n: 70 }, { g: "cold", n: 40 }] })).status, 400);
  assert.equal((await raw(A, "PUT", MQ, { member: ALL, items: [{ g: "hot", n: 70 }, { g: "cold", n: 40 }] })).status, 400);
});
await t("全員の既定を保存して作り直す：自分だけの割合が無い人みんなに効く。割合どおりに各グループのアポ確率の順で取り、足りない分はほかの会社で埋めて100件", async () => {
  const j = await call(A, "PUT", MQ, { member: ALL, items: ROWS, rebuild: true });
  assert.equal(j.sum, 65); assert.deepEqual(j.rebuilt.map((r) => r.member).sort(), [OWN, OWN2].sort());
  const { keys, info } = await today();
  assert.equal(keys.size, 100);
  assert.equal(has(keys, 1, 60), "", "ホット20件（m001〜m020）＋埋めた40件（m021〜m060）"); assert.equal(has(keys, 71, 110), "", "インテントの10社とコールド30件"); assert.ok(!keys.has("m061") && !keys.has("m111"));
  assert.deepEqual(info.mix.rows.map((r) => [r.g, r.pct, r.want, r.got]), [["hot", 20, 20, 20], ["intent", 10, 10, 10], ["cold", 30, 30, 30], ["cal", 5, 5, 0]]);
  assert.equal(info.mix.fill, 40); assert.equal(info.mix.own, false); assert.equal(info.n, 100);
  assert.equal((await call(MORI, "GET", "/api/mccall/queue")).today.n, 100);
  const n = await today(OWN2); assert.equal(n.keys.size, 5); assert.equal(n.info.mix.own, false); assert.equal(n.info.mix.fill, 5); assert.equal(n.info.mix.short, 95);
});
await t("作り直しても割合は消えない（朝の作り直しと同じ道）。画面を開き直すと、全員の既定・だれがいつ決めたか・記録が出る", async () => {
  await rebuild();
  const { keys, info } = await today(); assert.equal(keys.size, 100); assert.equal(info.mix.rows[0].got, 20);
  const d = await call(A, "GET", MQ);
  assert.deepEqual(d.items.map((x) => [x.g, x.n, x.label]), [["hot", 20, "ホット"], ["intent", 10, "インテント"], ["cold", 30, "コールド"], ["cal", 5, "カレンダー"]]);
  assert.equal(d.by, "試験 管理者"); assert.ok(d.at); assert.equal(d.log.length, 1); assert.match(d.log[0].text, /ホット 20％／インテント 10％／コールド 30％／カレンダー 5％/);
  const j = await call(A, "GET", `${MQ}?member=${enc(OWN)}`);
  assert.deepEqual(j.items, [], "森さんだけの割合は無い"); assert.equal(j.def.length, 4); assert.equal(j.preview.n, 100, "全員の既定での下見が出る"); assert.equal(j.today.mix.fill, 40);
});
await t("メンバーごとの上書き：その人だけの割合を決めると、その人はそれを使い、ほかの人は全員の既定のまま", async () => {
  const j = await call(A, "PUT", MQ, { member: OWN2, items: [{ g: "warm", n: 60 }, { g: "hot", n: 40 }], rebuild: true });
  assert.deepEqual(j.rebuilt.map((r) => r.member), [OWN2]);
  const n = await today(OWN2); assert.equal(n.info.mix.own, true); assert.deepEqual(n.info.mix.rows.map((r) => [r.g, r.want, r.got]), [["warm", 60, 5], ["hot", 40, 0]]); assert.equal(n.keys.size, 5);
  await rebuild(); assert.equal((await today()).info.mix.own, false); assert.equal((await today()).info.mix.rows.length, 4);
  const d = await call(A, "GET", MQ); assert.deepEqual(d.members.map((m) => [m.name, m.own]).sort(), [[OWN, false], [OWN2, true]].sort());
  const o = await call(A, "GET", `${MQ}?member=${enc(OWN2)}`); assert.deepEqual(o.items.map((x) => [x.g, x.n]), [["warm", 60], ["hot", 40]]); assert.equal(o.by, "試験 管理者");
  assert.equal((await raw(A, "PUT", MQ, { member: "いない人", items: [{ g: "hot", n: 10 }] })).status, 404);
});
await t("今日入れない会社（90日以内のお断り）は、割合より先に外れる：外れた分は同じグループの次の会社が入る", async () => {
  const id = (await q(`SELECT id FROM mc_call_leads WHERE src_key=$1`, [sk("m001")])).rows[0].id;
  await q(`INSERT INTO mc_call_logs (lead_id, caller, reach, outcome, created_at) VALUES ($1,$2,'person','reject', now() - interval '5 days')`, [id, MORI]);
  await rebuild();
  const { keys, info } = await today();
  assert.ok(!keys.has("m001")); assert.equal(has(keys, 2, 61), "", "ホットは m002〜m021、埋める40件は m022〜m061"); assert.ok(!keys.has("m062")); assert.equal(keys.size, 100);
  assert.equal(info.today_out.reject, 1); assert.equal(info.mix.rows[0].got, 20); assert.equal(info.mix.rows[0].avail, 29);
});
await t("割合を外す：その人だけの割合を外すと全員の既定に戻る。全員の既定を外すと今までの選び方（100件）に戻る。外した記録が残る", async () => {
  const c1 = await call(A, "POST", `${MQ}/clear`, { member: OWN2, rebuild: true }); assert.deepEqual(c1.rebuilt.map((r) => r.member), [OWN2]);
  const n = await today(OWN2); assert.equal(n.info.mix.own, false); assert.equal(n.info.mix.rows.length, 4);
  const c2 = await call(A, "POST", `${MQ}/clear`, { member: ALL, rebuild: true }); assert.deepEqual(c2.rebuilt.map((r) => r.member).sort(), [OWN, OWN2].sort());
  const { keys, info } = await today(); assert.equal(keys.size, 100); assert.equal(info.mix, null); assert.equal((await today(OWN2)).info.mix, null);
  const d = await call(A, "GET", MQ); assert.deepEqual(d.items, []); assert.equal(d.log[0].text, "割合を外した"); assert.equal(d.log.length, 2);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
