// リードのデータ充足率を100%にする仕組み（server/mcfill.js・mccuts.js の充足の印）の試験（2026-11-30 福井さん Item 15）
//
// 何を確かめるか：
//   A. 決まり（DB なし）：画面から来た答えのそろえ方・ヒアリングと足した値への分け方・数え上げ・自動で埋める値（人の値は上書きしない）・
//      架電で聞く質問は最大2問でアポに効く順・SF に書き戻す候補（ATS なし・LINE・採用対象）・AI は既定で止まっている
//   B. 本物のサーバーと手元の DB：充足率（かけるリストだけ数える・保管のリストは外す・決まりで必ず埋まる切り口は空にならない）・
//      架電画面の質問（担当でない人は見られない）・答えを入れると数え直した値に出る・「採用予定なし」は確認済みで無し・
//      埋める作業の一覧（分からなかったは14日出さない）・切り口の「未確認」で絞る・夜の処理（控えが残る）・Web 調べが動いているときだけ「自動で調べ中」・
//      外には1回もつながらない（AI も SF も呼ばない）
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから動かす。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（dev/demo など）> node dev/mcfill_test.mjs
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
const outside = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  outside.push(url.hostname);
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_NIGHT_OFF: "1",   // この試験は時刻に関係なく回す（重い処理を夜の窓だけにする決まりは dev/mcnight_test.mjs で確かめる）
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); }
}

