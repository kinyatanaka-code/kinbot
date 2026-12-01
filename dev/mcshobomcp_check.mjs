// kinbot のコネクタの MOCHICALL 管理の道具（server/mcshobomcp.js・2026-11-30 Item 17）の確かめ。
//   使い方：デモ環境を起動してから  node dev/mcshobomcp_check.mjs [ポート（既定 8200）]
//   見ること：管理者以外は断る／道具の数が画面の API と同じ／名簿の登録は「名前で1人だけ当たった行」だけ／電話・メールを返さない
import assert from "node:assert/strict";
import { hideAll } from "../server/mcshobomcp.js";

const base = `http://localhost:${process.argv[2] || 8200}`;
const ADMIN = { email: "kanri@demo.local", password: "demo-pass-1" };
const INTERN = { email: "intern1@demo.local", password: "demo-pass-1" };
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };

async function login(u) {
  const r = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(u) });
  const c = (r.headers.get("set-cookie") || "").split(";")[0]; assert.ok(c, `${u.email} でログインできません`); return c;
}
const api = async (cookie, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
let rid = 1;
async function tool(cookie, name, args = {}, path = "/mcp") {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ jsonrpc: "2.0", id: rid++, method: "tools/call", params: { name, arguments: args } }) });
  const j = await r.json(); const c = j.result || {}; const text = ((c.content || [])[0] || {}).text || "";
  return { isError: !!c.isError, text, data: c.isError ? null : JSON.parse(text) };
}
const NAMES = ["mochicall_fill_stats", "mochicall_mql", "mochicall_sf_launch_trial", "mochicall_usage", "mochicall_people", "mochicall_flow"];
const MAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?<![\w.:-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\w.:-])/;

// ---- 伏せる仕組み（サーバーなしで見る） ----
await t("電話・メールを伏せ、社員のメールは名前に、数を持つ person の項目は残す", async () => {
  const nm = new Map([["a@x.co.jp", "山田"]]);
  const v = hideAll({ who: "a@x.co.jp", note: "b@y.com に送る 03-1234-5678", phone: "090-1111-2222", person: "佐藤", by: { person: [1, 2, 3, 4] }, at: "2026-11-30T01:23:45.000Z", d: "2026-11-30" }, nm);
  assert.equal(v.who, "山田"); assert.ok(!MAIL.test(v.note) && !PHONE.test(v.note)); assert.equal(v.phone, undefined); assert.equal(v.person, undefined);
  assert.deepEqual(v.by.person, [1, 2, 3, 4]); assert.equal(v.at, "2026-11-30T01:23:45.000Z"); assert.equal(v.d, "2026-11-30");
});

