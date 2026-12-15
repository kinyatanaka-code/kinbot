// BALES からの書き込みを止めた（2026-12-15 福井さん「BALES のデータの影響で MOCHICALL のデータが上書きされないように」）の確かめ。
//   ・既定で止まっている／MC_BALES_SYNC_ON=1 のときだけ戻る
//   ・止めているあいだ applyBalesCalls は DB にさわらずに返る（BALES の架電結果で「終わり・次の時刻」を書き換えない）
//   ・受け口（/api/mochica/bales/ext/rows）と引き継ぎに止めが入っている
//   ・重さ：見張りは30人が10分ごとに最大2000行を送るので、止めの判定がその量で軽いこと
// 使い方：node dev/mcbalesoff_test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { perf, SCALE } from "./mcperf.mjs";

delete process.env.MC_BALES_SYNC_ON;
const { balesSyncOff, BALES_OFF_MSG } = await import("../server/mcbalessync.js");
assert.equal(balesSyncOff(), true, "既定で止まっていること");
process.env.MC_BALES_SYNC_ON = "1"; assert.equal(balesSyncOff(), false, "MC_BALES_SYNC_ON=1 で戻ること");
process.env.MC_BALES_SYNC_ON = "0"; assert.equal(balesSyncOff(), true, "1 以外は止めたまま");
delete process.env.MC_BALES_SYNC_ON;
assert.match(BALES_OFF_MSG, /止めています/);

// applyBalesCalls：止めているあいだは DB を読まずに { off: true } を返す（DB が無くても落ちない）
const { applyBalesCalls } = await import("../server/mccall.js");
assert.deepEqual(await applyBalesCalls(), { off: true });

// 受け口と引き継ぎに止めが入っているか（書き換えの入口を見落とさないため、文字で確かめる）
const idx = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
const at = idx.indexOf('app.post("/api/mochica/bales/ext/rows"'), stop = idx.indexOf("if (balesSyncOff())", at), feed = idx.indexOf("if (b.feed) { const feed", at);
assert.ok(at > 0 && stop > at && stop < feed, "見張り・取り込みより前で止めていること");
const mc = readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
assert.match(mc, /async function nurtureHandover\([^)]*\) \{\s*\/\/[^\n]*\n\s*if \(!dry && balesSyncOff\(\)\) return \{ skipped/, "引き継ぎを止めていること");

// 重さ：30人 × 2000行の見張りが同時に届いても、止めの判定はすぐ終わる
await perf(`見張り ${SCALE.users}人×2000行の止めの判定`, () => { let n = 0; for (let u = 0; u < SCALE.users; u++) for (let i = 0; i < 2000; i++) if (balesSyncOff()) n++; return n; }, { ms: 50 });

console.log("OK mcbalesoff_test");
process.exit(0);
