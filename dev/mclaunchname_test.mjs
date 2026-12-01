// SF の立ち上げで、ヒアリングの採用担当者と SF の名前が違うときに直すかの確かめ（2026-12-01 福井さん
//   「ヒヤリングで株式会社エーシーエ設計/黒柳様の様に SF の情報との相違があった場合は採用担当者名を変更して立ち上げて」）
//   node dev/mclaunchname_test.mjs
import assert from "node:assert/strict";
import { leadNameUpd, splitName } from "../server/mcsffill.js";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";

const up = (cur, name) => leadNameUpd(cur, splitName(name));
const cases = [
  // [SF の姓, SF の名, ヒアリングの名前, 直す値（null＝直さない）, 何を確かめるか]
  ["久保", "", "黒柳", { LastName: "黒柳", FirstName: "" }, "エーシーエ設計：SF は久保・ヒアリングは黒柳 → 黒柳に直す"],
  ["久保", "花子", "黒柳", { LastName: "黒柳", FirstName: "" }, "別の人なら SF の下の名前も消す（前の人の名前を残さない）"],
  ["黒柳", "", "黒柳", null, "同じなら直さない"],
  ["黒柳", "", "黒柳様", null, "「様」は外して比べる"],
  ["黒柳", "花子", "黒柳", null, "姓だけ聞けて姓が同じなら、SF の下の名前を残す"],
  ["黒柳 花子", "", "黒柳", null, "姓の欄に姓名をまとめて入れていても、同じ人なら直さない"],
  ["黒柳　花子", "", "黒柳 花子", null, "全角の空白でも同じ人"],
  ["黒柳", "花子", "黒柳 恵", { LastName: "黒柳", FirstName: "恵" }, "下の名前が違えば直す"],
  ["林田", "", "林", { LastName: "林", FirstName: "" }, "姓の頭が同じだけ（林田と林）は別の人"],
  ["", "", "黒柳", { LastName: "黒柳", FirstName: "" }, "SF が空なら入れる"],
  ["ｸﾛﾔﾅｷﾞ", "", "クロヤナギ", null, "半角カナと全角カナは同じ"],
];
for (const [last, first, name, want, why] of cases) {
  assert.deepEqual(up({ LastName: last, FirstName: first }, name), want, why);
  console.log(`ok  ${why}`);
}
assert.equal(leadNameUpd({ LastName: "久保" }, null), null, "ヒアリングに名前が無ければ直さない");
console.log("ok  ヒアリングに名前が無ければ直さない");

// 立ち上げは1件ずつ（1日に数十件）だが、念のためリード全件の量で比べても止まらないか
const rows = rowsOf(SCALE.leads, (i) => [{ LastName: i % 3 ? "久保" : "黒柳 花子", FirstName: i % 2 ? "" : "花子" }, splitName(i % 5 ? "黒柳" : "黒柳 恵")]);
await perf(`名前の比べ ${rows.length} 件`, () => rows.map(([c, n]) => leadNameUpd(c, n)), { ms: 200, block: BUDGET.onceMs });
console.log("done");
