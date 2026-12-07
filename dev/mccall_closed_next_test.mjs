// 営業時間外の結果は、掛け直しの時刻を手で入れるまで「記録」できないことの試験（2026-12-07 福井さん）
//   画面のファイルは ブラウザ用で import できないので、ready() / footHint() の文字を取り出して動かす
//   node dev/mccall_closed_next_test.mjs
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/mccall.js"), "utf8");
const cut = (start, endMark) => { const a = src.indexOf(start); assert(a >= 0, `${start} が見つかりません`); const b = src.indexOf(endMark, a); assert(b > a); return src.slice(a, b); };
const readySrc = cut("function ready() {", "function crumb()");
const footSrc = cut("function footHint() {", "// 掛け直す日時を手で指定する");
const mk = (f) => new Function("S", "isInbound", "apoCheckC", `${readySrc}\n${footSrc}\nreturn { ready, footHint };`)({ f, d: { lead: { id: 1 } } }, () => false, () => ({ block: [] }));
const base = { reach: "none", outcome: "closed", step: "ready", dialed: true, nextAt: "", gate: {} };
let t = mk({ ...base });
assert.equal(t.ready(), false, "営業時間外で時刻なし → 記録できない");
assert.equal(t.footHint(), "掛け直しの時刻を入れてください");
t = mk({ ...base, nextAt: "2026-12-08T01:00:00.000Z", nextLabel: "指定した日時" });
assert.equal(t.ready(), true, "営業時間外でも時刻を入れれば記録できる");
t = mk({ ...base, outcome: "no_answer" });
assert.equal(t.ready(), true, "ほかの結果は今までどおり（時刻なしで記録できる）");
console.log("OK mccall_closed_next_test");
