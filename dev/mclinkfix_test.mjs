// SF の紐づけの修復と、SF のレポートからリストを作る（2026-12-01 福井さん・第3段）を、本物のサーバーと手元のデータベースで通す試験
//
// 何を確かめるか：
//   紐づけの修復（server/mclinkfix.js）
//   1. ID の形がおかしい（取引先の ID → 取引先の欄へ／ID でない値 → 外す）・SF に無い・会社が合わない・Mochica 以外・2社で同じ・結びついていない、を見分ける
//   2. 電話と会社名が同じ SF のリードが1つに決まるものだけ自動で直す（コンバート済み・禁止には結びつけない）。迷うものは要確認
//   3. 管理者が選んで直す（付け替え先は SF で確かめる）・「このままでよい」は次から出さない・重複として止める・回ごとに元に戻す
//   SF のレポートから（server/mcsfreport.js）
//   4. 下見：列の当て方・入る見込み・もうある・SF のリードがもうある・レポートの中で同じ行・会社名も電話も無い
//   5. 入れる：生リード（src=sf・リード元の名前つき）と MOCHICALL の保管のリスト。重複は入れない。ID の無い行は SF のリードに結びつける
//
// 本番に何も届かないように：DB は PGlite（メモリだけ）。SF の索引・SF の問い合わせ・レポートは偽物（各ファイルの _test）。外への通信は全部断る。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入った dev/demo> node dev/mclinkfix_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8498, PG_PORT = 18498;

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
  MCCALL_NIGHT_OFF: "1",   // この試験は時刻に関係なく回す（重い処理を夜の窓だけにする決まりは dev/mcnight_test.mjs で確かめる）
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_RESEARCH_DAILY: "1200", MCCALL_RESEARCH_CONC: "1", MCWATCH_OFF: "1",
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

const LF = await import(pathToFileURL(path.join(ROOT, "server", "mclinkfix.js")).href);
const SR = await import(pathToFileURL(path.join(ROOT, "server", "mcsfreport.js")).href);
const { buildIndex } = await import(pathToFileURL(path.join(ROOT, "server", "mcmql.js")).href);
const { approachKeys } = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);

