// リードの流れ（段4〜6）・今日の100件への組み込み・割り振り（事前表示・確定・取り消し）の試験（2026-11-29 福井さん）
//
// 何を確かめるか：
//   1. 流れ7段の件数（段2 MQL・段3 かけられる・段4 ICP 該当・段5 ICP B 以上・段6 アポ獲得条件・段7 割り振り済み）と落ちた理由
//   2. 管理者が条件を書き直すと、その場の件数が変わる／読めない条件ははじく／保存すると流れが変わる
//   3. 今日の100件：アポ獲得条件に当てはまるコールドはウォームの枠へ、ICP B 以上で理由の無いものはコールド育成の枠
//   4. 割り振り：事前表示（各人の持ち・足す件数・今日の100件の内訳）→ 確定は1回 → 取り消しは1回。ほかの人の会社・持ちは配らない
//
// 使い方：dev/mccall_today_test.mjs と同じ（PGlite は dev/demo か MCCALL_TEST_PGLITE）
//   node dev/mcflow_test.mjs
process.env.MC_TODAY_N = "100";   // 今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8393, PG_PORT = 18393;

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
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
const MORI_U = { email: "mori@test.local", name: "森 康晴" }, NAITO_U = { email: "naito@test.local", name: "内藤 頼郁亜" };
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
//   起動120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」で試験のリードが増えて件数がずれるので、試験では移さない（dev/mcgrppush_test.mjs と同じ）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);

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

// ---------- 準備：人・リスト管理（Bales）の取り込み ----------
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験が120秒を超えると途中でリードが12件足され、
//   切り口・グループの件数がずれて落ちていた。2026-12-02）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U, NAITO_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email, NAITO = NAITO_U.email;
// 名簿（ダッシュボードのインサイド）にメールを結ぶ：割り振りの相手は名簿の人だけ
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "森康晴", email: MORI });
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "内藤賴郁亜", email: NAITO });
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:流れ";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'流れ',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const thisMonth = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
const GOOD = { businessCategory: "金属製造", numberOfEmployees: "150", "leadSources.0.name": "失注リサイクル" };   // 25＋14＋8＋14＝61点（B）
//   [行, 会社名, 中身, ホット度, kinbot の担当, 期待する段, 落ちる理由]
const ROWS = [
  ["a1", "株式会社 流れ製作所A1", GOOD, 3, null, 6],                                         // B・ホット → アポ獲得条件
  ["a2", "株式会社 流れ製作所A2", GOOD, 1, null, 5],                                         // B・理由なし
  ["a3", "流れ市役所", { numberOfEmployees: "150" }, 3, null, 1, "公務（官公庁）"],                // 2026-11-30 から架けるリストの外（段1止まり）
  ["a4", "株式会社 流れA4", {}, 1, null, 4, "ICP スコア50点未満"],                           // 25点
  ["a5", "株式会社 流れA5", { ...GOOD, "lastOpportunity.startedAt": new Date(Date.now() + 5 * 86400e3).toISOString() }, 1, null, 1, "商談の予定がある（今日以降の日付）"],
  ["a6", "株式会社 流れA6", GOOD, 1, null, 1, "アプローチ禁止（kinbot の名簿）"],
  ["a7", "株式会社 流れ製作所A7", { ...GOOD, operatorName: "内藤 賴郁亜" }, 1, null, 5],     // BALES の所有者が内藤さん
  ["a9", "株式会社 流れ製作所A9", { ...GOOD, numberOfEmployees: "300" }, 2, null, 6],        // 25＋12＋8＋14＝59（B）・ウォーム
  ["a10", "株式会社 流れ製作所A10", GOOD, 1, null, 5],
  ["a11", "株式会社 流れA11", { ...GOOD, numberOfEmployees: "40" }, 1, null, 1, "従業員99人以下（リスト管理の対象外）"],
  ["m1", "株式会社 流れ製作所M1", { ...GOOD, operatorName: "森 康晴" }, 1, "森 康晴", 5],
  ["m2", "株式会社 流れM2", { operatorName: "森 康晴" }, 1, "森 康晴", 4],
  ["m3", "株式会社 流れ製作所M3", { ...GOOD, operatorName: "森 康晴", 検討開始時期: thisMonth }, 1, "森 康晴", 6],   // B・コールドだが検討時期が今月
];
let seq = 0;
for (const [k, cn, extra, hot, asg] of ROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, ng, seq) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [LK, k, JSON.stringify({ companyName: cn, companyTel1: `03-7700-${String(1000 + seq).slice(-4)}`, ...extra }), run, hot, asg, k === "a6" ? true : null, seq++]);
const stOf = async () => Object.fromEntries((await q(`SELECT row_key, st, drop FROM mc_flow_rows WHERE list_key=$1`, [LK])).rows.map((r) => [r.row_key, r]));

