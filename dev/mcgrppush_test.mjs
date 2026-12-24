// グループを今日かけるリストに入れる仕組みの試験（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る仕組みを作成して」）
//
// 決め（福井さん）：
//   ① 所有者が選んだ人の会社はその人の今日の分へ（所有者は変えない）。SF の担当は見ない
//   ② 2026-12-02「配られるリードが少なすぎる。すでに設定されている今日かけるリストを上書きする形ですべて配って」：
//      それ以外（所有者がいない・所有者が選んだ人にいない）は全部、選んだ人に同じ件数ずつ配る（持ちの300件の空きは見ない）。
//      今日の分はグループの会社で上書き（件数の上限なし）。グループが100件に満たない人だけ、いつもの選び方で100件まで埋める
//   ③ かけ終わるまで毎日。止められる。同じグループを入れ直すと前の分を止めて置きかえる
//
// 何を確かめるか：
//   1. 下見・確定は管理者だけ。所有者が選んだ人の会社・配る会社（所有者なし・ほかの人）・架けるリストの外の分け方
//   2. 確定すると、今日の分を作ってある人はその場で作り直し（グループが先・100件に満たなければいつもの会社で埋める・もうかけた会社は残る）
//   3. かけた会社（MOCHICALL・BALES）と、ほかの人に付け替えた会社は次の作り直しで外れる
//   4. 様子・入れ直し（前の分を止め、ほかの人の会社も付け替え、前の人の今日の分も作り直す）・止める・かけ終わったら自動で終わる
//   5. 重さと上限なし：3000件のグループが全部今日の分に入る・グループの分でほかの担当を外さない・下見・様子・30人（dev/mcperf.mjs）
//
// 使い方：dev/mccall_today_test.mjs と同じ（PGlite は dev/demo か MCCALL_TEST_PGLITE）
//   node dev/mcgrppush_test.mjs
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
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
const todayRow = async (name) => (await q(`SELECT keys, ext, info, made_at FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK, `operatorName|${name}`, day])).rows[0];
//   今日の分を作り直さずに読む（グループを入れた時刻より前に作った分なら、ここで作り直される）
const todayNow = (name) => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(name)}`);
//   確定のあとの作り直しは裏で回るので、終わるまで待つ
const until = async (fn, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 200)); } throw new Error("裏の作り直しを待ちきれませんでした"); };
const pushAt = async (id) => new Date((await q(`SELECT at FROM mc_grp_push WHERE id=$1`, [id])).rows[0].at).getTime();
const rebuiltAfter = (name, at) => until(async () => { const r = await todayRow(name); return !!r && new Date(r.made_at).getTime() > at; });