// ====================== A. 決まり（DB なし） ======================
const F = await import(pathToFileURL(path.join(ROOT, "server", "mcfill.js")).href);
const SFF = await import(pathToFileURL(path.join(ROOT, "server", "mcsffill.js")).href);
await t("A1 答えのそろえ方（月・人数・複数・選択・名前。合わない値は入れない）", () => {
  assert.equal(F.cleanAnswer("when", "4月"), "4月");
  assert.equal(F.cleanAnswer("when", "13月"), null);
  assert.equal(F.cleanAnswer("hires", "5名"), 5);
  assert.equal(F.cleanAnswer("hires", "0"), "採用予定なし");
  assert.equal(F.cleanAnswer("hires", "採用予定なし"), "採用予定なし");
  assert.deepEqual(F.cleanAnswer("segments", ["中途", "新卒", "社長"]), ["新卒", "中途"]);
  assert.deepEqual(F.cleanAnswer("segments", ["新卒", "採用していない"]), ["採用していない"]);
  assert.equal(F.cleanAnswer("competitor", "利用していない"), "利用していない");
  assert.equal(F.cleanAnswer("competitor", "たぶん"), null);
  assert.equal(F.cleanAnswer("pref", "大阪府"), "大阪府");
  assert.equal(F.cleanAnswer("pref", "大阪"), null);
  assert.equal(F.cleanAnswer("nokey", "x"), null);
});
await t("A2 ヒアリングと足した値への分け方（採用対象は困りごとを残してほしい人に入れる・採用予定なしは足した値）", () => {
  const a = F.answerPatch("segments", ["新卒", "中途"], { need: "困りごと：応募が少ない／ほしい人：高卒" });
  assert.equal(a.h.need, "困りごと：応募が少ない／ほしい人：新卒・中途");
  const b = F.answerPatch("hires", "採用予定なし"); assert.deepEqual(b.h, {}); assert.equal(b.f.hires, "採用予定なし");
  const c = F.answerPatch("hires", 12); assert.equal(c.h.target, 12);
  const d = F.answerPatch("gyoshu", "金属加工業"); assert.equal(d.f.gyoshu, "金属加工業"); assert.ok(d.f._gyokai);
});
await t("A3 数え上げ（全体・今日の100件・リスト・メンバー）と充足率＝（分かる＋確認済みで無し）÷ 全部", () => {
  const C = [{ k: "x" }, { k: "y" }];
  const v = F.aggregate([{ list_id: 1, who: "a", today: true, st: "kn", n: 3 }, { list_id: 2, who: "", today: false, st: "uu", n: 1 }, { list_id: 1, who: "a", today: false, st: "ka", n: 2 }], C, new Map([[1, "L1"]]));
  assert.equal(v.total.n, 6); assert.equal(v.today.n, 3);
  assert.deepEqual(v.total.by.x, [5, 0, 0, 1]); assert.deepEqual(v.total.by.y, [0, 3, 2, 1]);
  assert.equal(F.rateOf(v.total, C), 8 / 12);
  assert.equal(v.lists.find((x) => x.id === 1).name, "L1"); assert.equal(v.members.find((x) => x.who === "（担当なし）").n, 1);
});
await t("A4 自動で埋める：元のデータの値・人が入れた値にはさわらない／マイナビの業種 → 企業調査の事業内容・所在地", () => {
  const now = "2026-11-30T00:00:00.000Z";
  const f1 = F.autoOf({ seg: {}, research: { biz: "金属部品の製造", location: "京都府京都市下京区" }, mn: { status: "listed", industry: "機械・金属" }, fill: null }, now);
  assert.equal(f1.gyoshu.v, "機械・金属"); assert.equal(f1.gyoshu.by, "auto"); assert.equal(f1.pref.v, "京都府");
  assert.equal(F.autoOf({ seg: { gyoshu: "IT", gyokai: "情報通信業", pref: "東京都" }, research: { biz: "製造", location: "大阪府" } }, now), null);
  const f3 = F.autoOf({ seg: {}, research: { location: "大阪府大阪市" }, fill: { pref: { v: "兵庫県", by: "human" } } }, now);
  assert.equal(f3 === null || f3.pref.v === "兵庫県", true, "人が選んだ都道府県は自動の値で上書きしない");
});
await t("A5 架電の質問は最大2問・アポに効く順（選考開始 → 採用人数 → 採用区分…）・分かっている項目は聞かない", () => {
  const st = { when: "k", hires: "u", segments: "a", competitor: "u", line: "u", mynavi: "u" };
  assert.deepEqual(F.pickAsks(st).map((x) => x.k), ["hires", "segments"]);
  assert.equal(F.pickAsks({ when: "k", hires: "n" }).length, 0);
  assert.equal(F.CALL_MAX, 2);
});
await t("A6 SF に書き戻す候補：ATS は使っていないときだけ・LINE・採用対象（新卒＋中途）", () => {
  const c = SFF.readInputs({ hearing: { ats: "利用していない", line: "利用している", need: "ほしい人：新卒・中途" } });
  const by = Object.fromEntries(c.map((x) => [x.api, x.value]));
  assert.equal(by.ATS__c, "無し"); assert.equal(by.Line_Implementation__c, "あり"); assert.deepEqual(by.recruting_type__c, ["新卒＋中途"]);
  assert.equal(SFF.readInputs({ hearing: { ats: "利用している" } }).some((x) => x.api === "ATS__c"), false, "名前が分からないので書かない");
});
await t("A7 AI は既定で止まっている（MCCALL_FILL_AI=1 のときだけ）・AI の答えは決まった値にそろえる", () => {
  assert.equal(F.aiOn(), false);
  assert.deepEqual(F.aiClean({ when: "4月", target: "10", segments: ["新卒", "?"], competitor: "x", line: "利用していない" }), { when: "4月", hires: 10, segments: ["新卒"], line: "利用していない" });
});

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
await call(A, "GET", "/api/mochica/bales/lists");   // リスト管理の表を作らせる
await call(A, "GET", "/api/mccall/cutweb");         // Web 調べの表を作らせる（止めたまま）
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('充足 試験','{}') RETURNING id`)).rows[0].id;
const LS = (await q(`INSERT INTO mc_call_lists (name, members, stock) VALUES ('保管 試験','{}',true) RETURNING id`)).rows[0].id;
const lead = async (list, key, company, phone, data = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data) VALUES ($1,'csv',$2,$3,$4,$5) RETURNING id`, [list, key, company, phone, JSON.stringify(data)])).rows[0].id;
const X1 = await lead(L1, "f1", "株式会社充足製作所", "06-1234-5678");
const X2 = await lead(L1, "f2", "株式会社住所あり", "03-1111-2222", { 住所: "東京都千代田区丸の内1-1", 業種: "ソフトウェア" });
const X3 = await lead(L1, "f3", "株式会社三番目", "052-111-2222");
await lead(LS, "f4", "株式会社保管だけ", "011-111-2222");
await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 属性（seg）を計算させる
const stats = async () => call(A, "GET", "/api/mccall/fill/stats?fresh=1");
const by = (s, k) => s.total.by[k];

