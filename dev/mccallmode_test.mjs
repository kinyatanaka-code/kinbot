// コールモード（結果を入れたら次の会社に自動で発信）を、本物の画面で通す試験（2026-12-05 福井さん）
//
// 何を確かめるか：
//   1. オン・オフ（既定はオフ・オフのときは今までどおり自動でかけない）と権限：
//      かける人は架電画面でも API でも変えられない／架電の管理者がリスト管理のメンバー別から人ごとに変える／だれがいつ変えたかが残る
//   2. カウントダウン（3秒で固定）→ 自動で発信・Space で今すぐ・Esc で止める → 再開
//   3. 入力の要らない結果は、選んだら記録して次へ（取り消しの猶予つき・Z で取り消すとかけない）
//   4. 必須の入力（お断りの理由・不在のいる時間・アポの日程）が残っているときは進まない
//   5. 止まる場面ごと（電話番号なし・使えない番号・形のおかしい番号・アプローチ禁止・会社が尽きた・次を開けない・窓・別のタブ・休憩）
//   6. 二重にかけない（カウントダウン中に「かける」を押しても1回だけ・同時に押されても1回だけ）
//   7. 「飛ばす」のあとも次へ進んで発信する
//   8. 記録に「コールモード中だったか」が残り、レポートに1行出る
//
// 本番に何も届かないように：デモ環境（dev/demo/start.mjs。DB は手元の PGlite・外への通信は全部断る・発信はしない）に向けて動かす。
//   発信は「zoomphonecall:// のリンクが、止められずに押された回数」で数える（デモ環境がリンクの移動を止めるので、Zoom は開かない）。
//
// 使い方：
//   先にデモ環境を起動しておく   node dev/demo/start.mjs --port 8302
//   node dev/mccallmode_test.mjs            （3〜4分。向き先を変えるときは MCCM_BASE=http://localhost:8302）
//   ブラウザはパソコンに入っている Chrome を使う（playwright-core は本体の部品。新しく足していない）
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import pg from "pg";

const BASE = process.env.MCCM_BASE || "http://localhost:8302";
const PORT = Number(new URL(BASE).port || 8302);
const PG_URL = process.env.MCCM_PG || `postgres://postgres@127.0.0.1:${PORT + 10000}/postgres?sslmode=disable`;
// 1回通すと、その人の今日の分を30社ほど使う。くり返すときは、別のデモの人で回す（MCCM_USER=intern4@demo.local など）か、デモを --reset で作り直す
const USER = { email: process.env.MCCM_USER || "intern1@demo.local", password: "demo-pass-1" };
const OTHER = { email: "intern2@demo.local", password: "demo-pass-1" };
const ADMIN = { email: "kanri@demo.local", password: "demo-pass-1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; const ok = (name) => { pass++; console.log(`  ok  ${name}`); };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const t0 = new Date();

async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("  [画面のエラー]", e.message); });
  const r = await ctx.request.post(`${BASE}/api/login`, { data: { email: user.email, password: user.password } });
  assert.equal(r.ok(), true, "デモ環境にログインできること（先に node dev/demo/start.mjs --port 8302 を起動する）");
  return { ctx, page };
}
// 次に開く会社の中身を書き換える（電話番号なし・使えない番号・アプローチ禁止などの場面を作るため）。1回使ったら外れる
let mutate = null, failOpen = false, queueFix = null;
async function hook(page) {
  await page.route(/\/api\/mccall\/leads\/\d+\?lock=1/, async (route) => {
    if (failOpen) { failOpen = false; return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "試験：開けません" }) }); }
    if (!mutate) return route.continue();
    const res = await route.fetch(); const j = await res.json(); const m = mutate; mutate = null; m(j);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(j) });
  });
  await page.route(/\/api\/mccall\/queue/, async (route) => {
    if (!queueFix) return route.continue();
    const res = await route.fetch(); const j = await res.json(); queueFix(j);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(j) });
  });
}
async function openCall(page) {
  await page.goto("about:blank");   // 同じ URL のままだと読み込み直しにならないので、いったん離れる
  await page.goto(`${BASE}/mochica.html#call`);
  await page.waitForFunction(() => window.mcCallMode && window.mcCallMode._t.state().loaded && window.mcCallMode._t.state().fresh, null, { timeout: 30000 });
  // 発信を数える：デモ環境がリンクの移動を止めたあと、画面の処理（二重発信の守り）がさらに止めたものは数えない
  await page.evaluate(() => {
    if (window.__launch) return; window.__launch = [];
    document.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest('a[href^="zoomphonecall:"]'); if (!a) return;
      const orig = e.preventDefault.bind(e); e.__app = false; e.__a = a; e.preventDefault = () => { e.__app = true; orig(); };
    }, true);
    document.addEventListener("click", (e) => { if (e.__a && !e.__app) window.__launch.push(e.__a.getAttribute("href")); }, false);
  });
}
const st = (page) => page.evaluate(() => window.mcCallMode._t.state());
const launches = (page) => page.evaluate(() => window.__launch.length);
const lastLaunch = (page) => page.evaluate(() => window.__launch[window.__launch.length - 1] || "");
const setPref = (ctx, val) => ctx.request.put(`${BASE}/api/mccall/ui-prefs/callmode`, { data: { val } });
// 管理者として、1人のオン・オフを決める（リスト管理のメンバー別のスイッチが呼ぶ API）
const setMode = (ctx, email, on) => ctx.request.post(`${BASE}/api/mccall/callmode/member`, { data: { email, on } });
const modeMap = async (ctx) => (await ctx.request.get(`${BASE}/api/mccall/callmode/members`)).json();
const getPref = async (ctx) => (await (await ctx.request.get(`${BASE}/api/mccall/ui-prefs/callmode`)).json()).val;
// いまの会社に手で発信する（「かける」を押す）
async function dial(page) { await page.click("#mccDial"); await page.waitForSelector("#mccRedial"); }
// 会社が入れ替わって、読み終わるまで待つ
async function nextLead(page, prev) {
  await page.waitForFunction((p) => { const s = window.mcCallMode._t.state(); return s.cur && s.cur !== p && s.fresh; }, prev, { timeout: 15000 });
  return (await st(page)).cur;
}
// 発信して「コールのみ」（数字キー 7）で記録し、次の会社が出るまで
async function callAndRecord(page) { const a = (await st(page)).cur; await dial(page); await page.keyboard.press("7"); return nextLead(page, a); }
async function waitPhase(page, phase, timeout = 8000) { await page.waitForFunction((p) => window.mcCallMode._t.state().phase === p, phase, { timeout }); }
//   発信のあとは、発信ずみの表示に描き直されるまで待つ（描き直す前の結果の欄は、まだ選べないため）
async function waitLaunch(page, n, timeout = 12000) { await page.waitForFunction((k) => window.__launch.length >= k, n, { timeout }); await page.waitForSelector("#mccRedial", { timeout: 5000 }); }

