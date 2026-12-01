// グループを今日かけるリストに入れる仕組みの試験（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る仕組みを作成して」）
//
// 決め（福井さん）：
//   ① 所有者がいる会社は所有者を変えない（所有者が選んだ人の中にいれば、その人の今日の分へ）。所有者がいない会社は選んだ人に配る。SF の担当は見ない
//   ② 今日の100件は、約束（相手が日付を言った掛け直し）と超ホットを3割まで、残りをグループの会社で埋める（グループが尽きたらいつもの選び方）
//   ③ かけ終わるまで毎日。止められる
//
// 何を確かめるか：
//   1. 下見・確定は管理者だけ。所有者のいる会社・いない会社・ほかの人の会社・架けるリストの外の分け方
//   2. 確定すると、今日の分を作ってある人はその場で作り直し（約束と超ホットは30件まで・残りがグループ・もうかけた会社は残る）
//   3. かけた会社（MOCHICALL・BALES）と、ほかの人に付け替えた会社は次の作り直しで外れる
//   4. 様子（人ごとの残り）・止める（今日の分はいつもの選び方に戻る）・かけ終わったら自動で終わる
//   5. 重さ：3000件のグループの下見・今日の分の作り直し・様子の数え直し・30人が同時に様子を開く（dev/mcperf.mjs）
//
// 使い方：dev/mccall_today_test.mjs と同じ（PGlite は dev/demo か MCCALL_TEST_PGLITE）
//   node dev/mcgrppush_test.mjs
import { perf, rowsOf } from "./mcperf.mjs";
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8423, PG_PORT = 18423;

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


// ---------- 準備：人・リスト管理（Bales）の取り込み ----------
//   起動から120秒後の「BALES のリストを SHOBO へ移す（初回・自動）」を止める（試験が長くかかると途中でリードが足され、件数がずれるため）
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U, NAITO_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email, NAITO = NAITO_U.email;
// 名簿（ダッシュボードのインサイド）にメールを結ぶ：入れる相手は名簿の人だけ
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "森康晴", email: MORI });
await call(A, "PUT", "/api/mccall/people", { kind: "is", key: "内藤賴郁亜", email: NAITO });
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:グループ";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'グループ',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const GOOD = { businessCategory: "金属製造", numberOfEmployees: "150", "leadSources.0.name": "失注リサイクル" };
const MORI_N = "森 康晴", NAITO_N = "内藤 賴郁亜";
const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
let seq = 0;
const put = (k, cn, extra, hot, asg, ap) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, seq, apo_p) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [LK, k, JSON.stringify({ companyName: cn, companyTel1: `03-7711-${String(1000 + seq).slice(-4)}`, ...GOOD, ...extra }), run, hot, asg, seq++, ap]);
// 森さんの持ち：ホット40件・約束（次回アクションの予定日が今日）3件・コールド20件。内藤さんは所有者の名前を引けるように1件
for (let i = 1; i <= 40; i++) await put(`h${i}`, `森ホット${i}`, { operatorName: MORI_N }, 3, MORI_N, 0.05);
for (let i = 1; i <= 3; i++) await put(`p${i}`, `森約束${i}`, { operatorName: MORI_N, "nextActions.0.id": `na-p${i}`, "nextActions.0.reservedAt": `${day}T10:00:00+09:00`, "nextActions.0.isDone": "false" }, 1, MORI_N, 0.01);
for (let i = 1; i <= 20; i++) await put(`c${i}`, `森コールド${i}`, { operatorName: MORI_N }, 1, MORI_N, 0.02);
await put("nh1", "内藤ウォーム1", { operatorName: NAITO_N }, 2, NAITO_N, 0.03);
const todayOf = (name) => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(name)}&rebuild=1`);
const todayRow = async (name) => (await q(`SELECT keys, ext, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK, `operatorName|${name}`, day])).rows[0];

let base0;
await t("前：グループが無い人の今日の分は今までどおり（grp が無い・版は14のまま）", async () => {
  base0 = await todayOf(MORI_N);
  assert.equal(base0.grp, null, JSON.stringify(base0).slice(0, 300));
  assert.equal(base0.n, 63, "森さんの持ち63件がそのまま今日の分に入っていない");
  assert.equal(base0.v, 14);
});
// c1 は今日もうかけてお断りになった（今日かけてよい会社ではなくなる）→ 作り直しても今日の分に残ることを、あとで確かめる
await q(`UPDATE mochica_bales_rows SET data = data || $2::jsonb WHERE list_key=$1 AND row_key='c1'`, [LK, JSON.stringify({ callResult: "担当者接触：お断り", lastCalledAt: `${day}T09:00:00+09:00` })]);

