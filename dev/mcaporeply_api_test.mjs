// アポの案内メールへの返信（2026-12-03 福井さん）の API を通しで確かめる。
//   DB は PGlite、Gmail・SF・Chat は偽物に差し替える（本物の Gmail・SF には何も書かない）。
//   ・返信をアポイントのタブで読む（見える範囲・3分は Gmail を見に行かない・日程変更／リスケの見立て）
//   ・「確認した」・リスケ失注（SF を失注に・予定を消す・FS に知らせる・SF に断られたら何も変えない・SF は手で、で進める）
//   ・現場の量（アポ500件・30人）で一覧を読む重さ
//   MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mcaporeply_api_test.mjs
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

const calls = { search: [], thread: 0, del: [], opp: [], chatter: [], notify: [] };
let threadsOf = () => [], bodies = {}, oppFail = false;
const S = (p) => pathToFileURL(path.resolve(import.meta.dirname, "../server", p)).href;
mock.module(S("db.js"), { namedExports: { dbPool: () => pool } });
mock.module(S("google.js"), { namedExports: {
  gmailSearchThreads: async (owner, q) => { calls.search.push({ owner, q }); return threadsOf(owner); },
  gmailGetThread: async (owner, id) => { calls.thread++; return { threadId: id, messages: bodies[id] || [] }; },
  deleteCalendarEvent: async (owner, id) => { calls.del.push(`${owner}:${id}`); return true; },
} });
mock.module(S("salesforce.js"), { namedExports: {
  describeOpportunity: async () => ({ fields: [
    { name: "StageName", updateable: true, type: "picklist", picklistValues: [{ value: "01_初回", label: "01_初回", active: true }, { value: "99_失注", label: "SS99：失注", active: true }] },
    { name: "Loss_Reason__c", updateable: true, type: "picklist", picklistValues: [{ value: "ニーズ・優先度不足", active: true }] },
    { name: "Loss_Reason1__c", updateable: true, type: "picklist", picklistValues: [{ value: "初回商談リスケ", active: true }, { value: "その他", active: true }] },
    { name: "order_date__c", updateable: true, type: "date", label: "受失注日" },
    { name: "LostOpp_nextactiondate__c", updateable: true, type: "date", label: "失注後次回アクション日" },
    { name: "order_reason_detail__c", updateable: true, type: "textarea", label: "受失注理由詳細" }] }),
  updateOpportunity: async (owner, id, fields) => { if (oppFail) throw new Error("FIELD_CUSTOM_VALIDATION_EXCEPTION: ATS利用状況を入れてください"); calls.opp.push({ owner, id, fields }); },
  postChatter: async (owner, id, text) => { calls.chatter.push(text); },
} });
mock.module(S("chat.js"), { namedExports: { notifyPerson: async (to, text) => { calls.notify.push({ to, text }); return { ok: true }; } } });

const { ensureMcApoReply, registerMcApoReply, markReplyDone } = await import(S("mcaporeply.js"));

// ---- 表（本番の mc_call_logs・mc_call_leads のうち、使う列だけ）----
await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, sf_lead_id TEXT, src TEXT);
  CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, apo_at TIMESTAMPTZ, apo_flow JSONB, sf_launch JSONB, created_at TIMESTAMPTZ DEFAULT now());`);
await ensureMcApoReply((sql) => db.query(sql));
await ensureMcApoReply((sql) => db.query(sql));   // 2回目の起動でも落ちない

const IN = "intern@neo-career.co.jp", IN2 = "intern2@neo-career.co.jp", FS = "fs@neo-career.co.jp", ADM = "boss@neo-career.co.jp";
const H = 3600e3, now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const flow = (from, to, extra = {}) => ({ fs: { email: FS, name: "FS太郎" }, mail: { ok: true, sent: true, from, to, at: iso(now - 24 * H) },
  isEv: { ok: true, id: "ev-is", owner: from, cal: "primary" }, fsEv: { ok: true, id: "ev-fs", owner: FS, cal: "primary" }, ...extra });
await db.query(`INSERT INTO mc_call_leads (company, sf_lead_id) VALUES ('山田商事','00Q1'),('佐藤工業','00Q2'),('鈴木建設','00Q3')`);
const apoAt1 = now + 5 * 24 * H;
await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, apo_at, apo_flow, sf_launch, created_at) VALUES
  (1, $1, 'apo', $3, $4, NULL, $7), (2, $2, 'apo', $5, $6, '{"ok":true,"oppId":"006A","url":"https://sf/006A"}', $7),
  (3, $1, 'apo', $9, $8, '{"ok":true,"oppId":"006B"}', $7)`,
  [IN, IN2, iso(apoAt1), flow(IN, "yamada@kaisha.co.jp"), iso(now + 6 * 24 * H), flow(IN2, "sato@kogyo.jp"), iso(now - 25 * H), flow(IN, "suzuki@kensetsu.jp"), iso(now - 48 * H)]);

