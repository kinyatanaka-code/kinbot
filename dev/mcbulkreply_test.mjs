// メール一斉配信の「返信の自動判定」「SF の最新アドレスと断りの印」「送る前の準備」の試験（server/mcbulkreply.js・mcbulksf.js・mcbulk.js）（2026-12-26 福井さん）
//
// 何を確かめるか（外への通信は1つもしない。Gmail・SF は偽物を渡す）：
//   A  返信の判定（部品）：返信あり／配信停止の希望／不達（届かない・一時的）／自動応答／迷うもの（確認待ち）・引用や自社の表示を本人の言葉に数えない
//   B  SF の最新アドレス（部品）：違うときは SF の更新日が新しいほう・kinbot が新しければ kinbot・まとめて問い合わせる回数・コンバート済みは取引先責任者・読めなかったとき
//   C  手元の DB：
//      C1 返信の取り込み：返信・配信停止の希望・不達・自動応答が履歴と結果に出る／配信停止は台帳に入り次から外れる／不達の宛先は次から送らない／自動応答は数えない
//      C2 読む範囲：送ったスレッドと不達の知らせ以外は、本文を取りに行かない・何も残さない
//      C3 迷うもの：確認待ちの間は次の送信から外れる／「続けてよい」で戻る／「配信停止にする」で台帳へ
//      C4 SF：違うアドレスを両方控える・既定は更新日が新しいほう・入れ替えられる（断られた先へは替えられない）・SF の断りの印で送り先から外れる・読めないと実際には送らない
//      C5 準備：PUBLIC_URL・SESSION_SECRET・Gmail のどれかが欠けると、実際には送らない（予約も断る）／ OFF のあいだは今まで通り「送ったことにする」
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcbulkreply_test.mjs
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = path.join(HERE, "..");
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer, noPg = false;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { noPg = true; }
const free = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
let PG_PORT, db, pgs;
if (!noPg) { PG_PORT = await free(); db = await PGlite.create(); pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 20 }); await pgs.start(); }
if (!noPg) process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`;
process.env.SESSION_SECRET = "test-secret"; process.env.PUBLIC_URL = "https://shobo.example.test";
for (const k of ["MC_BULK_MAIL_SEND", "MC_FORMSALES_SEND", "MC_BULK_MAIL_DAILY", "MC_BULK_MAIL_GAP_MS", "MC_BULK_REPLY_AUTO"]) delete process.env[k];
const R = await import(pathToFileURL(path.join(ROOT, "server", "mcbulkreply.js")).href);
const S = await import(pathToFileURL(path.join(ROOT, "server", "mcbulksf.js")).href);
const C = await import(pathToFileURL(path.join(ROOT, "server", "mcbulkcore.js")).href);
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.stack || e.message).split("\n").slice(0, 14).join("\n     ")}`); } };

