// アポ禁の申請（2026-12-07 福井さん）の API を通しで確かめる。DB は PGlite、Chat は偽物（本物には何も送らない）。
//   ・申請→チームの社員に Chat（URL つき）・チームが無ければ管理者へ・二重申請を断る
//   ・承認でアポ禁の名簿に入る／却下では入らない・権限（インターン生は承認できない・他チームの社員も不可）
//   MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mcban_api_test.mjs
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
let chatOk = true;
// mcban.js は「禁止ではない」の確認依頼のために名簿の関数も読む（2026-12-09）。ここではアポ禁の申請だけ見るので、当たらない偽物でよい
mock.module(S("db.js"), { namedExports: { dbPool: () => pool, loadApproachBans: async () => {}, approachBanHitSync: () => null, normCompanyKey: (s) => String(s || "") } });
mock.module(S("chat.js"), { namedExports: { notifyPerson: async (to, text) => { notes.push({ to, text }); return { ok: chatOk }; } } });
const { ensureMcBan, registerMcBan } = await import(S("mcban.js"));

await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, phone TEXT, sf_lead_id TEXT)`);
await ensureMcBan((sql) => db.query(sql)); await ensureMcBan((sql) => db.query(sql));   // 2回目の起動でも落ちない
await db.query(`INSERT INTO mc_call_leads (company, phone) VALUES ('山田商事','0311112222'),('佐藤工業','0322223333'),('鈴木建設','0333334444'),('既禁商事','0344445555')`);

const A_IN = "ina@neo-career.co.jp", B_IN = "inb@neo-career.co.jp", NOTEAM_IN = "inn@neo-career.co.jp";
const A_FS1 = "fsa1@neo-career.co.jp", A_FS2 = "fsa2@neo-career.co.jp", B_FS = "fsb@neo-career.co.jp", ADM = "boss@neo-career.co.jp", OFF = "off@neo-career.co.jp";
const members = [
  { email: A_IN, name: "インターンA", team: "餌取", businesses: ["MOCHICA"], roles: ["is"], active: true },
  { email: B_IN, name: "インターンB", team: "斎藤", businesses: ["MOCHICA"], roles: ["is"], active: true },
  { email: NOTEAM_IN, name: "無所属", team: "", businesses: ["MOCHICA"], roles: ["is"], active: true },
  { email: A_FS1, name: "FS-A1", team: "餌取", businesses: ["MOCHICA"], roles: ["closer"], active: true },
  { email: A_FS2, name: "FS-A2", team: "餌取", businesses: ["MOCHICA"], roles: ["closer"], active: true },
  { email: OFF, name: "退職FS", team: "餌取", businesses: ["MOCHICA"], roles: ["closer"], active: false },
  { email: B_FS, name: "FS-B", team: "斎藤", businesses: ["MOCHICA"], roles: ["closer"], active: true }];
const names = new Map(members.map((m) => [m.email, m.name]).concat([[ADM, "管理者"]]));
const bans = [];   // 名簿に入ったもの
const routes = {};
const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
const guard = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } };
registerMcBan(app, { guard, isAdmin: (req) => req.user === ADM, me: (req) => req.user, nameMap: async () => names,
  listMembers: async () => members, teamOf: (m) => String((members.find((x) => x.email === m.email) || {}).team || "").trim(), watchTo: async () => [ADM], publicUrl: () => "https://kb.example",
  banHit: async (lead) => (lead.company === "既禁商事" || bans.some((b) => b.company === lead.company) ? { id: 1 } : null),
  banAdd: async (items, by) => { for (const x of items) bans.push({ ...x, by }); return { added: items.length, skipped: 0 }; } });
async function call(method, p, user, { body = {} } = {}) {
  const key = Object.keys(routes).find((k) => { const [m, rp] = k.split(" "); return m === method && new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).test(p); });
  assert.ok(key, `${method} ${p} がない`);
  const rp = key.split(" ")[1]; const ns = [...rp.matchAll(/:(\w+)/g)].map((m) => m[1]); const vs = new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).exec(p).slice(1);
  const params = {}; ns.forEach((n, i) => { params[n] = vs[i]; });
  let status = 200, out = null; const res = { status: (s) => { status = s; return res; }, json: (j) => { out = j; return res; } };
  await routes[key]({ user, params, query: {}, body }, res);
  return { status, ...out };
}

// 1) 申請：理由が無い・不正・リードが無い・すでに禁止は断る
assert.equal((await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 1, reason: "" } })).status, 400);
assert.equal((await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 1, reason: "なんとなく" } })).status, 400);
assert.equal((await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 999, reason: "競合" } })).status, 404);
assert.equal((await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 4, reason: "競合" } })).status, 409, "すでにアポ禁の会社は申請できない");
assert.equal(notes.length, 0, "断られた申請では Chat を送らない");
// 2) 申請：同じチームの社員（有効なクローザー・申請者以外）だけに、URL つきで1通ずつ
let r = await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 1, reason: "先方から断り", memo: "x".repeat(300) } });
assert.equal(r.status, 200); const id1 = r.id;
assert.deepEqual(notes.map((n) => n.to).sort(), [A_FS1, A_FS2].sort(), "餌取チームの有効な社員だけ（他チーム・退職者・管理者には送らない）");
assert.match(notes[0].text, /インターンAさんから申請/); assert.match(notes[0].text, /山田商事（先方から断り）/); assert.ok(notes[0].text.includes(`https://kb.example/mochica.html#call/ban/${id1}`));
assert.equal((await db.query(`SELECT memo, team, status FROM mc_ban_requests WHERE id=$1`, [id1])).rows[0].memo.length, 200, "メモは200字まで");
// 3) 二重申請は断る（同じ会社に申請中）
notes.length = 0;
r = await call("POST", "/api/mccall/ban-requests", B_IN, { body: { leadId: 1, reason: "競合" } });
assert.equal(r.status, 409); assert.ok(r.pending); assert.equal(notes.length, 0);
// 4) チームが無い人は管理者へ。Chat が届かなくても申請は残り、警告が出る
chatOk = false;
r = await call("POST", "/api/mccall/ban-requests", NOTEAM_IN, { body: { leadId: 2, reason: "取引NG" } });
assert.equal(r.status, 200); assert.deepEqual(notes.map((n) => n.to), [ADM]); assert.ok(r.warn, "届かなかったと伝える"); chatOk = true;
const id2 = r.id;
console.log("ok 申請・チームの社員へ Chat・二重申請・チーム無しは管理者へ");