// ---- Gmail の中身（取った人ごとに、先方からの返信が1通ずつ）----
const jst = (ms) => new Date(ms).toUTCString();
const newDay = new Date(apoAt1 + 24 * H); const md = `${new Date(newDay.getTime() + 9 * H).getUTCMonth() + 1}月${new Date(newDay.getTime() + 9 * H).getUTCDate()}日`;
threadsOf = (owner) => owner === IN ? [{ threadId: "t1", messages: [
  { id: "s1", from: `インターン <${IN}>`, to: "yamada@kaisha.co.jp", cc: FS, date: jst(now - 24 * H) },
  { id: "r1", from: "山田 <yamada@kaisha.co.jp>", to: IN, cc: FS, date: jst(now - 2 * H), snippet: "急な予定が…" }] }]
  : owner === IN2 ? [{ threadId: "t2", messages: [
    { id: "s2", from: IN2, to: "sato@kogyo.jp", date: jst(now - 24 * H) },
    { id: "r2", from: "佐藤 <sato@kogyo.jp>", to: IN2, date: jst(now - 1 * H), snippet: "延期" }] }] : [];
bodies = {
  t1: [{ id: "r1", subject: "Re: 【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）", body: `急な予定が入り、${md} 15時に変更いただけないでしょうか。\n\n2026年12月2日(水) 10:00 インターン <\n${IN}>:\n> 前の本文` }],
  t2: [{ id: "r2", subject: "Re: 【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）", body: "社内の都合により、一旦延期とさせてください。落ち着きましたら改めてご連絡いたします。" }],
};

// ---- 偽の app（express の代わり）----
const routes = {};
const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
const guard = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } };
const names = new Map([[IN, "インターン"], [IN2, "インターン2"], [FS, "FS太郎"], [ADM, "管理者"]]);
let launched = 0;
registerMcApoReply(app, { guard, isAdmin: (req) => req.user === ADM, me: (req) => req.user, sfActor: async (req) => req.user, nameMap: async () => names,
  dayText: (d) => new Date(d).toISOString().slice(5, 16), sfLaunch: async () => { launched++; return { ok: true, oppId: "006C" }; } });
