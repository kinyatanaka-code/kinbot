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

// 2026-12-14 福井さん：従業員数は文中の最初の数ではなく、「従業員」などの語・「名」「人」に付いた数だけで帯にする
const BAND = await import(pathToFileURL(path.join(ROOT, "server", "mcmodel_band.js")).href);
const EMP_CASES = [
  ["2020年設立・従業員50名", 50, "30〜99人"], ["2020年設立", null, null], ["2020", 2020, "1000人以上"], ["120名", 120, "100〜299人"], ["約1,200名", 1200, "1000人以上"],
  ["50～100人未満", 50, "30〜99人"], ["50-99名", 50, "30〜99人"], ["～50人未満", null, null], ["～20人未満", null, "1〜29人"], ["50人未満", null, null],
  ["従業員数（2024年4月1日現在）120名", 120, "100〜299人"], ["〒100-0001 東京都 30名", 30, "30〜99人"], ["03-1234-5678", null, null],
  ["資本金5,000万円 従業員数 単体1,234名 連結5,678名", 1234, "1000人以上"], ["役員5名 従業員100名", 100, "100〜299人"], ["設立1990年 資本金1000万円", null, null],
  ["5020244名", null, null], ["１３人", 13, "1〜29人"], ["名古屋本社 30名", 30, "30〜99人"], ["不明", null, null], ["", null, null], ["100～300", 100, "100〜299人"],
  // 「名」「人」が無くても「従業員数」などの語のすぐ後の数は読む・「約」の付いた幅（2026-12-14 本番で読めなくなった書き方）
  ["約2,800～3,000名", 2800, "1000人以上"], ["従業員数：50", 50, "30〜99人"], ["従業員数 50（うちパート20名）", 50, "30〜99人"], ["社員数(2024年4月) 35", 35, "30〜99人"],
  ["従業員数 50～100", 50, "30〜99人"], ["従業員数（2024年4月）：５０", 50, "30〜99人"], ["社員数：１２．５％", null, null], ["従業員の皆様へ3つの約束", null, null], ["従業員数2020年4月現在", null, null], ["従業員数 12.5%増", null, null],
];
await t("A8 従業員数の読み方：年・資本金・電話・郵便番号の数は使わず、語・「名」「人」に付いた数だけ（読めなければ分からない）", () => {
  for (const [v, n, band] of EMP_CASES) { assert.equal(BAND.empNum(v), n, v); assert.equal(BAND.empBand(v), band, v); }
  assert.equal(BAND.empSmall99("2020年設立・従業員50名"), true); assert.equal(BAND.empSmall99("50人未満"), true); assert.equal(BAND.empSmall99("2020年設立"), null);
});
await t("A9 マイナビの一覧：社名の分からない会社の数を残す（開いて分かった会社・ページが無い会社だけ減らす。読めなかった会社は残す）", async () => {
  const { collect } = await import(pathToFileURL(path.join(ROOT, "server", "mcmediacollect.js")).href);
  const { ADAPTERS } = await import(pathToFileURL(path.join(ROOT, "server", "mcmediaads.js")).href);
  const B = "https://job.mynavi.jp";
  const loc = (id) => `<url><loc>${B}/28/pc/search/corp${id}/outline.html</loc></url>`;
  const pages = {
    [`${B}/robots.txt`]: [404, ""], [`${B}/sitemap_2028_corp.xml`]: [200, `<urlset>${[999999901, 999999902, 999999903, 999999904].map(loc).join("")}</urlset>`], [`${B}/sitemap_2027_corp.xml`]: [200, "<urlset></urlset>"],
    [`${B}/28/pc/search/corp999999901/outline.html`]: [200, "<h1>株式会社試験一</h1><p>本社 東京都千代田区</p>"],
    [`${B}/28/pc/search/corp999999902/outline.html`]: [404, ""],
    [`${B}/28/pc/search/corp999999903/outline.html`]: [403, ""],
    [`${B}/28/pc/search/corp999999904/outline.html`]: [200, "<h1>ページが見つかりません</h1>"],
  };
  const fake = async (url) => { const [status, body] = pages[String(url)] || [404, ""]; return new Response(body, { status }); };
  const got = [];
  const r = await collect({ ...ADAPTERS["job-mynavi"], delayMs: 0 }, { fetchImpl: fake, onItem: async (it) => { got.push(it.name); } });
  assert.deepEqual(got, ["株式会社試験一"]);
  assert.equal(r.unknown, 1, "403 で読めなかった会社だけが社名の分からない会社として残る");
  //   回ごとの記録（2026-12-14）：初めの社名の分からない会社の数・開いて社名が分かった数・ページが消えていた数
  assert.deepEqual(r.names, { start: 4, named: 1, gone: 2 });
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
const stats = async () => call(A, "GET", "/api/mccall/fill/stats?fresh=1&wait=1");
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
  assert.ok(!Object.keys(s.why.hires || {}).some((w) => /Web 調べの順番待ち/.test(w)), JSON.stringify(s.why.hires));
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
// 2026-12-14 福井さん「新卒媒体・マイナビ情報・従業員数・採用人数の充足を100%に」
await t("B11 新卒媒体：マイナビの一覧の社名がそろうまでは、突き合わせ済みで見つからない会社も確認済みで無しにしない（自動で調べ中）", async () => {
  const mn = { st: "有", basis: "社名が一致", media: [{ id: "job-mynavi", name: "マイナビ", grad: "28卒", url: "https://job.mynavi.jp/28/pc/search/corp1/outline.html" }] };
  await q(`UPDATE mc_call_leads SET newgrad = $2::jsonb WHERE id = $1`, [X1, JSON.stringify(mn)]);
  await q(`UPDATE mc_call_leads SET newgrad = '{"st":null}'::jsonb WHERE id = $1`, [X2]);
  await q(`UPDATE mc_call_leads SET newgrad = NULL WHERE id = $1`, [X3]);
  await q(`DELETE FROM mc_mynavi`).catch(() => {});
  const s = await stats();
  //   2026-12-14：マイナビの一覧に社名の分からない会社が残っているか分からない（数を残した回が無い）ので、X2 は確認済みで無しにしない
  assert.deepEqual(by(s, "newgrad"), [1, 0, 2, 0]);
  assert.deepEqual(by(s, "newgradMedia"), [1, 0, 2, 0]);
  //   マイナビの一覧をまだ最後まで読めていなければ、載っていない会社も「掲載なし」にしない（自動で調べ中）
  assert.deepEqual(by(s, "mynavi"), [1, 0, 2, 0]);
  assert.ok(s.why && s.why.newgrad, "残りの理由が数えられている");
});
await t("B12 マイナビ掲載：マイナビの一覧を読み終えていれば、突き合わせ済みで載っていない会社は確認済みで無し", async () => {
  //   読めた件数が少ない回は「読み終えた」に数えない
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n) VALUES ('job-mynavi', 'aborted', now(), 5000)`);
  assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 2, 0], "5000社しか読めていない回では決めない");
  //   3万社以上を読めた回でも、社名の分からない会社の数を残していなければ（この直しの前の回）決めない
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n) VALUES ('job-mynavi', 'aborted', now(), 32086)`);
  assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 2, 0], "社名の分からない会社の数が分からない回では決めない");
  //   社名の分からない会社が残っている（1,600社）うちは、載っていない会社も掲載なしにしない（自動で調べ中）。新卒媒体も同じ
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n, unknown) VALUES ('job-mynavi', 'aborted', now(), 32086, 1600)`);
  const sU = await stats();
  assert.deepEqual(by(sU, "mynavi"), [1, 0, 2, 0], "社名の分からない会社が残っている");
  assert.deepEqual(by(sU, "newgrad"), [1, 0, 2, 0]);
  assert.ok(Object.keys(sU.why.mynavi).some((w) => /社名の分からない会社が残っている（1600社/.test(w)), JSON.stringify(sU.why.mynavi));
  //   2026-12-16（決定3）：1晩の社数は、社名読みを先にしている間の見込み（250〜290社）。前の「毎晩約300社」は分け合っていた実際（60〜70社）と合わなかった
  assert.ok(Object.keys(sU.why.mynavi).some((w) => /1晩およそ250〜290社/.test(w) && !/300社/.test(w)), JSON.stringify(sU.why.mynavi));
  assert.ok(Object.keys(sU.why.newgrad).some((w) => /社名の分からない会社/.test(w)), JSON.stringify(sU.why.newgrad));
  //   2026-12-14 の案：残りが一覧の MCCALL_MYNAVI_UNKNOWN_PCT ％以下なら言い切る（既定0。決めるのはオーナー）
  process.env.MCCALL_MYNAVI_UNKNOWN_PCT = "0.5";
  assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 2, 0], "1,600社（一覧の約4.7％）は 0.5％を超えるので言い切らない");
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n, unknown) VALUES ('job-mynavi', 'aborted', now(), 32086, 100)`);
  assert.deepEqual(by(await stats(), "mynavi"), [1, 1, 1, 0], "100社（一覧の約0.3％）は 0.5％以下なので言い切る");
  process.env.MCCALL_MYNAVI_UNKNOWN_PCT = "50";
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n, unknown) VALUES ('job-mynavi', 'aborted', now(), 32086, 1600)`);
  assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 2, 0], "2％より上にはできない");
  process.env.MCCALL_MYNAVI_UNKNOWN_PCT = "0";
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n, unknown) VALUES ('job-mynavi', 'aborted', now(), 32086, 100)`);
  assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 2, 0], "0 を入れると1社でも残れば言い切らない");
  delete process.env.MCCALL_MYNAVI_UNKNOWN_PCT;
  assert.deepEqual(by(await stats(), "mynavi"), [1, 1, 1, 0], "既定（0.5％）では100社（約0.3％）は言い切る");
  //   毎朝の「中断」で終わる回でも、3万社以上を読めていて社名の分からない会社が0なら、載っていない会社は掲載なし（確認済みで無し）
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n, unknown) VALUES ('job-mynavi', 'aborted', now(), 32086, 0)`);
  //   そのあとサーバーの入れ替わりで切れた回（数が無い）は飛ばして、数を残した最後の回で見る
  await q(`INSERT INTO mc_media_runs (media, status, finished_at, n) VALUES ('job-mynavi', 'aborted', now(), 33000)`);
  const s = await stats();
  assert.deepEqual(by(s, "mynavi"), [1, 1, 1, 0]);
  assert.deepEqual(by(s, "newgrad"), [1, 1, 1, 0]);
  assert.deepEqual(by(s, "newgradMedia"), [1, 1, 1, 0]);
  await q(`UPDATE mc_call_leads SET newgrad = '{"st":null,"note":"同じ名前の会社が複数の都道府県で載っている（東京都・大阪府）"}'::jsonb WHERE id = $1`, [X2]);
  const s2 = await stats();
  assert.deepEqual(by(s2, "mynavi"), [1, 0, 1, 1], "同名の別会社かもしれない会社は人が確かめる側");
  assert.ok(Object.keys(s2.why.mynavi).some((w) => /同名の別会社/.test(w)), JSON.stringify(s2.why.mynavi));
  //   2026-12-25：どの媒体の同名か（amb）が残っていて、マイナビが入っていなければ、マイナビは「掲載なし」。マイナビが入っていれば今までどおり確かめる側
  const amb = (a) => q(`UPDATE mc_call_leads SET newgrad = $2::jsonb WHERE id = $1`, [X2, JSON.stringify({ st: null, note: "同じ名前の会社が載っているが所在地が違う（東京都）", amb: a })]);
  await amb(["onecareer"]); const s3 = await stats();
  assert.deepEqual(by(s3, "mynavi"), [1, 1, 1, 0], "マイナビには同名の会社も無い"); assert.deepEqual(by(s3, "newgradMedia"), [1, 0, 1, 1], "媒体のほうは決まらないまま");
  await amb(["job-mynavi", "onecareer"]); assert.deepEqual(by(await stats(), "mynavi"), [1, 0, 1, 1]);
  //   短い社名：突き合わせた印（sc）が無い古い判定は未確認のまま／印があって同名が無ければ「無し」／同名があって確かめられなければ未確認
  const ck0 = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [X2])).rows[0].k;
  const short = async (ng) => { await q(`UPDATE mc_call_leads SET seg = jsonb_set(seg, '{ckey}', '"共和"'), newgrad = $2::jsonb WHERE id = $1`, [X2, JSON.stringify(ng)]); return stats(); };
  const o = await short({ st: null }); assert.deepEqual([by(o, "mynavi"), by(o, "newgrad"), by(o, "newgradMedia")], [[1, 0, 1, 1], [1, 0, 1, 1], [1, 0, 1, 1]]);
  const z = await short({ st: null, sc: true }); assert.deepEqual([by(z, "mynavi"), by(z, "newgrad"), by(z, "newgradMedia")], [[1, 1, 1, 0], [1, 1, 1, 0], [1, 1, 1, 0]]);
  const n2 = await short({ st: null, sc: true, note: "社名が短く（2文字以下）…", amb: ["job-mynavi"] }); assert.deepEqual([by(n2, "mynavi"), by(n2, "newgrad"), by(n2, "newgradMedia")], [[1, 0, 1, 1], [1, 0, 1, 1], [1, 0, 1, 1]]);
  for (const k of ["mynavi", "newgrad", "newgradMedia"]) assert.ok(Object.keys(n2.why[k]).some((w) => /電話・Web が一致せず/.test(w)), k + JSON.stringify(n2.why[k]));
  await q(`UPDATE mc_call_leads SET seg = jsonb_set(seg, '{ckey}', to_jsonb($2::text)) WHERE id = $1`, [X2, ck0]);
  await q(`UPDATE mc_call_leads SET newgrad = '{"st":null}'::jsonb WHERE id = $1`, [X2]);
});
await t("B13 従業員数：切り口に入り、帯に分ける・調べ（mc_size）が終わるまでは自動で調べ中・終わって無ければ自動では分からない", async () => {
  await q(`UPDATE mc_call_leads SET research = COALESCE(research, '{}'::jsonb) || '{"employees":"約1,200名"}'::jsonb WHERE id = $1`, [X1]);
  let s = await stats();
  assert.ok(s.cuts.some((c) => c.k === "emp"), "従業員数の切り口");
  assert.deepEqual(by(s, "emp"), [1, 0, 2, 0]);
  const cut = await call(A, "POST", "/api/mccall/cuts", { filters: { q: "株式会社充足製作所" } });
  assert.equal(cut.cuts.find((c) => c.k === "emp").items.find((x) => x.n > 0).v, "1000人以上");
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcsize.js")).href);
  const ck = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [X2])).rows[0].k;
  await q(`INSERT INTO mc_size (ckey, company, tried, v, at, next_at) VALUES ($1, '株式会社住所あり', '{"tried":["gBizINFO","Web検索（従業員数）"]}'::jsonb, $2, now(), now() + interval '30 days')`, [ck, S.SIZE_V]);
  s = await stats();
  assert.deepEqual(by(s, "emp"), [1, 0, 1, 1]);
  assert.ok(Object.keys(s.why.emp).some((w) => /見つからない/.test(w)), JSON.stringify(s.why.emp));
});
await t("B14 同じ会社（会社の番号）のほかの行の値を読む（写さない）", async () => {
  await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS row_id BIGINT`);
  await q(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS id BIGINT`);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, id) VALUES ('t11', 'r1', '{"numberOfEmployees":"350"}'::jsonb, 9101), ('t11', 'r3', '{}'::jsonb, 9103)`);
  await q(`UPDATE mc_call_leads SET row_id = 9103 WHERE id = $1`, [X3]);
  await q(`INSERT INTO mc_company_row (row_id, company_id) VALUES (9101, 77), (9103, 77)`);
  const s = await stats();
  assert.deepEqual(by(s, "emp"), [2, 0, 0, 1], "X3 は同じ会社の行の 350名で分かる");
  const r = (await q(`SELECT research->>'employees' AS e FROM mc_call_leads WHERE id = $1`, [X3])).rows[0];
  assert.equal(r.e, null, "値は写さない");
  await q(`UPDATE mc_call_leads SET row_id = NULL WHERE id = $1`, [X3]);
});
await t("B15 充足率の道具はすぐ返す：前に数えた値を返しながら裏で数え直す（building）", async () => {
  const t0 = Date.now();
  const r = await call(A, "GET", "/api/mccall/fill/stats?fresh=1");
  assert.ok(r.total && r.total.n === 3, "前の値がすぐ返る");
  assert.equal(r.building, true);
  assert.ok(Date.now() - t0 < 5000);
  const snap = (await q(`SELECT count(*)::int AS n FROM mc_fill_snap`)).rows[0].n; assert.ok(snap >= 1, "前の値が DB に残っている");
});
await t("B16 従業員数の読み方は JS と SQL で同じ（切り口・充足率は DB で数えるため）", async () => {
  for (const [v] of EMP_CASES) {
    const r = (await q(`SELECT ${BAND.empNumSql("x.t")} AS n, ${BAND.empBandSql("x.t")} AS b FROM (SELECT ${BAND.empNormSql("$1::text")} AS t) x`, [v])).rows[0];
    assert.equal(r.n == null ? null : Number(r.n), BAND.empNum(v), `数：${v}`);
    assert.equal(r.b, BAND.empBand(v), `帯：${v}`);
  }
});
await t("B17 従業員数：「2020年設立・従業員50名」は 30〜99人・人数の読めない値は分からない（調べに回る）・調べた値で置き換える", async () => {
  await q(`UPDATE mc_call_leads SET research = COALESCE(research, '{}'::jsonb) || '{"employees":"2020年設立・従業員50名"}'::jsonb WHERE id = $1`, [X1]);
  await q(`UPDATE mc_call_leads SET research = COALESCE(research, '{}'::jsonb) || '{"employees":"2020年設立"}'::jsonb WHERE id = $1`, [X2]);
  const cut = await call(A, "POST", "/api/mccall/cuts", { filters: { q: "株式会社充足製作所" } });
  assert.equal(cut.cuts.find((c) => c.k === "emp").items.find((x) => x.n > 0).v, "30〜99人", "前は 2020 を使って 1000人以上だった");
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcsize.js")).href);
  const ck2 = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [X2])).rows[0].k;
  //   値があっても人数として読めない会社は、調べる会社に選ばれる
  await q(`DELETE FROM mc_size WHERE ckey = $1`, [ck2]);
  const picked = await S.pickCompanies(50);
  assert.ok(picked.some((x) => x.k === ck2), "「2020年設立」だけの会社も調べに回る");
  //   調べて分かった値は、読めない research の値を置き換える（前の文は employeesWas に残す）
  await S.saveSize(ck2, "株式会社住所あり", { emp: { n: 80, src: "gBizINFO（国の法人情報）", url: "https://info.gbiz.go.jp/" }, hires: null, tried: ["gBizINFO"] });
  const r2 = (await q(`SELECT research->>'employees' AS e, research->>'employeesWas' AS w FROM mc_call_leads WHERE id = $1`, [X2])).rows[0];
  assert.deepEqual([r2.e, r2.w], ["80名", "2020年設立"]);
  //   読める値は置き換えない
  const ck1 = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [X1])).rows[0].k;
  await S.saveSize(ck1, "株式会社充足製作所", { emp: { n: 999, src: "gBizINFO（国の法人情報）", url: "https://info.gbiz.go.jp/" }, hires: null, tried: ["gBizINFO"] });
  assert.equal((await q(`SELECT research->>'employees' AS e FROM mc_call_leads WHERE id = $1`, [X1])).rows[0].e, "2020年設立・従業員50名");
});
await t("B18 入っている従業員数の読み直し：数字がつながった値（Web 調べ「50名（2024年4月現在）」→ 5020244）を直し、年に見える数を数える", async () => {
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcsize.js")).href);
  const ck3 = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [X3])).rows[0].k;
  await q(`INSERT INTO mc_cut_web (ckey, company, data) VALUES ($1, '株式会社三番目', '{"employees":"50名（2024年4月現在）"}'::jsonb) ON CONFLICT (ckey) DO UPDATE SET data = EXCLUDED.data`, [ck3]);
  await q(`INSERT INTO mc_size (ckey, company, emp, emp_text, emp_src, v, at, next_at) VALUES ($1, '株式会社三番目', 5020244, '5020244名', 'Web 調べ（公式サイトの会社概要）', $2, now(), now() + interval '90 days')
    ON CONFLICT (ckey) DO UPDATE SET emp = 5020244, emp_text = '5020244名', emp_src = 'Web 調べ（公式サイトの会社概要）'`, [ck3, S.SIZE_V]);
  await q(`UPDATE mc_call_leads SET research = COALESCE(research, '{}'::jsonb) || '{"employees":"5020244名","empBy":"Web 調べ（公式サイトの会社概要）"}'::jsonb WHERE id = $1`, [X3]);
  const v = await S.empRepair();
  assert.equal(v.size.fixed, 1); assert.equal(v.size.leadsFixed, 1);
  assert.equal((await q(`SELECT emp FROM mc_size WHERE ckey = $1`, [ck3])).rows[0].emp, 50);
  assert.equal((await q(`SELECT research->>'employees' AS e FROM mc_call_leads WHERE id = $1`, [X3])).rows[0].e, "50名");
  //   X1 の「2020年設立・従業員50名」は、前の読み方では年に見える数（2020）を使っていた
  assert.ok(v.leads.all.old_year >= 1 && v.leads.all.band_fixed >= 1, JSON.stringify(v.leads));
  //   もう一度回しても、直すものは無い
  assert.equal((await S.empRepair()).size.fixed, 0);
  const s = await stats();
  assert.ok(s.empCheck && s.empCheck.size, "充足率の道具が読み直しの結果を返す");
});

