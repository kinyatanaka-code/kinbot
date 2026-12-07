// 追いかけ「高」の印・過去商談の事業部・「N回・前回◯日前」の試験（2026-12-07 福井さん）
//
// 何を確かめるか：
//   1. 追いかけの一覧の SQL（server/mccall.js の /api/mccall/followups の中身をそのまま取り出して回す）：
//      自分の担当だけ・期限切れと1週間以内・回数（attempts）と前回（last_at）・「高」の印（fu_high_at）が出る
//   2. 過去商談の事業部（server/mccall.js の bizByWho をそのまま取り出して回す）：
//      MOCHICA だけ→MO・DOC だけ→DOC・両方／名簿に無い／空→札を出さない（推測しない）
//   3. 「N回・前回◯日前」の言い方（public/mccall.js の fuFreq をそのまま取り出して回す）
//   4. 印を付ける・外す・列が自動では消えないこと、API の権限の書き方（担当本人と管理者だけ）が入っていること
//   5. 現場の量（リード3万件・架電履歴5万件・30人が同時に追いかけを開く）で重くない（dev/mcperf.mjs）
//
// なぜサーバーを起動しない試験にしたか：手元の PGlite は通信（socket）でつなぐと、サーバーの表づくりの途中で詰まる。
//   中身を取り出して回すので、サーバーの書き方を変えたら、この試験もいっしょに落ちて気づける
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcfu_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";
import { mcSkippedSql } from "../server/db.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = fs.readFileSync(path.join(HERE, "..", "server", "mccall.js"), "utf8");
const CLIENT = fs.readFileSync(path.join(HERE, "..", "public", "mccall.js"), "utf8");
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
let PGlite;
try { ({ PGlite } = await import(pathToFileURL(createRequire(path.join(pgDir, "package.json")).resolve("@electric-sql/pglite")).href)); }
catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const db = await PGlite.create();
const q = (s, p) => db.query(s, p);

// 中身を取り出す道具（見つからなければ試験が落ちる）
const slice = (src, from, to) => { const i = src.indexOf(from); assert.ok(i >= 0, `${from} が見つかりません`); const j = src.indexOf(to, i); assert.ok(j > i, `${to} が見つかりません`); return src.slice(i, j); };

// ---------- 準備：本番と同じ形の表（使う列だけ）と索引 ----------
await db.exec(`
  CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, product TEXT);
  CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, company TEXT, person TEXT, phone TEXT, next_at TIMESTAMPTZ, next_why TEXT, last_at TIMESTAMPTZ,
    last_outcome TEXT, attempts INT NOT NULL DEFAULT 0, done BOOLEAN NOT NULL DEFAULT false, dup_of INT, assigned_to TEXT, fu_high_at TIMESTAMPTZ, fu_high_by TEXT);
  CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, memo TEXT, product TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE mc_call_skips (id SERIAL PRIMARY KEY, lead_id INT, list_id INT, caller TEXT, created_at TIMESTAMPTZ DEFAULT now());
  CREATE INDEX ix_mc_call_leads_q ON mc_call_leads(list_id, done, next_at);
  CREATE INDEX ix_mc_call_logs_lead ON mc_call_logs(lead_id, created_at DESC);
  CREATE INDEX ix_mc_call_skips_lead ON mc_call_skips(lead_id, caller);`);

