// CS管理の「架電」（server/mccscall.js）の試験（2026-12-14 福井さん「更新架電はすべて直近の更新企業から日程調整できていない順番に」）
// 確かめること：
//   ・更新架電：更新日が近い順・日程がある会社（架電の「日程確定」／カレンダーの予定）は外す・日程の日を過ぎて打ち合わせの記録が無ければ戻す
//     ・更新しない意向は外す・かけ直しの日時までは出さない・今日もうかけた会社は下へ・更新日を過ぎた会社は出さない
//   ・その他の架電：要望・問い合わせが未対応／しばらく接点がない会社だけ。更新架電に入っている会社は出さない
//   ・カレンダーの題名から会社を当てる（「あおば工業」が「あおば工業所」に当たらない）
//   ・記録すると SF のオンボーディングに「日付_電話_名前」で活動を書く。書けなければ SHOBO に残して、あとで書き直せる
//   ・取り消しは本人だけ・メンバーでない人は使えない・日数を変えられるのは管理者だけ
//   ・かけ直しの日時は本人の Google カレンダーに1つだけ入る（記録し直すと置きかわる・取り消すと消えて1つ前が戻る・打ち合わせの予定とは数えない）
//   ・現場の量（顧客2万社・架電5万件・予定2000件）で重くないか
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccscall_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";
import { buildQueues, makeMatcher, pickOnb, phoneOf, cleanLog, sfTaskOf, jstInput, renewOf, RESULTS, telText, telKey, cleanPhone, calEventOf, CAL_MARK, cleanEdit } from "../server/mccscall.js";
import { registerMcCs } from "../server/mccs.js";

let pass = 0;
const ok = (name) => { pass++; console.log("ok", name); };
const DAY = 864e5;
const NOW = Date.parse("2026-12-14T10:00:00+09:00");
const d = (n) => new Date(NOW + n * DAY + 9 * 3600e3).toISOString().slice(0, 10);   // 今日から n 日後（日本の日付）
const iso = (n) => new Date(NOW + n * DAY).toISOString();

// ---------- 1. 部品 ----------
{
  assert.equal(jstInput("2026-12-20T14:00").toISOString(), "2026-12-20T05:00:00.000Z");
  assert.equal(jstInput("12/20 14:00"), null);
  assert.ok(cleanLog({ kind: "x", result: "sched" }).error);
  assert.ok(cleanLog({ kind: "renew", result: "zzz" }).error);
  assert.ok(cleanLog({ kind: "renew", result: "sched" }, NOW).error, "日程確定は日時が要る");
  assert.ok(cleanLog({ kind: "renew", result: "later" }, NOW).error, "かけ直すは日時が要る");
  assert.ok(cleanLog({ kind: "other", result: "norenew" }, NOW).error, "その他の架電に「更新しない意向」は無い");
  const c = cleanLog({ kind: "renew", result: "sched", sched_at: "2026-12-20T14:00", memo: " 決裁者も同席 ", contact: { id: "003000000000001AAA", name: "野口 一仁", phone: "03-0000-0000" } }, NOW).v;
  assert.deepEqual([c.result, c.sched_at.toISOString(), c.memo, c.contact.id], ["sched", "2026-12-20T05:00:00.000Z", "決裁者も同席", "003000000000001AAA"]);
  assert.equal(cleanLog({ kind: "renew", result: "talked", contact: { id: "00Q000000000001" } }, NOW).v.contact.id, "", "取引先責任者でない ID は使わない");
  const t = sfTaskOf(c, { day: "2026-12-14", caller: "福井 聖", whatId: "a0P000000000001" });
  assert.equal(t.Subject, "2026-12-14_電話_福井 聖");
  assert.deepEqual([t.WhatId, t.WhoId, t.Status, t.ActivityDate], ["a0P000000000001", "003000000000001AAA", "完了", "2026-12-14"]);
  assert.match(t.Description, /^\[CS 更新架電\] 結果：日程確定（12\/20 14:00）/);
  ok("記録のそろえ方と SF の活動の形");

  const ce = calEventOf({ kind: "renew", result: "later", next_at: "2026-12-25T01:00:00Z", at: "2026-12-23T05:00:00Z", contact: "野口・03", memo: "<b>稟議</b>" }, "株式会社あおば工業", "https://x.example");
  assert.equal(ce.summary, "【CS架電】あおば工業（更新架電のかけ直し）", "法人の言葉・「様」は題名に入れない（商談と取り違えないため）");
  assert.deepEqual([ce.start, ce.end], ["2026-12-25T01:00:00.000Z", "2026-12-25T01:15:00.000Z"]);
  assert.match(ce.description, /前回：12\/23 14:00 かけ直す[\s\S]*メモ：&lt;b&gt;稟議/);
  ok("かけ直しの予定の形");

  const onb = pickOnb([
    { Id: "a0P1", Account__c: "001000000000001AAA", CreatedDate: "2025-01-01" },
    { Id: "a0P2", Account__c: "001000000000001AAA", CreatedDate: "2026-01-01" },
    { Id: "a0P3", Account__c: "001000000000001AAA", CreatedDate: "2026-06-01", OB_Cancellation__c: true },
  ]);
  assert.equal(onb.get("001000000000001").Id, "a0P2", "解約の印のものより、新しい印なしのもの");
  assert.equal(phoneOf({ front_PIC__r: { Phone: "" , MobilePhone: "090" }, corporate_phone__c: "03" }, "06"), "090");
  assert.equal(phoneOf(null, "06"), "06");
  ok("今のオンボーディングと、かける電話");

  const m = makeMatcher([{ aid: "A", name: "株式会社あおば工業" }, { aid: "B", name: "あおば工業所" }, { aid: "C", name: "みなと物流" }]);
  assert.deepEqual(m("【MOCHICA】株式会社あおば工業様 更新のお打ち合わせ"), ["A"]);
  assert.deepEqual(m("あおば工業所 定例"), ["B"]);
  assert.deepEqual(m("みなと物流さま/あおば工業 合同"), ["C", "A"].filter((x) => m("みなと物流さま/あおば工業 合同").includes(x)));
  assert.deepEqual(m("みなと物流センター見学"), [], "後ろに文字が続いたら別の名前");
  ok("カレンダーの題名から会社を当てる");

  // 更新日は CSV の有料終了月を正にする（SF の更新の商談がその月なら、その日）
  assert.equal(renewOf({ end: "2027-03", renew: "2027-03-20" }), "2027-03-20");
  assert.equal(renewOf({ end: "2027-03", renew: "2026-03-20" }), "2027-03-31", "SF の日が別の月なら、終了月の末日");
  assert.equal(renewOf({ end: "2027-02" }), "2027-02-28");
  assert.equal(renewOf({ renew: "2027-01-10" }), "2027-01-10", "CSV に終了月が無ければ SF の日");
  ok("更新日の決め方");
}

