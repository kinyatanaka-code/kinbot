// 前日リマインド（2026-12-15 福井さん「前日リマインドメールを送れるようにして」）の文面と送る日の試験（DB・Google なし）
//   1. 送る日と範囲：平日は次の日の商談・金曜は土日月の商談・土日は送らない
//   2. 「明日」か日付か
//   3. 文面：案内メールの型（MOCHICA を本文に書かない・署名は同じ型・Zoom の URL と ID・担当の紹介）。返信にするときは「Re: 案内メールの件名」
//   4. 重さ：1日の商談300件ぶんの文づくりで 50ms 未満
// 使い方：node dev/mcaporemind_check.mjs
import assert from "node:assert/strict";
import { perf, rowsOf } from "./mcperf.mjs";
import { apoRemindText, apoRemindRange, apoRemindWhen, apoWhenText, bodyAboveSig } from "../server/mcapomail.js";

const J = (s) => new Date(`${s}+09:00`);   // 日本時間で書く
const iso = (d) => d.toISOString();

// 1) 送る日と範囲（2026-12-14 は月曜）
let r = apoRemindRange(J("2026-12-14T08:00:00"));
assert.equal(r.today, "2026-12-14");
assert.equal(iso(r.from), iso(J("2026-12-15T00:00:00"))); assert.equal(iso(r.to), iso(J("2026-12-16T00:00:00")), "月曜は火曜の商談");
r = apoRemindRange(J("2026-12-18T08:00:00"));   // 金曜
assert.equal(iso(r.from), iso(J("2026-12-19T00:00:00"))); assert.equal(iso(r.to), iso(J("2026-12-22T00:00:00")), "金曜は土日月の商談");
assert.equal(apoRemindRange(J("2026-12-19T08:00:00")), null, "土曜は送らない");
assert.equal(apoRemindRange(J("2026-12-20T08:00:00")), null, "日曜は送らない");
// 日本時間の朝0時台（UTC では前の日）でも、日本時間の日で決める
r = apoRemindRange(J("2026-12-15T00:30:00"));
assert.equal(r.today, "2026-12-15"); assert.equal(iso(r.from), iso(J("2026-12-16T00:00:00")));
console.log("ok 送る日：平日は次の日・金曜は土日月・土日は送らない");

// 2) 「明日」か日付か
assert.equal(apoRemindWhen(J("2026-12-15T10:00:00"), "2026-12-14"), "明日");
assert.equal(apoRemindWhen(J("2026-12-21T10:00:00"), "2026-12-18"), "12月21日(月)", "金曜に送る月曜の分は日付");
assert.equal(apoRemindWhen(J("2026-12-15T23:30:00"), "2026-12-14"), "明日", "夜遅い商談も日本時間の日で");
console.log("ok 「明日」か日付か");

// 3) 文面
const start = J("2026-12-15T10:00:00"), end = J("2026-12-15T10:45:00");
const sender = { name: "岩浪 大己", sei: "岩浪", romaji: "Hiroki Iwanami", email: "iwanami@example.jp", mobile: "080-1111-2222" };
const base = { company: "山田商事株式会社", person: "山田 太郎", sender, fsSei: "福井", when: apoWhenText(start, end), start, today: "2026-12-14", room: "https://us02web.zoom.us/j/81234567890?pwd=abc", fsMobile: "090-3333-4444" };
let t = apoRemindText(base);
assert.equal(t.subject, "【リマインド】明日のお打ち合わせについて（株式会社ネオキャリア）");
assert.ok(t.bodyText.startsWith("山田商事株式会社\n山田 太郎様\n\nいつも大変お世話になっております。\n株式会社ネオキャリアの岩浪でございます。"), t.bodyText.slice(0, 120));
assert.match(t.bodyText, /明日のお打ち合わせにつきまして、\nあらためてご案内いたします。/);
assert.match(t.bodyText, /【日時】12月15日\(火\) 10:00〜10:45\n【形式】Web会議（Zoom）\nhttps:\/\/us02web\.zoom\.us\/j\/81234567890\?pwd=abc\nミーティングID：812 3456 7890\n090-3333-4444/);
assert.match(t.bodyText, /当日は、弊社の福井が担当させていただきます。/);
assert.ok(!/MOCHICA/i.test(bodyAboveSig(t.bodyText)), "本文（署名より上）に MOCHICA を書かない");
assert.match(t.bodyText, /MOCHICA事業部\n岩浪　大己\/Hiroki　Iwanami/, "署名は案内メールと同じ型");
assert.ok(!/\n\n\n/.test(t.bodyText), "空行が2つ続かない");
assert.ok(!/\{[^}]+\}/.test(t.subject + t.bodyText), "埋め残しが無い");
// FS が自分で取ったアポは担当の紹介を出さない（段落ごと消える）
t = apoRemindText({ ...base, sameAsFs: true });
assert.ok(!/担当させていただきます/.test(t.bodyText)); assert.ok(!/\n\n\n/.test(t.bodyText));
// 案内メールへの返信にするときは「Re: 件名」（もう Re: が付いていれば重ねない）
t = apoRemindText({ ...base, replyTo: "【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）" });
assert.equal(t.subject, "Re: 【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）");
assert.equal(apoRemindText({ ...base, replyTo: "RE: 【ご案内】お打ち合わせ日程について" }).subject, "RE: 【ご案内】お打ち合わせ日程について");
// 金曜に月曜の分
t = apoRemindText({ ...base, start: J("2026-12-21T10:00:00"), today: "2026-12-18" });
assert.equal(t.subject, "【リマインド】12月21日(月)のお打ち合わせについて（株式会社ネオキャリア）");
// 担当者名が無いときは「ご担当者様」
assert.match(apoRemindText({ ...base, person: "" }).bodyText, /^山田商事株式会社\nご担当者様/);
console.log("ok 文面：案内メールの型・返信の件名・金曜の月曜分・担当者名なし");

// 4) 重さ：1日の商談300件ぶん
const rows = rowsOf(300, (i) => ({ ...base, company: `会社${i}`, start: new Date(start.getTime() + i * 60e3) }));
await perf("前日リマインドの文づくり 300件", () => { for (const x of rows) apoRemindText(x); }, { ms: 50 });
console.log("ALL OK");
