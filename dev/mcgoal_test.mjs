// デイリー目標と朝の通知（2026-12-01 福井さん・第3段）を、本物のサーバーと手元のデータベースで通す試験
//
// 何を確かめるか：
//   1. シフト表の今日の時間 × 1時間17本＝コール、× 接続率＝担当者、÷ アポ1件あたりの時間＝アポ（シフトが無い・休みの人は目標なし）
//   2. 平日 9:30 を過ぎた最初の見回りで、本人（1対1）とチーム（通知先が無ければ管理者）に1回だけ送る。土日・休業日・お昼より後は送らない
//   3. 前日（月曜なら金曜）の実績と目標の比べを1行つける
//   4. 画面：架電画面の「今日の数字」に自分の目標が付く。インターン生は自分の行だけ・管理者は全員と設定。設定の確かめ
//
// 本番に何も届かないように：DB は PGlite（メモリだけ）。Chat は偽物（mcgoal.js・mcwatch.js の _test）。シフト表も偽物。外への通信は全部断る。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入った dev/demo> node dev/mcgoal_test.mjs
process.env.MC_TODAY_N = "100";   // 切り出しに戻したとき（MC_TODAY_CUT=1）は今日の分を100件として確かめる（本番は200件）
// 2026-12-10：ふだんは毎朝の切り出しが無いので、今日の分の件数の目標は null（「かけるリストを上から順にかける」と書く）
const TG = process.env.MC_TODAY_CUT === "1" ? 100 : null;
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8497, PG_PORT = 18497;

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

const G = await import(pathToFileURL(path.join(ROOT, "server", "mcgoal.js")).href);
const W = await import(pathToFileURL(path.join(ROOT, "server", "mcwatch.js")).href);
const sent = [];
const fake = async (to, text) => { sent.push({ to, text }); return { ok: true }; };
G._test.setNotify(fake); W._test.setNotify(fake);
const jt = (s) => new Date(s + "+09:00");

// ---------- 準備 ----------
for (const u of [ADMIN, ...INTERNS]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = INTERNS[0].email, CHO = INTERNS[1].email, NAITO = INTERNS[3].email;
await q(`UPDATE settings SET data = data || $1::jsonb WHERE id=1`, [JSON.stringify({ mcWatchTo: A, closedDays: ["2026-12-03"] })]);
// シフト表（名前は名簿の書き方。種類ごとの時間は shiftTypes から＝ここでは決め打ち）
const SH = { hoursByType: { A: 5, B: 3.5 }, apoTargetHours: 2.5, shifts: {
  "森康晴": { "2026-11-27": "A", "2026-11-30": "A", "2026-12-01": "A", "2026-12-02": "A", "2026-12-04": "A" },
  "趙彩娟": { "2026-12-01": "B", "2026-12-02": "B", "2026-12-04": "B" },
  "内藤賴郁亜": { "2026-12-02": "off" },
} };
G._test.setShifts("2026-11", SH); G._test.setShifts("2026-12", SH);
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "目標の試験リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: [{ company: "株式会社 目標1", phone: "03-0000-7101", person: "担当" }] });
const lead = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1`, [L1])).rows[0].id;
async function addLog(caller, at, o = {}) {
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, created_at, dialed_at, sf_task_id) VALUES ($1,$2,$3,$4,$5,$6,$7,'00T000000000001')`,
    [lead, L1, caller, o.reach || "none", o.outcome || "no_answer", at, o.dialed || at]);
}
// 12/1（火）の森さん：10時台〜12時台に 30コール（担当者 3・アポ 1）。間隔はおおむね 1分半
{ const t0 = jt("2026-12-01T10:00:00").getTime();
  for (let i = 0; i < 30; i++) { const at = new Date(t0 + i * 4 * 60e3); await addLog(MORI, at, { dialed: new Date(at.getTime() - 150e3), reach: i % 10 === 0 ? "person" : "none", outcome: i === 5 ? "apo" : "no_answer" }); } }

await t("純粋な決まり：目標の数・休みの日・前の営業日", async () => {
  assert.deepEqual(G.planNumbers(5, { perHour: 17, connRate: 0.08, apoHours: 2.5 }), { hours: 5, calls: 85, person: 7, apo: 2, today: TG });
  assert.equal(G.planNumbers(0, { perHour: 17, connRate: 0.08, apoHours: 3 }), null);
  assert.ok(G.isOffDay("2026-12-05") && G.isOffDay("2026-12-03", {}, ["2026-12-03"]) && G.isOffDay("2026-12-30") && G.isOffDay("2026-11-23", { "2026-11-23": "勤労感謝の日" }));
  assert.ok(!G.isOffDay("2026-12-02"));
  assert.equal(G.prevWorkDay("2026-11-30"), "2026-11-27", "月曜の前は金曜");
  assert.equal(G.prevWorkDay("2026-12-04", {}, ["2026-12-03"]), "2026-12-02", "休業日を飛ばす");
  assert.match(G.compareLine({ calls: 30, person: 3, apo: 1, perHour: 10, gap: { n: 29, ok: 29 } }, { calls: 85, person: 7, apo: 2 }), /コール 30\/85（35%）・担当者 3\/7・アポ 1\/2・1時間 10本・2分以内 100%/);
  assert.equal(G.compareLine(null, null), "シフトなし・記録なし");
});

