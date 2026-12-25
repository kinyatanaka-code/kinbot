// MOCHICALL の「かける」をリスト管理の今日かけるリストから出す試験（2026-11-23 福井さん「架電先リストはリスト管理の今日架けるリストからかけるように」）
//
// 何を確かめるか：
//   1. 所有者に名前が当たるインターンは、「かける」がその人の今日かけるリストの会社（＋本人の掛け直し）だけになる
//   2. 入れ先のリスト「今日かけるリスト（リスト管理）」が自動ででき、いま使っているリストのトークが写る
//   3. 保管のリストにすでにあるリードは移して担当が付く。無いリードは新しく入る。アポ獲得・アーカイブは入らない
//   4. 何度読んでも二重に入らない／ほかの人の分は出ない
//   5. 所有者に当たらない人は今までどおり。入れ先のリストを閉じると全員が今までどおりに戻る
//
// 使い方：dev/mccall_flow_test.mjs と同じ（PGlite は dev/demo か MCCALL_TEST_PGLITE）
//   node dev/mccall_today_test.mjs
process.env.MC_TODAY_N = "100";   // この試験は今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8391, PG_PORT = 18391;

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
process.env.MC_MUST_OFF ??= "1";
process.env.MC_GATE_OFF ??= "1";   // 関所（2026-12-15・dev/mcgate_test.mjs で確かめる）は止めて、前からの決まりだけを確かめる（MOCHICALL 独自のリストの会社は関所で止まるため）   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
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
//   手持ちの上限（300件）は 2026-12-10 になくした（福井さん「網羅的に上限撤廃」）。上限で足さない・待たせる・外すことを確かめる試験は、やめた機能なので飛ばす
//   （上限が無いことは dev/mcfair_db_test.mjs で確かめる）
const RETIRED = ["手持ちの上限：", "保有300件：", "総数300件："];
async function t(name, fn) {
  if (RETIRED.some((p) => name.startsWith(p))) { console.log(`skip ${name.slice(0, 40)}…（2026-12-10 上限をなくしたので確かめない）`); return; }
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${e.message.split("\n").join("\n    ")}`); }
}

// ---------- 準備：人・リスト・リスト管理（Bales）の取り込み ----------
for (const u of [ADMIN, ...INTERNS, OUTSIDER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, MORI = INTERNS[0].email, NAITO = INTERNS[3].email, OSAWA = INTERNS[5].email;
// いま使っているリスト（トークあり）
const L1 = (await call(A, "POST", "/api/mccall/lists", { name: "既存リスト", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${L1}/from-csv`, { rows: Array.from({ length: 4 }, (_, i) => ({ company: `株式会社 既存${i + 1}`, phone: `03-0000-90${String(i).padStart(2, "0")}`, person: "担当" })) });
await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "既存のトーク" }] });
await q(`UPDATE mc_call_leads SET research='{"status":"ok"}', research_at=now() WHERE list_id=$1`, [L1]);
// リスト管理の Bales のリスト（所有者は Bales の書き方＝空白入り・SF の字）
await call(A, "GET", "/api/mochica/bales/lists");   // 表を作らせる
const LK = "bales:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at) VALUES ($1,'試験',$2,$3,now())`, [LK, "done", JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const ROWS = [
  ["m1", "森 康晴", {}], ["m2", "森 康晴", {}], ["m3", "森 康晴", {}],
  ["m4", "森 康晴", { callResult: "担当者接触：アポ獲得" }],      // アポ獲得は入らない
  ["m5", "森 康晴", { lastLeadStageName: "アーカイブ" }],         // アーカイブは入らない
  ["n1", "内藤 賴郁亜", {}], ["n2", "内藤 賴郁亜", {}],
  ["f1", "福井 聖", {}],
];
// ホット度はウォーム（2）にする（コールドは今日かけるリストに入らない：2026-11-23 田中さん）
//   手持ち300件（2026-11-26）は kinbot で割り振った会社（assign_name）から作る。BALES の所有者のままの会社は手持ちに入れない（精査中）ので、
//   ここでは管理者が所有者どおりに割り振ったものとして assign_name も同じ名前にしておく
for (const [k, owner, extra] of ROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name) VALUES ($1,$2,$3,$4,2,$5)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 バレス${k}`, companyTel1: `03-1111-0${k.charCodeAt(0)}${k.slice(1)}`, operatorName: owner, ...extra }), run, owner]);
// m1 は BALES の移行で保管のリストにもう入っている
const STOCK = (await q(`INSERT INTO mc_call_lists (name, members, stock, bales_key) VALUES ('BALES：試験','{}',true,$1) RETURNING id`, [LK])).rows[0].id;
const M1 = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, research, research_at) VALUES ($1,'bales',$2,'株式会社 バレスm1','03-1111-0109','{"status":"ok"}',now()) RETURNING id`, [STOCK, `${LK}|m1`])).rows[0].id;