let base0;
await t("前：グループが無い人の今日の分は今までどおり（grp が無い・版は14のまま）", async () => {
  base0 = await todayOf(MORI_N);
  assert.equal(base0.grp, null, JSON.stringify(base0).slice(0, 300));
  assert.equal(base0.n, 63, "森さんの持ち63件がそのまま今日の分に入っていない");
  assert.equal(base0.v, 24);   // 22・23＝必須の証拠（2026-12-11）・24＝同じ電話番号の会社を1日1社だけ（2026-12-14）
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
const grpOf = async (m) => (await q(`SELECT row_key FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL WHERE pr.member=$1`, [m])).rows.map((r) => r.row_key);
await t("下見：管理者だけ。無いグループは 404", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/push/preview", { group: GID }), /403/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/preview", { group: 999999 }), /404/);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/preview", {}), /400/);
});
await t("下見：所有者が選んだ人の会社はその人へ・それ以外（所有者なし・名簿にいない人が所有者）は全部配る・架けるリストの外は入れない（何も変えない）", async () => {
  PV = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, people: [MORI, NAITO] });
  assert.equal(PV.cand, 94, JSON.stringify(PV).slice(0, 400));
  assert.equal(PV.skip.notCallable, 1, "お断りの n1 を入れようとしている");
  assert.equal(PV.own, 2); assert.equal(PV.give, 91, "名簿にいない人が所有者の x1 も配る"); assert.equal(PV.placed, 93);
  assert.equal(PV.reown, 1); assert.deepEqual(PV.others.map((o) => o.n), [1]);
  assert.equal(PV.live, null);
  const m = PV.per.find((p) => p.email === MORI), n = PV.per.find((p) => p.email === NAITO);
  assert.equal(m.own, 1); assert.equal(n.own, 1); assert.equal(m.add + n.add, 91); assert.ok(Math.abs(m.add - n.add) <= 1, "同じ件数ずつになっていない");
  assert.equal(m.total, m.own + m.add);
  assert.ok(PV.per.some((p) => !p.ok), "名簿でメールの無い人が「入れられません」に出ない");
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name IS NOT NULL`, [LK])).rows[0].count, 0, "下見なのに配った");
  assert.equal(+(await q(`SELECT count(*) FROM mc_grp_push_rows`)).rows[0].count, 0, "下見なのに入れた");
});

// ---------- 2. 確定 ----------
let R1, moriN = 0, naitoN = 0;
await t("確定：配った会社は選んだ人の持ちに・所有者の会社は所有者のまま・名簿外の人の会社は付け替える・お断りは触らない", async () => {
  R1 = await call(A, "POST", "/api/mccall/flow/push/run", { token: PV.token });
  assert.equal(R1.n, 93); assert.equal(R1.gone, 0); assert.equal(R1.bg, true, "作り直しを裏に回さず待っている");
  await rebuiltAfter(MORI_N, await pushAt(R1.id));
  const a = Object.fromEntries((await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 AND data->>'companyName' LIKE 'グループ社%'`, [LK])).rows.map((r) => [r.row_key, r.assign_name]));
  const g = Object.entries(a).filter(([k]) => /^g/.test(k));
  assert.equal(g.filter(([, v]) => v === MORI_N || v === NAITO_N).length, 90, "グループの会社が全部配られていない");
  assert.equal(a.o1, null, "所有者のいる会社に担当を付けた"); assert.equal(a.o2, null); assert.equal(a.n1, null);
  assert.ok(a.x1 === MORI_N || a.x1 === NAITO_N, `名簿外の人の会社を付け替えていない：${a.x1}`);
  assert.deepEqual(R1.moved, [{ who: "名簿外太郎", n: 1 }]);
  moriN = (await grpOf(MORI_N)).length; naitoN = (await grpOf(NAITO_N)).length;
  assert.equal(moriN + naitoN, 93);
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/run", { token: PV.token }), /409/);
});
await t("確定：今日の分を作ってある人はその場で作り直す。グループの会社が全部・100件に満たない分はいつもの会社（約束が先）・もうかけた会社は残る。まだ作っていない人は作らない", async () => {
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await todayRow(NAITO_N), undefined, "今日の分を作っていない内藤さんの分を作った");
  const t0 = await todayRow(MORI_N), info = t0.info, keys = new Set(t0.keys);
  assert.deepEqual(info.grp, { n: moriN, left: moriN, other: 100 - moriN }, JSON.stringify(info.grp));
  assert.equal(info.n, 100);
  for (const k of ["p1", "p2", "p3", "o1"]) assert.ok(keys.has(k), `${k} が今日の分に無い`);
  assert.ok(keys.has("c1"), "もうかけた c1 が今日の分から消えた（かけ先分析の数がずれる）");
  const gset = new Set(await grpOf(MORI_N));
  assert.equal([...keys].filter((k) => gset.has(k)).length, moriN, "グループの会社が全部今日の分に入っていない");
});

