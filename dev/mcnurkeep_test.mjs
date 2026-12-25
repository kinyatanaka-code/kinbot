// ナーチャリング（追いかけを含む）をリストの配り直しではがさない試験（2026-12-10 福井さん
//   「松村物産が足立の追いかけリストなのに岩浪に割り振られていました。リストシャッフル時にナーチャリングのものははがさない。ナーチャリング定義に追いかけリストも追加」）
//
// 何を確かめるか：
//   1. 今日の分の写し：BALES で岩浪さんに付いていても、足立さんが MOCHICALL で持っている追いかけ・ナーチャリングは岩浪さんへ付け替えない。ふつうの会社は付け替える
//   2. 補充：BALES の担当が空でも、足立さんが持っているナーチャリング・追いかけは岩浪さんの補充に入れない
//   3. 配る（下見・確定）：足立さんが持っているナーチャリング・追いかけは配らない（skip.nurture）
//   4. はがされた追いかけを戻す（/api/mccall/nurture-peeled）：下見は変えない・件数が違えば 409・確定で約束した人と元のリストへ戻る
//
// 使い方：node dev/mcnurkeep_test.mjs（PGlite は dev/demo か MCCALL_TEST_PGLITE）
process.env.MC_TODAY_N = "100";
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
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

// ---------- 準備 ----------
//   起動120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験のリードが増えるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, ...INTERNS]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, IWA = "iwa@test.local", ADACHI = "adachi@test.local";
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "岩浪大己", email: IWA });
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "足立瞬弥", email: ADACHI });
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:剥がさない";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'剥がさない',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const GOOD = { businessCategory: "金属製造", numberOfEmployees: "150", "leadSources.0.name": "失注リサイクル" };
const WHY = "記録した人が決めた時刻";
//   [行, 会社名, 中身, BALES の担当（kinbot）, 足立さんの MOCHICALL のリードの形（chase＝掛け直しの約束・plain＝約束なし・null＝リードなし）]
const ROWS = [
  ["c1", "株式会社 追いかけ松村", { ...GOOD }, null, "chase"],                                         // BALES の担当は空・足立さんの追いかけ
  ["c2", "株式会社 ナーチャ金沢", { ...GOOD, lastLeadStageName: "03：コネクト情報獲得" }, null, "plain"],  // BALES の担当は空・ナーチャリング
  ["c3", "株式会社 ふつう広岡", { ...GOOD }, null, "plain"],                                           // ナーチャリングでも追いかけでもない
  ["c4", "株式会社 前に配った追いかけ", { ...GOOD, operatorName: "岩浪 大己" }, "岩浪 大己", "chase"],   // 前の配りで岩浪さんに付いた・足立さんの追いかけ
  ["c5", "株式会社 前に配ったふつう", { ...GOOD, operatorName: "岩浪 大己" }, "岩浪 大己", "plain"],     // 前の配りで岩浪さんに付いた・ふつう（付け替えてよい）
  ["c6", "株式会社 担当なし松村", { ...GOOD }, null, "nullchase"],                                     // 本番の松村物産と同じ形：MOCHICALL の担当は空・最後にかけた足立さんの追いかけ
  ["c7", "株式会社 担当なし前に配った", { ...GOOD, operatorName: "岩浪 大己" }, "岩浪 大己", "nullchase"], // 同じ形で、前の配りで BALES は岩浪さんに付いた
  ["i1", "株式会社 岩浪の会社1", { ...GOOD, operatorName: "岩浪 大己" }, "岩浪 大己", null],
  ["i2", "株式会社 岩浪の会社2", { ...GOOD, operatorName: "岩浪 大己" }, "岩浪 大己", null],
];
const HL = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('BALES 引き継ぎ（ナーチャリング）','{}') RETURNING id`)).rows[0].id;
//   見本の最終架電は「最近かけた会社は出さない」日数より前にする。日数は決まりの側から読む（12/22 に14日→30日へ変えたとき、20日前と決め打ちしていた見本が当たって落ちたため）
const OLD_D = (await import(pathToFileURL(path.join(ROOT, "server", "mccallable.js")).href)).RECENT_DAYS + 10;
const LEAD = {};
let seq = 0;
for (const [k, cn, extra, asg, mc] of ROWS) {
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, seq) VALUES ($1,$2,$3,$4,2,$5,$6)`,
    [LK, k, JSON.stringify({ companyName: cn, companyTel1: `03-7711-${String(1000 + seq).slice(-4)}`, ...extra }), run, asg, seq++]);
  if (mc) LEAD[k] = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why, last_at)
      VALUES ($1,'bales',$2,$3,$4,$5,$6,$7, now() - interval '${OLD_D} days') RETURNING id`,
    [HL, `${LK}|${k}`, cn, `03-7711-${String(1000 + seq - 1).slice(-4)}`, mc === "nullchase" ? null : ADACHI, mc !== "plain" ? new Date(Date.now() + 3 * 3600e3) : null, mc !== "plain" ? WHY : null])).rows[0].id;
  if (mc === "nullchase") await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, next_at, created_at) VALUES ($1,$2,$3,'gate','absent', now() + interval '3 hours', now() - interval '${OLD_D} days')`, [LEAD[k], HL, ADACHI]);
}
const lead = async (k) => (await q(`SELECT list_id, assigned_to, today_day FROM mc_call_leads WHERE id=$1`, [LEAD[k]])).rows[0];
const asgOf = async (k) => (await q(`SELECT assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [LK, k])).rows[0].assign_name;

// ---------- 1・2. 今日の分の写し・補充 ----------
let TID;
await t("岩浪さんの「かける」：前に配った足立さんの追いかけ（c4）は付け替えない。ふつう（c5）は付け替える", async () => {
  const j = await call(IWA, "GET", "/api/mccall/queue");
  assert.ok(j.today, `today が返らない：${JSON.stringify(j).slice(0, 300)}`); TID = j.today.list;
  const c4 = await lead("c4"), c5 = await lead("c5");
  assert.equal(c4.assigned_to, ADACHI, "足立さんの追いかけが岩浪さんへ付け替わった"); assert.equal(c4.list_id, HL); assert.equal(c4.today_day, null);
  assert.equal(c5.assigned_to, IWA, "ふつうの会社は今までどおり付け替わる"); assert.equal(c5.list_id, TID);
  assert.ok(!j.items.some((x) => x.id === LEAD.c4), "岩浪さんの「かける」に足立さんの追いかけが出た");
  const c7 = await lead("c7");
  assert.equal(c7.assigned_to, null, "担当が空の足立さんの追いかけが岩浪さんへ付け替わった"); assert.equal(c7.list_id, HL);
});
await t("補充：BALES の担当が空でも、足立さんの追いかけ（c1）・ナーチャリング（c2）は岩浪さんに配らない", async () => {
  await new Promise((r) => setTimeout(r, 1500));   // 日中の補充（裏で動く）を待つ
  assert.equal(await asgOf("c1"), null, "追いかけを補充で配った"); assert.equal(await asgOf("c6"), null, "担当が空の追いかけを補充で配った"); assert.equal(await asgOf("c2"), null, "ナーチャリングを補充で配った");
  for (const k of ["c1", "c2"]) assert.equal((await lead(k)).assigned_to, ADACHI, `${k} の MOCHICALL の担当が変わった`);
  //   見本：ナーチャリングでも追いかけでもない c3 は、今までどおり補充で岩浪さんに配られる（補充が動いていることの確かめ）
  assert.equal(await asgOf("c3"), "岩浪 大己", "ふつうの会社が補充で配られていない（補充が動いていない）");
});

// ---------- 3. 配る ----------
await t("配る（下見・確定）：足立さんの追いかけ・ナーチャリング（c1・c2・担当が空の c6）は配らない", async () => {
  await call(A, "GET", "/api/mccall/flow?fresh=1");
  await q(`UPDATE mochica_bales_rows SET assign_name = NULL WHERE list_key=$1 AND row_key='c3'`, [LK]);   // 補充で配られていても、配る対象に戻す
  const items = ["c1", "c2", "c3", "c6"].map((k) => ({ l: LK, k }));
  const pv = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { items }, people: [IWA] });
  assert.equal(pv.skip.nurture, 3, JSON.stringify(pv.skip));
  const r = await call(A, "POST", "/api/mccall/flow/assign/run", { token: pv.token });
  assert.equal(await asgOf("c1"), null); assert.equal(await asgOf("c2"), null); assert.equal(await asgOf("c6"), null);
  assert.ok(r.n <= 1, `配った件数 ${r.n}`);
});

// ---------- 4. はがされた追いかけを戻す ----------
await t("はがされた追いかけを戻す：下見は変えない・件数違いは 409・確定で足立さんと元のリストへ", async () => {
  //   本番の松村物産と同じ形：足立さんが引き継ぎのリストで記録して約束 → そのあと今日の分の写しで岩浪さんへ移された
  const at = new Date(Date.now() + 2 * 3600e3);
  const id = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why, last_at, today_day)
      VALUES ($1,'bales',$2,'株式会社 はがされた松村','03-7711-9999',$3,$4,$5, now(), $6) RETURNING id`, [TID, `${LK}|p1`, IWA, at, WHY, new Date().toISOString().slice(0, 10)])).rows[0].id;
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, memo, next_at, created_at) VALUES ($1,$2,$3,'gate','absent','午後改め',$4, now() - interval '1 hour')`, [id, HL, ADACHI, at]);
  //   約束した人が今の担当と同じ・あとでほかの人がかけたものは戻さない（見本）
  const id2 = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why, last_at)
      VALUES ($1,'bales',$2,'株式会社 本人の約束','03-7711-9998',$3,$4,$5, now()) RETURNING id`, [TID, `${LK}|p2`, IWA, at, WHY])).rows[0].id;
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, next_at, created_at) VALUES ($1,$2,$3,'gate','absent',$4, now() - interval '2 hour')`, [id2, HL, ADACHI, at]);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, next_at, created_at) VALUES ($1,$2,$3,'gate','absent',$4, now() - interval '1 hour')`, [id2, TID, IWA, at]);
  const pv = await call(A, "GET", "/api/mccall/nurture-peeled");
  assert.deepEqual(pv.items.map((x) => x.company), ["株式会社 はがされた松村"], JSON.stringify(pv.items));
  assert.equal(pv.items[0].backList, HL);
  assert.equal((await q(`SELECT assigned_to FROM mc_call_leads WHERE id=$1`, [id])).rows[0].assigned_to, IWA, "下見なのに戻した");
  await assert.rejects(call(A, "POST", "/api/mccall/nurture-peeled", { expect: 5 }), /409/);
  await assert.rejects(call(IWA, "GET", "/api/mccall/nurture-peeled"), /403/);
  const r = await call(A, "POST", "/api/mccall/nurture-peeled", { expect: 1 });
  assert.equal(r.n, 1);
  const x = (await q(`SELECT list_id, assigned_to, today_day, next_at FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
  assert.equal(x.assigned_to, ADACHI); assert.equal(x.list_id, HL); assert.equal(x.today_day, null); assert.equal(+new Date(x.next_at), +at, "約束の時刻が変わった");
  assert.equal((await q(`SELECT assigned_to FROM mc_call_leads WHERE id=$1`, [id2])).rows[0].assigned_to, IWA, "本人の約束まで戻した");
  //   戻したあと岩浪さんが開いても、また付け替わらない
  await call(IWA, "GET", "/api/mccall/queue");
  assert.equal((await q(`SELECT assigned_to FROM mc_call_leads WHERE id=$1`, [id])).rows[0].assigned_to, ADACHI);
});

// ---------- 5. 所有者を1つにする切り替えと合わせる ----------
await t("所有者の切り替え（本物のサーバーの口）：下見に守った件数・止める判定・「かける」の前後が出る・切り替えても追いかけとナーチャリングは足立さんのまま・戻せる", async () => {
  await q(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS id BIGSERIAL`);
  await assert.rejects(call(IWA, "GET", "/api/mccall/owner-one"), /403/);
  const pv = await call(A, "GET", "/api/mccall/owner-one"); assert.equal(pv.guard.ok, true, JSON.stringify(pv.guard)); assert.ok(Array.isArray(pv.kake)); assert.ok(pv.kept);
  await assert.rejects(call(A, "GET", "/api/mccall/owner-one?pick=x"), /400/);
  const was = {}; for (const k of ["c1", "c2", "c4", "c6", "c7"]) was[k] = await lead(k);
  const r = await call(A, "POST", "/api/mccall/owner-one", { confirm: true, expect: pv.changes });
  for (const k of Object.keys(was)) { assert.equal((await lead(k)).assigned_to, was[k].assigned_to, k); assert.match(String(await asgOf(k)), /足立/, k); }
  await call(A, "POST", "/api/mccall/owner-one/undo", { runId: r.runId }); assert.equal(await asgOf("c1"), null);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