// ---- 通話の文字起こしから埋める（2026-12-15 福井さん。読むのは SHOBO の Claude・サーバーは AI を呼ばない）----
const TR = (lines) => JSON.stringify({ v: 2, lines: lines.map((text, i) => ({ who: i % 2 ? "先方" : "インサイド", text, t: i * 5 })) });
const trLog = async (leadId, { dur = 120, undone = false, lines = null } = {}) => (await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, rec, transcript, undone)
  VALUES ($1,$2,$3,'person','other',$4,$5,$6) RETURNING id`, [leadId, L1, U, JSON.stringify({ recId: `rec-${leadId}-${dur}-${undone}`, duration: dur }), lines ? TR(lines) : null, undone])).rows[0].id;
const TALK = ["お世話になっております、MOCHICA の件でお電話しました", "はい、人事の山田です。新卒の採用は毎年やっています",
  "来年の選考はいつ頃からですか", "6月から始めます。今年は3名くらい採りたいですね", "採用管理ツールは", "それはまだ使っていないです"];
let X4, G1;
await t("B19 文字起こしから埋める：一覧は管理者だけ・録音のある通話だけ（短い・取り消しは出さない）・埋めてよい項目と文字起こしを返す", async () => {
  X4 = await lead(L1, "f4", "株式会社文字起こし", "045-111-2222");
  G1 = await trLog(X4, { lines: TALK });
  await trLog(X4, { dur: 10, lines: TALK }); await trLog(X4, { undone: true, lines: TALK });
  assert.equal((await call(U, "GET", "/api/mccall/fill/transcript", null, { ok: false })).status, 403);
  const r = await call(A, "GET", "/api/mccall/fill/transcript?days=3");
  const mine = r.items.filter((x) => x.lead === X4);
  assert.equal(mine.length, 1, "短い通話・取り消した通話は出さない"); assert.equal(mine[0].log, G1);
  assert.ok(mine[0].transcript.includes("6月から始めます"));
  const ks = mine[0].ask.map((x) => x.k); assert.ok(ks.includes("when") && ks.includes("hires"), ks.join(","));
  assert.ok(mine[0].ask.find((x) => x.k === "when").opts.includes("6月"));
});
await t("B20 文字起こしから埋める：既定は下見で何も書かない・confirm で空いている項目だけ書く・合わない値と対象外の項目は書かない・二度読まない", async () => {
  const vals = { when: "6月", hires: "3名", segments: ["新卒"], competitor: "利用していない", line: "たぶん", mynavi: "掲載あり" };
  const d = await call(A, "POST", "/api/mccall/fill/transcript", { log: G1, values: vals });
  assert.equal(d.dry, true); assert.equal(d.plan.length, 4);
  assert.equal((await q(`SELECT hearing FROM mc_call_leads WHERE id=$1`, [X4])).rows[0].hearing, null, "下見では書かない");
  const w = await call(A, "POST", "/api/mccall/fill/transcript", { log: G1, values: vals, evidence: { when: "6月から始めます" }, confirm: true });
  assert.equal(w.n, 4); assert.deepEqual(w.skipped.map((x) => x.k).sort(), ["line", "mynavi"]);
  const h = (await q(`SELECT hearing FROM mc_call_leads WHERE id=$1`, [X4])).rows[0].hearing;
  assert.equal(h.when, "6月"); assert.equal(h.target, 3); assert.equal(h.ats, "利用していない"); assert.match(h.need, /新卒/);
  const lg = (await q(`SELECT DISTINCT via, by_user FROM mc_fill_log WHERE lead_id=$1`, [X4])).rows;
  assert.deepEqual(lg, [{ via: "transcript", by_user: "SHOBO AI" }], "だれが埋めたかは SHOBO AI（インサイドの件数に混ぜない）");
  assert.equal((await call(A, "GET", "/api/mccall/fill/transcript")).items.some((x) => x.log === G1), false, "読んだ通話は一覧に出ない");
  assert.equal((await call(A, "POST", "/api/mccall/fill/transcript", { log: G1, values: vals, confirm: true })).already, true);
  //   同じ会社の次の通話：すでに分かっている項目は書き換えない
  const G2 = await trLog(X4, { dur: 90, lines: TALK });
  const w2 = await call(A, "POST", "/api/mccall/fill/transcript", { log: G2, values: { when: "8月" }, confirm: true });
  assert.equal(w2.n, 0); assert.equal(w2.skipped[0].k, "when");
  assert.equal((await q(`SELECT hearing->>'when' AS w FROM mc_call_leads WHERE id=$1`, [X4])).rows[0].w, "6月");
  //   何も分からなかった通話も、confirm で印が付く
  assert.equal((await q(`SELECT n FROM mc_tr_fill WHERE log_id=$1`, [G2])).rows[0].n, 0);
  //   AI・Zoom・SF にはつながない（裏で動くほかの処理のマイナビ・スプレッドシートの読みは、この試験の外）
  const bad = outside.filter((h) => /generativelanguage|groq|anthropic|openai|zoom\.us|salesforce/.test(h));
  assert.equal(bad.length, 0, `AI・Zoom・SF につながった：${bad.join(",")}`);
});
await t("B21 重さ：録音のある通話 300件（3日分）から一覧を作る", async () => {
  const { perf } = await import(pathToFileURL(path.join(HERE, "mcperf.mjs")).href);
  const ids = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) SELECT $1, 'csv', 'p' || g, '株式会社重さ' || g, '06-0000-' || lpad(g::text, 4, '0') FROM generate_series(1, 300) g RETURNING id`, [L1])).rows.map((r) => r.id);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, rec, transcript, created_at)
    SELECT id, $1, $2, 'person', 'other', jsonb_build_object('recId', 'perf-' || id, 'duration', 120), $3::jsonb, now() - (random() * interval '3 days') FROM unnest($4::int[]) AS id`, [L1, U, TR(TALK), ids]);
  await perf("文字起こしの一覧（20件・候補200件）", () => call(A, "GET", "/api/mccall/fill/transcript?limit=20"), { ms: 5000, block: 5000 });
});

console.log(`\n${n}件 ok・${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
