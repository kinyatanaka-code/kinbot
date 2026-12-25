// 自分のリスト（server/mclistopen.js）の試験（2026-12-09 福井さん「特定のユーザーにリスト管理を開放して、自分所有のリストを全件見れるように」）
//
// 何を確かめるか（DB は使わず、開いている人の表と行の読み出しを偽物に差し替えて、本物の API を動かす）：
//   A. 開いていない人は見られない（403）。開いた人は、自分の所有者の名前で絞った行だけ
//   B. 管理者でない人が who を付けても、ほかの人の行は読めない（自分の分になる）。管理者は who で見え方を確かめられる
//   C. 所有者の名前と結びつかない人には、理由を返す（空の表で黙らない）
//   D. 絞り込み・件数の上限（1回200件まで）・知らない絞り込みは「すべて」に寄せる
//   E. 行は表に出す項目だけ（BALES の中身を丸ごと渡さない）・次回アクションは終わっていない一番早いもの
//   F. 管理者の画面：候補は MOCHICALL だけの人＋もう開いている人。管理者でない人は 403。変なメールは 400
//   G. 重さ：200件の形づくり・300人の候補の一覧が Node を止めない
//
// 使い方：node dev/mclistopen_test.mjs
import assert from "node:assert/strict";
import { registerMcListOpen, shapeRow, nextAt } from "../server/mclistopen.js";
import { perf, rowsOf as makeRows } from "./mcperf.mjs";

// 偽物の app（登録された道を覚えて、あとで呼ぶ）
function fakeApp() {
  const routes = new Map();
  const add = (m) => (p, h) => routes.set(`${m} ${p}`, h);
  return { routes, get: add("GET"), put: add("PUT") };
}
async function call(app, m, p, { user = "", admin = false, query = {}, body = {} } = {}) {
  const h = app.routes.get(`${m} ${p}`); assert.ok(h, `${m} ${p} が登録されていません`);
  let code = 200, out = null;
  const res = { status(c) { code = c; return res; }, json(j) { out = j; return res; } };
  await h({ user, query, body, isAdminFlag: admin }, res);
  return { code, out };
}
const guard = (fn) => async (req, res) => { if (!req.user) return res.status(401).json({ error: "ログインしてください" }); await fn(req, res); };
const isAdmin = (req) => !!req.isAdminFlag;
const adminOnly = (fn) => guard(async (req, res) => { if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけ" }); await fn(req, res); });

function setup({ open = [], owners = {}, interns = [], names = null, mc = new Map(), blindAttempts = null } = {}) {
  const opened = new Set(open);
  const store = { list: async () => opened, set: async (e, on) => { if (on) opened.add(e); else opened.delete(e); } };
  const calls = [];
  const rowsOf = async (listKey, o) => { calls.push({ listKey, ...o });
    const rows = makeRows(Math.min(o.limit, 3), (i) => ({ __k: `r${i}`, __l: listKey, companyName: `${o.val}の会社${i}`, operatorName: "ほかの人", secretMemo: "渡さない" }));
    return { total: 1234, rows }; };
  const nm = names || new Map([["a@x.jp", "インターンA"], ["b@x.jp", "インターンB"], ["s@x.jp", "社員S"]]);
  const app = fakeApp();
  registerMcListOpen(app, { guard, adminOnly, isAdmin, isMcIntern: async (e) => interns.includes(e), nameMap: async () => nm, blindAttempts,
    ownerOf: async (u) => ({ listKey: "bales:main", col: "operatorName", name: owners[u] || "" }), store, rowsOf,
    callsOf: async (rows) => new Map(rows.map((r) => [`${r.__l}|${r.__k}`, mc.get(r.__k)]).filter((x) => x[1])),
    srcsOf: async (lk, o) => { calls.push({ srcs: true, listKey: lk, ...o }); return [{ v: "CRM", n: 12 }, { v: "-", n: 3 }]; } });
  return { app, calls, opened };
}

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log("ok", name); };

await t("A. 開いていない人は 403・開いた人は自分の名前で絞る", async () => {
  const { app, calls } = setup({ open: ["a@x.jp"], owners: { "a@x.jp": "大沢 瑛太", "b@x.jp": "佐藤" } });
  const no = await call(app, "GET", "/api/mccall/my-list", { user: "b@x.jp" });
  assert.equal(no.code, 403); assert.match(no.out.error, /管理者/); assert.equal(calls.length, 0, "403 のときは行を読まない");
  const me = await call(app, "GET", "/api/mccall/list-open/me", { user: "b@x.jp" }); assert.equal(me.out.listed, false);
  const yes = await call(app, "GET", "/api/mccall/my-list", { user: "A@X.JP" });   // メールの大文字小文字は気にしない
  assert.equal(yes.code, 200); assert.equal(yes.out.owner, "大沢 瑛太"); assert.equal(yes.out.total, 1234);
  assert.deepEqual([calls[0].col, calls[0].val, calls[0].listKey], ["operatorName", "大沢 瑛太", "bales:main"]);
  assert.ok(yes.out.rows.every((r) => r.company.startsWith("大沢 瑛太")));
  const me2 = await call(app, "GET", "/api/mccall/list-open/me", { user: "a@x.jp" }); assert.equal(me2.out.listed, true); assert.equal(me2.out.open, true);
  const anon = await call(app, "GET", "/api/mccall/my-list", {}); assert.equal(anon.code, 401);
});

await t("B. 管理者でない人の who は効かない・管理者は who で見え方を確かめられる", async () => {
  const { app, calls } = setup({ open: ["a@x.jp"], owners: { "a@x.jp": "大沢 瑛太", "b@x.jp": "佐藤" } });
  const r = await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { who: "b@x.jp" } });
  assert.equal(r.out.owner, "大沢 瑛太"); assert.equal(calls.at(-1).val, "大沢 瑛太");
  const ad = await call(app, "GET", "/api/mccall/my-list", { user: "s@x.jp", admin: true, query: { who: "b@x.jp" } });
  assert.equal(ad.code, 200, "管理者は開いていない人の見え方も確かめられる"); assert.equal(calls.at(-1).val, "佐藤");
});