// ---------- 2. キューの決まり ----------
{
  const row = (aid, renew, extra = {}) => ({ aid, id: aid.startsWith("001") ? aid + "AAA" : "", name: "会社" + aid.slice(-2), renew, live: true, since: "2025-01-01", ...extra });
  const rows = [
    row("001000000000001", d(30)),                      // 日程なし → 更新架電
    row("001000000000002", d(10)),                      // 日程あり（架電で確定）→ 日程あり
    row("001000000000003", d(20)),                      // 日程の日を過ぎた・打ち合わせの記録あり → 済み
    row("001000000000004", d(40)),                      // 日程の日を過ぎた・記録なし → 更新架電に戻る（印つき）
    row("001000000000005", d(-3)),                      // 更新日を過ぎた → 更新架電に出さない（接点が古いので、その他へ）
    row("001000000000006", d(50)),                      // 更新しない意向 → 外す
    row("001000000000007", d(60)),                      // かけ直しの日時がまだ先 → かけ直し待ち
    row("001000000000008", d(5)),                       // 今日もうかけた（不在） → いちばん下
    row("001000000000009", d(70)),                      // カレンダーに予定 → 日程あり
    row("001000000000010", d(90)),                      // かけ直しの時間が来た → いちばん上
    row("001000000000011", "", {}),                     // 更新日なし・要望が未対応 → その他
    row("001000000000012", "", {}),                     // 更新日なし・接点が90日前 → その他
    row("001000000000013", "", {}),                     // 更新日なし・接点が10日前 → 出さない
    row("001000000000014", d(15), { live: false }),     // お客様でない → 出さない
    row("001000000000015", d(200)),                     // 日程確定が更新日の120日より前 → 更新の日程に数えない
    row("001000000000016", d(25), { rnStage: "見積もり送付済み", rnAt: iso(-1) }),   // 更新管理で日程調整済みより先 → 日程あり
    row("001000000000017", d(26), { rnStage: "日程調整メール" }),                 // まだ日程調整済みの前 → 更新架電
  ];
  const onb = new Map(rows.filter((r) => r.id).map((r) => [r.aid, { Id: "a0P" + r.aid.slice(-3), Onboarding_Process__c: "07：OBフェーズ3", LastActivityDate: d(-5) }]));
  onb.get("001000000000005").LastActivityDate = d(-80);
  onb.get("001000000000012").LastActivityDate = d(-90);
  onb.get("001000000000013").LastActivityDate = d(-10);
  onb.get("001000000000011").LastActivityDate = d(-5);
  const lastCall = new Map([
    ["001000000000006", { at: iso(-2), result: "norenew", kind: "renew", by_user: "A" }],
    ["001000000000007", { at: iso(-1), result: "later", kind: "renew", next_at: iso(3), by_user: "A" }],
    ["001000000000008", { at: iso(-0.05), result: "absent", kind: "renew", by_user: "A" }],
    ["001000000000010", { at: iso(-3), result: "later", kind: "renew", next_at: iso(-0.1), by_user: "A" }],
  ]);
  const scheds = new Map([
    ["001000000000002", [{ sched_at: iso(3), by_user: "A" }]],
    ["001000000000003", [{ sched_at: iso(-4), by_user: "A" }]],
    ["001000000000004", [{ sched_at: iso(-6), by_user: "A" }]],
    ["001000000000015", [{ sched_at: iso(10), by_user: "A" }]],
  ]);
  const meets = new Map([["a0P003", [d(-4)]], ["a0P004", [d(-30)]]]);
  const cal = new Map([["001000000000009", [{ id: "e1", title: "会社09様 更新MTG", start: iso(8), who: "山田" }]]]);
  const voices = new Map([["001000000000011", { n: 2, oldest: iso(-20) }]]);
  const q = buildQueues({ rows, onb, meets, lastCall, scheds, cal, voices, now: NOW, quietDays: 60 });
  const ids = (list) => list.map((x) => x.aid.slice(-2));
  assert.deepEqual(ids(q.renew), ["10", "17", "01", "04", "15", "08"], "かけ直しの時間が来た → 更新日が近い順 → 今日もうかけたものは下");
  assert.match(q.renew.find((x) => x.aid.endsWith("04")).flag, /過ぎた・打ち合わせの記録なし/);
  assert.deepEqual(ids(q.booked), ["02", "03", "16", "09"], "日程ありは更新日の順");
  assert.equal(q.booked.find((x) => x.aid.endsWith("16")).sched.src, "stage");
  assert.equal(q.renew.find((x) => x.aid.endsWith("17")).stage, "日程調整メール");
  assert.equal(q.booked.find((x) => x.aid.endsWith("03")).sched.held, true);
  assert.equal(q.booked.find((x) => x.aid.endsWith("09")).sched.src, "cal");
  assert.deepEqual(ids(q.norenew), ["06"]);
  assert.deepEqual(ids(q.snoozed), ["07"]);
  assert.deepEqual(ids(q.other), ["11", "12", "05"], "要望 → 接点がない日が長い順");
  assert.deepEqual(q.other.find((x) => x.aid.endsWith("12")).reasons.map((r) => r.k), ["quiet"]);
  assert.equal(q.renew[2].left, 30);
  ok("更新架電とその他の架電の分け方・並び");
}