// 2026-12-23 福井さん（姜さんの問い合わせ）「追加したリストがインターン生のページから見れない・施策が優先的に回るように」
await t("「かける」：約束の掛け直し → 施策 → 時刻が来た自動の掛け直し の順。施策の名前と件数を返す", async () => {
  //   1回目で今日の分を MOCHICALL に入れる。トークの無いリストは「かける」に出ないので、入れ先のリストにトークを付けてから読む
  const t0 = (await call(MORI, "GET", "/api/mccall/queue?list=0")).today;
  await call(A, "PUT", `/api/mccall/lists/${t0.list}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
  const first = await call(MORI, "GET", "/api/mccall/queue?list=0");
  if (!first.today || !first.today.measures) throw new Error(JSON.stringify({ t: first.today, why: first.why, n: first.items.length }).slice(0, 600));
  assert.deepEqual(first.today.measures.map((m) => m.name), ["今日入れる試験"], JSON.stringify(first.today));
  assert.ok(first.today.measures[0].n > 0 && first.today.measures[0].n <= moriN, JSON.stringify(first.today.measures));
  //   グループの外の会社に、過ぎた自動の掛け直しを付ける（足立さんの12/23と同じ形）
  const up = await q(`UPDATE mc_call_leads SET next_at = now() - interval '1 hour', next_why = '自動' WHERE src_key LIKE $1 AND assigned_to = $2 RETURNING id`, [`${LK}|h%`, MORI]);
  assert.ok(up.rowCount > 0, "自動の掛け直しにする会社が無い");
  const redial = new Set(up.rows.map((r) => Number(r.id)));
  const pid = up.rows[0].id; redial.delete(Number(pid));
  await q(`UPDATE mc_call_leads SET next_why = '記録した人が決めた時刻' WHERE id = $1`, [pid]);
  const { items } = await call(MORI, "GET", "/api/mccall/queue?list=0");
  assert.equal(Number(items[0].id), Number(pid), "人が約束した掛け直しが先頭でない");
  const lastM = items.map((x) => !!x.measure).lastIndexOf(true), firstR = items.findIndex((x) => redial.has(Number(x.id)));
  assert.ok(items[1].measure === "今日入れる試験" && items[1].why[0] === "施策：今日入れる試験", JSON.stringify(items[1]).slice(0, 300));
  assert.ok(firstR < 0 || firstR > lastM, `自動の掛け直し（${firstR}番目）が施策（${lastM}番目まで）より前にある`);
  assert.ok(!("last_at" in items[0]), "画面に要らない last_at を返している");
  //   調べ終わった掛け直しが60件以上あっても、まだ企業調査の済んでいない施策の会社が出る（12/23 の本番で、ここで落ちて出なかった）
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why, research, research_at)
    SELECT $1, 'csv', 'rd' || i, '掛け直し社' || i, '052-111-' || lpad(i::text, 4, '0'), $2, now() - interval '2 hours', '自動', '{"status":"ok"}', now() FROM generate_series(1, 100) AS i`, [t0.list, MORI]);
  const un = +(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key LIKE $1 AND assigned_to = $2 AND research_at IS NULL`, [`${LK}|g%`, MORI])).rows[0].count;
  assert.ok(un > 0, "試験の前提：調査の済んでいない施策の会社がある");
  const w = await call(MORI, "GET", "/api/mccall/queue?list=0");
  assert.equal(w.items[1].measure, "今日入れる試験", `調査の済んでいない施策の会社が候補から落ちた：${JSON.stringify(w.items[1])}`.slice(0, 300));
  assert.equal(new Set(w.items.map((x) => x.id)).size, w.items.length, "同じ会社が2回出ている");
  await q(`DELETE FROM mc_call_leads WHERE src_key ~ '^rd[0-9]+$'`);
  await q(`UPDATE mc_call_leads SET next_at = NULL, next_why = NULL WHERE src_key LIKE $1`, [`${LK}|h%`]);
});

// 2026-12-24 福井さん「かけるリストに入ると混ざって見れないから、施策のグループ別にリスト選択で別に出したい」
await t("施策を1つ選ぶ：その施策の会社だけが出る・2つの施策に入る会社はどちらにも出る・掛け直しも出る・無い施策なら「かけるリスト」に戻す・ほかの人の施策は見えない", async () => {
  const moriIds = async () => new Set((await q(`SELECT c.id FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL JOIN mc_call_leads c ON c.src_key = pr.list_key || '|' || pr.row_key WHERE pr.member=$1`, [MORI_N])).rows.map((r) => Number(r.id)));
  const G = await moriIds();
  const all = await call(MORI, "GET", "/api/mccall/queue");
  assert.ok(!("grp" in all) && !("grpGone" in all), "選んでいないのに施策の印が付いている");
  assert.ok(all.today.measures[0].id === GID, JSON.stringify(all.today.measures));
  //   グループの外に約束の掛け直しがあっても、施策を選んだときは出ない（ふだんは先頭に出る）
  const out = (await q(`UPDATE mc_call_leads SET next_at = now() - interval '1 minute', next_why = '記録した人が決めた時刻' WHERE src_key = $1 RETURNING id`, [`${LK}|h1`])).rows[0].id;
  assert.equal(Number((await call(MORI, "GET", "/api/mccall/queue")).items[0].id), Number(out), "試験の前提：約束が先頭");
  const g = await call(MORI, "GET", `/api/mccall/queue?grp=${GID}`);
  assert.deepEqual(g.grp, { id: GID, name: "今日入れる試験" });
  assert.ok(g.items.length > 0 && g.items.every((x) => G.has(Number(x.id))), "施策の外の会社が混ざっている");
  assert.equal(g.today.measures[0].n, all.today.measures[0].n, "選ぶ前と後で残りの件数が違う");
  assert.equal(g.today.left, (await call(MORI, "GET", "/api/mccall/queue")).today.left, "かけるリストの残りが、施策を選ぶと変わる");
  //   1回かけて掛け直しの時刻が来た会社：残り（n）から外れ、掛け直し（redo）として出る
  const one = g.items[0].id;
  await q(`UPDATE mc_call_leads SET last_at = now(), next_at = now() - interval '1 second', next_why = '自動' WHERE id = $1`, [one]);
  const g2 = await call(MORI, "GET", `/api/mccall/queue?grp=${GID}`), m2 = g2.today.measures.find((m) => m.id === GID);
  assert.deepEqual([m2.n, m2.redo], [all.today.measures[0].n - 1, 1], JSON.stringify(m2));
  await q(`UPDATE mc_call_leads SET last_at = NULL, next_at = NULL, next_why = NULL WHERE id = ANY($1::int[])`, [[one, out]]);
  //   2つ目の施策（1つ目と2社かぶる・1社は森さん、1社は内藤さんの別の施策）
  const two = (await q(`SELECT pr.row_key FROM mc_grp_push_rows pr JOIN mc_call_leads c ON c.src_key = pr.list_key || '|' || pr.row_key WHERE pr.member=$1 AND c.id = ANY($2::int[]) LIMIT 2`, [MORI_N, g.items.map((x) => x.id)])).rows.map((r) => r.row_key);
  const p2 = (await q(`INSERT INTO mc_grp_push (group_id, name, n) VALUES (9001, '2つ目の施策', 2) RETURNING id`)).rows[0].id, p3 = (await q(`INSERT INTO mc_grp_push (group_id, name, n) VALUES (9002, '内藤さんの施策', 1) RETURNING id`)).rows[0].id;
  for (const k of two) await q(`INSERT INTO mc_grp_push_rows (push_id, list_key, row_key, member) VALUES ($1,$2,$3,$4)`, [p2, LK, k, MORI_N]);
  await q(`INSERT INTO mc_grp_push_rows (push_id, list_key, row_key, member) VALUES ($1,$2,'o2',$3)`, [p3, LK, NAITO_N]);
  const s = await call(MORI, "GET", "/api/mccall/queue?grp=9001");
  assert.deepEqual(s.grp, { id: 9001, name: "2つ目の施策" }, JSON.stringify(s).slice(0, 300));
  assert.equal(s.items.length, 2); assert.ok(s.items.every((x) => x.measure === "2つ目の施策"), JSON.stringify(s.items.map((x) => x.measure)));
  assert.deepEqual(s.today.measures.map((m) => m.id).sort((a, b) => a - b), [GID, 9001].sort((a, b) => a - b), "ほかの人の施策が見える・施策が欠けた");
  assert.equal(s.today.measures.find((m) => m.id === GID).n, all.today.measures[0].n, "2つの施策に入る会社が、1つ目の残りから消えた");
  //   ほかの人だけの施策・無い施策：空にせず、いつもの「かけるリスト」を返して知らせる
  for (const id of [9002, 77777]) { const x = await call(MORI, "GET", `/api/mccall/queue?grp=${id}`); assert.equal(x.grpGone, true); assert.ok(!x.grp && x.items.length > 2, "空の画面で止まる"); }
  await q(`DELETE FROM mc_grp_push_rows WHERE push_id = ANY($1::int[])`, [[p2, p3]]); await q(`DELETE FROM mc_grp_push WHERE id = ANY($1::int[])`, [[p2, p3]]);
  await todayOf(MORI_N);
});

// ---------- 3. かけた会社・付け替えた会社 ----------
const moriG = (await q(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name=$2 ORDER BY row_key`, [LK, MORI_N])).rows.map((r) => r.row_key);
await t("かけた会社は次の作り直しで外れる（MOCHICALL でかけた・BALES でかけた）", async () => {
  await q(`UPDATE mc_call_leads SET last_at = now() + interval '1 second' WHERE src_key = $1`, [`${LK}|${moriG[0]}`]);
  await q(`UPDATE mochica_bales_rows SET data = data || $3::jsonb WHERE list_key=$1 AND row_key=$2`, [LK, moriG[1], JSON.stringify({ lastCalledAt: new Date(Date.now() + 2000).toISOString() })]);
  const b = await todayOf(MORI_N);
  assert.equal(b.grp.left, moriN - 2, JSON.stringify(b.grp)); assert.equal(b.grp.n, moriN - 2);
});
await t("ほかの人に付け替えた会社は入れない", async () => {
  await q(`UPDATE mochica_bales_rows SET assign_name=$3 WHERE list_key=$1 AND row_key=$2`, [LK, moriG[2], NAITO_N]);
  const b = await todayOf(MORI_N);
  assert.equal(b.grp.left, moriN - 3, JSON.stringify(b.grp));
});

// ---------- 4. 様子・入れ直し・止める・かけ終わり ----------
let P1, P2;
await t("様子：だれでも読める。人ごとの残り（かけた会社は残りに数えない）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/flow/push?fresh=1");
  assert.equal(j.admin, false);
  P1 = j.items.find((p) => p.group_id === GID);
  assert.ok(P1 && !P1.stop_at, JSON.stringify(j.items).slice(0, 300));
  assert.equal(P1.n, 93); assert.equal(P1.called, 2);
  const m = P1.per.find((o) => o.member === MORI_N), n = P1.per.find((o) => o.member === NAITO_N);
  assert.equal(m.left, moriN - 2, "付け替えた会社は様子では森さんの残りのまま（入れたときの記録で数える）"); assert.equal(n.left, naitoN);
});
await t("入れ直し（上書き）：止めずにもう一度入れると前の分を止めて置きかえる。選ばなかった人の会社も付け替え、その人の今日の分も作り直す", async () => {
  await todayOf(NAITO_N);   // 内藤さんの今日の分を作っておく（入れ直しで作り直されることを見る）
  const pv = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, people: [MORI] });
  assert.ok(pv.live && pv.live.id === P1.id, "いま入れている分が下見に出ない");
  assert.equal(pv.placed, 93); assert.ok(pv.reown >= naitoN, `内藤さんの会社を付け替えて配る数が少ない：${pv.reown}`);
  const r = await call(A, "POST", "/api/mccall/flow/push/run", { token: pv.token });
  assert.equal(r.n, 93, JSON.stringify(r).slice(0, 300));
  assert.ok(r.moved.some((m) => m.who === NAITO_N), JSON.stringify(r.moved));
  const at2 = await pushAt(r.id); await rebuiltAfter(NAITO_N, at2); await rebuiltAfter(MORI_N, at2);
  const items = (await call(A, "GET", "/api/mccall/flow/push?fresh=1")).items;
  const old = items.find((p) => p.id === P1.id); P2 = items.find((p) => p.id === r.id);
  assert.ok(old.stop_at && /^入れ直し/.test(old.stop_by), JSON.stringify(old)); assert.ok(P2 && !P2.stop_at);
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND (row_key LIKE 'g%' OR row_key IN ('o2','x1')) AND assign_name=$2`, [LK, MORI_N])).rows[0].count, 92, "全部が森さんの担当になっていない");
  const nt = await todayRow(NAITO_N), all = new Set([...moriG, "o2", "x1", ...(await grpOf(MORI_N))]);
  assert.equal(nt.info.grp, null, "内藤さんの今日の分にグループが残っている");
  assert.equal(nt.keys.filter((k) => all.has(k)).length, 0, "付け替えた会社が内藤さんの今日の分に残っている（開くと内藤さんに戻ってしまう）");
  const mt = await todayRow(MORI_N);
  assert.equal(mt.info.grp.n, 91, JSON.stringify(mt.info.grp)); assert.equal(mt.info.n, 100);
});
await t("裏の作り直しが途中で切れても、今日の分を読んだとき（本人が「かける」を開いたとき）に作り直す。もうかけた会社は残す", async () => {
  //   入れる前に作った古い今日の分に戻す（裏の作り直しが再起動で切れた状態）
  const old = await todayRow(MORI_N);
  const called = old.keys.find((k) => k === "c1") || "c1";
  await q(`UPDATE mochica_bales_today SET keys=$4, info = info - 'grp', made_at = $5 WHERE list_key=$1 AND owner_key=$2 AND day=$3`,
    [LK, `operatorName|${MORI_N}`, day, JSON.stringify(["h1", called]), new Date((await pushAt(P2.id)) - 60e3).toISOString()]);
  const b = await todayNow(MORI_N);
  assert.ok(b.grp && b.grp.n === 91, `読んだときに作り直していない：${JSON.stringify(b.grp)}`);
  const t1 = await todayRow(MORI_N);
  assert.ok(t1.keys.includes(called), "作り直しで、もうかけた会社が消えた");
  const again = await todayNow(MORI_N); assert.equal(new Date(again.made_at).getTime(), new Date(t1.made_at).getTime(), "作り直したあとも、読むたびに作り直している");
});
await t("止める：管理者だけ。止めると今日の分はいつもの選び方に戻る（配った担当はそのまま）。2回目は 409", async () => {
  await assert.rejects(call(MORI, "POST", "/api/mccall/flow/push/stop", { id: P2.id }), /403/);
  //   いまの今日の分にあるホットの1件を、今日かけてお断りにする（止めたあとの作り直しでは選ばれないので、残っていれば「残した」）
  const hk = (await todayRow(MORI_N)).keys.find((k) => /^h/.test(k));
  await q(`UPDATE mochica_bales_rows SET data = data || $3::jsonb WHERE list_key=$1 AND row_key=$2`, [LK, hk, JSON.stringify({ callResult: "担当者接触：お断り", lastCalledAt: `${day}T11:00:00+09:00` })]);
  const r = await call(A, "POST", "/api/mccall/flow/push/stop", { id: P2.id });
  assert.equal(r.rebuilt, 1, "今日の分を作ってある森さんだけ作り直す");
  const t0 = await todayRow(MORI_N);
  assert.equal(t0.info.grp, null, JSON.stringify(t0.info.grp));
  assert.ok(t0.keys.includes(hk), "止めたときの作り直しでも、もうかけた会社は残す");
  assert.equal(+(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key LIKE 'g%' AND assign_name IS NOT NULL`, [LK])).rows[0].count, 90, "止めたら担当まで外れた");
  const s = (await call(A, "GET", "/api/mccall/flow/push?fresh=1")).items.find((p) => p.id === P2.id);
  assert.ok(s.stop_at && s.stop_by === A, JSON.stringify(s));
  await assert.rejects(call(A, "POST", "/api/mccall/flow/push/stop", { id: P2.id }), /409/);
});
await t("かけ終わったら自動で終わる（止めたあとに入れ直せる。こんどは配った会社も所有者の会社として入る）", async () => {
  const pv = await call(A, "POST", "/api/mccall/flow/push/preview", { group: GID, people: [MORI, NAITO] });
  assert.equal(pv.give, 0, "もう配った会社を、配る会社として数えている"); assert.ok(pv.own >= 90, JSON.stringify(pv).slice(0, 300));
  const r = await call(A, "POST", "/api/mccall/flow/push/run", { token: pv.token });
  await q(`UPDATE mc_call_leads SET last_at = now() + interval '1 second' WHERE src_key LIKE $1`, [`${LK}|%`]);
  const s = (await call(A, "GET", "/api/mccall/flow/push?fresh=1")).items.find((p) => p.id === r.id);
  assert.equal(s.left, 0, JSON.stringify(s)); assert.equal(s.stop_by, "かけ終わり");
  const b = await todayOf(MORI_N); assert.equal(b.grp, null, "かけ終わったのにグループで作った");
});

