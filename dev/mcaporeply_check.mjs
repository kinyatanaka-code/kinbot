// アポの案内メールへの返信（2026-12-03 福井さん）の確かめ。server/mcaporeply.js の中身を読む関数と、重さ。
//   ・引用（前のメール）を外す　・本文から新しい日時の候補を拾う（今のアポと同じ日時・過ぎた日は外す）
//   ・日程変更／リスケ／自動返信／そのほか を見分ける　・Gmail のスレッドとアポを結びつける（社内・自動の送り元は外す）
//   ・画面に定期処理を足していない　・現場の量（返信500通・アポ500件）で重くない
//   node dev/mcaporeply_check.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { replyBody, findDates, classifyReply, matchThreads, addrOf } from "../server/mcaporeply.js";
import { perf, rowsOf, scanTimers } from "./mcperf.mjs";

const J = (s) => new Date(`${s}+09:00`).getTime();   // 日本時間
const at = (ms) => new Date(ms).toISOString();
const base = J("2026-12-03T10:15:00"), apoAt = at(J("2026-12-09T09:00:00"));

// ---- 引用を外す ----
assert.equal(replyBody("日程を変えたいです。\n\n2026年12月3日(水) 9:00 足立 <adachi@neo-career.co.jp>:\n> お世話になっております。"), "日程を変えたいです。");
assert.equal(replyBody("承知しました。\n\n2026年12月3日(水) 9:00 足立 太郎 <\nadachi@neo-career.co.jp>:\n> 本文"), "承知しました。");
assert.equal(replyBody("Thanks\nOn Wed, Dec 3, 2026 at 9:00 AM Adachi <a@b.com> wrote:\n> hi"), "Thanks");
assert.equal(replyBody("よろしくお願いします。\n\n差出人: 足立\n送信日時: 2026年12月3日\n件名: 【ご案内】"), "よろしくお願いします。");
assert.equal(replyBody("了解です -----Original Message----- From: a"), "了解です");
assert.equal(replyBody("了解です 2026年12月3日(水) 9:00 足立 <a@neo-career.co.jp>: > 前の本文"), "了解です");
assert.ok(replyBody("あ".repeat(5000)).length <= 3000, "長い本文は3000字まで");
console.log("ok 引用を外す");

// ---- 日時の候補 ----
const d1 = findDates("12月10日（水）14時からに変更いただけますか", { base, apoAt });
assert.deepEqual(d1.map((x) => [x.at, x.hasTime]), [[at(J("2026-12-10T14:00:00")), true]]);
const d2 = findDates("12/11 15:30〜16:30 か、12/12(金) 午前10時はいかがでしょうか", { base, apoAt });
assert.deepEqual(d2.map((x) => x.at), [at(J("2026-12-11T15:30:00")), at(J("2026-12-12T10:00:00"))]);
assert.equal(findDates("１２月１５日　３時半", { base, apoAt })[0].at, at(J("2026-12-15T15:30:00")), "全角・3時は15時・半");
assert.equal(findDates("16日(火)の10:00で", { base, apoAt })[0].at, at(J("2026-12-16T10:00:00")), "日だけ（曜日つき）は今月");
assert.equal(findDates("2日(金)の10:00で", { base, apoAt })[0].at, at(J("2027-01-02T10:00:00")), "今日より前の日は来月");
assert.equal(findDates("1月8日 11時で", { base, apoAt })[0].at, at(J("2027-01-08T11:00:00")), "12月に書いた1月は来年");
assert.deepEqual(findDates("12月9日 9:00のお打ち合わせですが", { base, apoAt }), [], "今のアポと同じ日時は外す");
assert.deepEqual(findDates("12月9日のお打ち合わせですが", { base, apoAt }), [], "今のアポと同じ日（時刻なし）は外す");
assert.deepEqual(findDates("11月20日にお送りした資料", { base, apoAt }), [], "過ぎた日は外す");
assert.deepEqual(findDates("2月30日 10時", { base, apoAt }), [], "ない日は外す");
const d3 = findDates("12月18日でお願いします", { base, apoAt });
assert.equal(d3[0].hasTime, false); assert.equal(d3[0].at, at(J("2026-12-18T09:00:00")), "時刻なしは今のアポの時刻");
assert.ok(!findDates("03-6756-0421 までお電話ください", { base, apoAt }).length, "電話番号を日付にしない");
console.log("ok 日時の候補");

// ---- 見分け ----
const k = (text, subject = "Re: 【ご案内】お打ち合わせ日程について") => classifyReply({ subject, text, at: base, apoAt });
assert.equal(k("急な予定が入り、12月10日（水）14時に変更いただけないでしょうか").kind, "change");
assert.equal(k("急な予定が入り、12月10日（水）14時に変更いただけないでしょうか").cands.length, 1);
assert.equal(k("申し訳ございませんが、日程を変更させていただけますでしょうか。候補をいただけますと幸いです").kind, "change", "日時なしの日程変更の相談");
assert.equal(k("社内の都合により、一旦延期とさせてください。落ち着きましたら改めてご連絡いたします").kind, "resched");
assert.equal(k("今回は見送らせていただきます").kind, "resched");
assert.equal(k("12月9日 9:00 承知しました。当日はよろしくお願いいたします").kind, "other");
assert.equal(k("ご案内ありがとうございます。当日よろしくお願いします").kind, "other");
assert.equal(k("12月10日まで不在にしております。", "自動応答：Re: 【ご案内】").kind, "auto");
console.log("ok 日程変更・リスケ・自動返信・そのほかを見分ける");