// ====================== A. 返信の判定 ======================
const QUOTE = "\n\nOn Mon, Dec 22, 2026 at 10:00 AM 福井 <boss@neo-career.co.jp> wrote:\n> 今後このようなご案内が不要な場合は、配信停止のお手続きをお願いいたします。\n> 配信停止はこちら https://x.example/u";
await t("A1 返信あり：資料の依頼・質問は「返信あり」。引用に自社の「配信停止」の案内があっても配信停止に読まない", () => {
  const c = R.classifyReply({ from: "山田 <a@alpha.example.jp>", subject: "Re: 新卒採用のご案内", body: `ご連絡ありがとうございます。詳しい資料を送ってください。${QUOTE}` });
  assert.equal(c.kind, "reply"); assert.equal(c.hold, false);
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: "来週お電話でお話しできますか？" }).kind, "reply");
});
await t("A2 配信停止の希望：件名・本文の依頼の言葉を読む（取り消しの言葉は数えない）", () => {
  for (const body of ["配信停止をお願いします。", "今後このようなご案内は不要です。", "メルマガは結構です", "今後一切ご連絡は不要です", "unsubscribe"]) {
    const c = R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: 新卒採用のご案内", body: body + QUOTE }); assert.equal(c.kind, "optout", body); assert.ok(c.evidence);
  }
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "配信停止", body: "お願いします" }).kind, "optout", "件名だけでも");
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: "配信停止を解除してください" }).kind, "reply", "取り消しは配信停止に数えない");
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: "配信停止を解除してください" }).hold, false, "取り消しの言葉があれば迷わない");
});
await t("A3 不達：mailer-daemon の知らせ。届かない（5xx・存在しない）は hard、一時的（容量・4xx・遅延）は soft。宛先を本文から拾う", () => {
  const hard = R.classifyReply({ from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification (Failure)", body: "Your message wasn't delivered to x@gone.example.jp because the address couldn't be found.\nThe response was: 550 5.1.1 The email account that you tried to reach does not exist." });
  assert.equal(hard.kind, "bounce"); assert.equal(hard.hard, true); assert.ok(hard.addrs.includes("x@gone.example.jp"));
  const soft = R.classifyReply({ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", body: "to y@full.example.jp failed.\n452 4.2.2 The email account that you tried to reach is over quota. Mailbox full" });
  assert.equal(soft.kind, "bounce"); assert.equal(soft.hard, false);
  assert.equal(R.classifyReply({ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Delay)", body: "Delivery incomplete. z@slow.example.jp has been delayed" }).hard, false, "遅延は届かないと決めない");
  assert.equal(R.classifyReply({ from: "postmaster@x.example.jp", subject: "配信できません", body: "宛先 q@x.example.jp は存在しません" }).kind, "bounce");
  // 人からの「配信エラー」という件名の返信は不達ではない（送り主が mailer-daemon・postmaster のときだけ不達）
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: 配信エラーについて", body: "資料をください" }).kind, "reply");
});
await t("A4 自動応答：不在・自動返信は返信に数えない。ただし配信停止の言葉があれば迷うものとして人に見せる", () => {
  for (const [s, b] of [["自動応答：不在のお知らせ", "ただいま不在にしております。"], ["Automatic reply: Re: x", "I am out of office until Monday."], ["お問い合わせありがとうございます", "このメールは自動返信です。"]]) {
    const c = R.classifyReply({ from: "a@alpha.example.jp", subject: s, body: b }); assert.equal(c.kind, "auto", s); assert.equal(c.hold, false);
  }
  const c = R.classifyReply({ from: "a@alpha.example.jp", subject: "自動返信", body: "このメールは自動返信です。営業メールはお断りしております。" });
  assert.equal(c.kind, "auto"); assert.equal(c.hold, true, "自動でも「お断り」があれば確認待ち");
});
await t("A5 迷うもの：はっきりした依頼ではないが、断りに近い言葉は「返信あり」の確認待ち（次の送信から外して人に確かめてもらう）", () => {
  for (const b of ["資料は不要です。", "すでに他社を使っているので結構です", "迷惑なので送らないでください", "担当を外れました。削除してください"]) {
    const c = R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: b }); assert.ok((c.kind === "optout") || (c.kind === "reply" && c.hold), `${b} → ${c.kind}/${c.hold}`);
  }
  const c = R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: "資料は不要です。" }); assert.equal(c.kind, "reply"); assert.equal(c.hold, true);
  assert.equal(R.classifyReply({ from: "a@alpha.example.jp", subject: "Re: x", body: "" }).kind, "reply", "決めきれないものは返信あり");
});

// ====================== B. SF の最新アドレス ======================
await t("B1 アドレスの選び方：違うときは SF の更新日が新しいほう・kinbot が新しければ kinbot・日付が無ければ SF", () => {
  const kb = [{ addr: "old@alpha.example.jp", src: "data" }];
  const sf = { ok: true, email: "new@alpha.example.jp", modAt: "2026-12-20T00:00:00Z", optedOut: false };
  const a = S.pickMail({ kb, kbAt: "2026-12-01T00:00:00Z", sf }); assert.equal(a.order[0].addr, "new@alpha.example.jp"); assert.equal(a.pick, "sf"); assert.equal(a.differs, true);
  assert.deepEqual(a.order.map((o) => o.src), ["sf", "kinbot"], "もう一方も控える");
  const b = S.pickMail({ kb, kbAt: "2026-12-25T00:00:00Z", sf }); assert.equal(b.order[0].addr, "old@alpha.example.jp"); assert.equal(b.pick, "kinbot");
  assert.equal(S.pickMail({ kb, kbAt: null, sf }).pick, "sf");
  const same = S.pickMail({ kb, kbAt: null, sf: { ...sf, email: "OLD@alpha.example.jp" } }); assert.equal(same.differs, false); assert.equal(same.order.length, 1);
  assert.equal(S.pickMail({ kb: [], sf }).order[0].addr, "new@alpha.example.jp"); assert.equal(S.pickMail({ kb, sf: null }).order[0].addr, "old@alpha.example.jp");
  assert.equal(S.pickMail({ kb, sf: { ok: false, err: "x" } }).sfChecked, false);
  assert.equal(S.pickMail({ kb, sf: { ...sf, optedOut: true } }).sfOptedOut, true);
  assert.equal(S.pickMail({ kb: [{ addr: "me@neo-career.co.jp", src: "data" }], sf: null }).order.length, 0, "社内のアドレスは候補に入れない");
});
await t("B2 SF へのまとめ問い合わせ：リード150件ずつ・コンバート済みの取引先責任者を150件ずつ・同じ人は10分とっておく", async () => {
  const calls = []; let clock = 1000;
  const sfQueryAll = async (owner, soql) => {
    calls.push(soql);
    if (/FROM Lead/.test(soql)) return [...soql.matchAll(/'(00Q\w+)'/g)].map((m, i) => ({ Id: m[1], Email: `l${i}@x.example.jp`, HasOptedOutOfEmail: i === 0, IsConverted: i === 1, ConvertedContactId: i === 1 ? "003AAAAAAAAAAAA001" : null, LastModifiedDate: "2026-12-20T00:00:00Z" }));
    return [{ Id: "003AAAAAAAAAAAA001", Email: "contact@x.example.jp", HasOptedOutOfEmail: false, LastModifiedDate: "2026-12-24T00:00:00Z" }];
  };
  const sf = S.makeSfMails({ sfQueryAll, describeObject: async (o, n) => ({ fields: [{ name: "HasOptedOutOfEmail" }] }), ownerOf: async () => "owner", now: () => clock });
  const rows = Array.from({ length: 320 }, (_, i) => ({ id: i + 1, sf_lead_id: `00Q${String(i).padStart(12, "0")}` }));
  const m = await sf.lookup(rows, "u@x");
  assert.equal(calls.filter((c) => /FROM Lead/.test(c)).length, 3, "320件→3回"); assert.equal(calls.filter((c) => /FROM Contact/.test(c)).length, 3, "コンバート済みがいる塊ごと");
  assert.ok(m.calls <= 2 + 3 + 3, `呼び出し ${m.calls}`);
  assert.equal(m.get(1).optedOut, true); assert.equal(m.get(2).email, "contact@x.example.jp", "コンバート済みは取引先責任者のアドレス"); assert.equal(m.get(2).from, "取引先責任者");
  assert.ok(calls.every((c) => !/UPDATE|INSERT|DELETE/i.test(c)), "読むだけ");
  const n0 = calls.length; await sf.lookup(rows, "u@x"); assert.equal(calls.length, n0, "10分以内は問い合わせ直さない");
  clock += 11 * 60e3; await sf.lookup(rows.slice(0, 5), "u@x"); assert.ok(calls.length > n0, "10分たてば読み直す");
});
await t("B3 SF が読めないとき：その人は ok:false（断りの印を確かめられていない）・項目が見えないと optKnown:false", async () => {
  const bad = S.makeSfMails({ sfQueryAll: async () => { throw new Error("SF query 503"); }, describeObject: async () => ({ fields: [{ name: "HasOptedOutOfEmail" }] }), ownerOf: async () => "o" });
  const m = await bad.lookup([{ id: 1, sf_lead_id: "00Q000000000001AAA" }, { id: 2, sf_lead_id: "" }], "u"); assert.equal(m.get(1).ok, false); assert.equal(m.has(2), false); assert.equal(m.failed, 1);
  const noSf = S.makeSfMails({ sfQueryAll: async () => [], describeObject: async () => ({}), ownerOf: async () => "" });
  assert.equal((await noSf.lookup([{ id: 1, sf_lead_id: "00Q000000000001AAA" }], "u")).get(1).ok, false);
  const hid = S.makeSfMails({ sfQueryAll: async (o, q) => (/HasOptedOutOfEmail/.test(q) ? (() => { throw new Error("項目なし"); })() : [{ Id: "00Q000000000001AAA", Email: "a@x.example.jp", LastModifiedDate: "2026-12-01T00:00:00Z" }]), describeObject: async () => ({ fields: [{ name: "Email" }] }), ownerOf: async () => "o" });
  const h = (await hid.lookup([{ id: 1, sf_lead_id: "00Q000000000001AAA" }], "u")).get(1); assert.equal(h.ok, true); assert.equal(h.optKnown, false, "断りの印の項目が見えないことを分かるようにする");
  assert.deepEqual(await hid.status("u"), { connected: true, leadOpt: false, contactOpt: false });
});
await t("B4 送る前の準備（部品）：メールは PUBLIC_URL と SESSION_SECRET の両方が要る（片方だけでは足りない）・フォームには要らない", () => {
  assert.equal(C.sendBlockers({ kind: "mail", publicUrl: "https://x", secret: "s" }).length, 0);
  assert.deepEqual(C.sendBlockers({ kind: "mail", publicUrl: "https://x", secret: "" }).map((b) => b.key), ["secret"]);
  assert.deepEqual(C.sendBlockers({ kind: "mail", publicUrl: "", secret: "s" }).map((b) => b.key), ["publicUrl"]);
  assert.deepEqual(C.sendBlockers({ kind: "mail", publicUrl: " ", secret: " " }).map((b) => b.key), ["publicUrl", "secret"]);
  assert.equal(C.sendBlockers({ kind: "form", publicUrl: "", secret: "" }).length, 0);
});

// ====================== C. 手元の DB ======================
if (noPg) { console.error(`\nPGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。A・B だけ回りました：${pass} 通過・${fail} 失敗`); process.exit(fail ? 1 : 2); }
const pgm = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);
const B = await import(pathToFileURL(path.join(ROOT, "server", "mcbulk.js")).href);
await pgm.initDb();
const P = () => pgm.dbPool(); const q = (s, p) => P().query(s, p);
await q(`CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, name TEXT, closed BOOLEAN DEFAULT false)`);
await q(`CREATE TABLE mc_cut_saved (id SERIAL PRIMARY KEY, name TEXT, filters JSONB, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, company TEXT, person TEXT, phone TEXT, sf_lead_id TEXT, src TEXT DEFAULT 'csv', src_key TEXT, data JSONB, hearing JSONB, info JSONB, last_outcome TEXT, last_at TIMESTAMPTZ, done BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, outcome TEXT, undone BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
await q(`CREATE TABLE mc_form_sends (id SERIAL PRIMARY KEY, lead_id INT, sender TEXT, url TEXT, status TEXT, note TEXT, subject TEXT, body TEXT, sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
await B.ensureMcBulk(q); await B.ensureMcBulk(q);   // 2回呼んでも壊れない
await q(`INSERT INTO mc_call_lists (name) VALUES ('今日かけるリスト')`);
const lead = async (company, email, o = {}) => (await q(`INSERT INTO mc_call_leads (list_id, company, person, src_key, info, sf_lead_id, created_at) VALUES (1,$1,$2,$3,$4,$5,$6) RETURNING id`, [company, o.person || "", `k:${company}`, JSON.stringify({ email, ...(o.at ? { at: o.at } : {}) }), o.sf || null, o.created || "2026-11-01T00:00:00Z"])).rows[0].id;
const ID = { legalName: "株式会社テスト商事", postalCode: "160-0023", address: "東京都新宿区西新宿1-1-1 テストビル5F", contactPhone: "03-0000-0000", contactEmail: "info@test-shoji.example.jp", contactUrl: "" };
let settings = { mcBulkIdentity: ID }; let sent = []; let sfInfo = new Map(); let gm = { connected: true, scopesKnown: true, canSend: true, canRead: true }; let sfCalls = 0;
const deps = { guard: (f) => f, adminOnly: (f) => f, isAdmin: () => true, me: () => "boss@neo-career.co.jp", nameMap: async () => new Map([["boss@neo-career.co.jp", "福井"]]),
  getSettings: async () => settings, saveSettings: async (p) => { settings = { ...settings, ...p }; }, banHitIds: async () => new Map(),
  publicUrl: () => process.env.PUBLIC_URL || "", secret: () => process.env.SESSION_SECRET || "",
  sendMail: async (o, m) => { sent.push({ owner: o, ...m }); return { id: `g${sent.length}`, threadId: `th${sent.length}` }; },
  cutGroupOf: async () => null, cutsLeads: async () => [], formProfile: async () => ({ ready: true, P: {} }), formRun: async () => { throw new Error("フォームは試験では送らない"); }, timer: false,
  gmailStatus: async () => gm, gmailTtlMs: 0, sfStatus: async () => ({ connected: true, leadOpt: true, contactOpt: true }),
  sfMails: async (rows) => { sfCalls++; const m = new Map(); for (const r of rows) if (sfInfo.has(r.id)) m.set(r.id, sfInfo.get(r.id)); m.calls = 2; m.failed = [...m.values()].filter((v) => !v.ok).length; return m; } };
const mk = async (kind = "mail") => (await q(`INSERT INTO mc_bulk_campaigns (kind, name, subject, body, created_by, status, scheduled_at) VALUES ($1,'試験','{会社名}様のご案内','{会社名}\n{担当者}様\n新卒採用のご案内です。','boss@neo-career.co.jp','scheduled', now()) RETURNING *`, [kind])).rows[0];
const rowsOf = async (...k) => (await q(`SELECT c.id, c.company, c.person, c.phone, c.sf_lead_id, c.src, c.src_key, c.data, c.hearing, c.info, c.list_id, c.last_outcome, c.last_at, c.created_at FROM mc_call_leads c WHERE c.id = ANY($1) ORDER BY c.id`, [k])).rows;
const itemFor = async (c, leadId, addr, o = {}) => (await q(`INSERT INTO mc_bulk_items (campaign_id, lead_id, company, person, to_addr, status, sent_at, thread_id, dry) SELECT $1, id, company, person, $3, $4, now() - interval '1 hour', $5, false FROM mc_call_leads WHERE id=$2 RETURNING *`, [c.id, leadId, addr, o.status || "sent", o.thread === undefined ? `T-${leadId}` : o.thread])).rows[0];

// 偽の Gmail。検索は「検索語に宛先が入っているスレッド」だけを返す（本物の検索と同じ絞り込み）。本文を取りに行ったスレッドを控える
const mkGmail = (threads) => {
  const log = { searches: [], fetched: [] };
  const hay = (th) => th.messages.map((m) => `${m.from} ${m.to} ${m.body || ""}`).join(" ").toLowerCase();
  return { log,
    searchThreads: async (owner, qs) => { log.searches.push(qs); const terms = [...qs.matchAll(/(?:from:)?([\w.+-]+@[\w.-]+)/g)].map((m) => m[1].toLowerCase()).filter((x) => !/mailer-daemon|postmaster/.test(x));
      return threads.filter((th) => terms.some((a) => (qs.includes(`from:${a}`) ? th.messages.some((m) => m.from.toLowerCase().includes(a)) : hay(th).includes(a)))).filter((th) => /from:\(mailer-daemon/.test(qs) ? th.messages.some((m) => /mailer-daemon|postmaster/i.test(m.from)) : true)
        .map((th) => ({ threadId: th.threadId, messages: th.messages.map((m) => ({ id: m.id, from: m.from, to: m.to, cc: "", date: m.date, snippet: "(snippet)" })) })); },
    getThread: async (owner, id) => { log.fetched.push(id); return threads.find((th) => th.threadId === id) || null; } };
};
const msg = (id, from, to, subject, body, date) => ({ id, from, to, subject, body, date: date || new Date(Date.now() - 30 * 60e3).toUTCString() });
const BOSS = "boss@neo-career.co.jp";

const L = {};
await t("C0 準備：試験の会社・送った記録（sent）を作る。送ったときにスレッド番号を控える（sendOne が threadId を記録）", async () => {
  L.reply = await lead("返信株式会社", "reply@r.example.jp"); L.opt = await lead("停止株式会社", "stop@s.example.jp"); L.bounce = await lead("不達株式会社", "gone@b.example.jp");
  L.soft = await lead("満杯株式会社", "full@f.example.jp"); L.auto = await lead("不在株式会社", "away@a.example.jp"); L.hold = await lead("迷い株式会社", "maybe@m.example.jp"); L.quiet = await lead("静か株式会社", "quiet@q.example.jp");
  L.other = await lead("別の株式会社", "other@o.example.jp");
  const c = await mk(); L.c = c; sent = [];
  const it = await q(`INSERT INTO mc_bulk_items (campaign_id, lead_id, company, person, to_addr) SELECT $1, id, company, person, 'reply@r.example.jp' FROM mc_call_leads WHERE id=$2 RETURNING *`, [c.id, L.reply]);
  await B.sendOne(c, it.rows[0], deps, { MC_BULK_MAIL_SEND: "1" });
  const r = (await q(`SELECT status, thread_id, gmail_id FROM mc_bulk_items WHERE id=$1`, [it.rows[0].id])).rows[0];
  assert.equal(r.status, "sent"); assert.equal(r.thread_id, "th1"); assert.equal(r.gmail_id, "g1");
  await q(`DELETE FROM mc_bulk_items`); sent = [];
});

await t("C1 返信の取り込み：返信・配信停止の希望・不達・自動応答・迷うものが、配信の結果と会社の履歴に出る", async () => {
  const c = await mk(); L.c1 = c; L.it = {};
  for (const k of ["reply", "opt", "bounce", "soft", "auto", "hold", "quiet"]) L.it[k] = await itemFor(c, L[k], { reply: "reply@r.example.jp", opt: "stop@s.example.jp", bounce: "gone@b.example.jp", soft: "full@f.example.jp", auto: "away@a.example.jp", hold: "maybe@m.example.jp", quiet: "quiet@q.example.jp" }[k]);
  const T = (id, key, from, subject, body) => ({ threadId: `T-${L[key]}`, messages: [msg(`out-${id}`, BOSS, from, "新卒採用のご案内", "本文"), msg(id, from, BOSS, subject, body)] });
  const threads = [
    T("m1", "reply", "reply@r.example.jp", "Re: 新卒採用のご案内", "資料を送ってください。" + QUOTE),
    T("m2", "opt", "stop@s.example.jp", "Re: 新卒採用のご案内", "配信停止をお願いします。" + QUOTE),
    T("m4", "auto", "away@a.example.jp", "自動応答：不在のお知らせ", "ただいま不在にしております。"),
    T("m5", "hold", "maybe@m.example.jp", "Re: 新卒採用のご案内", "資料は不要です。" + QUOTE),
    { threadId: "B-1", messages: [msg("b1", "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", BOSS, "Delivery Status Notification (Failure)", "Your message wasn't delivered to gone@b.example.jp because the address couldn't be found.\n550 5.1.1 The email account does not exist.")] },
    { threadId: "B-2", messages: [msg("b2", "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", BOSS, "Delivery Status Notification (Failure)", "to full@f.example.jp failed.\n452 4.2.2 over quota. Mailbox full")] },
  ];
  const g = mkGmail(threads);
  const r = await R.scanBulkReplies({ P: P(), searchThreads: g.searchThreads, getThread: g.getThread, optOut: B.optOutAddr }, { campaignId: c.id });
  assert.deepEqual(r.errs, [], JSON.stringify(r)); assert.equal(r.found.reply, 2, "返信あり（資料・迷うもの）"); assert.equal(r.found.optout, 1); assert.equal(r.found.bounce, 2); assert.equal(r.found.auto, 1); assert.equal(r.found.hold, 1);
  const by = Object.fromEntries((await q(`SELECT lead_id, reply FROM mc_bulk_items WHERE campaign_id=$1`, [c.id])).rows.map((x) => [x.lead_id, x.reply]));
  assert.equal(by[L.reply], "reply"); assert.equal(by[L.opt], "optout"); assert.equal(by[L.bounce], "bounce"); assert.equal(by[L.hold], "reply");
  assert.equal(by[L.auto], null, "自動応答は返信に数えない"); assert.equal(by[L.quiet], null);
  // 2回目は何も増えない（同じメールを2回読まない）
  const r2 = await R.scanBulkReplies({ P: P(), searchThreads: g.searchThreads, getThread: g.getThread, optOut: B.optOutAddr }, { campaignId: c.id });
  assert.deepEqual(r2.found, { reply: 0, optout: 0, bounce: 0, auto: 0, hold: 0 }); assert.equal(+(await q(`SELECT count(*) AS n FROM mc_bulk_replies`)).rows[0].n, 6);
  // 履歴（架電画面の時系列）に出る。自動応答は出さない
  const tl = await B.bulkTimeline(L.opt, new Map()); assert.ok(tl.some((x) => x.title === "メール一斉配信への返信" && /配信停止の希望/.test(x.text)), JSON.stringify(tl));
  assert.ok((await B.bulkTimeline(L.bounce, new Map())).some((x) => /届かなかった（不達）/.test(x.text)));
  assert.ok(!(await B.bulkTimeline(L.auto, new Map())).some((x) => x.title === "メール一斉配信への返信"), "自動応答は履歴に出さない");
  // 配信の結果の集計（画面が読む詳細）
  const app = (await import(pathToFileURL(path.join(ROOT, "node_modules", "express", "index.js")).href)).default(); L.express = app;
});

await t("C1b 配信停止の希望は台帳に入り次から外れる・不達（届かない）の宛先は次から送らない・一時的な不達は止めない・自動応答は数えない", async () => {
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr='stop@s.example.jp'`)).rows[0].n, 1);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_bounce WHERE addr='gone@b.example.jp'`)).rows[0].n, 1);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_bounce WHERE addr='full@f.example.jp'`)).rows[0].n, 0, "一時的な不達は台帳に入れない");
  const ev = await B.evaluate("mail", await rowsOf(L.reply, L.opt, L.bounce, L.soft, L.auto, L.hold, L.quiet), deps, { campaignId: 0 });
  const by = Object.fromEntries(ev.map((e) => [e.lead.id, e.code]));
  assert.equal(by[L.opt], "optout"); assert.equal(by[L.bounce], "bounced"); assert.equal(by[L.hold], "hold", "確認待ちは次の送信から外す");
  // 送った記録（sent）があるので重ね送りの「recent」で外れる。ここで見たいのは、返信の判定が理由で外れていないこと
  for (const k of ["soft", "auto", "quiet", "reply"]) assert.ok(!["optout", "bounced", "hold"].includes(by[L[k]]), `${k} は返信の判定では外れない：${by[L[k]]}`);
  assert.match(ev.find((e) => e.lead.id === L.bounce).why, /届かなかった/);
});

await t("C2 読む範囲：送ったスレッド以外・不達でないメール・宛先の合わない不達の知らせは、本文を取りに行かず何も残さない", async () => {
  const c = await mk(); const it = await itemFor(c, L.other, "other@o.example.jp", { thread: "T-mine" });
  const before = +(await q(`SELECT count(*) AS n FROM mc_bulk_replies`)).rows[0].n;
  const threads = [
    { threadId: "T-mine", messages: [msg("o-out", BOSS, "other@o.example.jp", "案内", "x"), msg("o1", "other@o.example.jp", BOSS, "Re: 案内", "ありがとうございます。")] },
    // 同じ人からの、一斉配信とは関係ないスレッド（別のスレッド番号）
    { threadId: "T-private", messages: [msg("p-out", BOSS, "other@o.example.jp", "別件のご相談", "x"), msg("p1", "other@o.example.jp", BOSS, "Re: 別件のご相談", "契約の内容について、配信停止の件とは関係ありませんが…")] },
    // 宛先の合わない不達（別の人宛て）
    { threadId: "B-x", messages: [msg("bx", "mailer-daemon@googlemail.com", BOSS, "Delivery Status Notification (Failure)", "Your message wasn't delivered to someone@elsewhere.example.jp\n550 5.1.1 does not exist")] },
    // 送っていない人からのメール
    { threadId: "T-stranger", messages: [msg("s1", "stranger@z.example.jp", BOSS, "営業のご案内", "ぜひ弊社の…")] },
  ];
  const g = mkGmail(threads);
  const r = await R.scanBulkReplies({ P: P(), searchThreads: g.searchThreads, getThread: g.getThread, optOut: B.optOutAddr }, { campaignId: c.id });
  assert.deepEqual(g.log.fetched, ["T-mine"], `本文を取りに行ったのは送ったスレッドだけ：${JSON.stringify(g.log.fetched)}`);
  assert.equal(r.found.reply, 1); assert.equal(+(await q(`SELECT count(*) AS n FROM mc_bulk_replies`)).rows[0].n, before + 1, "ほかには何も残さない");
  assert.ok(!(await q(`SELECT excerpt FROM mc_bulk_replies`)).rows.some((x) => /別件|契約|ぜひ弊社/.test(x.excerpt)), "ほかのメールの本文は保存しない");
  assert.ok(g.log.searches.every((s) => /from:other@o\.example\.jp|other@o\.example\.jp/.test(s)), "検索は送った宛先だけで絞る");
  // スレッド番号を控えていない記録（送ったことにしただけ・古い記録）は読まない
  const c2 = await mk(); await itemFor(c2, L.quiet, "quiet@q.example.jp", { thread: null }); await itemFor(c2, L.soft, "full@f.example.jp", { thread: "T-d", status: "dry" });
  const g2 = mkGmail([]); await R.scanBulkReplies({ P: P(), searchThreads: g2.searchThreads, getThread: g2.getThread, optOut: B.optOutAddr }, { campaignId: c2.id }); assert.equal(g2.log.searches.length, 0, "探す対象が無ければ Gmail に問い合わせない");
});

await t("C2b Gmail が読めないとき：理由つきで返し、ほかの送り手の分は続ける", async () => {
  const c = await mk(); await itemFor(c, L.other, "other@o.example.jp", { thread: "T-n" });
  const r = await R.scanBulkReplies({ P: P(), searchThreads: async () => { const e = new Error("403"); e.needScope = true; throw e; }, getThread: async () => null, optOut: B.optOutAddr }, { campaignId: c.id });
  assert.equal(r.errs.length, 1); assert.match(r.errs[0].why, /許可がありません/);
});

await t("C3 迷うもの：確認待ちの間は外れ、「続けてよい」で戻り、「配信停止にする」で台帳に入る（API）", async () => {
  const express = (await import(pathToFileURL(path.join(ROOT, "node_modules", "express", "index.js")).href)).default;
  const app = express(); app.use(express.json()); B.registerMcBulk(app, { ...deps, gmailSearch: async () => [], gmailThread: async () => null });
  const srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); const base = `http://127.0.0.1:${srv.address().port}`; L.srv = srv; L.base = base;
  L.call = async (method, url, body) => { const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { j = { html: text }; } return { s: r.status, ...j }; };
  const d = await L.call("GET", `/api/mccall/bulk/campaigns/${L.c1.id}`); assert.equal(d.replyCounts.hold, 1); assert.equal(d.holds[0].addr, "maybe@m.example.jp"); assert.equal(d.replyCounts.optout, 1); assert.equal(d.replyCounts.bounce, 2); assert.equal(d.replyCounts.auto, 1);
  assert.equal((await L.call("POST", `/api/mccall/bulk/replies/${d.holds[0].id}/review`, { as: "x" })).s, 400);
  assert.equal((await L.call("POST", `/api/mccall/bulk/replies/${d.holds[0].id}/review`, { as: "ok" })).s, 200);
  const [e1] = await B.evaluate("mail", await rowsOf(L.hold), deps); assert.notEqual(e1.code, "hold", "続けてよいと決めたら戻る（送った記録があるので recent で外れるのは別の理由）");
  assert.equal((await L.call("POST", `/api/mccall/bulk/replies/${d.holds[0].id}/review`, { as: "ok" })).s, 404, "決めたものは2回決められない");
  // もう1件：配信停止にする
  const c = await mk(); const it = await itemFor(c, L.other, "other@o.example.jp", { thread: "T-o2" });
  const g = mkGmail([{ threadId: "T-o2", messages: [msg("x1", BOSS, "other@o.example.jp", "案内", "x"), msg("x2", "other@o.example.jp", BOSS, "Re: 案内", "もう結構です。")] }]);
  await R.scanBulkReplies({ P: P(), searchThreads: g.searchThreads, getThread: g.getThread, optOut: B.optOutAddr }, { campaignId: c.id });
  const d2 = await L.call("GET", `/api/mccall/bulk/campaigns/${c.id}`); assert.equal(d2.holds.length, 1);
  const [e2] = await B.evaluate("mail", await rowsOf(L.other), deps); assert.equal(e2.code, "hold");
  assert.equal((await L.call("POST", `/api/mccall/bulk/replies/${d2.holds[0].id}/review`, { as: "optout" })).s, 200);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr='other@o.example.jp'`)).rows[0].n, 1);
  const [e3] = await B.evaluate("mail", await rowsOf(L.other), deps); assert.equal(e3.code, "optout");
  // 予約のあとに確認待ちになった宛先には、送る直前の確かめで送らない
  await q(`DELETE FROM mc_bulk_replies WHERE addr='maybe@m.example.jp'`); await q(`INSERT INTO mc_bulk_replies (campaign_id, addr, msg_id, kind, hold) VALUES (1,'maybe@m.example.jp','hold-x','reply',true)`);
  sent = []; const c3 = await mk(); const it3 = await itemFor(c3, L.hold, "maybe@m.example.jp", { status: "queued", thread: null });
  await B.sendOne(c3, it3, deps, { MC_BULK_MAIL_SEND: "1" }); assert.equal(sent.length, 0); assert.equal((await q(`SELECT code FROM mc_bulk_items WHERE id=$1`, [it3.id])).rows[0].code, "hold");
});

await t("C4 SF：違うアドレスを両方控え、既定は更新日が新しいほう。入れ替えできる（断られた先へは替えられない）。SF の断りの印で外れる", async () => {
  const a = await lead("差異株式会社", "kb@diff.example.jp", { sf: "00Q000000000001AAA", created: "2026-11-01T00:00:00Z" });   // SF が新しい
  const b = await lead("手直し株式会社", "kb2@hand.example.jp", { sf: "00Q000000000002AAA", at: "2026-12-25T00:00:00Z" });   // kinbot で手で直した値のほうが新しい
  const o = await lead("断り株式会社", "kb3@opt.example.jp", { sf: "00Q000000000003AAA" });
  const f = await lead("読めない株式会社", "kb4@fail.example.jp", { sf: "00Q000000000004AAA" });
  const same = await lead("同じ株式会社", "same@same.example.jp", { sf: "00Q000000000005AAA" });
  sfInfo = new Map([[a, { ok: true, email: "sf@diff.example.jp", modAt: "2026-12-20T00:00:00Z", optedOut: false, optKnown: true }], [b, { ok: true, email: "sf2@hand.example.jp", modAt: "2026-12-10T00:00:00Z", optedOut: false, optKnown: true }],
    [o, { ok: true, email: "sf3@opt.example.jp", modAt: "2026-12-20T00:00:00Z", optedOut: true, optKnown: true }], [f, { ok: false, err: "SF 503" }], [same, { ok: true, email: "SAME@same.example.jp", modAt: "2026-12-20T00:00:00Z", optedOut: false }]]);
  const ev = await B.evaluate("mail", await rowsOf(a, b, o, f, same), deps, { campaignId: 0, user: BOSS }); const E = Object.fromEntries(ev.map((e) => [e.lead.id, e]));
  assert.equal(E[a].to, "sf@diff.example.jp"); assert.equal(E[a].pick, "sf"); assert.equal(E[a].alt, "kb@diff.example.jp"); assert.equal(E[a].altSrc, "kinbot"); assert.equal(E[a].differs, true);
  assert.equal(E[b].to, "kb2@hand.example.jp", "kinbot のほうが新しければ kinbot"); assert.equal(E[b].pick, "kinbot"); assert.equal(E[b].alt, "sf2@hand.example.jp");
  assert.equal(E[o].ok, false); assert.equal(E[o].code, "sfoptout"); assert.match(E[o].why, /SF/);
  assert.equal(E[f].ok, true); assert.equal(E[f].sfFailed, true, "読めなかったことが分かる"); assert.equal(E[same].differs, false);
  assert.equal(ev.sf.failed, 1);
  // 画面の操作：送り先に入れる（targets）→ 両方が項目に残る → 入れ替え
  const { item } = await L.call("POST", "/api/mccall/bulk/campaigns", { kind: "mail", name: "SF試験" });
  const rs = await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/targets`, { source: { type: "leads", ids: [a, b, o, f, same] } });
  assert.equal(rs.queued, 4); assert.equal(rs.sf.differs, 2); assert.equal(rs.sf.optedOut, 1); assert.equal(rs.sf.failed, 1); assert.ok(rs.sf.calls > 0);
  const d = await L.call("GET", `/api/mccall/bulk/campaigns/${item.id}`); const ia = d.items.find((x) => x.lead_id === a);
  assert.equal(ia.to_addr, "sf@diff.example.jp"); assert.equal(ia.alt_addr, "kb@diff.example.jp"); assert.equal(ia.alt_src, "kinbot"); assert.equal(ia.pick_src, "sf"); assert.ok(ia.sf_at);
  const sw = await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/items/${ia.id}/swap`, {}); assert.equal(sw.s, 200); assert.equal(sw.to, "kb@diff.example.jp");
  const ia2 = (await L.call("GET", `/api/mccall/bulk/campaigns/${item.id}`)).items.find((x) => x.lead_id === a); assert.deepEqual([ia2.to_addr, ia2.alt_addr, ia2.pick_src, ia2.alt_src], ["kb@diff.example.jp", "sf@diff.example.jp", "kinbot", "sf"]);
  await q(`INSERT INTO mc_mail_bounce (addr, reason) VALUES ('sf@diff.example.jp','test')`);
  assert.equal((await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/items/${ia.id}/swap`, {})).s, 409, "届かなかったアドレスへは替えられない");
  assert.equal((await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/items/999999/swap`, {})).s, 404);
  // 実際に送るとき：SF を読めなかった宛先は待つ（断りの印を確かめられないまま送らない）／「送ったことにする」のときは止めない
  sent = []; const cf = await mk(); const itf = await itemFor(cf, f, "kb4@fail.example.jp", { status: "queued", thread: null });
  const rf = await B.sendOne(cf, itf, deps, { MC_BULK_MAIL_SEND: "1" }); assert.equal(rf.wait, true); assert.equal(sent.length, 0); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [itf.id])).rows[0].status, "queued");
  await B.sendOne(cf, itf, deps, {}); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [itf.id])).rows[0].status, "dry", "OFF のあいだは今まで通り");
  // SF の断りの印は、予約のあとに付いても送る直前に止まる
  sfInfo.set(same, { ok: true, email: "same@same.example.jp", modAt: "2026-12-20T00:00:00Z", optedOut: true }); sent = [];
  const cs = await mk(); const its = await itemFor(cs, same, "same@same.example.jp", { status: "queued", thread: null }); await B.sendOne(cs, its, deps, { MC_BULK_MAIL_SEND: "1" });
  assert.equal(sent.length, 0); assert.equal((await q(`SELECT code FROM mc_bulk_items WHERE id=$1`, [its.id])).rows[0].code, "sfoptout");
  // SF は読むだけ：この試験の偽 SF には書き込みの入口が無い。kinbot の台帳（配信停止）にも入れていない
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr LIKE '%same.example.jp' OR addr LIKE '%opt.example.jp'`)).rows[0].n, 0);
});

