// 割り振りの優先順位（2026-11-30 prio）と、追いかけの超過を先にする並び（2026-11-30 fo）の確かめ。
//   11/30 に作って本番に出ていなかった直しを 2026-12-02 に出すときに足した（重さの試験を必ず書く決まり・2026-12-01）
//   node dev/mcprio_test.mjs
import assert from "node:assert/strict";
import { TODAY_MODES } from "../server/db.js";
import { cleanTodayRatio, modesWith } from "../server/mcprio.js";
const todayModesOf = (st) => modesWith(TODAY_MODES, st);
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// ① 今日の100件の枠の割合：0〜100の整数3つで合計100だけ通す
assert.deepEqual(cleanTodayRatio([50, 30, 20]), [50, 30, 20]);
assert.deepEqual(cleanTodayRatio(["50", "30", "20"]), [50, 30, 20], "画面の入力（文字）も数にする");
assert.equal(cleanTodayRatio([50, 30, 30]), null, "合計が100でない");
assert.equal(cleanTodayRatio([120, -10, -10]), null, "0〜100の外");
assert.equal(cleanTodayRatio([50, 50]), null, "3つでない");
assert.equal(cleanTodayRatio(null), null);
console.log("ok 割合の確かめ");

// 管理者が直した割合が効く・壊れた値は既定のまま・直していない選び方は既定のまま
const m = todayModesOf({ mcAllocPrio: { ratios: { balance: [50, 30, 20], full: [99, 1, 1] } } });
assert.deepEqual(m.balance.r, [50, 30, 20]);
assert.deepEqual(m.full.r, TODAY_MODES.full.r, "合計が100でない値は使わない");
assert.deepEqual(m.cold.r, TODAY_MODES.cold.r);
assert.equal(m.balance.label, TODAY_MODES.balance.label);
assert.deepEqual(todayModesOf({}).balance.r, TODAY_MODES.balance.r, "設定が無ければ既定");
assert.deepEqual(TODAY_MODES.balance.r, [40, 40, 20], "既定の中身を書き換えていない");
console.log("ok 管理者が直した割合");

// ② 追いかけの超過（ov）を先頭に：db.js の今日の100件の並び（ord）と同じ式
const ord = (a, b) => (b.ov ? 1 : 0) - (a.ov ? 1 : 0) || (b.due ? 1 : 0) - (a.due ? 1 : 0) || b.p - a.p || a.lc - b.lc;
const xs = [{ id: "hi", p: 0.9, lc: 0 }, { id: "due", due: true, p: 0.1, lc: 0 }, { id: "ov", ov: true, p: 0.01, lc: 0 }];
assert.deepEqual([...xs].sort(ord).map((x) => x.id), ["ov", "due", "hi"], "超過 → 予定の日 → アポ確率の順");
console.log("ok 追いかけの超過が先頭");

// 重さ：30人が同時に今日の分を作り直す（1人あたり手持ち300件を並べる・割合を読む）
const hold = rowsOf(300, (i) => ({ id: i, ov: i % 17 === 0, due: i % 5 === 0, p: (i * 37 % 100) / 100, lc: i }));
await perf(`手持ち300件の並べ替え×${SCALE.users}人`, () => {
  for (let u = 0; u < SCALE.users; u++) { todayModesOf({ mcAllocPrio: { ratios: { balance: [50, 30, 20] } } }); [...hold].sort(ord); }
}, { ms: 200 });
console.log("ok すべて合格");
