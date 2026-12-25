// リスト管理の「リスト分析」の試験（2026-12-09 福井さん：担当接続の差の中身・リスト要因・お断り理由の分布）
//
// 確かめること：直近90日・取り消し以外・MOCHICALL だけを数える。コール・接続・アポ・お断りがレポートと同じ決まり。属性（従業員数・担当者名）とメンバーごとに分かれる。管理者だけ。重さ（記録5万・リード3万・30人）。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node dev/mclistana_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8716, PG_PORT = 18716;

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
  // 企業調査の Web 検索は返事をしない（調べ終わらない会社を作り、「調査中でも出る」ことを確かめる）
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
// 名簿の8名を、わざと名簿と違う書き方で登録する（異体字・姓名の順・空白・添え書き）
const INTERNS = [
  ["mori@test.local", "森 康晴"], ["cho@test.local", "彩娟 趙"], ["shige@test.local", "重永　浩汰"], ["naito@test.local", "内藤 頼郁亜"],
  ["koga@test.local", "小賀坂和也（インターン）"], ["osawa@test.local", "瑛太 大沢"], ["iwa@test.local", "岩浪 大己"], ["adachi@test.local", "足立瞬弥"],
].map(([email, name]) => ({ email, name }));
const OUTSIDER = { email: "yamamoto@test.local", name: "山本 次郎" };
// 名前では名簿に当たらない人（ローマ字の表示名）。メールで登録すると判定される
const ROMAJI = { email: "raia@test.local", name: "Raia Naito" };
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
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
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