// グループの会社：所有者なし90件・森さんが BALES の所有者1件・内藤さんが所有者1件・名簿にいない人が所有者1件・お断り1件
for (let i = 1; i <= 90; i++) await put(`g${String(i).padStart(2, "0")}`, `グループ社G${i}`, {}, 1, null, 0.09 - i * 0.0005);
await put("o1", "グループ社O1", { operatorName: MORI_N }, 1, null, 0.5);
await put("o2", "グループ社O2", { operatorName: NAITO_N }, 1, null, 0.4);
await put("x1", "グループ社X1", { operatorName: "名簿外 太郎" }, 1, null, 0.3);
await put("n1", "グループ社N1", { callResult: "担当者接触：お断り" }, 1, null, 0.2);
const L = (await q(`INSERT INTO mc_call_lists (name, members, biz) VALUES ('グループの試験', '{}', 'MOCHICA') RETURNING id`)).rows[0].id;
const GKEYS = (await q(`SELECT row_key, data->>'companyName' AS cn, data->>'companyTel1' AS tel FROM mochica_bales_rows WHERE list_key=$1 AND data->>'companyName' LIKE 'グループ社%'`, [LK])).rows;
for (const r of GKEYS) await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,$3,$4)`, [L, `${LK}|${r.row_key}`, r.cn, r.tel]);
await call(A, "GET", "/api/mccall/flow?fresh=1");   // 流れの段（架けるリストまで来たか）を数える
const GID = (await call(A, "POST", "/api/mccall/cuts/saved", { name: "今日入れる試験", filters: { q: "グループ社" } })).item.id;

// ---------- 1. 下見 ----------
let PV;
await t("下見：管理者だけ。無いグループは 404", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/push/preview", { group: GID }), /403/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/preview", { group: 999999 }), /404/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/preview", {}), /400/);
});
await t("下見：所有者がいる会社は所有者へ・いない会社は選んだ人へ・所有者が選んだ人にいない会社と架けるリストの外は入れない（何も変えない）", async () => {
  PV = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, how: "even", people: [MORI, NAITO] });
  assert.equal(PV.cand, 94, JSON.stringify(PV).slice(0, 400));
  assert.equal(PV.skip.ownerOut, 1, "名簿にいない人が所有者の x1 を入れようとしている");
  assert.equal(PV.skip.notCallable, 1, "お断りの n1 を入れようとしている");
  assert.equal(PV.own, 2); assert.equal(PV.give, 90); assert.equal(PV.placed, 92);
  assert.equal(PV.capA, 30); assert.equal(PV.keep, 70);
  const m = PV.per.find((p) => p.email === MORI), n = PV.per.find((p) => p.email === NAITO);
  assert.deepEqual([m.own, m.add, m.total, m.today, m.days], [1, 45, 46, 46, 1], JSON.stringify(m));
  assert.deepEqual([n.own, n.add, n.total], [1, 45, 46], JSON.stringify(n));
  assert.ok(PV.per.some((p) => !p.ok), "名簿でメールの無い人が「入れられません」に出ない");
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name IS NOT NULL`, [LK])).rows[0].count, 0, "下見なのに配った");
  assert.equal(+(await q(`SELECT count(*) FROM mc_grp_push_rows`)).rows[0].count, 0, "下見なのに入れた");
});