let TID;
const keysOf = async (ids) => (await q(`SELECT src_key FROM mc_call_leads WHERE id = ANY($1) ORDER BY src_key`, [ids])).rows.map((r) => r.src_key.split("|")[1]);
await t("森さん：「かける」は今日かけるリストの3社だけ（アポ獲得・アーカイブ・既存リスト・ほかの人の分は出ない）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue");
  assert.ok(j.today, `today が返らない：${JSON.stringify(j).slice(0, 300)}`);
  assert.equal(j.today.owner, "森 康晴"); assert.equal(j.today.n, 3); TID = j.today.list;
  assert.deepEqual(await keysOf(j.items.map((x) => x.id)), ["m1", "m2", "m3"]);
  assert.equal(j.today.left, 3);
});
await t("入れ先のリストが自動ででき、既存リストのトークが写っている", async () => {
  const l = (await q(`SELECT name, today_src, stock, closed FROM mc_call_lists WHERE id=$1`, [TID])).rows[0];
  assert.equal(l.name, "かけるリスト"); assert.equal(l.today_src, true); assert.equal(l.stock, false);
  const tk = (await q(`SELECT label, body FROM mc_call_talks WHERE list_id=$1 AND active`, [TID])).rows;
  assert.deepEqual(tk, [{ label: "A", body: "既存のトーク" }]);
});
await t("保管のリストにあった m1 は移され、森さんの担当・今日の印が付く（新しく作らない）", async () => {
  const r = (await q(`SELECT list_id, assigned_to, today_day FROM mc_call_leads WHERE id=$1`, [M1])).rows[0];
  assert.equal(r.list_id, TID); assert.equal(r.assigned_to, MORI); assert.ok(r.today_day);
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key=$1`, [`${LK}|m1`])).rows[0].count, 1);
});
await t("何度読んでも二重に入らない", async () => {
  await call(MORI, "GET", "/api/mccall/queue"); await call(MORI, "GET", "/api/mccall/queue");
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE list_id=$1`, [TID])).rows[0].count, 3);
});
await t("内藤さん（異体字の所有者名）：自分の2社だけ。森さんの分は出ない", async () => {
  const j = await call(NAITO, "GET", "/api/mccall/queue");
  assert.equal(j.today && j.today.owner, "内藤 賴郁亜");
  assert.deepEqual(await keysOf(j.items.map((x) => x.id)), ["n1", "n2"]);
});
await t("森さんの掛け直し（既存リスト・担当が森さん／担当なしで最後にかけたのが森さん）は出る。ほかの人の掛け直しは出ない", async () => {
  const ex = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [L1])).rows.map((r) => r.id);
  await q(`UPDATE mc_call_leads SET next_at=now() - interval '5 minutes', assigned_to=$2 WHERE id=$1`, [ex[0], MORI]);
  await q(`UPDATE mc_call_leads SET next_at=now() - interval '5 minutes' WHERE id=$1`, [ex[1]]);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome) VALUES ($1,$2,$3,'none','no_answer')`, [ex[1], L1, MORI]);
  await q(`UPDATE mc_call_leads SET next_at=now() - interval '5 minutes' WHERE id=$1`, [ex[2]]);
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome) VALUES ($1,$2,$3,'none','no_answer')`, [ex[2], L1, NAITO]);
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const got = j.items.map((x) => x.id);
  assert.ok(got.includes(ex[0]) && got.includes(ex[1]), "森さんの掛け直しが出ない"); assert.ok(!got.includes(ex[2]), "内藤さんの掛け直しが出ている"); assert.ok(!got.includes(ex[3]), "掛け直しでない既存リストの会社が出ている");
  assert.equal(got.length, 5);
});
await t("所有者に当たらない人（大沢さん：Bales に所有の行なし）は今までどおり（既存リストの会社が出る・today なし）", async () => {
  const j = await call(OSAWA, "GET", "/api/mccall/queue");
  assert.equal(j.today, null); assert.ok(j.items.some((x) => x.id), "会社が出ない");
  assert.ok(!j.items.some((x) => x.id === M1), "森さんの今日の分が出ている");
});
await t("開いて記録すると、今日の残りが減る", async () => {
  const j0 = await call(MORI, "GET", "/api/mccall/queue");
  const id = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 AND assigned_to=$2 ORDER BY id LIMIT 1`, [TID, MORI])).rows[0].id;
  const d = await call(MORI, "GET", `/api/mccall/leads/${id}?lock=1`);
  assert.ok(d.talk && d.talk.body === "既存のトーク", "入れ先のリストのトークが出ない");
  await call(MORI, "POST", `/api/mccall/leads/${id}/log`, { reach: "none", outcome: "invalid", talkId: d.talk.id, sfPick: {} });
  const j = await call(MORI, "GET", "/api/mccall/queue");
  assert.equal(j.today.left, j0.today.left - 1); assert.ok(!j.items.some((x) => x.id === id));
});
await t("リスト管理で作り直して中身が変わると、外れた会社は「かける」から消える", async () => {
  await q(`UPDATE mochica_bales_rows SET data = data || '{"lastLeadStageName":"アーカイブ"}'::jsonb WHERE list_key=$1 AND row_key='m3'`, [LK]);
  await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent("森 康晴")}&rebuild=1`);
  const j = await call(MORI, "GET", "/api/mccall/queue");
  assert.equal(j.today.n, 2); assert.ok(!(await keysOf(j.items.map((x) => x.id))).includes("m3"), "外れた m3 が出ている");
});
await t("入れ先のリストを閉じると、今までどおり（today なし・リストを選べる）", async () => {
  await call(A, "PATCH", `/api/mccall/lists/${TID}`, { closed: true });
  const j = await call(MORI, "GET", "/api/mccall/queue");
  assert.equal(j.today, null); assert.ok(j.items.some((x) => x.id), "会社が出ない");
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_lists WHERE today_src`)).rows[0].count, 1, "閉じたのに新しく作り直している");
});

// 過去失注（2026-11-24 福井さん「架けるリストには過去失注も含めるように」）：11/23 に過去失注は全部「未割り振り」へ移したので、
//   未割り振りの過去失注からも今日の分に入れる。同じ日のほかの人とは重ならない。過去失注でない未割り振りは入れない
const PL = JSON.stringify({ opps: [{ name: "【新規】試験の商談", stage: "失注" }] });
for (const [k, owner, assign] of [["p1", "福井 聖", "__none__"], ["p2", "福井 聖", "__none__"], ["p3", "", null], ["u1", "", null]])
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name, sf) VALUES ($1,$2,$3,$4,1,$5,$6)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 バレス${k}`, companyTel1: `03-2222-0${k.charCodeAt(0)}${k.slice(1)}`, operatorName: owner }), run, assign, k === "u1" ? null : PL]);
const todayOf = (name, rb) => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/today?col=operatorName&val=${encodeURIComponent(name)}${rb ? "&rebuild=1" : ""}`);
const todayKeys = async (name) => (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent(name)}&stg=today&limit=50`)).rows.map((d) => d.__k || d.row_key).sort();
const rowsOf = async (name) => (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent(name)}&stg=today&limit=50`)).total;
//   手持ち300件の補充（2026-11-26）：未割り振り（所有者が空）の会社は過去失注でもそうでなくても、300件に足りない分を配る。
//   BALES の所有者がほかの人（福井さん）の会社は、kinbot で未割り振りにしていても配らない（2026-11-26 福井さん）
await t("過去失注：森さんの手持ちの補充で、所有者が空の会社（p3・u1）が入る。所有者がほかの人の未割り振り（p1・p2）は入らない", async () => {
  //   2026-12-10 から、今日の分を作った人どうしは未割り振りを交互に分ける（server/mcfair.js）。ここは「所有者で配る・配らない」を確かめたいので、
  //   森さんだけが今日の分を作った朝として確かめる（ほかの人の今日の分の印を外す）
  await q(`DELETE FROM mochica_bales_today WHERE list_key = $1 AND owner_key <> $2 AND right(owner_key, 1) <> '|'`, [LK, "operatorName|森 康晴"]);
  const j = await todayOf("森 康晴", true);
  const ks = await todayKeys("森 康晴");
  assert.deepEqual(ks, ["m1", "m2", "p3", "u1"], JSON.stringify(j)); assert.equal(j.refilled, 2); assert.equal(j.pastlost, 1);
  assert.equal(await rowsOf("森 康晴"), 4, "リスト管理の今日かけるリストの表に、補充で入れた会社が出ない");
  const a = (await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key = ANY($2) ORDER BY row_key`, [LK, ["p1", "p2", "p3", "u1"]])).rows;
  assert.deepEqual(a.map((r) => r.assign_name), ["__none__", "__none__", "森 康晴", "森 康晴"], "補充で配った担当が付いていない／ほかの人の会社に付いた");
});
await t("過去失注：あとで作った内藤さんには、森さんに配った会社は入らない（重ならない）", async () => {
  const j = await todayOf("内藤 賴郁亜", true);
  assert.equal(j.refilled, 0, JSON.stringify(j)); assert.equal(j.n, 2); assert.deepEqual(await todayKeys("内藤 賴郁亜"), ["n1", "n2"]);
});
await t("過去失注：入れ先のリストを開け直すと、森さんの「かける」に過去失注の会社が出る", async () => {
  await call(A, "PATCH", `/api/mccall/lists/${TID}`, { closed: false });
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const all = await keysOf(j.items.map((x) => x.id));
  for (const k of ["p3", "u1"]) assert.ok(all.includes(k), `${k} が出ない：${JSON.stringify(all)}`);
  assert.ok(!all.includes("p1") && !all.includes("p2"), "所有者がほかの人の会社が出ている");
});

