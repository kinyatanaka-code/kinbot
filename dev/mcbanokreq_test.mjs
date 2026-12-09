// 「禁止ではない」の確認依頼（2026-12-09 福井さん）の API を通しで確かめる。DB は PGlite、Chat・禁止の名簿は偽物（本物には何も送らない）。
//   ・頼む：理由が要る・当たっていない会社は断る・顧客リストの「SF商談あり」は禁止に数えない・二重に頼めない
//   ・チームの社員に Chat（URL・当たっている禁止の会社名つき）。開くと、いま当たっている禁止が全部見える
//   ・権限：頼んだ人（インターン生）・他チームの社員は許可できない
//   ・却下では例外に入らない。許可で例外（mc_ban_ok）に入り、その会社には禁止が効かなくなる。あとで付いた別の禁止はまた効く
//   MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mcbanokreq_test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";

const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log("skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）がありません"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
const S = (p) => pathToFileURL(path.resolve(import.meta.dirname, "../server", p)).href;
const notes = [];
// 偽物の禁止の名簿：会社名は「株式会社」と空白を外してそろえる。電話は末尾10けた
const norm = (s) => String(s || "").replace(/株式会社|[\s　]/g, "");
const BANS = [
  { source: "sf", company: "ライク株式会社", by: "co", reason: "全社アプローチ禁止", key: (x) => x.company && norm(x.company) === "ライク" },
  { source: "manual", company: "ライクキッズ", by: "tel", reason: "先方から断り", key: (x) => x.phone && String(x.phone).replace(/\D/g, "").endsWith("0355556666") },
  { source: "sf", company: "顧客商事", by: "co", reason: "SF商談あり（進行中）", key: (x) => x.company && norm(x.company) === "顧客商事" }];
const hit = (x) => { const b = BANS.find((b) => b.key(x)); return b ? { source: b.source, company: b.company, by: b.by, reason: b.reason } : null; };
mock.module(S("db.js"), { namedExports: { dbPool: () => pool, loadApproachBans: async () => {}, approachBanHitSync: hit, normCompanyKey: norm } });
mock.module(S("chat.js"), { namedExports: { notifyPerson: async (to, text) => { notes.push({ to, text }); return { ok: true }; } } });
const { ensureMcBan, registerMcBan } = await import(S("mcban.js"));
const { loadBanOk, leadBansAll } = await import(S("mcbanok.js"));

await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, phone TEXT, sf_lead_id TEXT, info JSONB, src TEXT)`);
await ensureMcBan((sql) => db.query(sql)); await ensureMcBan((sql) => db.query(sql));   // 2回目の起動でも落ちない
await db.query(`INSERT INTO mc_call_leads (company, phone, info, src) VALUES
  ('ライク 株式会社','0355556666','{}','bales'),   -- 1：会社名と電話の2つの禁止に当たる（禁止はグループの別の会社）
  ('無関係商事','0311112222','{}','bales'),        -- 2：当たらない
  ('顧客商事','0322223333','{}','cust')`);          // 3：顧客リスト。「SF商談あり」は禁止に数えない

const A_IN = "ina@neo-career.co.jp", A_FS = "fsa@neo-career.co.jp", B_FS = "fsb@neo-career.co.jp", ADM = "boss@neo-career.co.jp";
const members = [
  { email: A_IN, name: "インターンA", team: "餌取", businesses: ["MOCHICA"], roles: ["is"], active: true },
  { email: A_FS, name: "FS-A", team: "餌取", businesses: ["MOCHICA"], roles: ["closer"], active: true },
  { email: B_FS, name: "FS-B", team: "斎藤", businesses: ["MOCHICA"], roles: ["closer"], active: true }];
const names = new Map(members.map((m) => [m.email, m.name]).concat([[ADM, "管理者"]]));
const routes = {};
const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
const guard = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } };
registerMcBan(app, { guard, isAdmin: (req) => req.user === ADM, me: (req) => req.user, nameMap: async () => names,
  listMembers: async () => members, teamOf: (m) => String((members.find((x) => x.email === m.email) || {}).team || "").trim(), watchTo: async () => [ADM], publicUrl: () => "https://kb.example",
  banHit: async () => null, banAdd: async () => ({ added: 0 }) });
async function call(method, p, user, { body = {} } = {}) {
  const key = Object.keys(routes).find((k) => { const [m, rp] = k.split(" "); return m === method && new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).test(p); });
  assert.ok(key, `${method} ${p} がない`);
  const rp = key.split(" ")[1]; const ns = [...rp.matchAll(/:(\w+)/g)].map((m) => m[1]); const vs = new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).exec(p).slice(1);
  const params = {}; ns.forEach((n, i) => { params[n] = vs[i]; });
  let status = 200, out = null; const res = { status: (s) => { status = s; return res; }, json: (j) => { out = j; return res; } };
  await routes[key]({ user, params, query: {}, body }, res);
  return { status, ...out };
}
const okRows = async () => (await db.query(`SELECT * FROM mc_ban_ok ORDER BY id`)).rows;
const lead1 = async () => (await db.query(`SELECT * FROM mc_call_leads WHERE id=1`)).rows[0];

// 1) 頼む前の断り：理由なし・リードなし・当たっていない会社・顧客リストの「SF商談あり」
const RQ = "/api/mccall/ban-ok-requests";
assert.equal((await call("POST", RQ, A_IN, { body: { leadId: 1, memo: " " } })).status, 400, "理由が要る");
assert.equal((await call("POST", RQ, A_IN, { body: { leadId: 999, memo: "別の会社" } })).status, 404);
assert.equal((await call("POST", RQ, A_IN, { body: { leadId: 2, memo: "別の会社" } })).status, 409, "当たっていない会社は頼めない");
assert.equal((await call("POST", RQ, A_IN, { body: { leadId: 3, memo: "顧客" } })).status, 409, "顧客リストの SF商談ありは禁止に数えない");
assert.equal(notes.length, 0, "断ったときは Chat を送らない");

// 2) 頼む：チームの社員に Chat。当たっている禁止2つ（会社名・電話）と URL が入る
let r = await call("POST", RQ, A_IN, { body: { leadId: 1, memo: "禁止はグループのライクキッズで、この会社ではない" } });
assert.equal(r.status, 200); const id1 = r.id;
assert.deepEqual(notes.map((n) => n.to), [A_FS], "同じチームの社員だけ");
assert.match(notes[0].text, /インターンAさんから/); assert.match(notes[0].text, /ライクキッズ（kinbot で入れた禁止・電話番号で一致/); assert.match(notes[0].text, /ライク株式会社（SF の禁止・会社名で一致/);
assert.ok(notes[0].text.includes(`https://kb.example/mochica.html#call/banok/${id1}`));
assert.equal((await call("POST", RQ, A_FS, { body: { leadId: 1, memo: "二重" } })).status, 409, "確認待ちがあれば二重に頼めない");
console.log("ok 頼む・断り・チームの社員へ Chat・二重を断る");

