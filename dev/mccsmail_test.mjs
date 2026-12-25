// CS管理のワンボタンメール（server/mccsmail.js）の試験（2026-12-25）
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccsmail_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, BUDGET } from "./mcperf.mjs";
import { ITEMS, planOf, priceMap, quoteOf, termOf, lastDeal, checkTo, gate, stageOf, canUse, frontOf, live, newToken, TOKEN_RE, surelyFailed, goneHtml, TRIAL_USER, STAGE2_MAX, PAGE_OPEN, STAGE_WORDS, RESUME_WORDS, confOf, capStop, DAY, bareName, textStops, textAlerts, sfMailTask, sfMark, surelyNoTask, recipientsOf } from "../server/mccsmail.js";
import { registerMcCs, planPrice } from "../server/mccs.js";

let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
const PRICE = { "スタンダード": 780000, "ミドルプラン": 600000, "ミニマムプラン": 420000, "データ利用プラン": 60000, lineLight: 60000, lineStd: 180000, richMenu: 120000 };
const priceRows = Object.entries(ITEMS).map(([k, it]) => ({ Product2: { Name: it.sf }, UnitPrice: PRICE[k] }));

{ // 送る道は1つだけ・自動で回るものが無いこと・SF に書くのは活動を作る1か所だけ
  const src = readFileSync(new URL("../server/mccsmail.js", import.meta.url), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.equal(src.match(/await gmail\(/g).length, 1); assert.ok(!/setInterval|gmailCreateDraft|sfCreate\b|sfUpdate|updateTask|callLLM|fetch\(/.test(src)); assert.equal(src.match(/[^.\w]createTask\(/g).length, 1);
  ok("送る場所は1つ・自動送信なし・SF に書くのは活動だけ");
}
{ // 設定が読み取れないときは止まる側・1日の上限・文面の抜け・SF の活動の中身
  const c = (s, x, env) => confOf([s === undefined ? null : { key: "mailStage", val: s }, x === undefined ? null : { key: "mailStop", val: x }].filter(Boolean), env);
  assert.deepEqual([c().stage, c().stop, c({ stage: 3 }).stop, c({ stage: 3 }, { stop: false }).stop], [1, "", "", ""]);
  for (const s of [null, {}, { stage: "3" }, { stage: 9 }, 3]) assert.ok(c(s).stage === 1 && c(s).stop && c(s).bad, "段階がおかしければ全部止める");
  for (const x of [null, {}, { stop: true }, { stop: "no" }, 1]) assert.ok(c({ stage: 3 }, x).stop, "停止の印がおかしければ止める"); assert.ok(c({ stage: 3 }, { stop: false }, { MC_CS_MAIL_OFF: "1" }).stop);
  for (const v of ["yes", "stop", "オン", "TRUE", "on", " 1 "]) assert.ok(c({ stage: 3 }, { stop: false }, { MC_CS_MAIL_OFF: v }).stop, "止めたつもりの値なら止める：" + v); for (const v of ["", " ", "0", "false", "OFF"]) assert.equal(c({ stage: 3 }, { stop: false }, { MC_CS_MAIL_OFF: v }).stop, "", v);
  const k = (o, p) => capStop({ stage: 3, trial: false, aid: "a", c: { me: 0, all: 0, company: 0, trial: 0, aids: [], ...o }, ...p });
  assert.equal(k({}), ""); assert.equal(k({ me: DAY.me - 1 }), ""); assert.match(k({ me: DAY.me }), /今日/); assert.ok(k({ all: DAY.all })); assert.ok(k({ company: DAY.company })); assert.equal(k({ me: DAY.me }, { add: 0 }), ""); assert.ok(k({ trial: DAY.trial }, { trial: true })); assert.equal(k({ me: 99 }, { trial: true }), "");
  assert.ok(k({ aids: ["1", "2", "3", "4", "5"] }, { stage: 2 })); assert.ok(k({ aids: ["1", "2", "3", "4", "5", "a"] }, { stage: 2, add: 0 }), "2つのサーバーで同時に数えても6社目は止まる");
  const T = (o) => textStops({ subject: "件名", body: "株式会社甲\n山田 様\nhttps://e.test/mb/me 60,000円", company: "株式会社甲", person: "山田", kind: "sched", url: "https://e.test/mb/me", base: "https://e.test", ...o });
  assert.deepEqual(T({}), []);
  for (const o of [{ company: "" }, { company: "株式会社乙" }, { person: "佐藤" }, { body: "株式会社甲\n 様\n山田 様" }, { subject: "undefined" }, { body: "株式会社甲\n山田 様\n合計：0円" }, { subject: "{会社名}" }, { body: "株式会社甲\n山田 様\nhttps://e.test/mb/other" }, { body: "株式会社甲\n山田 様\nhttps://e.test/mq/abc" }, { body: "株式会社甲商事\n山田 様" }, { body: "株式会社乙\n山田 様\n株式会社甲" }, { subject: "{ここに二十一文字よりも長い差し込みの印が残っていたとき}" }, { subject: "｛会社名｝" }]) assert.ok(T(o).length, JSON.stringify(o));
  assert.deepEqual(T({ body: "\n株式会社甲 御中\n山田 様" }), []);
  const q0 = { sum: 480000, tax: 48000, total: 528000, items: [{ price: 420000 }, { price: 60000 }] }, al = (body, quote = q0) => textAlerts({ subject: "件名", body, quote });
  assert.deepEqual(al("【MOCHICA】小計：480,000円 税 48,000円 計 528,000円 ・420,000円 60,000 円 48万円"), [], "見積もりの数だけなら何も言わない");
  for (const s of ["特別価格 100,000円", "１００，０００円", "10万円", "¥100,000", "十万円"]) { assert.match(al(s)[0] || "", /見積もりに無い金額/, s); assert.match(al(s, null)[0] || "", /金額が書かれています/, s); }
  for (const s of ["【会社名】", "【ご担当者名を入れる】", "○○株式会社", "〇〇様"]) assert.match(al(s)[0] || "", /書きかえ忘れ/, s);
  assert.deepEqual(["山田 花子様", "山田さん", " 山田 ", "様"].map(bareName), ["山田 花子", "山田", "山田", ""]);
  const url = "https://e.test/mq/" + newToken(), t = sfMailTask({ id: 12, what_id: "a01", contact_id: "", kind: "quote", cycle: "2027-01", person: "山田", to_addr: "y@example.jp", subject: `見積もり ${url}`, sender_name: "試験", resend_why: url, quote: { items: [{ name: "A" }], total: 528000, valid: "2027-01-24" } }, "2026-12-25");
  assert.ok(!JSON.stringify(t).includes("/mq/"), "見積書の URL は残さない"); assert.deepEqual([t.WhatId, t.Subject, t.Status, "WhoId" in t], ["a01", "2026-12-25_メール_試験", "完了", false]); assert.ok(t.Description.includes(sfMark(12)) && t.Description.includes("528,000円"));
  assert.ok(surelyNoTask(new Error("SF task 400: x")) && !surelyNoTask(new Error("SF task 503: x")) && !surelyNoTask(new Error("fetch failed")));
  ok("設定が読めない・上限・文面の抜け・SF の活動の中身");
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
  assert.ok(checkTo("x@example.jp", { people: ppl, contacts: C }).stop);
  const one = (o, p) => checkTo("a@example.jp", { contacts: [{ Id: "003000000000005AAA", Name: "鈴木 一", Email: "a@example.jp", ...o }], ...p });
  assert.match(one({ Name: "鈴木 一（退職）" }).stop, /退職/); assert.match(one({ Title: "2025年退社" }).stop, /退職/); assert.match(one({ HasOptedOutOfEmail: true }).stop, /配信停止/); assert.match(one({ IsEmailBounced: true }).alerts[0], /届かなかった/);
  assert.match(one({}, { people: [{ status: "left", name: "鈴木一" }] }).stop, /外れた/, "番号もメールも無い控えは名前で当てる"); assert.match(one({}, { person: "山田" }).alerts[0], /鈴木 一/); assert.deepEqual([one({}, { person: "鈴木" }), one({}, { person: "鈴木　一" }), one({}, { person: "" })], [{}, {}, {}]);
  for (const v of ["", "a", "a@example.jp, b@example.jp", "a@example.jp\nBcc: b@example.jp", "x@neo-career.co.jp"]) assert.ok(checkTo(v, { contacts: C }).stop, v);
  assert.deepEqual(checkTo("saiyo@example.jp", { people: ppl, contacts: [{ Id: C[1].Id, Email: "saiyo@example.jp" }, { Id: C[0].Id, Email: "saiyo@example.jp" }] }), {}, "共用のアドレスは、残っている人がいれば止めない");
  ok("前回の受注・宛先の確かめ");
}
{ // 宛先は人の番号と取引先の番号で決める：並び順が変わっても同じ・別の取引先の人は入らない
  const S1 = "001000000000001", c = (n, o) => ({ Id: `00300000000000${n}AAA`, AccountId: S1 + "AAA", Name: "人" + n, Email: `p${n}@example.jp`, ...o }), other = { AccountId: "001000000000009AAA" };
  const r = (contacts, o) => recipientsOf({ sfId: S1, contacts, ...o }), ids = (x) => x.list.map((y) => y.id).sort(), f = c(2);
  const a = r([c(1), c(2), c(3)], { front: f }), z = r([c(3), c(2), c(1)], { front: f }); assert.deepEqual([a.first, z.first], ["c:003000000000002", "c:003000000000002"]); assert.deepEqual(ids(a), ids(z));
  const w = r([c(9, other), c(1), c(2)], { front: c(9, other) }); assert.deepEqual([w.first, ids(w)], ["", ["c:003000000000001", "c:003000000000002"]], "先頭が別の取引先の人でも入らず、代わりに先頭の人を選びもしない");
  assert.equal(r([c(1), c(2)], { front: c(9, other), people: [{ id: 5, sfid: "003000000000002", name: "人2", status: "active", main: true }] }).first, "c:003000000000002", "窓口が使えなければ、今の採用担当");
  assert.deepEqual(r([], { front: c(9, other), people: [{ id: 5, sfid: "003000000000009", name: "人9", email: "p9@example.jp", status: "active", main: true }] }).list, [], "別の取引先の人を今の採用担当にしても送れない");
  assert.deepEqual(r([c(1, { AccountId: undefined })], {}).list, [], "取引先が分からない人は入れない"); assert.deepEqual(r([c(1)], { sfId: "" }).list, []);
  assert.deepEqual(ids(r([c(1), c(2, { Email: null })], { people: [{ id: 1, sfid: "003000000000001", status: "left" }, { id: 7, sfid: "", name: "新任", email: "n@example.jp", status: "active" }] })), ["p:7"]);
  assert.equal(r([], { front: f }).first, "c:003000000000002", "多くて読み切れなかった窓口も、取引先が同じなら使う");
  const twins = r([c(1, { Email: "saiyo@example.jp" }), c(2, { Email: "saiyo@example.jp" })], { front: f }); assert.deepEqual([twins.list.length, twins.list.find((x) => x.id === twins.first).name], [2, "人2"], "共用のアドレスでも人を取り違えない");
  globalThis.window = {}; (0, eval)(readFileSync(new URL("../public/mccsmail.js", import.meta.url), "utf8"));
  assert.equal(window.McCsMail.card(""), ""); assert.match(window.McCsMail.card("2027-01"), /c-mail/);
  delete globalThis.window;   // 残すと、PGlite がブラウザで動いていると思いこんで落ちる
  assert.ok(!/pplCtx|\.ppl\b/.test(readFileSync(new URL("../public/mccsmail.js", import.meta.url), "utf8")), "会社の画面の並びを宛先に使わない");
  ok("宛先は番号で決める・別の取引先の人は入らない");
}
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log("skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします");
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite(); const writes = [], hooks = { sending: null, noSent: false }; let watch = false;   // sending：「送信中」の印を付けた直後に割り込むもの（もう1台のサーバーのかわり）
  const pool = { query: async (q, a) => { if (watch && !/^\s*SELECT/i.test(q)) writes.push(q); if (hooks.noSent && /SET status='sent'/.test(q)) return { rows: [], rowCount: 0 }; if (hooks.sending && /SET status='sending'/.test(q)) { const f = hooks.sending; hooks.sending = null; const r = await db.query(q, a); await f(); return { rows: r.rows, rowCount: r.affectedRows }; } const r = await db.query(q, a); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [], app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const CS = "cs@example.com";
  const call = async (m, url, { user = TRIAL_USER, body, imp } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, url);
    let code = 200, out, head = {}; const res = { status(c) { code = c; return this; }, set(h) { Object.assign(head, h); return this; }, json(j) { out = j; }, type() { return this; }, send(s) { out = /^\s*\{/.test(s) ? JSON.parse(s) : { html: s }; } };
    await r.fn({ user, impersonatorFrom: imp === "token" ? null : imp || null, viaToken: imp === "token", params: { ...(url.match(r.re).groups || {}) }, body, query: {} }, res); return { code, head, ...out };
  };
  // 更新月は今の先の月で作る（試験の日付が過ぎても壊れないように）
  const soon = (n) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }, CY = soon(2);
  const A = "001000000000001", B = "001000000000002", never = () => { throw new Error("呼んではいけない"); };
  const cust = [A, B].map((id, i) => ({ id: id + "AAA", name: `株式会社テスト${i}`, inCsv: true, active: true, state: i ? "churn" : "active", csvRow: { end: CY, plan: "ライト" } }));
  let sfDown = false, google = true, admin = true, NOW = Date.now(), raise = null, price = 1, fromAddr = "", status = "ユーザー", flag = {}, cons = () => [{ Id: "003000000000001AAA", AccountId: A + "AAA", Name: "山田 花子", Email: "yamada@example.jp", ...flag }], sfRaise = null, sfLate = false, wide = [], mailSf = true, leads = [], leadSf = true, setOk = true, onSend = null, onTask = null, hang = null; const mails = [], tasks = [];
  const front = { Id: "o1", Account__c: A + "AAA", CreatedDate: new Date().toISOString(), front_PIC__c: "003000000000001AAA", front_PIC__r: { Name: "山田 花子", Email: "yamada@example.jp", AccountId: A + "AAA" } };
  const mem = (email, name) => ({ email, name, active: true, businesses: ["MOCHICA"], biz_roles: { MOCHICA: ["cs"] } });
  const deps = { pool, mailSfTimeoutMs: 300, mochicaSet: async () => new Set([CS, TRIAL_USER, "naibu", "noname@example.com"]), isAdmin: () => admin, custData: async () => ({ rows: cust, csv: true, sfBase: "", notes: [] }), csvAccounts: async () => [], custVer: () => 0,
    listMembers: async () => [mem(CS, "試験 太郎"), mem(TRIAL_USER, "試験 次郎")], getSettings: async () => { if (!setOk) throw new Error("設定"); return {}; }, isConnected: async () => google, fromOf: async (u) => fromAddr || u, now: () => NOW, mailPageOpen: true,
    gmailSend: async (u, o) => { await new Promise((r) => setTimeout(r, 5)); if (raise) throw raise; mails.push({ u, ...o }); return { id: "g" + mails.length }; },
    sfQueryAll: async (_o, q) => { if (sfDown) throw new Error("SF"); if (/FROM PricebookEntry/.test(q)) return priceRows.map((x) => ({ ...x, UnitPrice: x.UnitPrice * price })); if (/FROM Onboading__c/.test(q)) return q.includes(A) ? [front] : []; if (/FROM Task/.test(q)) { if (onTask) await onTask(); } if (/FROM Task/.test(q)) return tasks.filter((t) => !t.hidden).map((t, i) => ({ Id: t.id, Description: t.Description })); if (/FROM Account WHERE/.test(q)) return [{ Id: A, acount_status__c: status }];
      if (/FROM Lead WHERE Email/.test(q)) { if (!leadSf) throw new Error("SF"); assert.match(q, /HasOptedOutOfEmail = true/); return leads.filter((x) => q.includes(`'${x}'`)).map(() => ({ Id: "00Q1" })); }
      if (/FROM Contact WHERE Email/.test(q)) { if (!mailSf) throw new Error("SF"); assert.match(q, /HasOptedOutOfEmail/); return [...cons(), { Id: "003000000000099AAA", AccountId: "001000000000009AAA", Name: "別 太郎", Email: "betsu@example.jp", Account: { Name: "別会社" } }, ...wide].filter((x) => q.includes(`'${String(x.Email).toLowerCase()}'`)); } if (/FROM Contact/.test(q)) return cons(); if (/FROM OpportunityLineItem/.test(q)) return [L("o", "ミニマムプラン", "2026-02-01"), L("o", "lineLight", "2026-02-01")]; return []; },
    sfOperator: async () => "x", sfActor: async (rq) => rq.user, sfUserIdByEmail: async () => "005x",
    createTask: async (o, d) => { if (hang) await hang; await new Promise((r) => setTimeout(r, 5)); if (sfRaise && !sfLate) throw sfRaise; tasks.push({ id: "00T" + (tasks.length + 1), o, ...d }); if (sfRaise) throw sfRaise; return { id: tasks.at(-1).id }; }, updateTask: never, sfUpdateMany: never, sfCreate: never, sfUpdate: never, createCalendarEvent: never, deleteCalendarEvent: never, listCalendarEvents: async () => [] };
  registerMcCs(app, deps);
  const YH = "c:003000000000001", seals = new Map();   // 画面と同じように、確かめたときの印を送るときに返す
  const M = "/api/mochica/cs/mail/", b = (o) => ({ aid: A, cycle: CY, kind: "sched", ...o }), post = async (k, body, user, imp) => { const r = await call("POST", M + k, { body: k === "send" ? { seal: seals.get(body.id), ack: true, ...body } : body, user, imp }); if (k === "check" && r.id) seals.set(r.id, r.seal); return r; };
  const stage = (n) => db.query(`INSERT INTO mc_cs_conf (key, val) VALUES ('mailStage', $1::jsonb) ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val`, [JSON.stringify({ stage: n })]);
  const page = (u) => call("GET", u.replace("https://example.test", ""), { user: undefined }), n = async (q) => (await db.query(q)).rows[0].n;
  // たたき台 → 確かめる、まで
  const ready = async (o, user) => { const d = await post("draft", b(o), user); return post("check", { ...b(o), who: d.who, to: d.to, person: d.person, ...(d.form ? { plan: d.form.plan, opts: d.form.opts } : {}), subject: d.subject, body: d.body }, user); };
  process.env.PUBLIC_URL = "https://example.test/";
  await call("GET", "/api/mochica/cs/overview");
  assert.equal((await page("/mq/" + newToken())).code, 404, "表がまだ無くても落ちない");
  assert.deepEqual([(await call("GET", "/api/mochica/cs/me")).mail, (await call("GET", "/api/mochica/cs/me", { user: CS })).mail, (await call("GET", "/api/mochica/cs/me")).mailStage], [true, false, 1], "はじめは段階1・福井さんだけ");
  for (const k of ["draft", "check", "send"]) assert.equal((await post(k, b({ id: 1 }), CS)).code, 403, k); for (const k of ["revoke", "settle", "sf"]) assert.equal((await post(k, b({ id: 1 }), CS)).code, 404, k);
  assert.equal((await post("draft", b(), "x@example.com")).code, 403);
  assert.deepEqual([(await post("draft", b({ aid: "001999999999999" }))).code, (await post("draft", b({ cycle: "2020-01" }))).code, (await post("draft", b({ cycle: "" }))).code, (await post("draft", b({ kind: "x" }))).code], [404, 409, 400, 400]);
  ok("使える人・入口の確かめ");

  let r = await post("draft", b()); assert.ok(r.stops.some((s) => /日程調整 URL がまだ/.test(s))); assert.match(r.body, /\{日程調整URL\}/);
  await db.query(`CREATE TABLE mc_book_me (owner TEXT, slug TEXT, closed BOOLEAN)`); await db.query(`INSERT INTO mc_book_me VALUES ($1,'abcdefghij',false),($2,'csslug0001',false)`, [TRIAL_USER, CS]);
  r = await post("draft", b()); assert.deepEqual([r.stops, r.warns, r.trial, r.to, r.person], [[], [], true, TRIAL_USER, "山田 花子"], "段階1の宛先は自分・名前は窓口");
  assert.match(r.body, /^株式会社テスト0\n山田 花子 様\n/); assert.match(r.body, /https:\/\/example\.test\/mb\/abcdefghij/);
  let k = await post("check", b({ who: YH, subject: r.subject, body: r.body })); assert.deepEqual([k.ready, k.id], [false, null], "段階1ではお客様あてを控えない"); assert.equal(await n(`SELECT count(*)::int AS n FROM mc_cs_mails`), 0);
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
  NOW += 3601e3; const k3 = await (async () => { await db.query(`UPDATE mc_cs_mails SET status='draft', at=$2::timestamptz WHERE id=$1`, [k.id, new Date(NOW).toISOString()]); return post("send", { id: k.id }); })(); assert.deepEqual([k3.code, /内容が変わりました/.test(k3.error)], [409, true], "価格が変わったら止める"); price = 1; NOW += 3601e3;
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
  const up = (body, o) => call("PUT", M + "stage", { body, ...o }), W2 = { stage: 2, from: 1, words: STAGE_WORDS[2] };
  admin = false; assert.equal((await up(W2)).code, 403); admin = true;
  assert.deepEqual([(await up({ ...W2, stage: 3 })).code, (await up({ stage: 2 })).code, (await up({ ...W2, words: "はい" })).code, (await up({ ...W2, stage: "2" })).code, (await up({ ...W2, from: 2 })).code, (await up(W2, { imp: "x@example.com" })).code], [400, 409, 400, 400, 409, 403], "1つずつ・言葉つき・古い画面と代理ログインは不可");
  await db.query(`UPDATE mc_cs_mails SET status='failed' WHERE status='sent'`); assert.match((await up(W2)).error, /試し送りが1通も/); await db.query(`UPDATE mc_cs_mails SET status='sent' WHERE status='failed' AND sent_at IS NOT NULL`);
  assert.equal((await up(W2)).stage, 2); assert.match((await up({ stage: 3, from: 2, words: STAGE_WORDS[3] })).error, /1通も送っていません/);
  assert.equal(tasks.length, 0, "試し送りでは SF に書かない");
  await db.query(`UPDATE mc_cs_mails SET at=now()`); NOW = Date.now(); mails.length = 0;
  r = await post("draft", b()); assert.deepEqual([r.to, r.trial, r.stops], ["yamada@example.jp", false, []], "お客様あては窓口がはじめの値");
  // ✕ の会社には注意を出す
  await db.query(`INSERT INTO mc_cs_renew (aid, cycle, kakudo) VALUES ($1,$2,'✕')`, [A, CY]); r = await post("draft", b(Q(P1))); assert.match(r.alerts[0], /✕/); assert.deepEqual((await post("draft", b())).alerts.length, 1); await db.query(`UPDATE mc_cs_renew SET kakudo='〇', rate=0.3`); r = await post("draft", b(Q(P1))); assert.deepEqual(r.alerts, []); assert.ok(r.warns.some((s) => /内部取引/.test(s)));
  // 窓口がおかしい会社
  front.front_PIC__r.AccountId = "001000000000009AAA"; front.front_PIC__r.Account = { Name: "別会社" }; r = await post("draft", b()); assert.ok(r.warns.some((s) => /別会社/.test(s))); front.front_PIC__r.AccountId = A + "AAA";
  const f0 = front.front_PIC__c; front.front_PIC__c = null; r = await post("draft", b()); assert.equal(r.to, ""); assert.ok(r.stops.length && r.warns.some((s) => /窓口が空/.test(s))); front.front_PIC__c = f0;
  ok("段階2・✕の注意・窓口の注意");

  // 送ってはいけない相手・設定で止まる。どれも1通も送られない
  const why0 = async (re, o) => { const r = await ready(o); assert.ok(!r.ready && r.stops.some((s) => re.test(s)), `${re} / ${r.stops}`); };
  flag = { HasOptedOutOfEmail: true }; await why0(/配信停止/); flag = { Title: "退職" }; assert.deepEqual([(await post("draft", b())).who, (await post("draft", b())).list], ["", []]); assert.ok((await post("draft", b({ who: YH }))).stops.some((s) => /退職/.test(s))); flag = { IsEmailBounced: true }; assert.match((await post("draft", b())).alerts[0], /届かなかった/); flag = {};
  status = "過去ユーザー"; await why0(/過去ユーザー/); status = "新規"; assert.match((await post("draft", b())).alerts[0], /「新規」/); status = "ユーザー";
  front.OB_Cancellation__c = true; await why0(/解約の印/); front.OB_Cancellation__c = false; fromAddr = "other@example.com"; await why0(/返信が別の受信箱/); fromAddr = "";
  await db.query(`CREATE TABLE mail_optout (email TEXT)`); await db.query(`INSERT INTO mail_optout VALUES ('yamada@example.jp')`); await why0(/配信停止を申し出/); await db.query(`DROP TABLE mail_optout`);
  await db.query(`CREATE TABLE mc_mail_optout (addr TEXT)`); await db.query(`INSERT INTO mc_mail_optout VALUES ('yamada@example.jp')`); await why0(/配信停止を申し出/); await db.query(`ALTER TABLE mc_mail_optout RENAME addr TO x`); await why0(/台帳を読めません/); await db.query(`DROP TABLE mc_mail_optout`);
  // 宛先は番号で選ぶ。アドレスだけ・この会社にいない番号・見せた相手と違うものは通さない
  assert.ok((await post("draft", b({ to: "betsu@example.jp" }))).stops.some((s) => /宛先が違います/.test(s))); assert.ok((await post("draft", b({ who: "c:003000000000099" }))).stops.some((s) => /送れる相手ではありません/.test(s))); assert.ok((await post("draft", b({ who: YH, person: "佐藤" }))).stops.some((s) => /宛先が違います/.test(s)));
  const pid = (await db.query(`INSERT INTO mc_cs_people (aid, name, email) VALUES ($1,'別 太郎','betsu@example.jp') RETURNING id`, [A])).rows[0].id; r = await post("draft", b({ who: "p:" + pid })); assert.equal(r.to, "betsu@example.jp"); assert.ok(r.stops.some((s) => /別の取引先「別会社」/.test(s)), "控えに足しても、SF で別の取引先の人なら送れない"); await db.query(`DELETE FROM mc_cs_people`);
  // 窓口が別の取引先の人で、その人が並びの先頭に来たとき（2026-12-25 夜の窓口の直し）
  const own0 = { ...front }, consA = cons, far = { Id: "003000000000099AAA", AccountId: "001000000000009AAA", Name: "別 太郎", Email: "betsu@example.jp" }, foreign = () => { front.front_PIC__c = far.Id; front.front_PIC__r = { ...far, Account: { Name: "別会社" } }; cons = () => [far, ...consA()]; }, home = () => { Object.assign(front, own0); cons = consA; };
  foreign(); r = await post("draft", b()); assert.deepEqual([r.who, r.to, r.list.map((x) => x.email)], ["", "", ["yamada@example.jp"]]); assert.ok(r.stops.length && r.warns.some((s) => /ここからは送れません/.test(s))); assert.ok((await post("draft", b({ who: "c:" + far.Id.slice(0, 15) }))).stops.some((s) => /送れる相手ではありません/.test(s))); assert.equal((await post("draft", b({ who: YH }))).to, "yamada@example.jp", "この会社の人は番号で選べる");
  const det = await call("GET", "/api/mochica/cs/call/account/" + A); assert.equal(det.sf.contacts[0].Id, far.Id, "会社の画面では別の取引先の人が先頭に来ている状態で試している"); home();
  assert.equal((await post("check", b(), TRIAL_USER, "x@example.com")).code, 403, "代理ログイン中は確かめられない");
  // 確かめたあとに変わったら送らない
  const late = async (re, change, back, send = {}) => { const k = await ready(); assert.ok(k.ready, k.stops.join()); await change(k); const x = await post("send", { id: k.id, ...send }); assert.ok(x.code === 409 && re.test(x.error), `${re} / ${x.code} ${x.error}`); await back(); };
  const nop = async () => {}, conf = (key, val) => db.query(`INSERT INTO mc_cs_conf (key, val) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val`, [key, JSON.stringify(val)]);
  await late(/合いません/, (k) => db.query(`UPDATE mc_cs_mails SET to_addr='betsu@example.jp' WHERE id=$1`, [k.id]), nop); await late(/合いません/, nop, nop, { seal: "" });
  await late(/古くなっています/, () => ready(), nop); await late(/配信停止/, async () => { flag = { HasOptedOutOfEmail: true }; }, async () => { flag = {}; }); await late(/過去ユーザー/, async () => { status = "過去ユーザー"; }, async () => { status = "ユーザー"; });
  await late(/新しい注意/, () => db.query(`UPDATE mc_cs_renew SET kakudo='✕'`), nop); await late(/赤い注意/, nop, () => db.query(`UPDATE mc_cs_renew SET kakudo='〇'`), { ack: false });
  // 画面を開いたあとに変わる：並びだけなら同じ人のまま・窓口が替わったら止まる・選んだ人のアドレスや取引先が変わったら止まる
  { const k = await ready(); cons = () => [{ Id: "003000000000005AAA", AccountId: A + "AAA", Name: "先頭 一", Email: "first@example.jp" }, ...consA()]; const d = await post("draft", b({ who: k.who, to: k.to, person: k.person })); assert.deepEqual([d.to, d.person, d.stops], ["yamada@example.jp", "山田 花子", []]); cons = consA; }
  await late(/新しい注意|送れる相手/, foreign, home); await late(/宛先が違います/, async () => { cons = () => [{ ...consA()[0], Email: "new@example.jp" }]; front.front_PIC__r = { ...own0.front_PIC__r, Email: "new@example.jp" }; }, home);
  await late(/宛先が違います/, async () => { cons = () => [{ ...consA()[0], Name: "別の人" }]; }, home); await late(/送れる相手ではありません/, async () => { cons = () => []; front.front_PIC__r = { ...own0.front_PIC__r, AccountId: "001000000000009AAA" }; }, home);
  await late(/読み取れない/, () => conf("mailStage", { stage: "2" }), () => conf("mailStage", { stage: 2 })); await late(/試し送りの段階/, () => conf("mailStage", { stage: 1 }), () => conf("mailStage", { stage: 2 }));
  await late(/MC_CS_MAIL_OFF/, async () => { process.env.MC_CS_MAIL_OFF = "1"; }, async () => { delete process.env.MC_CS_MAIL_OFF; });
  await late(/全部止めています/, () => call("PUT", M + "stop", { body: {}, user: CS }), nop); assert.ok((await call("GET", "/api/mochica/cs/me")).mailStop); assert.match((await up({ stage: 3, from: 2, words: STAGE_WORDS[3] })).error, /再開してから/);
  assert.deepEqual([(await call("PUT", M + "stop", { body: { stop: false } })).code, (await call("PUT", M + "stop", { body: { stop: false, words: RESUME_WORDS } })).stopped], [400, ""]);
  k = await ready(); assert.equal((await post("send", { id: k.id }, TRIAL_USER, "x@example.com")).code, 403, "代理ログインでは送れない"); assert.equal((await post("send", { id: k.id }, TRIAL_USER, "token")).code, 403, "API の鍵では送れない"); assert.equal((await up({ stage: 3, from: 2, words: STAGE_WORDS[3] }, { imp: "token" })).code, 403);
  await db.query(`ALTER TABLE mc_cs_conf RENAME TO conf_x`); assert.equal((await post("send", { id: k.id })).code, 500, "設定が読めなければ送らない"); await db.query(`ALTER TABLE conf_x RENAME TO mc_cs_conf`);
  // 1日の上限
  await db.query(`INSERT INTO mc_cs_mails (aid, cycle, kind, trial, status, to_addr, subject, body, sender) SELECT 'n:上'||(i%2), 'c'||i, 'sched', false, 'sent', 'z@example.jp', 's', 'b', $1 FROM generate_series(1,${DAY.me}) i`, [TRIAL_USER]);
  await why0(/上限/); await db.query(`UPDATE mc_cs_mails SET at=now() - interval '25 hours' WHERE aid LIKE 'n:上%'`); assert.ok((await ready()).ready, "次の日は送れる"); await db.query(`DELETE FROM mc_cs_mails WHERE aid LIKE 'n:上%'`);
  assert.deepEqual([mails.length, tasks.length], [0, 0], "ここまで1通も送らず、SF にも書かない"); ok("送ってはいけない相手・確認のあとの変化・停止・上限・代理ログイン");

  // お客様あて：別々の確認を2人が同時に押しても1通
  await stage(3); const c1 = await ready(), c2 = await ready({}, CS); assert.ok(c1.ready && c2.ready);
  two = await Promise.all([post("send", { id: c1.id }), post("send", { id: c2.id }, CS)]); assert.deepEqual(two.map((x) => x.code).sort(), [200, 409]); assert.equal(mails.length, 1); assert.equal(mails[0].to, "yamada@example.jp");
  assert.equal((await db.query(`SELECT stage FROM mc_cs_renew WHERE aid=$1`, [A])).rows[0].stage, "日程調整メール"); assert.equal(await n(`SELECT count(*)::int AS n FROM mc_cs_history WHERE kind='mail' AND body LIKE '日程調整メールを%'`), 1);
  // 送り直しは理由があるときだけ・これも1通
  assert.equal((await ready()).ready, false); const why = { why: "届いていないと連絡があった" }, d1 = await ready(why), d2 = await ready(why, CS); assert.ok(d1.ready);
  two = await Promise.all([post("send", { id: d1.id }), post("send", { id: d2.id }, CS)]); assert.deepEqual(two.map((x) => x.code).sort(), [200, 409]); assert.equal(mails.length, 2);
  ok("お客様あて：同時に押しても1通・送り直しは理由つき・段階が進む");

  // SF の活動：送れた1通に1件・この会社の人を付ける・書けなくてもメールは送り直さない・記録だけやり直せる・2件にならない
  assert.equal(tasks.length, 2); assert.deepEqual([tasks[0].WhatId, tasks[0].WhoId, tasks[0].Status], ["o1", "003000000000001AAA", "完了"]); assert.match(tasks[0].Subject, /^\d{4}-\d\d-\d\d_メール_試験/);
  const last = async () => (await call("GET", M + "log/" + A)).rows[0], old = () => db.query(`UPDATE mc_cs_mails SET sf_try_at = now() - interval '10 minutes' WHERE sf_task_id IS NULL`), again = async () => { const k = await ready({ why: "再送" }); assert.ok(k.ready, k.stops.join()); return post("send", { id: k.id }); };
  await db.query(`UPDATE mc_cs_mails SET at=now() - interval '2 days'`); assert.equal((await last()).sf, "done");
  sfRaise = new Error("SF task 400: x"); let s = await again(), m0 = mails.length, id = (await last()).id; assert.deepEqual([s.code, s.sent, /SF の活動には書けません/.test(s.warn), (await last()).sf], [200, true, true, "todo"]); sfRaise = null;
  two = await Promise.all([post("sf", { id }), post("sf", { id })]); assert.ok(two.some((x) => x.code === 200)); assert.equal((await post("sf", { id })).already, true); assert.deepEqual([tasks.length, mails.length, (await last()).sf], [3, m0, "done"], "記録だけやり直す・活動は1件・メールは増えない");
  // SF には作られたのに、返事の前に通信が切れた
  sfRaise = new Error("fetch failed"); sfLate = true; s = await again(); id = (await last()).id; m0 = mails.length; sfRaise = null; sfLate = false; assert.equal(tasks.length, 4); assert.match((await post("sf", { id })).error, /待ってから/); await old(); assert.equal((await post("sf", { id })).code, 200); assert.deepEqual([tasks.length, mails.length], [4, m0], "もうある活動を見つけて、2件目を作らない");
  await db.query(`UPDATE mc_cs_mails SET at=now() - interval '2 days'`); admin = false; assert.equal((await post("sf", { id }, CS)).code, 403); admin = true;
  assert.ok(!tasks.some((t) => /\/mq\//.test(t.Description))); ok("SF の活動：1通に1件・やり直しは記録だけ");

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

  // ---- ここから、独立した見直し（2026-12-25）で「守りを外しても落ちない」と分かった所と、段階2の前に直した所 ----
  const clean = async () => { await db.query("DELETE FROM mc_cs_mails"); await db.query("DELETE FROM mc_cs_renew"); await db.query("DELETE FROM mc_cs_people"); mails.length = 0; tasks.length = 0; wide = []; };
  const has = (list, re) => list.some((s) => re.test(s)), row = async (id) => (await db.query("SELECT * FROM mc_cs_mails WHERE id=$1", [id])).rows[0];
  const put = (o) => db.query("INSERT INTO mc_cs_mails (aid, cycle, kind, trial, status, to_addr, company, subject, body, sender, at) VALUES ($1,$2,$3,false,$4,$5,$6,'s','b',$7, now() - make_interval(mins => $8)) RETURNING id", [o.aid || A, o.cycle || CY, o.kind || "sched", o.status || "sent", o.to || "z@example.jp", o.company || "", o.sender || TRIAL_USER, o.mins || 0]).then((r) => Number(r.rows[0].id));
  await clean(); await stage(3);
  // 配信停止・退職は、重複や旧名の取引先にいる同じアドレスの人も見る
  const dupC = (o) => [{ Id: "003000000000088AAA", AccountId: "001000000000008AAA", Name: "山田 花子", Email: "Yamada@example.jp", Account: { Name: "旧名の会社" }, ...o }];
  wide = dupC({}); r = await post("draft", b()); assert.deepEqual([r.stops, r.alerts], [[], []], "印が無ければ何も言わない");
  wide = dupC({ HasOptedOutOfEmail: true }); await why0(/「旧名の会社」のほうで.*配信停止/);
  wide = dupC({ Name: "山田 花子（退職）" }); r = await ready(); assert.ok(r.ready && has(r.alerts, /「旧名の会社」のほうでは.*退職/)); wide = dupC({ IsEmailBounced: true }); assert.ok(has((await ready()).alerts, /「旧名の会社」のほうに.*届かなかった/));
  wide = Array.from({ length: 200 }, () => dupC({})[0]); await why0(/多すぎて/); wide = [];
  await late(/旧名の会社/, async () => { wide = dupC({ HasOptedOutOfEmail: true }); }, async () => { wide = []; });
  // この会社の人でも、会社の一覧（1,000人まで）に載らなかった人の配信停止を見る
  wide = dupC({ AccountId: A + "AAA", HasOptedOutOfEmail: true }); await why0(/この会社の取引先責任者のほうで.*配信停止/); wide = [];
  flag = { HasOptedOutOfEmail: true }; assert.equal((await post("draft", b())).stops.filter((s) => /配信停止/.test(s)).length, 1, "同じことを2回出さない"); flag = {};
  // リードにだけ付いた配信停止：印があれば止める・読めなければ止める・無ければ送れる
  leads = ["yamada@example.jp"]; await why0(/リードで.*配信停止/); leads = ["betsu@example.jp"]; assert.ok((await ready()).ready, "ほかの人のリードの印では止めない"); leads = [];
  leadSf = false; await why0(/リードの配信停止を確かめられません/); leadSf = true; await late(/リードで.*配信停止/, async () => { leads = ["yamada@example.jp"]; }, async () => { leads = []; }); assert.ok((await ready()).ready);
  mailSf = false; r = await post("draft", b()); assert.ok(has(r.stops, /SF で宛先の会社を確かめられません/) && !has(r.alerts, /手入力/), "SF 全体を見られなければ止める"); assert.equal((await ready()).ready, false); mailSf = true;
  // 控えに手で足した、SF に1件も無いアドレス
  const pid2 = (await db.query("INSERT INTO mc_cs_people (aid, name, email) VALUES ($1,'新任 三郎','typo@exmaple.jp') RETURNING id", [A])).rows[0].id; k = await ready({ who: "p:" + pid2 }); assert.ok(k.ready && has(k.alerts, /SF に無い手入力のアドレスです/), k.stops.join()); assert.match((await post("send", { id: k.id, ack: false })).error, /赤い注意/); await db.query("DELETE FROM mc_cs_people");
  assert.equal(mails.length, 0); ok("配信停止・退職は SF 全体で見る・SF に無いアドレスは赤い注意");

  // 確かめるときの文面の点検
  const d0 = await post("draft", b()), chkB = (body, o) => post("check", { ...b(o), who: d0.who, to: d0.to, person: d0.person, subject: d0.subject, body });
  r = await chkB(d0.body.replace("山田 花子 様", "佐藤 様")); assert.ok(!r.ready && has(r.stops, /宛名が/)); r = await chkB(d0.body.replace("株式会社テスト0", "株式会社テスト0商事")); assert.ok(!r.ready && has(r.stops, /1行目/)); assert.equal((await chkB(d0.body)).ready, true);
  k = await chkB(d0.body + "\n特別価格 100,000円です。"); assert.ok(k.ready && has(k.alerts, /100,000円/)); assert.match((await post("send", { id: k.id, ack: false })).error, /赤い注意/);
  { const d = await post("draft", b(Q(P1))), c = await post("check", { ...b(Q(P1)), who: d.who, to: d.to, person: d.person, subject: d.subject, body: d.body + "\n特別価格 100,000円" }); assert.deepEqual(d.alerts, []); assert.ok(c.ready && has(c.alerts, /見積もりに無い金額.*100,000円/)); assert.deepEqual((await ready(Q(P1))).alerts, [], "直していない文面には注意が出ない"); }
  // 日程 URL の受付停止・名乗りが作れない
  await db.query("UPDATE mc_book_me SET closed=true"); await why0(/受付を止めています/); await db.query("UPDATE mc_book_me SET closed=false");
  setOk = false; await why0(/署名の設定を読めません/); setOk = true; r = await post("draft", b(), "noname@example.com"); assert.ok(has(r.stops, /名乗りと署名を作れません/), "名簿に名前が無い人は送れない");
  // 赤い注意：同じ宛先に別の会社・別の更新月・前の更新が ✕
  await put({ aid: "n:別の会社", to: "Yamada@example.jp", company: "株式会社となり" }); assert.ok(has((await ready()).alerts, /別の会社（株式会社となり）/)); await clean();
  await put({ cycle: soon(3) }); assert.ok(has((await ready()).alerts, /別の更新月/)); await clean();
  await db.query("INSERT INTO mc_cs_renew (aid, cycle, kakudo) VALUES ($1,$2,'✕')", [A, soon(-10)]); assert.ok(has((await ready()).alerts, /前の更新（/)); await clean();
  assert.equal(mails.length, 0); ok("確かめるときの点検と赤い注意");

  // だれが押せるか：確かめた本人だけ・下見も本人だけ・鍵と代理と、@ の無い内部の呼び出しは不可
  k = await ready(); assert.equal((await post("send", { id: k.id }, CS)).code, 404, "ほかの人が確かめた1通は送れない");
  const kq = await ready(Q(P1)); assert.equal((await call("GET", M + "preview/" + kq.id, { user: CS })).code, 404); assert.equal((await call("GET", M + "preview/" + kq.id)).code, 200);
  for (const p of ["check", "send", "revoke", "settle", "sf"]) for (const [u, i] of [["naibu"], [TRIAL_USER, "token"], [TRIAL_USER, "x@example.com"]]) assert.equal((await post(p, { ...b(), id: k.id, sent: true }, u, i)).code, 403, [p, u, i].join());
  await call("PUT", M + "stop", { body: {} }); const go = { stop: false, words: RESUME_WORDS }; for (const o of [{ user: "naibu" }, { imp: "token" }, { imp: "x@example.com" }]) assert.equal((await call("PUT", M + "stop", { body: go, ...o })).code, 403);
  admin = false; assert.equal((await call("PUT", M + "stop", { body: go })).code, 403, "再開は管理者だけ"); admin = true; assert.ok((await call("GET", "/api/mochica/cs/me")).mailStop); assert.equal((await call("PUT", M + "stop", { body: go })).stopped, "");
  await stage(1); const u3 = await up({ stage: 3, from: 1, words: STAGE_WORDS[3] }); assert.deepEqual([u3.code, /1つずつ/.test(u3.error), (await call("GET", "/api/mochica/cs/me")).mailStage], [400, true, 1]); await stage(3);
  assert.equal(mails.length, 0); ok("押せる人：本人・ログイン・管理者・段階は1つずつ");

  // 送る直前の数え直し。1回目＝同じサーバーで先に送られたとき（控えは下書きのまま）／2回目＝印を付ける間に、もう1台のサーバーで送られたとき
  await clean(); for (let i = 0; i < DAY.me - 1; i++) await put({ aid: "n:上" + i, cycle: "c" + i, to: `n${i}@example.jp` });
  let s1 = await ready(), s2 = await ready(Q(P1)); two = await Promise.all([post("send", { id: s1.id }), post("send", { id: s2.id })]); assert.deepEqual([two.map((x) => x.code).sort(), mails.length], [[200, 409], 1]); assert.match(two.find((x) => x.code === 409).error, /上限/); assert.equal((await row(two[0].code === 409 ? s1.id : s2.id)).status, "draft", "1回目の数え直しで止まる");
  await clean(); for (let i = 0; i < DAY.me - 1; i++) await put({ aid: "n:上" + i, cycle: "c" + i, to: `n${i}@example.jp` });
  s1 = await ready(); hooks.sending = () => put({ aid: "n:もう1台", to: "m@example.jp" }); x = await post("send", { id: s1.id }); assert.deepEqual([x.code, /上限/.test(x.error), (await row(s1.id)).status, mails.length], [409, true, "failed", 0], "2回目の数え直しで止まる");
  await clean(); s1 = await ready(); hooks.sending = () => conf("mailStop", { stop: true }); x = await post("send", { id: s1.id }); assert.deepEqual([x.code, /全部止めています/.test(x.error), mails.length], [409, true, 0], "押したあとに止めても間に合う"); await conf("mailStop", { stop: false });
  // サーバー2台で同時に押しても、上限を超えない
  { const routes2 = [], app2 = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes2.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })])); registerMcCs(app2, deps);
    const send2 = async (id, seal) => { const r = routes2.find((x) => x.m === "POST" && x.re.test(M + "send")); let code = 200; const res = { status(c) { code = c; return this; }, set() { return this; }, json() {}, type() { return this; }, send() {} }; await r.fn({ user: TRIAL_USER, params: {}, query: {}, body: { id, seal, ack: true } }, res); return code; };
    await clean(); for (let i = 0; i < DAY.me - 1; i++) await put({ aid: "n:上" + i, cycle: "c" + i, to: `n${i}@example.jp` });
    s1 = await ready(); s2 = await ready(Q(P1)); const c = await Promise.all([post("send", { id: s1.id }).then((x) => x.code), send2(s2.id, s2.seal)]); assert.ok(mails.length <= 1 && c.includes(409), "2台で同時でも、上限より多く送らない：" + c); }
  ok("送る直前の数え直し：1回目・2回目・2台同時");

  // 送っている途中でサーバーが落ちた1通：10分たつまでは決められず、たったら「分からない」になる
  await clean(); let sid = await put({ status: "sending", mins: 5 }); assert.equal((await last()).status, "sending"); assert.equal((await post("settle", { id: sid, sent: true })).code, 409);
  await clean(); sid = await put({ status: "sending", mins: 11 }); assert.equal((await last()).status, "unknown"); assert.equal((await ready({ why: "x" })).ready, false); assert.equal((await post("settle", { id: sid, sent: false })).code, 200); assert.equal((await row(sid)).status, "failed");

  // 見積もりの送り直し：送れたら前のページを取り消す。送れない・分からない間は残す
  await clean(); const e1 = await ready(Q(P1)); assert.equal((await post("send", { id: e1.id })).code, 200); assert.equal((await page(e1.pageUrl)).code, 200);
  const Q2 = Q({ plan: "スタンダード", opts: [], why: "プランのまちがい" }), send = async () => { const k = await ready(Q2); const d = await post("check", { ...b(Q2), who: k.who, to: k.to, person: k.person, subject: k.subject, body: k.body }); assert.ok(d.ready, d.stops.join()); return [d, await post("send", { id: d.id })]; };
  { const d = await post("draft", b(Q2)); assert.ok(has(d.warns, /自動で見られなくなります/)); }
  raise = new Error("Gmail送信 400: bad"); await send(); assert.equal((await page(e1.pageUrl)).code, 200, "送れなかったら、前のページは残す");
  raise = new Error("fetch failed"); const [e2] = await send(); raise = null; assert.equal((await page(e1.pageUrl)).code, 200, "届いたか分からない間も残す"); await post("settle", { id: e2.id, sent: true }); assert.deepEqual([(await page(e1.pageUrl)).code, (await page(e2.pageUrl)).code], [410, 200], "届いていたと決めたら、前のページを取り消す");
  await db.query("UPDATE mc_cs_mails SET at=now() - interval '2 days'"); const other = await put({ kind: "quote", cycle: soon(3) }); await db.query("UPDATE mc_cs_mails SET token='tk', valid='2099-01-01' WHERE id=$1", [other]); const alien = await put({ aid: B, kind: "quote" }); await db.query("UPDATE mc_cs_mails SET token='tk2', valid='2099-01-01' WHERE id=$1", [alien]); await db.query("UPDATE mc_cs_mails SET at=now() - interval '2 days'");
  const [e3, z3] = await send(); assert.equal(z3.code, 200); assert.deepEqual([(await page(e2.pageUrl)).code, (await page(e3.pageUrl)).code, (await row(other)).revoked_at], [410, 200, null], "別の更新月の見積書には触らない"); assert.equal((await row(alien)).revoked_at, null, "別の会社（同じ更新月）の見積書には触らない"); assert.ok(has(e3.alerts, /自動では取り消しません/)); assert.match((await row(e2.id)).revoked_by, /送り直し/);
  assert.equal(await n("SELECT count(*)::int AS n FROM mc_cs_history WHERE body LIKE '見積もりを送り直したので%'"), 2);
  // 「送った」の印が付かなかったら、前のページを残す
  await db.query("UPDATE mc_cs_mails SET at=now() - interval '2 days'"); hooks.noSent = true; const [e4] = await send(); hooks.noSent = false; assert.deepEqual([(await row(e4.id)).status, (await row(e3.id)).revoked_at], ["sending", null], "送った印が無い間は、前のページを残す");
  // 日程調整メールを送っても、見積書は取り消さない
  k = await ready(); assert.equal((await post("send", { id: k.id })).code, 200); assert.equal((await page(e3.pageUrl)).code, 200);
  // API の鍵には見積書の URL を渡さない
  const lg = (o) => call("GET", M + "log/" + A, o); assert.ok(JSON.stringify((await lg()).rows).includes("/mq/")); for (const o of [{ imp: "token" }, { user: "naibu" }]) assert.ok((await lg(o)).rows.length && !JSON.stringify((await lg(o)).rows).includes("/mq/"));
  ok("途中で落ちた1通・見積もりの送り直し・鍵に URL を渡さない");

  // SF の返事がとても遅い：画面は待たせず、3分後に押しても2件目を作らない。遅れて来た番号は残す
  await clean(); let free; hang = new Promise((r) => { free = r; }); k = await ready(); x = await post("send", { id: k.id }); assert.deepEqual([x.code, /返事が遅い/.test(x.warn), mails.length, tasks.length], [200, true, 1, 0]);
  await db.query("UPDATE mc_cs_mails SET sf_try_at = now() - interval '6 minutes'"); assert.match((await post("sf", { id: k.id })).error, /待ってから/); free(); hang = null; for (let i = 0; i < 100 && (await last()).sf !== "done"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([(await last()).sf, (await post("sf", { id: k.id })).already, tasks.length, mails.length], ["done", true, 1, 1]);
  // 活動を探している間に、ほかの人が書く番を取り直していたら作らない
  await clean(); sfRaise = new Error("SF task 400: x"); k = await ready(); await post("send", { id: k.id }); sfRaise = null; onTask = () => db.query("UPDATE mc_cs_mails SET sf_try_at = now() + interval '1 second'"); x = await post("sf", { id: k.id }); onTask = null; assert.deepEqual([x.code, /ほかの画面/.test(x.error), tasks.length], [409, true, 0]);
  ok("SF の返事が遅くても活動は1件");
}
const many = rowsOf(20000, (i) => L("o" + (i % 5000), i % 4 ? "lineLight" : "ミニマムプラン", "2026-01-01"));
await perf("受注の品目 2万行から前回を選ぶ", () => lastDeal(many), { ms: 200, block: BUDGET.onceMs });
console.log(`\nすべて ok（${pass} 件）`);