await t("C. 所有者の名前と結びつかない人には理由を返す", async () => {
  const { app, calls } = setup({ open: ["a@x.jp"] });
  const r = await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp" });
  assert.equal(r.code, 200); assert.equal(r.out.total, 0); assert.match(r.out.why, /名簿/); assert.equal(calls.length, 0, "名前が無いのに全件を読まない（val が空＝未割り振りの全件になってしまう）");
});

await t("D. 絞り込み・上限・ページ", async () => {
  const { app, calls } = setup({ open: ["a@x.jp"], owners: { "a@x.jp": "A" } });
  await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { stg: "followup", limit: "99999", offset: "200", q: "  東京  ", sort: "apo" } });
  assert.deepEqual([calls[0].stg, calls[0].limit, calls[0].offset, calls[0].q, calls[0].sort], ["followup", 200, 200, "東京", "apo"]);
  await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { stg: "mcuser", limit: "-5", offset: "-3", sort: "x" } });
  assert.deepEqual([calls[1].stg, calls[1].limit, calls[1].offset, calls[1].sort], ["", 1, 0, ""], "知らない絞り込みは「すべて」・件数は1以上");
  for (const s of ["today", "archive"]) { await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { stg: s } }); assert.equal(calls.at(-1).stg, s); }
});