// ---------- 5. 重さと上限なし（3000件のグループ・30人） ----------
await t("上限なし・重さ：3000件のグループ（森さんが所有者）が全部今日の分に入る・ほかの担当は外さない・下見・今日の分・様子・30人が同時に様子を開く", async () => {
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
  const mine0 = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key ~ '^(h|c|p)[0-9]' AND assign_name=$2`, [LK, MORI_N])).rows[0].count;
  //   試験の DB（PGlite）は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。止まった時間は広げ、全体の時間で判定する
  const pv = await perf(`下見：${N}件のグループ・2人`, () => call(A, "POST", "/api/mccall/flow/push/preview", { group: G2, people: [MORI, NAITO] }), { ms: 2000, block: 2000, runs: 1 });
  assert.equal(pv.own, N, JSON.stringify(pv).slice(0, 300));
  const rr = await perf(`確定：${N}件のグループ（作り直しは裏で）`, () => call(A, "POST", "/api/mccall/flow/push/run", { token: pv.token }), { ms: 3000, block: 3000, runs: 1 });
  await rebuiltAfter(MORI_N, await pushAt(rr.id));
  const b = await perf(`今日の分の作り直し：グループ${N}件の人`, () => todayOf(MORI_N), { ms: 2000, block: 2000 });
  assert.ok(b.grp && b.grp.n >= N - 10 && b.grp.n === b.grp.left, `グループが全部今日の分に入っていない：${JSON.stringify(b.grp)}`);
  assert.ok(b.n >= b.grp.n && b.grp.other === 0, JSON.stringify({ n: b.n, grp: b.grp }));
  const mine1 = +(await q(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND row_key ~ '^(h|c|p)[0-9]' AND assign_name=$2`, [LK, MORI_N])).rows[0].count;
  assert.equal(mine1, mine0, "グループの分で300件を超えたとして、森さんのほかの担当を外した");
  //   施策の会社を先に出すための読み込み（2026-12-23）：3000件の施策の人が「かける」を開いても待たせない
  await call(MORI, "GET", "/api/mccall/queue?list=0");
  const qq = await perf(`「かける」：施策${N}件の人`, () => call(MORI, "GET", "/api/mccall/queue?list=0"), { ms: 1500, block: 1500 });
  assert.ok(qq.items[0].measure === "大口", JSON.stringify(qq.items[0]).slice(0, 200));
  const G2Q = await perf(`「かける」：施策${N}件を選んだとき`, () => call(MORI, "GET", `/api/mccall/queue?grp=${G2}`), { ms: 1500, block: 1500 });
  assert.ok(G2Q.grp && G2Q.items.length === 60 && G2Q.today.measures[0].more, JSON.stringify(G2Q.today.measures));
  const { mcGrpPushMarks, mcGrpPushGroups } = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
  const mk = await perf(`施策の印の読み込み：${N}件`, () => mcGrpPushMarks(MORI_N, Array.from({ length: N }, (_, i) => `${LK}|big${i + 1}`)), { ms: 300, block: 300 });
  assert.ok(mk.size >= N - 10, `印 ${mk.size}件`);
  const gg = await perf(`施策ごとの会社の読み込み：${N}件`, () => mcGrpPushGroups(MORI_N), { ms: 300, block: 300 });
  assert.equal(gg.get(G2).ids.size, N);
  await perf(`様子の数え直し：${N}件`, () => call(A, "GET", "/api/mccall/flow/push?fresh=1"), { ms: 1000, block: 1000 });
  await perf("様子：30人が同時に開く（ためた答え）", () => Promise.all(rowsOf(30, () => call(MORI, "GET", "/api/mccall/flow/push"))), { ms: 1000, block: 200 });
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