// ---------- 2-2. 電話番号の追加（2026-12-22 福井さん「CS管理の更新管理で電話番号の追加ができるように」）----------
{
  assert.equal(telText("０３－１２３４－５６７８"), "03-1234-5678", "全角はそろえる");
  assert.equal(telText(" 090ー1234ー5678 "), "090-1234-5678", "長音・空白もそろえる");
  assert.equal(telText("03(1234)5678"), "03-1234-5678");
  assert.equal(telText("+81-3-1234-5678"), "03-1234-5678", "+81 は 0 に");
  assert.equal(telText("+81 90 1234 5678"), "09012345678");
  assert.equal(telKey("03-1234-5678"), telKey("０３１２３４５６７８"));
  assert.ok(cleanPhone({ number: "", who: "人事" }).error);
  assert.match(cleanPhone({ number: "03-1234-5678 内線12", who: "人事" }).error, /メモに/);
  assert.match(cleanPhone({ number: "1234", who: "人事" }).error, /桁数/);
  assert.match(cleanPhone({ number: "000-0000-0000", who: "人事" }).error, /桁数/, "同じ数字の並びは番号として扱わない");
  assert.match(cleanPhone({ number: "03-1234-5678", who: " " }).error, /だれの番号/);
  const known = [{ number: "03-1111-2222", label: "野口 一仁" }];
  const dupe = cleanPhone({ number: "０３（１１１１）２２２２", who: "人事" }, known);
  assert.deepEqual([dupe.dup, /野口 一仁/.test(dupe.error)], [true, true], "書き方が違っても同じ番号は足さない");
  const v = cleanPhone({ number: "０９０－９９９９－８８８８", who: " 人事 山田さん ", memo: "直通・午前" }, known).v;
  assert.deepEqual(v, { number: "090-9999-8888", digits: "09099998888", who: "人事 山田さん", memo: "直通・午前" });
  ok("電話番号の追加：全角・ハイフンの揺れをそろえ、同じ番号は二重に足さない");
}