// ---------- 1. 流れ7段 ----------
let F;
await t("流れ：インサイドは条件を直せない・割り振りできない（管理者だけ）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/flow");
  assert.ok(!j.cfg, "インサイドに設定が見えている");
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 } }), /403/);
  await assert.rejects(call(MORI, "PUT", "/api/mccall/flow/cfg", { cfg: {} }), /403/);
});
await t("流れ：行ごとの段と落ちた理由（MQL・かけられる・公務・ICP の点・アポ獲得条件）", async () => {
  F = await call(A, "GET", "/api/mccall/flow?fresh=1");
  const s = await stOf();
  for (const [k, , , , , st, why] of ROWS) { assert.equal(s[k] && s[k].st, st, `${k} の段が ${s[k] && s[k].st}（${s[k] && s[k].drop}）`); if (why) assert.equal(s[k].drop, why, k); }
});
await t("流れ：5段（全件統合・架けるリスト・ICP B 以上・アポ獲得条件・割り振り済み）の件数・落ちた件数・理由の上位（2026-11-30 MQL・かけられる・ICP 該当をまとめた）", async () => {
  assert.deepEqual(F.steps.map((x) => x.no), [1, 4, 5, 6, 7]); assert.deepEqual(F.steps.map((x) => x.idx), [1, 2, 3, 4, 5]);
  assert.deepEqual(F.steps.map((x) => x.n), [13, 9, 7, 3, 1], JSON.stringify(F.steps.map((x) => [x.no, x.n])));
  assert.deepEqual(F.steps.map((x) => x.drop), [0, 4, 2, 4, 2]);
  for (const w of ["商談の予定がある（今日以降の日付）", "公務（官公庁）", "アプローチ禁止（kinbot の名簿）", "従業員99人以下（リスト管理の対象外）"]) assert.ok(F.steps[1].top.some((x) => x.why === w), w);
  assert.equal(F.steps[4].top[0].why, "まだ配っていない");
  assert.ok(F.cfg && F.cfg.cond && F.fields && F.fields.icp_score, "管理者に設定が返らない");
});
await t("段で見る：架けるリストの件数と、それを分けた温度・ステージ。表も同じ会社だけ（2026-11-30 総数を架けるリストに）", async () => {
  const j = await call(A, "GET", "/api/mochica/bales/tiers");
  assert.equal(j.total, 13); assert.ok(j.mql, "架けるリストが返らない");
  assert.equal(j.mql.total, F.steps[1].n, "流れの架けるリストと数が合わない"); assert.equal(j.mql.total, 9);
  assert.equal(j.mql.h_hot, 1, "ホットは a1 だけ（a3 は公務で外れる）"); assert.equal(j.mql.h_warm, 1); assert.equal(j.mql.h_hot + j.mql.h_warm + j.mql.h_cold, j.mql.total);
  assert.equal(["nurture", "recycle", "archive", "other"].reduce((a, k) => a + j.mql[`s_${k}`], 0), j.mql.total);
  const r = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?uni=mql&limit=100`);
  assert.equal(r.total, j.mql.total);
  const keys = new Set(r.rows.map((x) => x.__k).filter(Boolean));
  for (const k of ["a3", "a5", "a6", "a11"]) assert.ok(!keys.has(k), `${k}（架けるリストの外）が表に出ている`);
  for (const k of ["a1", "a4", "m2"]) assert.ok(keys.has(k), `${k}（架けるリスト）が表に無い`);
  const h = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?uni=mql&hot=hot&limit=100`);
  assert.equal(h.total, 1);
  // 前の画面のリンク（uni=call）も同じ架けるリスト
  const c = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?uni=call&limit=100`);
  assert.equal(c.total, F.steps[1].n);
});
await t("架けるリストの条件：3つ（前の MQL・かけられる・ICP 該当）を混ぜて選べる。商談の予定で外さないと1件増える・アプローチ禁止は切っても外す。段の定義の表にも出る", async () => {
  assert.deepEqual(F.kakeRules.filter((r) => r.g === "call").map((r) => r.k), ["meet", "done", "arch", "eout", "whold", "recent", "rej30", "evGrad", "evEmp"]);   // recent は 2026-12-09 の統合で足した・rej30・evGrad・evEmp は 2026-12-11 の必須の証拠（server/mcmust.js）
  assert.equal(F.kakeRules.filter((r) => r.g === "mql").length, 8, "MQL は8つ"); assert.equal(F.kakeRules.filter((r) => r.g === "out").length, 6);   // hiresMin・noShinsotsu（2026-12-09）
  assert.deepEqual(F.kakeRules.filter((r) => r.lock).map((r) => r.k), ["ng", "ban"]); assert.ok(F.kakeGroups && F.kakeGroups.mql);
  assert.equal(F.cfg.call.meet, true); assert.ok(!("rej" in F.cfg.call) && !("apo" in F.cfg.call)); assert.equal(F.cfg.mql.mcu, true);
  const k = await call(A, "POST", "/api/mccall/flow/test", { cfg: { ...F.cfg, call: { ...F.cfg.call, meet: false } } });
  assert.equal(k.steps[1].n, F.steps[1].n + 1);
  const ng = await call(A, "POST", "/api/mccall/flow/test", { cfg: { ...F.cfg, mql: { ...F.cfg.mql, ng: false } } });
  assert.equal(ng.steps[1].n, F.steps[1].n, "アプローチ禁止を切ったら通ってしまう");
  const d = F.defs.find((x) => x.no === 4); assert.equal(d.rules.length, 23);   // 2026-12-11 に必須の証拠の3つ（rej30・evGrad・evEmp）を足した
  for (const w of ["商談の予定がある（今日以降の日付）", "アプローチ禁止（SF）", "公務（官公庁）", "MOCHICA ユーザー（受注済み）"]) assert.ok(d.rules.includes(w), w);
});

await t("取り込まずに判定（flow/judge）：管理者だけ・会社ごとに落ちた理由・何も書かない（2026-12-22）", async () => {
  const cnt = async () => (await q(`SELECT (SELECT count(*) FROM mc_call_leads) AS a, (SELECT count(*) FROM mochica_bales_rows) AS b, (SELECT count(*) FROM mc_flow_rows) AS c`)).rows[0];
  const b0 = await cnt();
  const leads = [{ company: "流れ市役所" }, { company: "流れ製作所A1（株）" }, { company: "どこにもない会社" }];
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/judge", { leads }), /403/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/judge", { leads: [] }), /400/);
  const j = await call(A, "POST", "/api/mccall/flow/judge", { leads });
  assert.equal(j.ok, true); assert.equal(j.leads, 3); assert.equal(j.miss, 1); assert.equal(j.callable, 1);
  assert.ok(j.rows[0].all.includes("公務（官公庁）"), j.rows[0].all.join()); assert.equal(j.rows[1].callable, true); assert.equal(j.rows[2].found, false);
  assert.deepEqual(await cnt(), b0, "判定で表が変わった");
});

// ---------- 2. 条件の書き直し ----------
await t("条件：読めない条件は 400 で理由を返す（保存しない）", async () => {
  await assert.rejects(call(A, "POST", "/api/mccall/flow/test", { cfg: { ...F.cfg, cond: "icp_score >=" } }), /途中で終わって/);
  await assert.rejects(call(A, "PUT", "/api/mccall/flow/cfg", { cfg: { ...F.cfg, cond: "x = 1; DELETE FROM mc_call_leads" } }), /400/);
  assert.equal(+(await q(`SELECT count(*) FROM mc_flow_cfg`)).rows[0].count, 0, "読めない条件が保存された");
});
await t("条件：書き直すとその場の件数が変わる（保存しないと流れは変わらない）", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/test", { cfg: { ...F.cfg, cond: "icp_score >= 50" } });
  assert.equal(j.n, 7); assert.equal(j.of, 7); assert.equal(j.steps[3].n, 7);
  const k = await call(A, "POST", "/api/mccall/flow/test", { cfg: { ...F.cfg, out: { ...F.cfg.out, kobu: false } } });
  assert.equal(k.steps[1].n, 10, "公務を外す条件を切っても架けるリストが増えない");
  assert.equal((await call(A, "GET", "/api/mccall/flow")).steps[3].n, 3);
});
await t("条件：保存すると流れと行の段が変わる。前の設定は prev に残る", async () => {
  const j = await call(A, "PUT", "/api/mccall/flow/cfg", { cfg: { ...F.cfg, cond: "icp_score >= 50 AND hot <> 'ホット'" } });
  assert.equal(j.steps[3].n, 6);
  await call(A, "GET", "/api/mccall/flow?fresh=1");
  assert.equal((await stOf()).a1.st, 5, "保存した条件で数え直していない");
  const r = (await q(`SELECT cfg, prev FROM mc_flow_cfg WHERE id=1`)).rows[0];
  assert.match(r.cfg.cond, /hot <> 'ホット'/); assert.ok(r.prev && r.prev.cond.includes("budget_month_offset"));
  await call(A, "PUT", "/api/mccall/flow/cfg", { cfg: F.def });   // はじめの設定に戻す
  await call(A, "GET", "/api/mccall/flow?fresh=1");
  assert.equal((await stOf()).a1.st, 6);
});

// ---------- 3. 割り振り ----------
let PV;
await t("割り振りの下見：段5まで来た未割り振り（a1・a2・a7・a9・a10）を配る。森さんの持ちの m1・m3 は配らない。a7（BALES の所有者が内藤さん）は内藤さんだけ", async () => {
  PV = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, people: [MORI, NAITO] });
  assert.equal(PV.cand, 7, JSON.stringify(PV).slice(0, 300)); assert.equal(PV.free, 5); assert.equal(PV.placed, 5); assert.equal(PV.skip.assigned, 2);
  const mo = PV.per.find((p) => p.email === MORI), na = PV.per.find((p) => p.email === NAITO);
  assert.equal(mo.add + na.add, 5); assert.ok(na.add >= 1);
  assert.equal(mo.before.hold, 3, "森さんの今の持ち（m1・m2・m3）"); assert.equal(mo.after.hold, 3 + mo.add);
  assert.equal(mo.team, "餌取チーム"); assert.ok(Array.isArray(mo.after.cats) && mo.after.cats.length === 3);
  assert.equal((await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name IS NOT NULL`, [LK])).rows[0].count, "3", "下見なのに配った");
  assert.ok(PV.per.length >= 8, "名簿の8名が出ない");
  assert.ok(PV.per.filter((p) => !p.ok).every((p) => p.why), "配れない人の理由が無い");
});
await t("割り振りの下見：森さんだけに配るなら a7（内藤さんの会社）は配らない", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, people: [MORI] });
  assert.equal(j.placed, 4); assert.equal(j.skip.owned, 1);
});
await t("割り振りの確定：下見のとおりに配る（1回だけ）。同じ下見でもう一度は 409", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/run", { token: PV.token });
  assert.equal(j.n, 5);
  const a = Object.fromEntries((await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1`, [LK])).rows.map((r) => [r.row_key, r.assign_name]));
  assert.equal(a.a7, "内藤 賴郁亜"); for (const k of ["a1", "a2", "a9", "a10"]) assert.ok(["森 康晴", "内藤 賴郁亜"].includes(a[k]), `${k}：${a[k]}`);
  assert.equal(a.a3, null, "段5まで来ていない会社まで配った");
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_handoff WHERE list_key=$1`, [LK])).rows[0].count, 5);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/assign/run", { token: PV.token }), /409/);
  const f = await call(A, "GET", "/api/mccall/flow?fresh=1"); assert.equal(f.steps[4].n, 3, "割り振り済みが増えない");
});
let LAST;
await t("割り振り：もう一度下見すると、配った会社はほかの人の持ちとして配らない", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, people: [MORI, NAITO] });
  assert.equal(j.placed, 0); assert.equal(j.skip.assigned, 7);
  LAST = (await call(A, "GET", "/api/mccall/flow/assign/last")).last; assert.ok(LAST && !LAST.undone_at && LAST.n === 5);
});
await t("割り振りの取り消し：前の担当に戻し、追加の印も消す。2回目は 409", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/undo", { id: LAST.id });
  assert.equal(j.back, 5);
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name IS NOT NULL`, [LK])).rows[0].count, 3);
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_handoff WHERE list_key=$1`, [LK])).rows[0].count, 0);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/assign/undo", { id: LAST.id }), /409/);
});
// ---------- 3b. メンバーを選んで配る（2026-12-08 福井さん。シフトではなく、選んだメンバーに） ----------
await t("選んで配る：だれも選んでいなければだれにも配らない（全員に配らない）。管理者だけ", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true });
  assert.equal(j.choose, true); assert.equal(j.placed, 0); assert.ok(j.per.every((p) => !p.sel), "だれかが選ばれている");
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI] }), /403/);
});
//   2026-12-14：日数はかけるリストと同じ30日に固定（画面から送った日数は使わない）
await t("選んで配る：選んだ森さんだけに配り、30日以内にかけた a9 は配らない（送った日数は使わない）。確定で今日の分を作り直す", async () => {
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastCalledAt', $2::text) WHERE list_key=$1 AND row_key='a9'`, [LK, new Date(Date.now() - 2 * 86400e3).toISOString()]);
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI], recentDays: 7 });
  assert.equal(j.recentDays, 30, "送った7日ではなく、かけるリストと同じ30日");
  const mo = j.per.find((p) => p.email === MORI), na = j.per.find((p) => p.email === NAITO);
  assert.ok(mo.sel && !na.sel);
  assert.equal(j.skip.recent, 1, JSON.stringify(j.skip)); assert.equal(j.skip.owned, 1, "a7（内藤さんの会社）は森さんに配らない"); assert.equal(j.placed, 3);
  const j0 = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI], recentDays: 0 });
  assert.equal(j0.skip.recent, 1, "0日を送っても直近の a9 は配らない"); assert.equal(j0.placed, 3);
  const r = await call(A, "POST", "/api/mccall/flow/assign/run", { token: j.token });
  assert.equal(r.n, 3); assert.equal(r.per[0].to, "森 康晴");
  assert.equal((await q(`SELECT assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key='a9'`, [LK])).rows[0].assign_name, null, "直近にかけた a9 は配らない");
  // あとの試験のために戻す
  const last = (await call(A, "GET", "/api/mccall/flow/assign/last")).last; await call(A, "POST", "/api/mccall/flow/assign/undo", { id: last.id });
  await q(`UPDATE mochica_bales_rows SET data = data - 'lastCalledAt' WHERE list_key=$1 AND row_key='a9'`, [LK]);
});
// 2026-12-09 福井さん（小賀坂さん「直近1〜2か月で断られている会社が多い」）：既定は最後にかけてから180日 → 2026-12-14 90日 → 2026-12-22 30日・断りだけ90日（かけるリストと同じ）。
//   検討時期が今月・来月の会社は、直近にかけていても配る（取りこぼさない）。条件の文はインターン生も読める
await t("選んで配る：既定は30日（20日前にかけた a9 は配らない）。検討時期が今月・来月なら2日前にかけていても配る・2か月後なら配らない。条件の文はだれでも読める", async () => {
  const ym = (k) => { const d = new Date(Date.now() + 9 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + k); return d.toISOString().slice(0, 7); };
  await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('lastCalledAt', $2::text) WHERE list_key=$1 AND row_key='a9'`, [LK, new Date(Date.now() - 20 * 86400e3).toISOString()]);
  const L = (await q(`INSERT INTO mc_call_lists (name, members, biz) VALUES ('検討時期の試験', '{}', 'MOCHICA') RETURNING id`)).rows[0].id;
  try {
    const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI] });
    assert.equal(j.recentDays, 30); assert.equal(j.skip.recent, 1, JSON.stringify(j.skip)); assert.equal(j.keep.when, 0);
    assert.ok(j.rules.key.some((r) => r.k === "recent" && /30日以上・断られた会社は90日/.test(r.t)), JSON.stringify(j.rules));
    await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, last_at) VALUES ($1,'bales',$2,'会社a9','03-7700-9909', now() - interval '2 days')`, [L, `${LK}|a9`]);
    for (const [k, kept] of [[0, true], [1, true], [2, false]]) {
      await q(`UPDATE mc_call_leads SET seg = jsonb_build_object('whenYm', $2::text) WHERE list_id=$1`, [L, ym(k)]);
      const j2 = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI] });
      assert.equal(j2.keep.when, kept ? 1 : 0, `${ym(k)}：${JSON.stringify(j2.keep)}`); assert.equal(j2.skip.recent, kept ? 0 : 1, `${ym(k)}：${JSON.stringify(j2.skip)}`);
    }
  } finally {
    await q(`DELETE FROM mc_call_leads WHERE list_id=$1`, [L]); await q(`DELETE FROM mc_call_lists WHERE id=$1`, [L]);
    await q(`UPDATE mochica_bales_rows SET data = data - 'lastCalledAt' WHERE list_key=$1 AND row_key='a9'`, [LK]);
  }
  const r = await call(MORI, "GET", "/api/mccall/flow/assign/rules");
  assert.equal(r.recentDays, 30); assert.ok(r.rules.key.some((x) => x.k === "recent" && /今月・来月/.test(x.t)), JSON.stringify(r.rules));
});
// 2026-12-09 同日 福井さん「配るリストの条件とかいらない。かけるリストの絞り込み条件と同じにして、配るリストの条件として統合」
await t("かけるリストの条件：最近かけた（日数・検討時期の例外）・採用目標が少ない・新卒が無いで外す。配る条件も同じ設定から作り、管理者が条件を直すで変えられる", async () => {
  const { recentOut, icpOut, cleanCfg: cc } = await import(pathToFileURL(path.join(ROOT, "server/mcicp.js")).href);
  const c0 = cc({});
  assert.deepEqual(c0.kp, { recentDays: 30, whenM: 1, hires: 6 }); assert.equal(c0.call.recent, true); assert.equal(c0.out.hiresMin, true); assert.equal(c0.out.noShinsotsu, true);
  assert.equal(recentOut({ days_since_call: 10, budget_month_offset: null }, c0), "最終架電から30日以内");
  assert.equal(recentOut({ days_since_call: 100, budget_month_offset: null }, c0), "", "30日より前は外さない");
  assert.equal(recentOut({ days_since_call: null, budget_month_offset: null }, c0), "", "未架電は外さない");
  assert.equal(recentOut({ days_since_call: 10, budget_month_offset: 1 }, c0), "", "検討時期が来月なら外さない");
  assert.ok(recentOut({ days_since_call: 10, budget_month_offset: 2 }, c0), "検討時期が2か月後なら外す");
  assert.ok(recentOut({ days_since_call: 10, budget_month_offset: 0 }, cc({ kp: { whenM: -1 } })), "例外なしなら今月でも外す");
  assert.equal(recentOut({ days_since_call: 10 }, cc({ call: { recent: false } })), "", "条件を切れば外さない");
  assert.equal(icpOut({ hiresN: 3 }, c0), "採用目標6名未満"); assert.equal(icpOut({ hiresN: 6 }, c0), "");
  assert.equal(icpOut({ needs: ["高卒"] }, c0), "新卒採用が無い（高卒だけ・中途だけ）"); assert.equal(icpOut({ needs: ["新卒", "中途"] }, c0), ""); assert.equal(icpOut({ needs: null }, c0), "");
  //   画面の文（インサイドも読める）：主な条件と、外す条件の全部
  const r0 = await call(MORI, "GET", "/api/mccall/flow/assign/rules");
  assert.equal(r0.admin, false);
  assert.ok(r0.rules.key.some((x) => x.k === "hires" && /6名以上/.test(x.t)), JSON.stringify(r0.rules.key));
  const callG = r0.rules.groups.find((g) => g.g === "call");
  assert.ok(callG.on.includes("最終架電から30日以内・断られてから90日以内（検討時期が今月・来月は除く）"), JSON.stringify(callG));
  //   管理者が「条件を直す」で検討時期の例外・採用人数を変えると、配る窓の文が変わる。日数は変わらない（2026-12-14 かけるリストと同じ30日に固定）
  const f = await call(A, "GET", "/api/mccall/flow"), keepCfg = f.cfg;
  try {
    await call(A, "PUT", "/api/mccall/flow/cfg", { cfg: { ...keepCfg, kp: { recentDays: 30, whenM: -1, hires: 3 } } });
    const r1 = await call(MORI, "GET", "/api/mccall/flow/assign/rules");
    assert.equal(r1.recentDays, 30); assert.ok(r1.rules.key.some((x) => x.k === "recent" && x.t === "最終架電から30日以上・断られた会社は90日以上"), JSON.stringify(r1.rules.key));
    const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI] });
    assert.equal(j.recentDays, 30);
  } finally { await call(A, "PUT", "/api/mccall/flow/cfg", { cfg: keepCfg }); }
});
// 2026-12-09 福井さん「配る企業で新卒採用は必須に」：採用区分（切り口と同じ式）に新卒が無いと分かっている会社は配らない。
//   高卒だけは新卒に含めない・分からない会社は配る（福井さん決定）
await t("選んで配る：新卒採用が無いと分かっている会社（中途だけ・高卒だけ・採用していない）は配らない。新卒ありと分からない会社は配る", async () => {
  const { newgradOk } = await import(pathToFileURL(path.join(ROOT, "server/mccuts.js")).href);
  assert.equal(newgradOk(["新卒", "中途"]), "ok"); assert.equal(newgradOk(["中途"]), "ng"); assert.equal(newgradOk(["高卒"]), "ng");
  assert.equal(newgradOk(["採用していない"]), "ng"); assert.equal(newgradOk([]), "unk"); assert.equal(newgradOk(["不明"]), "unk"); assert.equal(newgradOk(null), "unk");
  const L = (await q(`INSERT INTO mc_call_lists (name, members, biz) VALUES ('新卒の試験', '{}', 'MOCHICA') RETURNING id`)).rows[0].id;
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,'会社a9','03-7700-9909')`, [L, `${LK}|a9`]);
  const pv = async (segs) => {
    await new Promise((r) => setTimeout(r, 400));   // 前の呼び出しの操作記録（待たずに書く）が済むのを待つ。試験用の DB は接続をまたいで問い合わせがぶつかり、見立てが空で返ることがある
    await q(`UPDATE mc_call_leads SET fill = jsonb_build_object('segments', jsonb_build_object('v', $2::jsonb, 'by', 'human')) WHERE list_id=$1`, [L, JSON.stringify(segs)]);
    return call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI], recentDays: 0 });
  };
  try {
    const base = await pv([]);
    assert.equal(base.placed, 4, "分からない会社は配る"); assert.equal(base.skip.icp || 0, 0, JSON.stringify(base.skip));
    for (const segs of [["中途"], ["高卒"], ["採用していない"], ["中途", "パート・アルバイト"]]) {
      const j = await pv(segs);
      assert.equal(j.placed, 3, `${segs} の a9 を配った ${JSON.stringify({ skip: j.skip, cand: j.cand, label: j.label })}`); assert.equal(j.skip.icp, 1, JSON.stringify(j.skip));
    }
    const ok = await pv(["新卒", "中途"]);
    assert.equal(ok.placed, 4, "新卒ありの a9 を配らなかった"); assert.equal(ok.skip.icp || 0, 0);
    //   ICP 条件を使わない（icp:false）ときは外さない
    await q(`UPDATE mc_call_leads SET fill = jsonb_build_object('segments', jsonb_build_object('v', '["中途"]'::jsonb, 'by', 'human')) WHERE list_id=$1`, [L]);
    const off = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 5 }, choose: true, people: [MORI], recentDays: 0, icp: false });
    assert.equal(off.placed, 4);
  } finally {
    await q(`DELETE FROM mc_call_leads WHERE list_id=$1`, [L]); await q(`DELETE FROM mc_call_lists WHERE id=$1`, [L]);
  }
});
await t("空きの数え方：枠に数える持ち＝今日かけられない会社とグループの会社を除いた数（今日の分を作るときと同じ）。持ちの件数の上限は無い", async () => {
  const { holdUseOf, planOf } = await import(pathToFileURL(path.join(ROOT, "server/mcflow.js")).href);
  assert.equal(holdUseOf({ hold: 390, hold_use: 250 }), 250);
  assert.equal(holdUseOf({ hold: 390, hold_use: 250, grp: { left: 30 } }), 220);
  assert.equal(holdUseOf({ hold: 120 }), 120, "古い今日の分（hold_use なし）は hold");
  assert.equal(holdUseOf(null), 0);
  //   持ちが何件あっても全部配れる（2026-12-10 上限の撤廃。前は300件までの空きの50件だけだった）
  const g = planOf(Array.from({ length: 80 }, (_, i) => ({ l: "x", k: `k${i}`, p: 0.1 })), [{ owner: "A", hold0: holdUseOf({ hold: 390, hold_use: 250 }) }]).got;
  assert.equal(g.get("A").length, 80);
});
await t("並べ方：選んで配るときは、アポ確率が同じくらい（0.1% きざみ）なら接続率の高い会社を先に配る", async () => {
  const { planOf } = await import(pathToFileURL(path.join(ROOT, "server/mcflow.js")).href);
  const ppl = [{ owner: "A" }, { owner: "B" }];
  const rows = [{ l: "x", k: "lo", p: 0.05001, cr: 0.1 }, { l: "x", k: "hi", p: 0.05004, cr: 0.4 }, { l: "x", k: "top", p: 0.2, cr: 0 }];
  const g = planOf(rows, ppl, { conn: true }).got, g0 = planOf(rows, ppl, {}).got;
  assert.deepEqual(g.get("A").map((x) => x.k), ["top"]); assert.deepEqual(g.get("B").map((x) => x.k), ["hi", "lo"], "同じきざみなら接続率の高い hi が先");
  assert.deepEqual(g0.get("B").map((x) => x.k), ["hi", "lo"]);
});

await t("割り振り：切り口の絞り込みからも下見できる（MOCHICALL に入っていない会社は数えない）", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { cuts: { flow: 5 } }, people: [MORI] });
  assert.equal(j.cand, 0); assert.match(j.label, /切り口/);
  const c = await call(A, "POST", "/api/mccall/cuts", { filters: { flow: 6 } }); assert.equal(c.filters.flow, 6);
});
await t("割り振り：選んだ会社（統合リードの表）だけを下見できる", async () => {
  const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { items: [{ l: LK, k: "a2" }, { l: LK, k: "a4" }, { l: LK, k: "a5" }] }, people: [MORI] });
  assert.equal(j.cand, 3); assert.equal(j.placed, 2, "かけられない a5 を配った／a4 を配れない"); assert.equal(j.skip.notCallable, 1);
});

// ---------- 4. 今日の100件への組み込み ----------
const todayOf = (name) => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(name)}&rebuild=1`);
await t("今日の100件：流れを使わないとき（古い）と使うときで、アポ獲得条件に当てはまるコールド（m3）だけがウォームの枠へ動く", async () => {
  await q(`UPDATE mc_flow_meta SET made_at = now() - interval '40 hours' WHERE id=1`);
  const b = await todayOf("森 康晴");
  assert.equal(b.flow, null, JSON.stringify(b).slice(0, 300));
  await call(A, "GET", "/api/mccall/flow?fresh=1");   // 裏で頼まれた数え直しを待ってから、新しい流れにする
  await q(`UPDATE mc_flow_meta SET made_at = now() WHERE id=1`);
  const a = await todayOf("森 康晴");
  assert.equal(a.hold, b.hold, "手持ちが変わった"); assert.ok(a.flow, JSON.stringify(a).slice(0, 300));
  assert.equal(a.cats[1], b.cats[1] + 1, `ウォームの枠：${b.cats} → ${a.cats}`); assert.equal(a.cats[2], b.cats[2] - 1);
  assert.equal(a.flow.cond, 3, JSON.stringify(a.flow)); assert.equal(a.flow.icpb, 3, "コールド育成の枠の ICP B 以上（m1・a2・a10）");
  assert.equal(a.v, 24);   // 今日の100件の作り方の版（db.js BALES_TODAY_V。22・23＝必須の証拠 2026-12-11・24＝同じ電話番号の会社を1日1社だけ 2026-12-14）
});