// ---- スレッドとアポを結びつける ----
const owner = "intern@neo-career.co.jp";
const targets = [{ logId: 1, to: "yamada@kaisha.co.jp", sentAt: J("2026-12-02T10:00:00") }, { logId: 2, to: "sato@other.jp", sentAt: J("2026-12-02T11:00:00") }];
const msg = (id, from, date, to = "") => ({ id, from, to, cc: "", date: new Date(date).toUTCString(), snippet: `s${id}` });
const threads = [
  { threadId: "t1", messages: [msg("m1", `インターン <${owner}>`, J("2026-12-02T10:00:00"), "yamada@kaisha.co.jp"),
    msg("m2", "山田 <yamada@kaisha.co.jp>", J("2026-12-03T09:00:00")), msg("m3", "鈴木 <suzuki@kaisha.co.jp>", J("2026-12-03T09:30:00")),
    msg("m4", "FS <fs@neo-career.co.jp>", J("2026-12-03T09:40:00"))] },
  // 先方から来た新しいメール（案内のスレッドとは別）
  { threadId: "t2", messages: [msg("m5", "佐藤 <SATO@other.jp>", J("2026-12-03T08:00:00"))] },
  // 案内を送る前に来たメール・関係のない人・自動の送り元
  { threadId: "t3", messages: [msg("m6", "佐藤 <sato@other.jp>", J("2026-12-01T08:00:00"))] },
  { threadId: "t4", messages: [msg("m7", "x <x@unknown.jp>", J("2026-12-03T08:00:00"))] },
  { threadId: "t5", messages: [msg("m8", `インターン <${owner}>`, J("2026-12-02T10:00:00"), "yamada@kaisha.co.jp"), msg("m9", "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", J("2026-12-02T10:01:00"))] },
];
const hits = matchThreads(threads, targets, owner);
assert.deepEqual(hits.map((h) => [h.msgId, h.logId]), [["m2", 1], ["m3", 1], ["m5", 2]], "先方・先方の同僚の返信だけ。社内・送る前・自動の送り元は外す");
assert.equal(hits[2].from, "sato@other.jp", "アドレスは小文字");
assert.equal(addrOf("山田 <Yamada@Kaisha.co.jp>"), "yamada@kaisha.co.jp");
console.log("ok スレッドとアポを結びつける");

// ---- 画面とサーバーに定期処理を足していない（返信はアポイントのタブを開いたときだけ探す）----
const src = readFileSync(new URL("../server/mcaporeply.js", import.meta.url), "utf8");
assert.ok(!/setInterval|setTimeout/.test(src), "サーバーに自動で回る処理を足していない");
assert.ok(!/callLLM|gemini|groq|anthropic/i.test(src), "AI を呼ばない");
assert.equal(scanTimers().filter((x) => /public\/mccall\.js/.test(x.file) && /repl/i.test(x.code)).length, 0, "画面に返信のための定期処理を足していない");
console.log("ok 定期処理・AI を足していない");

// ---- 重さ：返信500通の見分け（タブを開いたときに新しい返信だけ読む。1回で止めてよいのは50ms）・アポ500件×スレッド300本の結びつけ ----
const longText = "お世話になっております。\n" + "急な予定が入り、12月10日（水）14時か12/11 15:30はいかがでしょうか。\n".repeat(40) + "\n2026年12月3日(水) 9:00 足立 <a@neo-career.co.jp>:\n" + "> 前の本文\n".repeat(200);
await perf("返信500通の引用外しと見分け", () => { for (let i = 0; i < 500; i++) classifyReply({ text: replyBody(longText), at: base, apoAt }); }, { ms: 300, block: 300 });
await perf("返信1通の引用外しと見分け", () => classifyReply({ text: replyBody(longText), at: base, apoAt }), { ms: 50, block: 50 });
const T = rowsOf(500, (i) => ({ logId: i, to: `c${i}@ex${i}.jp`, sentAt: J("2026-12-01T10:00:00") }));
const TH = rowsOf(300, (i) => ({ threadId: `t${i}`, messages: [msg(`a${i}`, owner, J("2026-12-01T10:00:00"), `c${i}@ex${i}.jp`), msg(`b${i}`, `c${i}@ex${i}.jp`, J("2026-12-02T10:00:00"))] }));
const big = await perf("アポ500件×スレッド300本の結びつけ", () => matchThreads(TH, T, owner), { ms: 50, block: 50 });
assert.equal(big.length, 300);
console.log("all ok");
