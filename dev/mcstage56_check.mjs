// 第5段・第6段（2026-12-01 福井さん）を、動いているデモ環境（本物のサーバー＋手元の DB）で通しで確かめる
//   会社の項目・営業時間（保存と掛け直しへの反映・お金のかかる取得が止まっていること）・担当者の印象・履歴を見せないリスト・アポの録音の一覧
//
//   先にデモを起動しておく：  node dev/demo/start.mjs --port 8356
//   使い方：                  DEMO_BASE=http://localhost:8356 node dev/mcstage56_check.mjs
//   本番には何も届かない（デモは外への通信を全部断っている）。デモのデータには記録を数件足す（--reset で戻せる）
import assert from "node:assert/strict";

const base = process.env.DEMO_BASE || "http://localhost:8356";
const PASS = "demo-pass-1";
async function login(email) {
  const r = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASS }) });
  const ck = (r.headers.get("set-cookie") || "").split(";")[0];
  assert.ok(r.ok && ck, `${email} でログインできません（デモが起動しているか確かめてください）`);
  const call = async (m, u, b) => { const x = await fetch(base + u, { method: m, headers: { "content-type": "application/json", cookie: ck }, body: b ? JSON.stringify(b) : undefined, redirect: "manual" }); const t = await x.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: x.status, j, t }; };
  return { get: (u) => call("GET", u), post: (u, b) => call("POST", u, b || {}), patch: (u, b) => call("PATCH", u, b) };
}
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} ${name}`); };

const admin = await login("kanri@demo.local");
const i1 = await login("intern1@demo.local"), i2 = await login("intern2@demo.local"), fs = await login("fs-saito@demo.local");

// かける会社を2社（インターン1の順番から）。リストは「今日かけるリスト」
const q = (await i1.get("/api/mccall/queue")).j;
assert.ok(q && q.items && q.items.length >= 2, "インターン1の「かける」に会社がありません");
const [A, B] = q.items;
const fsAdmin = !!(await fs.get("/api/mccall/meta")).j.admin;
const listId = (await i1.get(`/api/mccall/leads/${B.id}`)).j.lead.list_id;   // 履歴を伏せる確かめは B の会社のリストで行う

await ok("会社の項目：架電画面の答えに、値と出どころの一覧が入る", async () => {
  const d = (await i1.get(`/api/mccall/leads/${A.id}`)).j;
  assert.ok(d.facts && d.facts.items.length === 8, "会社の項目が8つ");
  const pk = d.facts.items.find((x) => x.k === "phoneKind"); assert.ok(pk.v, "電話の種類が出る");
  for (const x of d.facts.items) { if (x.v) assert.ok(x.src && x.by, `${x.label} に出どころがある`); else assert.ok(x.how, `${x.label} は未取得で、埋め方の説明がある`); }
});
await ok("会社の項目：埋まり具合（管理者だけ）", async () => {
  const s = (await admin.get("/api/mccall/facts/stats?fresh=1")).j;
  assert.ok(s.ok && s.all > 0);
  const pk = s.items.find((x) => x.k === "phoneKind"); assert.ok(pk.have > 0 && pk.by.calc > 0, "電話の種類が数えられている");
  for (const it of s.items) assert.equal(it.have + it.none, s.all, `${it.label} の合計が全件と合う`);
  assert.equal((await i1.get("/api/mccall/facts/stats")).status, 403);
});
await ok("営業時間：お金のかかる取得は止まっている。押しても Google は呼ばない", async () => {
  const h = (await admin.get("/api/mccall/hours")).j;
  assert.equal(h.enabled, false); assert.ok(h.cost.perCompany[1] > 0 && h.cost.perDayMax > 0, "見込みの値段が出る");
  const before = h.total.queries;
  const r = (await admin.post("/api/mccall/hours/run", { limit: 3 })).j;
  assert.equal(r.paid, false);
  await new Promise((x) => setTimeout(x, 1500));
  assert.equal((await admin.get("/api/mccall/hours")).j.total.queries, before, "Google を呼んだ回数が増えていない");
  assert.equal((await i1.post("/api/mccall/hours/run", { limit: 1 })).status, 403);
});
await ok("営業時間：欄に入れた値が保存され（前は落ちていた）、架電画面に出る", async () => {
  const g = (await i1.post(`/api/mccall/leads/${A.id}/gate`, { name: "", hours: "", direct: "", biz: "平日 10:00〜17:00" })).j;
  assert.equal(g.gate.biz, "平日 10:00〜17:00");
  const d = (await i1.get(`/api/mccall/leads/${A.id}`)).j;
  assert.equal(d.lead.gate.biz, "平日 10:00〜17:00"); assert.equal(d.hours.text, "平日 10:00〜17:00"); assert.equal(d.hours.by, "call");
});
await ok("営業時間：結果「営業時間外」の自動の掛け直しが、営業時間の中に入る", async () => {
  const r = (await i1.post(`/api/mccall/leads/${A.id}/log`, { reach: "none", outcome: "closed", phone: A.phone, gate: { biz: "平日 10:00〜17:00" }, dialAt: Date.now() - 20000 })).j;
  assert.ok(r.ok && r.nextAt, "掛け直しの時刻が入る");
  const t = new Date(r.nextAt); const mins = Math.floor(((t.getTime() + 9 * 3600e3) % 86400e3) / 60e3);
  assert.ok(mins >= 10 * 60 + 15 && mins <= 16 * 60 + 30, `掛け直しが営業時間の中（${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}）`);
  const d = (await i1.get(`/api/mccall/leads/${A.id}`)).j;
  assert.match(d.timeline.find((x) => x.logId === r.logId).text, /営業時間 平日 10:00〜17:00/);
});
let logB = 0;
await ok("担当者の印象：記録と一緒に残り、次にかける人に見える", async () => {
  const r = (await i1.post(`/api/mccall/leads/${B.id}/log`, { reach: "person", outcome: "follow", phone: B.phone, memo: "来期の採用計画を検討中", imp: { mood: "好意的", power: "決裁に近い", ease: "へんな値" }, dialAt: Date.now() - 20000 })).j;
  assert.ok(r.ok); logB = r.logId;
  const mine = (await i1.get(`/api/mccall/leads/${B.id}`)).j;
  assert.equal(mine.imp.mood, "好意的"); assert.equal(mine.imp.text, "印象 好意的・決裁に近い"); assert.ok(mine.imp.who);
  assert.match(mine.timeline.find((x) => x.logId === logB).text, /担当者の印象：印象 好意的・決裁に近い/);
  const adm = (await admin.get(`/api/mccall/leads/${B.id}`)).j;
  assert.equal(adm.imp.text, "印象 好意的・決裁に近い", "ほかの人（管理者）にも見える");
});
await ok("担当者の印象：あとから直せるのは、かけた本人と管理者だけ", async () => {
  assert.equal((await i2.post(`/api/mccall/logs/${logB}/imp`, { imp: { mood: "否定的" } })).status, 403);
  const r = (await i1.post(`/api/mccall/logs/${logB}/imp`, { imp: { mood: "普通", ease: "話しやすい" } })).j;
  assert.equal(r.text, "印象 普通・話しやすい");
  assert.equal((await admin.get(`/api/mccall/leads/${B.id}`)).j.imp.text, "印象 普通・話しやすい");
});
await ok("履歴を見せないリスト：全員に伏せる → 管理者には見える・ほかの人には自分の分だけ", async () => {
  assert.equal((await i1.patch(`/api/mccall/lists/${listId}`, { hide_history: true })).status, 403, "切り替えは管理者だけ");
  assert.ok((await admin.patch(`/api/mccall/lists/${listId}`, { hide_history: true, hide_scope: "all" })).j.ok);
  const adm = (await admin.get(`/api/mccall/leads/${B.id}`)).j;
  assert.equal(adm.blind, false); assert.equal(adm.blindSeen, true); assert.ok(adm.timeline.some((x) => x.logId === logB)); assert.ok(adm.imp, "管理者には印象も見える");
  const me1 = (await i1.get(`/api/mccall/leads/${B.id}`)).j;
  assert.equal(me1.blind, true); assert.ok(me1.timeline.some((x) => x.logId === logB), "かけた本人には自分の記録が見える"); assert.ok(me1.imp, "自分が付けた印象は見える");
  const f = (await fs.get(`/api/mccall/leads/${B.id}`));
  //   デモの FS（齊藤さん・餌取さん）は MOCHICALL の管理者も兼ねているので、管理者として見える。管理者でない社員への伏せ方は dev/mcstage56_test.mjs（blindOn）で確かめている
  if (f.status === 200 && fsAdmin) { assert.equal(f.j.blind, false); assert.equal(f.j.blindSeen, true); }
  if (f.status === 200 && !fsAdmin) { assert.equal(f.j.blind, true); assert.ok(!f.j.timeline.some((x) => x.logId === logB), "社員にも伏せる"); assert.equal(f.j.imp, null, "ほかの人の印象は出ない"); }
  // ほかのインターンには、その人の記録が無いので何も出ない（開ける会社のときだけ確かめる）
  const o = await i2.get(`/api/mccall/leads/${B.id}`);
  if (o.status === 200) { assert.equal(o.j.blind, true); assert.ok(!o.j.timeline.some((x) => x.logId === logB), "ほかのインターンには前の人の記録を出さない"); assert.equal(o.j.imp, null, "ほかの人の印象も出さない"); }
});
await ok("履歴を見せないリスト：インターンだけに伏せる → 社員・FS には見える", async () => {
  assert.ok((await admin.patch(`/api/mccall/lists/${listId}`, { hide_history: true, hide_scope: "intern" })).j.ok);
  const ls = (await admin.get("/api/mccall/lists")).j.items.find((l) => l.id === listId);
  assert.equal(ls.hide_history, true); assert.equal(ls.hide_scope, "intern");
  const f = await fs.get(`/api/mccall/leads/${B.id}`);
  if (f.status === 200) { assert.equal(f.j.blind, false); assert.equal(f.j.blindSeen, true); assert.ok(f.j.timeline.some((x) => x.logId === logB)); }
  assert.equal((await i1.get(`/api/mccall/leads/${B.id}`)).j.blind, true, "インターンには伏せたまま");
});
await ok("履歴を見せないリスト：録音は かけた本人・担当 FS・管理者 だけ（リンクからも同じ）", async () => {
  await admin.patch(`/api/mccall/lists/${listId}`, { hide_history: true, hide_scope: "all" });
  const other = await i2.get(`/api/mccall/logs/${logB}/transcript`);
  assert.equal(other.j.ok, false); assert.match(other.j.error, /見せない設定/);
  assert.match((await i2.get(`/api/mccall/logs/${logB}/rec`)).t, /見せない設定/);
  const own = await i1.get(`/api/mccall/logs/${logB}/transcript`);
  assert.doesNotMatch(String((own.j && own.j.error) || ""), /見せない設定/, "かけた本人は止められない（録音が結びつく前の案内になる）");
  assert.ok((await admin.patch(`/api/mccall/lists/${listId}`, { hide_history: false })).j.ok);   // 元に戻す
  assert.equal((await i2.get(`/api/mccall/leads/${B.id}`)).status === 200 ? (await i2.get(`/api/mccall/leads/${B.id}`)).j.blind : false, false);
});
await ok("アポの録音の一覧：管理者・FS は全員分、インターンは自分の分だけ。人・リストで絞れる", async () => {
  const a = (await admin.get("/api/mccall/apo-recs")).j;
  assert.ok(a.ok && a.all && a.total > 0, "管理者は全員分");
  assert.ok(a.people.length >= 2 && a.lists.length >= 1);
  const who = a.people[0].key;
  const byUser = (await admin.get(`/api/mccall/apo-recs?user=${encodeURIComponent(who)}`)).j;
  assert.ok(byUser.items.length > 0 && byUser.items.every((x) => x.setterKey === who));
  const byList = (await admin.get(`/api/mccall/apo-recs?list=${a.lists[0].id}`)).j;
  assert.ok(byList.items.every((x) => x.listId === a.lists[0].id));
  const f = (await fs.get("/api/mccall/apo-recs")).j; assert.equal(f.all, true, "FS は全員分");
  const m = (await i1.get("/api/mccall/apo-recs")).j;
  assert.equal(m.all, false); assert.ok(m.items.every((x) => x.mine || x.fsMine), "インターンは自分のアポだけ");
  assert.equal((await admin.get("/api/mccall/apo-recs?from=2020-01-01&to=2026-12-01")).status, 400, "期間は1年まで");
  // アポイントの予定の一覧にも、録音と印象の印が入る
  const ap = (await admin.get("/api/mccall/apos?days=30")).j;
  assert.ok(ap.items.length > 0 && ap.items.every((x) => typeof x.rec === "boolean" && typeof x.imp === "string"));
});

console.log(`すべて通りました（${n}件）`);