// ---------- 5. ここで落ちた・段の定義・リード一覧の列（2026-11-30 福井さん：デモ「リード全体マップ」の残り） ----------
await t("段の定義：5段ぶん。架けるリストは3つの外す条件を混ぜて判定の順に、先の段はいまの設定から", async () => {
  const j = await call(MORI, "GET", "/api/mccall/flow");
  assert.deepEqual(j.defs.map((x) => x.no), [1, 4, 5, 6, 7]);
  const r = j.defs[1].rules;
  assert.ok(r.includes("アプローチ禁止（kinbot の名簿）") && r.includes("アプローチ禁止（SF）"), JSON.stringify(j.defs[1]));
  assert.ok(r.includes("商談の予定がある（今日以降の日付）") && r.includes("従業員99人以下（リスト管理の対象外）") && r.includes("公務（官公庁）"));
  assert.ok(r.indexOf("アプローチ禁止（SF）") < r.indexOf("商談の予定がある（今日以降の日付）") && r.indexOf("商談の予定がある（今日以降の日付）") < r.indexOf("公務（官公庁）"), "判定の順になっていない");
  assert.deepEqual(j.defs[2].rules, ["ICP スコア50点未満"]);
  assert.match(j.defs[3].cond, /icp_score/); assert.ok(j.defs.every((x) => x.data), "使うデータが空の段がある");
});
await t("切り口：段で「ここで落ちた」会社だけ・落ちた理由1つで絞れる。一覧に切り口の値と流れの段が出る", async () => {
  const L = (await q(`INSERT INTO mc_call_lists (name, members, biz) VALUES ('流れの試験', '{}', 'MOCHICA') RETURNING id`)).rows[0].id;
  for (const k of ["a1", "a3", "a4", "a5"]) await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,$3,$4)`, [L, `${LK}|${k}`, `会社${k}`, `03-7700-90${k.slice(1).padStart(2, "0")}`]);
  const cos = async (filters, extra = {}) => { const j = await call(A, "POST", "/api/mccall/cuts", { filters, ...extra }); return { j, cs: j.rows.map((r) => r.company).sort() }; };
  assert.deepEqual((await cos({ flow: 4 })).cs, ["会社a1", "会社a4"], "架けるリスト");
  const d4 = await cos({ flow: 4, flowDrop: true });
  assert.deepEqual(d4.cs, ["会社a3", "会社a5"], "架けるリストで落ちた＝公務・お断り"); assert.equal(d4.j.filters.flowDrop, true);
  assert.deepEqual((await cos({ flow: 4, flowDrop: true, flowWhy: "公務（官公庁）" })).cs, ["会社a3"]);
  assert.deepEqual((await cos({ flow: 5, flowDrop: true, flowWhy: "ICP スコア50点未満" })).cs, ["会社a4"]);
  assert.deepEqual((await cos({ flow: 5, flowDrop: true, flowWhy: "商談の予定がある（今日以降の日付）" })).cs, [], "理由で絞れていない");
  const old3 = await cos({ flow: 3, flowDrop: true }); assert.deepEqual(old3.cs, ["会社a3", "会社a5"], "前の段3（保存したグループ）は架けるリストとして読む"); assert.equal(old3.j.filters.flow, 4);
  const un = (await q(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND row_key='a1' AND assign_name IS NULL`, [LK])).rows.length;
  assert.deepEqual((await cos({ flow: 7, flowDrop: true })).cs, un ? ["会社a1"] : [], "段7で落ちた＝段6まで来て未割り振り");
  const one = await cos({ flow: 1, flowDrop: true, flowWhy: "x" }); assert.equal(one.j.filters.flowDrop, false, "段1に落ちた会社は無い"); assert.equal(one.cs.length, 4);
  const { j } = await cos({ flow: 4 }, { limit: 200 });
  assert.equal(j.limit, 200);
  const a1 = j.rows.find((r) => r.company === "会社a1"); assert.equal(a1.flow_st, 6); assert.ok(a1.flow_icp >= 50, JSON.stringify(a1));
  assert.ok(a1.x && "source" in a1.x && "hot" in a1.x && "lastResult" in a1.x, JSON.stringify(a1.x));
  assert.equal(j.rows.find((r) => r.company === "会社a4").flow_drop, "ICP スコア50点未満");
  assert.equal((await call(A, "POST", "/api/mccall/cuts", { filters: {}, limit: 9999 })).limit, 50, "件数の上限を守らない");
});

