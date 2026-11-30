// 第4段（2026-12-01 福井さん Item 22）の試験：記録を後から直す（server/mcedit.js）・CSV で項目をまとめて直す（server/mcbulkfix.js）・リストの整理（server/mctidy.js）
//
// 何を確かめるか：
//   A. 決まり（DB なし）：ヒアリングの直し方・前→後の出し方・直したあとのリードの状態／CSV の読み方・見出し・マスの値・今の値・書き方／
//      リストの名前の比べ方・整理の候補・まとめてよい組み合わせ
//   B. 本物のサーバーと手元の DB：
//      記録……15分を過ぎても本人は直せる・ほかの人は直せない・管理者は直せる・取り消した記録は直せない・履歴が残る・
//              かけた日時は変わらない・レポートの一覧に直した中身が出る・リードの状態は最新の記録のときだけ変わる・ヒアリングは今の値がそのままの項目だけ直る
//      CSV……下見は何も書かない・直せない行は理由つき・人が入れた値はチェックなしでは飛ばす・確定は1回・下見のあとに変わった値は飛ばす・
//              取り消しは1回で、そのあと直された値は残す・管理者だけ
//      整理……候補（空・全部終わった・重複）・仕組みが使うリストは守る・担当つきの未完了があるリストは閉じない・
//              まとめても担当は変わらず、前後で件数が合う・元に戻せる・管理者だけ
//      外には1回もつながらない（SF・AI を呼ばない。SF に結びついていない会社で確かめる。SF への反映はデモ環境の偽の SF で確かめた）
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから動かす。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（dev/demo など）> node dev/mcfix4_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8494, PG_PORT = 18494;   // ほかの試験（mcxdata_flow_test は 18394 も使う）と同時に回してもぶつからない番号にする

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
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" }, OTHER = { email: "is2@test.local", name: "試験 べつの人" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0", MC_MEDIA_OFF: "1",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); }
}
const mod = (f) => import(pathToFileURL(path.join(ROOT, "server", f)).href);