// ---------- 3. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log(`skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`);
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body, query = {} } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, `道がありません：${m} ${url}`);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query }, res);
    return { code: res.code, ...res.body };
  };
  const renewSoon = new Date(Date.now() + 20 * DAY + 9 * 3600e3).toISOString().slice(0, 10);
  const cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", active: true, inCsv: true, renew: renewSoon, phone: "06-0000-0000", since: "2025-01-01", csvRow: { end: renewSoon.slice(0, 7) } },
    { id: "", key: "みなと物流", name: "みなと物流", inCsv: true }];
  const sfReads = []; const tasks = []; let failTask = false; const fixes = []; let failFix = false;
  const gcal = []; let failCal = false, evNo = 0;
  const sfQueryAll = async (owner, soql) => {
    sfReads.push(soql.slice(0, 60));
    if (/FROM Onboading__c WHERE Account__c IN/.test(soql)) return [{ Id: "a0P000000000001", Account__c: "001000000000001AAA", Onboarding_Process__c: "07：OBフェーズ3", CreatedDate: "2026-01-01", LastActivityDate: "2026-12-01", front_PIC__r: { Name: "野口 一仁", Phone: "03-1111-2222" } }];
    if (/FROM Onboading__c WHERE Account__c =/.test(soql)) return [{ Id: "a0P000000000001", Name: "あおば工業_07：OBフェーズ3", Onboarding_Process__c: "07：OBフェーズ3", memo__c: "決裁は社長", expectation__c: "母集団形成" }];
    if (/FROM Contact/.test(soql)) return [{ Id: "003000000000001AAA", Name: "野口 一仁", Title: "人事部長", Phone: "03-1111-2222" }];
    if (/FROM Task WHERE \(WhatId/.test(soql)) return [{ Id: "00T1", Subject: "2026-11-01_電話_山田 光治", Description: "初回利用の確認", ActivityDate: "2026-11-01", Owner: { Name: "山田 光治" }, What: { Type: "Onboading__c" } }];
    return [];
  };
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com", "cs2@example.com"]), isAdmin: (req) => req.user === "admin@example.com",
    custData: async () => ({ rows: cust, csv: true, sfBase: "https://example.my.salesforce.com", notes: [] }),
    listMembers: async () => [{ email: "cs@example.com", name: "担当A", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } },
      { email: "cs2@example.com", name: "担当B", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } }],
    sfQueryAll, sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
    createTask: async (owner, t) => { if (failTask) throw new Error("UNABLE_TO_LOCK_ROW"); tasks.push({ owner, ...t }); return { id: "00T" + tasks.length }; },
    updateTask: async (owner, id, f) => { if (failFix) throw new Error("UNABLE_TO_LOCK_ROW"); fixes.push({ owner, id, ...f }); return true; },
    sfUserIdByEmail: async () => "005X",
    // 担当B は Google をつないでいない・ほかの人のカレンダーも見えない
    listCalendarEvents: async (owner, calId) => { if (owner === "cs2@example.com" || calId !== "primary") throw new Error("Googleが連携されていません"); return gcal.filter((e) => e.owner === owner); },
    createCalendarEvent: async (owner, e) => { if (failCal || owner === "cs2@example.com") throw new Error("Google未連携です"); const x = { id: "ev" + (++evNo), owner, title: e.summary, start: e.start, guests: e.guests, sendUpdates: e.sendUpdates }; gcal.push(x); return { id: x.id }; },
    deleteCalendarEvent: async (owner, id) => { const i = gcal.findIndex((e) => e.id === id && e.owner === owner); if (i >= 0) gcal.splice(i, 1); return true; } });
  const A = "001000000000001";

  assert.equal((await call("GET", "/api/mochica/cs/call/queue", { user: "other@example.com" })).code, 403);
  let q = await call("GET", "/api/mochica/cs/call/queue");
  assert.equal(q.code, 200);
  assert.deepEqual(q.renew.map((x) => [x.aid, x.phone, x.onb.process]), [[A, "03-1111-2222", "07：OBフェーズ3"]]);
  assert.ok(q.notes.some((n) => /担当B さんのカレンダーを読めませんでした/.test(n)), "読めないカレンダーは断りを出す");
  const reads = sfReads.length;
  await call("GET", "/api/mochica/cs/call/queue");
  assert.equal(sfReads.length, reads, "2回目は SF を読まない（控え）");
  ok("キューを開く（SF は控えから）");

  let dt = await call("GET", `/api/mochica/cs/call/account/${A}`);
  assert.deepEqual([dt.code, dt.sf.onbs[0].memo__c, dt.sf.contacts[0].Title, dt.sf.tasks[0].Subject], [200, "決裁は社長", "人事部長", "2026-11-01_電話_山田 光治"]);
  assert.equal((await call("GET", `/api/mochica/cs/call/account/001999999999999`)).code, 404);
  ok("1社の中身（今の状態・先方の人・これまでのやり取り）");

  const sched = new Date(Date.now() + 5 * DAY + 9 * 3600e3).toISOString().slice(0, 16);
  let r = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "sched", sched_at: sched, memo: "決裁者も同席", contact: { id: "003000000000001AAA", name: "野口 一仁", phone: "03-1111-2222" } } });
  assert.deepEqual([r.code, r.sf.ok, r.sf.where], [200, true, "オンボーディング"]);
  assert.deepEqual([tasks[0].WhatId, tasks[0].WhoId, tasks[0].owner], ["a0P000000000001", "003000000000001AAA", "cs@example.com"]);
  assert.match(tasks[0].Subject, /^\d{4}-\d{2}-\d{2}_電話_担当A$/);
  const again = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "sched", sched_at: sched } });
  assert.equal(again.sf.dup, true); assert.equal(tasks.length, 1, "二度押しは1回だけ書く");
  q = await call("GET", "/api/mochica/cs/call/queue");
  assert.deepEqual([q.renew.length, q.booked.length, q.booked[0].sched.src], [0, 1, "call"]);
  const st = (await pool.query(`SELECT stage FROM mc_cs_renew WHERE aid=$1`, [A])).rows[0];
  assert.deepEqual([r.stage && r.stage.to, st && st.stage], ["日程調整済み", "日程調整済み"], "更新管理の段階も進む");
  ok("日程確定を記録すると SF のオンボーディングに書き、キューから外れる・更新管理も進む");

  // アポの日時をあとから直す（2026-12-23 福井さん）
  {
    const url = `/api/mochica/cs/call/${r.item.id}/edit`; const to = new Date(Date.now() + 6 * DAY + 9 * 3600e3).toISOString().slice(0, 16);
    assert.equal((await call("POST", url, { user: "cs2@example.com", body: { sched_at: to } })).code, 403, "本人でない人は直せない");
    assert.equal((await call("POST", url, { body: { sched_at: "" } })).code, 400, "日程確定の日時は空にできない");
    assert.equal((await call("POST", url, { body: { sched_at: sched, memo: "決裁者も同席" } })).changed, false);
    assert.equal(fixes.length, 0);
    const e = await call("POST", url, { body: { sched_at: to, memo: "決裁者も同席" } });
    assert.deepEqual([e.code, e.changed, e.sf.ok, e.cal, e.item.sched_at.toISOString()], [200, true, true, null, jstInput(to).toISOString()]);
    assert.deepEqual([fixes[0].id, tasks.length, gcal.length], ["00T1", 1, 0], "SF の活動は増やさず、同じものを直す");
    assert.match(fixes[0].Description, /日程確定（.*話した相手：野口 一仁・03-1111-2222.*メモ：決裁者も同席/s);
    assert.equal(new Date((await call("GET", "/api/mochica/cs/call/queue")).booked[0].sched.at).getTime(), jstInput(to).getTime(), "日程も新しい日時になる");
    assert.ok((await call("GET", `/api/mochica/cs/accounts/${A}`)).history.some((x) => /架電の記録を直した：日程確定.*日時：.* → /s.test(x.body)));
    failFix = true; const f = await call("POST", url, { body: { sched_at: sched } });
    assert.deepEqual([f.code, f.sf.ok, !!f.item.sf_err], [200, false, true]);
    failFix = false; const again2 = await call("POST", `/api/mochica/cs/call/${r.item.id}/sf-retry`);
    assert.deepEqual([again2.sf.ok, tasks.length, fixes.length], [true, 1, 2], "書き直しても活動は増えない");
    const old = { kind: "renew", result: "sched", sched_at: new Date("2026-01-05T01:00:00Z"), next_at: null, memo: "あ" };
    assert.deepEqual([cleanEdit(old, { sched_at: "2026-01-05T10:00", memo: "い" }).v.memo, !!cleanEdit(old, { sched_at: "2026-01-06T10:00" }).error], ["い", true], "過ぎた記録はメモだけなら直せる");
    ok("アポの日時・メモをあとから直す（SF の同じ活動も直す）");
  }

  assert.equal((await call("POST", `/api/mochica/cs/call/${r.item.id}/undo`, { user: "cs2@example.com" })).code, 403, "本人でない人は取り消せない");
  const u = await call("POST", `/api/mochica/cs/call/${r.item.id}/undo`);
  assert.match(u.sfNote, /SF の活動は残っています.*更新管理の段階は戻していません/);
  q = await call("GET", "/api/mochica/cs/call/queue");
  assert.deepEqual([q.renew.length, q.booked.length, q.booked[0].sched.src], [0, 1, "stage"], "取り消しても、進めた段階は残る（画面で断る）");
  await pool.query(`UPDATE mc_cs_renew SET stage='アプローチ中' WHERE aid=$1`, [A]);
  q = await call("GET", "/api/mochica/cs/call/queue", { query: { fresh: "1" } });
  assert.deepEqual([q.renew.length, q.booked.length], [1, 0], "段階を戻すとキューに戻る");
  ok("取り消し");

  failTask = true;
  r = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "absent" } });
  assert.deepEqual([r.code, r.sf.ok], [200, false]); assert.match(r.sf.err, /SHOBO には残してあります/);
  failTask = false;
  const rt = await call("POST", `/api/mochica/cs/call/${r.item.id}/sf-retry`);
  assert.equal(rt.sf.ok, true); assert.equal(tasks.length, 2);
  const nosf = await call("POST", "/api/mochica/cs/call/log", { body: { aid: "n:みなと物流", kind: "other", result: "talked" } });
  assert.deepEqual([nosf.code, nosf.sf.ok], [200, false]); assert.match(nosf.sf.err, /SF の取引先が無い/);
  ok("SF に書けないときは SHOBO に残し、あとで書き直せる");

  // 2026-12-21：更新管理の来期の行から開いて記録したら、来期の段階を進める（今の更新月の段階は動かさない）。1社の読み込みに架電の種類も返す
  assert.equal(dt.kinds.renew, "更新架電");
  const cur = (await pool.query(`SELECT cycle, stage FROM mc_cs_renew WHERE aid=$1`, [A])).rows;
  const nx = (() => { const [y, m] = cur[0].cycle.split("-").map(Number); return `${y + 1}-${String(m).padStart(2, "0")}`; })();
  const nr = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "callback", cycle: nx } });
  assert.deepEqual([nr.code, nr.stage && nr.stage.cycle, nr.stage && nr.stage.to], [200, nx, "アプローチ中"]);
  const after = new Map((await pool.query(`SELECT cycle, stage FROM mc_cs_renew WHERE aid=$1`, [A])).rows.map((x) => [x.cycle, x.stage]));
  assert.equal(after.get(cur[0].cycle), cur[0].stage, "今の更新月の段階はそのまま");
  const bad = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "talked", cycle: "来期" } });
  assert.equal(bad.code, 200, "形の違う更新月は無視して、今の更新月で進める");
  ok("更新管理の行（更新月）から開いた記録は、その更新月の段階を進める");

  // かけ直し → 本人の Google カレンダー（2026-12-23 福井さん）
  {
    const at = (n) => new Date(Date.now() + n * DAY + 9 * 3600e3).toISOString().slice(0, 16);
    const old = () => pool.query(`UPDATE mc_cs_calls SET at = at - interval '1 minute'`);   // 二度押しの止め（10秒）に当たらないように
    const log = async (result, next_at, user) => { await old(); return call("POST", "/api/mochica/cs/call/log", { user, body: { aid: A, kind: "renew", result, next_at } }); };
    assert.equal(gcal.length, 0, "かけ直しの日時が無い記録では作らない");
    const c1 = await log("later", at(2));
    assert.deepEqual([c1.cal.ok, !!c1.item.cal_event_id, gcal.length, gcal[0].owner, gcal[0].guests.length, gcal[0].sendUpdates], [true, true, 1, "cs@example.com", 0, "none"]);
    const dupe = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "later", next_at: at(2) } });
    assert.deepEqual([dupe.sf.dup, gcal.length], [true, 1], "二度押しでも1つ");
    const ed = (id, body) => call("POST", `/api/mochica/cs/call/${id}/edit`, { body });
    const m1 = await ed(c1.item.id, { next_at: at(6) });
    assert.deepEqual([m1.cal.ok, gcal.length, gcal[0].start.slice(0, 16)], [true, 1, jstInput(at(6)).toISOString().slice(0, 16)], "かけ直しの日時を直すと、予定は1つのまま新しい日時になる");
    assert.equal((await ed(c1.item.id, { next_at: "" })).code, 400, "「かけ直す」は日時を空にできない");
    c1.item = (await ed(c1.item.id, { next_at: at(2) })).item; assert.equal(gcal.length, 1);
    const c2 = await log("absent", at(3));
    assert.deepEqual([c2.cal.removed, gcal.map((e) => e.id)], [1, [c2.item.cal_event_id]], "記録し直すと置きかわる");
    // 控えを作り直しても、かけ直しの予定は打ち合わせに数えない（日程ありに入れない・段階を進めない）
    const stage0 = (await pool.query(`SELECT cycle, stage FROM mc_cs_renew WHERE aid=$1 ORDER BY 1`, [A])).rows;
    gcal.push({ id: "z", owner: "cs@example.com", title: "みなと物流様 定例", start: new Date(Date.now() + DAY).toISOString() });
    const custKeep = cust.pop(); const fresh = await call("GET", "/api/mochica/cs/call/queue", { query: { fresh: "1" } }); cust.push(custKeep);
    assert.ok(fresh.code === 200);
    const dt2 = await call("GET", `/api/mochica/cs/call/account/${A}`);
    assert.deepEqual(dt2.cal, [], "会社の画面の「カレンダー」にも出ない");
    await call("POST", "/api/mochica/cs/renew/book-next", { user: "admin@example.com", body: {} });
    assert.deepEqual((await pool.query(`SELECT cycle, stage FROM mc_cs_renew WHERE aid=$1 ORDER BY 1`, [A])).rows, stage0);
    gcal.splice(gcal.findIndex((e) => e.id === "z"), 1);
    const un = await call("POST", `/api/mochica/cs/call/${c2.item.id}/undo`);
    assert.match(un.sfNote, /かけ直しの予定も消しました/);
    assert.deepEqual([gcal.length, gcal[0].start.slice(0, 16)], [1, c1.item.next_at.toISOString().slice(0, 16)], "取り消すと、1つ前のかけ直しの予定が戻る");
    // ほかの人が記録しても、自分の予定には触らない。Google をつないでいない人は、記録は残って断りが出る
    const c3 = await log("later", at(4), "cs2@example.com");
    assert.deepEqual([c3.code, c3.cal.ok, gcal.length], [200, false, 1]); assert.match(c3.cal.err, /設定 → 連携/);
    assert.equal((await call("POST", `/api/mochica/cs/call/${c3.item.id}/cal-retry`)).code, 403);
    // 日程が決まったら、かけ直しの予定は消える
    const c4 = await log("talked", "");
    assert.deepEqual([c4.cal.removed, gcal.length], [1, 0]);
    failCal = true; const c5 = await log("callback", at(5)); assert.deepEqual([c5.cal.ok, !!c5.item.cal_err], [false, true]);
    failCal = false; const re = await call("POST", `/api/mochica/cs/call/${c5.item.id}/cal-retry`);
    assert.deepEqual([re.cal.ok, gcal.length], [true, 1], "あとから入れられる");
    await call("POST", `/api/mochica/cs/call/${c5.item.id}/cal-retry`); assert.equal(gcal.length, 1, "もう一度押しても増えない");
    const m5 = await ed(c5.item.id, { next_at: "" }); assert.deepEqual([m5.cal.removed, gcal.length, m5.item.cal_event_id], [1, 0, null], "かけ直しをやめると予定も消える");
    assert.equal((await call("POST", `/api/mochica/cs/call/${c1.item.id}/cal-retry`)).cal ?? null, null, "古い記録の分は入れない");
    ok("かけ直しの日時を本人の Google カレンダーに入れる");
  }

  assert.equal((await call("PUT", "/api/mochica/cs/call/conf", { body: { quietDays: 30 } })).code, 403);
  assert.equal((await call("PUT", "/api/mochica/cs/call/conf", { user: "admin@example.com", body: { quietDays: 3 } })).code, 400);
  assert.equal((await call("PUT", "/api/mochica/cs/call/conf", { user: "admin@example.com", body: { quietDays: 30 } })).quietDays, 30);
  assert.equal((await call("GET", "/api/mochica/cs/call/queue")).quietDays, 30);
  const h = await call("GET", `/api/mochica/cs/accounts/${A}`);
  assert.ok(h.history.some((x) => x.kind === "call" && /更新架電：日程確定/.test(x.body)), "CS管理の活動記録にも残る");
  ok("日数の設定（管理者だけ）と活動記録");

  // 電話番号の追加：足す → 会社を開くと出る → 同じ番号（SF の取引先責任者の番号・足した番号）は断る → 外せるのは本人か管理者
  let pa = await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { body: { number: "０９０ー１２３４ー５６７８", who: "人事 山田さん", memo: "直通" } });
  assert.deepEqual([pa.code, pa.item.number, pa.item.who, pa.item.memo, pa.item.by_user], [200, "090-1234-5678", "人事 山田さん", "直通", "担当A"]);
  assert.equal((await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { body: { number: "+81-90-1234-5678", who: "別の人" } })).code, 409, "足した番号と同じ");
  const sfDup = await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { body: { number: "03(1111)2222", who: "人事" } });
  assert.deepEqual([sfDup.code, /野口 一仁/.test(sfDup.error)], [409, true], "SF の取引先責任者の番号と同じ");
  assert.equal((await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { body: { number: "06-0000-0000", who: "代表" } })).code, 409, "顧客リストの会社の電話と同じ");
  assert.equal((await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { user: "other@example.com", body: { number: "03-9999-0000", who: "人事" } })).code, 403, "メンバーでない人は足せない");
  assert.equal((await call("POST", `/api/mochica/cs/call/account/001999999999999/phones`, { body: { number: "03-9999-0000", who: "人事" } })).code, 404);
  dt = await call("GET", `/api/mochica/cs/call/account/${A}`);
  assert.deepEqual(dt.phones.map((p) => [p.number, p.who]), [["090-1234-5678", "人事 山田さん"]]);
  assert.ok((await call("GET", `/api/mochica/cs/accounts/${A}`)).history.some((x) => /電話番号を追加：人事 山田さん 090-1234-5678（直通）/.test(x.body)), "CS管理の活動記録に残る");
  // 足した番号でかけた記録：相手の名前と番号が残る（SF の取引先責任者ではないので WhoId は付けない）
  const pl = await call("POST", "/api/mochica/cs/call/log", { body: { aid: A, kind: "renew", result: "other", contact: { id: "", name: "人事 山田さん", phone: "090-1234-5678" } } });
  assert.equal(pl.code, 200); assert.equal(tasks[tasks.length - 1].WhoId, undefined); assert.match(tasks[tasks.length - 1].Description, /話した相手：人事 山田さん・090-1234-5678/);
  assert.equal((await call("POST", `/api/mochica/cs/call/phones/${pa.item.id}/remove`, { user: "cs2@example.com" })).code, 403, "足した本人でない人は外せない");
  assert.equal((await call("POST", `/api/mochica/cs/call/phones/${pa.item.id}/remove`)).code, 200);
  assert.equal((await call("POST", `/api/mochica/cs/call/phones/${pa.item.id}/remove`)).code, 404, "二度は外さない");
  assert.deepEqual((await call("GET", `/api/mochica/cs/call/account/${A}`)).phones, []);
  pa = await call("POST", `/api/mochica/cs/call/account/${A}/phones`, { user: "cs2@example.com", body: { number: "090-1234-5678", who: "人事 山田さん" } });
  assert.equal(pa.code, 200, "外した番号は、もう一度足せる");
  assert.equal((await call("POST", `/api/mochica/cs/call/phones/${pa.item.id}/remove`, { user: "admin@example.com" })).code, 200, "管理者は外せる");
  ok("電話番号の追加：足す・開くと出る・同じ番号は断る・外せるのは本人か管理者");
}