// 起動から120秒後の「BALES のリストを SHOBO へ移す」を止める（試験の途中でリードが足されないように）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
const MORI = INTERNS[0], OSAWA = INTERNS[5];
for (const u of [ADMIN, MORI, OSAWA]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email;
// リスト管理の表（mochica_bales_rows など）は初めて開いたときに作られる。属性の式（切り口と同じ）が読むので先に作らせる
await call(A, "GET", "/api/mochica/bales/lists");
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "試験リスト1", members: [] })).id;
// 会社 a：従業員300・担当者名あり・新卒媒体に掲載あり／b：従業員50・名前なし・掲載の確認なし／c：従業員数が分からない・未確認
const lead = async (key, data, hearing, newgrad) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, hearing, newgrad) VALUES ($1,'csv',$2,$3,'03-0000-0000',$4,$5,$6) RETURNING id`,
  [L1, key, "株式会社 " + key, JSON.stringify(data), hearing ? JSON.stringify(hearing) : null, newgrad ? JSON.stringify(newgrad) : null])).rows[0].id;
// 時期一致率：a は検討時期がかけた月（3日前の月）＝一致、b は5か月先＝時期は分かるが一致しない、c は分からない
const CM = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo", month: "numeric" }).format(new Date(Date.now() - 3 * 864e5)));
const la = await lead("a", { numberOfEmployees: "300" }, { name: "山田", when: `${CM}月` }, { st: "有", media: [{ name: "マイナビ", grad: "掲載あり" }] }),
  lb = await lead("b", { numberOfEmployees: "50" }, { when: `${(CM + 4) % 12 + 1}月` }, {}),
  lc = await lead("c", {});
const log = (id, who, reach, outcome, reason, { days = 3, undone = false, biz = "MOCHICA" } = {}) =>
  q(`INSERT INTO mc_call_logs (lead_id, list_id, biz, caller, reach, outcome, reason, undone, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($9 || ' days')::interval)`,
    [id, L1, biz, who, reach, outcome, reason, undone, String(days)]);
const many = async (k, f) => { for (let i = 0; i < k; i++) await f(i); };
// 森：a に10本（接続6・うちアポ2）、b に10本（接続1＝お断り「今は必要ない」）
await many(10, (i) => log(la, MORI.email, i < 6 ? "person" : "gate", i < 2 ? "apo" : i < 6 ? "follow" : "absent", null));
await many(10, (i) => log(lb, MORI.email, i < 1 ? "person" : "gate", i < 1 ? "reject" : "absent", i < 1 ? "今は必要ない" : null));
// 大沢：c に30本（接続2：お断り「他社を使っている」とフォロー）。2日に分ける
await many(30, (i) => log(lc, OSAWA.email, i < 2 ? "person" : "gate", i === 0 ? "reject" : i === 1 ? "follow" : "absent", i === 0 ? "他社を使っている" : null, { days: i % 2 ? 3 : 4 }));
// 数えないもの：91日より前・取り消し・DOC の記録
await log(la, MORI.email, "person", "apo", null, { days: 100 });
await log(la, MORI.email, "person", "apo", null, { undone: true });
await log(la, MORI.email, "person", "apo", null, { biz: "DOC" });

const ana = () => call(A, "GET", "/api/mccall/listana?fresh=1&wait=1");
let j;
await t("全体：コール50・接続9・アポ2・お断り2（90日より前・取り消し・DOC は数えない）", async () => {
  j = await ana(); assert.equal(j.state === "ready" || j.state === "refreshing", true, j.state + " " + (j.error || ""));
  assert.deepEqual([j.tot.calls, j.tot.conn, j.tot.apo, j.tot.rej], [50, 9, 2, 2]);
});
await t("時期一致率：時期が分かる20本・当月か翌月の10本（うちアポ2）。森は20本中10本・大沢は0", async () => {
  assert.deepEqual([j.tot.tk, j.tot.tm, j.tot.tma], [20, 10, 2]);
  const m = Object.fromEntries(j.members.map((x) => [x.who, x]));
  assert.equal(m[MORI.email].tm, 10); assert.equal(m[OSAWA.email].tm, 0); assert.equal(m[OSAWA.email].tk, 0);
});
await t("メンバーごと：森 20本・接続7／大沢 30本・接続2・2日・1日15本。名前は名簿から", async () => {
  const m = Object.fromEntries(j.members.map((x) => [x.who, x]));
  assert.equal(m[MORI.email].calls, 20); assert.equal(m[MORI.email].conn, 7); assert.equal(m[MORI.email].name, MORI.name);
  assert.equal(m[OSAWA.email].calls, 30); assert.equal(m[OSAWA.email].conn, 2); assert.equal(m[OSAWA.email].days, 2); assert.equal(m[OSAWA.email].perDay, 15);
});
await t("属性：従業員数は帯に（300〜999人＝10本・30〜99人＝10本・不明＝30本で最後）", async () => {
  const e = j.dims.find((d) => d.k === "emp"); const by = Object.fromEntries(e.items.map((x) => [x.v, x.calls]));
  assert.equal(by["300〜999人"], 10); assert.equal(by["30〜99人"], 10); assert.equal(by["不明"], 30); assert.equal(e.items.at(-1).v, "不明");
  const it = e.items.find((x) => x.v === "300〜999人"); assert.equal(it.conn, 6); assert.equal(it.by[0].who, MORI.email);
});
await t("属性：担当者名が分かる会社（a）だけ「判明している」", async () => {
  const p = j.dims.find((d) => d.k === "person"); const by = Object.fromEntries(p.items.map((x) => [x.v, x.calls]));
  assert.equal(by["判明している"], 10); assert.equal(by["分からない"], 40);
});
await t("属性：新卒媒体の掲載比率（掲載あり10・掲載の確認なし10・未確認30）", async () => {
  const n = j.dims.find((d) => d.k === "newgrad"); const by = Object.fromEntries(n.items.map((x) => [x.v, x]));
  assert.equal(by["掲載あり"].calls, 10); assert.equal(by["掲載あり"].conn, 6); assert.equal(by["掲載あり"].apo, 2);
  assert.equal(by["掲載の確認なし"].calls, 10); assert.equal(by["掲載の確認なし"].conn, 1);
  assert.equal(by["未確認"].calls, 30); assert.equal(by["未確認"].conn, 2);
  assert.deepEqual(n.items.map((x) => x.v), ["掲載あり", "掲載の確認なし", "未確認"]);   // 掲載あり が先頭
});
await t("属性：リストの種類はリスト名（埋める作業の対象外の切り口も使える）", async () => {
  const l = j.dims.find((d) => d.k === "list"); assert.equal(l.items[0].v, "試験リスト1"); assert.equal(l.items[0].calls, 50);
});
await t("お断り理由の分布：全体と人ごと", async () => {
  assert.deepEqual(j.reasons.map((x) => [x.k, x.n]).sort(), [["今は必要ない", 1], ["他社を使っている", 1]]);
  assert.equal(j.reasonsBy[OSAWA.email][0].k, "他社を使っている");
});
await t("リストの種類の割合（mix）：人ごとのコールの内訳", async () => {
  const m = j.members.find((x) => x.who === MORI.email); assert.equal(m.mix.emp["300〜999人"], 10);
});
await t("接続率の差は30本以上かけた人だけで見る（森は20本なので入れない）", async () => {
  assert.equal(j.gap.n, 1); assert.ok(Math.abs(j.gap.max - 2 / 30) < 1e-9);
});
// 期間を区切る（2026-12-10 福井さん「期間を区切って分析できるように」）
const jd = (n) => new Date(Date.now() + 9 * 3600e3 - n * 864e5).toISOString().slice(0, 10);   // n日前の日本の日付
const anaR = (f, to) => call(A, "GET", `/api/mccall/listana?from=${f}&to=${to}&fresh=1&wait=1`);
await t("期間：3日前〜今日は、4日前の大沢の15本を数えない（森20・大沢15）", async () => {
  const r = await anaR(jd(3), jd(0)); assert.equal(r.from, jd(3)); assert.equal(r.days, 4);
  assert.deepEqual(Object.fromEntries(r.members.map((m) => [m.who, m.calls])), { [MORI.email]: 20, [OSAWA.email]: 15 });
});
await t("期間：4日前の1日だけ／120〜90日前は100日前の1本だけ", async () => {
  const r = await anaR(jd(4), jd(4)); assert.equal(r.tot.calls, 15); assert.equal(r.days, 1);
  const o = await anaR(jd(120), jd(90)); assert.equal(o.tot.calls, 1); assert.equal(o.tot.apo, 1);
});
await t("期間：期間なしは今までどおり直近90日（期間ごとに別々に覚えている）", async () => {
  const r = await call(A, "GET", "/api/mccall/listana"); assert.equal(r.tot.calls, 50); assert.equal(r.days, 90); assert.equal(r.to, jd(0));
});
await t("期間：読めない日付・逆さま・1年を超える期間は 400 で理由を返す", async () => {
  await assert.rejects(() => call(A, "GET", "/api/mccall/listana?from=2026-02-30&to=2026-03-01"), /400|読めません/);
  await assert.rejects(() => call(A, "GET", `/api/mccall/listana?from=${jd(1)}&to=${jd(5)}`), /400|後になって/);
  await assert.rejects(() => call(A, "GET", `/api/mccall/listana?from=${jd(400)}&to=${jd(0)}`), /400|長すぎ/);
});
// グループごと（2026-12-24 福井さん「リスト分析の画面でグループごとに出せるようにしてください」）
await t("グループ：選ぶと、そのグループから配った会社に配った日以降にかけた分だけになる。取り消した割り振りは数えない・まだ配っていないグループも一覧に出る", async () => {
  await call(A, "GET", "/api/mccall/flow/push?fresh=1");   // 今日に入れた記録の表を作らせる
  const gid = async (name) => (await call(A, "POST", "/api/mccall/cuts/saved", { name, filters: { q: name } })).item.id;
  const G1 = await gid("製造グループ"), G2 = await gid("物流グループ"), G3 = await gid("未配布グループ");
  //   ga：両方のグループ・gb：製造だけ。配ったのは10日前。配る前（12日前）の1本は数えない
  const bl = async (k) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data) VALUES ($1,'bales',$2,$3,'03-0000-0001','{}') RETURNING id`, [L1, `LK|${k}`, "株式会社 " + k])).rows[0].id;
  const ga = await bl("ga"), gb = await bl("gb");
  const push = async (g, name, ks, stopBy = null) => { const id = (await q(`INSERT INTO mc_grp_push (group_id, name, n, at, stop_at, stop_by) VALUES ($1,$2,$3, now() - interval '10 days', CASE WHEN $4::text IS NULL THEN NULL ELSE now() END, $4) RETURNING id`, [g, name, ks.length, stopBy])).rows[0].id;
    for (const k of ks) await q(`INSERT INTO mc_grp_push_rows (push_id, list_key, row_key, member) VALUES ($1,'LK',$2,'森')`, [id, k]); };
  await push(G1, "製造グループ", ["ga", "gb"]); await push(G2, "物流グループ", ["ga"]); await push(G3, "未配布グループ", ["gb"], A);   // 人が止めた分は配ったことにしない
  await log(ga, MORI.email, "person", "apo", null, { days: 12 });
  await many(4, (i) => log(ga, MORI.email, i < 2 ? "person" : "gate", i < 1 ? "apo" : i < 2 ? "reject" : "absent", i === 1 ? "時期が先" : null));
  await many(6, (i) => log(gb, OSAWA.email, i < 1 ? "person" : "gate", i < 1 ? "follow" : "absent", null));
  const r = await ana(); assert.equal(r.tot.calls, 61, "全体は、グループに関係なく全部");
  const g = Object.fromEntries(r.groups.map((x) => [x.id, x]));
  assert.deepEqual([g[G1].calls, g[G1].n, g[G2].calls, g[G2].n, g[G3].calls, g[G3].n], [10, 2, 4, 1, 0, 0], JSON.stringify(r.groups));
  const d = r.dims.find((x) => x.k === "group"); assert.deepEqual(d.items.map((x) => [x.v, x.calls, x.id]), [["製造グループ", 10, G1], ["物流グループ", 4, G2]]);
  assert.equal(r.members.find((m) => m.who === MORI.email).mix.group["物流グループ"], 4);
  const of = (id) => call(A, "GET", `/api/mccall/listana?group=${id}`);
  const x1 = await of(G1), x2 = await of(G2), x3 = await of(G3);
  assert.deepEqual([x1.group, x1.tot.calls, x1.tot.conn, x1.tot.apo, x1.tot.rej], [G1, 10, 3, 1, 1]);
  assert.deepEqual(Object.fromEntries(x1.members.map((m) => [m.who, m.calls])), { [MORI.email]: 4, [OSAWA.email]: 6 });
  assert.deepEqual(x1.reasons, [{ k: "時期が先", n: 1 }]); assert.equal(x1.members.find((m) => m.who === OSAWA.email).days, 1);
  assert.equal(x1.dims.find((v) => v.k === "list").items[0].calls, 10); assert.ok(!x1.dims.some((v) => v.k === "group"));
  assert.deepEqual([x2.tot.calls, x2.tot.apo, x2.members.length], [4, 1, 1]); assert.equal(x3.tot.calls, 0); assert.equal(x3.groups.length, r.groups.length);
  //   「人」（callstats）も同じ欄の同じ期間・グループで頼まれる。全体でもグループでも、同じ数・同じ人ごとの数になる（2026-12-25）
  for (const [id, x] of [[0, r], [G1, x1], [G2, x2], [G3, x3]]) {
    const c = await call(A, "GET", `/api/mccall/callstats?from=${r.from}&to=${r.to}&group=${id}&fresh=1`);
    assert.deepEqual([c.group, c.tot.calls, c.tot.conn, c.tot.apo, c.tot.rej, c.tot.tm], [id, x.tot.calls, x.tot.conn, x.tot.apo, x.tot.rej, x.tot.tm], `グループ ${id}`);
    const pick = (ms) => ms.filter((m) => m.calls).map((m) => [m.who, m.calls, m.conn, m.apo, m.rej, m.tm, m.days].join()).sort();
    assert.deepEqual(pick(c.members), pick(x.members), `グループ ${id} の人ごと`);
  }
  const gs = (await call(A, "GET", "/api/mccall/ana-groups?fresh=1")).items;
  assert.deepEqual([[G1, 2], [G2, 1], [G3, 0]].map(([id]) => gs.find((x) => x.id === id).n), [2, 1, 0]); assert.equal(gs.at(-1).id, G3, "まだ配っていないものはうしろ");
  await assert.rejects(() => call(MORI.email, "GET", "/api/mccall/ana-groups"), /40[13]/); await assert.rejects(() => call(MORI.email, "GET", `/api/mccall/callstats?from=${r.from}&to=${r.to}`), /40[13]/);
  await assert.rejects(() => of(999999), /404/); await assert.rejects(() => call(MORI.email, "GET", `/api/mccall/listana?group=${G1}`), /40[13]/);
});
await t("管理者でない人は見られない", async () => {
  await assert.rejects(() => call(MORI.email, "GET", "/api/mccall/listana"), /40[13]/);
});