await t("E. 行は表に出す項目だけ・次回アクション", async () => {
  const now = Date.parse("2026-12-09T03:00:00Z");
  const r = shapeRow({ __k: "k1", __l: "L", companyName: "株式会社テスト", personalTel: "090", targetName: "山田", lastLeadStageName: "ジャッジ",
    callResult: "不在", lastActivityAt: "2026-12-01T01:00:00Z", lastActivityComment: "あ".repeat(500), "leadSources.0.name": "展示会", __apo: 0.031,
    operatorName: "ほかの人", "nextActions.0.reservedAt": "2026-12-20T01:00:00Z", "nextActions.1.reservedAt": "2026-12-12T01:00:00Z",
    "nextActions.2.reservedAt": "2026-12-10T01:00:00Z", "nextActions.2.isDone": "true", "nextActions.3.reservedAt": "2025-01-01T00:00:00Z" }, now);
  assert.deepEqual(Object.keys(r).sort(), ["apo", "company", "email", "k", "l", "lastAt", "lastNote", "next", "person", "pos", "result", "sfStatus", "src", "stage", "tel", "tries"].sort());
  assert.equal(r.tel, "090", "会社の電話が無ければ担当者の電話"); assert.equal(r.lastNote.length, 201, "コメントは200字で切る");
  assert.equal(r.next, "2026-12-12T01:00:00Z", "終わったもの・90日より前のものは見ない");
  assert.equal(nextAt({}, now), ""); assert.equal(shapeRow({ company_name: "スネーク" }, now).company, "スネーク");
  const { app } = setup({ open: ["a@x.jp"], owners: { "a@x.jp": "A" } });
  const out = await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp" });
  assert.ok(!JSON.stringify(out.out).includes("渡さない") && !JSON.stringify(out.out).includes("ほかの人"), "ほかの項目は返さない");
});

await t("F. 管理者の画面：候補・開く/閉じる・ガード", async () => {
  const { app, opened } = setup({ open: ["gone@x.jp"], interns: ["a@x.jp", "b@x.jp"] });
  const no = await call(app, "GET", "/api/mccall/list-open", { user: "a@x.jp" }); assert.equal(no.code, 403);
  const noPut = await call(app, "PUT", "/api/mccall/list-open", { user: "a@x.jp", body: { email: "a@x.jp", open: true } }); assert.equal(noPut.code, 403); assert.ok(!opened.has("a@x.jp"));
  const l = await call(app, "GET", "/api/mccall/list-open", { user: "s@x.jp", admin: true });
  assert.deepEqual(l.out.people.map((p) => [p.email, p.open]), [["gone@x.jp", true], ["a@x.jp", false], ["b@x.jp", false]], "開いている人が先・社員は出さない・名前が無くなった人も閉じられるよう出す");
  const put = await call(app, "PUT", "/api/mccall/list-open", { user: "s@x.jp", admin: true, body: { email: " B@X.JP ", open: true } });
  assert.equal(put.code, 200); assert.ok(opened.has("b@x.jp"));
  await call(app, "PUT", "/api/mccall/list-open", { user: "s@x.jp", admin: true, body: { email: "b@x.jp", open: false } }); assert.ok(!opened.has("b@x.jp"));
  for (const bad of ["", "abc", "a b@x.jp", "a@b@"]) { const r = await call(app, "PUT", "/api/mccall/list-open", { user: "s@x.jp", admin: true, body: { email: bad, open: true } }); assert.equal(r.code, 400, `「${bad}」は断る`); }
  const sIn = await call(app, "PUT", "/api/mccall/list-open", { user: "s@x.jp", admin: true, body: { email: "sato@x.jp", open: true } }); assert.equal(sIn.code, 200, "英字の s を含むメールも通す（12/7 の取りこぼしと同じ形）");
});

await t("G. 重さ", async () => {
  const now = Date.now();
  const big = makeRows(200, (i) => { const r = { __k: "k" + i, companyName: "会社" + i, lastActivityComment: "x".repeat(800) };
    for (let j = 0; j < 30; j++) { r[`nextActions.${j}.reservedAt`] = new Date(now + j * 864e5).toISOString(); r[`nextActions.${j}.isDone`] = j % 2 ? "true" : "false"; } return r; });
  await perf("200件（次回アクション30個ずつ）を表の形にする", () => big.map((r) => shapeRow(r, now)), { ms: 50 });
  const names = new Map(makeRows(300, (i) => [`u${i}@x.jp`, `人${i}`]));
  const { app } = setup({ names, interns: [...names.keys()].filter((_, i) => i % 3 === 0), open: [...names.keys()].slice(0, 30) });
  await perf("300人から候補の一覧を作る", () => call(app, "GET", "/api/mccall/list-open", { user: "s@x.jp", admin: true }), { ms: 50 });
});

