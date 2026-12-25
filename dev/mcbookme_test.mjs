// 人ごとの日程調整 URL（server/mcbookme.js）の試験（2026-12-24 福井さん）
//   DB は PGlite、Google・Chat は偽物。外には何も送らない。
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcbookme_test.mjs
//   SERVE=8391 を付けると、試験のあとお客様の画面を手元で見られる（/mb/〈URL の最後〉）
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import express from "express";
import { perf } from "./mcperf.mjs";
import { slotsOf, optOf, bookMailText, ensureBookMe, registerMcBookMe } from "../server/mcbookme.js";

const HOUR = 3600e3, DAY = 24 * HOUR;
// ---- 1 枠の計算 ----
const now = Date.parse("2026-12-24T15:00:00+09:00"), T = (s) => Date.parse(`${s}+09:00`);
const wk = (key, wd) => wd === 0 || wd === 6 || key === "2026-12-29";
const base = { minutes: 60, from: 10, to: 18, off: wk, now };
{
  const d = slotsOf({ ...base, busy: [] });
  assert.equal(d[0].date, "2026-12-25", "明日から");
  assert.deepEqual(d[0].slots.map((s) => s.time), ["10:00", "10:30", "11:00", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00"], "お昼にかからず18時までに終わる");
  assert.ok(!d.some((x) => ["2026-12-26", "2026-12-27", "2026-12-29"].includes(x.date)), "土日・休みは出さない");
  const b = slotsOf({ ...base, busy: [[T("2026-12-25T14:00:00"), T("2026-12-25T15:00:00")]] })[0].slots.map((s) => s.time);
  assert.ok(!b.includes("13:30") && !b.includes("14:00") && !b.includes("14:30") && b.includes("13:00") && b.includes("15:00"), "予定と重なる枠だけ消える（終わりと始まりが接するのはよい）");
  assert.ok(!slotsOf({ ...base, busy: [[T("2026-12-24T00:00:00"), T("2026-12-26T00:00:00")]] }).some((x) => x.date === "2026-12-25"), "日をまたぐ予定");
  assert.equal(slotsOf({ ...base, now: T("2026-12-25T00:10:00"), busy: [] })[0].date, "2026-12-28", "日本時間の日付で数える");
}
{ const d = slotsOf({ ...base, busy: [] }); assert.equal(d[d.length - 1].date, "2027-01-22", "30日先（1/23 は土曜）まで出す"); }
assert.ok(optOf({ minutes: 7 }).error && optOf({ from: 18, to: 10 }).error && optOf({ from: 10, to: 11, minutes: 90 }).error && optOf({ from: "x" }).error);
assert.deepEqual(optOf({}), { minutes: 60, from: 10, to: 18, closed: false });

// ---- 2 API を通しで ----
const dir = process.env.MCCALL_TEST_PGLITE; if (!dir) throw new Error("MCCALL_TEST_PGLITE に PGlite のフォルダを指定してください");
const { PGlite } = await import(pathToFileURL(createRequire(path.join(path.resolve(dir), "x.js")).resolve("@electric-sql/pglite")).href);
const db = new PGlite(); const q = (s, a) => db.query(s, a);
await ensureBookMe(q); await ensureBookMe(q);   // 2回動いても壊れない
const ME = "sei@demo.local", OTHER = "eto@demo.local", ADMIN = "kanri@demo.local";
const cal = new Map([[ME, []], [OTHER, []]]); let calDown = false, evDown = false; const events = [], chats = [], mails = []; let mailDown = false; const wait = () => new Promise((r) => setTimeout(r, 80)); const google = new Set([ME, OTHER]);
const app = express(); app.use(express.json());
app.use((req, _res, next) => { req.user = req.headers["x-user"] || ""; next(); });
const isAdmin = (req) => req.user === ADMIN;
registerMcBookMe(app, {
  P: () => ({ query: q }), ensure: async () => {}, isAdmin, me: (r) => String(r.user || "").toLowerCase(),
  guard: (fn) => async (req, res) => { try { if (!req.user) return res.status(401).json({ error: "ログインしてください" }); await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } },
  listMembers: async () => [{ email: ME, name: "見本 せい", businesses: ["MOCHICA"] }, { email: OTHER, name: "見本 えと", businesses: ["MOCHICA"] }, { email: "doc@demo.local", name: "別の事業", businesses: ["DOC"] }],
  nameMap: async () => new Map([[ME, "見本 せい"]]), senderOf: async () => ({ name: "見本 せい", nanori: "株式会社ネオキャリアの見本" }), roomOf: async (e) => (e === ME ? "https://zoom.example/j/1" : ""),
  busyOf: async (_r, ms) => (calDown ? null : new Map(ms.map((m) => [m.email, cal.get(m.email)]))),
  offDays: async () => (_k, wd) => wd === 0 || wd === 6, pubBase: () => "https://kinbot.example", isMail: (v) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(v), dayText: (d) => new Date(d).toISOString(),
  googleConnected: async (e) => google.has(e), notifyPerson: async (to, text) => { chats.push({ to, text }); },
  gmailSend: async (owner, m) => { if (mailDown) throw new Error("Gmail が落ちている"); mails.push({ owner, ...m }); },
  createCalendarEvent: async (owner, ev) => { if (evDown) throw new Error("Google が落ちている"); await new Promise((r) => setTimeout(r, 20)); events.push({ owner, ...ev }); return { id: `ev${events.length}` }; },
});
app.get("/api/mccall/pub/book/:slug", (_q, r) => r.json({ old: true }));   // 今までの会社ごとの処理の代わり
app.post("/api/mccall/pub/book/:slug", (_q, r) => r.json({ old: true }));
app.get("/mb/:slug", (_q, r) => r.sendFile(fileURLToPath(new URL("../public/mcbook.html", import.meta.url))));
const srv = app.listen(Number(process.env.SERVE) || 0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
const call = async (m, p, user, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: m, headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { code: r.status, ...(await r.json()) }; };
const api = "/api/mccall/book-me";

assert.equal((await call("GET", api)).code, 401);
assert.equal((await call("GET", api, ME)).page, null);
const made = await call("POST", api, ME, {}); assert.equal(made.code, 200); assert.match(made.page.url, /^https:\/\/kinbot\.example\/mb\/[A-Za-z0-9_-]{16}$/);
assert.equal((await call("POST", api, ME, { minutes: 30 })).page.url, made.page.url, "設定を直しても URL は同じ");
await call("POST", api, ME, { minutes: 60 });
assert.equal((await call("POST", api, ME, { email: OTHER })).code, 403, "ほかの人の分は管理者だけ");
assert.equal((await call("POST", `${api}/view`, ME, { email: OTHER })).code, 403);
const oth = await call("POST", api, ADMIN, { email: OTHER }); assert.equal(oth.owner, OTHER); assert.notEqual(oth.page.url, made.page.url);
assert.equal((await call("POST", api, ADMIN, { email: "doc@demo.local" })).code, 400, "MOCHICA のメンバーだけ");
google.delete(OTHER); assert.equal((await call("POST", api, OTHER, {})).code, 400, "Google 連携が無ければ作らない"); google.add(OTHER);

const pub = (u) => `/api/mccall/pub/book/${u.split("/").pop()}`, P1 = pub(made.page.url);
assert.equal((await call("GET", "/api/mccall/pub/book/AAAAAAAAAAAAAAAA")).old, true, "会社ごとの URL は今までの処理へ");
assert.equal((await call("POST", "/api/mccall/pub/book/AAAAAAAAAAAAAAAA", "", {})).old, true);
const pg = await call("GET", P1); assert.equal(pg.personal, true); assert.ok(pg.days.length >= 5); assert.ok(!JSON.stringify(pg).includes(ME), "お客様に社内のアドレスを出さない");
const S = pg.days.flatMap((d) => d.slots.map((s) => s.at)), g = (n, at) => ({ at, company: `見本${n}株式会社`, name: "山田", email: `g${n}@demo.local`, note: "" });
for (const k of ["company", "name", "email", "at"]) assert.equal((await call("POST", P1, "", { ...g(1, S[0]), [k]: "" })).code, 400, k);
assert.equal((await call("POST", P1, "", g(1, new Date(Date.parse(S[0]) - 5 * HOUR).toISOString()))).code, 409, "営業時間の外は受けない");
assert.equal((await call("POST", P1, "", g(1, new Date(Date.parse(S[0]) + 60 * DAY).toISOString()))).code, 409, "1か月より先は受けない");
// 同時に同じ時間：1社だけ入る
const two = await Promise.all([call("POST", P1, "", g(1, S[0])), call("POST", P1, "", g(2, S[0]))]);
assert.deepEqual(two.map((r) => r.code).sort(), [200, 409]); assert.equal(events.length, 1);
await wait();
// 案内メール：予約できた1社にだけ、本人の Gmail から会議室の URL を送る
assert.equal(mails.length, 1); assert.equal(mails[0].owner, ME); assert.equal(mails[0].to, events[0].guests[0]);
assert.ok(mails[0].bodyText.split("\n").includes("https://zoom.example/j/1"), "URL は包まずそのまま1行で"); assert.match(mails[0].bodyText, /日程調整システムより、自動でお送り/); assert.match(mails[0].bodyText, /【担当】\S/); assert.ok(!/でございます/.test(mails[0].bodyText));
assert.equal(mails[0].fromOverride, `=?UTF-8?B?${Buffer.from("MOCHICA 日程調整システム").toString("base64")}?= <${ME}>`);
assert.match(chats[0].text, /案内メールを、日程調整システムの名前で/); assert.ok((await call("GET", api, ME)).guests[0].mail_at);
assert.equal((await call("POST", P1, "", { ...g(1, S[0]), company: "当選 https://evil.example" })).code, 400, "社名に URL は入れさせない");
{ const t = bookMailText({ company: "見本株式会社", name: "山田", staff: "見本 太郎", start: new Date("2027-01-13T05:00:00Z"), end: new Date("2027-01-13T06:00:00Z"), room: "https://us02web.zoom.us/j/1234567890?pwd=a.1" });
  assert.match(t.subject, /1月13日\(水\) 14:00〜15:00/); assert.match(t.bodyText, /Web会議（Zoom）\nhttps:\/\/us02web\.zoom\.us\/j\/1234567890\?pwd=a\.1\nミーティングID：123 456 7890/); if (process.env.SHOW) console.log(t.subject + "\n\n" + t.bodyText); }
assert.equal((await call("POST", P1, "", g(3, S[1]))).code, 409, "30分ずれて重なる枠も、カレンダーに出る前から断る");
assert.equal(events[0].owner, ME); assert.equal(events[0].guestsCanModify, false); assert.equal(events[0].location, "https://zoom.example/j/1"); assert.equal(events[0].guests.length, 1);
assert.equal(Date.parse(events[0].end) - Date.parse(events[0].start), HOUR); assert.equal(chats.length, 1); assert.equal(chats[0].to, ME);
assert.equal((await call("GET", api, ME)).guests.length, 1);
// 予定を作れなかったら、控えも残さず断る。もう一度押せば入る
const late = S.slice(24); evDown = true; assert.equal((await call("POST", P1, "", g(4, late[0]))).code, 500); evDown = false;
assert.equal((await call("POST", P1, "", g(4, late[0]))).code, 200);
await wait(); assert.equal(mails.length, 2, "予定を作れなかった予約ではメールも送らない");
// メールが送れなくても予約は成り立ち、本人に理由が伝わる
mailDown = true; assert.equal((await call("POST", P1, "", g(9, late[14]))).code, 200); await wait(); mailDown = false;
assert.match(chats.at(-1).text, /送れませんでした：Gmail が落ちている/); assert.match((await call("GET", api, ME)).guests[0].mail_err, /Gmail が落ちている/);
// 会議室の URL が無い人の分は、メールを送らずに知らせる
{ const P2 = pub(oth.page.url), d2 = await call("GET", P2); assert.equal((await call("POST", P2, "", g(10, d2.days[1].slots[0].at))).code, 200); await wait(); assert.equal(mails.length, 2); assert.match(chats.at(-1).text, /登録リンク/); }
// カレンダーが読めないときは、空きと決めつけない
calDown = true; assert.equal((await call("POST", P1, "", g(5, late[4]))).code, 500); calDown = false;
// 開いたあとに予定が入った時間は断る
cal.set(ME, [[Date.parse(late[4]), Date.parse(late[4]) + HOUR]]); assert.equal((await call("POST", P1, "", g(5, late[4]))).code, 409); cal.set(ME, []);
// いたずら：同じ宛先は1日3件まで・1つの URL は1日20件まで
const pid = (await q(`SELECT id FROM mc_book_me WHERE owner=$1`, [ME])).rows[0].id;
const seed = (n, mail) => q(`INSERT INTO mc_book_me_guests (page_id, at, minutes, email, event_id, created_at) SELECT $1, now() + interval '99 days', 60, $2, 'x', now() - interval '1 hour' FROM generate_series(1, $3::int)`, [pid, mail, n]);
await seed(3, "same@demo.local"); assert.equal((await call("POST", P1, "", { ...g(6, late[8]), email: "same@demo.local" })).code, 429);
await seed(20, "many@demo.local"); assert.equal((await call("POST", P1, "", g(7, late[8]))).code, 429);
await q(`DELETE FROM mc_book_me_guests WHERE email IN ('same@demo.local','many@demo.local')`);
// 受付を止める・また始める
await call("POST", api, ME, { closed: true }); assert.equal((await call("GET", P1)).code, 410); assert.equal((await call("POST", P1, "", g(8, late[8]))).code, 410);
assert.equal((await call("POST", api, ME, { closed: false })).page.url, made.page.url); assert.equal((await call("GET", P1)).code, 200);

// ---- 3 重さ：予定が1か月で700件ある人でも、枠の計算でサーバーを止めない ----
const many = Array.from({ length: 700 }, (_, i) => [now + i * HOUR, now + i * HOUR + 30 * 60e3]);
await perf("枠の計算を100人ぶん続けて", () => { for (let i = 0; i < 100; i++) slotsOf({ ...base, busy: many }); }, { ms: 200 });
console.log("OK：人ごとの日程調整 URL");
if (process.env.SERVE) console.log(`画面：http://127.0.0.1:${process.env.SERVE}/mb/${made.page.url.split("/").pop()}`);
else { srv.close(); await db.close(); process.exit(0); }
