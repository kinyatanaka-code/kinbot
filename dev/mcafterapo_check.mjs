// アポのあとの流れ（server/mccall.js afterApo）が FS への知らせで落ちていた件の試験（2026-12-01 福井さん
//   「株式会社エーシーエ設計のカレンダーにヒヤリング内容が反映されていない」）
//
// 何が起きていたか：12/1 10時の変更で、予定の本文に使う hearing が「行の配列」から「長い文字列」（hearingCalText）に変わったのに、
//   FS への Chat の文では前のまま hearing.join("／") を呼んでいて落ちていた。落ちると、FS への知らせ・記録（apo_flow）の保存・
//   30分後の SF の立ち上げ（担当 FS が決まっていない扱い）が止まる。
//
// 何を確かめるか（DB・Google なし。本物のサーバーを立てずに、関数と本文を直接読む）：
//   1. 型の約束：hearingCalText は文字列、hearingLines は配列。エーシーエ設計の実際のヒアリングで、予定の本文と Chat の1行が作れる
//   2. afterApo の中で、文字列の hearing に配列の操作（join など）をしていない（同じ取り違えを戻さない）
//   3. やり直しで前の回の予定を探す findApoEv：同じ時刻・kinbot の印・会社名の予定だけを拾う／Google が無ければ探さない
//   4. 案内メールの確かめ apoMailState：送信済み → 下書き → 無し の順。宛先が無ければ探さない
//   5. 起動のときのやり直しの対象：途中で止まった（apo_flow が無い）・商談がまだ先・起動より前に取った・12/1 以降だけ
//   6. 重さ：予定の本文と Chat の文を、アポ 1,000 件ぶん作っても 50ms 以上止めない
//
// 使い方：node dev/mcafterapo_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";
import { hearingCalText, hearingLines } from "../server/mchearing.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
let ok = 0;
async function t(name, fn) { await fn(); ok++; console.log("ok", name); }

// エーシーエ設計のアポ（mc_call_logs id 886）のヒアリングそのまま
const H = { ats: "利用していない", tel: "080-3438-5544", mail: "a-saiyo@aca-sekkei.co.jp", name: "黒柳", need: "困りごと：特に困っていない",
  when: "12月", hired: 78, target: 78, contact: 50, start28: "3月" };

await t("1 型の約束：予定の本文は文字列・Chat の1行は配列から作る（エーシーエ設計のヒアリング）", () => {
  const cal = hearingCalText(H, undefined, { name: "黒柳", mail: H.mail, tel: H.tel }, "12/9（火）9:00〜10:00", "2026-12-01T06:11:34Z");
  assert.equal(typeof cal, "string");
  for (const w of ["担当者名：黒柳", "a-saiyo@aca-sekkei.co.jp", "・採用目標人数：78名", "・接触人数：50名", "・選考開始時期：3月", "利用していない"]) assert.ok(cal.includes(w), `予定の本文に「${w}」が無い`);
  const short = hearingLines(H);
  assert.ok(Array.isArray(short) && short.length >= 5, "Chat 用は配列");
  const line = `ヒアリング：${short.join("／")}`;
  assert.ok(line.includes("採用目標人数：78名"));
  assert.throws(() => cal.join("／"), TypeError, "文字列に join すると落ちる（直す前の不具合）");
});