await t("C5 準備：SESSION_SECRET が空なら実際には送らない（PUBLIC_URL があっても）。予約も断り、理由と直し方が準備の欄に出る。OFF のあいだは今まで通り", async () => {
  const keep = process.env.SESSION_SECRET; const ok = await lead("準備株式会社", "ready@ready.example.jp"); sent = [];
  process.env.SESSION_SECRET = "";
  try {
    const c = await mk(); const it = await itemFor(c, ok, "ready@ready.example.jp", { status: "queued", thread: null });
    const r = await B.sendOne(c, it, deps, { MC_BULK_MAIL_SEND: "1" });
    assert.equal(r.stop, true); assert.match(r.why, /SESSION_SECRET/); assert.equal(sent.length, 0); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0].status, "queued");
    // OFF のあいだは例外にならず、「送ったことにする」記録だけ（前は署名を作ろうとして例外になりえた）
    await B.sendOne(c, it, deps, {}); assert.equal((await q(`SELECT status FROM mc_bulk_items WHERE id=$1`, [it.id])).rows[0].status, "dry");
    // runDue：実際に送る配信は始めず、理由を画面に出す
    await q(`UPDATE mc_bulk_campaigns SET status='done'`);
    const c2 = await mk(); await itemFor(c2, ok, "ready@ready.example.jp", { status: "queued", thread: null }); await q(`UPDATE mc_bulk_items SET sent_at=NULL WHERE campaign_id=$1`, [c2.id]);
    await B.runDue(deps, { env: { MC_BULK_MAIL_SEND: "1" }, sleepFn: async () => {} }); assert.equal(sent.length, 0);
    const cc = (await q(`SELECT status, note FROM mc_bulk_campaigns WHERE id=$1`, [c2.id])).rows[0]; assert.equal(cc.status, "scheduled"); assert.match(cc.note, /SESSION_SECRET/);
    // 予約（API）：フラグ ON で鍵が空なら断る
    const prev = process.env.MC_BULK_MAIL_SEND; process.env.MC_BULK_MAIL_SEND = "1";
    try {
      const { item } = await L.call("POST", "/api/mccall/bulk/campaigns", { kind: "mail", name: "準備試験" }); await q(`INSERT INTO mc_bulk_items (campaign_id, lead_id, company, to_addr, status) VALUES ($1,$2,'準備株式会社','ready@ready.example.jp','queued')`, [item.id, ok]);
      const sc = await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/schedule`, { now: true }); assert.equal(sc.s, 400); assert.match(sc.error, /SESSION_SECRET/);
      const tt = await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/test`, { to: "me@neo-career.co.jp" }); assert.equal(tt.s, 400);
      // 準備の欄：足りないものと直し方（値は出さない）
      const rd = await L.call("GET", `/api/mccall/bulk/campaigns/${item.id}/ready`); assert.equal(rd.blocking, true);
      const sec = rd.items.find((x) => x.key === "secret"); assert.equal(sec.ok, false); assert.match(sec.fix, /SESSION_SECRET/);
      assert.ok(!JSON.stringify(rd).includes(keep) && !JSON.stringify(rd).includes("shobo.example.test"), "値は画面に出さない");
      process.env.SESSION_SECRET = keep;
      assert.equal((await L.call("POST", `/api/mccall/bulk/campaigns/${item.id}/schedule`, { now: true })).s, 200, "そろえば予約できる");
    } finally { if (prev === undefined) delete process.env.MC_BULK_MAIL_SEND; else process.env.MC_BULK_MAIL_SEND = prev; }
  } finally { process.env.SESSION_SECRET = keep; }
});