// ---------- Bales の営業フォローを所有者のまま引き継ぐ（2026-11-24 福井さん） ----------
const FOL = { lastLeadStageName: "03：コネクト情報獲得", callResult: "担当者接触：営業フォロー" };
const FUT = new Date(Date.now() + 5 * 86400e3).toISOString();
const HROWS = [
  ["h1", "森 康晴", { ...FOL, "nextActions.0.id": "1", "nextActions.0.isDone": "false", "nextActions.0.reservedAt": FUT }],   // 先の予定 → その日時で
  ["h2", "内藤 賴郁亜", { ...FOL, lastLeadStageName: "04：ジャッジ" }],                                                         // 予定なし → 今
  ["h3", "森 康晴", { ...FOL, lastLeadStageName: "89：リサイクル" }],                                                            // リサイクルは入らない
  ["h4", "福井 聖", FOL],                                                                                                       // インターンでない所有者
  ["h5", "", FOL],                                                                                                              // 所有者なし
  ["h6", "森 康晴", { ...FOL, callResult: "担当者接触：お断り" }],                                                               // 営業フォローでない
  ["h7", "森 康晴", { ...FOL, lastLeadStageName: "ジャッジ", "nextActions.0.id": "2", "nextActions.0.isDone": "false", "nextActions.0.reservedAt": "2026-01-01T10:00:00+09:00" }],   // 過ぎた予定 → 今
  ["h8", "森 康晴", FOL],                                                                                                       // MOCHICALL の既存リストにもうある → 移す
];
for (const [k, owner, extra] of HROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name) VALUES ($1,$2,$3,$4,2,$5)`,
  [LK, k, JSON.stringify({ companyName: `株式会社 フォロー${k}`, companyTel1: `03-3333-0${k.charCodeAt(0)}${k.slice(1)}`, operatorName: owner, ...extra }), run, k === "h7" ? "__none__" : null]);
const H8 = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to) VALUES ($1,'bales',$2,'株式会社 フォローh8','03-3333-0104' || '8',$3) RETURNING id`, [L1, `${LK}|h8`, NAITO])).rows[0].id;
const hk = async (k) => (await q(`SELECT list_id, assigned_to, next_at FROM mc_call_leads WHERE src_key=$1 AND dup_of IS NULL`, [`${LK}|${k}`])).rows;
await t("引き継ぎ：管理者でないと使えない", async () => {
  await assert.rejects(() => call(MORI, "POST", "/api/mccall/bales-handover"), /403/);
});
await t("引き継ぎの下見：対象は h1・h2・h4・h5・h7・h8、森さん3・内藤さん1、福井さんと所有者なしは渡さない。中身は変えない", async () => {
  const j = await call(A, "POST", "/api/mccall/bales-handover");
  assert.equal(j.run, false); assert.equal(j.target, 6, JSON.stringify(j).slice(0, 400));
  const per = Object.fromEntries(j.per.map((x) => [x.email, x.n]));
  assert.equal(per[MORI], 3); assert.equal(per[NAITO], 1);
  assert.equal(j.skip.noOwner, 1); assert.deepEqual(j.skip.notIntern.map((x) => x.owner), ["福井 聖"]);
  assert.equal(j.added, 3); assert.equal(j.moved, 1);
  assert.equal((await hk("h1")).length, 0, "下見なのに入っている");
  assert.equal((await hk("h8"))[0].list_id, L1, "下見なのに動いている");
});
await t("引き継ぎ：入れると、本人の担当・Bales の予定の日時（無い・過ぎていれば今）で今日かけるリストに入る", async () => {
  const j = await call(A, "POST", "/api/mccall/bales-handover?run=1");
  assert.equal(j.added, 3, JSON.stringify(j).slice(0, 400)); assert.equal(j.moved, 1);
  const [h1] = await hk("h1"), [h2] = await hk("h2"), [h7] = await hk("h7"), [h8] = await hk("h8");
  assert.equal(h1.assigned_to, MORI); assert.equal(h1.list_id, TID); assert.equal(new Date(h1.next_at).toISOString(), FUT);
  assert.equal(h2.assigned_to, NAITO); assert.ok(Date.now() - new Date(h2.next_at).getTime() < 120e3);
  assert.equal(h7.assigned_to, MORI, "kinbot で未割り振りにしてあっても Bales の所有者に渡す"); assert.ok(new Date(h7.next_at).getTime() <= Date.now());
  assert.equal(h8.assigned_to, MORI); assert.equal(h8.list_id, TID);
  for (const k of ["h3", "h4", "h5", "h6"]) assert.equal((await hk(k)).length, 0, `${k} が入っている`);
});
await t("引き継ぎ：森さんの「かける」に時刻が来た h7・h8 が出る（先の予定の h1 はまだ出ない）。内藤さんには h2", async () => {
  await q(`UPDATE mc_call_leads SET research='{"status":"ok"}', research_at=now() WHERE src_key LIKE $1`, [`${LK}|h%`]);
  const m = await keysOf((await call(MORI, "GET", "/api/mccall/queue")).items.map((x) => x.id));
  assert.ok(m.includes("h7") && m.includes("h8"), JSON.stringify(m)); assert.ok(!m.includes("h1") && !m.includes("h2"), JSON.stringify(m));
  const nn = await keysOf((await call(NAITO, "GET", "/api/mccall/queue")).items.map((x) => x.id));
  assert.ok(nn.includes("h2"), JSON.stringify(nn)); assert.ok(!nn.includes("h8"), "内藤さんに森さんの分が出ている");
});
await t("引き継ぎ：もう一度入れても増えない（全部「移す」になる）", async () => {
  const j = await call(A, "POST", "/api/mccall/bales-handover?run=1");
  assert.equal(j.added, 0); assert.equal(j.moved, 4);
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key LIKE $1`, [`${LK}|h%`])).rows[0].count, 4);
  assert.equal(new Date((await hk("h1"))[0].next_at).toISOString(), FUT, "予定の日時が変わった");
});

// ---------- かけるリストに会社を追加（2026-11-25 福井さん「個人が持っているリストに特定の企業・リードを追加」）・アポ確率の並び（2026-11-27） ----------
const CK = "csv:試験";
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,'CSV試験','csv','done',$2,now())`, [CK, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }])]);
const crun = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [CK])).rows[0].run_at;
// 取り込んだばかりの CSV はホット度の判定が無い（コールド扱い）。c4 はアポ獲得なので入らない。m1 と同じ印の行も置く（別のリストの行として扱えるか）
for (const [k, extra] of [["c1", {}], ["c2", {}], ["c3", {}], ["c4", { callResult: "担当者接触：アポ獲得" }], ["m1", {}]])
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3,$4)`,
    [CK, k, JSON.stringify({ companyName: `株式会社 CSV${k}`, companyTel1: `03-4444-0${k.charCodeAt(0)}${k.slice(1)}`, ...extra }), crun]);
const ckOf = async (ids) => (await q(`SELECT src_key FROM mc_call_leads WHERE id = ANY($1) ORDER BY src_key`, [ids])).rows.map((r) => r.src_key);
await t("かけるリストに追加：会社か人を選ばないとはじく", async () => {
  await assert.rejects(call(A, "POST", "/api/mochica/bales/handoff", { member: "森 康晴", items: [] }), /400/);
});
await t("かけるリストに追加：選んだ会社だけ森さんの担当になり、一覧に出る。今日のリストができていれば今日の分にも足す（アポ獲得は足さない）", async () => {
  await todayOf("森 康晴", true);
  const j = await call(A, "POST", "/api/mochica/bales/handoff", { member: "森 康晴", email: MORI, items: ["c1", "c3", "c4", "m1"].map((k) => ({ l: CK, k })) });
  assert.equal(j.n, 4); assert.equal(j.today, 3, JSON.stringify(j));
  assert.equal((await q(`SELECT assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key='c2'`, [CK])).rows[0].assign_name, null, "選ばなかった会社まで追加された");
  const l = await call(A, "GET", `/api/mochica/bales/handoff?member=${encodeURIComponent("森 康晴")}`);
  assert.equal(l.items.length, 1); assert.equal(l.items[0].n, 4); assert.equal(l.items[0].active, 3);
  const td = await todayOf("森 康晴"); assert.equal(td.ext.length, 3, JSON.stringify(td));
});
await t("かけるリストに追加：作り直しても、追加したコールドの会社が今日かけるリストに入る（アポ獲得・追加していない会社は入らない）。表にも出る", async () => {
  const j = await todayOf("森 康晴", true);
  assert.equal(j.ext_n, 3, JSON.stringify(j)); assert.equal(j.ext.length, 3); assert.ok(!j.ext.some(([, k]) => k === "c2"), "追加していない会社が入った");
  assert.ok(j.ext.every(([l]) => l === CK)); assert.ok(!j.ext.some(([, k]) => k === "c4"), "アポ獲得が入った");
  assert.equal(await rowsOf("森 康晴"), j.n, "表の件数が今日かけるリストの件数と合わない");
});
await t("かけるリストに追加：森さんの MOCHICALL の「かける」に追加した会社が出る（CSV の m1 は主のリストの m1 と別の会社として入る）", async () => {
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const all = await ckOf(j.items.map((x) => x.id));
  assert.ok(!all.includes(`${CK}|c2`), "追加していない会社が出た");
  for (const k of ["c1", "c3", "m1"]) assert.ok(all.includes(`${CK}|${k}`), `${k} が出ない：${JSON.stringify(all)}`);
  assert.ok(all.includes(`${LK}|m2`), "主のリストの会社が消えた");
});
await t("かけるリストに追加：内藤さんには森さんに追加した会社は入らない", async () => {
  const j = await todayOf("内藤 賴郁亜", true);
  assert.equal(j.ext_n || 0, 0, JSON.stringify(j));
});
await t("かけるリストに追加：森さんのかけるリストの件数と表に、ほかのリストから追加した会社も出る（内藤さんには出ない）", async () => {
  const stOf = (nm) => call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/stages?col=operatorName&val=${encodeURIComponent(nm)}`);
  const mori = await stOf("森 康晴"), naito = await stOf("内藤 賴郁亜");
  assert.equal(mori.added, 4, JSON.stringify(mori)); assert.ok(!naito.added, JSON.stringify(naito));
  const rows = (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent("森 康晴")}&stg=call&limit=500`));
  const ext = rows.rows.filter((d) => d.__l === CK).map((d) => d.__k).sort();
  assert.deepEqual(ext, ["c1", "c3", "c4", "m1"], JSON.stringify(ext));
  assert.equal(rows.total, mori.call, "表の件数がかけるリストのカードの件数と合わない");
  const nr = (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent("内藤 賴郁亜")}&stg=call&limit=500`)).rows;
  assert.ok(!nr.some((d) => d.__l === CK), "内藤さんの表に森さんの追加した会社が出た");
});
await t("アポ確率：確率の高い会社が、表のアポ確率順で先頭・「かける」でも掛け直しの次に出る。前に付けた優先度（高）は効かない", async () => {
  // 夜の学び直しの代わりに、確率を直接入れる（c3 を高く、u1 を低く。u1 には前の優先度「高」を残しておく）
  await q(`UPDATE mochica_bales_rows SET apo_p = CASE row_key WHEN 'c3' THEN 0.3 WHEN 'u1' THEN 0.001 ELSE 0.02 END, prio = CASE row_key WHEN 'u1' THEN 3 ELSE NULL END WHERE list_key = ANY($1)`, [[CK, LK]]);
  await q(`UPDATE mc_call_leads SET apo_p = CASE src_key WHEN $1 THEN 0.3 WHEN $2 THEN 0.001 ELSE 0.02 END, prio = CASE src_key WHEN $2 THEN 3 ELSE NULL END WHERE src = 'bales'`, [`${CK}|c3`, `${LK}|u1`]);
  const rows = (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent("森 康晴")}&stg=today&sort=apo&limit=50`)).rows;
  assert.equal(rows[0].__k, "c3"); assert.equal(rows[0].__l, CK); assert.equal(rows[0].__apo, 0.3, JSON.stringify(rows[0]));
  assert.equal(rows[rows.length - 1].__k, "u1", `確率の低い会社が最後にない（前の優先度が効いている）：${JSON.stringify(rows.map((d) => [d.__l, d.__k, d.__apo]))}`);
  assert.ok(!("__pr" in rows[0]), "表に優先度がまだ出ている");
  const td = await todayOf("森 康晴", true); assert.ok(!td.prio_hi, JSON.stringify(td));
  const j = await call(MORI, "GET", "/api/mccall/queue");
  const fresh = j.items.filter((x) => !x.next_at), keys = await Promise.all(fresh.map(async (x) => (await ckOf([x.id]))[0]));
  assert.equal(keys[0], `${CK}|c3`, `確率の高い会社が先に出ない：${JSON.stringify(keys)}`);
  if (keys.includes(`${LK}|u1`)) assert.equal(keys[keys.length - 1], `${LK}|u1`, `確率の低い会社が後ろに回らない（前の優先度が効いている）：${JSON.stringify(keys)}`);
  assert.equal(fresh[0].apo_p, 0.3);
});
await t("アポ確率：優先度を付ける API はもう無い（付けた値は DB に残る）", async () => {
  await assert.rejects(call(A, "POST", "/api/mochica/bales/prio", { items: [{ l: CK, k: "c3" }], prio: 3 }), /404/);
  assert.equal((await q(`SELECT prio FROM mochica_bales_rows WHERE list_key=$1 AND row_key='u1'`, [LK])).rows[0].prio, 3, "前に付けた値が消えた");
});
await t("かけるリストから外す：選んだ会社だけ外せる・残りもまとめて外せる。担当が外れ、今日かけるリストからも消える", async () => {
  await assert.rejects(call(A, "POST", "/api/mochica/bales/handoff/remove", { items: [] }), /400/);
  const one = await call(A, "POST", "/api/mochica/bales/handoff/remove", { items: [{ l: CK, k: "c1" }] });
  assert.equal(one.n, 1);
  assert.equal((await q(`SELECT assign_name FROM mochica_bales_rows WHERE list_key=$1 AND row_key='c1'`, [CK])).rows[0].assign_name, null);
  const j = await call(A, "POST", "/api/mochica/bales/handoff/remove", { member: "森 康晴", listKey: CK });
  assert.equal(j.n, 3);
  const td = await todayOf("森 康晴", true); assert.equal(td.ext_n || 0, 0, JSON.stringify(td));
  assert.equal((await call(A, "GET", `/api/mochica/bales/handoff?member=${encodeURIComponent("森 康晴")}`)).items.length, 0);
});

// ---------- 追いかけリスト（2026-11-27 福井さん「追いかけ設定・BALES の次回アクションがあるものを MOCHICALL で追いかけ、個人の画面に追いかけリストを」） ----------
{
  const day = 86400e3, iso = (ms) => new Date(Date.now() + ms).toISOString();
  const na = (at, done = "false") => ({ "nextActions.0.id": "9", "nextActions.0.isDone": done, "nextActions.0.reservedAt": at });
  const ZROWS = [
    ["z1", "森 康晴", na(iso(-day))],            // 昨日の予定（終わっていない）→ 追いかけ・今日の100件に必ず入る
    ["z2", "森 康晴", na(iso(5 * day))],         // 先の予定 → 追いかけ（今日の pin にはしない）
    ["z4", "森 康晴", na(iso(-day), "true")],    // 終わった予定 → 入らない
    ["z5", "森 康晴", na(iso(-200 * day))],      // 90日より前に過ぎた予定 → 入らない
    ["z6", "森 康晴", na(iso(-day))],            // 予定日のあとに MOCHICALL でかけた → 入らない
    ["z7", "森 康晴", {}],                       // BALES の予定なし・MOCHICALL で掛け直しの約束 → 追いかけ
    ["z8", "内藤 賴郁亜", na(iso(-day))],        // ほかの人のもの → 森さんには入らない
  ];
  for (const [k, owner, extra] of ZROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,$2,$3,$4,2)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 追いかけ${k}`, companyTel1: `03-5555-0${k.charCodeAt(0)}${k.slice(1)}`, operatorName: owner, ...extra }), run]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, last_at) VALUES ($1,'bales',$2,'株式会社 追いかけz6','03-5555-01226',now())`, [L1, `${LK}|z6`]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to, next_at, next_why) VALUES ($1,'bales',$2,'株式会社 追いかけz7','03-5555-01227',$3,$4,'記録した人が決めた時刻')`, [L1, `${LK}|z7`, MORI, iso(2 * day)]);
  const fuRows = async (nm) => (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent(nm)}&stg=followup&limit=500`));
  await t("追いかけリスト：BALES の終わっていない予定（90日以内）と MOCHICALL の掛け直しの約束だけが入る。カードの件数と表の件数がそろう", async () => {
    const r = await fuRows("森 康晴"); const ks = r.rows.map((d) => d.__k || d.row_key).filter((k) => /^z/.test(k)).sort();
    assert.deepEqual(ks, ["z1", "z2", "z7"], JSON.stringify(ks));
    const st = await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/stages?col=operatorName&val=${encodeURIComponent("森 康晴")}`);
    assert.equal(st.followup, r.total, `カード ${st.followup} と表 ${r.total} がずれている`);
    const nk = (await fuRows("内藤 賴郁亜")).rows.map((d) => d.__k || d.row_key);
    assert.ok(nk.includes("z8") && !nk.includes("z1"), JSON.stringify(nk));
  });
  await t("追いかけ：予定日が来た BALES の追いかけ（z1）は今日かけるリストに必ず入り、予定日時が付く。先の予定・終わった予定は付かない", async () => {
    const td = await todayOf("森 康晴", true);
    const tk = (await call(A, "GET", `/api/mochica/bales/lists/${encodeURIComponent(LK)}/rows?col=operatorName&val=${encodeURIComponent("森 康晴")}&stg=today&limit=500`)).rows.map((d) => d.__k || d.row_key);
    assert.ok(tk.includes("z1"), JSON.stringify(tk));
    assert.ok(td.fu_n >= 1, JSON.stringify(td).slice(0, 300));
    assert.ok(td.fu_at && td.fu_at.z1, JSON.stringify(td.fu_at));
    for (const k of ["z2", "z4", "z5", "z6"]) assert.ok(!(k in (td.fu_at || {})), `${k} に予定日時が付いた`);
  });
}