// ---------- 2. 確定 ----------
let R1;
await t("確定：配った会社は選んだ人の持ちに・所有者の会社は所有者のまま・名簿外の所有者とお断りは触らない", async () => {
  R1 = await call(A, "POST", "/api/mccall/flow/push/run", { token: PV.token });
  assert.equal(R1.n, 92); assert.equal(R1.gone, 0);
  const a = Object.fromEntries((await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 AND data->>'companyName' LIKE 'グループ社%'`, [LK])).rows.map((r) => [r.row_key, r.assign_name]));
  const g = Object.entries(a).filter(([k]) => /^g/.test(k));
  assert.equal(g.filter(([, v]) => v === MORI_N).length, 45); assert.equal(g.filter(([, v]) => v === NAITO_N).length, 45);
  assert.equal(a.o1, null, "所有者のいる会社に担当を付けた"); assert.equal(a.o2, null); assert.equal(a.x1, null); assert.equal(a.n1, null);
  const rows = (await q(`SELECT member, owned, count(*)::int AS n FROM mc_grp_push_rows GROUP BY 1, 2`)).rows.map((r) => `${r.member}|${r.owned}|${r.n}`).sort();
  assert.deepEqual(rows, [`${MORI_N}|false|45`, `${MORI_N}|true|1`, `${NAITO_N}|false|45`, `${NAITO_N}|true|1`].sort());
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/run", { token: PV.token }), /409/);
});
await t("確定：今日の分を作ってある人はその場で作り直す。約束と超ホットは30件まで（約束が先）・残りがグループ・もうかけた会社は残る。まだ作っていない人は作らない", async () => {
  const pm = R1.per.find((x) => x.member === MORI_N), pn = R1.per.find((x) => x.member === NAITO_N);
  assert.equal(pm.today, 46, JSON.stringify(R1.per)); assert.equal(pn.today, null, "今日の分を作っていない内藤さんの分を作った");
  const t0 = await todayRow(MORI_N), info = t0.info, keys = new Set(t0.keys);
  assert.deepEqual(info.grp, { n: 46, left: 46, a: 30, cap: 30 }, JSON.stringify(info.grp));
  assert.equal(info.n, 100);
  for (const k of ["p1", "p2", "p3", "o1"]) assert.ok(keys.has(k), `${k} が今日の分に無い`);
  assert.ok(keys.has("c1"), "もうかけた c1 が今日の分から消えた（かけ先分析の数がずれる）");
  const gset = new Set((await q(`SELECT row_key FROM mc_grp_push_rows WHERE member=$1`, [MORI_N])).rows.map((r) => r.row_key));
  assert.equal([...keys].filter((k) => gset.has(k)).length, 46, "グループの会社46件が全部今日の分に入っていない");
  assert.equal(["p1", "p2", "p3"].concat([...keys].filter((k) => /^h/.test(k))).length >= 30, true);
});

// ---------- 3. かけた会社・付け替えた会社 ----------
const moriG = (await q(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name=$2 ORDER BY row_key`, [LK, MORI_N])).rows.map((r) => r.row_key);
await t("かけた会社は次の作り直しで外れる（MOCHICALL でかけた・BALES でかけた）", async () => {
  await q(`UPDATE mc_call_leads SET last_at = now() + interval '1 second' WHERE src_key = $1`, [`${LK}|${moriG[0]}`]);
  await q(`UPDATE mochica_bales_rows SET data = data || $3::jsonb WHERE list_key=$1 AND row_key=$2`, [LK, moriG[1], JSON.stringify({ lastCalledAt: new Date(Date.now() + 2000).toISOString() })]);
  const b = await todayOf(MORI_N);
  assert.equal(b.grp.left, 44, JSON.stringify(b.grp)); assert.equal(b.grp.n, 44);
});
await t("ほかの人に付け替えた会社は入れない", async () => {
  await q(`UPDATE mochica_bales_rows SET assign_name=$3 WHERE list_key=$1 AND row_key=$2`, [LK, moriG[2], NAITO_N]);
  const b = await todayOf(MORI_N);
  assert.equal(b.grp.left, 43, JSON.stringify(b.grp));
});

// ---------- 4. 様子・止める・かけ終わり ----------
let P1;
await t("様子：だれでも読める。人ごとの残り（かけた会社は残りに数えない）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/flow/push?fresh=1");
  assert.equal(j.admin, false);
  P1 = j.items.find((p) => p.group_id === GID);
  assert.ok(P1 && !P1.stop_at, JSON.stringify(j.items).slice(0, 300));
  assert.equal(P1.n, 92); assert.equal(P1.called, 2);
  const m = P1.per.find((o) => o.member === MORI_N), n = P1.per.find((o) => o.member === NAITO_N);
  assert.equal(m.left, 44, "付け替えた会社は様子では森さんの残りのまま（入れたときの記録で数える）"); assert.equal(n.left, 46);
});
await t("止める：管理者だけ。止めると今日の分はいつもの選び方に戻る（配った担当はそのまま）。2回目は 409", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/push/stop", { id: P1.id }), /403/);
  //   いまの今日の分にあるホットの1件を、今日かけてお断りにする（止めたあとの作り直しでは選ばれないので、残っていれば「残した」）
  const hk = (await todayRow(MORI_N)).keys.find((k) => /^h/.test(k));
  await q(`UPDATE mochica_bales_rows SET data = data || $3::jsonb WHERE list_key=$1 AND row_key=$2`, [LK, hk, JSON.stringify({ callResult: "担当者接触：お断り", lastCalledAt: `${day}T11:00:00+09:00` })]);
  const r = await call(A, "POST", "/api/mccall/flow/push/stop", { id: P1.id });
  assert.equal(r.rebuilt, 1, "今日の分を作ってある森さんだけ作り直す");
  const t0 = await todayRow(MORI_N);
  assert.equal(t0.info.grp, null, JSON.stringify(t0.info.grp));
  assert.ok(t0.keys.includes(hk), "止めたときの作り直しでも、もうかけた会社は残す");
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name IS NOT NULL`, [LK])).rows[0].count, 90, "止めたら担当まで外れた");
  const s = (await call(A, "GET", "/api/mccall/flow/push?fresh=1")).items.find((p) => p.id === P1.id);
  assert.ok(s.stop_at && s.stop_by === A, JSON.stringify(s));
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/stop", { id: P1.id }), /409/);
});
await t("かけ終わったら自動で終わる（止めたあとに入れ直せる。こんどは配った会社も所有者の会社として入る）", async () => {
  const pv = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, people: [MORI, NAITO] });
  assert.equal(pv.give, 0, "もう配った会社を、所有者がいない会社として配り直そうとしている"); assert.ok(pv.own >= 90, JSON.stringify(pv).slice(0, 300));
  const r = await call(A, "POST", "/api/mccall/flow/push/run", { token: pv.token });
  await q(`UPDATE mc_call_leads SET last_at = now() + interval '1 second' WHERE src_key LIKE $1`, [`${LK}|%`]);
  const s = (await call(A, "GET", "/api/mccall/flow/push?fresh=1")).items.find((p) => p.id === r.id);
  assert.equal(s.left, 0, JSON.stringify(s)); assert.equal(s.stop_by, "かけ終わり");
  const b = await todayOf(MORI_N); assert.equal(b.grp, null, "かけ終わったのにグループの枠で作った");
});

// ---------- 5. 重さ（3000件のグループ・30人） ----------
await t("重さ：3000件のグループ（森さんが所有者）の下見・確定のあとの今日の分・様子の数え直し・30人が同時に様子を開く", async () => {
  const N = 3000;
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, seq, apo_p)
    SELECT $1, 'big' || i, jsonb_build_object('companyName', '大口社' || i, 'companyTel1', '06-' || lpad(i::text, 4, '0') || '-' || lpad((i * 7 % 10000)::text, 4, '0'), 'operatorName', $3::text,
      'businessCategory', '金属製造', 'numberOfEmployees', '150', 'leadSources.0.name', '失注リサイクル'), $2, 1, 100000 + i, 0.001 * (i % 50)
    FROM generate_series(1, $4::int) AS i`, [LK, run, MORI_N, N]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) SELECT $1, 'bales', $2 || '|big' || i, '大口社' || i, '06-' || lpad(i::text, 4, '0') || '-' || lpad((i * 7 % 10000)::text, 4, '0')
    FROM generate_series(1, $3::int) AS i`, [L, LK, N]);
  await call(A, "GET", "/api/mccall/flow?fresh=1");
  const G2 = (await call(A, "POST", "/api/mccall/cuts/saved", { name: "大口", filters: { q: "大口社" } })).item.id;
  //   比べる元：同じ量の会社を持つ人の、グループなしの作り直し（1回目は300件を超えた担当の整理が入るので、2回目を測る）
  await todayOf(MORI_N);
  const b0 = await perf(`（比べる元）今日の分の作り直し：${N}件を持つ人・グループなし`, () => todayOf(MORI_N), { ms: 1500, block: 1500, runs: 1 });
  assert.equal(b0.grp, null);
  //   試験の DB（PGlite）は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。止まった時間は広げ、全体の時間で判定する
  const pv = await perf(`下見：${N}件のグループ・2人`, () => call(A, "POST", "/api/mccall/flow/push/preview", { group: G2, people: [MORI, NAITO] }), { ms: 2000, block: 2000, runs: 1 });
  assert.equal(pv.own, N, JSON.stringify(pv).slice(0, 300));
  await call(A, "POST", "/api/mccall/flow/push/run", { token: pv.token });
  const b = await perf(`今日の分の作り直し：グループ${N}件の人`, () => todayOf(MORI_N), { ms: 1500, block: 1500 });
  assert.ok(b.grp && b.grp.left >= N - 10 && b.grp.n >= 60 && b.grp.n <= 100, JSON.stringify(b.grp));
  assert.ok(b.hold <= 300, `手持ちが300件を超えた：${b.hold}`);
  await perf(`様子の数え直し：${N}件`, () => call(A, "GET", "/api/mccall/flow/push?fresh=1"), { ms: 1000, block: 1000 });
  await perf("様子：30人が同時に開く（ためた答え）", () => Promise.all(rowsOf(30, () => call(MORI, "GET", "/api/mccall/flow/push"))), { ms: 1000, block: 200 });
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