// ====================== A. 決まり（DB なし） ======================
const E = await mod("mcedit.js"), B = await mod("mcbulkfix.js"), T = await mod("mctidy.js");
await t("A1 ヒアリングの直し方：送った項目だけ入れ替える・空にした項目は消す・選択肢に無い値は入れない", () => {
  const old = { when: "4月", target: 10, name: "山本", at: "x", by: "y" };
  const h = E.editHearing(old, { when: "6月", target: "", ats: "たぶん" });
  assert.equal(h.when, "6月"); assert.equal("target" in h, false); assert.equal(h.name, "山本"); assert.equal("ats" in h, false);
  assert.equal(E.editHearing({ when: "4月" }, { when: "" }), null, "全部消えたら null");
  assert.deepEqual(E.editHearing({ when: "4月" }, null), { when: "4月" }, "送られてこなければ今のまま");
});
await t("A2 前→後：変わった項目だけ・ヒアリングは項目ごと", () => {
  const g = { reach: "person", outcome: "follow", reason: null, memo: "a", next_at: "2026-12-03T00:00:00.000Z", apo_at: null, hearing: { when: "4月" } };
  const d = E.diffLog(g, { reach: "person", outcome: "reject", reason: "予算が無い", memo: "a", next_at: null, apo_at: null, hearing: { when: "6月" } }, { labelOf: (o) => `<${o}>` });
  assert.deepEqual(d.map((x) => x.k), ["result", "reason", "next_at", "hearing.when"]);
  assert.equal(d[0].old, "<follow>"); assert.equal(d[0].new, "<reject>"); assert.equal(d[2].new, "（なし）");
  assert.equal(E.diffLog(g, { ...g }).length, 0);
});
await t("A3 直したあとのリードの状態：記録のときと同じ決まり（届かなかった回数・終わり・休ませる断り）", () => {
  const AUTO_RETRY = new Set(["no_answer", "busy", "voicemail", "absent", "closed"]), FINAL = new Set(["invalid", "apo", "reject", "ban", "single"]);
  const f = (o) => E.leadAfter({ AUTO_RETRY, FINAL, prev: { miss_streak: 2 }, ...o });
  assert.deepEqual([f({ reach: "gate", outcome: "absent", nextAt: new Date() }).streak, f({ reach: "person", outcome: "follow" }).streak, f({ reach: "gate", outcome: "blocked" }).streak], [3, 0, 2]);
  assert.equal(f({ reach: "person", outcome: "reject", reason: "予算が無い" }).done, true);
  assert.equal(f({ reach: "person", outcome: "reject", reason: "時期が合わない", nextAt: new Date() }).done, false, "休ませて再開する断りは終わりにしない");
  assert.equal(f({ reach: "person", outcome: "doc_send" }).done, true); assert.equal(f({ reach: "person", outcome: "doc_send", nextAt: new Date() }).done, false);
  assert.equal(f({ reach: "gate", outcome: "absent", parked: true }).streak, 0);
});
await t("A4 CSV の読み方：引用符・引用符の中の改行とカンマ・BOM・空の行", () => {
  const r = B.parseCsv('﻿ID,会社名,メモ\r\n1,"株式会社 A, B","1行目\n2行目"\r\n\r\n2,"彼は ""OK"" と言った",\n');
  assert.equal(r.length, 3); assert.deepEqual(r[1], ["1", "株式会社 A, B", "1行目\n2行目"]); assert.equal(r[2][1], '彼は "OK" と言った');
  assert.equal(B.csvCell('a,"b"'), '"a,""b"""');
});
await t("A5 見出し：別の呼び方も読む・知らない列は知らせる・リストの列は読み飛ばす", () => {
  const { cols, unknown } = B.mapHeader(["ID", "SF リード ID", "会社名", "リスト", "リード元", "担当", "リードステージ", "採用対象", "選考開始時期", "ふりがな"]);
  assert.equal(cols.id, 0); assert.equal(cols.sf, 1); assert.equal(cols.company, 2);
  assert.deepEqual(cols.fields.map((x) => x.k), ["source", "owner", "stage", "segments", "when"]); assert.deepEqual(unknown, ["ふりがな"]);
});
await t("A6 マスの値：空は変えない・（消す）は消す・決まった値だけ入れる・複数は「・」で分ける", () => {
  assert.deepEqual(B.cellValue("when", " "), { skip: true });
  assert.deepEqual(B.cellValue("when", "（消す）"), { clear: true });
  assert.deepEqual(B.cellValue("when", "５月"), { v: "5月" });
  assert.ok(B.cellValue("when", "13月").err);
  assert.deepEqual(B.cellValue("segments", "中途・新卒").v, ["新卒", "中途"]);
  assert.deepEqual(B.cellValue("hires", "12名").v, 12); assert.equal(B.cellValue("hires", "0").v, "採用予定なし");
  assert.ok(B.cellValue("stage", "（消す）").err, "ステージは消せない");
  assert.ok(B.cellValue("pref", "大阪").err);
});
await t("A7 今の値と「人が入れた値」：聞いた値・人が選んだ値は human、元のデータ・自動の値は human でない", () => {
  const lead = { hearing: { when: "4月", need: "困りごと：母集団形成／ほしい人：新卒・中途" }, fill: { pref: { v: "兵庫県", by: "auto" }, mynavi: { v: "掲載あり", by: "human" }, source: { v: "展示会", by: "human" } }, seg: { pref: "大阪府", source: "展示会", gyoshu: "IT" } };
  assert.deepEqual(B.currentOf(lead, "when"), { v: "4月", human: true });
  assert.deepEqual(B.currentOf(lead, "segments"), { v: ["新卒", "中途"], human: true });
  assert.deepEqual(B.currentOf(lead, "pref"), { v: "大阪府", human: false });
  assert.deepEqual(B.currentOf(lead, "mynavi"), { v: "掲載あり", human: true });
  assert.deepEqual(B.currentOf(lead, "source"), { v: "展示会", human: true });
  assert.deepEqual(B.currentOf(lead, "gyoshu"), { v: "IT", human: false });
  assert.deepEqual(B.currentOf({}, "hires"), { v: "", human: false });
});
await t("A8 書き方：埋める作業と同じ置き場所（ヒアリング・足した値）・消すときはその項目だけ", () => {
  const a = B.applyAsk({ hearing: { need: "困りごと：母集団形成" } }, "segments", { v: ["新卒"] }, { who: "k" });
  assert.equal(a.hearing.need, "困りごと：母集団形成／ほしい人：新卒"); assert.deepEqual(a.fill.segments.v, ["新卒"]); assert.equal(a.fill.segments.via, "csv");
  const b = B.applyAsk({ hearing: { when: "4月", target: 10 }, fill: { pref: { v: "東京都", by: "human" } } }, "hires", { clear: true });
  assert.deepEqual(b.hearing, { when: "4月" }); assert.deepEqual(Object.keys(b.fill), ["pref"]);
  const c = B.applyAsk({ hearing: { when: "4月" } }, "when", { clear: true }); assert.equal(c.hearing, null);
  const d = B.applyAsk({ fill: { hires: { v: "採用予定なし", by: "human" } } }, "hires", { v: 5 }); assert.equal(d.hearing.target, 5); assert.equal(d.fill, null);
});
await t("A9 リストの名前の比べ方：コピー・枝番・空白を落とす", () => {
  for (const [a, b] of [["11月 介護リスト", "11月 介護リスト（コピー）"], ["11月 介護リスト", "11月介護リスト (2)"], ["新規A", "新規A のコピー"], ["ｱｲｳ", "アイウ"]]) assert.equal(T.nameKey(a), T.nameKey(b), `${a} / ${b}`);
  assert.notEqual(T.nameKey("11月 介護リスト"), T.nameKey("12月 介護リスト"));
});
await t("A10 整理の候補：空・全部終わった・使っていない・重複。仕組みが使うリストと作りたては出さない", () => {
  const now = Date.parse("2026-12-01T00:00:00Z"); const day = (d) => new Date(now - d * 86400e3).toISOString();
  const L = (o) => ({ product: "mochica", stock: false, total: 0, open: 0, assigned_open: 0, next_n: 0, created_at: day(100), ...o });
  const c = T.judgeLists([
    L({ id: 1, name: "空", total: 0 }), L({ id: 2, name: "作りたて", total: 0, created_at: day(0.2) }), L({ id: 3, name: "終わった", total: 5, open: 0 }),
    L({ id: 4, name: "古い", total: 5, open: 3, last_call: day(90) }), L({ id: 5, name: "動いている", total: 5, open: 3, last_call: day(2) }),
    L({ id: 6, name: "今日の入れ先", total: 0, today_src: true }), L({ id: 7, name: "11月リスト", total: 9, open: 9, last_call: day(1) }),
    L({ id: 8, name: "11月リスト（コピー）", total: 2, open: 2, assigned_open: 1, last_call: day(1) }), L({ id: 9, name: "保管", stock: true, total: 9, open: 9 }),
    L({ id: 10, name: "古いが予定あり", total: 5, open: 3, last_call: day(90), next_n: 1 }),
  ], now);
  const by = Object.fromEntries(c.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by).map(Number).sort((a, b) => a - b), [1, 3, 4, 8]);
  assert.deepEqual(by[1].kinds, ["empty"]); assert.deepEqual(by[3].kinds, ["finished"]); assert.deepEqual(by[4].kinds, ["idle"]);
  assert.deepEqual(by[8].kinds, ["dup"]); assert.equal(by[8].mergeTo, 7); assert.equal(by[8].suggest, "merge"); assert.equal(by[1].suggest, "close");
});
await t("A11 まとめてよい組み合わせ：商材・保管・履歴・リード元が同じ／仕組みが使うリストは不可／メンバーは狭めない", () => {
  const L = (o) => ({ closed: false, product: "mochica", stock: false, hide_history: false, lead_source: null, members: [], ...o });
  assert.equal(T.mergeCheck(L({ id: 1 }), L({ id: 2 })).ok, true);
  for (const [f, to] of [[L({ id: 1 }), L({ id: 1 })], [L({ id: 1, today_src: true }), L({ id: 2 })], [L({ id: 1 }), L({ id: 2, handover_src: true })], [L({ id: 1, product: "careermixer" }), L({ id: 2 })],
    [L({ id: 1, stock: true }), L({ id: 2 })], [L({ id: 1, hide_history: true }), L({ id: 2 })], [L({ id: 1, lead_source: "展示会" }), L({ id: 2 })], [L({ id: 1 }), L({ id: 2, closed: true })],
    [L({ id: 1 }), L({ id: 2, members: ["a@x"] })]]) assert.ok(T.mergeCheck(f, to).error, JSON.stringify([f, to]));
  const m = T.mergeCheck(L({ id: 1, members: ["a@x", "b@x"] }), L({ id: 2, members: ["b@x"] })); assert.deepEqual(m.members, ["b@x", "a@x"]);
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
async function call(who, method, url, body, { ok = true, raw = false } = {}) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  // 生の中身が要るとき（CSV）は、先頭の BOM が落ちないようにバイトのまま受けて自分で読む
  if (raw) { const buf = Buffer.from(await r.arrayBuffer()); return { status: r.status, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(buf), headers: r.headers }; }
  const tx = await r.text();
  let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
for (const u of [ADMIN, USER, OTHER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email, V = OTHER.email;
await call(A, "GET", "/api/mochica/bales/lists");   // リスト管理の表を作らせる
await call(A, "GET", "/api/mccall/lists");          // MOCHICALL の表を作らせる
const mkList = async (name, o = {}) => (await q(`INSERT INTO mc_call_lists (name, members, stock, created_at, lead_source) VALUES ($1,$2,$3, now() - ($4 || ' days')::interval, $5) RETURNING id`, [name, o.members || [], !!o.stock, String(o.age ?? 10), o.lead_source || null])).rows[0].id;
const mkLead = async (list, key, company, o = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, done, assigned_to, hearing) VALUES ($1,'csv',$2,$3,$4,'{}',$5,$6,$7) RETURNING id`,
  [list, key, company, o.phone || "03-0000-0000", !!o.done, o.assigned || null, o.hearing ? JSON.stringify(o.hearing) : null])).rows[0].id;
const mkLog = async (lead, list, caller, o = {}) => (await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, reason, memo, next_at, hearing, prev, created_at, customer_quote, undone)
  VALUES ($1,$2,$3,'03-0000-0000',$4,$5,$6,$7,$8,$9,$10, now() - ($11 || ' hours')::interval, $12, $13) RETURNING id`,
  [lead, list, caller, o.reach || "gate", o.outcome || "absent", o.reason || null, o.memo || null, o.next || null, o.hearing ? JSON.stringify(o.hearing) : null, JSON.stringify(o.prev || { miss_streak: 0, attempts: 0 }), String(o.hoursAgo ?? 48), o.quote || null, !!o.undone])).rows[0].id;
const leadRow = async (id) => (await q(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
const logRow = async (id) => (await q(`SELECT * FROM mc_call_logs WHERE id=$1`, [id])).rows[0];

// ---------- B-1 記録を後から直す ----------
const L1 = await mkList("第4段 試験リスト");
const X1 = await mkLead(L1, "e1", "株式会社 直す製作所"), X2 = await mkLead(L1, "e2", "株式会社 二本目"), X3 = await mkLead(L1, "e3", "株式会社 ヒアリング");
const G1 = await mkLog(X1, L1, U, { reach: "gate", outcome: "absent", memo: "不在", next: new Date(Date.now() + 86400e3).toISOString(), prev: { miss_streak: 1, attempts: 1 } });
await q(`UPDATE mc_call_leads SET last_outcome='absent', next_at=now() + interval '1 day', next_why='自動の掛け直し', miss_streak=2, attempts=2, last_at=now() - interval '48 hours' WHERE id=$1`, [X1]);
let at0;
await t("B1 15分を過ぎた自分の記録を直せる：結果とメモ → 履歴・直した印・リードの状態（最新の記録なので付け直す）・かけた日時はそのまま", async () => {
  at0 = (await logRow(G1)).created_at;
  const info = await call(U, "GET", `/api/mccall/logs/${G1}/edit`);
  assert.equal(info.log.outcome, "absent"); assert.equal(info.history.length, 0);
  const r = await call(U, "POST", `/api/mccall/logs/${G1}/edit`, { reach: "person", outcome: "follow", memo: "実は担当者と話せていた" });
  assert.deepEqual(r.changes.map((c) => c.k).slice(0, 2), ["result", "memo"]);
  const g = await logRow(G1);
  assert.equal(g.outcome, "follow"); assert.equal(g.reach, "person"); assert.equal(g.memo, "実は担当者と話せていた"); assert.equal(g.edit_n, 1); assert.equal(g.edited_by, U);
  assert.equal(+new Date(g.created_at), +new Date(at0), "かけた日時は変えない");
  const c = await leadRow(X1);
  assert.equal(c.last_outcome, "follow"); assert.equal(c.miss_streak, 0, "担当者と話せたので届かなかった回数は0"); assert.equal(c.done, false);
  assert.ok(c.next_at && new Date(c.next_at) > new Date(), "話せたあとの既定の日時が入る"); assert.equal(+new Date(c.next_at), +new Date(g.next_at), "記録とリードで同じ日時");
  const h = (await q(`SELECT by_user, changes, before FROM mc_log_edits WHERE log_id=$1`, [G1])).rows;
  assert.equal(h.length, 1); assert.equal(h[0].by_user, U); assert.equal(h[0].before.outcome, "absent");
  assert.match(r.sf, /SF のリードと結びついていない/);
});
await t("B2 ほかの人は直せない（403）・管理者は直せる・変わったところが無ければ断る・取り消した記録は直せない", async () => {
  assert.equal((await call(V, "POST", `/api/mccall/logs/${G1}/edit`, { memo: "x" }, { ok: false })).status, 403);
  assert.equal((await call(V, "GET", `/api/mccall/logs/${G1}/edit`, null, { ok: false })).status, 403);
  assert.equal((await call(U, "POST", `/api/mccall/logs/${G1}/edit`, { memo: "実は担当者と話せていた" }, { ok: false })).status, 400);
  const r = await call(A, "POST", `/api/mccall/logs/${G1}/edit`, { memo: "管理者が直した" });
  assert.equal(r.changes.length, 1); assert.equal((await logRow(G1)).edit_n, 2);
  const GU = await mkLog(X2, L1, U, { undone: true });
  assert.equal((await call(U, "POST", `/api/mccall/logs/${GU}/edit`, { memo: "x" }, { ok: false })).status, 400);
  const hist = await call(U, "GET", `/api/mccall/logs/${G1}/edit`);
  assert.equal(hist.history.length, 2); assert.equal(hist.history[0].by, ADMIN.name, "新しい順・だれが直したか");
});
await t("B3 お断りに直すには理由が要る・「予算が無い」なら終わりになり次の日時は消える・レポートの一覧に直した中身と印が出る", async () => {
  assert.equal((await call(U, "POST", `/api/mccall/logs/${G1}/edit`, { reach: "person", outcome: "reject" }, { ok: false })).status, 400);
  const r = await call(U, "POST", `/api/mccall/logs/${G1}/edit`, { reach: "person", outcome: "reject", reason: "予算が無い" });
  assert.match(r.leadNote, /終わり/);
  const c = await leadRow(X1); assert.equal(c.done, true); assert.equal(c.next_at, null); assert.equal(c.last_outcome, "reject");
  const day = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  const rep = await call(U, "GET", `/api/mccall/report/calls?from=${day(new Date(Date.now() - 5 * 86400e3))}&to=${day(new Date())}`);
  const it = rep.items.find((x) => x.id === G1);
  assert.equal(it.outcome, "reject"); assert.equal(it.reason, "予算が無い"); assert.equal(it.edited, 3); assert.equal(+new Date(it.at), +new Date(at0));
  assert.equal(rep.items.filter((x) => x.outcome === "absent" && x.id === G1).length, 0, "前の結果では数えない");
});
await t("B4 あとに別の記録があるときは、リードの今の状態は変えない（記録だけ直す）・次の日時を自分で入れられる", async () => {
  const Ga = await mkLog(X2, L1, U, { reach: "gate", outcome: "absent", hoursAgo: 72 });
  await mkLog(X2, L1, U, { reach: "person", outcome: "follow", hoursAgo: 24 });
  await q(`UPDATE mc_call_leads SET last_outcome='follow', next_at=NULL, done=false WHERE id=$1`, [X2]);
  const when = new Date(Date.now() + 3 * 86400e3).toISOString();
  const r = await call(U, "POST", `/api/mccall/logs/${Ga}/edit`, { reach: "none", outcome: "no_answer", nextAt: when });
  assert.match(r.leadNote, /あとの記録がある/);
  const c = await leadRow(X2); assert.equal(c.last_outcome, "follow"); assert.equal(c.next_at, null);
  const g = await logRow(Ga); assert.equal(g.outcome, "no_answer"); assert.equal(+new Date(g.next_at), +new Date(when));
});
await t("B5 ヒアリングを直す：値を変える・消す。リードのヒアリングは、この記録の値がそのまま残っている項目だけ直す", async () => {
  const Gh = await mkLog(X3, L1, U, { reach: "person", outcome: "follow", hearing: { when: "4月", target: 10, ats: "利用している" } });
  await q(`UPDATE mc_call_leads SET hearing=$2, last_outcome='follow' WHERE id=$1`, [X3, JSON.stringify({ when: "4月", target: 30, ats: "利用している" })]);   // 採用目標人数は、あとで 30 に聞き直してある
  const r = await call(U, "POST", `/api/mccall/logs/${Gh}/edit`, { hearing: { when: "6月", target: "12", ats: "" } });
  assert.deepEqual(r.changes.map((c) => c.k).sort(), ["hearing.ats", "hearing.target", "hearing.when"]);
  const g = await logRow(Gh); assert.equal(g.hearing.when, "6月"); assert.equal(g.hearing.target, 12); assert.equal("ats" in g.hearing, false);
  const c = await leadRow(X3); assert.equal(c.hearing.when, "6月"); assert.equal(c.hearing.target, 30, "あとで聞き直した値は消さない"); assert.equal("ats" in c.hearing, false);
});
await t("B6 アポに直すには必須のヒアリングが要る・相手が日時を指定した再架電の記録は結果を直せない", async () => {
  const at = new Date(Date.now() + 2 * 86400e3).toISOString();
  const r = await call(U, "POST", `/api/mccall/logs/${G1}/edit`, { reach: "person", outcome: "apo", apoAt: at }, { ok: false });
  assert.equal(r.status, 400); assert.ok(Array.isArray(r.missing) && r.missing.length > 0);
  const X4 = await mkLead(L1, "e4", "株式会社 指定再架電");
  const Gq = await mkLog(X4, L1, U, { reach: "gate", outcome: "callback_req", next: at, quote: "あさって14時に" });
  const info = await call(U, "GET", `/api/mccall/logs/${Gq}/edit`); assert.ok(info.lockResult);
  assert.equal((await call(U, "POST", `/api/mccall/logs/${Gq}/edit`, { reach: "gate", outcome: "absent" }, { ok: false })).status, 400);
  assert.equal((await call(U, "POST", `/api/mccall/logs/${Gq}/edit`, { nextAt: "" }, { ok: false })).status, 400, "指定再架電の日時は消せない");
  assert.equal((await call(U, "POST", `/api/mccall/logs/${Gq}/edit`, { memo: "メモは直せる" })).changes.length, 1);
});

// ---------- B-2 CSV で項目をまとめて直す ----------
const L2 = await mkList("CSV 試験リスト");
const C1 = await mkLead(L2, "c1", "株式会社 一括A"), C2 = await mkLead(L2, "c2", "株式会社 一括B", { hearing: { when: "4月", target: 8 } }), C3 = await mkLead(L2, "c3", "株式会社 一括C");
await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 属性（seg）を計算させる
const csv = (rows) => rows.map((r) => r.map(B.csvCell).join(",")).join("\r\n");
let run1, snap0;
await t("B7 書き出し：見出しと今の値（BOM つき）・管理者だけ", async () => {
  const r = await call(A, "GET", `/api/mccall/bulkfix/export?list=${L2}`, null, { raw: true });
  assert.equal(r.status, 200); assert.ok(r.text.startsWith("﻿"));
  const rows = B.parseCsv(r.text); assert.equal(rows[0][0], "ID"); assert.equal(rows.length, 4);
  const b = rows.find((x) => +x[0] === C2); assert.equal(b[rows[0].indexOf("検討時期")], "4月"); assert.equal(b[rows[0].indexOf("採用目標人数")], "8");
  assert.equal((await call(U, "GET", `/api/mccall/bulkfix/export?list=${L2}`, null, { raw: true })).status, 403);
  assert.equal((await call(U, "POST", "/api/mccall/bulkfix/preview", { csv: "ID,検討時期\n1,4月" }, { ok: false })).status, 403);
});
await t("B8 下見：何も書かない・直せない行は理由つき（ID なし・会社名ちがい・入れられない値・SF に無いリードのステージ）・人が入れた値と消す数を出す", async () => {
  snap0 = JSON.stringify((await q(`SELECT id, hearing, fill, seg, assigned_to FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [L2])).rows);
  const r = await call(A, "POST", "/api/mccall/bulkfix/preview", { name: "t.csv", csv: csv([
    ["ID", "会社名", "リードソース", "検討時期", "採用区分", "採用目標人数", "都道府県", "ステージ", "ふりがな"],
    [C1, "株式会社 一括A", "展示会", "5月", "新卒・中途", "", "大阪府", "", "x"],
    [C2, "株式会社 一括B", "", "6月", "", "（消す）", "", "", ""],
    [C3, "株式会社 ちがう名前", "展示会", "", "", "", "", "", ""],
    [999999, "いない会社", "展示会", "", "", "", "", "", ""],
    [C3, "", "", "13月", "", "", "", "02", ""],
    [C1, "株式会社 一括A", "二重", "", "", "", "", "", ""],
  ]) });
  run1 = r.run; const s = r.summary;
  assert.equal(s.leads, 2); assert.equal(s.cells, 6); assert.equal(s.human, 2); assert.equal(s.clear, 1); assert.deepEqual(s.unknown, ["ふりがな"]);
  const why = s.errors.map((e) => e.why).join("\n");
  for (const re of [/会社名が違います/, /ID 999999 のリードが見つかりません/, /13月/, /ステージ/, /2回出ています/]) assert.match(why, re);
  assert.equal(JSON.stringify((await q(`SELECT id, hearing, fill, seg, assigned_to FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [L2])).rows), snap0, "下見では何も変えない");
  assert.equal(r.sample.find((x) => x.id === C2).changes.every((c) => c.human), true);
});
const waitRun = async (id, want) => { for (let i = 0; i < 60; i++) { const j = await call(A, "GET", `/api/mccall/bulkfix/${id}`); if (j.run.state === want) return j; await new Promise((r) => setTimeout(r, 300)); } throw new Error("終わりません"); };
await t("B9 確定：人が入れた値はチェックなしでは飛ばす・下見のあとに変わった値は飛ばす・確定は1回だけ・だれが入れたかが残る", async () => {
  await q(`UPDATE mc_call_leads SET fill = '{"pref":{"v":"京都府","by":"human"}}'::jsonb WHERE id=$1`, [C1]);   // 下見のあとに、ほかの人が都道府県を入れた
  assert.equal((await call(U, "POST", `/api/mccall/bulkfix/${run1}/apply`, {}, { ok: false })).status, 403);
  await call(A, "POST", `/api/mccall/bulkfix/${run1}/apply`, { allowHuman: false });
  const j = await waitRun(run1, "applied"); const x = j.run.result;
  assert.equal(x.done, 1); assert.equal(x.cells, 3); assert.equal(x.human, 2); assert.equal(x.stale, 1); assert.equal(x.failed, 0);
  const a = await leadRow(C1);
  assert.equal(a.seg.source, "展示会"); assert.equal(a.fill.source.by, "human"); assert.equal(a.hearing.when, "5月"); assert.deepEqual(a.fill.segments.v, ["新卒", "中途"]);
  assert.equal(a.fill.pref.v, "京都府", "下見のあとに入った値は上書きしない");
  const b = await leadRow(C2); assert.equal(b.hearing.when, "4月"); assert.equal(b.hearing.target, 8, "人が入れた値は飛ばす");
  assert.equal((await call(A, "POST", `/api/mccall/bulkfix/${run1}/apply`, { allowHuman: true }, { ok: false })).status, 409, "確定は1回だけ");
  const lg = (await q(`SELECT k, via, by_user FROM mc_fill_log WHERE lead_id=$1 ORDER BY id`, [C1])).rows;
  assert.deepEqual(lg.map((r) => `${r.k}/${r.via}/${r.by_user}`), [`when/csv/${A}`, `segments/csv/${A}`]);
  assert.match(j.notes.map((n) => n.note).join("\n"), /人が入れた値なので飛ばしました/);
});
await t("B10 取り消し：そのあと直された値は残し、ほかは前の値に戻す・取り消しは1回だけ", async () => {
  await q(`UPDATE mc_call_leads SET hearing = jsonb_set(hearing, '{when}', '"7月"') WHERE id=$1`, [C1]);   // 確定のあとに聞き直した
  await call(A, "POST", `/api/mccall/bulkfix/${run1}/undo`);
  const j = await waitRun(run1, "undone"); assert.equal(j.run.result.undo.back, 1);
  const a = await leadRow(C1);
  assert.equal(a.hearing.when, "7月", "そのあと直された値は残す"); assert.equal(a.seg.source, "CSV 取り込み"); assert.equal(a.fill.source, undefined); assert.equal(a.fill.segments, undefined);
  assert.equal(a.fill.pref.v, "京都府");
  assert.equal((await call(A, "POST", `/api/mccall/bulkfix/${run1}/undo`, {}, { ok: false })).status, 409, "取り消しは1回だけ");
});
await t("B11 人が入れた値も直す（チェックあり）：書き換える・消す → 取り消すと元どおり。属性を計算し直しても、人が直したリードソースは消えない", async () => {
  const p = await call(A, "POST", "/api/mccall/bulkfix/preview", { csv: csv([["ID", "リードソース", "検討時期", "採用目標人数"], [C2, "紹介", "6月", "（消す）"]]) });
  assert.equal(p.summary.human, 2); assert.equal(p.summary.clear, 1);
  await call(A, "POST", `/api/mccall/bulkfix/${p.run}/apply`, { allowHuman: true }); await waitRun(p.run, "applied");
  let b = await leadRow(C2); assert.equal(b.hearing.when, "6月"); assert.equal("target" in b.hearing, false); assert.equal(b.seg.source, "紹介");
  await q(`UPDATE mc_call_leads SET seg = jsonb_set(seg, '{v}', '0') WHERE id=$1`, [C2]);   // 計算のしかたが古い印 → 計算し直させる
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  await call(A, "POST", `/api/mccall/lists/${L2}/segments`, {});
  b = await leadRow(C2); assert.ok(+b.seg.v > 0, "計算し直した"); assert.equal(b.seg.source, "紹介", "人が直したリードソースは残る");
  await call(A, "POST", `/api/mccall/bulkfix/${p.run}/undo`); await waitRun(p.run, "undone");
  b = await leadRow(C2); assert.equal(b.hearing.when, "4月"); assert.equal(b.hearing.target, 8); assert.equal(b.seg.source, "CSV 取り込み");
});

// ---------- B-3 リストの整理 ----------
const total0 = +(await q(`SELECT count(*) AS n FROM mc_call_leads`)).rows[0].n;
const T_EMPTY = await mkList("整理 空のリスト"), T_DONE = await mkList("整理 終わったリスト"), T_A = await mkList("整理 11月リスト"), T_B = await mkList("整理 11月リスト（コピー）");
const T_TODAY = await mkList("整理 今日の入れ先"); await q(`UPDATE mc_call_lists SET today_src=true WHERE id=$1`, [T_TODAY]);
const T_SRC = await mkList("整理 リード元つき", { lead_source: "展示会" });
await mkLead(T_DONE, "d1", "株式会社 終わり1", { done: true });
const A1 = await mkLead(T_A, "a1", "株式会社 元1"), A2 = await mkLead(T_A, "a2", "株式会社 元2"), A3 = await mkLead(T_A, "a3", "株式会社 元3");
const B1 = await mkLead(T_B, "b1", "株式会社 写し1", { assigned: U }), B2 = await mkLead(T_B, "a2", "株式会社 元2（同じ行）");   // a2 は移し先に同じ取り込み元の同じ行がある
const total1 = total0 + 6;
await t("B12 候補：空・全部終わった・重複（多いほうへまとめる）。仕組みが使うリストは守る・管理者だけ", async () => {
  const j = await call(A, "GET", "/api/mccall/tidy");
  assert.equal(j.total, total1);
  const by = Object.fromEntries(j.lists.map((l) => [l.id, l]));
  assert.deepEqual(by[T_EMPTY].cand.kinds, ["empty"]); assert.deepEqual(by[T_DONE].cand.kinds, ["finished"]);
  assert.deepEqual(by[T_B].cand.kinds, ["dup"]); assert.equal(by[T_B].cand.mergeTo, T_A); assert.equal(by[T_B].cand.suggest, "merge"); assert.equal(by[T_A].cand, null);
  assert.ok(by[T_TODAY].guard); assert.equal(by[T_TODAY].cand, null); assert.equal(by[T_B].assignedOpen, 1);
  assert.equal((await call(U, "GET", "/api/mccall/tidy", null, { ok: false })).status, 403);
  assert.equal((await call(U, "POST", "/api/mccall/tidy/close", { id: T_EMPTY }, { ok: false })).status, 403);
});
let closeLog;
await t("B13 閉じる：消さない（件数は前後で同じ）・担当つきの未完了があるリストと仕組みが使うリストは閉じない", async () => {
  const d = await call(A, "POST", "/api/mccall/tidy/close", { id: T_DONE, dryRun: true }); assert.equal(d.dryRun, true);
  assert.equal((await q(`SELECT closed FROM mc_call_lists WHERE id=$1`, [T_DONE])).rows[0].closed, false, "下見では閉じない");
  const r = await call(A, "POST", "/api/mccall/tidy/close", { id: T_DONE }); closeLog = r.log;
  assert.equal(r.before, total1); assert.equal(r.after, total1); assert.equal(r.match, true);
  assert.equal((await q(`SELECT closed FROM mc_call_lists WHERE id=$1`, [T_DONE])).rows[0].closed, true);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_call_leads WHERE list_id=$1`, [T_DONE])).rows[0].n, 1, "中の会社は消さない");
  assert.equal((await call(A, "POST", "/api/mccall/tidy/close", { id: T_B }, { ok: false })).status, 400);
  assert.equal((await call(A, "POST", "/api/mccall/tidy/close", { id: T_TODAY }, { ok: false })).status, 400);
});
let mergeLog;
await t("B14 まとめる：担当は変えない・同じリードは二重にしない（元のリストに残す）・前後で件数が合う・できない組み合わせは断る", async () => {
  assert.equal((await call(A, "POST", "/api/mccall/tidy/merge", { from: T_B, to: T_SRC }, { ok: false })).status, 400, "リード元が違う");
  assert.equal((await call(A, "POST", "/api/mccall/tidy/merge", { from: T_TODAY, to: T_A }, { ok: false })).status, 400);
  assert.equal((await call(A, "POST", "/api/mccall/tidy/merge", { from: T_B, to: T_TODAY }, { ok: false })).status, 400);
  const d = await call(A, "POST", "/api/mccall/tidy/merge", { from: T_B, to: T_A, dryRun: true });
  assert.deepEqual([d.move, d.stay, d.fromBefore, d.toBefore, d.fromAfter, d.toAfter, d.assigned], [1, 1, 2, 3, 1, 4, 1]);
  assert.equal((await leadRow(B1)).list_id, T_B, "下見では動かさない");
  const r = await call(A, "POST", "/api/mccall/tidy/merge", { from: T_B, to: T_A }); mergeLog = r.log;
  assert.equal(r.moved, 1); assert.equal(r.fromAfter + r.toAfter, r.fromBefore + r.toBefore); assert.equal(r.before, total1); assert.equal(r.after, total1);
  const b1 = await leadRow(B1); assert.equal(b1.list_id, T_A); assert.equal(b1.assigned_to, U, "担当はそのまま");
  assert.equal((await leadRow(B2)).list_id, T_B, "同じリードは元のリストに残す"); assert.equal((await leadRow(A1)).list_id, T_A);
  assert.equal((await q(`SELECT closed FROM mc_call_lists WHERE id=$1`, [T_B])).rows[0].closed, true);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_call_leads`)).rows[0].n, total1);
  void A3;
});
await t("B15 元に戻す：まとめた会社は元のリストへ・閉じたリストは開く・1回だけ・件数は変わらない", async () => {
  const r = await call(A, "POST", "/api/mccall/tidy/undo", { id: mergeLog });
  assert.equal(r.back, 1); assert.equal(r.before, total1); assert.equal(r.after, total1);
  assert.equal((await leadRow(B1)).list_id, T_B); assert.equal((await leadRow(B1)).assigned_to, U);
  assert.equal((await q(`SELECT closed FROM mc_call_lists WHERE id=$1`, [T_B])).rows[0].closed, false);
  assert.equal((await call(A, "POST", "/api/mccall/tidy/undo", { id: mergeLog }, { ok: false })).status, 409);
  await call(A, "POST", "/api/mccall/tidy/undo", { id: closeLog });
  assert.equal((await q(`SELECT closed FROM mc_call_lists WHERE id=$1`, [T_DONE])).rows[0].closed, false);
  const j = await call(A, "GET", "/api/mccall/tidy"); assert.equal(j.log.filter((x) => x.undone).length, 2); assert.equal(j.total, total1);
});
await t("B16 外には1回もつながらない（SF・AI を呼ばない）", () => {
  assert.deepEqual(outside.filter((h) => /generativelanguage|salesforce|groq|anthropic|openai|googleapis/.test(h)), [], `外へ：${outside.join(",")}`);
});

console.log(`\n${n}件 ok・${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