// ---------- 6. グループ（2026-11-30 福井さん：切り口で作ったまとまりを段で見るに出し、グループごとに配る） ----------
let GID;
await t("グループ：作るのは管理者だけ。段で見るの件数（全件・配れる会社・担当なし・だれに何件）はだれでも読める", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/cuts/saved", { name: "x", filters: { flow: 4 } }), /403/);
  GID = (await call(A, "POST", "/api/mccall/cuts/saved", { name: "段4の会社", filters: { flow: 4 } })).item.id;
  const g = (await call(MORI, "GET", "/api/mccall/cuts/groups")).items.find((x) => x.id === GID);
  assert.ok(g, "作ったグループが出ない"); assert.equal(g.n, 2, JSON.stringify(g)); assert.equal(g.bales, 2);
  assert.equal(g.free + g.owners.reduce((a, x) => a + x.n, 0), g.bales, "担当あり＋なしが配れる会社と合わない");
  assert.equal(g.last, null); assert.deepEqual(g.filters.flow, 4);
  assert.equal((await call(MORI, "GET", "/api/mccall/cuts/groups")).admin, false);
});
await t("グループ：グループの番号で下見・確定でき、配ったあとはカードに前回の割り振りと担当が出る。無いグループは 404", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/assign/preview", { src: { group: GID }, people: [MORI] }), /403/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/assign/preview", { src: { group: 999999 }, people: [MORI] }), /404/);
  //   a1・a4 は前の試験（今日の100件の補充）で森さんの持ちになっているので、だれに何件に出ることを見てから担当を外す
  const held = (await call(A, "GET", "/api/mccall/cuts/groups?fresh=1")).items.find((x) => x.id === GID);
  assert.ok(held.owners.some((o) => o.who === "森 康晴"), JSON.stringify(held.owners));
  await q(`UPDATE mochica_bales_rows SET assign_name = NULL, assign_email = NULL WHERE list_key=$1 AND row_key IN ('a1','a4')`, [LK]);
  await q(`DELETE FROM mochica_bales_handoff WHERE list_key=$1 AND row_key IN ('a1','a4')`, [LK]);
  const before = (await call(A, "GET", "/api/mccall/cuts/groups?fresh=1")).items.find((x) => x.id === GID);
  assert.equal(before.free, 2, JSON.stringify(before));
  const pv = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { group: GID, cuts: {} }, people: [MORI, NAITO] });
  assert.match(pv.label, /グループ「段4の会社」/); assert.equal(pv.cand, 2, "画面から来た cuts ではなくグループの条件で選ぶ");
  assert.ok(pv.placed >= 1 && pv.placed <= before.free, JSON.stringify(pv).slice(0, 300));
  const r = await call(A, "POST", "/api/mccall/flow/assign/run", { token: pv.token }); assert.equal(r.n, pv.placed);
  const g = (await call(A, "GET", "/api/mccall/cuts/groups")).items.find((x) => x.id === GID);
  assert.ok(g.last && g.last.n === pv.placed && !g.last.undone_at, JSON.stringify(g.last));
  assert.equal(g.free, before.free - pv.placed, "配ったのに担当なしが減らない（数のため置きが古い）");
  const b = (await q(`SELECT src FROM mc_flow_batches ORDER BY id DESC LIMIT 1`)).rows[0].src; assert.equal(b.group, String(GID));
});
await t("グループ：消すとカードから消える（リードと担当は変わらない）", async () => {
  const asg = (await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name IS NOT NULL`, [LK])).rows[0].count;
  await call(A, "DELETE", `/api/mccall/cuts/saved/${GID}`);
  assert.ok(!(await call(A, "GET", "/api/mccall/cuts/groups")).items.some((x) => x.id === GID));
  assert.equal((await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND assign_name IS NOT NULL`, [LK])).rows[0].count, asg);
});