// ---------- 1. 追いかけの一覧の SQL ----------
const fuText = slice(SERVER, 'app.get("/api/mccall/followups"', "[u, WHY_HUMAN");
const fuSql = new Function("mcSkippedSql", "return `" + slice(fuText, "SELECT c.id", "`, ").replace(/`, $/, "") + "`;")(mcSkippedSql);
const WHY = "記録した人が決めた時刻", STALE = "14";
const fu = async (u) => (await q(fuSql, [u, WHY, STALE])).rows;
const M = "mori@test.local", N = "naito@test.local";
await q(`INSERT INTO mc_call_lists (id, name, product) VALUES (1, 'リストA', 'mochica')`);
const day = (d) => new Date(Date.now() + d * 86400e3);
const add = async (company, o = {}) => (await q(`INSERT INTO mc_call_leads (list_id, company, assigned_to, next_at, next_why, attempts, last_at, fu_high_at, fu_high_by)
  VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [company, o.to === undefined ? M : o.to, o.next || null, o.why === undefined ? WHY : o.why, o.attempts || 0, o.last || null, o.high || null, o.high ? M : null])).rows[0].id;
const idOver = await add("期限切れ", { next: day(-1), attempts: 3, last: day(-4) });
const idWeekA = await add("1週間以内A", { next: day(2), attempts: 1, last: day(-1) });
const idWeekB = await add("1週間以内B", { next: day(1) });
await add("内藤さんの会社", { to: N, next: day(1) });
await add("2週間先", { next: day(14) });
await add("予定の理由が別", { next: day(1), why: "BALESで予約" });
let rows = await fu(M);
assert.deepEqual(rows.map((r) => r.company), ["期限切れ", "1週間以内B", "1週間以内A"], "自分の担当の追いかけだけ・次回の早い順");
assert.equal(rows[0].attempts, 3); assert.ok(rows[0].last_at); assert.equal(rows[1].attempts, 0); assert.equal(rows[1].last_at, null);
assert.ok(rows.every((r) => !r.fu_high_at), "最初は印なし");
console.log("ok 追いかけの一覧：自分の担当だけ・回数（attempts）と前回（last_at）が出る・最初は印なし");

// 印を付ける・外す（server/mccall.js の fu-high の UPDATE と同じ形）
const upd = (on) => (on ? `UPDATE mc_call_leads SET fu_high_at = now(), fu_high_by = $2 WHERE id=$1` : `UPDATE mc_call_leads SET fu_high_at = NULL, fu_high_by = NULL WHERE id=$1`);
const fuHighSrc = slice(SERVER, 'app.post("/api/mccall/leads/:id/fu-high"', "app.post(\"/api/mccall/leads/:id/clear-next\"");
assert.ok(fuHighSrc.includes(`SET fu_high_at = \${on ? "now()" : "NULL"}, fu_high_by = \${on ? "$2" : "NULL"}`), "印の UPDATE の形が試験と食い違っています");
await q(upd(true), [idWeekA, M]);
rows = await fu(M);
assert.equal(rows.find((r) => r.id === idWeekA).fu_high_at != null, true);
assert.equal((await q(`SELECT fu_high_by FROM mc_call_leads WHERE id=$1`, [idWeekA])).rows[0].fu_high_by, M);
await q(`UPDATE mc_call_leads SET last_at = now(), attempts = attempts + 1 WHERE id=$1`, [idWeekA]);   // かけて記録しても印は自動では消えない
assert.ok((await q(`SELECT fu_high_at FROM mc_call_leads WHERE id=$1`, [idWeekA])).rows[0].fu_high_at, "かけたら印が消えた");
await q(upd(false), [idWeekA]);
assert.equal((await q(`SELECT fu_high_at, fu_high_by FROM mc_call_leads WHERE id=$1`, [idWeekA])).rows[0].fu_high_at, null);
console.log("ok 印を付ける・外す（付けた人が残る・かけても自動では消えない）");

// 権限の書き方（担当本人と管理者だけ・担当が空なら最後にかけた人・ない会社は 404）
for (const w of ["isAdmin(req)", "c.assigned_to", "last_caller", "403", "404", "fu_high_by"]) assert.ok(fuHighSrc.includes(w), `fu-high の中に ${w} がありません`);
assert.match(fuHighSrc, /!isAdmin\(req\) && owner !== u/, "管理者と担当本人以外を断る条件がありません");
// 列は何度起動しても足せる（IF NOT EXISTS）
for (const c of ["fu_high_at TIMESTAMPTZ", "fu_high_by TEXT"]) assert.ok(SERVER.includes(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS ${c}`), `${c} の列追加がありません`);
console.log("ok 権限（担当本人と管理者だけ）・列追加（IF NOT EXISTS）");

// 画面の並び（同じ段の中で「高」を先・安定）は public/mccall.js の drawFollowups と同じ式
const hiFirst = (a, b) => (b.high ? 1 : 0) - (a.high ? 1 : 0);
assert.ok(CLIENT.includes("const hiFirst = (a, b) => (b.high ? 1 : 0) - (a.high ? 1 : 0);"), "画面の並べ替えの式が変わっています");
const week = [{ n: "B", high: false }, { n: "A", high: false }, { n: "C", high: true }, { n: "D", high: true }];
assert.deepEqual(week.sort(hiFirst).map((x) => x.n), ["C", "D", "B", "A"], "高が先・高どうし／ほかどうしは次回の早い順のまま");
console.log("ok 画面の並び：同じ段の中で「高」が先・あとは次回の早い順のまま");

// ---------- 2. 過去商談の事業部 ----------
const bizSrc = slice(SERVER, "async function bizByWho()", "async function tagBiz");
const members = [{ name: "森 康晴", email: "mori@test.local", businesses: ["MOCHICA"] }, { name: "田中 一郎", email: "tanaka@test.local", businesses: ["DOC"] },
  { name: "兼務 花子", email: "both@test.local", businesses: ["MOCHICA", "DOC"] }, { name: "無所属 太郎", email: "none@test.local", businesses: [] }];
const bizByWho = new Function("listMembers", `${bizSrc}; return bizByWho;`)(async () => members);
const of = await bizByWho();
assert.equal(of("森 康晴"), "MO"); assert.equal(of("森康晴"), "MO", "空白の違いは同じ人");
assert.equal(of("田中 一郎"), "DOC"); assert.equal(of("tanaka@test.local"), "DOC", "メールでも引ける");
assert.equal(of("兼務 花子"), "", "両方の人は決めつけない"); assert.equal(of("無所属 太郎"), "", "事業が無い人は決めつけない");
assert.equal(of("名簿にいない人"), ""); assert.equal(of(""), ""); assert.equal(of(undefined), "");
assert.equal(of("0065h00000AbCdE"), "", "所有者が ID のままのときは札を出さない");
const failing = await new Function("listMembers", `${bizSrc}; return bizByWho;`)(async () => { throw new Error("名簿が読めない"); })();
assert.equal(failing("森 康晴"), "", "名簿が読めなくても落ちず、札を出さない");
assert.ok(SERVER.includes("biz: bizOf(o.owner)"), "商談に biz を付けていません");
assert.ok(CLIENT.includes('${o.biz ? `<span class="mcc-biz ${o.biz === "DOC" ? "doc" : "mo"}"'), "左の列に札を出していません");
console.log("ok 過去商談の事業部：MO・DOC・兼務／名簿に無い／ID は空（推測しない）");

// ---------- 3. 「N回・前回◯日前」 ----------
const fuFreq = new Function(`${slice(CLIENT, "  function fuFreq(n, lastAt) {", "  // 追いかけの「高」の印")}; return fuFreq;`)();
const ago = (d, h = 12) => { const x = new Date(); x.setDate(x.getDate() - d); x.setHours(h, 0, 0, 0); return x.toISOString(); };
assert.equal(fuFreq(3, ago(0, 0)), "3回・前回今日");
assert.equal(fuFreq(3, ago(1, 23)), "3回・前回昨日", "昨日の23時は日付の切れ目で「昨日」");
assert.equal(fuFreq(5, ago(12)), "5回・前回12日前");
assert.equal(fuFreq(0, null), "まだかけていない"); assert.equal(fuFreq(undefined, undefined), "まだかけていない");
assert.equal(fuFreq(2, null), "2回"); assert.equal(fuFreq(0, ago(3)), "前回3日前", "回数が伏せられても前回は出す");
assert.equal(fuFreq(2, "でたらめ"), "2回");
console.log("ok 「N回・前回◯日前」の言い方");
// 検索結果：回数と前回の日付を返す
const MT = fs.readFileSync(path.join(HERE, "..", "server", "mctransfer.js"), "utf8");
assert.ok(/c\.hot, c\.attempts, c\.last_at, c\.last_outcome/.test(MT) && MT.includes("lastAt: r.last_at"), "検索が前回の日付を返していません");
assert.ok(/followups[\s\S]{0,2500}attempts: r\.attempts/.test(SERVER), "追いかけが回数を返していません");
console.log("ok 検索・追いかけの API が回数と前回を返す");

// ---------- 4. 現場の量 ----------
await db.exec(`TRUNCATE mc_call_leads, mc_call_logs, mc_call_skips RESTART IDENTITY`);
const users = Array.from({ length: SCALE.users }, (_, i) => `u${i}@test.local`);
await q(`INSERT INTO mc_call_leads (list_id, company, assigned_to, next_at, next_why, attempts, last_at, fu_high_at, fu_high_by)
  SELECT 1, '会社' || i, 'u' || (i % ${users.length}) || '@test.local', CASE WHEN i % 3 = 0 THEN now() + (((i % 20) - 4) || ' days')::interval END, CASE WHEN i % 3 = 0 THEN $1 END,
    i % 9, now() - ((i % 40) || ' days')::interval, CASE WHEN i % 7 = 0 THEN now() END, CASE WHEN i % 7 = 0 THEN 'x' END FROM generate_series(1, ${SCALE.leads}) i`, [WHY]);
await q(`INSERT INTO mc_call_logs (lead_id, caller, memo, created_at) SELECT 1 + (i * 7) % ${SCALE.leads}, 'u' || (i % ${users.length}) || '@test.local', 'メモ' || i, now() - (i || ' minutes')::interval FROM generate_series(1, ${SCALE.history}) i`);
await db.exec(`ANALYZE`);
const got = await perf(`追いかけ一覧の SQL（リード${SCALE.leads}件・履歴${SCALE.history}件）`, () => fu(users[3]), { ms: 300, block: 300 });
assert.ok(got.length > 50 && got.length <= 200, `件数 ${got.length}`);
assert.ok(got.some((r) => r.fu_high_at), "高の印が混ざる");
// PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。止まった時間の上限は広げ、全体の時間で判定する
await perf(`${users.length}人が同時に追いかけを開く`, () => Promise.all(users.map((u) => fu(u))), { ms: 3000, block: 3000, runs: 1 });
await perf("印を付ける・外す", async () => { await q(upd(true), [5, M]); await q(upd(false), [5]); }, { ms: 100, block: 100 });
// 画面の並べ替え（200件）は同期なので、サーバーを止めない側＝ブラウザの中。ここでは件数が増えても一瞬であることだけ確かめる
await perf("画面の並べ替え 200件×1000回", async () => { const a = rowsOf(200, (i) => ({ high: i % 7 === 0 })); for (let k = 0; k < 1000; k++) a.slice().sort(hiFirst); }, { ms: 500, block: 500 });
console.log("ok 現場の量で重くない");
await db.close();