try {
  // ---------- レポートの数え方（サーバーの中の計算だけ。画面も DB も使わない） ----------
  {
    const { modeStats } = await import(new URL("../server/mcpace.js", import.meta.url).href);
    //   時（人・日・時）は、コールモード中のコールが半分以上なら「あり」。間隔は1本ずつ分ける。30分より空いた間隔は休憩として数えない
    const r = modeStats([{ n: 10, cm: 10 }, { n: 20, cm: 10 }, { n: 9, cm: 4 }, { n: 0, cm: 0 }],
      [{ gap: 10, cm: true }, { gap: 30, cm: true }, { gap: 50, cm: false }, { gap: 4000, cm: false }, { gap: null, cm: true }]);
    assert.deepEqual({ calls: r.on.calls, hours: r.on.hours, perHour: r.on.perHour, n: r.on.gap.n, med: r.on.gap.med }, { calls: 30, hours: 2, perHour: 15, n: 2, med: 20 });
    assert.deepEqual({ calls: r.off.calls, hours: r.off.hours, perHour: r.off.perHour, n: r.off.gap.n, med: r.off.gap.med, breaks: r.off.gap.breaks }, { calls: 9, hours: 1, perHour: 9, n: 1, med: 50, breaks: 1 });
    const z = modeStats([], []); assert.equal(z.on.perHour, null); assert.equal(z.off.calls, 0);
    ok("レポートの数え方：あり／なしの1時間あたりのコール数と間隔（半分以上で「あり」・休憩は数えない・空でも落ちない）");
  }
  // ---------- 0. 画面を触らずに決まるところ（かけてよいか・秒数） ----------
  {
    const { ctx, page } = await session(USER);
    const admin = await session(ADMIN);
    assert.equal((await setMode(admin.ctx, USER.email, false)).ok(), true, "管理者は人ごとにオン・オフを決められる");
    await hook(page); await openCall(page);
    const r = await page.evaluate(() => {
      const { blockWhy, usablePhone, SEC } = window.mcCallMode._t;
      const base = { visible: true, hidden: false, dialog: false, lead: { id: 5, ban: false, dup: false, phones: [{ number: "03-0123-4567", invalid: false }] }, fresh: true, expectId: 5, dialed: false, inbound: false, phone: "03-0123-4567", emptyWhy: "今日の分をかけ終わりました" };
      const w = (o) => blockWhy({ ...base, ...o });
      return { go: w({}), dialed: w({ dialed: true }), noLead: w({ lead: null }), other: w({ expectId: 6 }), stale: w({ fresh: false }), ban: w({ lead: { ...base.lead, ban: true } }), dup: w({ lead: { ...base.lead, dup: true } }),
        inbound: w({ inbound: true }), noPhone: w({ phone: "" }), invalid: w({ lead: { ...base.lead, phones: [{ number: "03-0123-4567", invalid: true }] } }), shape: w({ phone: "12345" }), dialog: w({ dialog: true }), away: w({ visible: false }), hidden: w({ hidden: true }),
        phones: ["03-0123-4567", "０３ー０１２３ー４５６７", "090-0000-0000", "0120-000-000", "+81-3-0123-4567", "12345", "", "abc"].map(usablePhone), sec: SEC };
    });
    assert.equal(r.go, ""); assert.equal(r.dialed, null);
    assert.equal(r.noLead, "今日の分をかけ終わりました");
    for (const [k, word] of [["other", "開けなかった"], ["stale", "開けなかった"], ["ban", "アプローチ禁止"], ["dup", "重複"], ["inbound", "折り返し"], ["noPhone", "電話番号が無い"], ["invalid", "使えない番号"], ["shape", "形が正しくない"], ["dialog", "窓"], ["away", "見ていなかった"], ["hidden", "見ていなかった"]])
      assert.ok(String(r[k]).includes(word), `止まる理由（${k}）に「${word}」が入ること：${r[k]}`);
    assert.deepEqual(r.phones, [true, true, true, true, true, false, false, false]);
    assert.equal(r.sec, 3, "発信までの秒数は3秒で固定");
    ok("かけてよいかの判定（止まる理由11通り）・電話番号の形・秒数は3秒で固定");

    // ---------- 1. オン・オフ ----------
    let s = await st(page);
    assert.equal(s.on, false, "既定はオフ");
    assert.equal(await page.getAttribute("#mccCmSw", "data-on"), "false");
    assert.ok((await page.textContent("#mccCmSw")).includes("コールモード：オフ"), "いまの状態を出す");
    assert.equal(await page.locator("#mccCmSec").count(), 0, "秒数は選ばせない");
    assert.equal(await page.locator("#mccCmRest").count(), 0, "オフのときは休憩を出さない");
    // オフ：記録しても自動ではかけない（今までどおり）
    let cur = await callAndRecord(page);
    assert.equal(await launches(page), 1);
    await sleep(4500);
    assert.equal(await launches(page), 1, "オフのときは、次の会社に自動でかけない");
    assert.equal(await page.locator(".mcc-cmline").count(), 0, "オフのときはカウントダウンを出さない");
    // オフ：プルダウンで「コールのみ」を選んだだけでは記録しない（今までどおり Enter・ボタンで記録）
    await dial(page);
    await page.selectOption("#mccRes", "none:no_answer"); await sleep(800);
    assert.equal((await st(page)).cur, cur, "オフのときは、プルダウンで選んだだけでは次へ進まない");
    await page.keyboard.press("Enter"); cur = await nextLead(page, cur);
    ok("オフ：既定はオフ・記録しても自動でかけない・プルダウンは選んだだけでは記録しない");

    // ---- 権限：かける人は変えられない ----
    assert.equal(await page.evaluate(() => document.getElementById("mccCmSw").tagName), "SPAN", "状態は押せない札で出す（ボタンにしない）");
    await page.click("#mccCmSw"); await sleep(600);
    assert.equal((await st(page)).on, false, "かける人が架電画面の札を押しても、オンにならない");
    { const r1 = await setPref(ctx, { on: true }); assert.equal(r1.status(), 403, "かける人は、自分の設定の API でもオンにできない");
      assert.ok((await r1.json()).error.includes("管理者"), "断るときは、だれに頼めばよいかを返す");
      const r2 = await setMode(ctx, USER.email, true); assert.equal(r2.status(), 403, "かける人は、管理者用の API でもオンにできない");
      const r3 = await setMode(ctx, OTHER.email, true); assert.equal(r3.status(), 403, "かける人は、ほかの人のオン・オフも変えられない"); }
    assert.equal((await getPref(ctx)).on, false, "断られたあとも、オフのまま");
    ok("権限：かける人は、架電画面でも API でもオン・オフを変えられない（403・だれに頼むかを返す）");

    // ---- 管理者がオンにする → かける人の画面は、戻ってきたとき（読み直し）から効く ----
    { const bad = await setMode(admin.ctx, "", true); assert.equal(bad.status(), 400, "だれの分かが無いときは断る");
      const bad2 = await admin.ctx.request.post(`${BASE}/api/mccall/callmode/member`, { data: { email: USER.email, on: "yes" } }); assert.equal(bad2.status(), 400, "オンかオフか分からないときは断る");
      const bad3 = await setMode(admin.ctx, "a b@demo.local", true); assert.equal(bad3.status(), 400, "空白の入ったメールは断る");
      // 本番で s を含むメール（sho.〜 など）だけ断られた（正規表現の \s の \ 抜け）。試験のメールに s が無く見落としたので、ここで確かめる
      const sMail = "sasaki.test@demo.local";
      assert.equal((await setMode(admin.ctx, sMail, true)).ok(), true, "s を含むメールの人もオンにできる");
      assert.equal((await setMode(admin.ctx, sMail, false)).ok(), true); }
    assert.equal((await setMode(admin.ctx, USER.email, true)).ok(), true);
    { const m = await modeMap(admin.ctx); assert.equal(m.admin, true); const x = m.map[USER.email];
      assert.equal(x.on, true); assert.equal(x.by, ADMIN.email, "だれが変えたかが残る"); assert.ok(Date.now() - Date.parse(x.at) < 60000, "いつ変えたかが残る");
      const mine = await modeMap(ctx); assert.equal(mine.admin, false); assert.equal(mine.map[USER.email].on, true); assert.equal(mine.map[USER.email].by, undefined, "かける人には、変えた人を返さない"); }
    await page.evaluate(() => window.mcCallMode._t.load());   // 画面に戻ってきたときと同じ読み直し
    s = await st(page); assert.equal(s.on, true, "管理者がオンにすると、かける人の画面がオンになる");
    assert.ok((await page.textContent("#mccCmSw")).includes("コールモード：オン")); assert.equal(await page.getAttribute("#mccCmSw", "data-on"), "true");
    assert.ok((await page.textContent(".mcc-toast")).includes("管理者がコールモードをオンにしました"), "途中で切り替わったら、黙って変えずに知らせる");
    assert.equal(await page.locator("#mccCmRest").count(), 1, "オンのときは「休憩」を出す"); assert.equal(await page.locator("#mccCmSec").count(), 0);
    await sleep(3500);
    assert.equal(await launches(page), 2, "オンになっただけでは発信しない（最初の1本は手でかける）");
    await openCall(page);
    s = await st(page); assert.equal(s.on, true, "読み込み直してもオンのまま");
    await sleep(2500); assert.equal(await launches(page), 0, "読み込み直した直後は自動でかけない");
    // ほかの人には効かない（人ごと）
    { const o = await session(OTHER); const v = await getPref(o.ctx); assert.ok(!v || v.on !== true, "ほかの人はオフのまま"); await o.ctx.close(); }
    ok("管理者がオンにする：その人だけオンになる・だれがいつ変えたかが残る・読み込み直しても残る・オンになっただけではかけない");

    // ---------- 2. カウントダウン・Space・Esc ----------
    await openCall(page); cur = (await st(page)).cur;
    let n0 = await launches(page);
    await page.click("#mccDial"); await page.waitForSelector("#mccRedial"); n0++;
    const tRec = Date.now(); await page.keyboard.press("Enter").catch(() => {});   // 結果を選んでいないので何も起きない
    assert.equal((await st(page)).cur, cur, "結果を選ばずに Enter を押しても進まない");
    await page.selectOption("#mccRes", "person:follow"); await page.click("#mccRec");   // 「記録して次へ」で記録
    cur = await nextLead(page, cur); await waitPhase(page, "count");
    assert.equal(await page.locator(".mcc-cmline.count").count(), 1, "カウントダウンを出す");
    assert.equal(await page.locator("#mccDial").count(), 1, "カウントダウンのあいだは、次の会社が出ていてまだ発信していない");
    assert.match(await page.textContent("#mccCmNum"), /^[123]$/);
    await waitLaunch(page, n0 + 1); const tDial = Date.now();
    assert.ok(tDial - tRec >= 2500, `3秒のカウントダウンを待ってから発信する（${tDial - tRec}ms）`);
    await page.waitForSelector("#mccRedial");
    s = await st(page); assert.equal(s.dialed, true); assert.equal(s.phase, "idle"); assert.equal(s.cur, cur);
    assert.ok((await page.textContent(".mcc-toast")).includes("自動で発信しました"), "発信したことが分かる表示を出す");
    { const href = await lastLaunch(page), shown = (await page.textContent("#mccRedial")).replace(/[^0-9]/g, ""); assert.ok(shown.includes(href.replace(/[^0-9]/g, "")), "出ている会社の番号に発信する"); }
    await sleep(3500); assert.equal(await launches(page), n0 + 1, "発信は1回だけ（通話中にもう1回かけない）");
    ok("カウントダウン：次の会社を出して3秒後に、いまの「かける」と同じ道で1回だけ発信");

    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    const tSp = Date.now(); await page.keyboard.press("Space"); await waitLaunch(page, n0 + 2, 1500);
    assert.ok(Date.now() - tSp < 1500, "Space で今すぐかける");
    await sleep(3500); assert.equal(await launches(page), n0 + 2, "Space のあと、カウントダウンの残りでもう1回かけない");
    ok("Space：カウントダウン中に押すと今すぐ発信（1回だけ）");

    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.keyboard.press("Escape"); await waitPhase(page, "stop");
    assert.ok((await page.textContent(".mcc-cmline.stop")).includes("Esc で止めました"), "止まった理由を1行出す");
    await sleep(4000); assert.equal(await launches(page), n0 + 2, "Esc で止めたら発信しない");
    await page.click("#mccCmGo"); await waitPhase(page, "count"); await waitLaunch(page, n0 + 3);
    ok("Esc：カウントダウンを止める → 理由を出す →「再開」で続きからかける");

    // ---------- 3. 入力の要らない結果はワンタップで記録（取り消しの猶予つき） ----------
    await page.waitForSelector("#mccRedial");   // 発信ずみの表示に描き直されてから結果を選ぶ
    const tTap = Date.now(); await page.selectOption("#mccRes", "none:no_answer");   // プルダウンで選ぶだけ
    cur = await nextLead(page, cur); await waitPhase(page, "count");
    assert.ok((await page.textContent(".mcc-cmline.count")).includes("取り消す"), "ワンタップの記録のあとは、取り消せることを出す");
    await waitLaunch(page, n0 + 4);
    assert.ok(Date.now() - tTap >= 2500, "ワンタップで記録した直後は、3秒の猶予を待ってから発信する");
    ok("ワンタップ：プルダウンで「コールのみ」を選ぶだけで記録して次へ・取り消しの猶予3秒");

    const before = cur;
    await page.selectOption("#mccRes", "none:invalid"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.keyboard.press("z");   // 猶予のあいだに取り消す
    await page.waitForFunction((p) => { const x = window.mcCallMode._t.state(); return x.cur === p && x.fresh; }, before, { timeout: 15000 });
    await sleep(4000);
    assert.equal(await launches(page), n0 + 4, "猶予のあいだに取り消したら、次の会社にはかけない");
    assert.equal((await st(page)).phase, "idle");
    cur = before;
    ok("取り消し：猶予のあいだに Z で取り消すと、元の会社に戻り、自動の発信もしない");

    { const tS = Date.now(); await page.keyboard.press("s"); cur = await nextLead(page, cur);   // 取り消した会社は飛ばす
      await waitLaunch(page, n0 + 5); assert.ok(Date.now() - tS >= 2500, "「飛ばす」のあとも3秒待ってから発信する"); }
    ok("飛ばす：次の会社へ進んで、3秒後に発信");

    // ---------- 4. 必須の入力が残っているときは進まない ----------
    await page.selectOption("#mccRes", "person:reject"); await sleep(600);   // お断り → 理由が要る
    assert.equal((await st(page)).cur, cur, "お断りは、理由を選ぶまで記録しない");
    assert.equal(await page.isDisabled("#mccRec"), true, "理由を選ぶまで「記録して次へ」は押せない");
    await page.keyboard.press("Enter"); await sleep(3800);
    assert.equal((await st(page)).cur, cur); assert.equal(await launches(page), n0 + 5, "必須の入力が残っている間は、次へ進まず発信もしない");
    assert.equal(await page.locator(".mcc-cmline.count").count(), 0);
    await page.selectOption("#mccReason", { index: 1 }); assert.equal(await page.isDisabled("#mccRec"), false);
    await page.click("#mccRec"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 6);
    ok("必須（お断りの理由）：選ぶまで進まない → 選んで記録すると次へ進んで発信");

    await page.selectOption("#mccRes", "gate:absent"); await sleep(600);   // 不在 → いる時間（施策①）
    assert.equal((await st(page)).cur, cur, "不在は、いる時間を押すまで記録しない");
    assert.equal(await page.locator("[data-band]").count(), 4, "いる時間のボタン（午前・昼・午後・夕方）を出す");
    await sleep(3500); assert.equal(await launches(page), n0 + 6);
    await page.click('[data-band="午後"]'); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 7);
    ok("必須（不在のいる時間）：押すまで進まない → 押すと記録して次へ進んで発信");

    await page.selectOption("#mccRes", "person:apo"); await sleep(600);   // アポ → 日程が要る
    assert.equal(await page.isDisabled("#mccRec"), true, "アポは、日程（と必須のヒアリング）が入るまで記録できない");
    await page.keyboard.press("Enter"); await sleep(3500);
    assert.equal((await st(page)).cur, cur); assert.equal(await launches(page), n0 + 7);
    await page.selectOption("#mccRes", "person:follow"); await sleep(400);   // 施策③：次の日時は既定が入る（今までどおり）ので記録できる
    assert.equal(await page.isDisabled("#mccRec"), false);
    await page.click("[data-later]"); await sleep(300);                       // 次の日時を自分で選んだら、「日時を指定した人」を選ぶまで記録できない（今までどおり）
    assert.equal(await page.isDisabled("#mccRec"), true, "次の日時を選んだら、指定した人を選ぶまで記録できない");
    await page.keyboard.press("Enter"); await sleep(3500);
    assert.equal((await st(page)).cur, cur); assert.equal(await launches(page), n0 + 7);
    await page.selectOption("#mccCallbackSource", "self"); assert.equal(await page.isDisabled("#mccRec"), false);
    await page.click("#mccRec"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 8);
    ok("必須（アポの日程・次の日時の指定した人）：入るまで進まない → 入れて記録すると次へ進んで発信");

    // ---------- 5. 止まる場面 ----------
    const stopCase = async (name, word, setup) => {
      const n = await launches(page);
      setup(); await page.keyboard.press("7"); cur = await nextLead(page, cur).catch(async () => (await st(page)).cur);
      await waitPhase(page, "stop");
      const line = await page.textContent(".mcc-cmline.stop");
      assert.ok(line.includes(word), `${name}：理由に「${word}」が入ること：${line}`);
      await sleep(4000); assert.equal(await launches(page), n, `${name}：自動でかけない`);
      ok(`止まる：${name} → 「${line.replace("再開", "").trim().slice(0, 34)}…」`);
    };
    await stopCase("次の会社に電話番号が無い", "電話番号が無い", () => { mutate = (j) => { j.phones = []; j.lead.phone = ""; }; });
    await page.keyboard.press("s"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 9);   // 飛ばすと、また次へ進んで発信
    await stopCase("使えない番号", "使えない番号", () => { mutate = (j) => { j.phones[0].invalid = true; }; });
    await page.keyboard.press("s"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 10);
    await stopCase("形のおかしい番号", "形が正しくない", () => { mutate = (j) => { j.phones = [{ ...j.phones[0], number: "12345" }]; }; });
    await page.keyboard.press("s"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 11);
    await stopCase("アプローチ禁止", "アプローチ禁止", () => { mutate = (j) => { j.ban = { reason: "試験" }; }; });
    await page.keyboard.press("s"); cur = await nextLead(page, cur); await waitLaunch(page, n0 + 12);
    await stopCase("次の会社を開けない", "開けなかった", () => { failOpen = true; });
    await openCall(page); cur = (await st(page)).cur; n0 = 0;   // 開けなかったあとは読み込み直す（画面の案内どおり）

    // 窓を開いている・別のタブを見ている：カウントダウンが終わっても発信しない
    cur = await callAndRecord(page); await waitPhase(page, "count");
    await page.keyboard.press("?"); await page.waitForSelector(".mcc-dlg");
    await waitPhase(page, "stop"); await sleep(1500);
    assert.equal(await launches(page), 1, "窓を開いている間は自動でかけない");
    await page.keyboard.press("Escape"); await page.waitForSelector(".mcc-dlg", { state: "detached" });
    assert.ok((await page.textContent(".mcc-cmline.stop")).includes("窓"));
    await page.click("#mccCmGo"); await waitLaunch(page, 2);
    ok("止まる：窓を開いている → 理由を出す → 窓を閉じて「再開」でかける");

    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.click('#mccTabs [data-t="report"]'); await waitPhase(page, "stop"); await sleep(1500);
    assert.equal(await launches(page), 2, "「かける」のタブを見ていない間は自動でかけない");
    await page.click('#mccTabs [data-t="call"]');
    assert.ok((await page.textContent(".mcc-cmline.stop")).includes("見ていなかった"));
    await page.click("#mccCmGo"); await waitLaunch(page, 3);
    ok("止まる：ほかのタブを見ている → 理由を出す → 戻って「再開」でかける");

    // 休憩：押すと止まり、もう一度押すと再開
    await page.click("#mccCmRest"); assert.equal((await st(page)).paused, true);
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await sleep(4500);
    assert.equal(await launches(page), 3, "休憩中は、記録して次の会社を出しても自動でかけない");
    assert.ok((await page.textContent(".mcc-cmline.rest")).includes("休憩中"), "休憩中であることを1行出す");
    assert.ok((await page.textContent("#mccCmRest")).includes("再開"));
    await page.click("#mccCmRest"); assert.equal((await st(page)).paused, false); await waitLaunch(page, 4);
    ok("休憩：押すと止まる（理由を出す）→ もう一度押す（再開）と、いまの会社からかける");
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.click("#mccCmRest"); await sleep(4000);
    assert.equal(await launches(page), 4, "カウントダウン中に休憩を押すと、その場で止まる");
    await page.click("#mccCmRest"); await waitLaunch(page, 5);
    ok("休憩：カウントダウン中に押しても止まる");

    // ---------- 6. 二重にかけない ----------
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.click("#mccDial"); await page.waitForSelector("#mccRedial");   // カウントダウン中に手で「かける」
    assert.equal((await st(page)).phase, "idle", "手でかけたらカウントダウンは終わり");
    await sleep(4000); assert.equal(await launches(page), 6, "カウントダウン中に「かける」を押しても、発信は1回だけ");
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.evaluate(() => { const a = document.getElementById("mccDial"); a.click(); a.click(); a.click(); });   // 描き直す前の一瞬に重なったとき
    await sleep(4000); assert.equal(await launches(page), 7, "同じ瞬間に何度押されても、発信は1回だけ");
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    await page.evaluate(() => { for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })); });
    await sleep(4000); assert.equal(await launches(page), 8, "Space を続けて押しても、発信は1回だけ");
    ok("二重発信しない：カウントダウン中の「かける」・同時押し・Space の連打でも1回だけ");

    // ---------- 7. 飛ばす ----------
    await page.keyboard.press("7"); cur = await nextLead(page, cur); await waitPhase(page, "count");
    const tSk = Date.now(); await page.click("#mccSkip");   // カウントダウン中に飛ばす → さらに次の会社へ
    const skipped = cur; cur = await nextLead(page, cur); await waitPhase(page, "count");
    await waitLaunch(page, 9); assert.ok(Date.now() - tSk >= 2500, "飛ばしたあとも、次の会社でカウントダウンを待ってから発信");
    assert.equal((await st(page)).cur, cur); assert.notEqual(cur, skipped);
    assert.ok((await lastLaunch(page)).replace(/[^0-9]/g, "").length >= 10);
    await sleep(3500); assert.equal(await launches(page), 9, "飛ばした会社にはかけず、次の会社に1回だけ");
    ok("飛ばす：カウントダウン中でも「飛ばす」で次へ進み、その会社に発信");

    // 会社が尽きた（今日の100件をかけ終わった）：順番が空になったら止まって理由を出す
    //   順番の残りを1社だけにして読み込み直す → その会社にかけて記録 → 順番が空になる
    let keep = 0;
    queueFix = (j) => { const it = (j.items || [])[0]; keep = keep || (it && it.id) || 0; j.items = (j.items || []).filter((x) => x.id === keep); j.later = 0; j.today = { ...(j.today || {}), n: 100, left: 1 }; };
    await openCall(page); cur = (await st(page)).cur; assert.equal(cur, keep);
    await dial(page);
    queueFix = (j) => { j.items = []; j.later = 0; j.today = { ...(j.today || {}), n: 100, left: 0 }; };
    await page.keyboard.press("7"); await page.waitForSelector(".mcc-empty"); await waitPhase(page, "stop");
    { const line = await page.textContent(".mcc-cmline.stop"); assert.ok(line.includes("100件") && line.includes("かけ終わった"), `今日の100件が尽きた理由を出す：${line}`); }
    await sleep(3500); assert.equal(await launches(page), 1, "会社が尽きたら自動でかけない");
    queueFix = null;
    ok("止まる：今日の100件が尽きた → 理由を出して止まる");

    // ---------- 8. 記録とレポート ----------
    const db = new pg.Client({ connectionString: PG_URL }); await db.connect();
    const rows = (await db.query(`SELECT call_mode, count(*)::int AS n FROM mc_call_logs WHERE caller=$1 AND created_at >= $2 GROUP BY 1 ORDER BY 1`, [USER.email, t0])).rows;
    await db.end();
    const by = Object.fromEntries(rows.map((r) => [String(r.call_mode), r.n]));
    assert.ok(by["0"] >= 2, `オフでかけた記録に 0 が残る：${JSON.stringify(by)}`);
    assert.ok(by["1"] >= 2, `オンで手でかけた記録に 1 が残る：${JSON.stringify(by)}`);
    assert.ok(by["2"] >= 8, `オンで自動でかけた記録に 2 が残る：${JSON.stringify(by)}`);
    assert.equal(by["null"], undefined, "新しい画面からの記録は、必ずオン・オフが残る");
    ok(`記録：コールモード中だったかが残る（オフ ${by["0"]}本・オンで手で ${by["1"]}本・オンで自動 ${by["2"]}本）`);

    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const rep = await (await ctx.request.get(`${BASE}/api/mccall/report/calls?from=${today}&to=${today}`)).json();
    assert.ok(rep.callmode && rep.callmode.on && rep.callmode.off, "レポートの答えにコールモードあり／なしの数が入る");
    assert.equal(rep.callmode.on.calls + rep.callmode.off.calls, rep.totals.calls, "あり＋なしのコール数が、上のコール数と合う");
    assert.ok(rep.callmode.on.calls > 0 && rep.callmode.on.perHour > 0 && rep.callmode.on.gap.n > 0);
    await openCall(page); await page.click('#mccTabs [data-t="report"]'); await page.waitForSelector(".mcc-cmrep");
    const line = (await page.textContent(".mcc-cmrep")).replace(/\s+/g, " ");
    assert.ok(/コールモード あり：1時間あたり [\d.]+コール・間隔の中央値 \d+:\d\d/.test(line) && line.includes("なし："), `レポートに1行出る：${line}`);
    ok(`レポート：「${line.trim()}」`);

    // ---------- 9. 管理者がオフに戻す → かける人の画面はオフになり、カウントダウンも止まる ----------
    await page.click('#mccTabs [data-t="call"]');
    assert.equal((await setMode(admin.ctx, USER.email, false)).ok(), true);
    await page.evaluate(() => window.mcCallMode._t.load());
    s = await st(page); assert.equal(s.on, false); assert.ok((await page.textContent("#mccCmSw")).includes("コールモード：オフ"));
    assert.ok((await page.textContent(".mcc-toast")).includes("管理者がコールモードをオフにしました"));
    assert.equal(await page.locator("#mccCmRest").count(), 0);
    ok("管理者がオフに戻す：かける人の画面がオフになり、知らせが出る");

    // ---------- 10. リスト管理のメンバー別：管理者だけがスイッチで変えられる・変えた記録が残る ----------
    {
      const ap = admin.page; await ap.bringToFront();   // 裏に回っているページは描く合図が来ないので、前に出してから開く
      await ap.goto(`${BASE}/mochica.html#list`);
      await ap.waitForFunction(() => [...document.querySelectorAll("[data-cmm]")].some((x) => /コールモード：(オン|オフ)/.test(x.textContent)), null, { timeout: 60000 });
      const before = await ap.evaluate(() => ({ cards: document.querySelectorAll("[data-mem]").length, lines: document.querySelectorAll("[data-cmm]").length, sw: document.querySelectorAll("[data-cmm].on").length }));
      assert.ok(before.lines >= 1 && before.sw >= 1, `メンバーのカードにコールモードの行が出て、管理者は押せる：${JSON.stringify(before)}`);
      const m0 = (await modeMap(admin.ctx)).map;
      const sw = ap.locator("[data-cmm].on").first(); assert.ok((await sw.textContent()).includes("コールモード：オフ"));
      await sw.click(); await ap.waitForSelector(".bl-sheet input[name=cmm]");
      assert.equal(await ap.evaluate(() => document.querySelector(".bl-sheet input[name=cmm]:checked").value), "off");
      await ap.click('.bl-sheet label:has(input[name=cmm][value="on"])'); await ap.click(".bl-sheet [data-cmsave]");
      await ap.waitForSelector(".bl-sheet", { state: "detached" });
      assert.ok((await sw.textContent()).includes("コールモード：オン"), "保存すると、カードの表示がオンに変わる");
      const m1 = (await modeMap(admin.ctx)).map; const turned = Object.keys(m1).filter((e) => m1[e].on && !(m0[e] && m0[e].on));
      assert.equal(turned.length, 1, "押した1人だけがオンになる"); assert.equal(m1[turned[0]].by, ADMIN.email);
      await sw.click(); await ap.waitForSelector(".bl-sheet input[name=cmm]");
      assert.ok((await ap.textContent(".bl-sheet")).includes("最後に変えた人"), "だれがいつ変えたかを出す");
      await ap.click('.bl-sheet label:has(input[name=cmm][value="off"])'); await ap.click(".bl-sheet [data-cmsave]");
      await ap.waitForSelector(".bl-sheet", { state: "detached" });
      assert.ok((await sw.textContent()).includes("コールモード：オフ")); assert.equal((await modeMap(admin.ctx)).map[turned[0]].on, false);
      assert.equal(await ap.evaluate(() => document.querySelectorAll("[data-mem]").length), before.cards, "メンバーのカードの数は変わらない");
      // 変えた記録（だれの・オンかオフか・だれが・いつ）が1行ずつ残る
      const db2 = new pg.Client({ connectionString: PG_URL }); await db2.connect();
      const lg = (await db2.query(`SELECT who, is_on, by FROM mc_callmode_log WHERE at >= $1 ORDER BY id`, [t0])).rows; await db2.end();
      assert.ok(lg.length >= 5 && lg.every((x) => x.by === ADMIN.email), `変えた記録が残る（${lg.length}行）`);
      assert.deepEqual(lg.filter((x) => x.who === turned[0]).map((x) => x.is_on).slice(-2), [true, false]);
      ok(`リスト管理のメンバー別：管理者がスイッチでオン・オフを変えられる・変えた記録が ${lg.length} 行残る`);
      // かける人がリスト管理を開いても、押せる形にならない
      const o = await session(OTHER); await o.page.bringToFront(); await o.page.goto(`${BASE}/mochica.html#list`);
      const seen = await o.page.waitForFunction(() => [...document.querySelectorAll("[data-cmm]")].some((x) => /コールモード：/.test(x.textContent) && !/…/.test(x.textContent)), null, { timeout: 20000 }).then(() => true).catch(() => false);
      if (seen) assert.equal(await o.page.locator("[data-cmm].on").count(), 0, "かける人には、リスト管理でも押せる形で出さない");
      ok(seen ? "リスト管理：かける人には状態だけ（押せない）" : "リスト管理：かける人にはメンバー別が出ない（押せる所が無い）");
      await o.ctx.close();
    }
    await admin.ctx.close();
    await ctx.close();
  }
  console.log(`\nコールモードの試験：${pass} 件すべて通りました`);
} catch (e) {
  console.error(`\nコールモードの試験が失敗しました（${pass} 件は通過）：`, e.message, "\n", String(e.stack || "").split("\n").slice(1, 4).join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
