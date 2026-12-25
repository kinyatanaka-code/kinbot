// メール一斉配信・フォーム営業（server/mcbulkcore.js・server/mcbulk.js）の試験（2026-12-24 福井さん）
//
// 何を確かめるか：
//   A  外に出さない決まり（部品）：特定電子メール法の表示・署名つき配信停止リンク・配信停止の判定・営業お断りの検出・問い合わせページの探し方
//      ・文面の検査・送ってよい相手かの判定・送信フラグの関門（OFF なら外へ出ない／上限で止まる）
//   B  手元の DB（PGlite。外への通信は1つもしない）：
//      B1 送り先から、アポ禁・3か月以内の断り・配信停止・同じ会社の重ね・アドレス無し・社内アドレスが理由つきで外れる
//      B2 フラグ OFF のあいだ、メールを送る関数は1回も呼ばれず、「送ったことにする」記録（dry）だけが残る
//      B3 フラグ ON のとき、送信者の表示と配信停止のリンク・ヘッダーが付いて送られ、1日の上限で止まる
//      B4 予約のあとに配信停止された宛先には、送る直前の確かめで送らない
//      B5 API：試し送信は社内宛だけ・配信停止ページは署名が合うものだけ・表示が未設定なら予約できない・架電画面の時系列に出る
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcbulk_test.mjs
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = path.join(HERE, "..");
const C = await import(pathToFileURL(path.join(ROOT, "server", "mcbulkcore.js")).href);
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 14).join("\n     ")}`); } };

// ====================== A. 部品 ======================
const ID = { legalName: "株式会社テスト商事", postalCode: "160-0023", address: "東京都新宿区西新宿1-1-1 テストビル5F", contactPhone: "03-0000-0000", contactEmail: "info@test-shoji.example.jp", contactUrl: "" };
await t("A1 送信者の表示：必須が欠けると errors・法人格が無いと warnings", () => {
  assert.equal(C.validateIdentity(ID).ok, true);
  assert.ok(C.validateIdentity({ ...ID, address: "" }).errors.some((e) => /住所/.test(e)));
  assert.ok(C.validateIdentity({ ...ID, contactPhone: "", contactEmail: "", contactUrl: "" }).errors.some((e) => /窓口/.test(e)));
  assert.ok(C.validateIdentity({ ...ID, legalName: "テスト" }).warnings.some((e) => /法人格/.test(e)));
  assert.ok(C.validateIdentity({ ...ID, contactEmail: "bad" }).errors.length > 0);
});
await t("A2 法定表示：名称・住所・窓口・配信停止の方法が入り、二重に付かない", () => {
  const f = C.buildFooter(ID, { url: "https://x.example/u?t=1", replyTo: "me@x.example" });
  for (const w of ["株式会社テスト商事", "〒160-0023", "西新宿", "TEL: 03-0000-0000", "配信停止はこちら", "https://x.example/u?t=1", "「配信停止」とご返信"]) assert.ok(f.includes(w), w);
  const b = C.withFooter("本文", f); assert.equal(C.withFooter(b, f), b);
  assert.ok(C.buildFooter(ID, { replyTo: "me@x.example" }).includes("以後の送信を停止"), "リンクが無いときは返信で受ける");
  assert.deepEqual(C.unsubHeaders({}), {});
  const h = C.unsubHeaders({ url: "https://x.example/u", replyTo: "me@x.example" });
  assert.ok(h["List-Unsubscribe"].includes("<https://x.example/u>") && h["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click");
  assert.equal(C.unsubHeaders({ replyTo: "me@x.example" })["List-Unsubscribe-Post"], undefined, "URL が無いのに One-Click を名乗らない");
});
await t("A3 配信停止リンク：署名が合うものだけ読める・他人のアドレスに書き換えられない", () => {
  const tk = C.makeUnsubToken("A@Example.co.jp", 7, "secret");
  assert.deepEqual(C.readUnsubToken(tk, "secret"), { addr: "a@example.co.jp", campaignId: 7 });
  assert.equal(C.readUnsubToken(tk, "other"), null);
  const [body, sig] = tk.split("."); const forged = Buffer.from("victim@example.co.jp|7").toString("base64url");
  assert.equal(C.readUnsubToken(`${forged}.${sig}`, "secret"), null); assert.ok(body);
  assert.equal(C.readUnsubToken("", "secret"), null); assert.equal(C.readUnsubToken("x.y", ""), null);
  assert.throws(() => C.makeUnsubToken("a@b.co", 1, ""), /秘密/);
});
await t("A4 返信の配信停止の判定：本人の言葉だけ（引用の自社表示・取り消しは数えない）", () => {
  assert.equal(C.detectOptOut({ subject: "Re: 新卒採用のご案内", body: "配信停止してください" }).matched, true);
  assert.equal(C.detectOptOut({ body: "今後このようなご案内は不要です。" }).matched, true);
  assert.equal(C.detectOptOut({ body: "メルマガは結構です" }).matched, true);
  assert.equal(C.detectOptOut({ body: "ありがとうございます。資料を送ってください。\n> 今後このようなご案内が不要な場合は、配信停止のお手続きを" }).matched, false);
  assert.equal(C.detectOptOut({ body: "配信停止を解除してください" }).matched, false);
  assert.equal(C.detectOptOut({ body: `詳しく聞きたいです\n${C.DELIM}\n【配信停止・送信者情報】` }).matched, false);
});
await t("A5 営業お断りの検出：見えている文字だけで判定する（スクリプトの中の語では落とさない）", () => {
  assert.equal(C.detectSalesBan("<p>営業目的のご連絡はお断りしております。</p>").level, "ban");
  assert.equal(C.detectSalesBan("セールスはご遠慮ください").level, "ban");
  assert.equal(C.detectSalesBan("迷惑料を請求いたします").level, "ban");
  assert.equal(C.detectSalesBan("採用応募専用フォームです").level, "warn");
  assert.equal(C.detectSalesBan("<script>var s='営業お断り'</script><p>お気軽にお問い合わせください</p>").level, "none");
  assert.ok(C.detectSalesBan("営業のご連絡はお断りします").evidence.includes("営業"));
});
await t("A6 問い合わせページの探し方：リンクの確からしさ順・採用/別ドメインは外す・フォームの形・CAPTCHA・robots", () => {
  const html = `<a href="/company/">会社概要</a><a href="/contact/">お問い合わせ</a><a href="/recruit/entry">エントリー</a><a href="https://other.example/contact">お問い合わせ</a><a href="/inquiry/form">ご相談</a>`;
  const l = C.findContactLinks("https://a.example.jp/", html);
  assert.equal(l[0].url, "https://a.example.jp/contact/"); assert.ok(l.every((x) => !/recruit|other\.example/.test(x.url)));
  assert.equal(C.looksLikeInquiryForm('<form><input type="text" name="name"><input type="email" name="mail"><textarea name="m"></textarea></form>'), true);
  assert.equal(C.looksLikeInquiryForm('<form action="/search"><input type="text" name="q"></form>'), false);
  assert.equal(C.hasCaptcha('<div class="g-recaptcha"></div>'), true); assert.equal(C.hasCaptcha("<form></form>"), false);
  assert.equal(C.robotsAllows("User-agent: *\nDisallow: /contact", "/contact/"), false);
  assert.equal(C.robotsAllows("User-agent: Googlebot\nDisallow: /", "/contact/"), true);
});
await t("A7 文面の検査：差し込み残り・本文なし・欺く件名は error、長さ・URL は警告", () => {
  assert.equal(C.checkText({ subject: "新卒採用のご支援", body: "{担当者}様 " + "あ".repeat(300), kind: "form" }).clean, false);
  assert.equal(C.checkText({ subject: "Re: 先日の件", body: "あ".repeat(300), kind: "form" }).clean, false);
  assert.equal(C.checkText({ subject: "x", body: "", kind: "mail" }).clean, false);
  const ok = C.checkText({ subject: "新卒採用のご支援", body: "あ".repeat(300), kind: "form" }); assert.equal(ok.clean, true); assert.equal(ok.issues.length, 0);
  assert.ok(C.checkText({ subject: "x", body: "あ".repeat(100), kind: "form" }).issues.some((i) => /短い/.test(i.message)));
  assert.equal(C.mergeText("{会社名}様 {未知}", { 会社名: "ア社" }), "ア社様 {未知}", "未知・空の差し込みは残して検査で止める");
});
await t("A8 送ってよい相手：アポ禁・断り3か月・配信停止・重ね送り・営業お断り・CAPTCHA・社内アドレスは外れる", () => {
  const now = new Date("2026-12-24T00:00:00Z"); const ago = (d) => new Date(now - d * 86400e3);
  const ok = { addr: "a@client.example.jp", now };
  assert.equal(C.decideTarget("mail", ok).ok, true);
  assert.equal(C.decideTarget("mail", { ...ok, banned: true }).code, "ban");
  assert.equal(C.decideTarget("mail", { ...ok, declinedAt: ago(60) }).code, "declined");
  assert.equal(C.decideTarget("mail", { ...ok, declinedAt: ago(120) }).ok, true, "3か月を過ぎた断りは外さない");
  assert.equal(C.decideTarget("mail", { ...ok, optedOut: true }).code, "optout");
  assert.equal(C.decideTarget("mail", { ...ok, recentSent: ago(10) }).code, "recent");
  assert.equal(C.decideTarget("mail", { ...ok, addr: "me@neo-career.co.jp" }).code, "own");
  assert.equal(C.decideTarget("mail", { now }).code, "noaddr");
  assert.equal(C.decideTarget("form", { url: "https://a.example.jp", ban: "ban", now }).code, "salesban");
  assert.equal(C.decideTarget("form", { url: "https://a.example.jp", captcha: true, now }).code, "captcha");
  assert.equal(C.decideTarget("form", { url: "", now }).code, "nourl");
  assert.equal(C.decideTarget("form", { url: "https://a.example.jp", ban: "warn", now }).ok, true);
});
await t("A9 送信フラグ：既定 OFF・OFF なら外へ出ない・ON でも上限で止まる・上限は下げられる", () => {
  assert.equal(C.mailSendOn({}), false); assert.equal(C.formSendOn({}), false); assert.equal(C.mailSendOn({ MC_BULK_MAIL_SEND: "true" }), false, "\"1\" だけを ON とみなす");
  for (const v of ["", "0", " ", "off", "false", "01"]) { assert.equal(C.mailSendOn({ MC_BULK_MAIL_SEND: v }), false, `メール：${JSON.stringify(v)} は OFF`); assert.equal(C.formSendOn({ MC_FORMSALES_SEND: v }), false, `フォーム：${JSON.stringify(v)} は OFF`); }
  assert.deepEqual([C.sendGate({ kind: "mail", flag: false, used: 0, cap: 10 }).send, C.sendGate({ kind: "mail", flag: false, used: 0, cap: 10 }).dry], [false, true]);
  assert.equal(C.sendGate({ kind: "mail", flag: true, used: 0, cap: 10 }).send, true);
  assert.equal(C.sendGate({ kind: "mail", flag: true, used: 10, cap: 10 }).stop, true);
  assert.equal(C.formDailyCap({}), 20); assert.equal(C.formDailyCap({ MC_FORMSALES_DAILY: "5" }), 5); assert.equal(C.formDailyCap({ MC_FORMSALES_DAILY: "-3" }), 20);
  assert.ok(C.formGapMs({ MC_FORMSALES_GAP_MS: "100" }) >= 60000, "フォームの間隔は1分より短くできない");
  assert.equal(C.isOwnAddr("x@neo-career.co.jp"), true); assert.equal(C.isOwnAddr("x@client.example.jp"), false);
  assert.equal(C.noBreaks("a\r\nBcc: x"), "a Bcc: x");
});

// ====================== B. 手元の DB ======================
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`\nPGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。A だけ回りました：${pass} 通過・${fail} 失敗`); process.exit(fail ? 1 : 2); }
const free = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const PG_PORT = await free();
const db = await PGlite.create(); const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 20 }); await pgs.start();
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.SESSION_SECRET = "test-secret"; process.env.PUBLIC_URL = "https://shobo.example.test";
for (const k of ["MC_BULK_MAIL_SEND", "MC_FORMSALES_SEND", "MC_BULK_MAIL_DAILY", "MC_BULK_MAIL_GAP_MS"]) delete process.env[k];
const pgm = (await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href));
const B = await import(pathToFileURL(path.join(ROOT, "server", "mcbulk.js")).href);
await pgm.initDb();
const P = () => pgm.dbPool(); const q = (s, p) => P().query(s, p);
await q(`CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, closed BOOLEAN DEFAULT false)`);
await q(`CREATE TABLE mc_cut_saved (id SERIAL PRIMARY KEY, name TEXT, filters JSONB, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, company TEXT, person TEXT, phone TEXT, sf_lead_id TEXT, src TEXT DEFAULT 'csv', src_key TEXT, data JSONB, hearing JSONB, info JSONB, last_outcome TEXT, last_at TIMESTAMPTZ, done BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_form_sends (id SERIAL PRIMARY KEY, lead_id INT, sender TEXT, url TEXT, status TEXT, note TEXT, subject TEXT, body TEXT, sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
await B.ensureMcBulk(q);
const lead = async (company, o = {}) => (await q(`INSERT INTO mc_call_leads (list_id, company, person, src_key, info) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [o.list || 1, company, o.person || "", `k:${company}`, JSON.stringify({ email: o.email, web: o.web })])).rows[0].id;
await q(`INSERT INTO mc_call_lists (name) VALUES ('今日かけるリスト')`);
const ids = {
  ok: await lead("アルファ株式会社", { email: "a@alpha.example.jp", person: "山田" }), ban: await lead("ベータ株式会社", { email: "b@beta.example.jp" }),
  rej: await lead("ガンマ株式会社", { email: "c@gamma.example.jp" }), rejOld: await lead("イプシロン株式会社", { email: "e@eps.example.jp" }), noaddr: await lead("デルタ株式会社"), opt: await lead("ゼータ株式会社", { email: "z@zeta.example.jp" }),
  dup: await lead("アルファ株式会社", { email: "a2@alpha.example.jp" }), own: await lead("社内株式会社", { email: "me@neo-career.co.jp" }),
};
await q(`INSERT INTO mc_call_logs (lead_id, outcome, created_at) VALUES ($1,'reject', now() - interval '30 days'), ($2,'reject', now() - interval '200 days')`, [ids.rej, ids.rejOld]);
await q(`INSERT INTO mc_mail_optout (addr, reason, source) VALUES ('z@zeta.example.jp','本人','test')`);

let sent = []; let settings = { mcBulkIdentity: ID };
const deps = { guard: (f) => f, adminOnly: (f) => f, isAdmin: () => true, me: () => "boss@neo-career.co.jp", nameMap: async () => new Map([["boss@neo-career.co.jp", "福井"]]),
  getSettings: async () => settings, saveSettings: async (p) => { settings = { ...settings, ...p }; }, banHitIds: async (rows) => new Map(rows.filter((r) => r.id === ids.ban).map((r) => [r.id, "アポ禁"])),
  publicUrl: () => process.env.PUBLIC_URL, secret: () => process.env.SESSION_SECRET, sendMail: async (o, m) => { sent.push({ owner: o, ...m }); return {}; },
  cutGroupOf: async () => null, cutsLeads: async () => [], formProfile: async () => ({ ready: true, P: {} }), formRun: async () => { throw new Error("フォームは試験では送らない"); }, timer: false };
const mk = async (kind = "mail") => (await q(`INSERT INTO mc_bulk_campaigns (kind, name, subject, body, created_by, status, scheduled_at) VALUES ($1,'試験','{会社名}様のご案内','{会社名}\n{担当者}様\n新卒採用のご案内です。','boss@neo-career.co.jp','scheduled', now()) RETURNING *`, [kind])).rows[0];
const rowsOf = async (...k) => (await q(`SELECT c.id, c.company, c.person, c.phone, c.sf_lead_id, c.src, c.src_key, c.data, c.hearing, c.info, c.list_id, c.last_outcome, c.last_at, c.created_at FROM mc_call_leads c WHERE c.id = ANY($1) ORDER BY c.id`, [k])).rows;

await t("B1 送り先：外れる理由が会社ごとに出る（アポ禁・3か月以内の断り・配信停止・同じ会社・アドレス無し・社内）", async () => {
  const ev = await B.evaluate("mail", await rowsOf(...Object.values(ids)), deps);
  const by = Object.fromEntries(ev.map((e) => [e.lead.id, e.code]));
  assert.deepEqual([by[ids.ok], by[ids.ban], by[ids.rej], by[ids.rejOld], by[ids.noaddr], by[ids.opt], by[ids.dup], by[ids.own]],
    ["ok", "ban", "declined", "ok", "noaddr", "optout", "dupco", "noaddr"]);
  // 社内のアドレスは宛先の候補に入らない（mcmail.js の決まり）ので、アドレス無しとして外れる
  assert.equal(ev.find((e) => e.lead.id === ids.ok).to, "a@alpha.example.jp");
});
const itemFor = async (c, leadId, addr) => (await q(`INSERT INTO mc_bulk_items (campaign_id, lead_id, company, person, to_addr) SELECT $1, id, company, person, $3 FROM mc_call_leads WHERE id=$2 RETURNING *`, [c.id, leadId, addr])).rows[0];
await t("B2 フラグ OFF：メールは1回も外へ出ず、「送ったことにする」記録（dry）だけが残る", async () => {
  sent = []; const c = await mk(); const it = await itemFor(c, ids.ok, "a@alpha.example.jp");
  await B.sendOne(c, it, deps, {});
  const r = (await q(`SELECT status, dry, sent_at, why FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0];
  assert.equal(sent.length, 0, "外へ送っていない"); assert.equal(r.status, "dry"); assert.equal(r.dry, true); assert.ok(r.sent_at); assert.match(r.why, /実際には送っていません/);
  const [ev] = await B.evaluate("mail", await rowsOf(ids.ok), deps); assert.equal(ev.code, "ok", "dry は重ね送りの判定に数えない（本番で送り始めたとき止めない）");
});
await t("B3 フラグ ON：送信者の表示・配信停止リンク・ヘッダーが付く／送ったあとは重ねて送らない／1日の上限で止まる", async () => {
  sent = []; const c = await mk(); const it = await itemFor(c, ids.ok, "a@alpha.example.jp"); const env = { MC_BULK_MAIL_SEND: "1", MC_BULK_MAIL_DAILY: "1" };
  await B.sendOne(c, it, deps, env);
  assert.equal(sent.length, 1); const m = sent[0];
  assert.equal(m.to, "a@alpha.example.jp"); assert.equal(m.owner, "boss@neo-career.co.jp"); assert.equal(m.subject, "アルファ株式会社様のご案内");
  for (const w of ["山田様", "株式会社テスト商事", "〒160-0023", "配信停止はこちら", "https://shobo.example.test/api/mccall/bulk/unsub?t="]) assert.ok(m.bodyText.includes(w), w);
  assert.match(m.extraHeaders["List-Unsubscribe"], /unsub\?t=/); assert.equal(m.extraHeaders["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  const tok = /unsub\?t=([\w.-]+)/.exec(m.bodyText)[1]; assert.equal(C.readUnsubToken(tok, "test-secret").addr, "a@alpha.example.jp");
  assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0].status, "sent");
  const [ev] = await B.evaluate("mail", await rowsOf(ids.ok), deps); assert.equal(ev.code, "recent");
  const c2 = await mk(); const it2 = await itemFor(c2, ids.rejOld, "e@eps.example.jp"); const r2 = await B.sendOne(c2, it2, deps, env);
  assert.equal(r2.stop, true); assert.equal(sent.length, 1, "上限に達したので送らない"); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [it2.id])).rows[0].status, "queued");
});
await t("B4 予約のあとに配信停止／アポ禁になった宛先には、送る直前の確かめで送らない", async () => {
  sent = []; await q(`DELETE FROM mc_bulk_items`); await q(`UPDATE mc_bulk_items SET status='x' WHERE false`);
  const c = await mk(); const it = await itemFor(c, ids.rejOld, "e@eps.example.jp");
  await q(`INSERT INTO mc_mail_optout (addr, reason, source) VALUES ('e@eps.example.jp','本人','test')`);
  await B.sendOne(c, it, deps, { MC_BULK_MAIL_SEND: "1" });
  assert.equal(sent.length, 0); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0].status, "unsub");
  const it2 = await itemFor(c, ids.ban, "b@beta.example.jp"); await B.sendOne(c, it2, deps, { MC_BULK_MAIL_SEND: "1" });
  assert.equal(sent.length, 0); assert.equal((await q(`SELECT status, code FROM mc_bulk_items WHERE id=$1`, [it2.id])).rows[0].code, "ban");
});
await t("B4b 配信の実行：フラグ OFF のまま runDue を回しても外へは出ず、終わりになる", async () => {
  sent = []; await q(`DELETE FROM mc_bulk_items`); await q(`DELETE FROM mc_bulk_campaigns`);
  const c = await mk(); await itemFor(c, ids.ok, "a@alpha.example.jp"); await itemFor(c, ids.rejOld, "e2@eps.example.jp");
  await q(`DELETE FROM mc_mail_optout WHERE addr='e@eps.example.jp'`);
  await B.runDue(deps, { env: {}, sleepFn: async () => {} });
  assert.equal(sent.length, 0); assert.equal((await q(`SELECT status FROM mc_bulk_campaigns WHERE id=$1`, [c.id])).rows[0].status, "done");
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_bulk_items WHERE campaign_id=$1 AND status='dry'`, [c.id])).rows[0].n, 2);
});

await t("B4c 環境変数が無い・空・\"0\"でも、メールの実行もフォーム営業の実行も外へ出ない（sendMail・formRun を呼ばない）", async () => {
  for (const env of [{}, { MC_BULK_MAIL_SEND: "", MC_FORMSALES_SEND: "" }, { MC_BULK_MAIL_SEND: "0", MC_FORMSALES_SEND: "0" }]) {
    sent = []; await q(`DELETE FROM mc_bulk_items`); await q(`DELETE FROM mc_bulk_campaigns`);
    await q(`UPDATE mc_call_leads SET info = info || '{"web":"https://a.example.jp/"}'::jsonb WHERE id=$1`, [ids.ok]);
    const m = await mk("mail"); await itemFor(m, ids.ok, "a@alpha.example.jp");
    const f = await mk("form"); const fi = await itemFor(f, ids.ok, ""); await q(`UPDATE mc_bulk_items SET form_url='https://a.example.jp/contact/' WHERE id=$1`, [fi.id]);
    let formCalled = 0; const d2 = { ...deps, formRun: async () => { formCalled++; return { ok: true }; } };
    await B.runDue(d2, { env, sleepFn: async () => {} });
    assert.equal(sent.length, 0, JSON.stringify(env)); assert.equal(formCalled, 0, JSON.stringify(env));
    assert.equal(+(await q(`SELECT count(*) AS n FROM mc_bulk_items WHERE status='dry'`)).rows[0].n, 2);
    assert.equal(+(await q(`SELECT count(*) AS n FROM mc_form_sends`)).rows[0].n, 0);
  }
});

// B5 API（本物の express に載せる。ログインの代わりに guard は素通し）
const express = (await import(pathToFileURL(path.join(ROOT, "node_modules", "express", "index.js")).href)).default;
const app = express(); app.use(express.json()); B.registerMcBulk(app, deps);
const srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); const base = `http://127.0.0.1:${srv.address().port}`;
const call = async (method, url, body) => { const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { j = { html: text }; } return { s: r.status, ...j }; };
await t("B5a 試し送信：社内のアドレスだけ（外のアドレスは断る）・件名に【試し送信】・表示が未設定なら送れない", async () => {
  await q(`DELETE FROM mc_bulk_items`); await q(`DELETE FROM mc_bulk_campaigns`);
  const { item } = await call("POST", "/api/mccall/bulk/campaigns", { kind: "mail", name: "api試験" }); sent = [];
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/test`, { to: "x@client.example.jp" })).s, 400); assert.equal(sent.length, 0);
  const ok = await call("POST", `/api/mccall/bulk/campaigns/${item.id}/test`, { to: "me@neo-career.co.jp" }); assert.equal(ok.s, 200); assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /^【試し送信】/); assert.ok(sent[0].bodyText.includes("配信停止"));
  settings = { mcBulkIdentity: { ...ID, address: "" } }; sent = [];
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/test`, { to: "me@neo-career.co.jp" })).s, 400); assert.equal(sent.length, 0);
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/schedule`, { now: true })).s, 400, "表示が未設定なら予約できない");
  settings = { mcBulkIdentity: ID };
});
await t("B5b 送り先（会社を選ぶ）→予約：外れた理由つきで入り、送る予定が無ければ予約できない・予約後は直せない", async () => {
  const { item } = await call("POST", "/api/mccall/bulk/campaigns", { kind: "mail", name: "api2" });
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/schedule`, { now: true })).s, 400);
  const r = await call("POST", `/api/mccall/bulk/campaigns/${item.id}/targets`, { source: { type: "list", id: 1 } });
  assert.equal(r.queued, 2, JSON.stringify(r)); assert.ok(r.skipped >= 5 && Object.keys(r.why).length >= 4, JSON.stringify(r.why));
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/schedule`, { now: true })).s, 200);
  assert.equal((await call("PUT", `/api/mccall/bulk/campaigns/${item.id}`, { subject: "変える" })).s, 409);
  assert.equal((await call("POST", `/api/mccall/bulk/campaigns/${item.id}/targets`, { source: { type: "list", id: 1 } })).s, 409);
  for (let i = 0; i < 50; i++) { await B.runDue(deps, { env: {}, sleepFn: async () => {} }); if ((await call("GET", `/api/mccall/bulk/campaigns/${item.id}`)).item.status === "done") break; await new Promise((r) => setTimeout(r, 100)); }   // 「いますぐ」は裏で始まっているので、終わるのを待つ
  const d = await call("GET", `/api/mccall/bulk/campaigns/${item.id}`);
  assert.equal(d.item.status, "done"); assert.equal(d.counts.dry, 2); assert.equal(sent.length, 0, "実配信は外へ1通も出ていない");
});
await t("B5c 配信停止ページ：署名が合わなければ400・合えば台帳に入り、送る予定の分も止まる・もう送り先に入らない", async () => {
  const c = await mk(); await itemFor(c, ids.ok, "a@alpha.example.jp");
  assert.equal((await call("GET", "/api/mccall/bulk/unsub?t=bad")).s, 400); assert.equal((await call("POST", "/api/mccall/bulk/unsub?t=bad")).s, 400);
  { // 署名の合わない（作り物の）リンク：何も書き換えず、宛先の情報も出さない
    const before = +(await q(`SELECT count(*) AS n FROM mc_mail_optout`)).rows[0].n; const sig = C.makeUnsubToken("x@y.example.jp", 1, "test-secret").split(".")[1];
    const forged = `${Buffer.from("victim@alpha.example.jp|1").toString("base64url")}.${sig}`;
    for (const [m, u] of [["GET", `?t=${forged}`], ["POST", `?t=${forged}`], ["POST", ""], ["GET", `?t=${C.makeUnsubToken("victim@alpha.example.jp", 1, "wrong-secret")}`]]) {
      const r = await call(m, `/api/mccall/bulk/unsub${u}`); assert.equal(r.s, 400, `${m} ${u.slice(0, 20)}`); assert.ok(!/victim|alpha\.example/.test(r.html || ""), "宛先を出さない");
    }
    assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout`)).rows[0].n, before, "何も書き換えない");
  }
  const tk = C.makeUnsubToken("a@alpha.example.jp", c.id, "test-secret");
  const g = await call("GET", `/api/mccall/bulk/unsub?t=${tk}`); assert.equal(g.s, 200); assert.match(g.html, /配信を停止する/);
  assert.equal((await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr='a@alpha.example.jp'`)).rows[0].n, "0", "GET では止めない（押されるまで）");
  assert.equal((await call("POST", `/api/mccall/bulk/unsub?t=${tk}`)).s, 200);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr='a@alpha.example.jp'`)).rows[0].n, 1);
  assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE campaign_id=$1`, [c.id])).rows[0].status, "unsub");
  const [ev] = await B.evaluate("mail", await rowsOf(ids.ok), deps); assert.equal(ev.code, "optout");
});
await t("B5d 返信で来た配信停止の登録：依頼と読めない文は確かめを返し、forceで登録できる", async () => {
  const r1 = await call("POST", "/api/mccall/bulk/optouts", { addr: "q@qq.example.jp", text: "資料を送ってください" }); assert.equal(r1.needForce, true);
  assert.equal((await call("POST", "/api/mccall/bulk/optouts", { addr: "q@qq.example.jp", text: "配信停止をお願いします" })).ok, true);
  assert.equal((await call("POST", "/api/mccall/bulk/optouts", { addr: "bad" })).s, 400);
});
await t("B6 架電画面の時系列：送った記録・送ったことにした記録が「実際には送っていない」と分かる言葉で出る", async () => {
  const items = await B.bulkTimeline(ids.ok, new Map([["boss@neo-career.co.jp", "福井"]]));
  assert.ok(items.length >= 1 && items.every((x) => x.title === "メール一斉配信"));
  assert.ok(items.some((x) => /送ったことにしました（実際には送っていません）/.test(x.text)), items.map((x) => x.text).join("|"));
});
await t("B7 フォーム営業：フラグ OFF なら formRun を呼ばず dry・フォームを探す probe は営業お断りで外す（通信は差し替え）", async () => {
  await q(`DELETE FROM mc_bulk_items`); await q(`UPDATE mc_call_leads SET info = info || '{"web":"https://a.example.jp/"}'::jsonb WHERE id=$1`, [ids.ok]);
  const c = await mk("form"); const it = await itemFor(c, ids.ok, ""); await q(`UPDATE mc_bulk_items SET form_url='https://a.example.jp/contact/' WHERE id=$1`, [it.id]);
  await B.sendOne(c, { ...it, form_url: "https://a.example.jp/contact/" }, deps, {});
  assert.equal((await q(`SELECT status, dry FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0].dry, true); assert.equal(+(await q(`SELECT count(*) AS n FROM mc_form_sends`)).rows[0].n, 0);
  const pages = { "https://a.example.jp/robots.txt": "", "https://a.example.jp/": '<a href="/contact/">お問い合わせ</a>', "https://a.example.jp/contact/": "<p>営業目的のご連絡はお断りしております</p><form><textarea></textarea><input type=email name=mail></form>",
    "https://b.example.jp/robots.txt": "", "https://b.example.jp/": '<a href="/contact/">お問い合わせ</a>', "https://b.example.jp/contact/": '<form><input type="email" name="mail"><textarea name="m"></textarea></form>' };
  const fetchFn = async (u) => (u in pages ? { ok: true, status: 200, url: u, headers: { get: () => "text/html" }, text: async () => pages[u] } : { ok: false, status: 404, headers: { get: () => "" }, text: async () => "" });
  const a = await B.probeForm("https://a.example.jp/", { fetchFn, gapMs: 0 }); assert.equal(a.status, "sales_ban");
  const b = await B.probeForm("https://b.example.jp/", { fetchFn, gapMs: 0 }); assert.equal(b.status, "found"); assert.equal(b.formUrl, "https://b.example.jp/contact/");
});

srv.close(); await pgs.stop().catch(() => {}); await db.close().catch(() => {});
console.log(`\n${pass} 通過・${fail} 失敗`); process.exit(fail ? 1 : 0);