let s0;
await t("B1 充足率はかけるリストだけ数える（保管のリストは外す）・どの切り口も件数がそろう・AI は止まっている", async () => {
  s0 = await stats();
  assert.equal(s0.total.n, 3);
  assert.ok(s0.rate > 0 && s0.rate < 1, `充足率 ${s0.rate}`);
  assert.ok(s0.cuts.length >= 18, `切り口 ${s0.cuts.length}`);
  for (const c of s0.cuts) assert.equal(by(s0, c.k).reduce((a, x) => a + x, 0), 3, c.k);
  assert.equal(s0.ai, false);
});
await t("B2 決まりで値が決まる切り口（リードソース・リードステージ・ホット度・前回の結果）は未確認を作らない", async () => {
  for (const k of ["source", "stage", "hot", "lastResult", "followup", "last"]) assert.deepEqual(by(s0, k).slice(2), [0, 0], k);
  //   SF にリードが無い会社は、失注理由・失注の次回日・採用イベントを「確かめた結果、無い」とする
  for (const k of ["lost", "lostNext", "event"]) assert.equal(by(s0, k)[3] + by(s0, k)[2], 0, k);
});
await t("B3 Web 調べを止めているときは「自動で調べ中」にしない（待っても埋まらないので人が確かめる側）", async () => {
  await q(`UPDATE mc_call_leads SET research_at = now(), research = '{"status":"ok"}'::jsonb WHERE list_id = $1`, [L1]);
  await q(`INSERT INTO mc_mynavi (ckey, data) SELECT DISTINCT seg->>'ckey', '{"status":"error"}'::jsonb FROM mc_call_leads WHERE list_id = $1 ON CONFLICT DO NOTHING`, [L1]).catch(() => {});
  const s = await stats();
  assert.equal(by(s, "line")[2], 0, "Web 調べが止まっていて企業調査も済んだら、自動で調べ中ではない");
  await q(`INSERT INTO mc_cut_web_ctl (id, on_, by_user) VALUES (1, true, '試験') ON CONFLICT (id) DO UPDATE SET on_ = true`);
  const s2 = await stats();
  assert.ok(by(s2, "line")[2] > 0, "Web 調べが動いていれば、まだ調べていない会社は自動で調べ中");
  await q(`UPDATE mc_cut_web_ctl SET on_ = false WHERE id = 1`);
});
let ask;
await t("B4 架電画面の質問：最大2問・選考開始時期が先・担当でない人は見られない", async () => {
  ask = await call(A, "GET", `/api/mccall/leads/${X1}/fill-ask`);
  assert.ok(ask.items.length >= 1 && ask.items.length <= 2);
  assert.equal(ask.items[0].k, "when");
  const ng = await call(U, "GET", `/api/mccall/leads/${X1}/fill-ask`, null, { ok: false });
  assert.equal(ng.status, 403);
});
await t("B5 架電で答えを入れると、ヒアリングに入り、数え直すと分かっている側に移る・だれが入れたかが残る", async () => {
  const before = by(await stats(), "when")[0];
  const r = await call(A, "POST", `/api/mccall/leads/${X1}/fill`, { k: "when", v: "4月", via: "call" });
  assert.equal(r.hearing.when, "4月");
  assert.equal(by(await stats(), "when")[0], before + 1);
  const lg = (await q(`SELECT k, v, via, by_user FROM mc_fill_log WHERE lead_id = $1`, [X1])).rows;
  assert.deepEqual(lg.map((x) => [x.k, x.v, x.via, x.by_user]), [["when", "4月", "call", A]]);
  const again = await call(A, "GET", `/api/mccall/leads/${X1}/fill-ask`);
  assert.equal(again.items.some((x) => x.k === "when"), false, "聞けた項目は二度聞かない");
});
await t("B6 「採用予定なし」「採用していない」は確認済みで無し（値として持つ）・合わない値は断る", async () => {
  const b = by(await stats(), "hires")[1];
  await call(A, "POST", `/api/mccall/leads/${X2}/fill`, { k: "hires", v: "採用予定なし", via: "task" });
  await call(A, "POST", `/api/mccall/leads/${X2}/fill`, { k: "segments", v: ["採用していない"], via: "task" });
  const s = await stats();
  assert.equal(by(s, "hires")[1], b + 1);
  assert.ok(by(s, "segments")[1] >= 1);
  const bad = await call(A, "POST", `/api/mccall/leads/${X2}/fill`, { k: "when", v: "そのうち" }, { ok: false });
  assert.equal(bad.status, 400);
});
await t("B7 人が入れた値は、自動で埋める処理（夜・取り込みのあと）で上書きしない", async () => {
  await call(A, "POST", `/api/mccall/leads/${X3}/fill`, { k: "pref", v: "兵庫県", via: "task" });
  await q(`UPDATE mc_call_leads SET research = '{"status":"ok","location":"大阪府大阪市北区"}'::jsonb WHERE id = $1`, [X3]);
  await F.autoFill({ leadIds: [X3] });
  const f = (await q(`SELECT fill FROM mc_call_leads WHERE id = $1`, [X3])).rows[0].fill;
  assert.equal(f.pref.v, "兵庫県"); assert.equal(f.pref.by, "human");
  const cut = await call(A, "POST", "/api/mccall/cuts", { filters: { q: "株式会社三番目" } });
  const pref = cut.cuts.find((c) => c.k === "pref").items.find((x) => x.n > 0);
  assert.equal(pref.v, "兵庫県", "切り口にも人の値が出る");
});
await t("B8 埋める作業の一覧：自動では分からない項目だけ・「分からなかった」は出さない・だれが何件か数える", async () => {
  const j = await call(A, "GET", "/api/mccall/fill/tasks?limit=20");
  assert.ok(j.items.length >= 1);
  const it = j.items.find((x) => x.id === X3) || j.items[0];
  assert.ok(it.missing.length >= 1);
  const k = it.missing[0].k;
  await call(A, "POST", `/api/mccall/leads/${it.id}/fill`, { k, skip: true });
  const j2 = await call(A, "GET", "/api/mccall/fill/tasks?limit=20");
  const it2 = j2.items.find((x) => x.id === it.id);
  assert.equal(!!(it2 && it2.missing.some((m) => m.k === k)), false, "分からなかった項目は14日出さない");
  const me = j2.who.find((w) => w.who === A); assert.ok(me && me.week >= 3 && me.skip === 1, JSON.stringify(me));
  const u = await call(U, "GET", "/api/mccall/fill/tasks");
  assert.deepEqual(u.items, [], "担当のリストが無い人には出さない");
});
await t("B9 切り口の「未確認」で絞ると、その切り口が未確認のかけるリストの会社だけが一覧に出る", async () => {
  const s = await stats(); const b = by(s, "competitor");
  const d = await call(A, "POST", "/api/mccall/cuts", { filters: { fillU: "competitor", fillCall: true } });
  assert.equal(d.total, b[2] + b[3]);
});
await t("B10 夜の処理（今すぐ回す）：充足率の控えが1日1行残る・外には1回もつながらない", async () => {
  const r = await call(A, "POST", "/api/mccall/fill/run");
  assert.ok(r.rate > 0); assert.equal(r.n, 3);
  const d = (await q(`SELECT count(*)::int AS n FROM mc_fill_daily`)).rows[0].n; assert.equal(d, 1);
  const s = await call(A, "GET", "/api/mccall/fill/stats"); assert.ok(s.hist.length === 1);
  const ng = await call(U, "POST", "/api/mccall/fill/run", null, { ok: false }); assert.equal(ng.status, 403);
  assert.deepEqual(outside.filter((h) => /generativelanguage|salesforce|groq|anthropic|openai/.test(h)), [], `外へ：${outside.join(",")}`);
});

console.log(`\n${n}件 ok・${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