// ---------- 重さ（現場の量：リード3万・記録5万・30人） ----------
await t("重さ：数え直し（裏で1回）・覚えた答えを30人が同時に開く・まとめる関数", async () => {
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data)
    SELECT $1, 'csv', 'p' || i, '株式会社 重さ' || i, '03-1' || lpad(i::text, 7, '0'),
      jsonb_build_object('numberOfEmployees', (ARRAY['20','80','150','500','1200',''])[1 + i % 6]) FROM generate_series(1, $2::int) i`, [L1, SCALE.leads]);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, biz, caller, reach, outcome, reason, created_at)
    SELECT l.id, $1, 'MOCHICA', 'u' || (i % $3) || '@test.local', CASE WHEN i % 7 = 0 THEN 'person' ELSE 'gate' END,
      CASE WHEN i % 97 = 0 THEN 'apo' WHEN i % 13 = 0 THEN 'reject' ELSE 'absent' END, CASE WHEN i % 13 = 0 THEN '今は必要ない' END, now() - ((i % 85) || ' days')::interval
    FROM generate_series(1, $2::int) i JOIN mc_call_leads l ON l.src_key = 'p' || (1 + i % $4)`, [L1, SCALE.history, SCALE.users, SCALE.leads]);
  //   グループ30個・1個400社（1.2万社を配った）
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data) SELECT $1, 'bales', 'LK|w' || i, '株式会社 配' || i, '03-2' || lpad(i::text, 7, '0'), '{}' FROM generate_series(1, 12000) i`, [L1]);
  await q(`INSERT INTO mc_cut_saved (name, filters) SELECT '重さグループ' || i, '{"q":"配"}'::jsonb FROM generate_series(1, 30) i`);
  await q(`INSERT INTO mc_grp_push (group_id, name, n, at) SELECT id, name, 400, now() - interval '80 days' FROM mc_cut_saved WHERE name LIKE '重さグループ%'`);
  await q(`INSERT INTO mc_grp_push_rows (push_id, list_key, row_key, member) SELECT p.id, 'LK', 'w' || ((p.rn - 1) * 400 + i), '森' FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM mc_grp_push WHERE name LIKE '重さグループ%') p, generate_series(1, 400) i`);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, biz, caller, reach, outcome, created_at) SELECT l.id, $1, 'MOCHICA', 'u' || (l.id % 30) || '@test.local', 'gate', 'absent', now() - interval '5 days' FROM mc_call_leads l WHERE l.src_key LIKE 'LK|w%'`, [L1]);
  // 数え直しは30分に1回・裏で回る。PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では入らない）。全体の時間で見る
  const r = await perf(`数え直し（記録${SCALE.history}・リード${SCALE.leads}・${SCALE.users}人）`, ana, { ms: 90000, block: 60000, runs: 1 });
  assert.ok(r.tot.calls >= SCALE.history);
  await perf(`覚えた答えを${SCALE.users}人が同時に開く`, () => Promise.all(Array.from({ length: SCALE.users }, () => call(A, "GET", "/api/mccall/listana"))), { ms: 3000, block: 200 });
  const wg = r.groups.find((x) => /^重さグループ/.test(x.name)); assert.equal(wg.calls, 400);
  await perf("グループを選ぶ（数え直さない）", () => call(A, "GET", `/api/mccall/listana?group=${wg.id}`), { ms: 300, block: 100 });
  const sp = `from=${r.from}&to=${r.to}`;
  const c0 = await perf(`「人」の数え直し（記録${SCALE.history}・全体）`, () => call(A, "GET", `/api/mccall/callstats?${sp}&fresh=1`), { ms: 30000, block: 20000, runs: 1 }); assert.equal(c0.tot.calls, r.tot.calls);
  const c1 = await perf("「人」の数え直し（グループ1個・400社）", () => call(A, "GET", `/api/mccall/callstats?${sp}&group=${wg.id}&fresh=1`), { ms: 8000, block: 8000, runs: 1 }); assert.equal(c1.tot.calls, 400);
  const gl = await perf("分析の欄のグループの一覧（配った1.2万社）", () => call(A, "GET", "/api/mccall/ana-groups?fresh=1"), { ms: 8000, block: 8000, runs: 1 }); assert.equal(gl.items.find((x) => x.id === wg.id).n, 400);
  await perf(`覚えた「人」の答えを${SCALE.users}人が同時に開く`, () => Promise.all(Array.from({ length: SCALE.users }, () => call(A, "GET", `/api/mccall/callstats?${sp}`))), { ms: 3000, block: 300 });
  const { summarize } = await import(pathToFileURL(path.join(ROOT, "server", "mclistana.js")).href);
  const rows = Array.from({ length: SCALE.history }, (_, i) => ({ lead: i % SCALE.leads, who: "u" + (i % SCALE.users), calls: 1, conn: i % 7 === 0 ? 1 : 0, apo: 0, rej: 0 }));
  const attrs = new Map(Array.from({ length: SCALE.leads }, (_, i) => [i, { list: "L" + (i % 40), source: "S" + (i % 9), person: i % 2 ? "判明している" : "分からない", emp: "30〜99人", gyokai: "G" + (i % 20), competitor: "なし", hires: "6〜10名" }]));
  await perf(`まとめる関数（${SCALE.history}組）`, () => summarize({ rows, attrs }), { ms: 2000, block: 50 });
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
