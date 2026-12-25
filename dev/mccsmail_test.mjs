// CS管理のワンボタンメール（server/mccsmail.js）の試験（2026-12-25）
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccsmail_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, BUDGET } from "./mcperf.mjs";
import { ITEMS, planOf, priceMap, quoteOf, termOf, lastDeal, checkTo, gate, stageOf, canUse, frontOf, live, newToken, TOKEN_RE, surelyFailed, goneHtml, TRIAL_USER, STAGE2_MAX, PAGE_OPEN } from "../server/mccsmail.js";
import { registerMcCs, planPrice } from "../server/mccs.js";

let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
const PRICE = { "スタンダード": 780000, "ミドルプラン": 600000, "ミニマムプラン": 420000, "データ利用プラン": 60000, lineLight: 60000, lineStd: 180000, richMenu: 120000 };
const priceRows = Object.entries(ITEMS).map(([k, it]) => ({ Product2: { Name: it.sf }, UnitPrice: PRICE[k] }));

{ // 送る道は1つだけ・自動で回るもの・SF への書き込みが無いこと
  const src = readFileSync(new URL("../server/mccsmail.js", import.meta.url), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.equal(src.match(/await gmail\(/g).length, 1); assert.ok(!/setInterval|gmailCreateDraft|sfCreate|sfUpdate|createTask|callLLM|fetch\(/.test(src));
  ok("送る場所は1つ・自動送信なし・SF に書かない");
}
{ // 段階の守り
  for (const v of [undefined, null, {}, { stage: "3" }, { stage: 0 }, { stage: 4 }, 3]) assert.equal(stageOf(v), 1, "おかしな設定はいちばんせまい段階");
  const g = (o) => gate({ stage: 1, user: TRIAL_USER, to: TRIAL_USER, kind: "sched", aid: "a", aids: [], pageOpen: true, ...o });
  assert.deepEqual(g({}), { trial: true }); assert.deepEqual(g({ to: ` ${TRIAL_USER.toUpperCase()} ` }), { trial: true });
  for (const to of ["x@example.jp", "", `${TRIAL_USER}, x@example.jp`, TRIAL_USER.replace("@", "+a@"), "other@neo-career.co.jp"]) assert.ok(g({ to }).stop, to);
  assert.ok(g({ user: "cs@example.com", to: "cs@example.com" }).stop, "段階1・2は福井さんだけ"); assert.ok(g({ stage: 2, user: "cs@example.com", to: "x@example.jp" }).stop);
  const five = ["1", "2", "3", "4", "5"]; assert.equal(STAGE2_MAX, 5);
  assert.equal(g({ stage: 2, to: "x@example.jp", aids: five.slice(1) }).stop, undefined); assert.ok(g({ stage: 2, to: "x@example.jp", aids: five }).stop); assert.equal(g({ stage: 2, to: "x@example.jp", aid: "1", aids: five }).stop, undefined);
  assert.equal(g({ stage: 3, user: "cs@example.com", to: "x@example.jp", aids: five }).stop, undefined); assert.ok(canUse(3, "cs@example.com")); assert.ok(!canUse(2, "cs@example.com"));
  assert.ok(g({ stage: 3, to: "x@example.jp", kind: "quote", pageOpen: false }).stop, "お客様がページを開けない間は、見積もりを送らない"); assert.equal(g({ kind: "quote", pageOpen: false }).stop, undefined);
  ok("段階の守り");
}
{ // 窓口・URL・エラーの見分け
  const F = (o) => ({ Id: "o1", CreatedDate: "2026-10-01T00:00:00Z", front_PIC__c: "003000000000001AAA", front_PIC__r: { Name: "山田", Email: "y@example.jp", AccountId: "001000000000001AAA" }, ...o }), f = (l) => frontOf(l, "001000000000001", "2026-12-25");
  assert.deepEqual([f([F()]).notes, f([F()]).front.email], [[], "y@example.jp"]);
  assert.match(f([F({ front_PIC__r: { Name: "山田", Email: "y@example.jp", AccountId: "001000000000009AAA", Account: { Name: "別会社" } } })]).notes[0], /別の取引先「別会社」/);
  assert.match(f([F({ front_PIC__c: null, front_PIC__r: null })]).notes[0], /窓口が空/); assert.match(f([F({ front_PIC__r: { Name: "山田" } })]).notes[0], /メールアドレスが入っていません/);
  assert.match(f([F({ CreatedDate: "2024-04-01T00:00:00Z" })]).notes[0], /古い/); assert.match(f([F({ OB_Cancellation__c: "x" })]).notes[0], /解約/); assert.match(f([]).notes[0], /オンボーディングが無い/);
  assert.equal(f([F({ OB_Cancellation__c: "x", CreatedDate: "2026-12-01T00:00:00Z", front_PIC__r: { Name: "解約側" } }), F()]).front.name, "山田", "解約の印が無いほうを使う");
  const T = new Set(Array.from({ length: 500 }, newToken)); assert.equal(T.size, 500); for (const t of T) assert.match(t, TOKEN_RE);
  const m = { token: "t", status: "sent", valid: "2027-01-24" }; assert.ok(live(m, "2027-01-24")); assert.ok(!live(m, "2027-01-25")); assert.ok(!live({ ...m, revoked_at: "x" }, "2027-01-01")); assert.ok(!live({ ...m, status: "draft" }, "2027-01-01")); assert.ok(!live({ ...m, status: "failed" }, "2027-01-01"));
  for (const e of ["Google未連携です", "Google refresh 400", "Gmail送信 400: x", "Gmail送信 429: x"]) assert.ok(surelyFailed(new Error(e)), e);
  for (const e of ["fetch failed", "Gmail送信 500: x", "Gmail送信 408: x"]) assert.ok(!surelyFailed(new Error(e)), e);
  ok("窓口の知らせ・推測できない番号・期限・送れたか分からないとき");
}
{
  const P = priceMap(priceRows); assert.deepEqual(P, PRICE);
  assert.equal(priceMap([...priceRows, { Product2: { Name: ITEMS["ミドルプラン"].sf }, UnitPrice: 1 }])["ミドルプラン"], undefined, "金額が2つあるときは使わない");
  assert.notEqual(planPrice("スタンダード"), PRICE["スタンダード"], "粗利用の値は見積もりの金額ではない");
  assert.equal(planOf("【ＭＯＣＨＩＣＡ】スタンダードプラン年間パック/20220201～使用分"), "スタンダード");
  for (const n of ["【MOCHICA】ライトプラン年間パック", "【MOCHICA】エントリープラン年間パック", "（アップグレード）データ利用→ミドルプラン", ""]) assert.equal(planOf(n), "", n);
  assert.deepEqual(termOf("2027-01", "2026-12-25"), { end: "2027-01-31", from: "2027-02-01", to: "2028-01-31", valid: "2027-01-24" });
  assert.deepEqual(termOf("2026-12", "2026-12-25"), { end: "2026-12-31", from: "2027-01-01", to: "2027-12-31", valid: "2026-12-31" });
  assert.equal(termOf("2027-02", "2027-01-15").to, "2028-02-29", "うるう年");
  const q = (o) => quoteOf({ prices: P, cycle: "2027-01", today: "2026-12-25", ...o });
  assert.deepEqual([q({ plan: "ミニマムプラン", opts: ["lineLight"] }).v.sum, q({ plan: "ミニマムプラン", opts: ["lineLight"] }).v.total], [480000, 528000]);
  assert.ok(q({ plan: "" }).error); assert.ok(q({ plan: "ライト" }).error); assert.ok(q({ plan: "ミニマムプラン", opts: ["x"] }).error);
  assert.ok(q({ plan: "ミニマムプラン", opts: ["lineLight", "lineStd"] }).error); assert.ok(q({ plan: "スタンダード", opts: ["richMenu"] }).error);
  assert.ok(q({ plan: "ミニマムプラン", prices: {} }).error, "金額が読めなければ作らない"); assert.ok(q({ plan: "ミニマムプラン", prices: null }).error);
  ok("金額・期間・有効期限");
}
const L = (o, k, at, price = PRICE[k]) => ({ OpportunityId: o, Opportunity: { CloseDate: at }, Product2: { Name: ITEMS[k].sf }, UnitPrice: price });
{
  assert.equal(lastDeal([]), null);
  const d = lastDeal([L("o3", "lineStd", "2026-06-01"), L("o2", "ミニマムプラン", "2026-02-01"), L("o2", "lineLight", "2026-02-01"), L("o1", "スタンダード", "2025-02-01")]);
  assert.deepEqual([d.plan, d.opts, d.at], ["ミニマムプラン", ["lineLight"], "2026-02-01"], "オプションだけの商談は飛ばす");
  const C = [{ Id: "003000000000001AAA", Name: "今", Email: "Now@example.jp" }, { Id: "003000000000002AAA", Name: "前", Email: "old@example.jp" }], ppl = [{ sfid: "003000000000002", name: "前", status: "left", reason: "退職", email: "" }];
  assert.deepEqual(checkTo("now@example.jp", { people: ppl, contacts: C }), {});
  assert.match(checkTo("old@example.jp", { people: ppl, contacts: C }).stop, /外れた/);
  assert.ok(checkTo("x@example.jp", { people: ppl, contacts: C }).warn);
  for (const v of ["", "a", "a@example.jp, b@example.jp", "a@example.jp\nBcc: b@example.jp", "x@neo-career.co.jp"]) assert.ok(checkTo(v, { contacts: C }).stop, v);
  assert.deepEqual(checkTo("saiyo@example.jp", { people: ppl, contacts: [{ Id: C[1].Id, Email: "saiyo@example.jp" }, { Id: C[0].Id, Email: "saiyo@example.jp" }] }), {}, "共用のアドレスは、残っている人がいれば止めない");
  ok("前回の受注・宛先の確かめ");
}
{ // 画面の宛先の候補
  globalThis.window = {}; (0, eval)(readFileSync(new URL("../public/mccsmail.js", import.meta.url), "utf8"));
  const p = (name, o) => ({ name, email: name + "@example.jp", left: false, main: false, front: false, ...o });
  assert.deepEqual(window.McCsMail.toList([p("窓", { front: true }), p("主", { main: true }), p("外", { left: true }), p("無", { email: "" })]).map((x) => x.tag), ["窓口", "今の採用担当"]);
  assert.equal(window.McCsMail.card(""), ""); assert.match(window.McCsMail.card("2027-01"), /c-mail/);
  delete globalThis.window;   // 残すと、PGlite がブラウザで動いていると思いこんで落ちる
  ok("宛先の候補");
}
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log("skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします");
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite(); const writes = []; let watch = false;
  const pool = { query: async (q, a) => { if (watch && !/^\s*SELECT/i.test(q)) writes.push(q); const r = await db.query(q, a); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [], app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const CS = "cs@example.com";
  const call = async (m, url, { user = TRIAL_USER, body } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, url);
    let code = 200, out, head = {}; const res = { status(c) { code = c; return this; }, set(h) { Object.assign(head, h); return this; }, json(j) { out = j; }, type() { return this; }, send(s) { out = /^\s*\{/.test(s) ? JSON.parse(s) : { html: s }; } };
    await r.fn({ user, params: { ...(url.match(r.re).groups || {}) }, body, query: {} }, res); return { code, head, ...out };
  };
  // 更新月は今の先の月で作る（試験の日付が過ぎても壊れないように）
  const soon = (n) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }, CY = soon(2);
  const A = "001000000000001", B = "001000000000002", never = () => { throw new Error("呼んではいけない"); };
  const cust = [A, B].map((id, i) => ({ id: id + "AAA", name: `株式会社テスト${i}`, inCsv: true, active: true, state: i ? "churn" : "active", csvRow: { end: CY, plan: "ライト" } }));
  let sfDown = false, google = true, admin = true, NOW = Date.now(), raise = null, price = 1; const mails = [];
  const front = { Id: "o1", Account__c: A + "AAA", CreatedDate: new Date().toISOString(), front_PIC__c: "003000000000001AAA", front_PIC__r: { Name: "山田 花子", Email: "yamada@example.jp", AccountId: A + "AAA" } };
  const mem = (email, name) => ({ email, name, active: true, businesses: ["MOCHICA"], biz_roles: { MOCHICA: ["cs"] } });
  registerMcCs(app, { pool, mochicaSet: async () => new Set([CS, TRIAL_USER]), isAdmin: () => admin, custData: async () => ({ rows: cust, csv: true, sfBase: "", notes: [] }), csvAccounts: async () => [], custVer: () => 0,
    listMembers: async () => [mem(CS, "試験 太郎"), mem(TRIAL_USER, "試験 次郎")], getSettings: async () => ({}), isConnected: async () => google, fromOf: async (u) => u, now: () => NOW, mailPageOpen: true,
    gmailSend: async (u, o) => { await new Promise((r) => setTimeout(r, 5)); if (raise) throw raise; mails.push({ u, ...o }); return { id: "g" + mails.length }; },
    sfQueryAll: async (_o, q) => { if (sfDown) throw new Error("SF"); if (/FROM PricebookEntry/.test(q)) return priceRows.map((x) => ({ ...x, UnitPrice: x.UnitPrice * price })); if (/FROM Onboading__c/.test(q)) return q.includes(A) ? [front] : []; if (/FROM Contact/.test(q)) return [{ Id: "003000000000001AAA", Name: "山田 花子", Email: "yamada@example.jp" }]; if (/FROM OpportunityLineItem/.test(q)) return [L("o", "ミニマムプラン", "2026-02-01"), L("o", "lineLight", "2026-02-01")]; return []; },
    sfOperator: async () => "x", createTask: never, updateTask: never, sfUpdateMany: never, sfCreate: never, sfUpdate: never, createCalendarEvent: never, deleteCalendarEvent: never, listCalendarEvents: async () => [] });
  const M = "/api/mochica/cs/mail/", b = (o) => ({ aid: A, cycle: CY, kind: "sched", ...o }), post = (k, body, user) => call("POST", M + k, { body, user });
  const stage = (n) => db.query(`INSERT INTO mc_cs_conf (key, val) VALUES ('mailStage', $1::jsonb) ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val`, [JSON.stringify({ stage: n })]);
  const page = (u) => call("GET", u.replace("https://example.test", ""), { user: undefined }), n = async (q) => (await db.query(q)).rows[0].n;
  // たたき台 → 確かめる、まで
  const ready = async (o, user) => { const d = await post("draft", b(o), user); return post("check", { ...b(o), to: d.to, person: d.person, ...(d.form ? { plan: d.form.plan, opts: d.form.opts } : {}), subject: d.subject, body: d.body }, user); };
  process.env.PUBLIC_URL = "https://example.test/";
  await call("GET", "/api/mochica/cs/overview");
  assert.equal((await page("/mq/" + newToken())).code, 404, "表がまだ無くても落ちない");
  assert.deepEqual([(await call("GET", "/api/mochica/cs/me")).mail, (await call("GET", "/api/mochica/cs/me", { user: CS })).mail, (await call("GET", "/api/mochica/cs/me")).mailStage], [true, false, 1], "はじめは段階1・福井さんだけ");
  for (const k of ["draft", "check", "send", "revoke", "settle"]) assert.equal((await post(k, b({ id: 1 }), CS)).code, 403, k);
  assert.equal((await post("draft", b(), "x@example.com")).code, 403);
  assert.deepEqual([(await post("draft", b({ aid: "001999999999999" }))).code, (await post("draft", b({ cycle: "2020-01" }))).code, (await post("draft", b({ cycle: "" }))).code, (await post("draft", b({ kind: "x" }))).code], [404, 409, 400, 400]);
  ok("使える人・入口の確かめ");

  let r = await post("draft", b()); assert.ok(r.stops.some((s) => /日程調整 URL がまだ/.test(s))); assert.match(r.body, /\{日程調整URL\}/);
  await db.query(`CREATE TABLE mc_book_me (owner TEXT, slug TEXT, closed BOOLEAN)`); await db.query(`INSERT INTO mc_book_me VALUES ($1,'abcdefghij',false),($2,'csslug0001',false)`, [TRIAL_USER, CS]);
  r = await post("draft", b()); assert.deepEqual([r.stops, r.warns, r.trial, r.to, r.person], [[], [], true, TRIAL_USER, "山田 花子"], "段階1の宛先は自分・名前は窓口");
  assert.match(r.body, /^株式会社テスト0\n山田 花子 様\n/); assert.match(r.body, /https:\/\/example\.test\/mb\/abcdefghij/);
  let k = await post("check", b({ to: "yamada@example.jp", subject: r.subject, body: r.body })); assert.deepEqual([k.ready, k.id], [false, null], "段階1ではお客様あてを控えない"); assert.equal(await n(`SELECT count(*)::int AS n FROM mc_cs_mails`), 0);
  assert.equal((await post("check", b({ subject: "件名\nBcc: x@example.jp", body: r.body }))).subject.includes("\n"), false); assert.equal((await post("check", b({ subject: "a", body: "URL を消した" }))).ready, false);
  google = false; assert.equal((await ready()).ready, false); google = true; assert.ok((await post("draft", b({ aid: B }))).stops.some((s) => /解約/.test(s)));
  assert.equal(mails.length, 0, "確かめるだけでは送らない"); ok("日程調整メール：文面・止める条件");

  // 試し送り：同時に2回押しても1通・本文は見せたもの・段階と活動記録は動かさない
  k = await ready(); assert.equal((await post("send", { id: k.id }, CS)).code, 403);
  let two = await Promise.all([post("send", { id: k.id }), post("send", { id: k.id })]); assert.deepEqual(two.map((x) => x.code).sort(), [200, 409]); assert.equal((await post("send", { id: k.id })).code, 409);
  assert.deepEqual(mails, [{ u: TRIAL_USER, to: TRIAL_USER, subject: k.subject, bodyText: k.body }], "宛先は1人・CC なし");
  assert.deepEqual([await n(`SELECT count(*)::int AS n FROM mc_cs_renew`), await n(`SELECT count(*)::int AS n FROM mc_cs_history WHERE kind='mail'`)], [0, 0]);
  // 控えの宛先を書きかえられても、段階1では送らない
  k = await ready(); await db.query(`UPDATE mc_cs_mails SET to_addr='yamada@example.jp' WHERE id=$1`, [k.id]); assert.equal((await post("send", { id: k.id })).code, 409);
  k = await ready(); await db.query(`UPDATE mc_cs_mails SET at=now() - interval '31 minutes' WHERE id=$1`, [k.id]); assert.equal((await post("send", { id: k.id })).code, 409, "古い確認では送らない");
  assert.equal((await post("send", { id: "x" })).code, 404); assert.equal(mails.length, 1); ok("試し送り：1通だけ・二重に押しても1通・段階1ではお客様に送れない");

  // 見積もり
  const Q = (o) => ({ kind: "quote", ...o });
  r = await post("draft", b(Q())); assert.deepEqual([r.form.plan, r.quote], ["", null], "売っていないプランの会社は、人がプランを選ぶまで作らない"); assert.ok(r.warns.some((s) => /もう売っていません/.test(s)));
  sfDown = true; r = await post("draft", b(Q({ plan: "ミニマムプラン" }))); assert.ok(r.stops.length, "SF が読めなければ止まる"); sfDown = false;
  const P1 = { plan: "ミニマムプラン", opts: ["lineLight"] }; r = await post("draft", b(Q(P1))); assert.deepEqual([r.quote.total, r.stops], [528000, []]); assert.match(r.body, /合計（税込）：528,000円/); assert.match(r.body, /\{見積書ページURL\}/);
  const chk = (o) => post("check", b(Q({ ...P1, subject: r.subject, body: r.body, ...o })));
  for (const o of [{ body: r.body.replace("528,000円", "1円") }, { body: r.body.replace("消費税（10%）：48,000円", "消費税（10%）：0円") }, { plan: "スタンダード", opts: [] }, { plan: "", opts: [] }, { body: r.body.replace("{見積書ページURL}", "") }]) assert.equal((await chk(o)).ready, false, JSON.stringify(o).slice(0, 40));
  k = await chk(); assert.equal(k.ready, true); assert.match(k.pageUrl, /^https:\/\/example\.test\/mq\/[A-Za-z0-9_-]{43}$/); assert.equal(k.body.split(k.pageUrl).length, 2);
  const k2 = await chk({ body: k.body }); assert.ok(k2.ready && k2.pageUrl !== k.pageUrl && !k2.body.includes(k.pageUrl), "戻って確かめ直すと、URL は新しいものだけになる");
  assert.equal((await page(k2.pageUrl)).code, 410, "送るまでは開けない"); assert.match((await call("GET", M + "preview/" + k2.id)).html, /528,000円/);
  price = 2; assert.equal((await post("send", { id: k2.id })).code, 200, "価格表は1時間おぼえるので、見せた金額のまま");
  NOW += 3601e3; const k3 = await (async () => { await db.query(`UPDATE mc_cs_mails SET at=$2::timestamptz WHERE id=$1`, [k.id, new Date(NOW).toISOString()]); return post("send", { id: k.id }); })(); assert.deepEqual([k3.code, /内容が変わりました/.test(k3.error)], [409, true], "価格が変わったら止める"); price = 1; NOW += 3601e3;
  ok("更新見積もり：金額は価格表・食い違いと値上げで止まる");

  // 見積書ページ：中身・見出し・期限・取り消し・書き込みなし
  watch = true; writes.length = 0; let pg = await page(k2.pageUrl);
  assert.equal(pg.code, 200); for (const s of ["株式会社テスト0 御中", "山田 花子 様", "480,000円", "48,000円", "528,000円", "御見積書"]) assert.ok(pg.html.includes(s), s);
  assert.ok(!pg.html.includes("株式会社テスト1") && !/<script/i.test(pg.html)); assert.match(pg.head["X-Robots-Tag"], /noindex/); assert.equal(pg.head["Cache-Control"], "no-store"); assert.equal(pg.head["Referrer-Policy"], "no-referrer");
  for (const u of ["/mq/1", "/mq/" + k2.id, "/mq/" + k2.pageUrl.split("/mq/")[1].slice(0, 42) + "!", "/mq/" + newToken()]) { const x = await page(u); assert.equal(x.code, 404, u); assert.equal(x.html, goneHtml()); }
  await page(k2.pageUrl); assert.deepEqual(writes, [], "開いただけでは何も書かない"); watch = false;
  const keep = NOW; NOW += 400 * 864e5; assert.equal((await page(k2.pageUrl)).code, 410, "期限が過ぎたら見えない"); NOW = keep;
  assert.equal((await call("GET", M + "log/" + A)).rows.find((x) => x.id === k2.id).page, k2.pageUrl);
  await post("revoke", { id: k2.id }); pg = await page(k2.pageUrl); assert.equal(pg.code, 410); assert.ok(!/テスト0|円/.test(pg.html), "取り消したら会社名も金額も出さない");
  await db.query(`UPDATE mc_cs_mails SET company='<script>x</script>', revoked_at=NULL WHERE id=$1`, [k2.id]); assert.ok(!/<script/i.test((await page(k2.pageUrl)).html), "文字はそのまま出さない");
  ok("見積書ページ：期限・取り消し・推測・書き込みなし");

  // 段階を上げる
  admin = false; assert.equal((await call("PUT", M + "stage", { body: { stage: 2 } })).code, 403); admin = true;
  assert.equal((await call("PUT", M + "stage", { body: { stage: 3 } })).code, 400, "1つずつ"); assert.equal((await call("PUT", M + "stage", { body: { stage: 2 } })).stage, 2);
  await db.query(`UPDATE mc_cs_mails SET at=now()`); NOW = Date.now(); mails.length = 0;
  r = await post("draft", b()); assert.deepEqual([r.to, r.trial, r.stops], ["yamada@example.jp", false, []], "お客様あては窓口がはじめの値");
  // ✕ の会社には注意を出す
  await db.query(`INSERT INTO mc_cs_renew (aid, cycle, kakudo) VALUES ($1,$2,'✕')`, [A, CY]); r = await post("draft", b(Q(P1))); assert.match(r.alerts[0], /✕/); assert.deepEqual((await post("draft", b())).alerts.length, 1); await db.query(`UPDATE mc_cs_renew SET kakudo='〇', rate=0.3`); r = await post("draft", b(Q(P1))); assert.deepEqual(r.alerts, []); assert.ok(r.warns.some((s) => /内部取引/.test(s)));
  // 窓口がおかしい会社
  front.front_PIC__r.AccountId = "001000000000009AAA"; front.front_PIC__r.Account = { Name: "別会社" }; assert.ok((await post("draft", b())).warns.some((s) => /別会社/.test(s))); front.front_PIC__r.AccountId = A + "AAA";
  const f0 = front.front_PIC__c; front.front_PIC__c = null; r = await post("draft", b()); assert.equal(r.to, ""); assert.ok(r.stops.length && r.warns.some((s) => /窓口が空/.test(s))); front.front_PIC__c = f0;
  ok("段階2・✕の注意・窓口の注意");

  // お客様あて：別々の確認を2人が同時に押しても1通
  await stage(3); const c1 = await ready(), c2 = await ready({}, CS); assert.ok(c1.ready && c2.ready);
  two = await Promise.all([post("send", { id: c1.id }), post("send", { id: c2.id }, CS)]); assert.deepEqual(two.map((x) => x.code).sort(), [200, 409]); assert.equal(mails.length, 1); assert.equal(mails[0].to, "yamada@example.jp");
  assert.equal((await db.query(`SELECT stage FROM mc_cs_renew WHERE aid=$1`, [A])).rows[0].stage, "日程調整メール"); assert.equal(await n(`SELECT count(*)::int AS n FROM mc_cs_history WHERE kind='mail' AND body LIKE '日程調整メールを%'`), 1);
  // 送り直しは理由があるときだけ・これも1通
  assert.equal((await ready()).ready, false); const why = { why: "届いていないと連絡があった" }, d1 = await ready(why), d2 = await ready(why, CS); assert.ok(d1.ready);
  two = await Promise.all([post("send", { id: d1.id }), post("send", { id: d2.id }, CS)]); assert.deepEqual(two.map((x) => x.code).sort(), [200, 409]); assert.equal(mails.length, 2);
  ok("お客様あて：同時に押しても1通・送り直しは理由つき・段階が進む");

  // 送れたか分からないときは、人が決めるまで送り直せない
  raise = new Error("fetch failed"); k = await ready(Q(P1)); let x = await post("send", { id: k.id }); assert.deepEqual([x.code, /分かりません/.test(x.error)], [502, true]); raise = null;
  assert.ok((await post("draft", b(Q(P1)))).stops.some((s) => /分からない/.test(s))); await post("settle", { id: k.id, sent: false }); assert.equal((await post("settle", { id: k.id, sent: true })).code, 409);
  raise = new Error("Gmail送信 400: bad"); k = await ready(Q(P1)); x = await post("send", { id: k.id }); assert.match(x.error, /送れていません/); raise = null; assert.equal((await page(k.pageUrl)).code, 410);
  k = await ready(Q(P1)); assert.equal((await post("send", { id: k.id })).code, 200, "送れなかったものは、確かめ直せば送れる"); admin = false; assert.equal((await post("revoke", { id: k.id }, CS)).code, 403); admin = true;
  // 段階2の5社
  await stage(2); for (let i = 0; i < 4; i++) await db.query(`INSERT INTO mc_cs_mails (aid, cycle, kind, trial, status, to_addr, subject, body, sender) VALUES ($1,$2,'sched',false,'sent','a@example.jp','s','b','x')`, ["n:別" + i, CY]);
  assert.equal((await post("draft", b(why))).stops.length, 0, "もう数えた会社は続けられる"); await db.query(`UPDATE mc_cs_mails SET aid='n:別4' WHERE aid=$1 AND NOT trial`, [A]).catch(() => {}); assert.ok((await post("draft", b())).stops.some((s) => /5 社まで/.test(s)));
  assert.equal(PAGE_OPEN, false, "お客様がログインなしで開ける設定が入るまでは、見積もりをお客様に送らない");
  ok("届いたか分からないとき・5社まで");
}
const many = rowsOf(20000, (i) => L("o" + (i % 5000), i % 4 ? "lineLight" : "ミニマムプラン", "2026-01-01"));
await perf("受注の品目 2万行から前回を選ぶ", () => lastDeal(many), { ms: 200, block: BUDGET.onceMs });
console.log(`\nすべて ok（${pass} 件）`);