await t("H. SF から取り込んだ行は MOCHICALL の記録と SF の状況で埋める・リードソースで絞る（2026-12-18 白紙の直し）", async () => {
  const now = Date.parse("2026-12-18T03:00:00Z");
  // SF の主のリストの行：BALES のステージ・架電結果・活動の項目が無く、status（SF の状況）・email・position・leadSource だけがある
  const sfRow = { __k: "00Q2r000001b5XcEAI", __l: "sf:main", companyName: "あいち農協", companyTel1: "0566", targetName: "黒田", status: "未対応", email: "k@x.jp", position: "人事部長", leadSource: "アウトバウンド", __apo: 0.0012 };
  const blank = shapeRow(sfRow, now);
  assert.equal(blank.sfStatus, "未対応"); assert.equal(blank.email, "k@x.jp"); assert.equal(blank.pos, "人事部長"); assert.equal(blank.src, "アウトバウンド", "leadSources.0.name が無ければ leadSource");
  assert.equal(blank.result, ""); assert.equal(blank.tries, null, "MOCHICALL のリードが無ければ回数は null（画面は未架電）");
  const mc = { last_outcome: "absent", last_at: "2026-12-17T01:00:00Z", next_at: "2026-12-19T00:00:00Z", attempts: 3, done: false, memo: "午後なら在席" };
  const full = shapeRow(sfRow, now, mc);
  assert.equal(full.result, "担当者不在"); assert.equal(full.tries, 3); assert.equal(full.lastAt, "2026-12-17T01:00:00.000Z"); assert.equal(full.next, "2026-12-19T00:00:00.000Z"); assert.equal(full.lastNote, "午後なら在席");
  assert.equal(shapeRow(sfRow, now, { ...mc, done: true }).next, "", "終わったリードの次の日時は出さない");
  assert.equal(shapeRow({ ...sfRow, callResult: "不在", lastActivityComment: "BALES" }, now, { attempts: 0 }).result, "不在", "MOCHICALL に結果が無ければ BALES の値");
  // API：ページの行に MOCHICALL の記録が付く
  const { app, calls } = setup({ open: ["a@x.jp"], owners: { "a@x.jp": "A" }, mc: new Map([["r0", mc]]) });
  const out = await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp" });
  assert.equal(out.out.rows[0].result, "担当者不在"); assert.equal(out.out.rows[1].result, "");
  // 絞り込み：リードソース。空なら渡さない（今までの読み方のまま）
  await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { src: "CRM|-" } }); assert.equal(calls.at(-1).src, "CRM|-");
  await call(app, "GET", "/api/mccall/my-list", { user: "a@x.jp", query: { src: "" } }); assert.ok(!("src" in calls.at(-1)));
  // 過去の履歴を伏せる人には、ほかの人のメモ・回数を出さない。決まりを読めないときも出さない側に倒す
  const seen = []; const bl = (f) => setup({ open: ["a@x.jp"], owners: { "a@x.jp": "A" }, mc: new Map([["r0", { ...mc }]]), blindAttempts: f }).app;
  const hid = await call(bl(async (rows, u) => { seen.push(u); for (const r of rows) { r.attempts = 0; r.memo = ""; } }), "GET", "/api/mccall/my-list", { user: "a@x.jp" });
  assert.deepEqual(seen, ["a@x.jp"]); assert.equal(hid.out.rows[0].tries, 0); assert.equal(hid.out.rows[0].lastNote, ""); assert.equal(hid.out.rows[0].result, "担当者不在", "前回の結果・日時は出す（ほかの画面と同じ）");
  const ng = await call(bl(async () => { throw new Error("DB"); }), "GET", "/api/mccall/my-list", { user: "a@x.jp" }); assert.equal(ng.code, 200); assert.ok(!JSON.stringify(ng.out).includes("午後なら在席"));
  // 選択肢：その人の所有者の名前でリードソースを数える。開いていない人は 403
  const o = await call(app, "GET", "/api/mccall/my-list/opts", { user: "a@x.jp" });
  assert.deepEqual(o.out.srcs.map((x) => x.v), ["CRM", "-"]);
  assert.equal(calls.at(-1).val, "A");
  assert.equal((await call(app, "GET", "/api/mccall/my-list/opts", { user: "b@x.jp" })).code, 403);
});

console.log(`\n${ok} 件すべて ok`);