// ---------- 9. 重さ：選んで配るの下見（2026-12-08 福井さん「下見が時間かかりすぎている」） ----------
//   候補 MCFLOW_BIG 件（未割り振り）・森さんと内藤さんの持ち 300件ずつで、下見の段ごとの時間を出す
await t("重さ：選んで配るの下見（持ちが300件の2人）。2回目は今の持ちを数え直さず、配った後も数え直さない", async () => {
  const BIG = Number(process.env.MCFLOW_BIG || 8000);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, seq)
    SELECT $1, 'z' || g, jsonb_build_object('companyName', '株式会社 重さ' || g, 'companyTel1', '06' || lpad(g::text, 8, '0'), 'numberOfEmployees', '150', 'businessCategory', '金属製造',
        'leadSources.0.name', CASE WHEN g % 3 = 0 THEN '失注リサイクル' ELSE 'Web' END, 'operatorName', CASE WHEN g <= 300 THEN '森 康晴' WHEN g <= 600 THEN '内藤 賴郁亜' ELSE '' END,
        'callResult', CASE WHEN g % 7 = 0 THEN '受付：不在' WHEN g % 11 = 0 THEN '担当者接触：資料送付' ELSE '' END),
      $2, 1 + g % 3, CASE WHEN g <= 300 THEN '森 康晴' WHEN g <= 600 THEN '内藤 賴郁亜' END, 1000 + g FROM generate_series(1, $3::int) g`, [LK, run, BIG]);
  await q(`ANALYZE`);
  const t1 = Date.now(); await call(A, "GET", "/api/mccall/flow?fresh=1"); const flowMs = Date.now() - t1;
  const go = async () => { const s0 = Date.now(); const j = await call(A, "POST", "/api/mccall/flow/assign/preview", { src: { stage: 4 }, choose: true, people: [MORI, NAITO], recentDays: 7 }); return { j, wall: Date.now() - s0 }; };
  const r1 = await go(), r2 = await go();
  console.log(`    流れの数え直し ${flowMs}ms／下見1回目 ${r1.wall}ms ${JSON.stringify(r1.j.ms)}／2回目 ${r2.wall}ms ${JSON.stringify(r2.j.ms)}／候補 ${r1.j.cand}・配る ${r1.j.placed}`);
  //   2回目（チェックの付け外しで下見し直すのと同じ）は、今の持ちを数え直さない。配った後は数え直さない（after がほぼ0）
  assert.ok(r1.j.ms.after < 100, `配った後を数え直している：${JSON.stringify(r1.j.ms)}`);
  assert.ok(r2.j.ms.before < 50, `2回目も今の持ちを数え直している：${JSON.stringify(r2.j.ms)}`);
  const mo = r1.j.per.find((p) => p.email === MORI); assert.ok(mo.before.all >= 300, `森さんの手持ち ${mo.before.all}`);
  //   ICP の見立て（2026-12-09 新卒の条件を足した。採用区分の式は会社ごとに企業調査・マイナビ・Web 調べを読む）：
  //   MOCHICALL の行がある候補 BIG 件をまとめて見立てても、120秒の打ち切りに遠く届かないこと（DB で数えるので Node は止めない）
  const L = (await q(`INSERT INTO mc_call_lists (name, members, biz) VALUES ('重さ 新卒', '{}', 'MOCHICA') RETURNING id`)).rows[0].id;
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, seg, research)
    SELECT $1, 'bales', $2 || '|z' || g, '株式会社 重さ' || g, '06' || lpad(g::text, 8, '0'), jsonb_build_object('ckey', 'zk' || g),
      jsonb_build_object('hiring', CASE WHEN g % 2 = 0 THEN '新卒・中途' ELSE '中途' END) FROM generate_series(1, $3::int) g`, [L, LK, BIG]);
  await q(`ANALYZE`);
  const { icpVerdict } = await import(pathToFileURL(path.join(ROOT, "server/mccuts.js")).href);
  const pairs = Array.from({ length: BIG }, (_, i) => [LK, `z${i + 1}`]);
  const s1 = Date.now(); const ic = await icpVerdict(pairs, 6, 100); const icMs = Date.now() - s1;
  console.log(`    ICP の見立て（新卒を含む）${BIG}件 ${icMs}ms・読めた ${ic.size}件`);
  assert.equal(ic.size, BIG, "見立てが読めていない");
  assert.ok(icMs < 30000, `ICP の見立てが遅い：${icMs}ms`);
  //   検討時期の印（2026-12-09）：候補 BIG 件の行を、MOCHICALL のリード（検討時期あり）と一緒に読み直しても重くならないこと
  await q(`UPDATE mc_call_leads SET seg = seg || jsonb_build_object('whenYm', '2026-12'), last_at = now() - interval '30 days' WHERE list_id=$1`, [L]);
  const { rowsNow } = await import(pathToFileURL(path.join(ROOT, "server/mcflow.js")).href);
  const s2 = Date.now(); const rw0 = await rowsNow(pairs); const r0Ms = Date.now() - s2;
  const s3 = Date.now(); const rw = await rowsNow(pairs, { when: true }); const rwMs = Date.now() - s3;
  console.log(`    配る直前の読み直し ${BIG}件：検討時期なし ${r0Ms}ms／あり ${rwMs}ms・今の印 ${rw.filter((x) => x.wnow).length}件`);
  assert.equal(rw.length, rw0.length); assert.ok(rw.some((x) => x.wnow), "検討時期の印が読めていない");
  assert.ok(rwMs < 30000, `検討時期つきの読み直しが遅い：${rwMs}ms`);
});