// ---------- 偽の SF：Mochica のリードと取引先の索引 ----------
const id = (p, n) => `${p}${String(n).padStart(12, "0")}AAA`;   // 18けたの ID
const RECS = [
  { type: "lead", id: id("00Q", 1), company: "株式会社あおば", phones: ["03-1111-0001"] },
  { type: "lead", id: id("00Q", 2), company: "株式会社いちょう", phones: ["03-1111-0002"] },          // D の付け替え先
  { type: "lead", id: id("00Q", 3), company: "株式会社べつの会社", phones: ["03-9999-0003"] },       // E・F が結びついている（ずれ）
  { type: "lead", id: id("00Q", 4), company: "株式会社うめ", phones: ["03-1111-0004"] },              // E の付け替え先
  { type: "lead", id: id("00Q", 5), company: "株式会社えのき", phones: ["03-1111-0005"] },            // G の結びつけ先
  { type: "lead", id: id("00Q", 6), company: "株式会社おけ", phones: ["03-1111-9996"] },              // H の候補（会社名だけ）
  { type: "lead", id: id("00Q", 7), company: "株式会社かえで", phones: ["03-1111-0007"] },            // I・J が両方結びついている
  { type: "lead", id: id("00Q", 8), company: "株式会社きく", phones: ["03-1111-0008"], conv: true, convAcct: id("001", 8) },   // M：コンバート済み
  { type: "lead", id: id("00Q", 9), company: "株式会社さくら", phones: ["03-1111-0009"] },            // レポートの ID なしの行の結びつけ先
  { type: "lead", id: id("00Q", 10), company: "株式会社こけ", phones: ["03-7777-0010"], conv: true, convAcct: id("001", 10), oppOpen: true },   // H：コンバート済み・商談が進行中（2026-12-21）
  { type: "acct", id: id("001", 20), company: "株式会社とりひき", phones: [] },
];
LF._test.setIndex(async () => ({ at: Date.now(), leads: RECS.filter((r) => r.type === "lead").length, accts: 1, recs: RECS, index: buildIndex(RECS, approachKeys) }));
const QUERIES = [];
LF._test.setQuery(async (owner, soql) => { QUERIES.push(soql);
  //   コンバート先の商談の状態（2026-12-21）：コンバート済みの索引の行だけ返す。oppOpen なら進行中
  if (/Id IN \(/.test(soql)) return { records: RECS.filter((r) => r.conv && soql.includes(r.id)).map((r) => ({ Id: r.id, ConvertedOpportunityId: id("006", 1), ConvertedOpportunity: { IsClosed: !r.oppOpen } })) };
  const m = /Id = '([0-9A-Za-z]+)'/.exec(soql); const x = RECS.find((r) => r.id === (m && m[1]));
  return { records: x ? [{ Id: x.id, IsConverted: !!x.conv, Ban_Type__c: null, RecordType: { Name: "Mochica（リード）" } }] : [] }; });

// ---------- 準備 ----------
const A = ADMIN.email;
for (const u of [ADMIN, INTERNS[0]]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "紐づけの試験リスト", members: [] })).id;
const CO = [["A", "株式会社あおば", "03-1111-0001"], ["B", "株式会社とりひき", "03-2222-0002"], ["C", "株式会社しろ", "03-2222-0003"], ["D", "株式会社いちょう", "03-1111-0002"],
  ["E", "株式会社うめ", "03-1111-0004"], ["F", "株式会社ふじ", "03-2222-0006"], ["G", "株式会社えのき", "03-1111-0005"], ["H", "株式会社おけ", "03-2222-0008"],
  ["I", "株式会社かえで", "03-1111-0007"], ["J", "株式会社かえで", "03-2222-0010"], ["M", "株式会社きく", "03-1111-0008"], ["N", "株式会社なし", "03-2222-0012"]];
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: CO.map(([, company, phone]) => ({ company, phone, person: "担当" })) });
const L = Object.fromEntries((await q(`SELECT id, company FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [L1])).rows.map((r, i) => [CO[i][0], r.id]));
const setLink = (k, lead, extra = "") => q(`UPDATE mc_call_leads SET sf_lead_id=$2${extra} WHERE id=$1`, [L[k], lead]);
await setLink("A", id("00Q", 1), ", sfx='{\"Id\":\"x\"}'");
await setLink("B", id("001", 20));
await setLink("C", "あいうえお");
await setLink("D", id("00Q", 99), ", sfx='{\"_missing\":true}'");
await setLink("E", id("00Q", 3), ", sfx='{\"Id\":\"x\"}'");
await setLink("F", id("00Q", 3), ", sfx='{\"Id\":\"x\"}'");
await setLink("I", id("00Q", 7)); await setLink("J", id("00Q", 7));
await setLink("N", id("00Q", 77), ", sfx='{\"Id\":\"x\"}'");   // Mochica 以外のリード（索引に無いが、夜の読み直しでは SF にある）
// J は会社名の鍵が I と同じになるよう、電話だけ違う形にした（MOCHICALL 側の重複の疑い）。鍵の重複で入らなかったら入れ直す
const by = (j, k) => j.items.find((x) => x.id === L[k]);

await t("純粋な判定：同じ会社か・判定の種類", async () => {
  assert.ok(LF.sameCompany({ company: "株式会社あおば", phones: ["0311110001"] }, { company: "あおば", phones: [] }));
  assert.ok(!LF.sameCompany({ company: "株式会社あおば", phones: ["0311110001"] }, { company: "株式会社べつ", phones: ["0399990003"] }));
  const idx = { index: buildIndex(RECS, approachKeys) }; const byId = new Map(RECS.map((r) => [r.id.slice(0, 15), r]));
  assert.equal(LF.judgeLink({ company: "株式会社あおば", phones: ["03-1111-0001"], sf_lead_id: id("00Q", 1) }, idx, byId), null);
  assert.equal(LF.judgeLink({ company: "株式会社きく", phones: ["03-1111-0008"] }, idx, byId), null, "コンバート済みには結びつけない");
  const x = LF.judgeLink({ company: "株式会社えのき", phones: ["03-1111-0005"] }, idx, byId); assert.equal(x.kind, "unlinked"); assert.equal(x.auto, true);
});

let scan;
await t("調べる：種類ごとに見分け、自動と要確認に分ける", async () => {
  scan = await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  const k = (key) => { const x = by(scan, key); return x ? `${x.kind}:${x.auto ? "auto" : "review"}` : "none"; };
  assert.equal(k("A"), "none");
  assert.equal(k("B"), "bad_id:auto"); assert.equal(k("C"), "bad_id:auto");
  assert.equal(k("D"), "missing:auto"); assert.equal(by(scan, "D").to, id("00Q", 2));
  assert.equal(k("E"), "mismatch:auto"); assert.equal(by(scan, "E").to, id("00Q", 4));
  assert.equal(k("F"), "mismatch:review");
  assert.equal(k("G"), "unlinked:auto"); assert.equal(by(scan, "G").to, id("00Q", 5));
  assert.equal(k("H"), "unlinked:review"); assert.equal(by(scan, "H").to, id("00Q", 6));
  assert.equal(k("M"), "none", "コンバート済みの SF のリードには結びつけない");
  assert.equal(k("N"), "other_rt:review");
  assert.equal(k("I"), "none"); assert.equal(k("J"), "dup:review"); assert.equal(by(scan, "J").keep, L.I);
  assert.equal(scan.auto, 5); assert.ok(scan.review >= 4);
  await assert.rejects(call(INTERNS[0].email, "GET", "/api/mccall/sf-link"), /403|管理者/);
});

let autoRun;
await t("自動で直す：5件だけ書き換え、取引先の ID は取引先の欄へ", async () => {
  const r = await call(A, "POST", "/api/mccall/sf-link/fix", { auto: true });
  assert.equal(r.done, 5); autoRun = r.run;
  const row = async (k) => (await q(`SELECT sf_lead_id, sf_acct_id FROM mc_call_leads WHERE id=$1`, [L[k]])).rows[0];
  assert.deepEqual(await row("B"), { sf_lead_id: null, sf_acct_id: id("001", 20) });
  assert.equal((await row("C")).sf_lead_id, null);
  assert.equal((await row("D")).sf_lead_id, id("00Q", 2)); assert.equal((await row("E")).sf_lead_id, id("00Q", 4)); assert.equal((await row("G")).sf_lead_id, id("00Q", 5));
  assert.equal((await row("F")).sf_lead_id, id("00Q", 3), "要確認は触らない");
  const again = await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  assert.equal(again.auto, 0, "直したあとは自動のものが残らない");
});

await t("選んで直す：付け替え（SF で確かめる）・このままでよい（次から出ない）・重複として止める", async () => {
  QUERIES.length = 0;
  await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  const r = await call(A, "POST", "/api/mccall/sf-link/fix", { items: [{ id: L.H, action: "link" }, { id: L.N, action: "ok" }, { id: L.J, action: "dup" }, { id: L.F, action: "unlink" }] });
  assert.equal(r.done, 4, JSON.stringify(r.errors));
  assert.equal(QUERIES.length, 1, "付け替え先だけ SF で確かめる");
  const v = (await q(`SELECT id, sf_lead_id, dup_of FROM mc_call_leads WHERE id = ANY($1)`, [[L.H, L.N, L.J, L.F]])).rows; const g = (k) => v.find((x) => x.id === L[k]);
  assert.equal(g("H").sf_lead_id, id("00Q", 6)); assert.equal(g("N").sf_lead_id, id("00Q", 77)); assert.equal(g("J").dup_of, L.I); assert.equal(g("F").sf_lead_id, null);
  const s2 = await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  assert.equal(by(s2, "N"), undefined, "このままでよいにしたものは出ない"); assert.equal(by(s2, "J"), undefined);
  // コンバート済みへの付け替えは SF で確かめて断る
  await q(`UPDATE mc_call_leads SET sf_lead_id=NULL WHERE id=$1`, [L.H]);
  await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  const bad = await call(A, "POST", "/api/mccall/sf-link/fix", { items: [{ id: L.H, action: "link", to: id("00Q", 8) }] });
  assert.equal(bad.done, 0); assert.match(bad.errors.join(), /コンバート済み/);
});

await t("回ごとに元に戻す：そのあと変わったものは戻さない", async () => {
  await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [L.G, id("00Q", 1)]);   // 人が変えた
  const r = await call(A, "POST", "/api/mccall/sf-link/undo", { run: autoRun });
  assert.equal(r.ok, 4); assert.equal(r.skip, 1);
  const row = (await q(`SELECT id, sf_lead_id, sf_acct_id FROM mc_call_leads WHERE id = ANY($1)`, [[L.B, L.C, L.D, L.G]])).rows; const g = (k) => row.find((x) => x.id === L[k]);
  assert.equal(g("B").sf_lead_id, id("001", 20)); assert.equal(g("B").sf_acct_id, null); assert.equal(g("C").sf_lead_id, "あいうえお"); assert.equal(g("D").sf_lead_id, id("00Q", 99));
  assert.equal(g("G").sf_lead_id, id("00Q", 1), "人が変えたものはそのまま");
});

await t("コンバート済みのリード：商談が終わったものだけ見つけ、SF で探して（無ければ作って）付け替える・元に戻せる（2026-12-21）", async () => {
  await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [L.M, id("00Q", 8)]);    // 商談が終わったコンバート済み
  await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [L.H, id("00Q", 10)]);   // 商談が進行中のコンバート済み
  const calls = []; LF._test.setResolve(async (_o, old, opt) => { calls.push([old, opt.by]); return { id: id("00Q", 60), how: "created" }; });
  const s1 = await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  assert.equal(by(s1, "M") && `${by(s1, "M").kind}:${by(s1, "M").action}:${by(s1, "M").auto}`, "converted:recreate:true");
  assert.equal(by(s1, "H"), undefined, "商談が進行中のものは触らない");
  const r = await call(A, "POST", "/api/mccall/sf-link/fix", { items: [{ id: L.M, action: "recreate" }] });
  assert.equal(r.done, 1); assert.equal(r.created, 1); assert.deepEqual(calls, [[id("00Q", 8), A]]);
  const row = async (k) => (await q(`SELECT sf_lead_id FROM mc_call_leads WHERE id=$1`, [L[k]])).rows[0].sf_lead_id;
  assert.equal(await row("M"), id("00Q", 60)); assert.equal(await row("H"), id("00Q", 10));
  const f = (await q(`SELECT kind, action, old_lead, new_lead FROM mc_sf_link_fix WHERE run_id=$1`, [r.run])).rows[0];
  assert.deepEqual(f, { kind: "converted", action: "recreate", old_lead: id("00Q", 8), new_lead: id("00Q", 60) });
  // SF に断られたら、理由を返して何も書き換えない
  LF._test.setResolve(async () => { throw new Error("業種が空なので新しいリードを自動で作れませんでした"); });
  await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [L.M, id("00Q", 8)]);
  await call(A, "GET", "/api/mccall/sf-link?fresh=1");
  const r2 = await call(A, "POST", "/api/mccall/sf-link/fix", { items: [{ id: L.M, action: "recreate" }] });
  assert.equal(r2.done, 0); assert.match(r2.errors.join(), /業種が空/); assert.equal(await row("M"), id("00Q", 8));
  // 元に戻す（1回目の付け替え）：いまは人が戻した値なので戻さない＝そのあと変わったものは触らない
  const u = await call(A, "POST", "/api/mccall/sf-link/undo", { run: r.run }); assert.equal(u.skip, 1);
  LF._test.setResolve(null);
  // 架電の記録で SF に断られたとき（server/mccall.js leadTask）の付け替え：同じコンバート済みに結びついたリードを全部、既存のリードへ。控えに how='call' で残す
  const CV = await import(pathToFileURL(path.join(ROOT, "server", "mcsfconv.js")).href);
  CV._test.set({ q: async (_o, soql) => /WHERE Id=/.test(soql)
      ? { records: [{ Id: id("00Q", 8), IsConverted: true, Company: "株式会社きく", Phone: "03-1111-0008", ConvertedOpportunityId: id("006", 8), ConvertedOpportunity: { IsClosed: true } }] }
      : { records: [{ Id: id("00Q", 61), Company: "株式会社きく", Phone: "03-1111-0008", IsConverted: false, LastModifiedDate: "2026-12-01" }] },
    mk: async () => { throw new Error("作らないはず"); } });
  await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id = ANY($1)`, [[L.M, L.H], id("00Q", 8)]);
  const sw = await CV.swapConverted("o", id("00Q", 8), { by: A });
  assert.equal(sw.how, "relink"); assert.deepEqual(sw.leadIds.sort(), [L.M, L.H].sort());
  assert.equal(await row("M"), id("00Q", 61)); assert.equal(await row("H"), id("00Q", 61));
  assert.equal((await q(`SELECT how, n FROM mc_sf_link_runs WHERE id=$1`, [sw.run])).rows[0].how, "call");
  const u2 = await call(A, "POST", "/api/mccall/sf-link/undo", { run: sw.run }); assert.equal(u2.ok, 2); assert.equal(await row("M"), id("00Q", 8));
  CV._test.set({});
  await q(`UPDATE mc_call_leads SET sf_lead_id=NULL WHERE id = ANY($1)`, [[L.M, L.H]]);
});