// 5) 権限：インターン生・他チームの社員は承認できない／開けない。申請者は見るだけ
assert.equal((await call("POST", `/api/mccall/ban-requests/${id1}/decide`, A_IN, { body: { decision: "approve" } })).status, 403, "申請した本人（インターン生）は承認できない");
assert.equal((await call("POST", `/api/mccall/ban-requests/${id1}/decide`, B_IN, { body: { decision: "approve" } })).status, 403);
assert.equal((await call("POST", `/api/mccall/ban-requests/${id1}/decide`, B_FS, { body: { decision: "approve" } })).status, 403, "他チームの社員は承認できない");
assert.equal((await call("GET", `/api/mccall/ban-requests/${id1}`, B_FS)).status, 403);
let g = await call("GET", `/api/mccall/ban-requests/${id1}`, A_IN); assert.equal(g.status, 200); assert.equal(g.canDecide, false);
g = await call("GET", `/api/mccall/ban-requests/${id1}`, A_FS1); assert.equal(g.canDecide, true); assert.equal(g.item.company, "山田商事");
assert.equal(bans.length, 0, "権限が無いうちは名簿に入らない");
assert.equal((await call("POST", `/api/mccall/ban-requests/${id1}/decide`, A_FS1, { body: { decision: "どちらでも" } })).status, 400);
// 6) 却下：名簿に入らない・申請者に Chat・もう一度は決められない
notes.length = 0;
r = await call("POST", `/api/mccall/ban-requests/${id1}/decide`, A_FS1, { body: { decision: "reject", note: "まだ様子を見ましょう" } });
assert.equal(r.status, 200); assert.equal(r.status, 200); assert.equal(bans.length, 0, "却下では名簿に入らない");
assert.deepEqual(notes.map((n) => n.to), [A_IN]); assert.match(notes[0].text, /却下/); assert.match(notes[0].text, /まだ様子を見ましょう/);
assert.equal((await call("POST", `/api/mccall/ban-requests/${id1}/decide`, A_FS2, { body: { decision: "approve" } })).status, 409, "決まった申請は変えられない");
// 却下のあとは、同じ会社に申請し直せる
r = await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 1, reason: "競合", memo: "再申請" } });
assert.equal(r.status, 200); const id3 = r.id;
console.log("ok 権限（インターン生・他チームは承認できない）・却下では名簿に入らない・却下後の再申請");

// 7) 承認：名簿に入る（会社・電話・理由）・申請者に Chat。管理者もチーム無しの申請を承認できる
notes.length = 0;
r = await call("POST", `/api/mccall/ban-requests/${id3}/decide`, A_FS2, { body: { decision: "approve" } });
assert.equal(r.status, 200); assert.equal(bans.length, 1);
assert.equal(bans[0].company, "山田商事"); assert.equal(bans[0].phone, "0311112222"); assert.match(bans[0].reason, /アポ禁申請：競合（再申請）/); assert.equal(bans[0].by, A_FS2);
assert.deepEqual(notes.map((n) => n.to), [A_IN]); assert.match(notes[0].text, /承認/);
assert.equal((await call("POST", "/api/mccall/ban-requests", B_IN, { body: { leadId: 1, reason: "競合" } })).status, 409, "承認後はすでにアポ禁");
assert.equal((await call("POST", `/api/mccall/ban-requests/${id2}/decide`, A_FS1, { body: { decision: "approve" } })).status, 403, "チーム無しの申請は社員では決められない（管理者だけ）");
assert.equal((await call("POST", `/api/mccall/ban-requests/${id2}/decide`, ADM, { body: { decision: "approve" } })).status, 200);
assert.deepEqual(bans.map((b) => b.company), ["山田商事", "佐藤工業"]);
console.log("ok 承認で名簿に入る・申請者へ Chat・管理者は決められる");

// 8) 現場の量（申請1万件・社員50人）でも重くない
for (let i = 0; i < 10000; i++) await db.query(`INSERT INTO mc_ban_requests (lead_id, company, reason, requester, team, status) VALUES ($1,'会社',$2,$3,'餌取','approved')`, [100 + i, "競合", A_IN]);
const many = Array.from({ length: 50 }, (_, i) => ({ email: `fs${i}@x.jp`, name: `FS${i}`, team: "餌取", businesses: ["MOCHICA"], roles: ["closer"], active: true }));
members.push(...many);
await perf("申請を出す（社員50人・申請1万件）", async () => { const x = await call("POST", "/api/mccall/ban-requests", A_IN, { body: { leadId: 3, reason: "競合" } }); assert.equal(x.status, 200); }, { ms: 500, block: 500, runs: 1 });
console.log("ok 現場の量");
process.exit(0);
