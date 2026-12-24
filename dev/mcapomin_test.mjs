// アポを取ったときに選ぶ「商談の長さ」の試験（2026-12-24 福井さん「アポ獲得時に商談時間を選択できるようにして」）
//   DB・Google なし。server/mccall.js の長さの決まりを切り出して動かし、使う場所が全部そこを通っているかを見る。
//   使い方：node dev/mcapomin_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { perf } from "./mcperf.mjs";
const SRC = fs.readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const UI = fs.readFileSync(new URL("../public/mccall.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const REMIND = fs.readFileSync(new URL("../server/mcaporemind.js", import.meta.url), "utf8");
const from = SRC.indexOf("  const FS_APO_MIN ="), to = SRC.indexOf("\n", SRC.indexOf("  const freeAt ="));
const { apoMinIn, apoMinOf, freeAt, APO_MINS } = new Function(`${SRC.slice(from, to)}\nreturn { apoMinIn, apoMinOf, freeAt, APO_MINS };`)();

const A = { email: "a", name: "山田 太郎" }, R = { email: "r", name: "齊藤 玲耶" };
// 1 選んだ長さが先、無ければ今までどおり（ふだん60分・45分の FS は45分）
assert.equal(apoMinOf({}, A), 60); assert.equal(apoMinOf({ apo_min: null }, R), 45); assert.equal(apoMinOf({}, null), 60);
assert.equal(apoMinOf({ apo_min: 30 }, A), 30); assert.equal(apoMinOf({ apo_min: 60 }, R), 60); assert.equal(apoMinOf({ apo_min: 90 }, null), 90);
// 2 選択肢に無い値は「選んでいない」
for (const v of [null, undefined, "", 0, 7, -30, 999, "abc"]) assert.equal(apoMinIn(v), 0);
assert.equal(apoMinIn("30"), 30);
// 3 空きの判定：45分後に予定がある人は、30分・45分なら空き、60分・90分なら埋まり
const t0 = Date.parse("2026-12-25T10:00:00+09:00"), busy = new Map([A, R].map((m) => [m.email, [[t0 + 45 * 60e3, t0 + 90 * 60e3]]]));
const n = (...a) => freeAt(busy, [A, R], t0, ...a).map((m) => m.email).join("");
assert.equal(n(60), "r"); assert.equal(n(30, true), "ar"); assert.equal(n(45, true), "ar"); assert.equal(n(60, true), ""); assert.equal(n(90, true), "");
// 4 記録を見る場所は apoMinOf を通る（fsApoMin を直に使うのは、記録の無い見本メールと定義だけ）
const direct = SRC.split("\n").filter((l) => /fsApoMin\((fs|c)\)/.test(l) && !/const apoMinOf/.test(l));
assert.equal(direct.length, 1, direct.join("\n")); assert.ok(direct[0].includes("テスト株式会社"));
assert.ok(REMIND.includes("Number(g.apo_min) || fsApoMin(fs)"));
assert.ok(/SELECT g\.id[^`]*g\.apo_min[^`]*g\.sf_launch/.test(SRC), "SF の立ち上げが長さを読んでいない");
// 5 画面とサーバーの選択肢が同じ
assert.deepEqual(JSON.parse(UI.match(/const APO_MINS = (\[[^\]]+\])/)[1]), APO_MINS);
// 6 重さ：FS 20人・1人60件の予定で、2週間の枠（80枠）を30分で数える
const ms = Array.from({ length: 20 }, (_, i) => ({ email: `m${i}`, name: `人${i}` }));
const big = new Map(ms.map((m, i) => [m.email, Array.from({ length: 60 }, (_, k) => [t0 + (k * 5 + i) * 3600e3, t0 + (k * 5 + i + 1) * 3600e3])]));
await perf("2週間の空き（30分）", () => { for (let k = 0; k < 80; k++) freeAt(big, ms, t0 + k * 3600e3, 30, true); });
console.log("商談の長さ：全部 OK");