const admin = await login(ADMIN);
const intern = await login(INTERN);
//   ふつうの kinbot の人（インターンでも架電の管理者でもない）。インターンはコネクタの入口で止まるので、道具の中の断りはこの人で見る
const PLAIN = { email: "ippan@demo.local", password: "demo-pass-1", displayName: "一般確認" };
await fetch(base + "/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(PLAIN) }).catch(() => {});
const plain = await login(PLAIN);

await t("道具の一覧に6つが出る（kinbot のコネクタ・SHOBO のコネクタの両方）", async () => {
  for (const p of ["/mcp", "/shobo/mcp"]) {
    const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", cookie: admin }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const names = ((await r.json()).result.tools || []).map((x) => x.name);
    for (const k of NAMES) assert.ok(names.includes(k), `${p} に ${k} がありません`);
  }
});
await t("管理者以外は断る（ふつうの人は道具で断る・インターンはコネクタに入れない）", async () => {
  for (const k of NAMES) {
    const r = await tool(plain, k, k === "mochicall_people" ? { action: "register", rows: [{ kind: "is", key: "x" }] } : {});
    assert.ok(r.isError && /管理者だけ/.test(r.text), `${k} が断られませんでした：${r.text.slice(0, 120)}`);
    const ri = await fetch(base + "/mcp", { method: "POST", redirect: "manual", headers: { "content-type": "application/json", cookie: intern }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: k, arguments: {} } }) });
    assert.notEqual(ri.status, 200, `インターンが ${k} を呼べました`);
  }
});
await t("充足率：画面の API と同じ数（全体・今日・リスト・切り口）", async () => {
  const a = (await api(admin, "GET", "/api/mccall/fill/stats?scope=call")).body;
  const m = (await tool(admin, "mochicall_fill_stats", {})).data;
  assert.equal(m.total.n, a.total.n); assert.deepEqual(m.total.by, a.total.by); assert.equal(m.rate, a.rate); assert.equal(m.today.n, a.today.n);
  assert.deepEqual(m.lists.map((x) => [x.id, x.n]), a.lists.map((x) => [x.id, x.n])); assert.deepEqual(m.cuts, a.cuts);
  assert.equal(m.members.length, a.members.length); assert.ok(!MAIL.test(JSON.stringify(m)), "メールが出ています");
});
await t("MQL：status・out が画面の API と同じ数。refresh は始まる", async () => {
  const s = (await api(admin, "GET", "/api/mccall/mql/status")).body; const ms = (await tool(admin, "mochicall_mql", { action: "status" })).data;
  for (const k of ["total", "unjudged", "out"]) assert.equal(ms[k], s[k], k); assert.deepEqual(ms.why, s.why);
  const o = (await api(admin, "GET", "/api/mccall/mql/out?limit=50")).body; const mo = (await tool(admin, "mochicall_mql", { action: "out" })).data;
  assert.equal(mo.out, o.out); assert.equal(mo.total, o.total); assert.deepEqual(mo.why, o.why); assert.equal(mo.rows.length, o.rows.length);
  const list = (o.rows[0] || {}).list_id;
  if (list) { const ol = (await api(admin, "GET", `/api/mccall/mql/out?list=${list}`)).body; assert.equal((await tool(admin, "mochicall_mql", { action: "out", list })).data.out, ol.out); }
  const txt = JSON.stringify(mo); assert.ok(!MAIL.test(txt) && !PHONE.test(txt), "電話かメールが出ています");
  const rf = (await tool(admin, "mochicall_mql", { action: "refresh", force: true })).data; assert.ok(rf.ok && (rf.started || rf.running));
});
await t("SF 立ち上げの試し：待たずに返る（作成中→もう一度呼ぶと結果）・止められる", async () => {
  const t0 = Date.now();
  const first = (await tool(admin, "mochicall_sf_launch_trial", { fresh: true, force: true })).data;
  assert.ok(Date.now() - t0 < 5000, `返事に ${Date.now() - t0}ms かかりました`);
  assert.ok(["作成中", "前回の結果（新しい試しを作成中）", "最新"].includes(first.state), first.state); assert.ok(first.progress && first.server);
  let m = first; for (let i = 0; i < 60 && m.state !== "最新"; i++) { await new Promise((r) => setTimeout(r, 500)); m = (await tool(admin, "mochicall_sf_launch_trial", { force: true })).data; }
  assert.equal(m.state, "最新"); assert.equal(m.progress.running, false);
  const s = (await tool(admin, "mochicall_sf_launch_trial", { stop: true })).data; assert.equal(s.stopping, false);   // 作っていないときは止めるものがない
});
await t("SF 立ち上げの試し：画面の API と同じ件数。見本は10件まで・電話とメールなし", async () => {
  const p = (await api(admin, "GET", "/api/mccall/sf-launch/plan?cached=1")).body;
  const m = (await tool(admin, "mochicall_sf_launch_trial", { force: true })).data;
  assert.equal(m.state, "最新");
  assert.equal(m.dryRun, true); assert.equal(m.targets, p.targets);
  assert.deepEqual(Object.fromEntries(m.count.map((x) => [x.k, x.n])), p.count);
  assert.deepEqual(m.needIndustry.map((x) => [x.word, x.n]), p.needIndustry.map((x) => [x.word, x.n]));
  assert.ok(m.samples.length <= 10); const txt = JSON.stringify(m); assert.ok(!MAIL.test(txt) && !PHONE.test(txt), "電話かメールが出ています");
});
await t("使われ方：画面の API と同じ", async () => {
  const q = { from: "2026-11-01", to: "2026-11-30" };
  const a = (await api(admin, "GET", `/api/mccall/usage?from=${q.from}&to=${q.to}`)).body; const m = (await tool(admin, "mochicall_usage", q)).data;
  const pick = (x) => JSON.stringify(x, (k, v) => (k === "at" || k === "ms" ? undefined : v)).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "");
  assert.equal(m.from, a.from); assert.equal(m.to, a.to);
  for (const k of Object.keys(a)) if (typeof a[k] === "number") assert.equal(m[k], a[k], k);
  for (const k of Object.keys(a)) if (Array.isArray(a[k])) assert.equal(m[k].length, a[k].length, k);
  assert.ok(pick(m).length > 0);
});
await t("流れ7段：画面の API と同じ段の数・設定。アポ確率の当たり具合も返す", async () => {
  const a = (await api(admin, "GET", "/api/mccall/flow")).body; const m = (await tool(admin, "mochicall_flow", {})).data;
  assert.equal(m.total, a.total); assert.deepEqual(m.steps, JSON.parse(JSON.stringify(a.steps))); assert.deepEqual(m.cfg, a.cfg);
  const am = (await api(admin, "GET", "/api/mccall/apo/model")).body;
  if (am.model === null) assert.equal(m.apo.note, am.note); else assert.equal(m.apo.n, am.n);
});
await t("名簿：一覧は API と同じ行・メールを出さない。登録は名前で1人だけ当たった行だけ", async () => {
  const a = (await api(admin, "GET", "/api/mccall/people")).body;
  const l = (await tool(admin, "mochicall_people", {})).data;
  assert.equal(l.rows.length, a.rows.length); assert.ok(!MAIL.test(JSON.stringify(l)), "メールが出ています");
  for (const [i, x] of a.rows.entries()) { assert.equal(l.rows[i].registered, !!x.email); assert.equal(l.rows[i].candidates, x.email ? 0 : x.guessN); }
  const one = a.rows.filter((x) => !x.email && x.guessN === 1);
  const notOne = a.rows.filter((x) => !x.email && x.guessN !== 1).slice(0, 3);
  const done = a.rows.filter((x) => x.email).slice(0, 1);
  const want = [...one.slice(0, 2), ...notOne, ...done, { kind: "is", key: "名簿に無い人" }].map((x) => ({ kind: x.kind, key: x.key }));
  console.log(`    名前で1人だけ当たる行 ${one.length}・それ以外の未登録 ${a.rows.filter((x) => !x.email && x.guessN !== 1).length}・登録済み ${a.rows.filter((x) => x.email).length}`);
  const r = (await tool(admin, "mochicall_people", { action: "register", rows: want })).data;
  assert.equal(r.done, Math.min(2, one.length)); assert.equal(r.skipped, want.length - r.done);
  const after = (await api(admin, "GET", "/api/mccall/people")).body;
  for (const x of one.slice(0, 2)) assert.equal(after.rows.find((y) => y.kind === x.kind && y.key === x.key).email, x.guess, "登録されていません");
  for (const x of notOne) assert.equal(after.rows.find((y) => y.kind === x.kind && y.key === x.key).email, "", "1人だけでない行が登録されました");
  assert.ok(!MAIL.test(JSON.stringify(r)), "メールが出ています");
  // 元に戻す（デモの名簿を汚さない）
  for (const x of one.slice(0, 2)) await api(admin, "PUT", "/api/mccall/people", { kind: x.kind, key: x.key, email: "" });
});
await t("監査ログに、だれが・どの道具を呼んだかが残る", async () => {
  //   監査ログの画面は kinbot の管理者だけなので、デモの手元 DB（PGlite・ポート＋10000）を直接読む
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${Number(process.argv[2] || 8200) + 10000}/postgres?sslmode=disable` });
  await db.connect();
  const rows = (await db.query(`SELECT actor, path, ok, action FROM mc_audit_log WHERE source='mcp' ORDER BY id DESC LIMIT 500`)).rows; await db.end();
  for (const k of NAMES) assert.ok(rows.some((x) => x.path === k && x.ok && /kanri/.test(x.actor) && x.action), `${k} が監査ログにありません`);
  assert.ok(rows.some((x) => x.ok === false && /ippan/.test(String(x.actor))), "断った呼び出しも残る");
});
console.log(`\n${n} 件すべて ok`);