// ---------- SF のレポートから ----------
const REP = { name: "失注の掘り起こし", format: "TABULAR", sfTotal: 6, columns: [{ label: "会社名" }, { label: "電話" }, { label: "姓" }, { label: "リード ID" }, { label: "リードソース" }],
  rows: [
    ["株式会社あおば", "03-1111-0001", "山田", "", "失注リサイクル"],              // 同じ会社がもう MOCHICALL にある
    ["株式会社あたらしい", "03-3333-0001", "佐藤", id("00Q", 50), "失注リサイクル"],
    ["株式会社さくら", "03-1111-0009", "鈴木", "", ""],                             // ID なし → 入れたあとに SF のリード 9 に結びつく
    ["株式会社つぎ", "03-3333-0003", "田中", id("00Q", 5), ""],                     // SF のリードがもう MOCHICALL にある（G は戻したので 00Q…1 だが E は 4、5 は？）
    ["株式会社あたらしい", "03-3333-0001", "佐藤", id("00Q", 50), "失注リサイクル"],  // レポートの中で同じ行
    ["", "", "名無し", "", ""],                                                     // 会社名も電話も無い
  ] };
SR._test.setRun(async () => JSON.parse(JSON.stringify(REP)));
await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [L.E, id("00Q", 5)]);
await t("レポートの ID の読み方：ID・URL どちらでも", async () => {
  assert.equal(SR.reportIdOf("00O5j000001AbCdEAK"), "00O5j000001AbCdEAK");
  assert.equal(SR.reportIdOf("https://x.lightning.force.com/lightning/r/Report/00O5j000001AbCd/view?queryScope=userFolders"), "00O5j000001AbCd");
  assert.equal(SR.reportIdOf("00Q5j000001AbCd"), "");
  const ix = SR.mapColumns(REP.columns, REP.rows);
  assert.equal(ix.company, 0); assert.equal(ix.phone, 1); assert.equal(ix.person, 2); assert.equal(ix.leadId, 3); assert.equal(ix.source, 4);
});
await t("下見：入る見込み・もうある・SF のリードがもうある・同じ行・会社名も電話も無い", async () => {
  await assert.rejects(call(A, "POST", "/api/mccall/sf-report/preview", { report: "abc" }), /00O/);
  const p = await call(A, "POST", "/api/mccall/sf-report/preview", { report: "00O5j000001AbCdEAK" });
  assert.equal(p.name, "失注の掘り起こし"); assert.equal(p.columns.leadId, "リード ID");
  assert.deepEqual({ rows: p.count.rows, usable: p.count.usable, dup: p.count.dup, linked: p.count.linked, same: p.count.sameInReport, bad: p.count.bad, add: p.count.add },
    { rows: 6, usable: 4, dup: 1, linked: 1, same: 1, bad: 1, add: 2 });
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_lists WHERE list_key LIKE 'sf:rep:%'`).catch(() => ({ rows: [{ count: 0 }] }))).rows[0].count, 0, "下見では何も作らない");
});
await t("入れる：生リード（SF・リード元つき）と保管のリスト。重複は入れず、ID の無い行は SF のリードに結びつける", async () => {
  await call(A, "POST", "/api/mccall/sf-report/import", { report: "00O5j000001AbCdEAK", name: "SF 失注の掘り起こし 12月", leadSource: "失注リサイクル" });
  let st; for (let i = 0; i < 60; i++) { st = await call(A, "GET", "/api/mccall/sf-report/status"); if (!st.running) break; await new Promise((r) => setTimeout(r, 500)); }
  const last = st.last; assert.ok(!last.error, last.error);
  assert.equal(last.added, 2); assert.equal(last.dup, 1); assert.equal(last.known, 1, "SF のリード ID がもう入っている行は生リードにも入れない"); assert.equal(last.autoLinked, 1);
  const bl = (await q(`SELECT list_key, name, src, lead_source, count FROM mochica_bales_lists WHERE list_key LIKE 'sf:rep:%'`)).rows;
  assert.equal(bl.length, 1); assert.equal(bl[0].src, "sf"); assert.equal(bl[0].lead_source, "失注リサイクル"); assert.equal(bl[0].name, "SF 失注の掘り起こし 12月");
  const ml = (await q(`SELECT id, stock, bales_key, lead_source FROM mc_call_lists WHERE bales_key=$1`, [bl[0].list_key])).rows[0];
  assert.ok(ml && ml.stock); assert.equal(ml.lead_source, "失注リサイクル");
  const leads = (await q(`SELECT company, sf_lead_id, src FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [ml.id])).rows;
  assert.deepEqual(leads.map((x) => [x.company, x.sf_lead_id, x.src]), [["株式会社あたらしい", id("00Q", 50), "bales"], ["株式会社さくら", id("00Q", 9), "bales"]]);
  // もう一度入れても MOCHICALL の会社は増えない
  await call(A, "POST", "/api/mccall/sf-report/import", { report: "00O5j000001AbCdEAK", name: "2回目" });
  for (let i = 0; i < 60; i++) { st = await call(A, "GET", "/api/mccall/sf-report/status"); if (!st.running) break; await new Promise((r) => setTimeout(r, 500)); }
  assert.equal(st.last.added || 0, 0);
  await assert.rejects(call(INTERNS[0].email, "POST", "/api/mccall/sf-report/preview", { report: "00O5j000001AbCdEAK" }));
});

console.log(`\n${failed ? `${failed} 件 失敗` : "すべて通りました"}（通った ${n} 件）`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