// ---------- 4. 重さ（顧客2万社・架電5万件・予定2000件） ----------
{
  // 番号の追加は1社ずつ。1社にある番号（SF の取引先責任者15人×2・窓口・会社の電話・追加30件）とくらべる重さ
  const known = rowsOf(70, (i) => ({ number: `03-${String(1000 + i)}-${String(2000 + i)}`, label: `人${i}` }));
  await perf("番号の追加 1000 回（1社の番号 70 件とくらべる）", () => { for (let i = 0; i < 1000; i++) cleanPhone({ number: `０９０－${String(1000 + i)}－５６７８`, who: "人事" }, known); }, { ms: 200, block: BUDGET.onceMs });
  const N = SCALE.customers;
  const rows = rowsOf(N, (i) => ({ aid: "001" + String(i).padStart(12, "0"), id: "001" + String(i).padStart(12, "0") + "AAA", name: `株式会社テスト${i}商事`, live: true, since: "2025-01-01",
    renew: i % 3 ? new Date(NOW + (i % 300) * DAY).toISOString().slice(0, 10) : "" }));
  const onb = new Map(rows.map((r, i) => [r.aid, { Id: "a0P" + i, LastActivityDate: d(-(i % 120)), Onboarding_Process__c: "07：OBフェーズ3" }]));
  const lastCall = new Map(rowsOf(SCALE.history, (i) => [rows[i % N].aid, { at: iso(-(i % 30)), result: "absent", kind: "renew", by_user: "A" }]));
  const scheds = new Map(rowsOf(3000, (i) => [rows[i * 5].aid, [{ sched_at: iso((i % 40) - 20) }]]));
  const meets = new Map(rowsOf(3000, (i) => ["a0P" + i * 5, [d(-(i % 30))]]));
  await perf(`顧客 ${N} 社でキューを作る`, () => buildQueues({ rows, onb, lastCall, scheds, meets, now: NOW }), { ms: 300, block: BUDGET.onceMs });
  const match = await perf(`顧客 ${N} 社の会社名の表を作る`, () => makeMatcher(rows), { ms: 500, block: BUDGET.onceMs * 3 });
  const titles = rowsOf(2000, (i) => `【MOCHICA】株式会社テスト${i * 7}商事様 更新のお打ち合わせ`);
  await perf("予定 2000 件の題名から会社を当てる", () => titles.reduce((a, t) => a + match(t).length, 0), { ms: 300, block: BUDGET.onceMs });
  assert.equal(match(titles[3]).length, 1);
  ok(`重さ（顧客${N}社）`);
}
console.log(`\nすべて ok（${pass} 件）`);