await t("C5b 準備：PUBLIC_URL が空・Gmail 未連携・送る許可なし・読む許可なし・SF の項目が見えない、が1つずつ画面の欄に出る。送る人の Gmail が未連携なら実際には送らない", async () => {
  const c = await mk(); const get = async () => (await B.readinessOf(c, deps, [])).items; const bad = async () => (await get()).filter((x) => !x.ok).map((x) => x.key);
  assert.deepEqual(await bad(), [], "全部そろっている");
  const pu = process.env.PUBLIC_URL; process.env.PUBLIC_URL = ""; assert.deepEqual(await bad(), ["publicUrl"]); process.env.PUBLIC_URL = "http://shobo.example.test"; assert.deepEqual(await bad(), ["publicUrlHttps"]); process.env.PUBLIC_URL = pu;
  gm = { connected: false }; assert.deepEqual(await bad(), ["gmail"]); assert.equal((await B.blockersFor(c, deps))[0].key, "gmail");
  gm = { connected: true, scopesKnown: true, canSend: false, canRead: true }; assert.deepEqual(await bad(), ["gmailSend"]);
  gm = { connected: true, scopesKnown: true, canSend: true, canRead: false }; const rd = await get(); assert.deepEqual(rd.filter((x) => !x.ok).map((x) => [x.key, x.level]), [["gmailRead", "warn"]], "読む許可が無くても送ることはできる（返信の自動判定だけ止まる）");
  assert.equal((await B.blockersFor(c, deps)).length, 0);
  gm = { connected: true, scopesKnown: true, canSend: true, canRead: true };
  const sv = deps.sfStatus; deps.sfStatus = async () => ({ connected: true, leadOpt: false, contactOpt: true }); assert.deepEqual(await bad(), ["sfOpt"]); deps.sfStatus = sv;
  gm = { connected: false };
  await q(`UPDATE mc_bulk_campaigns SET status='done'`);
  const ok = await lead("準備2株式会社", "r2@ready.example.jp"); sent = []; const c3 = await mk(); const it = await itemFor(c3, ok, "r2@ready.example.jp", { status: "queued", thread: null });
  await B.runDue(deps, { env: { MC_BULK_MAIL_SEND: "1" }, sleepFn: async () => {} }); assert.equal(sent.length, 0, "Gmail が未連携なら送らない");
  gm = { connected: true, scopesKnown: true, canSend: true, canRead: true }; assert.ok(it);
});