await t("昔のアポ獲得・お断りでは外さず、今日以降の商談の予定がある会社だけ外す（2026-12-23 福井さん）", async () => {
  const mk = (k, cn, x) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, seq) VALUES ($1,$2,$3,$4,1,$5)`, [LK, k, JSON.stringify({ companyName: cn, companyTel1: `03-7799-${String(1000 + seq).slice(-4)}`, ...GOOD, ...x }), run, seq++]);
  const at = (d) => new Date(Date.now() + d * 86400e3).toISOString();
  await mk("zz1", "株式会社 むかしアポ", { callResult: "担当者接触：アポ獲得", lastCalledAt: at(-90), "lastOpportunity.startedAt": at(-89) });
  await mk("zz2", "株式会社 むかしお断り", { callResult: "担当者接触：お断り", lastCalledAt: at(-120) });
  await mk("zz3", "株式会社 さいきんお断り", { callResult: "担当者接触：お断り", lastCalledAt: at(-50) });
  await mk("zz4", "株式会社 らいしゅう商談", { "lastOpportunity.startedAt": at(7) });
  await mk("zz5", "株式会社 べつのリードで商談", {});
  await mk("zz6", "株式会社 おわった商談", {});
  //   別のリスト（CSV）のリードに入ったアポの日時を、会社名で当てる。済んだアポ（z6）では外さない
  const L2 = (await q(`INSERT INTO mc_call_lists (name) VALUES ('予定の試験') RETURNING id`)).rows[0].id;
  for (const [co, d] of [["べつのリードで商談 株式会社", 3], ["株式会社おわった商談", -60]]) {
    const id = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company) VALUES ($1,'csv',$2,$2) RETURNING id`, [L2, co])).rows[0].id;
    await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, apo_at, created_at) VALUES ($1,$2,'mori@test.local','person','apo',$3, now() - interval '70 days')`, [id, L2, at(d)]);
  }
  await (await import(pathToFileURL(path.join(ROOT, "server/mcflow.js")).href)).flowRun("試験：商談の予定", {});
  const S = await stOf(), d = (k) => `${S[k].st >= 4 ? "入る" : "外"}|${S[k].st >= 4 ? "" : S[k].drop}`;
  assert.deepEqual(["zz1", "zz2", "zz3", "zz4", "zz5", "zz6"].map(d), ["入る|", "入る|", "外|断られてから90日以内", "外|商談の予定がある（今日以降の日付）", "外|商談の予定がある（今日以降の日付）", "入る|"]);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
