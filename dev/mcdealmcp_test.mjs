// コネクタから配る・グループ・記録を動かす道具（server/mcdealmcp.js）の試験（2026-12-21 福井さん）
//
// 確かめること：
//   ・人の指定（メール・名前・名前の頭）で1人に決まる。2人に当たる名前・いない人は止める（別の人に配らない）
//   ・担当の付け替えは、追いかけ・資料送付・営業フォロー・リスト管理でナーチャリングの会社・閉じたリストを外す
//   ・グループから配った会社は、割り振り（取り消した分は除く）と今日の分に入れた分（止めた分は除く）で、配った日より後の記録だけ付ける
//   ・既定は下見：confirm が無ければ API の書く道（run・moves/direct・log）を呼ばない
//   ・重さ：付け替えの見分け 300社・グループの会社 3万社の表で、全体の時間で見る（PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る。止まった上限は広げる）
// 使い方：MCCALL_TEST_PGLITE=<PGlite の場所> node --experimental-test-module-mocks dev/mcdealmcp_test.mjs
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { perf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const S = (p) => pathToFileURL(path.join(ROOT, p)).href;
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK ", name); } catch (e) { ng++; console.log("NG ", name, "\n   ", e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n    ") : e); } };

const PGL = process.env.MCCALL_TEST_PGLITE || "";
let db = null;
if (PGL && fs.existsSync(path.join(PGL, "node_modules/@electric-sql/pglite"))) {
  const req = createRequire(path.join(PGL, "package.json"));
  const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
  db = new PGlite();
}
const pool = { query: (s, p) => db.query(s, p), connect: async () => ({ query: (s, p) => db.query(s, p), release() {} }) };
const USERS = [{ email: "iwanami@t", name: "岩浪 大己" }, { email: "iwata@t", name: "岩田 花子" }, { email: "kang@t", name: "姜 慈賢" }, { email: "admin@t", name: "福井聖" }];
const realDb = await import(S("server/db.js") + "?real=1");
mock.module(S("server/db.js"), { namedExports: { ...realDb, dbPool: () => (db ? pool : null), listUsers: async () => USERS } });
const M = await import(S("server/mcdealmcp.js"));

// 画面の API の偽物：呼ばれた道を控える（書く道が下見で呼ばれていないかを見る）
const calls = [];
globalThis.__mcCallApi = async (method, p, from, opt = {}) => {
  calls.push({ method, p, body: opt.body, as: opt.as || "" });
  if (p === "/api/mccall/flow/assign/preview") return { ok: true, token: "tk1", placed: 3, per: [] };
  if (p === "/api/mccall/flow/push/preview") return { ok: true, token: "tk2", placed: 2, per: [{ sel: true, email: "iwanami@t" }, { sel: false }] };
  if (p === "/api/mccall/leads/:id/log") return { ok: true, logId: 999 };
  return { ok: true, items: [] };
};
const req = { user: "admin@t" };
const nm = new Map(USERS.map((u) => [u.email, u.name]));
const wrote = () => calls.filter((c) => /\/run$|moves\/direct|\/log$|apo-proxy|\/undo$|\/stop$|cuts\/saved$/.test(c.p) && c.method === "POST");

await t("personOf：メール・名前（空白なし）・名前の頭で1人に決まる", async () => {
  assert.equal(M.personOf("kang@t", nm).email, "kang@t");
  assert.equal(M.personOf("姜慈賢", nm).email, "kang@t");
  assert.equal(M.personOf("岩浪", nm).email, "iwanami@t");
  assert.equal(M.personOf("", nm).email, "");
});
await t("personOf：2人に当たる名前・いない人は止める", async () => {
  assert.match(M.personOf("岩", nm).err, /2人/);
  assert.match(M.personOf("山田", nm).err, /いません/);
  assert.match(M.personOf("x@y", nm).err, /見つかりません/);
});
await t("既定は下見：配る・今日に入れるは preview だけ呼び、run は呼ばない", async () => {
  calls.length = 0;
  const a = await M.dealMcpCall("mochicall_deal", { mode: "assign", group: 7, people: ["岩浪"] }, req);
  assert.equal(a.preview, true); assert.equal(a.token, "tk1");
  assert.deepEqual(calls[0].body, { src: { group: "7" }, people: ["iwanami@t"], how: "fill", choose: true });
  const b = await M.dealMcpCall("mochicall_deal", { mode: "push", group: 7, people: ["iwanami@t"] }, req);
  assert.equal(b.per.length, 1);   // 選んだ人だけ返す
  assert.equal(wrote().length, 0);
  await M.dealMcpCall("mochicall_deal", { mode: "assign", token: "tk1", confirm: true }, req);
  assert.equal(wrote().length, 1);
});
await t("今日に入れるは人を選ばないと止める（全員に入らないように）", async () => {
  await assert.rejects(() => M.dealMcpCall("mochicall_deal", { mode: "push", group: 7 }, req), /入れる人/);
});

