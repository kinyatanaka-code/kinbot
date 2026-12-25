// MOCHICALL の1人あての Chat（server/mcchat.js）の試験（2026-12-22 困ったボタン：森さん・岩浪さん「Chat で知らせられませんでした 403」）
//
// 何を確かめるか（Google・DB は偽物。本物には何も送らない）：
//   1. メールアドレスで1対1を探しに行かない（Google が必ず 403 で断るため）。アドレス帳の番号で探す
//   2. アドレス帳の許可が無くても、kinbot との1対1の一覧から名前で探せる
//   3. 同じ名前が2人・苗字だけの名簿では送らない（別の人にお客様の情報を送らないため）
//   4. 届かないときの言葉は日本語で、何をすればよいかが入っている
//   5. 重さ：30人に続けて知らせても、一覧の読み取りは1回だけ
// 使い方：node dev/mcchat_test.mjs
import assert from "node:assert/strict";
import { notifyPerson, dmOf, pickDm, registerMcChat, apoWarn, _test } from "../server/mcchat.js";
import { perf } from "./mcperf.mjs";
let pass = 0; const ok = async (n, f) => { await f(); pass++; console.log(`  ok ${n}`); };
const J = (o, status = 200) => ({ ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o) });
const DMS = [["spaces/A", "101", "餌取 鴻志"], ["spaces/B", "102", "齊藤 玲耶（MOCHICA）"], ["spaces/C", "103", "姜 慈賢"], ["spaces/D", "104", "山田 光治"], ["spaces/E", "105", "山田　光治"]];
const NAMES = { "etori@x.jp": ["餌取鴻志"], "saito@x.jp": ["斉藤玲耶"], "kang@x.jp": ["姜"], "yamada@x.jp": ["山田光治"], "new@x.jp": ["新入 太郎"] };
function setup({ scope = true, dir = {}, dms = DMS, readers = ["ope"] } = {}) {
  const c = { urls: [], posts: [], find: [], fallback: 0 };
  _test.set({ configured: () => true, appToken: async () => "app", userToken: async () => "user", readers: async () => readers, namesOf: async (e) => NAMES[e] || [],
    findDm: async (id) => { c.find.push(id); return id === "999" ? "" : `spaces/ID${id}`; }, post: async (s, t) => { c.posts.push([s, t]); }, fallback: async () => { c.fallback++; return { ok: true }; },
    fetch: async (u) => { u = String(u); c.urls.push(u);
      if (/people:search/.test(u)) { if (!scope) return J({ error: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }, 403); const q = new URL(u).searchParams.get("query"); return J({ people: dir[q] ? [{ resourceName: "people/555", emailAddresses: [{ value: "x" + q }] }, { resourceName: `people/${dir[q]}`, emailAddresses: [{ value: "old@x.jp" }, { value: q.toUpperCase() }] }] : [] }); }
      if (/v1\/spaces\?/.test(u)) return J({ spaces: dms.map((d) => ({ name: d[0] })) });
      const m = u.match(/v1\/(spaces\/[^/]+)\/members/); if (m) { const d = dms.find((x) => x[0] === m[1]); return J({ memberships: [{ member: { type: "HUMAN", name: `users/${d[1]}`, displayName: d[2] } }] }); }
      throw new Error("想定外 " + u); } });
  return c;
}
await ok("アドレス帳でメールがぴったり同じ人の番号を使う（別名のアドレスも・似たアドレスは選ばない）", async () => {
  const c = setup({ dir: { "etori@x.jp": "777" } }); assert.deepEqual(await notifyPerson("Etori@x.jp", "アポ"), { ok: true });
  assert.deepEqual(c.find, ["777"]); assert.deepEqual(c.posts, [["spaces/ID777", "アポ"]]); assert.ok(!c.urls.some((u) => /findDirectMessage/.test(u)));
});
await ok("アドレス帳の許可が無くても、1対1の一覧から名前で届く（異体字・飾りつきも）", async () => {
  const c = setup({ scope: false }); assert.equal((await notifyPerson("etori@x.jp", "a")).ok, true); assert.equal((await notifyPerson("saito@x.jp", "b")).ok, true);
  assert.deepEqual(c.posts.map((p) => p[0]), ["spaces/A", "spaces/B"]); assert.equal(c.find.length, 0);
  assert.equal(c.urls.filter((u) => /people:search/.test(u)).length, 1, "断られた連携には1時間聞きに行かない");
});
await ok("同じ名前が2人・苗字だけ・話しかけたことが無い人には送らず、日本語で理由を返す", async () => {
  const c = setup({ scope: false }); const y = await notifyPerson("yamada@x.jp", "x"), k = await notifyPerson("kang@x.jp", "x"), n = await notifyPerson("new@x.jp", "x");
  assert.equal(c.posts.length, 0); assert.match(y.reason, /同じ名前/); assert.match(k.reason, /姓名/); assert.match(n.reason, /一度話しかける/); assert.equal(n.needGreeting, true);
  for (const r of [y, k, n]) { assert.equal(r.ok, false); assert.doesNotMatch(r.reason, /error|\{|403/); }
});
await ok("番号は分かったが1対1がまだ無い人には、話しかけてもらう案内", async () => {
  setup({ dir: { "new@x.jp": "999" } }); const r = await notifyPerson("new@x.jp", "x"); assert.equal(r.needGreeting, true); assert.match(r.reason, /ヘルプ/);
});
await ok("Google が落ちていても例外にせず、短い理由を返す・次は探し直す", async () => {
  const c = setup({ dir: { "etori@x.jp": "777" } }); let bad = true;
  _test.set({ configured: () => true, readers: async () => [], namesOf: async () => ["餌取鴻志"], appToken: async () => { if (bad) throw new Error("Chat アプリの認証 500"); return "t"; }, fetch: async (u) => (/spaces\?/.test(String(u)) ? J({ spaces: [{ name: "spaces/A" }] }) : J({ memberships: [{ member: { type: "HUMAN", name: "users/1", displayName: "餌取 鴻志" } }] })), post: async () => { c.posts.push(1); } });
  const r = await notifyPerson("etori@x.jp", "x"); assert.equal(r.ok, false); assert.match(r.reason, /つながりません/); bad = false; assert.equal((await notifyPerson("etori@x.jp", "x")).ok, true);
});
await ok("Chat アプリの設定が無いときは、今までの返事のまま", async () => { let n = 0; _test.set({ configured: () => false, fallback: async () => { n++; return { ok: false, skipped: true }; } }); assert.equal((await notifyPerson("a@x.jp", "x")).skipped, true); assert.equal(n, 1); });
await ok("名前の選び方：完全に同じ人を、含む人より先に", () => {
  assert.equal(pickDm(["山田光"], [{ space: "s1", id: "1", name: "山田光治" }, { space: "s2", id: "2", name: "山田 光" }]).space, "s2"); assert.equal(pickDm([], DMS).why, "name");
});
await ok("アポの注意：Chat かメールのどちらかが届けば出さない・両方だめなら1つだけ出す", () => {
  const ng = { ok: false, reason: "kinbot とのやり取りがまだありません" };
  assert.equal(apoWarn("餌取鴻志", ng, { ok: true }), ""); assert.equal(apoWarn("餌取鴻志", { ok: true }, { ok: false, err: "x" }), "");
  const w = apoWarn("餌取鴻志", ng, { ok: false, err: "Google 連携が切れています" }); assert.match(w, /餌取鴻志さん.*Google 連携が切れています.*直接伝えて/); assert.match(apoWarn("a", null, null), /理由不明/);
});
await ok("確かめの API は管理者だけ・送らない", async () => {
  const c = setup({ scope: false }); let h; registerMcChat({ get: (_p, f) => { h = f; } }, { guard: (f) => f, isAdmin: (r) => r.a, people: async () => [{ name: "餌取", email: "etori@x.jp" }, { name: "姜", email: "kang@x.jp" }] });
  const run = async (a) => { let st = 200, o; const res = { status: (s) => { st = s; return res; }, json: (j) => { o = j; } }; await h({ a }, res); return { st, ...o }; };
  assert.equal((await run(false)).st, 403); const r = await run(true); assert.deepEqual(r.items.map((x) => x.ok), [true, false]); assert.equal(r.dms, 5); assert.equal(c.posts.length, 0);
});
await ok("重さ：300人の1対1・30人へ同時に知らせても、一覧は1回だけ読む", async () => {
  const dms = Array.from({ length: 300 }, (_, i) => [`spaces/S${i}`, String(1000 + i), `社員 番号${i}番`]);
  for (let i = 0; i < 30; i++) NAMES[`u${i}@x.jp`] = [`社員番号${i}番`];
  const c = setup({ scope: false, dms });
  await perf("30人へ同時に知らせる", () => Promise.all(Array.from({ length: 30 }, (_, i) => notifyPerson(`u${i}@x.jp`, "x"))), { ms: 1000 });
  assert.equal(new Set(c.posts.map((p) => p[0])).size, 30);   // perf は何回か回すので、届いた相手の数で見る
  assert.equal(c.urls.filter((u) => /v1\/spaces\?/.test(u)).length, 1);
});
console.log(`mcchat：${pass}件 すべて通りました`); process.exit(0);