// ---------- 個人のリスト（手持ち）の上限 300件（2026-11-30 福井さん「個人のリストの上限を300」） ----------
await t("手持ちの上限：手で追加しても300件を超える分は足さない（見込みアポの高い順に空きの分だけ）。いっぱいなら1件も足さない。すでに本人の担当の会社は空きを使わない", async () => {
  const HK = "csv:上限試験";
  await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,'上限試験','csv','done',$2,now())`, [HK, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }])]);
  const hrun = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [HK])).rows[0].run_at;
  const ks = Array.from({ length: 330 }, (_, i) => `h${i}`);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, apo_p) SELECT $1, k, jsonb_build_object('companyName', '株式会社 上限' || k, 'companyTel1', '06-5555-' || lpad(i::text, 4, '0')), $2, (1000 - i) / 10000.0
    FROM unnest($3::text[]) WITH ORDINALITY AS u(k, i)`, [HK, hrun, ks]);
  const NM = "内藤 賴郁亜";
  const j = await call(A, "POST", "/api/mochica/bales/handoff", { member: NM, email: NAITO, items: ks.slice(0, 320).map((k) => ({ l: HK, k })) });
  assert.equal(j.cap, 300); assert.ok(j.hold != null && j.hold < 300, JSON.stringify(j));
  assert.equal(j.n, 300 - j.hold, JSON.stringify(j)); assert.equal(j.over, 320 - j.n, JSON.stringify(j));
  // 足したのは見込みアポの高い（番号の小さい）ほうから
  const got = (await q(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND assign_name=$2`, [HK, NM])).rows.map((r) => Number(r.row_key.slice(1))).sort((a, b) => a - b);
  assert.equal(got.length, j.n); assert.equal(got[got.length - 1], j.n - 1, "見込みアポの高い順になっていない");
  const pk = await (await import(pathToFileURL(path.join(ROOT, "server/db.js")).href)).mcHoldPeek(LK, "operatorName", NM);
  assert.equal(Number(pk.hold), 300, JSON.stringify(pk).slice(0, 200));
  // いっぱい：新しい会社は1件も足さない
  const j2 = await call(A, "POST", "/api/mochica/bales/handoff", { member: NM, email: NAITO, items: ks.slice(320).map((k) => ({ l: HK, k })) });
  assert.equal(j2.n, 0); assert.equal(j2.over, 10, JSON.stringify(j2));
  assert.equal((await q(`SELECT count(*)::int AS n FROM mochica_bales_rows WHERE list_key=$1 AND row_key = ANY($2) AND assign_name IS NOT NULL`, [HK, ks.slice(320)])).rows[0].n, 0, "上限を超えて担当が付いた");
  // すでに本人の担当の会社は数に入らないので、いっぱいでも追加できる（はじかない）
  const j3 = await call(A, "POST", "/api/mochica/bales/handoff", { member: NM, email: NAITO, items: [{ l: HK, k: "h0" }] });
  assert.equal(j3.n, 1); assert.equal(j3.over, 0, JSON.stringify(j3));
});

// ---------- BALES のナーチャリングを全件 SHOBO のリストへ（2026-11-30 福井さん「全件移行。300件を超えても所有者のまま」） ----------
await t("全件移行：MOCHICALL を使っていない所有者（重永さん）にも担当で渡し、所有者が kinbot に居ない・未割り振りの分も担当を変えずにトークのあるリストへ移す。対象外は入れない", async () => {
  const NV = [
    ["nv1", "森 康晴", { lastLeadStageName: "03：コネクト情報獲得" }],                                 // 使っている人 → 本人の担当
    ["nv2", "重永 浩汰", { lastLeadStageName: "04：ジャッジ" }],                                       // まだ使っていない人 → 本人の担当
    ["nv3", "", { lastLeadStageName: "01：新規", callResult: "担当者接触：営業フォロー" }],             // 未割り振り・営業フォローだけ → 担当なしで引き継ぎのリストへ
    ["nv4", "福井 聖", { lastLeadStageName: "01：新規", "nextActions.0.id": "9", "nextActions.0.isDone": "false", "nextActions.0.reservedAt": new Date(Date.now() + 3 * 86400e3).toISOString() }],   // kinbot に居ない所有者・次回アクションだけ（保管のリストにある）
    ["nv5", "森 康晴", { lastLeadStageName: "01：新規", callResult: "担当者接触：お断り" }],           // ナーチャリングでない → 入れない
  ];
  for (const [k, owner, extra] of NV) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,$2,$3,$4,2)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 全件${k}`, companyTel1: `03-7777-00${k.slice(2)}`, operatorName: owner, ...extra }), run]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,'株式会社 全件nv4','03-7777-004')`, [STOCK, `${LK}|nv4`]);
  const dry = await call(A, "GET", "/api/mccall/nurture-handover");
  assert.ok(dry.plan && dry.plan.add >= 3, JSON.stringify(dry).slice(0, 500));
  assert.equal((await hk("nv1")).length, 0, "下見なのに入っている");
  const j = await call(A, "POST", "/api/mccall/nurture-handover");
  assert.ok(!j.error && j.list, JSON.stringify(j).slice(0, 500));
  const HID = j.list, SHIGE = INTERNS[2].email;
  const [a1] = await hk("nv1"), [a2] = await hk("nv2"), [a3] = await hk("nv3"), [a4] = await hk("nv4");
  assert.equal(a1.assigned_to, MORI); assert.equal(a1.list_id, HID);
  assert.equal(a2 && a2.assigned_to, SHIGE, "まだ使っていない所有者に渡っていない");
  assert.ok(a3, "未割り振りの分が入っていない"); assert.equal(a3.assigned_to, null); assert.equal(a3.list_id, HID);
  assert.equal(a4.list_id, HID, "保管のリストから移っていない"); assert.equal(a4.assigned_to, null, "kinbot に居ない所有者の分に担当が付いた");
  assert.ok(new Date(a4.next_at).getTime() > Date.now(), "BALES の次回アクションが写っていない");
  assert.equal((await hk("nv5")).length, 0, "ナーチャリングでない会社が入っている");
  const j2 = await call(A, "POST", "/api/mccall/nurture-handover");
  assert.equal(j2.added, 0, "2回目で増えた"); assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE src_key LIKE $1`, [`${LK}|nv%`])).rows[0].count, 4);
  const m = await call(A, "GET", "/api/mccall/nurture-map");
  const row = (o, d) => m.rows.find((r) => r.startsWith(`${o}|${d}|`));
  assert.ok(row("森 康晴", "森 康晴"), JSON.stringify(m.rows));
  assert.ok(row("重永 浩汰", "重永　浩汰"), JSON.stringify(m.rows));
  assert.ok(row("未割り振り", "担当なし（SHOBO のリスト）"), JSON.stringify(m.rows));
  assert.ok(row("福井 聖", "担当なし（SHOBO のリスト）"), JSON.stringify(m.rows));
  await assert.rejects(() => call(MORI, "GET", "/api/mccall/nurture-map"), /403/);
});

