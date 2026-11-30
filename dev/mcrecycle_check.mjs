// 第2段（2026-12-01）：リサイクルの2週間ルール・担当者不在の回しの純粋な関数の確かめ
//   node dev/mcrecycle_check.mjs
import assert from "node:assert/strict";
import { isRecycleStage, RECYCLE_STAGE_RE, slotMissCount, pinnedRetryAt, revivedRecently, reviveText, recycleHoldSql, RECYCLE } from "../server/mcrecycle.js";

let n = 0; const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

ok("89 の書き方のゆれをすべてリサイクルと見る", () => {
  for (const v of ["89", "89：リサイクル", "LS:89　リサイクル", "LS: 89 Recycle", "リサイクル", "89リサイクル"]) assert.equal(isRecycleStage(v), true, v);
  for (const v of ["", "01：新規", "890", "99：アーカイブ", "失注リサイクル", "04ジャッジ", null]) assert.equal(isRecycleStage(v), false, String(v));
});
ok("SQL の正規表現も同じ決まり（JS の RegExp で近似して確かめる）", () => {
  const re = new RegExp(RECYCLE_STAGE_RE.replace(/\\\\/g, "\\"));
  for (const v of ["89", "89：リサイクル", "LS:89　リサイクル", "リサイクル"]) assert.ok(re.test(v), v);
  for (const v of ["890", "失注リサイクル", "01：新規"]) assert.ok(!re.test(v), v);
});
const AUTO = new Set(["no_answer", "busy", "voicemail", "absent", "closed"]);
ok("聞いた「いる時間」にかけて不在が続いた回数（今回を含む）", () => {
  const heard = { outcome: "absent", reach: "gate", gate: { hours: "午前" } };
  assert.equal(slotMissCount([heard], { auto: AUTO }), 1);                                       // 聞いた次の1回目
  assert.equal(slotMissCount([{ outcome: "absent", reach: "gate", gate: null }, heard], { auto: AUTO }), 2);   // 2回目 → 外す
  assert.equal(slotMissCount([{ outcome: "absent", reach: "gate", undone: true }, heard], { auto: AUTO }), 1); // 取り消した記録は数えない
  assert.equal(slotMissCount([{ outcome: "follow", reach: "person" }, heard], { auto: AUTO }), 0);           // 担当者と話せたら数え直し
  assert.equal(slotMissCount([heard], { auto: AUTO, heardNow: true }), 0);                       // 今回聞けた
  assert.equal(slotMissCount([], { auto: AUTO }), 0);                                            // 聞いた記録が無い → 聞いた時間を使う
});
ok("相手指定の時刻にかけて不在 → 次の平日の同じ時刻", () => {
  const pin = new Date("2026-12-04T05:30:00Z");   // 金 14:30 JST
  const now = new Date("2026-12-04T05:35:00Z");
  const r = pinnedRetryAt(pin, now);
  assert.equal(r.at.toISOString(), "2026-12-07T05:30:00.000Z");   // 月 14:30 JST
  assert.match(r.why, /14:30/);
});
ok("復活の印は7日の間だけ", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  assert.equal(revivedRecently("2026-12-05T00:00:00Z", now), true);
  assert.equal(revivedRecently("2026-12-01T00:00:00Z", now), false);
  assert.equal(revivedRecently(null, now), false);
  assert.match(reviveText("14日たった", "2026-12-05T00:00:00Z"), /^リサイクルから復活（12\/5）：14日たった$/);
});
ok("寝かせる式は 14日", () => {
  assert.equal(RECYCLE.holdDays, 14);
  assert.match(recycleHoldSql("c"), /c\.recycle_at > now\(\) - interval '14 days'/);
});
console.log(`すべて通りました（${n}件）`);