// 3) 権限と、開いたときに見えるもの
assert.equal((await call("POST", `${RQ}/${id1}/decide`, A_IN, { body: { decision: "approve" } })).status, 403, "頼んだ本人（インターン生）は許可できない");
assert.equal((await call("POST", `${RQ}/${id1}/decide`, B_FS, { body: { decision: "approve" } })).status, 403, "他チームの社員は許可できない");
assert.equal((await call("GET", `${RQ}/${id1}`, B_FS)).status, 403);
let g = await call("GET", `${RQ}/${id1}`, A_IN); assert.equal(g.canDecide, false);
g = await call("GET", `${RQ}/${id1}`, A_FS); assert.equal(g.canDecide, true); assert.equal(g.now.length, 2, "いま当たっている禁止が全部見える"); assert.equal(g.item.bans.length, 2);
assert.equal((await okRows()).length, 0);

// 4) 却下：例外に入らない・頼んだ人に Chat
notes.length = 0;
r = await call("POST", `${RQ}/${id1}/decide`, A_FS, { body: { decision: "reject", note: "同じ会社でした" } });
assert.equal(r.status, 200); assert.equal((await okRows()).length, 0, "却下では例外に入らない");
assert.deepEqual(notes.map((n) => n.to), [A_IN]); assert.match(notes[0].text, /却下/); assert.match(notes[0].text, /同じ会社でした/);
assert.equal((await call("POST", `${RQ}/${id1}/decide`, A_FS, { body: { decision: "approve" } })).status, 409, "決まったものは変えられない");
console.log("ok 権限（インターン生・他チームは許可できない）・却下では例外に入らない");

// 5) 許可：例外に入り、その会社には禁止が効かなくなる
r = await call("POST", RQ, A_IN, { body: { leadId: 1, memo: "もう一度：法人番号が違う" } }); assert.equal(r.status, 200); const id2 = r.id;
notes.length = 0;
r = await call("POST", `${RQ}/${id2}/decide`, A_FS, { body: { decision: "approve" } });
assert.equal(r.status, 200); assert.ok(r.okId); assert.equal(r.bans.length, 2);
const rows = await okRows(); assert.equal(rows.length, 1); assert.equal(rows[0].by_user, A_FS); assert.match(rows[0].note, /法人番号が違う/);
await loadBanOk(true);
assert.deepEqual(leadBansAll(await lead1()), [], "許可した会社には、そのとき当たっていた禁止が効かない");
assert.deepEqual(notes.map((n) => n.to), [A_IN]); assert.match(notes[0].text, /許可/);
assert.equal((await call("POST", RQ, A_IN, { body: { leadId: 1, memo: "x" } })).status, 409, "許可のあとは、もう当たっていない");
// 別の会社名が同じでも、電話が違えば例外は効かない（名前だけ似た別の会社には効かせない）
assert.equal(leadBansAll({ company: "ライク株式会社", phone: "0399998888", info: {} }).length, 1);
// あとで別の禁止が付いたら、また止まる
BANS.push({ source: "sheet", company: "ライク", by: "lead", reason: "企業リストの禁止", key: (x) => x.leadId === "00Q1" });
await db.query(`UPDATE mc_call_leads SET sf_lead_id='00Q1' WHERE id=1`);
assert.equal(leadBansAll(await lead1()).length, 1, "許可のあとに付いた禁止は効く");
console.log("ok 許可で例外に入る・その会社と電話だけに効く・あとの禁止は効く");

// 6) 現場の量：例外1万件・確認依頼1万件でも、許可が重くない
for (let i = 0; i < 10000; i++) await db.query(`INSERT INTO mc_ban_ok (company, ckey, phones, bans) VALUES ($1,$1,'["0300000000"]','["sf|x|y"]')`, [`会社${i}`]);
for (let i = 0; i < 10000; i++) await db.query(`INSERT INTO mc_ban_ok_requests (lead_id, company, requester, team, status) VALUES ($1,'会社',$2,'餌取','approved')`, [100 + i, A_IN]);
r = await call("POST", RQ, A_IN, { body: { leadId: 1, memo: "量の試験" } }); assert.equal(r.status, 200);
await perf("確認依頼を許可する（例外1万件・依頼1万件）", async () => { const x = await call("POST", `${RQ}/${r.id}/decide`, A_FS, { body: { decision: "approve" } }); assert.equal(x.status, 200); }, { ms: 1500, block: 1500, runs: 1 });
console.log("ok 現場の量");
process.exit(0);
