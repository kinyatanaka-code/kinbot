// MOCHICALL の「かける → 記録 → 次の会社 → 取り消し」を、本物のサーバーと手元のデータベースで通す試験（2026-11-23 福井さん「初週を止めずに回す」）
//
// 何を確かめるか：
//   1. 名簿のインサイド8名が、名前の書き方（異体字・姓名の順・空白）が違っても MOCHICA のインターンと判定され、「かける」に会社が出る
//   2. 「かける」が空になる理由（インターンと判定されない・トークが無い・残りはほかの人の担当・アプローチ禁止の名簿が読めない）が返る
//   3. 企業調査が済んでいない会社も、調べ終わった会社のあとに並んで出る（調べ待ちで「かける」が止まらない）
//   4. 開く → 記録 → 次の会社 → 取り消し で、リードの状態が正しく変わり、ほかの人の順番から外れる・戻る
//   5. 管理者の「インサイドの『かける』の状態」が8名を正しく返す
//
// 本番に何も届かないように：
//   データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る（Web 検索は返事をしないまま待たせる＝企業調査が終わらない状態を作る）。
//   鍵の入った環境変数は消し、.env も読ませない。SF にはつながない（記録は kinbot にだけ残る）。
//
// 使い方：
//   PGlite はデモ環境（dev/demo）の部品を借りる。初回だけ  cd dev/demo && npm install
//   node dev/mccall_flow_test.mjs   （1〜2分。アプローチ禁止の名簿が読めない場合を試すのに60秒待つ）
//   ほかの場所の PGlite を使うときは  MCCALL_TEST_PGLITE=<node_modules のあるフォルダ>
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8390, PG_PORT = 18390;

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
  return n(s, c); }
  export async function load(url,ctx,next) {
    const r = await next(url,ctx);
    if (!url.endsWith("/server/google.js")) return r;
    const signature = "export async function readSheet(owner, spreadsheetId, range) {";
    const fixture = "if (range==='shifts!A1:C5000') return [[],['足立',new Date(Date.now()+32400000).toISOString().slice(0,10),'test']]; if (range==='shiftTypes!A1:F30') return [[],['test','00:00','24:00']];";
    return {...r,source:String(r.source).replace(signature,signature+fixture)};
  }`));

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

// ---------- 準備：人・リスト ----------
for (const u of [ADMIN, ...INTERNS, OUTSIDER, ROMAJI]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, I1 = INTERNS[0].email, I2 = INTERNS[3].email;
let L1, TALK;

await t("インターンと判定されない人：理由（notIntern）と自分の名前が返る", async () => {
  await call(A, "POST", "/api/mccall/lists", { name: "試験リスト", members: [] }).then((j) => { L1 = j.id; });
  const j = await call(OUTSIDER.email, "GET", "/api/mccall/queue");
  assert.equal(j.items.length, 0); assert.equal(j.why && j.why.kind, "notIntern"); assert.equal(j.why.name, OUTSIDER.name);
});
await t("トークの無いリストは出ず、リストの名前が返る（noTalk）", async () => {
  await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: Array.from({ length: 6 }, (_, i) => ({ company: `株式会社 試験${i + 1}`, phone: `03-0000-90${String(i).padStart(2, "0")}`, person: "担当" })) });
  const j = await call(I1, "GET", "/api/mccall/queue");
  assert.equal(j.items.length, 0); assert.deepEqual(j.noTalk, ["試験リスト"]);
});
await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
// 6社のうち2社だけ企業調査を済ませる（残り4社は調べ中のまま＝Web 検索が返事をしない）
const ids = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [L1])).rows.map((r) => r.id);
await q(`UPDATE mc_call_leads SET research_at=NULL, research=NULL WHERE list_id=$1`, [L1]);
await q(`UPDATE mc_call_leads SET research='{"status":"ok","biz":"試験"}', research_at=now() WHERE id = ANY($1)`, [ids.slice(4)]);

await t("名簿の8名全員（名前の書き方が違っても）MOCHICA のインターンと判定され、「かける」に会社が出る", async () => {
  for (const u of INTERNS) { const j = await call(u.email, "GET", "/api/mccall/queue"); assert.ok(j.items.length > 0, `${u.name}：かけるに会社が出ない（${JSON.stringify(j.why || j.noTalk)}）`); }
});
await t("企業調査が済んでいない会社も出る。調べ終わった会社が先、調査中の会社が後ろ", async () => {
  const j = await call(I1, "GET", "/api/mccall/queue");
  assert.equal(j.items.length, 6, "6社とも出る");
  assert.deepEqual(j.items.slice(0, 2).map((x) => x.id).sort(), ids.slice(4).sort(), "調べ終わった2社が先");
  assert.ok(j.items.slice(2).every((x) => x.researched === false), "後ろの4社は調査中の印");
  assert.ok(j.researching >= 1, "調べている数を返す");
});
await t("管理者の「インサイドの『かける』の状態」：8名とも判定済み・今かけられる6件。名簿の外の人は出ない", async () => {
  const j = await call(A, "GET", "/api/mccall/readiness");
  const roster = j.items.filter((x) => x.roster);
  assert.equal(roster.length, 8, JSON.stringify(j.items.map((x) => x.name)));
  for (const x of roster) { assert.ok(x.email && x.intern, `${x.name} が判定されていない`); assert.equal(x.now, 6, x.name); assert.notEqual(x.level, "stop", `${x.name}：${x.msg}`); }
  assert.ok(!j.items.some((x) => x.email === OUTSIDER.email)); assert.equal(j.banOk, true);
});
let first, logId;
await t("開く → ほかの人の順番から外れる", async () => {
  first = (await call(I1, "GET", "/api/mccall/queue")).items[0].id;
  const d = await call(I1, "GET", `/api/mccall/leads/${first}?lock=1`);
  assert.equal(d.lead.id, first); TALK = d.talk && d.talk.id;
  const other = await call(I2, "GET", "/api/mccall/queue");
  assert.ok(!other.items.some((x) => x.id === first), "開いた会社がほかの人の「かける」に出ている");
});
await t("記録（応答なし）→ 自動の掛け直しが付き、次の会社が先頭になる", async () => {
  const r = await call(I1, "POST", `/api/mccall/leads/${first}/log`, { reach: "none", outcome: "no_answer", talkId: TALK, sfPick: {} });
  logId = r.logId; assert.ok(logId, "記録の番号が返る");
  const L = (await q(`SELECT attempts, next_at, last_outcome, locked_by FROM mc_call_leads WHERE id=$1`, [first])).rows[0];
  assert.equal(L.attempts, 1); assert.equal(L.last_outcome, "no_answer"); assert.ok(L.next_at && new Date(L.next_at) > new Date(), "掛け直しの時刻が先にある"); assert.equal(L.locked_by, null);
  const j = await call(I1, "GET", "/api/mccall/queue");
  assert.ok(j.items.length === 5 && !j.items.some((x) => x.id === first), "記録した会社は今日の「かける」から外れる");
});
await t("取り消し → 記録が消え、会社が「かける」に戻る", async () => {
  await call(I1, "POST", `/api/mccall/logs/${logId}/undo`);
  const L = (await q(`SELECT attempts, next_at FROM mc_call_leads WHERE id=$1`, [first])).rows[0];
  assert.equal(L.attempts, 0); assert.equal(L.next_at, null);
  assert.equal((await q(`SELECT undone FROM mc_call_logs WHERE id=$1`, [logId])).rows[0].undone, true);
  await call(I1, "POST", `/api/mccall/leads/${first}/release`);
  const j = await call(I1, "GET", "/api/mccall/queue");
  assert.ok(j.items.some((x) => x.id === first), "取り消した会社が戻っていない");
});
await t("ほかの人の取り消しはできない（本人だけ）", async () => {
  const r = await call(I1, "POST", `/api/mccall/leads/${first}/log`, { reach: "none", outcome: "busy", talkId: TALK, sfPick: {} });
  await assert.rejects(call(I2, "POST", `/api/mccall/logs/${r.logId}/undo`));
  await call(I1, "POST", `/api/mccall/logs/${r.logId}/undo`);
});
await t("残りがほかの人の担当だけ：空の理由（others）に件数が返る", async () => {
  await q(`UPDATE mc_call_leads SET assigned_to=$2, locked_by=NULL WHERE list_id=$1`, [L1, I1]);
  const j = await call(I2, "GET", "/api/mccall/queue");
  assert.equal(j.items.length, 0); assert.equal(j.why && j.why.others, 6);
  const r = await call(A, "GET", "/api/mccall/readiness");
  const x = r.items.find((y) => y.email === I2); assert.equal(x.level, "stop"); assert.match(x.msg, /ほかの人の担当/);
  await q(`UPDATE mc_call_leads SET assigned_to=NULL WHERE list_id=$1`, [L1]);
});
await t("受付で断られた：断り文句を選んで記録 → 記録に残り、レポートで数えられる", async () => {
  const meta = await call(I1, "GET", "/api/mccall/meta");
  assert.ok(meta.gateReasons.length >= 5 && meta.gateReasons.length <= 8 && meta.gateReasons.includes("その他"), JSON.stringify(meta.gateReasons));
  const id = (await call(I1, "GET", "/api/mccall/queue")).items[0].id;
  await call(I1, "GET", `/api/mccall/leads/${id}?lock=1`);
  const r = await call(I1, "POST", `/api/mccall/leads/${id}/log`, { reach: "gate", outcome: "blocked", reason: meta.gateReasons[0], memo: "受付の女性。来月なら", talkId: TALK, sfPick: {} });
  const g = (await q(`SELECT reason, memo FROM mc_call_logs WHERE id=$1`, [r.logId])).rows[0];
  assert.equal(g.reason, meta.gateReasons[0]); assert.equal(g.memo, "受付の女性。来月なら");
  const rep = await call(A, "GET", "/api/mccall/report?by=user");
  assert.deepEqual(rep.gateReasons, [{ k: meta.gateReasons[0], n: 1 }]);
  const d = await call(I1, "GET", `/api/mccall/leads/${id}`);
  assert.ok(d.timeline.some((x) => x.title.includes(meta.gateReasons[0]) && x.who), "これまでに断り文句とだれが出る");
  // 受付ブロックは終わりにせず、30日後に前回と違う時間帯で掛け直す（2026-12-09。11/26〜12/9 は終わりにしていた）。30日たつまで「かける」には出ない
  assert.equal(r.done, false, "受付ブロックは終わりにしない"); assert.ok(r.nextAt, "受付ブロックは掛け直しが入る");
  const dd = (new Date(r.nextAt) - Date.now()) / 86400e3; assert.ok(dd >= 29.5 && dd < 33, `30日後（土日なら次の平日） ${dd}`);
  assert.ok(!(await call(I1, "GET", "/api/mccall/queue")).items.some((x) => x.id === id), "受付ブロックの会社は30日たつまで「かける」に出ない");
  await call(I1, "POST", `/api/mccall/logs/${r.logId}/undo`); await call(I1, "POST", `/api/mccall/leads/${id}/release`);
  assert.equal((await q(`SELECT done FROM mc_call_leads WHERE id=$1`, [id])).rows[0].done, false, "取り消すと終わりも戻る");
});
await t("飛ばす → 記録が残り、レポートの「飛ばした」に同じ会社は1社で数えられる（コールには数えない）", async () => {
  const before = await call(A, "GET", "/api/mccall/report?by=user");
  const id = (await call(I1, "GET", "/api/mccall/queue")).items[0].id;
  await call(I1, "GET", `/api/mccall/leads/${id}?lock=1`);
  await call(I1, "POST", `/api/mccall/leads/${id}/skip`); await call(I1, "POST", `/api/mccall/leads/${id}/skip`);
  assert.equal((await q(`SELECT locked_by FROM mc_call_leads WHERE id=$1`, [id])).rows[0].locked_by, null, "飛ばすと開いていた印が外れる");
  const rep = await call(A, "GET", "/api/mccall/report?by=user");
  assert.equal(rep.total.skipped, (before.total.skipped || 0) + 1); assert.equal(rep.total.calls, before.total.calls);
  assert.equal(rep.rows.find((r) => r.key === I1).skipped, 1);
  const day = await call(A, "GET", "/api/mccall/report?by=day");
  assert.equal(day.rows.reduce((a, r) => a + r.skipped, 0), 1);
  // 飛ばした会社は、飛ばした本人の「かける」にもう出ない（2026-12-02 福井さん「飛ばした企業は今後出てこないように」）
  assert.ok(!(await call(I1, "GET", "/api/mccall/queue")).items.some((x) => x.id === id), "飛ばした会社は本人の「かける」に出ない");
  await q(`DELETE FROM mc_call_skips`);
  assert.ok((await call(I1, "GET", "/api/mccall/queue")).items.some((x) => x.id === id), "飛ばした記録が無ければまた出る（外れたのは飛ばしたから）");
});
await t("コールのペース：記録→次の発信の間隔を測り、今日の数字とレポートの時間ごとに出す（2026-11-26）", async () => {
  // 3本記録して、記録の時刻と発信の時刻を並べ直す：1本目 → 3分後に発信（2分超え）→ 1分後に発信（2分以内）
  const ids = (await call(I1, "GET", "/api/mccall/queue")).items.slice(0, 3).map((x) => x.id);
  const logs = [];
  for (const id of ids) { await call(I1, "GET", `/api/mccall/leads/${id}?lock=1`); logs.push((await call(I1, "POST", `/api/mccall/leads/${id}/log`, { reach: "none", outcome: "no_answer", talkId: TALK, sfPick: {}, dialAt: Date.now() })).logId); }
  const base = Date.now() - 30 * 60e3;
  const set = (i, rec, dial) => q(`UPDATE mc_call_logs SET created_at=$2, dialed_at=$3 WHERE id=$1`, [logs[i], new Date(base + rec), dial == null ? null : new Date(base + dial)]);
  await set(0, 60e3, 0); await set(1, 5 * 60e3, 60e3 + 180e3); await set(2, 7 * 60e3, 5 * 60e3 + 60e3);
  const st = await call(I1, "GET", "/api/mccall/stats");
  assert.ok(st.pace && st.pace.target === 17 && st.pace.gapSec === 120, JSON.stringify(st.pace));
  assert.deepEqual({ n: st.pace.today.n, ok: st.pace.today.ok, over: st.pace.today.over }, { n: 2, ok: 1, over: 1 });
  const rep = await call(A, "GET", "/api/mccall/report?by=user");
  const me1 = rep.pace.rows.find((r) => r.key === I1);
  assert.ok(me1 && me1.calls === 3 && me1.gap.n === 2 && me1.gap.over === 1, JSON.stringify(rep.pace));
  const mine = await call(I1, "GET", "/api/mccall/report?by=day");
  assert.equal(mine.pace.by, "day"); assert.equal(mine.pace.rows.length, 1);
  for (const id of logs) await call(A, "POST", `/api/mccall/logs/${id}/undo`);
  for (const id of ids) await q(`UPDATE mc_call_leads SET locked_by=NULL WHERE id=$1`, [id]);
});
await t("メールで登録：名前で当たらない人（Raia Naito）は、内藤さんの行にメールを登録するとインターンになる", async () => {
  assert.equal((await call(ROMAJI.email, "GET", "/api/mccall/queue")).why.kind, "notIntern");
  const ppl = await call(A, "GET", "/api/mccall/people");
  const naito = ppl.rows.find((r) => r.kind === "is" && r.key === "内藤賴郁亜");
  assert.ok(naito && !naito.email && naito.guess === I2, "未登録の行に名前で当たった人を候補で出す");
  assert.ok(ppl.rows.filter((r) => r.kind === "is").length === 8 && ppl.rows.some((r) => r.kind === "admin") && ppl.rows.some((r) => r.kind === "sales"));
  await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "内藤賴郁亜", email: ROMAJI.email });
  assert.ok((await call(ROMAJI.email, "GET", "/api/mccall/queue")).items.length > 0, "メールで登録した人の「かける」に会社が出る");
});
await t("メールが登録された名簿の人には、同じ名前の別アカウントは名前で入り込めない", async () => {
  const j = await call(I2, "GET", "/api/mccall/queue");   // 「内藤 頼郁亜」の名前のアカウント
  assert.equal(j.items.length, 0); assert.equal(j.why.kind, "notIntern");
});
await t("readiness：メール登録ずみの人はそのメールで出し、未登録の人には「メール未登録」と出す", async () => {
  const r = await call(A, "GET", "/api/mccall/readiness");
  const naito = r.items.find((x) => x.key === "内藤賴郁亜"); assert.equal(naito.email, ROMAJI.email, JSON.stringify(r.items.map((x) => [x.key, x.email, x.noEmail]))); assert.equal(naito.noEmail, false);
  const mori = r.items.find((x) => x.email === I1); assert.equal(mori.noEmail, true); assert.match(mori.msg, /メール未登録/);
  assert.ok(!r.items.some((x) => x.email === I2), "名前だけ同じ別アカウントは名簿の人として出ない");
});
await t("メールで登録した管理者は、苗字が違っても管理者になる。外すと戻る。存在しないメールは断る", async () => {
  await assert.rejects(call(OUTSIDER.email, "GET", "/api/mccall/readiness"));
  await call(A, "PUT", "/api/mccall/people", { kind: "admin", key: "山田", email: OUTSIDER.email });
  assert.ok((await call(OUTSIDER.email, "GET", "/api/mccall/readiness")).ok);
  await call(A, "PUT", "/api/mccall/people", { kind: "admin", key: "山田", email: "" });
  await assert.rejects(call(OUTSIDER.email, "GET", "/api/mccall/readiness"));
  await assert.rejects(call(A, "PUT", "/api/mccall/people", { kind: "is", key: "森康晴", email: "nobody@test.local" }));
  await assert.rejects(call(I1, "PUT", "/api/mccall/people", { kind: "is", key: "森康晴", email: I1 }), "インターンは登録できない");
});
await t("営業と管理者を兼ねる人（齊藤さん等）：同じメールを営業と管理者の両方に登録でき、片方を外してももう片方は残る", async () => {
  await call(A, "PUT", "/api/mccall/people", { kind: "sales", key: "齊藤玲耶", email: OUTSIDER.email });
  await call(A, "PUT", "/api/mccall/people", { kind: "admin", key: "齊藤", email: OUTSIDER.email });
  const ppl = await call(A, "GET", "/api/mccall/people");
  assert.equal(ppl.rows.find((r) => r.kind === "sales" && r.key === "齊藤玲耶").email, OUTSIDER.email);
  assert.equal(ppl.rows.find((r) => r.kind === "admin" && r.key === "齊藤").email, OUTSIDER.email);
  assert.ok((await call(OUTSIDER.email, "GET", "/api/mccall/readiness")).ok, "管理者として入れる");
  await call(A, "PUT", "/api/mccall/people", { kind: "admin", key: "齊藤", email: "" });
  await assert.rejects(call(OUTSIDER.email, "GET", "/api/mccall/readiness"));
  assert.equal((await call(A, "GET", "/api/mccall/people")).rows.find((r) => r.kind === "sales" && r.key === "齊藤玲耶").email, OUTSIDER.email, "営業の登録は残る");
  await call(A, "PUT", "/api/mccall/people", { kind: "sales", key: "齊藤玲耶", email: "" });
});
await t("リストとトークの対応：ほかのリストのトークを写せる・同じ印が付く・最後の1本は外せない・管理者だけ", async () => {
  const L2 = (await call(A, "POST", "/api/mccall/lists", { name: "試験リスト（対応）", members: [] })).id;
  try {
    let m = await call(A, "GET", "/api/mccall/talk-map");
    const a1 = m.talks.find((x) => x.listId === L1 && x.label === "A"); assert.ok(a1, "L1 のトーク A が一覧に出る");
    assert.ok(!m.talks.some((x) => x.listId === L2) && m.lists.some((l) => l.id === L2), "トークの無いリストも行として出る");
    await call(A, "PUT", "/api/mccall/talk-map", { to: L2, label: "B", from: a1.id });
    m = await call(A, "GET", "/api/mccall/talk-map");
    const b2 = m.talks.find((x) => x.listId === L2 && x.label === "B"); const a1b = m.talks.find((x) => x.listId === L1 && x.label === "A");
    assert.ok(b2 && b2.same && b2.same === a1b.same, "写したトークに、写し元と同じ印が付く");
    assert.equal(a1b.id, a1.id, "写し元のトークは変わらない（版が増えない）");
    await assert.rejects(call(A, "PUT", "/api/mccall/talk-map", { to: L2, label: "B", from: null }), /400/, "最後の1本は外せない");
    await assert.rejects(call(I1, "GET", "/api/mccall/talk-map"), /403/, "管理者でない人は見られない");
    await call(A, "PUT", "/api/mccall/talk-map", { to: L2, label: "A", from: a1.id });
    await call(A, "PUT", "/api/mccall/talk-map", { to: L2, label: "B", from: null });
    const left = (await q(`SELECT label, ver, active FROM mc_call_talks WHERE list_id=$1 ORDER BY id`, [L2])).rows;
    assert.deepEqual(left.map((r) => `${r.label}${r.ver}${r.active ? "+" : "-"}`), ["B1-", "A1+"], "外した欄は前の版として残る");
  } finally { await call(A, "PATCH", `/api/mccall/lists/${L2}`, { closed: true }); }
});
// ---------- アポ施策①③（2026-11-23・11/30 今の作りに入れ直し）：不在の「いる時間」と、担当者と話せた会社の次の日時 ----------
//   今の作りを優先：受付ブロックは終わりのまま（11/26）。人が選んだ時刻・相手指定の再架電・検討時期待ちとぶつからないこと
const { nextAfterTalk, nearerWhen, AFTER } = await import(pathToFileURL(path.join(ROOT, "server", "mccadence.js")).href);
const jst = (d) => { const x = new Date(new Date(d).getTime() + 9 * 3600e3); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), wd: x.getUTCDay() }; };
const at = (s) => new Date(`${s}+09:00`);   // 日本時間で書いた日時
await t("③の決まり（日時を決める関数）：また話す・資料＝2営業日後の同じ時間帯／時期の断り＝検討時期の前月・無ければ90日後／受付ブロック・ほかの断りは既定なし", async () => {
  const fri = at("2026-11-27T15:10:00");   // 金曜 15時台
  const f = nextAfterTalk({ now: fri, outcome: "follow" });
  assert.deepEqual([jst(f.at).m, jst(f.at).d, jst(f.at).h], [12, 1, 15], "金曜のまた話す → 火曜の15時"); assert.equal(f.parked, false);
  const d = nextAfterTalk({ now: at("2026-11-23T19:30:00"), outcome: "doc_send" });
  assert.deepEqual([jst(d.at).d, jst(d.at).h], [25, 17], "夜に記録しても掛ける時間帯（17時まで）に収める");
  const r = nextAfterTalk({ now: fri, outcome: "reject", reason: "時期が合わない", when: "4月" });
  assert.deepEqual([jst(r.at).y, jst(r.at).m, jst(r.at).d, jst(r.at).h], [2027, 3, 1, 10], "検討時期4月 → 3月の頭"); assert.equal(r.parked, true);
  const r1 = nextAfterTalk({ now: fri, outcome: "reject", reason: "時期が合わない", when: "12月" });
  assert.ok(jst(r1.at).m === 12 && (r1.at - fri) / 86400e3 > 10, "前月が今月なら10営業日あける");
  const r2 = nextAfterTalk({ now: fri, outcome: "reject", reason: "今は必要ない" });
  assert.ok(Math.abs((r2.at - fri) / 86400e3 - AFTER.laterDays) < 4, "検討時期が無ければ90日後");
  assert.equal(nextAfterTalk({ now: fri, outcome: "reject", reason: "他社を使っている" }), null, "ほかの断り理由は今までどおり終わり");
  assert.equal(nextAfterTalk({ now: fri, outcome: "blocked", reason: "営業電話はお断り" }), null, "受付ブロックは終わりのまま（11/26）");
  assert.equal(nearerWhen("6月", "2月", fri), "2月", "④と㉖のうち先に来るほう"); assert.equal(nearerWhen("", "3月", fri), "3月"); assert.equal(nearerWhen("未定", "", fri), "");
});
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: Array.from({ length: 9 }, (_, i) => ({ company: `株式会社 施策${i + 1}`, phone: `06-1111-20${String(i).padStart(2, "0")}`, person: "" })) });
const P3 = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 AND company LIKE '%施策%' ORDER BY id`, [L1])).rows.map((r) => r.id);
await q(`UPDATE mc_call_leads SET assigned_to=NULL, locked_by=NULL, done=false WHERE id = ANY($1::int[])`, [P3]);
const logAs = async (id, body) => { await call(I1, "GET", `/api/mccall/leads/${id}?lock=1`); return call(I1, "POST", `/api/mccall/leads/${id}/log`, { talkId: TALK, sfPick: {}, ...body }); };
const leadRow = async (id) => (await q(`SELECT next_at, next_why, done, gate, parked_at, last_outcome FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
const absBefore = +(await q(`SELECT count(*) AS n FROM mc_call_logs WHERE NOT undone AND outcome='absent'`)).rows[0].n;
await t("①不在で「夕方」を押す → 受付で聞けたこと（gate.hours）に入り、掛け直しが夕方（17時）に寄る。記録に hours_ask が残る", async () => {
  const r = await logAs(P3[0], { reach: "gate", outcome: "absent", hoursAsk: "夕方", gate: { name: "", hours: "", direct: "" } });
  const L = await leadRow(P3[0]);
  assert.equal(L.gate && L.gate.hours, "夕方"); assert.equal(jst(L.next_at).h, 17, `掛け直しの時：${jst(L.next_at).h}`); assert.match(L.next_why, /夕方/);
  assert.equal((await q(`SELECT hours_ask FROM mc_call_logs WHERE id=$1`, [r.logId])).rows[0].hours_ask, "夕方");
});
await t("①不在で「聞けず」→ 今までどおり自動の掛け直し。前回聞いた時間があればそれを使う。時刻を手で選べばそちらが優先", async () => {
  const r = await logAs(P3[1], { reach: "gate", outcome: "absent", hoursAsk: "聞けず", gate: {} });
  const L = await leadRow(P3[1]);
  assert.ok(!(L.gate && L.gate.hours)); assert.ok(L.next_at && new Date(L.next_at) > new Date()); assert.doesNotMatch(L.next_why, /受付で聞いた/);
  assert.equal((await q(`SELECT hours_ask FROM mc_call_logs WHERE id=$1`, [r.logId])).rows[0].hours_ask, "聞けず");
  await logAs(P3[0], { reach: "gate", outcome: "absent", hoursAsk: "聞けず", gate: { hours: "夕方" } });   // 画面は前回の「夕方」を送る
  assert.match((await leadRow(P3[0])).next_why, /夕方/, "前回聞いた夕方に掛け直す");
  const pick = new Date(Date.now() + 2 * 3600e3).toISOString();
  await logAs(P3[8], { reach: "gate", outcome: "absent", hoursAsk: "", nextAt: pick, callbackSource: "self", gate: {} });
  assert.equal(new Date((await leadRow(P3[8])).next_at).toISOString(), pick, "手で選んだ時刻（11-23u・カレンダー）が優先");
});
await t("①レポート：不在の記録のうち「いる時間」を聞けた数が出る（個人の一覧・週次のまとめ・insight）", async () => {
  const rc = await call(I1, "GET", "/api/mccall/report/calls");
  const abs = rc.items.filter((x) => x.outcome === "absent");
  assert.equal(abs.filter((x) => ["午前", "昼", "午後", "夕方"].includes(x.hoursAsk)).length, 1, "聞けた1件"); assert.equal(abs.length, absBefore + 4);
  const rep = await call(A, "GET", "/api/mccall/report?by=user");
  assert.equal(rep.total.absent, absBefore + 4); assert.equal(rep.total.absentHrs, 1);
  const ins = await call(A, "GET", "/api/mccall/insight");
  assert.deepEqual(ins.absentHours, { absent: absBefore + 4, hrs: 1 });
});
await t("③また話す（時刻なし）→ 2営業日後の、話せた時間帯。同じ日に「かける」に戻らない", async () => {
  const r = await logAs(P3[2], { reach: "person", outcome: "follow", hearing: {} });
  const L = await leadRow(P3[2]); const now = new Date();
  assert.equal(L.done, false); assert.ok(r.nextAt, "次の日時が返る（画面の知らせに出る）"); assert.notEqual(L.next_why, "記録した人が決めた時刻", "人が決めた約束とは分ける（追いかけの一覧・時期待ちの例外に入れない）");
  const h = Math.min(17, Math.max(9, jst(now).h)); assert.equal(jst(L.next_at).h, h, "話せた時間帯");
  const days = (new Date(L.next_at) - now) / 86400e3; assert.ok(days > 1 && days < 5, `2営業日後：${days.toFixed(1)}日`);
});
await t("③時刻を選ばない「資料を送る」→ 2営業日後（終わり扱いにしない）。時刻を選べば・相手が日時を指定すればそちらが優先", async () => {
  await logAs(P3[3], { reach: "person", outcome: "doc_send", hearing: {} });
  const L = await leadRow(P3[3]); assert.equal(L.done, false); assert.ok(L.next_at && (new Date(L.next_at) - Date.now()) / 86400e3 > 1);
  const pick = new Date(Date.now() + 7 * 86400e3).toISOString();
  await logAs(P3[3], { reach: "person", outcome: "doc_send", hearing: {}, nextAt: pick, callbackSource: "self" });
  assert.equal(new Date((await leadRow(P3[3])).next_at).toISOString(), pick);
  const cust = new Date(Date.now() + 3 * 86400e3).toISOString();
  const r = await logAs(P3[4], { reach: "person", outcome: "follow", hearing: {}, nextAt: cust, callbackSource: "customer", customerQuote: "木曜の15時にお電話ください" });
  const L4 = await leadRow(P3[4]); assert.equal(new Date(L4.next_at).toISOString(), cust, "相手指定の再架電の日時"); assert.equal(L4.next_why, "記録した人が決めた時刻");
  await call(I1, "POST", `/api/mccall/logs/${r.logId}/undo`);
});
await t("③「時期が合わない」→ 検討時期（④と㉖の先に来るほう）の前月に再開／「今は必要ない」（時期なし）→ 90日後。終わりにせず休ませる。ほかの断りは終わり", async () => {
  const cur = jst(new Date()).m; const mon = (k) => ((cur + k - 1) % 12) + 1;
  await logAs(P3[5], { reach: "person", outcome: "reject", reason: "時期が合わない", hearing: { when: `${mon(5)}月`, budgetWhen: `${mon(3)}月` } });
  let L = await leadRow(P3[5]); assert.equal(L.done, false); assert.ok(L.parked_at); assert.equal(jst(L.next_at).m, mon(2), `検討時期${mon(3)}月（予算）の前月`); assert.ok(jst(L.next_at).d <= 3);
  await logAs(P3[6], { reach: "person", outcome: "reject", reason: "今は必要ない", hearing: {} });
  L = await leadRow(P3[6]); assert.equal(L.done, false); assert.ok(Math.abs((new Date(L.next_at) - Date.now()) / 86400e3 - 90) < 4);
  await logAs(P3[7], { reach: "person", outcome: "reject", reason: "他社を使っている", hearing: {} });
  assert.equal((await leadRow(P3[7])).done, true, "ほかの断り理由は今までどおり終わり");
});
await t("③記録した会社は、その日のうちに「かける」に戻ってこない。取り消せば元に戻る", async () => {
  const j = await call(I1, "GET", "/api/mccall/queue");
  for (const id of P3.slice(0, 8).filter((x) => x !== P3[4])) assert.ok(   // P3[4] は上で取り消したので戻ってよい
    !j.items.some((x) => x.id === id), `会社 ${id} が戻ってきている`);
  const last = (await q(`SELECT id FROM mc_call_logs WHERE lead_id=$1 AND NOT undone ORDER BY id DESC LIMIT 1`, [P3[5]])).rows[0].id;
  await call(I1, "POST", `/api/mccall/logs/${last}/undo`);
  const L = await leadRow(P3[5]); assert.equal(L.next_at, null); assert.equal(L.parked_at, null); assert.equal(L.done, false);
  const meta = await call(I1, "GET", "/api/mccall/meta");
  assert.deepEqual(meta.pauseReasons, ["時期が合わない", "今は必要ない"]); assert.equal(meta.after.followDays, 2);
});
// 次の試験（相手指定の再架電）が使う会社と混ざらないよう、ここで使った会社は終わりにしておく
await q(`UPDATE mc_call_leads SET done=true, locked_by=NULL WHERE id = ANY($1::int[])`, [P3]);

await t("相手指定だけを勤務者へ渡し、Zoom発信と合った時だけ達成になる", async () => {
  const I2 = INTERNS[7].email;
  const id = ids[0], url = `/api/mccall/leads/${id}/log`;
  const follow = {reach:"person",outcome:"follow",nextAt:new Date(Date.now()+3600000).toISOString()};
  const self = await call(I1,"POST",url,{...follow,callbackSource:"self"});
  assert.equal((await call(A,"GET","/api/mccall/callbacks")).items.length,0);
  await call(I1,"POST",`/api/mccall/logs/${self.logId}/undo`);
  await assert.rejects(call(I1,"POST",url,{...follow,callbackSource:"customer"}));
  const promise = await call(I1,"POST",url,{...follow,callbackSource:"customer",customerQuote:"今日の15時に電話してください"});
  const dial = Date.now();
  await q("UPDATE mc_call_logs SET next_at=$2 WHERE id=$1",[promise.logId,new Date(dial-1000)]);
  const board = async who => (await call(who,"GET","/api/mccall/callbacks")).items;
  assert.equal((await board(I1)).length,0);
  assert.equal((await board(I2))[0].owner,I2);
  const result = {callbackId:promise.logId,reach:"none",outcome:"no_answer",phone:"0300009000",dialAt:dial};
  await assert.rejects(call(I1,"POST",url,result));
  const attempt = await call(I2,"POST",url,result);
  assert.equal((await board(A))[0].onTime,false);
  await q("INSERT INTO mc_zoom_calls(id,at,direction,peer,owner_email) VALUES ('cb-fixture',$1,'outbound','0300009000',$2)",[new Date(dial),I2]);
  assert.equal((await board(A))[0].onTime,true);
  await call(I2,"POST",`/api/mccall/logs/${attempt.logId}/undo`);
  assert.equal((await board(A))[0].onTime,false);
  await call(I1,"POST",`/api/mccall/logs/${promise.logId}/undo`);
});
// ---------- アポの必須確認を、受付で聞いた名前・かけた番号で補う（2026-12-01 Item 24） ----------
//   server/mccall.js に apoContact が2つあり、あとの版だけが効いて、補う値が空のまま必須確認にかかっていた。
//   関数だけの試験（dev/mchearing_check.mjs）では「記録の入口がその関数を正しく呼んでいるか」までは分からないので、本物の入口で確かめる
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [1, 2].map((i) => ({ company: `株式会社 連絡先${i}`, phone: `06-3333-400${i}`, person: "担当者" })) });
const PC = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 AND company LIKE '%連絡先%' ORDER BY id`, [L1])).rows.map((r) => r.id);
await q(`UPDATE mc_call_leads SET assigned_to=NULL, locked_by=NULL, done=false, gate=NULL, info=NULL, hearing=NULL WHERE id = ANY($1::int[])`, [PC]);
const META = await call(I1, "GET", "/api/mccall/meta");
// 27卒採用状況（Must）の4つだけ聞けている（担当者の氏名・メール・電話は、ヒアリング欄に入れていない）
const hearReq = { target: 5, hired: 2, contact: 120, need: `困りごと：${META.needChoices.pains[0]}` };
const tryApo = async (id, body) => {
  await call(I1, "GET", `/api/mccall/leads/${id}?lock=1`);
  const r = await realFetch(`${base}/api/mccall/leads/${id}/log`, { method: "POST", headers: { "content-type": "application/json", cookie: jar[I1] || "" },
    body: JSON.stringify({ talkId: TALK, sfPick: {}, reach: "person", outcome: "apo", apoAt: new Date(Date.now() + 3 * 86400e3).toISOString(), hearing: hearReq, ...body }) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const apoLogs = async (id) => +(await q(`SELECT count(*) AS n FROM mc_call_logs WHERE lead_id=$1 AND outcome='apo' AND NOT undone`, [id])).rows[0].n;
await t("アポの必須確認：受付で聞いた名前・かけた番号・会社のメールが無いときは、今どおり止めて聞く（担当者氏名・メール・電話）", async () => {
  await q(`UPDATE mc_call_leads SET phone='' WHERE id=$1`, [PC[0]]);   // かけた番号も残っていない会社
  const r = await tryApo(PC[0], {});
  assert.equal(r.status, 400, JSON.stringify(r));
  for (const x of ["担当者氏名", "担当者メール", "担当者電話"]) assert.ok((r.missing || []).includes(x), `${x} を聞いていない：${JSON.stringify(r.missing)}`);
  assert.equal(await apoLogs(PC[0]), 0, "止めたのに記録が残っている");
});
await t("アポの必須確認：今回の記録で受付から聞いた名前・今回かけた番号・直した会社のメールで補われ、アポを記録できる", async () => {
  await q(`UPDATE mc_call_leads SET info='{"email":"saiyo@example.co.jp"}' WHERE id=$1`, [PC[0]]);
  // 名前だけ補えないとき（仮置きの「担当者」）は、名前だけ聞く
  const ng = await tryApo(PC[0], { gate: { name: "担当者" }, phone: "06-3333-4001" });
  assert.equal(ng.status, 400); assert.deepEqual(ng.missing, ["担当者氏名"]);
  const r = await tryApo(PC[0], { gate: { name: "佐藤様" }, phone: "06-3333-4001" });
  assert.equal(r.status, 200, `補われずに止まった：${JSON.stringify(r.missing || r)}`); assert.ok(r.logId);
  assert.equal(await apoLogs(PC[0]), 1);
  await call(I1, "POST", `/api/mccall/logs/${r.logId}/undo`);
});
await t("アポの必須確認：前の架電で受付から聞いてリードに残っている名前・リードの電話でも補われる", async () => {
  await q(`UPDATE mc_call_leads SET gate='{"name":"高橋"}', info='{"contacts":[{"email":"jinji@example.co.jp"}]}' WHERE id=$1`, [PC[1]]);
  const r = await tryApo(PC[1], {});
  assert.equal(r.status, 200, `補われずに止まった：${JSON.stringify(r.missing || r)}`);
  await call(I1, "POST", `/api/mccall/logs/${r.logId}/undo`);
});
await q(`UPDATE mc_call_leads SET done=true, locked_by=NULL WHERE id = ANY($1::int[])`, [PC]);

await t("アプローチ禁止の名簿が読めない：エラーにせず、止めている理由（stop=ban）を返す", async () => {
  await q(`ALTER TABLE approach_bans RENAME TO approach_bans_test_off`);
  try {
    await new Promise((r) => setTimeout(r, 61000));   // 名簿は60秒覚えているので、読み直すまで待つ
    const j = await call(I1, "GET", "/api/mccall/queue");
    assert.equal(j.items.length, 0); assert.equal(j.stop, "ban");
    const r = await call(A, "GET", "/api/mccall/readiness"); assert.equal(r.banOk, false);
  } finally { await q(`ALTER TABLE approach_bans_test_off RENAME TO approach_bans`); }
});

console.log(`\n${failed ? `${failed} 件 失敗` : "すべて通りました"}（通った ${n} 件）`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