if (!db) console.log("SKIP DB を使う試験（MCCALL_TEST_PGLITE が無い）");
else {
  await db.exec(`CREATE TABLE mc_call_lists (id INT PRIMARY KEY, closed BOOLEAN DEFAULT false, name TEXT);
    CREATE TABLE mc_call_leads (id INT PRIMARY KEY, list_id INT, company TEXT, assigned_to TEXT, dup_of INT, done BOOLEAN DEFAULT false, last_outcome TEXT,
      last_at TIMESTAMPTZ, next_at TIMESTAMPTZ, next_why TEXT, src TEXT, src_key TEXT, phone TEXT, person TEXT, sf_lead_id TEXT);
    CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, created_at TIMESTAMPTZ DEFAULT now(), caller TEXT, reach TEXT, outcome TEXT, reason TEXT, undone BOOLEAN DEFAULT false, via TEXT);
    CREATE TABLE mochica_bales_rows (seq BIGSERIAL, list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, sf JSONB, ng BOOLEAN, hot SMALLINT, prio SMALLINT, apo_p REAL,
      assign_name TEXT, assign_email TEXT, dup_of TEXT, PRIMARY KEY (list_key, row_key));
    CREATE TABLE mochica_bales_lists (list_key TEXT PRIMARY KEY, run_at TIMESTAMPTZ, name TEXT);
    CREATE TABLE mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, icp SMALLINT, band TEXT, drop TEXT, uni BOOLEAN, PRIMARY KEY (list_key, row_key));
    CREATE TABLE mc_flow_batches (id SERIAL PRIMARY KEY, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), src JSONB, items JSONB, per JSONB, undone_at TIMESTAMPTZ);
    CREATE TABLE mc_grp_push (id SERIAL PRIMARY KEY, group_id INT, at TIMESTAMPTZ DEFAULT now(), stop_at TIMESTAMPTZ, stop_by TEXT, n INT);
    CREATE TABLE mc_grp_push_rows (push_id INT, list_key TEXT, row_key TEXT);
    INSERT INTO mc_call_lists VALUES (1,false,'主'),(2,true,'閉じた');
    INSERT INTO mochica_bales_lists VALUES ('L', now(), '主');`);
  const H = "記録した人が決めた時刻";
  await db.query(`INSERT INTO mc_call_leads (id,list_id,company,assigned_to,done,last_outcome,next_at,next_why,src,src_key) VALUES
    (1,1,'ふつう','iwanami@t',false,'absent',now()+interval '1 day','自動',          'bales','L|1'),
    (2,1,'追いかけ','iwanami@t',false,'follow',now()+interval '1 day',$1,            'bales','L|2'),
    (3,1,'資料送付','iwanami@t',false,'doc_send',NULL,NULL,                          'bales','L|3'),
    (4,1,'営業フォロー','iwanami@t',false,'follow',NULL,NULL,                        'bales','L|4'),
    (5,1,'BALESでジャッジ','iwanami@t',false,'no_answer',NULL,NULL,                   'bales','L|5'),
    (6,2,'閉じた','iwanami@t',false,NULL,NULL,NULL,                                   'bales','L|6'),
    (7,1,'終わった資料送付','iwanami@t',true,'doc_send',NULL,NULL,                    'bales','L|7'),
    (8,1,'グループ外','iwata@t',false,NULL,NULL,NULL,                                 'bales','L|8')`, [H]);
  await db.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data) VALUES ('L','1','{"lastLeadStageName":"未接触"}'),('L','5','{"lastLeadStageName":"ジャッジ"}')`);

  await t("付け替えの見分け：追いかけ・資料送付・営業フォロー・リスト管理のナーチャリング・閉じたリストを外す", async () => {
    const r = new Map((await M.moveCheck([1, 2, 3, 4, 5, 6, 7])).map((x) => [x.id, x.why]));
    assert.equal(r.get(1), "");
    assert.match(r.get(2), /追いかけ/);
    assert.equal(r.get(3), "資料送付");
    assert.match(r.get(4), /営業フォロー/);
    assert.match(r.get(5), /リスト管理/);
    assert.equal(r.get(6), "閉じたリスト");
    assert.equal(r.get(7), "");   // 終わった会社の資料送付は、もうナーチャリングではない
  });
  await t("付け替え：下見は moves/direct を呼ばず、confirm で外していない会社だけ付け替える", async () => {
    calls.length = 0;
    const p = await M.dealMcpCall("mochicall_deal", { mode: "move", leads: [1, 2, 3, 4, 5, 6, 7], to: "岩田" }, req);
    assert.equal(p.preview, true); assert.equal(p.n, 2); assert.equal(p.skip.length, 5);
    assert.equal(wrote().length, 0);
    const r = await M.dealMcpCall("mochicall_deal", { mode: "move", leads: [1, 2, 3, 4, 5, 6, 7], to: "岩田", confirm: true }, req);
    assert.equal(r.moved, 2);
    assert.deepEqual(calls.filter((c) => /moves\/direct/.test(c.p)).map((c) => c.body.leadId).sort(), [1, 7]);
  });

  await db.query(`INSERT INTO mc_flow_batches (src, items, at) VALUES ('{"group":"7"}', '[{"l":"L","k":"1"},{"l":"L","k":"2"}]', now() - interval '2 day'),
    ('{"group":"7"}', '[{"l":"L","k":"3"}]', now() - interval '1 day'), ('{"group":"9"}', '[{"l":"L","k":"8"}]', now())`);
  await db.query(`UPDATE mc_flow_batches SET undone_at = now() WHERE id = 2`);
  await db.query(`INSERT INTO mc_grp_push (group_id, at) VALUES (7, now() - interval '1 day'), (7, now())`);
  await db.query(`UPDATE mc_grp_push SET stop_at = now() WHERE id = 2`);
  await db.query(`INSERT INTO mc_grp_push_rows VALUES (1,'L','4'),(2,'L','5')`);
  await db.query(`INSERT INTO mc_call_logs (lead_id, created_at, caller, reach, outcome) VALUES (1, now() - interval '3 day', 'iwanami@t', 'none', 'no_answer'),
    (1, now() - interval '1 hour', 'iwanami@t', 'person', 'reject'), (4, now(), 'iwanami@t', 'gate', 'absent')`);
  await t("グループの会社：取り消した割り振り・止めた分を除き、配った後の記録だけ付ける", async () => {
    const r = await M.dealMcpCall("mochicall_groups", { action: "companies", group: 7 }, req);
    assert.deepEqual(r.items.map((x) => x.id).sort(), [1, 2, 4]);
    const one = r.items.find((x) => x.id === 1);
    assert.equal(one.logs.length, 1); assert.equal(one.logs[0].outcome, "reject");
    assert.equal(one.assigned_to, "岩浪 大己");
  });
  await t("付け替え：group と from で選ぶ（いまの担当がその人の会社だけ）", async () => {
    const p = await M.dealMcpCall("mochicall_deal", { mode: "move", group: 7, from: "岩浪", to: "姜" }, req);
    assert.equal(p.n + p.skip.length, 3);
  });
  await t("記録を足す：下見は書かない。ほかの人の記録は as でその人にし、代理の印とメモを残す", async () => {
    calls.length = 0;
    const p = await M.dealMcpCall("mochicall_log_write", { action: "add", lead: 1, caller: "岩浪", reach: "gate", outcome: "absent" }, req);
    assert.equal(p.preview, true); assert.equal(wrote().length, 0);
    await db.query(`INSERT INTO mc_call_logs (id, lead_id, caller, reach, outcome) VALUES (999, 1, 'iwanami@t', 'gate', 'absent')`);
    await M.dealMcpCall("mochicall_log_write", { action: "add", lead: 1, caller: "岩浪", reach: "gate", outcome: "absent", confirm: true }, req);
    const c = calls.find((x) => x.p === "/api/mccall/leads/:id/log");
    assert.equal(c.as, "iwanami@t"); assert.match(c.body.memo, /代理/);
    assert.equal((await db.query(`SELECT via FROM mc_call_logs WHERE id = 999`)).rows[0].via, "proxy");
  });
  await t("記録を足す：自分の記録は as を付けない", async () => {
    calls.length = 0;
    await M.dealMcpCall("mochicall_log_write", { action: "add", lead: 1, reach: "none", outcome: "no_answer", confirm: true }, req);
    assert.equal(calls.find((x) => x.p === "/api/mccall/leads/:id/log").as, "");
  });

  // ---- 重さ ----
  const N = SCALE.leads || 30000;
  await db.query(`INSERT INTO mc_call_leads (id,list_id,company,assigned_to,src,src_key) SELECT 1000+i, 1, 'c'||i, 'iwanami@t', 'bales', 'L|r'||i FROM generate_series(1,$1) i`, [N]);
  await db.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data) SELECT 'L', 'r'||i, '{"lastLeadStageName":"未接触"}' FROM generate_series(1,$1) i`, [N]);
  await db.query(`INSERT INTO mc_flow_batches (src, items) SELECT '{"group":"11"}', jsonb_agg(jsonb_build_object('l','L','k','r'||i)) FROM generate_series(1,$1) i`, [N]);
  await t(`重さ：付け替えの見分け 300社（リード ${N}件の表）`, async () => {
    const ids = Array.from({ length: 300 }, (_, i) => 1001 + i);
    await perf("moveCheck 300社", () => M.moveCheck(ids), { ms: 2000, block: 2000 });
  });
  await t(`重さ：グループの会社 ${N}社から100件`, async () => {
    await perf("groupCompanies 100件", () => M.dealMcpCall("mochicall_groups", { action: "companies", group: 11 }, req), { ms: 3000, block: 3000 });
  });
}
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