// ---------- 個人の保有リストは300件まで（2026-11-30 福井さん「個人の保有リスト300までに抑える」） ----------
await t("保有300件：いっぱいの人には優先の高い順に空きの分だけ渡し、残りは担当なしで待たせる。超えた人は引き継いだ分から優先の低い順に外す（本人の約束は外さない）", async () => {
  const YM = OUTSIDER.email, HOLD = async () => +(await q(`SELECT count(*) FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE lower(c.assigned_to)=$1 AND NOT c.done AND NOT l.closed`, [YM])).rows[0].count;
  await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome) VALUES (NULL,$1,$2,'none','no_answer')`, [L1, YM]);   // MOCHICALL を使っている人にする
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, assigned_to) SELECT $1, 'csv', '上限' || i, '株式会社 保有' || i, '06-6666-' || lpad(i::text, 4, '0'), $2 FROM generate_series(1, 299) i`, [L1, YM]);
  const FUT2 = new Date(Date.now() + 4 * 86400e3).toISOString();
  const CP = [["cp1", { lastLeadStageName: "03：コネクト情報獲得" }], ["cp2", { lastLeadStageName: "04：ジャッジ" }], ["cp3", { lastLeadStageName: "01：新規", callResult: "担当者接触：営業フォロー" }],
    ["cp4", { lastLeadStageName: "04：ジャッジ", "nextActions.0.id": "7", "nextActions.0.isDone": "false", "nextActions.0.reservedAt": FUT2 }]];
  for (const [k, extra] of CP) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,$2,$3,$4,2)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 上限${k}`, companyTel1: `03-8888-00${k.slice(2)}`, operatorName: "山本 次郎", ...extra }), run]);
  assert.equal(await HOLD(), 299);
  const j = await call(A, "POST", "/api/mccall/nurture-handover");
  assert.ok(!j.error, JSON.stringify(j).slice(0, 300));
  const own = async (k) => ((await hk(k))[0] || {}).assigned_to || null;
  assert.equal(await HOLD(), 300, "上限を超えて渡した／空きを使っていない");
  assert.equal(await own("cp1"), YM, "優先の高いコネクトが渡っていない");
  for (const k of ["cp2", "cp3", "cp4"]) { const [x] = await hk(k); assert.ok(x, `${k} が入っていない`); assert.equal(x.assigned_to, null, `${k} に担当が付いた`); }
  // 超えた状態を作る（管理者が手で渡した など）→ 次の回で、引き継いだ分から優先の低い順に外す。本人の約束（先の予定）の cp4 は外さない
  await q(`UPDATE mc_call_leads SET assigned_to=$1 WHERE src_key = ANY($2)`, [YM, ["cp2", "cp3", "cp4"].map((k) => `${LK}|${k}`)]);
  assert.equal(await HOLD(), 303);
  const j2 = await call(A, "POST", "/api/mccall/nurture-handover");
  const tr = (j2.trimmed || []).find((x) => x.hold === 303);
  assert.ok(tr && tr.trimmed === 3 && tr.left === 300, JSON.stringify(j2.trimmed));
  assert.equal(await HOLD(), 300);
  assert.equal(await own("cp4"), YM, "本人の約束が外れた");
  for (const k of ["cp1", "cp2", "cp3"]) assert.equal(await own(k), null, `${k} が外れていない`);
  // もう一度動かしても、いっぱいなので渡さない（行ったり来たりしない）
  await call(A, "POST", "/api/mccall/nurture-handover");
  assert.equal(await HOLD(), 300);
  const dry = await call(A, "GET", "/api/mccall/nurture-handover");
  assert.ok(Array.isArray(dry.over) && !dry.over.some((x) => x.hold > 300 && x.name === OUTSIDER.name), JSON.stringify(dry.over));
});

// ---------- 担当は総数で300件まで（2026-11-30 福井さん「移行データの制限ではなく、総数で300」） ----------
await t("総数300件：BALES の所有者のままの会社も数え、超えた分だけ担当を外して未割り振りへ（お断りなどかけられない会社から先に・アポを取った会社は外さない）。戻せる・止められる", async () => {
  const NM = "総数 三郎";
  const rows = Array.from({ length: 340 }, (_, i) => [`tt${i}`, i < 5 ? { callResult: "アポ獲得" } : i < 15 ? { callResult: "受付ブロック：お断り" } : {}]);
  for (const [k, extra] of rows) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,$2,$3,$4,1)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 総数${k}`, companyTel1: `03-7777-${k.slice(2).padStart(4, "0")}`, operatorName: NM, lastLeadStageName: "01：新規", ...extra }), run]);
  const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
  const card = async () => ((await db.mcBalesValues(LK, "operatorName", { stg: "active" })).find((v) => v.v === NM) || { n: 0 }).n;
  assert.equal(await card(), 340);
  const dry = await call(A, "GET", "/api/mccall/hold-cap");
  assert.equal((dry.people.find((x) => x.name === NM) || {}).total, 340, JSON.stringify(dry).slice(0, 300));
  assert.equal(await card(), 340, "下見で担当が変わった");
  const r = await call(A, "POST", "/api/mccall/hold-cap");
  assert.equal((r.people.find((x) => x.name === NM) || {}).released, 40, JSON.stringify(r).slice(0, 400));
  assert.equal(await card(), 300, "メンバー別のカードが300件になっていない");
  const st = async (ks) => (await q(`SELECT row_key, assign_name, assign_prev->>'why' AS why FROM mochica_bales_rows WHERE list_key=$1 AND row_key = ANY($2)`, [LK, ks])).rows;
  for (const x of await st(rows.slice(5, 15).map((y) => y[0]))) assert.ok(x.assign_name === "__none__" && x.why === "cap", `お断りの ${x.row_key} が先に外れていない`);
  for (const x of await st(rows.slice(0, 5).map((y) => y[0]))) assert.equal(x.assign_name, null, `アポの ${x.row_key} が外れた`);
  // 全員が300件以下になっている
  const after = await call(A, "GET", "/api/mccall/hold-cap");
  assert.ok(after.people.every((x) => x.total <= 300), JSON.stringify(after.people));
  // 今日の分を作っても300件を超えない（補充で足さない）
  await db.mcBalesToday(LK, { col: "operatorName", val: NM, rebuild: true });
  assert.equal(await card(), 300, "今日の分を作ったら300件を超えた");
  // 戻す：元の担当（BALES の所有者）に戻り、止まる（次にそろえても外さない）
  const u = await call(A, "POST", "/api/mccall/hold-cap", { undo: true });
  assert.ok(u.n >= 40, JSON.stringify(u)); assert.equal(await card(), 340);
  const s2 = await call(A, "POST", "/api/mccall/hold-cap");
  assert.ok(s2.skipped, JSON.stringify(s2).slice(0, 200)); assert.equal(await card(), 340);
  await db.mcBalesToday(LK, { col: "operatorName", val: NM, rebuild: true });
  assert.equal(await card(), 340, "止めているのに今日の分を作ったら外れた");
  // 再開すると、またそろう
  await call(A, "POST", "/api/mccall/hold-cap", { resume: true });
  assert.equal(await card(), 300);
});