async function call(method, p, user, { params = {}, query = {}, body = {} } = {}) {
  const key = Object.keys(routes).find((k) => { const [m, rp] = k.split(" "); if (m !== method) return false; const re = new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`); return re.test(p); });
  assert.ok(key, `${method} ${p} がない`);
  const rp = key.split(" ")[1]; const names2 = [...rp.matchAll(/:(\w+)/g)].map((m) => m[1]); const vals = new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).exec(p).slice(1);
  names2.forEach((n, i) => { params[n] = vals[i]; });
  let status = 200, out = null;
  const res = { status: (s) => { status = s; return res; }, json: (j) => { out = j; return res; } };
  await routes[key]({ user, params, query, body }, res);
  return { status, ...out };
}

// 1) 取った人が開く：自分のアポの返信だけ・日程変更の見立てと候補の日時
let r = await call("GET", "/api/mccall/apo-replies", IN, { query: { days: "30" } });
assert.equal(r.status, 200);
assert.deepEqual(r.items.map((x) => [x.logId, x.kind]), [[1, "change"]], "自分のアポの返信だけ");
const nd = new Date(newDay.getTime() + 9 * H);
assert.deepEqual(r.items[0].cands.map((c) => [c.at, c.hasTime]), [[new Date(Date.UTC(nd.getUTCFullYear(), nd.getUTCMonth(), nd.getUTCDate(), 15 - 9)).toISOString(), true]], "返信の「○月○日 15時」が候補");
assert.ok(!/前の本文/.test(r.items[0].text), "引用は外す");
assert.ok(r.items[0].gmail.includes("#all/t1"), "Gmail の持ち主には Gmail のリンク");
assert.deepEqual(calls.search.map((c) => c.owner), [IN], "見に行くのは見えるアポを送った人の Gmail だけ");
assert.match(calls.search[0].q, /from:yamada@kaisha\.co\.jp/); assert.match(calls.search[0].q, /お打ち合わせ日程について/);
assert.ok(!calls.search[0].q.includes("suzuki"), "商談が過ぎたアポ（記録3）は探さない");
console.log("ok 取った人は自分のアポの返信だけ・日程変更の見立て");

// 2) 3分以内にもう一度開いても、Gmail は見に行かない（返信の読み直しも無い）
const t0 = calls.thread;
r = await call("GET", "/api/mccall/apo-replies", IN, { query: { days: "30" } });
assert.equal(calls.search.length, 1); assert.equal(calls.thread, t0); assert.equal(r.items.length, 1);
// FS は担当のアポを全部見られる（FS の Gmail ではなく、送った人の Gmail を見る）
r = await call("GET", "/api/mccall/apo-replies", FS, { query: { days: "30" } });
assert.deepEqual(r.items.map((x) => [x.logId, x.kind]), [[1, "change"], [2, "resched"]]);
assert.equal(r.items[0].gmail, "", "FS には取った人の Gmail のリンクを出さない");
console.log("ok 3分は同じ Gmail を見に行かない・FS は担当のアポの返信が見える");

// 3) 見えない人は「確認した」にできない／見える人はできる・戻せる
const rid2 = r.items[1].id, rid1 = r.items[0].id;
assert.equal((await call("POST", `/api/mccall/apo-replies/${rid1}/done`, IN2, { body: { how: "seen" } })).status, 403);
assert.equal((await call("POST", `/api/mccall/apo-replies/${rid1}/done`, IN, { body: { how: "seen" } })).status, 200);
assert.equal((await db.query(`SELECT done FROM mc_apo_replies WHERE id=$1`, [rid1])).rows[0].done, "seen");
await call("POST", `/api/mccall/apo-replies/${rid1}/done`, IN, { body: { how: "" } });
assert.equal((await db.query(`SELECT done FROM mc_apo_replies WHERE id=$1`, [rid1])).rows[0].done, null, "未対応に戻せる");
assert.equal(await markReplyDone(rid1, 999, "change", IN), false, "別のアポの返信は変えない");
assert.equal(await markReplyDone(rid1, 1, "change", IN), true);
console.log("ok 確認した・未対応に戻す・日程を変えた印");

// 4) SF に断られたら、予定も記録も変えない
oppFail = true;
r = await call("POST", "/api/mccall/logs/2/apo-lose", IN2, { body: { replyId: rid2 } });
assert.equal(r.status, 409); assert.equal(r.sfFailed, true); assert.match(r.error, /ATS利用状況/);
assert.equal(calls.del.length, 0); assert.equal(calls.notify.length, 0);
assert.equal((await db.query(`SELECT apo_flow->'lost' AS l FROM mc_call_logs WHERE id=2`)).rows[0].l, null);
console.log("ok SF に断られたら何も変えない");

// 5) リスケ失注：SF を失注（理由：初回商談リスケ・所有者は変えない）・予定を2つ消す・FS に知らせる・返信をリスケ失注にした印
oppFail = false;
assert.equal((await call("POST", "/api/mccall/logs/2/apo-lose", IN, { body: {} })).status, 403, "ほかの人のアポは失注にできない");
r = await call("POST", "/api/mccall/logs/2/apo-lose", IN2, { body: { replyId: rid2 } });
assert.equal(r.status, 200); assert.equal(r.sf.oppId, "006A");
const f = calls.opp[0].fields;
assert.equal(f.StageName, "99_失注"); assert.equal(f.Loss_Reason__c, "ニーズ・優先度不足"); assert.equal(f.Loss_Reason1__c, "初回商談リスケ");
assert.ok(f.order_date__c && f.LostOpp_nextactiondate__c); assert.match(f.order_reason_detail__c, /リスケ/); assert.ok(!("OwnerId" in f), "所有者は変えない");
assert.deepEqual(calls.del.sort(), [`${FS}:ev-fs`, `${IN2}:ev-is`]);
assert.equal(calls.notify.length, 1); assert.equal(calls.notify[0].to, FS); assert.match(calls.notify[0].text, /リスケ失注/); assert.match(calls.notify[0].text, /メールの返信/);
const lf = (await db.query(`SELECT apo_flow FROM mc_call_logs WHERE id=2`)).rows[0].apo_flow;
assert.equal(lf.lost.why, "リスケ失注"); assert.equal(lf.lost.replyId, rid2); assert.equal(lf.isEv.deleted, true); assert.equal(lf.mail.sent, true, "ほかの鍵は残す");
assert.equal((await db.query(`SELECT done FROM mc_apo_replies WHERE id=$1`, [rid2])).rows[0].done, "resched");
r = await call("POST", "/api/mccall/logs/2/apo-lose", IN2, { body: {} });
assert.equal(r.same, true, "2回押しても2回失注にしない"); assert.equal(calls.opp.length, 1);
console.log("ok リスケ失注（SF・予定・FS への知らせ・記録）");

// 6) SF がまだ立ち上がっていなければ先に立ち上げてから失注に。SF は手で、なら SF を触らない。FS 本人が押したら FS には送らない
r = await call("POST", "/api/mccall/logs/1/apo-lose", FS, { body: {} });
assert.equal(launched, 1); assert.equal(calls.opp[1].id, "006C"); assert.equal(calls.notify.length, 1, "FS 本人が押したら FS には送らない");
await db.query(`UPDATE mc_call_logs SET apo_flow = apo_flow - 'lost' WHERE id=1`);
r = await call("POST", "/api/mccall/logs/1/apo-lose", IN, { body: { skipSf: true } });
assert.equal(r.status, 200); assert.equal(calls.opp.length, 2, "SF は手で：SF を触らない");
assert.match(calls.notify[1].text, /手で失注/);
// リスケ失注にしたアポは、もう返信を探さない
calls.search.length = 0;
await call("GET", "/api/mccall/apo-replies", ADM, { query: { days: "30" } });
assert.equal(calls.search.length, 0, "失注にしたアポ・過ぎたアポだけなら Gmail を見に行かない");
console.log("ok まだの SF は立ち上げてから・SF は手で・失注にしたら探さない");

// 7) 重さ：管理者がアポ500件（30人が送ったもの）を開く。Gmail は30人分を4人ずつ（偽物はすぐ返す）
await db.query(`DELETE FROM mc_call_logs`);
for (let i = 0; i < 500; i++) {
  const who = `p${i % 30}@neo-career.co.jp`;
  await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, apo_at, apo_flow, created_at) VALUES (1, $1, 'apo', $2, $3, $4)`,
    [who, iso(now + (i % 20) * 24 * H), flow(who, `c${i}@ex${i}.jp`), iso(now - 30 * H)]);
}
threadsOf = () => [];
calls.search.length = 0;
// PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では起きない）。全体の時間で見る
await perf("管理者がアポ500件・30人分の返信を読む（初回は Gmail 30人）", () => call("GET", "/api/mccall/apo-replies", ADM, { query: { days: "30" } }), { ms: 1500, block: 1500, runs: 1 });
assert.equal(new Set(calls.search.map((c) => c.owner)).size, 30); assert.ok(calls.search.every((c) => (c.q.match(/from:/g) || []).length <= 20), "先方のアドレスは20件ずつ");
const n0 = calls.search.length;
await perf("2回目（3分以内。Gmail を見に行かない）", () => call("GET", "/api/mccall/apo-replies", ADM, { query: { days: "30" } }), { ms: 500, block: 500 });
assert.equal(calls.search.length, n0);
console.log("all ok");
process.exit(0);