// afterApo の本文だけを切り出す（次の関数 undoApo の手前まで）
const body = SRC.slice(SRC.indexOf("async function afterApo("), SRC.indexOf("async function undoApo("));
await t("2 afterApo で、文字列の hearing に配列の操作をしていない", () => {
  assert.ok(body.length > 1000, "afterApo が見つからない");
  assert.ok(/const hearing = hearingCalText\(/.test(body), "hearing は hearingCalText の文字列のはず");
  assert.equal(/\bhearing\.(join|map|filter|forEach|slice)\(/.test(body), false, "hearing（文字列）に配列の操作をしている");
  assert.ok(/const hearShort = hearingLines\(/.test(body) && /hearShort\.join\(/.test(body), "Chat の1行は hearingLines から作る");
});

// 関数の文を切り出し、Google の呼び出しを偽物にして動かす
function grab(name) {
  const i = SRC.indexOf(`async function ${name}(`); assert.ok(i > 0, `${name} が無い`);
  let d = 0, j = SRC.indexOf("{", i);
  for (; j < SRC.length; j++) { if (SRC[j] === "{") d++; else if (SRC[j] === "}" && --d === 0) break; }
  return SRC.slice(i, j + 1);
}
const APO_MARK = "kinbotが自動作成した商談予定です";
function load(name, env) {
  const keys = Object.keys(env);
  return new Function(...keys, `return (${grab(name)});`)(...keys.map((k) => env[k]));
}
const start = new Date("2026-12-09T00:00:00Z");
const g = { company: "株式会社エーシーエ設計" };
const EVS = {
  "fs@x": [
    { id: "other", title: "【初回】別の会社/佐藤様", start: start.toISOString(), description: `${APO_MARK}（MOCHICALL のアポ獲得から）` },
    { id: "hand", title: "【初回】株式会社エーシーエ設計/黒柳様", start: start.toISOString(), description: "手で入れた予定" },
    { id: "late", title: "【初回】株式会社エーシーエ設計/黒柳様", start: "2026-12-09T00:30:00Z", description: APO_MARK },
    { id: "mine", title: "【初回】株式会社エーシーエ設計/黒柳様", start: "2026-12-09T09:00:00+09:00", description: `<br>${APO_MARK}（MOCHICALL のアポ獲得から）`, attendees: [{ email: "FS2@X" }] },
  ],
};
await t("3 findApoEv：同じ時刻・kinbot の印・会社名の予定だけ拾う／Google が無ければ探さない", async () => {
  let calls = 0;
  const f = load("findApoEv", {
    APO_MARK,
    googleConnected: async (o) => o !== "nogoogle@x",
    listCalendarEvents: async (o) => { calls++; return EVS[o] || []; },
  });
  const e = await f("fs@x", "primary", g, start);
  assert.equal(e.id, "mine"); assert.equal(e.found, true); assert.equal(e.owner, "fs@x"); assert.equal(e.cal, "primary");
  assert.deepEqual(e.attendees, ["fs2@x"], "招待の宛先は小文字で（FS を見分けるため）");
  assert.equal(await f("is@x", "primary", g, start), null, "無ければ null（作り直す）");
  const n = calls; assert.equal(await f("nogoogle@x", "primary", g, start), null); assert.equal(calls, n, "Google が無い人のカレンダーは読まない");
  const boom = load("findApoEv", { APO_MARK, googleConnected: async () => true, listCalendarEvents: async () => { throw new Error("403"); } });
  assert.equal(await boom("fs@x", "primary", g, start), null, "読めなくても落ちない（作り直しに回る）");
});

await t("4 apoMailState：送信済み → 下書き → 無し／宛先が無ければ探さない", async () => {
  const seen = [];
  const mk = (box) => load("apoMailState", { gmailSearchThreads: async (o, q) => { seen.push(q); return q.startsWith(box) ? [{ threadId: "t" }] : []; } });
  assert.equal(await mk("in:sent")("fs@x", "a@b.jp"), "sent");
  assert.equal(await mk("in:drafts")("fs@x", "a@b.jp"), "draft");
  assert.equal(await mk("none")("fs@x", "a@b.jp"), "");
  assert.ok(seen.every((q) => q.includes("to:a@b.jp") && q.includes("newer_than:14d")));
  const before = seen.length; assert.equal(await mk("in:sent")("fs@x", ""), ""); assert.equal(seen.length, before, "宛先なしは Gmail を読まない");
  const err = load("apoMailState", { gmailSearchThreads: async () => { throw Object.assign(new Error("scope"), { needScope: true }); } });
  assert.equal(await err("fs@x", "a@b.jp"), "", "Gmail を読む許可が無くても落ちない（下書きを作りに回る）");
});

await t("5 起動のときのやり直しの対象と順番", () => {
  const fx = grab("fixStoppedApos");
  for (const w of ["apo_flow IS NULL", "NOT undone", "outcome='apo'", "apo_at > now()", "created_at < $1", "2026-12-01T01:00:00Z"]) assert.ok(fx.includes(w), `対象の条件「${w}」が無い`);
  assert.ok(/\{ fix: true \}/.test(fx), "afterApo をやり直しの形で呼ぶ");
  assert.ok(/fixErr/.test(fx), "落ちても印を残す（起動のたびに知らせが飛ばないように）");
  // SF の立ち上げの拾い直し（sf_launch IS NULL）より前にやり直す：担当 FS が先に決まっていないと立ち上げが止まる
  const boot = SRC.indexOf("await fixStoppedApos()"), pick = SRC.indexOf("sf_launch IS NULL", boot);
  assert.ok(boot > 0 && pick > boot, "やり直しは SF の立ち上げの拾い直しの前");
  assert.ok(/if \(fix && \(g\.undone \|\| g\.apo_flow\)\) return null|\(fix && \(g\.undone \|\| g\.apo_flow\)\)/.test(body), "やり直しは止まったアポだけ（2回目は何もしない）");
});

await t("6 重さ：予定の本文と Chat の文をアポ 1,000 件ぶん", async () => {
  const rows = rowsOf(1000, (i) => ({ ...H, target: i, name: `担当${i}` }));
  await perf("アポ1,000件の予定本文＋Chatの1行", () => { let n = 0; for (const h of rows) { n += hearingCalText(h, undefined, {}, "x", "2026-12-01").length + hearingLines(h).join("／").length; } return n; }, { ms: 300, block: 300 });
  // 1件ぶん（実際に止める長さ）は 50ms 未満
  await perf("アポ1件の予定本文＋Chatの1行", () => hearingCalText(H, undefined, {}, "x", "2026-12-01").length + hearingLines(H).length, { ms: 50 });
});

console.log(`\nすべて通りました（${ok}件）`);