await t("今日の目標（管理者は全員・インターン生は自分だけ）：シフト × 17・接続率は記録が少ないので既定 8%・アポは表の 2.5時間に1件", async () => {
  G._test.setNow(jt("2026-12-02T09:00:00")); G._test.clearMemo();
  const j = await call(A, "GET", "/api/mccall/goal?day=2026-12-02");
  const by = Object.fromEntries(j.rows.map((r) => [r.email, r]));
  assert.equal(j.rule.perHour, 17); assert.equal(j.rule.apoHours, 2.5); assert.equal(j.rule.connFrom, "既定");
  assert.deepEqual(by[MORI].goal, { hours: 5, calls: 85, person: 7, apo: 2, today: TG });
  assert.equal(by[CHO].goal.calls, 60); assert.equal(by[CHO].goal.apo, 1.4);
  assert.equal(by[NAITO].goal, null); assert.equal(by[NAITO].shift.type, "off");
  assert.equal(by[INTERNS[2].email].shift, null, "シフト表に行が無い人");
  assert.ok(j.cfg && Array.isArray(j.targets));
  const mine = await call(MORI, "GET", "/api/mccall/goal?day=2026-12-02");
  assert.equal(mine.rows.length, 1); assert.equal(mine.rows[0].email, MORI); assert.equal(mine.cfg, undefined);
  const st = await call(MORI, "GET", "/api/mccall/stats");
  assert.equal(st.goal.calls, 85); assert.equal(st.goal.shift, "A");
});

await t("朝の通知：9:30 より前は送らない → 9:35 に本人2人＋チーム（管理者）へ1回だけ。前日の実績つき", async () => {
  sent.length = 0;
  assert.equal(await G.checkMorning({ now: jt("2026-12-02T09:20:00") }), false);
  assert.equal(await G.checkMorning({ now: jt("2026-12-02T09:35:00") }), true);
  const to = sent.map((x) => x.to).sort();
  assert.deepEqual(to, [A, CHO, MORI].sort(), "休み・シフトなしの人には送らない");
  const m = sent.find((x) => x.to === MORI).text;
  assert.match(m, /今日の目標（12\/2（水））/); assert.match(m, /コール 85本/); assert.match(m, /担当者と話す 7件/); assert.match(m, /アポ 2件/); assert.match(m, TG ? /かけるリスト 100件をかけ切る/ : /かけるリストを上から順にかける/);
  assert.match(m, /前日（12\/1（火））：コール 30\/85（35%）・担当者 3\/7・アポ 1\/2/);
  assert.match(m, /2分以内 100%/, "前の記録から次の発信まで 1分30秒");
  const team = sent.find((x) => x.to === A).text;
  assert.match(team, /出勤 2人・シフト 8.5時間/); assert.match(team, /合計：コール 145/); assert.match(team, /シフト表に今日の行が無い人：/);
  assert.equal(await G.checkMorning({ now: jt("2026-12-02T09:45:00") }), false, "同じ日は2回送らない");
  assert.equal(sent.length, 3);
});

await t("土日・休業日・お昼より後は送らない／設定で止められる", async () => {
  sent.length = 0;
  assert.equal(await G.checkMorning({ now: jt("2026-12-05T09:40:00") }), false, "土曜");
  assert.equal(await G.checkMorning({ now: jt("2026-12-03T09:40:00") }), false, "休業日");
  assert.equal(await G.checkMorning({ now: jt("2026-12-04T12:10:00") }), false, "お昼より後");
  await call(A, "POST", "/api/mccall/goal/config", { on: false });
  assert.equal(await G.checkMorning({ now: jt("2026-12-04T09:40:00") }), false, "止めている");
  await call(A, "POST", "/api/mccall/goal/config", { on: true });
  assert.equal(sent.length, 0);
});

await t("設定：数字を変えると目標が変わる・おかしな値は断る・インターン生は変えられない", async () => {
  await assert.rejects(call(A, "POST", "/api/mccall/goal/config", { at: "13:00" }), /6:00/);
  await assert.rejects(call(A, "POST", "/api/mccall/goal/config", { perHour: 100 }), /1〜60/);
  await assert.rejects(call(MORI, "POST", "/api/mccall/goal/config", { perHour: 20 }));
  await call(A, "POST", "/api/mccall/goal/config", { perHour: 20, connRate: 10, apoHours: "", at: "9:15" });
  const j = await call(A, "GET", "/api/mccall/goal?day=2026-12-02");
  const m = j.rows.find((r) => r.email === MORI);
  assert.deepEqual(m.goal, { hours: 5, calls: 100, person: 10, apo: 2, today: TG });
  assert.equal(j.cfg.at, 9 * 60 + 15); assert.equal(j.rule.connFrom, "設定");
  assert.equal(m.actual.calls, 0, "12/2 はまだ記録なし");
  await call(A, "POST", "/api/mccall/goal/config", { perHour: "", connRate: "" });
});

await t("管理者の下見と「自分に試しで送る」：本人・チームには送らない", async () => {
  sent.length = 0;
  G._test.setNow(jt("2026-12-04T09:00:00")); G._test.clearMemo();
  const pre = await call(A, "POST", "/api/mccall/goal/send", {});
  assert.equal(pre.prevDay, "2026-12-02"); assert.match(pre.team, /今日の目標（12\/4（金））/);
  assert.equal(sent.length, 0);
  const r = await call(A, "POST", "/api/mccall/goal/send", { send: "me" });
  assert.equal(r.ok, true); assert.ok(sent.every((x) => x.to === A)); assert.equal(sent.length, 2);
});

console.log(`\n${failed ? `${failed} 件 失敗` : "すべて通りました"}（通った ${n} 件）`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