await t("C6 返信の自動判定のスイッチ：既定オフ（環境変数も設定も無ければ回さない）・手で押す道は常にある", async () => {
  assert.equal(await B.replyAutoOn(deps), false); settings = { ...settings, mcBulkReplyAuto: true }; assert.equal(await B.replyAutoOn(deps), true); settings = { ...settings, mcBulkReplyAuto: false };
  process.env.MC_BULK_REPLY_AUTO = "1"; assert.equal(await B.replyAutoOn(deps), true); process.env.MC_BULK_REPLY_AUTO = "0"; assert.equal(await B.replyAutoOn(deps), false); delete process.env.MC_BULK_REPLY_AUTO;
  const st = await L.call("GET", "/api/mccall/bulk/state?kind=mail"); assert.equal(st.replyAuto, false); assert.equal(st.secretReady, true);
});

await t("C7 独立レビューの指摘：別のアドレスの返信でも送った宛先を止める／不達は完全に同じアドレスだけ／SF を読めない1件で配信が詰まらない", async () => {
  const x = await lead("同僚株式会社", "boss2@dou.example.jp"); const y = await lead("部分株式会社", "a@part.example.jp"); const z = await lead("部分2株式会社", "aa@part.example.jp");
  const c = await mk(); await itemFor(c, x, "boss2@dou.example.jp", { thread: "T-dou" }); const iy = await itemFor(c, y, "a@part.example.jp", { thread: "T-y" }); await itemFor(c, z, "aa@part.example.jp", { thread: "T-z" });
  const g = mkGmail([{ threadId: "T-dou", messages: [msg("d0", BOSS, "boss2@dou.example.jp", "案内", "x"), msg("d1", "colleague@dou.example.jp", BOSS, "Re: 案内", "配信停止をお願いします。")] },
    { threadId: "B-p", messages: [msg("bp", "mailer-daemon@googlemail.com", BOSS, "Delivery Status Notification (Failure)", "Your message wasn't delivered to aa@part.example.jp\n550 5.1.1 does not exist")] }]);
  // 同僚の返信は matchThreads が宛先の To で結びつける（from の検索語に同僚を足す）
  const st = g.searchThreads; g.searchThreads = async (o, qs) => (/from:\(mailer-daemon/.test(qs) ? st(o, qs) : [{ threadId: "T-dou", messages: [{ id: "d0", from: BOSS, to: "boss2@dou.example.jp", cc: "", date: new Date(Date.now() - 3600e3).toUTCString() }, { id: "d1", from: "colleague@dou.example.jp", to: BOSS, cc: "boss2@dou.example.jp", date: new Date().toUTCString() }] }]);
  await R.scanBulkReplies({ P: P(), searchThreads: g.searchThreads, getThread: g.getThread, optOut: B.optOutAddr }, { campaignId: c.id });
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_optout WHERE addr='boss2@dou.example.jp'`)).rows[0].n, 1, "送った宛先を止める");
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_bounce WHERE addr='aa@part.example.jp'`)).rows[0].n, 1);
  assert.equal(+(await q(`SELECT count(*) AS n FROM mc_mail_bounce WHERE addr='a@part.example.jp'`)).rows[0].n, 0, "部分一致で別人を不達にしない");
  // SF を読めない1件：3回目で外し、配信は進む
  sfInfo = new Map([[y, { ok: false, err: "x" }]]); await q(`UPDATE mc_call_leads SET sf_lead_id='00Q000000000099AAA' WHERE id=$1`, [y]);
  await q(`UPDATE mc_bulk_items SET status='queued', thread_id=NULL WHERE id=$1`, [iy.id]);
  const rs = []; for (let i = 0; i < 3; i++) rs.push(await B.sendOne(c, iy, deps, { MC_BULK_MAIL_SEND: "1" }));
  assert.deepEqual(rs.map((r) => !!r.wait), [true, true, false]); assert.equal((await q(`SELECT code FROM mc_bulk_items WHERE id=$1`, [iy.id])).rows[0].code, "sfunread");
});

L.srv && L.srv.close(); await pgs.stop().catch(() => {}); await db.close().catch(() => {});
console.log(`\n${pass} 通過・${fail} 失敗`); process.exit(fail ? 1 : 0);
