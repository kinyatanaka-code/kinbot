// ヒアリングのメールへの返信の読み取り（server/mchearing.js の parseHearReply・fillCalHearing）の確かめ。node dev/mchearreply_check.mjs
import assert from "node:assert/strict";
import { hearMailBody, parseHearReply, fillCalHearing, hearingCalText, hearValueOf, HEAR_ITEMS, apoCheck, fillEmptyHearing, BYMAIL_NOTE } from "../server/mchearing.js";
const C = { pains: [], who: [] };
const keys = ["when", "target", "hired", "contact", "need_pains", "source28", "line", "ats"];
const body = hearMailBody({ company: "テスト化工機株式会社", person: "中川", nanori: "株式会社ネオキャリアの福井", keys });
// 1) 引用（>）の中の「→」の後ろに書き込んだ返信
const ans = { "採用目標人数": "5名程度", "（○月ごろ・未定でも構いません）": "来年3月頃", "内定承諾人数": "２名", "お困りのこと": "母集団が集まらない\n> 説明会の参加が少ない", "LINE のご利用の有無": "使っていません", "ツール名も）": "HRMOSを使っています" };
let q = body.split("\n").map((l) => "> " + l).join("\n");
for (const [k, v] of Object.entries(ans)) q = q.replace(`${k}\n> 　→ `, `${k}\n> 　→ ${v}`);
const r1 = parseHearReply(`福井様\n\nお世話になっております。回答いたします。\n\n${q}`, keys);
assert.deepEqual(r1.h, { when: "3月", target: 5, hired: 2, need: "母集団が集まらない 説明会の参加が少ない", line: "利用していない", ats: "利用している：HRMOS" });
assert.equal(r1.raw.contact, undefined);   // 空の「→」は答えにしない
// 2) 自分の形（項目名：答え）
assert.deepEqual(parseHearReply("お世話になります。\n採用目標人数：10名\n接触人数: 40名くらい\n検討時期：未定です", keys).h, { target: 10, contact: 40, when: "未定" });
// 3) 形にできない値は h に入れない（raw には残す）
const by = new Map(HEAR_ITEMS.map((x) => [x.k, x]));
assert.equal(hearValueOf(by.get("target"), "まだ決めていません"), undefined);
assert.equal(hearValueOf(by.get("line"), "利用しておりません"), "利用していない");
assert.equal(hearValueOf(by.get("target"), "30〜40名"), 30);
// 4) 予定の本文：型の行を先方の答えで書く（入っている値も置きかえる・12/15）。FS のメモは消さない
const desc = "kinbotが自動作成した商談予定です\n\n" + hearingCalText({ target: 8 }, C, { name: "中川", mail: "a@b.jp", tel: "0312345678" }, "12/18（金）10:00〜11:00", "2026-12-15") + "\n\n【メモ】\nFSのメモ";
const out = fillCalHearing(desc, { ...r1, at: "2026-12-15", got: "12/15" }, C);
assert.match(out, /^・採用目標人数：5名程度$/m);   // 入っていた値（8名）も先方の答えで置きかえる（12/15 福井さん）
assert.match(out, /^・内定承諾人数：2名$/m);   // 先方の文（全角は NFKC でそろう）
assert.match(out, /^■検討時期\n3月$/m);
assert.match(out, /^・LINEを使っているか：利用していない$/m);
assert.match(out, /FSのメモ/);
assert.doesNotMatch(out, /■メールでの回答/);   // 型に行がある答えは末尾に回さない
// 前の作りで末尾に付けた「■メールでの回答」は、やり直すと消える（型の行に入るため）。行の無い答えだけが1つの塊に残る
assert.doesNotMatch(fillCalHearing(`${desc}\n\n■メールでの回答（12/15 受信）\n・採用目標人数：10名`, { ...r1, at: "2026-12-15", got: "12/15" }, C), /■メールでの回答/);
const once = fillCalHearing("本文", { raw: { target: "3名" }, h: { target: 3 }, got: "12/15" }, C);
assert.equal(fillCalHearing(once, { raw: { target: "3名" }, h: { target: 3 }, got: "12/15" }, C), once);
// 場所ごとの人数は足す・幅は小さいほう（12/15 木村化工機）。予定には内訳の文をそのまま出す
assert.equal(hearValueOf(by.get("target"), "本社10名、地方10名"), 20);
assert.equal(hearValueOf(by.get("hired"), "本社10名、地方3名"), 13);
assert.match(fillCalHearing(desc, { raw: { target: "本社10名、地方10名" }, h: { target: 20 }, at: "2026-12-15", got: "12/15" }, C), /・採用目標人数：本社10名、地方10名$/m);
// 同じ返信を2回書いても増えない（埋めた行は同じ値なので飛ばす。末尾の回答だけは呼ぶ側が msg_id で1回にする）
assert.equal(fillCalHearing(out, { raw: { hired: "2名" }, h: { hired: 2 }, at: "2026-12-15" }, C), out);
// 5) 1つも読めない返信は本文をそのまま付ける
assert.equal(fillCalHearing("本文だけ", { got: "12/15", body: "来週お電話ください" }), "本文だけ\n\n■メールでの回答（12/15 受信）\n来週お電話ください");
// 6) メールで聞くアポ（12/15）：必須の7項目は問わず、担当者の基本だけ見る。予定には印が出て、返信で「回答あり」に変わる
const base = { name: "中川", mail: "a@b.jp", tel: "0312345678" };
assert.ok(apoCheck(base, {}, C).block.includes("採用目標人数"));
assert.deepEqual(apoCheck(base, {}, C, { byMail: true }).block, []);
assert.deepEqual(apoCheck({ name: "中川" }, {}, C, { byMail: true }).block, ["担当者メール", "担当者電話"]);
const dm = hearingCalText({ ...base, byMail: true }, C, {}, "12/18", "2026-12-15");
assert.ok(dm.includes(BYMAIL_NOTE));
const fm = fillCalHearing(dm, { raw: { target: "本社10名、地方10名", hired: "本社10名、地方3名", contact: "全社で57名" }, h: { target: 20, hired: 13, contact: 57 }, at: "2026-12-15", got: "12/15" }, C);
assert.match(fm, /^※ ヒアリングはメールで回答あり（12\/15 受信）$/m);
assert.ok(fm.includes("・採用目標人数：本社10名、地方10名\n・内定承諾人数：本社10名、地方3名\n・接触人数：全社で57名\n"));
// ヒアリング欄：答えで置きかえ、印を外す
assert.deepEqual(fillEmptyHearing({ target: 8, byMail: true }, { target: 20 }), { h: { target: 20 }, put: ["target"] });
console.log("OK mchearreply_check");

// 重さ：10分ごとに読むのは14日分のヒアリングメールへの返信。多めに200通・本文は Gmail の上限の8000字・予定は7000字で測る
import { perf } from "./mcperf.mjs";
const big = (`${q}\n`).repeat(10).slice(0, 8000);
const bigDesc = (desc + "\n" + "FSの書き足し\n".repeat(400)).slice(0, 7000);
// 本番の applyOne も1通ごとに DB・Gmail を待つので、ここも1通ごとに手放す
await perf("ヒアリングの返信200通を読んで予定に書く", async () => { for (let i = 0; i < 200; i++) { const r = parseHearReply(big, keys); fillCalHearing(bigDesc, { ...r, at: "2026-12-15", got: "12/15" }, C); await new Promise((ok) => setImmediate(ok)); } }, { ms: 1000, block: 50 });
