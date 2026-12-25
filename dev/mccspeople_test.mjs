// CS管理の「採用担当の交代」（server/mccspeople.js）の試験（2026-12-24 福井さん「担当変更、採用担当外れたなどに対応できるように」）
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccspeople_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, BUDGET } from "./mcperf.mjs";
import { picStates, cleanChange, CHANGED_DAYS } from "../server/mccspeople.js";
import { registerMcCs } from "../server/mccs.js";
import { telText } from "../server/mccscall.js";

let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
const SF1 = "003000000000001AAA", SF2 = "003000000000002AAA";
{
  const now = Date.now(), t = (n) => new Date(now - n * 864e5).toISOString();
  const L = { aid: "A", name: "前", status: "left", reason: "異動", left_at: t(3) }, M = { aid: "A", name: "新", status: "active", main: true, main_at: t(1) };
  assert.equal(picStates([L], now).get("A").k, "vacant");
  assert.deepEqual([picStates([L, M], now).get("A").k, picStates([L, M], now).get("A").from], ["changed", "前"]);
  assert.equal(picStates([L, { ...M, main_at: t(CHANGED_DAYS + 1) }], now).size, 0, "古い交代は印を出さない");
  assert.equal(picStates([{ ...L, status: "void" }], now).size, 0);
  assert.ok(cleanChange({ next: "unknown" }).error);
  assert.ok(cleanChange({ from: { ref: SF1, name: "あ" }, next: "pick", to: { ref: SF1, name: "あ" } }).error, "同じ人は選べない");
  assert.ok(cleanChange({ from: { ref: SF1, name: "あ" }, next: "new", person: { name: "" } }).error);
  assert.ok(cleanChange({ next: "new", person: { name: "い", phone: "12" } }, telText).error);
  assert.ok(cleanChange({ next: "new", person: { name: "い", email: "x" } }, telText).error);
  assert.equal(cleanChange({ next: "new", person: { name: "い", phone: "０３－１２３４－５６７８" } }, telText).v.person.phone, "03-1234-5678");
  ok("状態の決め方と、入れたもののそろえ方");
}
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log("skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします");
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (q, a) => { const r = await db.query(q, a); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, url);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    let code = 200, out; const res = { status(c) { code = c; return this; }, json(j) { out = j; }, type() { return this; }, send(s) { out = JSON.parse(s); } };
    await r.fn({ user, params, body, query: {} }, res); return { code, ...out };
  };
  const A = "001000000000001", B = "001000000000002";
  const cust = [A, B].map((id, i) => ({ id: id + "AAA", name: `株式会社テスト${i}`, inCsv: true, active: true, csvRow: { end: "2027-03", plan: "ミニマムプラン" } }));
  const mem = (email, name) => ({ email, name, active: true, businesses: ["MOCHICA"], biz_roles: { MOCHICA: ["cs"] } });
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com", "cs2@example.com"]), isAdmin: () => false, custData: async () => ({ rows: cust, csv: true, sfBase: "", notes: [] }), csvAccounts: async () => [], custVer: () => 0,
    listMembers: async () => [mem("cs@example.com", "担当A"), mem("cs2@example.com", "担当B")], sfQueryAll: async () => [], sfOperator: async () => "x", listCalendarEvents: async () => [] });
  const chg = (body, o = {}) => call("POST", `/api/mochica/cs/people/${o.aid || A}/change`, { ...o, body });
  const picOf = async (aid) => (await call("GET", "/api/mochica/cs/overview")).rows.find((r) => r.aid === aid).pic;

  assert.equal((await chg({ from: { ref: SF1, name: "野口" }, next: "unknown" }, { user: "x@example.com" })).code, 403);
  assert.equal((await chg({ from: { ref: SF1, name: "野口" }, next: "unknown" }, { aid: "001999999999999" })).code, 404);
  assert.equal(await picOf(A), undefined);
  let r = await chg({ from: { ref: SF1, name: "野口 一仁" }, reason: "退職", next: "unknown", memo: "年明けに決まる" });
  assert.deepEqual([r.code, r.pic.k, r.pic.from, r.pic.reason], [200, "vacant", "野口 一仁", "退職"]);
  assert.equal((await picOf(A)).k, "vacant", "更新管理の一覧にすぐ出る"); assert.equal(await picOf(B), undefined, "ほかの会社には付かない");
  assert.equal((await chg({ from: { ref: SF1.slice(0, 15), name: "野口" }, next: "unknown" })).code, 409, "二度は外さない（ID が15文字でも同じ人）");
  ok("外れた・後任未確認");

  r = await chg({ from: null, next: "new", person: { name: "山田 花子", dept: "人事部", phone: "０９０-1234-5678", email: "y@example.com" } });
  assert.deepEqual([r.pic.k, r.pic.name, r.pic.from], ["changed", "山田 花子", "野口 一仁"]);
  const y = r.people.find((p) => p.name === "山田 花子"); assert.deepEqual([y.main, y.phone, y.sfid], [true, "090-1234-5678", ""]);
  assert.equal((await chg({ from: null, next: "new", person: { name: "山田花子 様" } })).code, 409, "同じ人は二重に足さない");
  r = await chg({ from: { ref: `s:${y.id}` }, reason: "担当替え", next: "pick", to: { ref: SF2, name: "佐藤" } });
  assert.deepEqual([r.pic.name, r.pic.from, r.people.filter((p) => p.main).length], ["佐藤", "山田 花子", 1]);
  assert.equal((await chg({ from: { ref: `s:${y.id}` }, next: "unknown" }, { aid: B })).code, 404, "よその会社の人は触れない");
  ok("後任を入れる・もう出ている人に替える");

  const d = await call("GET", `/api/mochica/cs/call/account/${A}`);
  assert.equal(d.people.length, 3); assert.ok(d.history.some((h) => /野口 一仁 さんが外れた（退職）／後任はまだ分からない\n年明けに決まる/.test(h.body)));
  const left = d.people.find((p) => p.sfid === SF1.slice(0, 15));
  assert.equal((await call("POST", `/api/mochica/cs/people/${left.id}/back`)).code, 200);
  assert.equal((await call("POST", `/api/mochica/cs/people/${left.id}/back`)).code, 409);
  assert.equal((await call("POST", `/api/mochica/cs/people/${left.id}/remove`)).code, 400, "SF の人は外せない");
  assert.equal((await call("POST", `/api/mochica/cs/people/${y.id}/remove`, { user: "cs2@example.com" })).code, 403);
  r = await call("POST", `/api/mochica/cs/people/${y.id}/remove`); assert.equal(r.people.some((p) => p.id === y.id), false);
  ok("架電画面に出る・活動記録に残る・戻す・取り消す");

  assert.equal((await call("PUT", `/api/mochica/cs/accounts/${A}`, { body: { owner: "担当B" } })).code, 200);
  const o = (await call("GET", "/api/mochica/cs/overview")).rows.find((x) => x.aid === A);
  assert.deepEqual([o.owner, o.memo], ["担当B", ""]);
  ok("CS担当だけを変えられる");
}
const rows = rowsOf(20000, (i) => ({ aid: "A" + (i % 7000), name: "人" + i, status: i % 3 ? "active" : "left", main: i % 3 === 1, main_at: new Date().toISOString(), left_at: new Date().toISOString() }));
await perf("交代の記録 2万件から印を作る", () => picStates(rows), { ms: 200, block: BUDGET.onceMs });
console.log(`\nすべて ok（${pass} 件）`);