// ---------- その人の担当を全部外してメンバー別からも外す（2026-12-01 福井さん「山田のリストをすべて空にしてメンバーリスト削除して」） ----------
await t("担当を全部外す：下見は変えず、実行でアポも含めて未割り振りへ・メンバー別から外れ、今日の分を作っても補充しない。戻せる", async () => {
  const NM = "空 四郎", KEEP = "残 五郎";
  //   18件は残りの架け先、cl18 はリサイクル・cl19 はアーカイブ（カードは全部のステージで出すので、これも外さないとカードが残る）
  const rows = Array.from({ length: 20 }, (_, i) => [`cl${i}`, { ...(i < 2 ? { callResult: "アポ獲得" } : {}), lastLeadStageName: i === 18 ? "リサイクル" : i === 19 ? "アーカイブ" : "01：新規" }]);
  for (const [k, extra] of rows) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,$2,$3,$4,1)`,
    [LK, k, JSON.stringify({ companyName: `株式会社 空${k}`, companyTel1: `03-6666-${k.slice(2).padStart(4, "0")}`, operatorName: NM, ...extra }), run]);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,'clk',$2,$3,1)`,
    [LK, JSON.stringify({ companyName: "株式会社 残", companyTel1: "03-6666-9999", operatorName: KEEP, lastLeadStageName: "01：新規" }), run]);
  await call(A, "PUT", "/api/mochica/bales/members", { members: [KEEP, NM] });
  const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
  const card = async (nm) => ((await db.mcBalesValues(LK, "operatorName", { stg: "active" })).find((v) => v.v === nm) || { n: 0 }).n;
  const all = async (nm) => ((await db.mcBalesValues(LK, "operatorName")).find((v) => v.v === nm) || { n: 0 }).n;
  const base = await card(NM); assert.ok(base >= 17, `前の件数 ${base}`);
  const base0 = await all(NM); assert.ok(base0 >= base + 2, `全部の件数 ${base0}`);
  await assert.rejects(() => call(MORI, "GET", `/api/mccall/member-clear?name=${encodeURIComponent(NM)}`), /403/);
  const dry = await call(A, "GET", `/api/mccall/member-clear?name=${encodeURIComponent(NM)}`);
  assert.equal(dry.total, base0, JSON.stringify(dry)); assert.equal(dry.active, base); assert.ok(dry.inMembers);
  assert.equal(await card(NM), base, "下見で変わった");
  const r = await call(A, "POST", "/api/mccall/member-clear", { name: NM });
  assert.equal(r.released, base0, JSON.stringify(r)); assert.equal(r.left, 0);
  assert.equal(await card(NM), 0, "空になっていない");
  assert.equal(await all(NM), 0, "リサイクル・アーカイブの分が残ってカードが消えない");
  assert.equal(await card(KEEP), 1, "ほかの人の担当が変わった");
  assert.deepEqual((await call(A, "GET", "/api/mochica/bales/members")).members, [KEEP]);
  // 今日の分を作っても補充されない
  await db.mcBalesToday(LK, { col: "operatorName", val: NM, rebuild: true });
  assert.equal(await card(NM), 0, "今日の分を作ったら補充された");
  // 戻す：元の担当に戻り、補充の止めが解ける
  const u = await call(A, "POST", "/api/mccall/member-clear", { name: NM, undo: true });
  assert.equal(u.n, base0, JSON.stringify(u));
  assert.equal(await card(NM), base, "戻っていない"); assert.equal(await all(NM), base0);
});

// ---------- CSV の次回アクションを追いかけへ（2026-11-30 福井さん「趙さんの BALES の次回アクションリストを趙の追いかけリストにすべて追加」） ----------
await t("CSV の次回アクション：未完了のいちばん早い日時／全部完了なら最後の予定／90日より前は今。下見は変えず、実行で追いかけになり、2回目も増えない", async () => {
  const CHO = INTERNS[1].email, CF = "csv:追いかけ試験";
  const jstStr = (ms) => { const d = new Date(ms + 9 * 3600e3); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
  const day = 86400e3, base0 = Math.floor(Date.now() / 60000) * 60000, FUT = base0 + 3 * day, PAST = base0 - 10 * day, OLD = base0 - 200 * day;
  await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at) VALUES ($1,'次回アクションCSV','csv','done',$2,now() - interval '1 day')`, [CF, JSON.stringify([{ key: "companyName" }])]);
  // 主のリストに同じ会社（BALES の ID で照らす）があり、MOCHICALL では保管のリストにいる
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) VALUES ($1,'cf1',$2,$3,2)`, [LK, JSON.stringify({ companyName: "株式会社 CSV追い1", companyTel1: "03-7777-0001", operatorName: "趙", callTargetId: "B1" }), run]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,'株式会社 CSV追い1','03-7777-0001')`, [STOCK, `${LK}|cf1`]);
  const RW = [
    ["r1", { "システム管理情報：ID": "B1", companyName: "株式会社 CSV追い1", companyTel1: "03-7777-0001", "次のアクション1：予定日時": jstStr(FUT), "次のアクション1：アクション名": "コール", "次のアクション2：予定日時": jstStr(PAST), "次のアクション2：完了日時": jstStr(PAST) }],
    ["r2", { "システム管理情報：ID": "B2", companyName: "株式会社 CSV追い2", companyTel1: "03-7777-0002", "次のアクション1：予定日時": jstStr(PAST), "次のアクション1：完了日時": jstStr(PAST), "次のアクション2：予定日時": jstStr(PAST - day), "次のアクション2：完了日時": jstStr(PAST - day) }],
    ["r3", { "システム管理情報：ID": "B3", companyName: "株式会社 CSV追い3", companyTel1: "03-7777-0003" }],
    ["r4", { "システム管理情報：ID": "B4", companyName: "株式会社 CSV追い4", companyTel1: "03-7777-0004", "次のアクション1：予定日時": jstStr(OLD) }],
  ];
  const crun = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [CF])).rows[0].run_at;
  for (const [k, d] of RW) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3,$4)`, [CF, k, JSON.stringify({ "リード関連情報：リード所有者": "趙", ...d }), crun]);
  const url = `/api/mccall/csv-followup?list=${encodeURIComponent(CF)}&to=${encodeURIComponent(CHO)}`;
  await assert.rejects(() => call(MORI, "GET", url), /403/);
  const lead = async (co) => (await q(`SELECT c.assigned_to, c.next_at, c.next_why, l.stock FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE c.company=$1 AND c.dup_of IS NULL`, [co])).rows;
  const dry = await call(A, "GET", url);
  assert.equal(dry.rows, 4); assert.equal(dry.tally.noDate, 1, JSON.stringify(dry.tally)); assert.equal(dry.tally.clamped, 1, JSON.stringify(dry.tally));
  assert.equal((await lead("株式会社 CSV追い1"))[0].assigned_to, null, "下見で変わった");
  assert.equal((await lead("株式会社 CSV追い2")).length, 0, "下見で入った");
  const j = await call(A, "POST", url);
  assert.equal(j.tally.added, 2, JSON.stringify(j.tally));
  const [a1] = await lead("株式会社 CSV追い1");
  assert.equal(a1.assigned_to, CHO); assert.equal(a1.next_why, "記録した人が決めた時刻"); assert.equal(new Date(a1.next_at).getTime(), FUT); assert.equal(a1.stock, false, "保管のリストから移していない");
  const [a2] = await lead("株式会社 CSV追い2");
  assert.equal(new Date(a2.next_at).getTime(), PAST, "全部完了のときは最後の予定"); assert.equal(a2.assigned_to, CHO);
  const [a4] = await lead("株式会社 CSV追い4");
  assert.ok(Math.abs(new Date(a4.next_at).getTime() - Date.now()) < 5 * 60e3, "90日より前が今になっていない");
  assert.equal((await lead("株式会社 CSV追い3")).length, 0, "日時の無い行が入った");
  // 趙さんの追いかけ（MOCHICALL の追いかけの一覧）に出る：期限切れ2件（r2・r4）と1週間以内1件（r1）
  const fu = await call(CHO, "GET", "/api/mccall/followups");
  const cos = fu.items.map((x) => x.company).sort();
  assert.deepEqual(cos.filter((c) => c.startsWith("株式会社 CSV追い")), ["株式会社 CSV追い1", "株式会社 CSV追い2", "株式会社 CSV追い4"], JSON.stringify(cos));
  const j2 = await call(A, "POST", url);
  assert.ok(!j2.tally.added, JSON.stringify(j2.tally));
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE company LIKE '株式会社 CSV追い%'`)).rows[0].count, 3);
});

console.log(`\n${n} ok / ${failed} NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
