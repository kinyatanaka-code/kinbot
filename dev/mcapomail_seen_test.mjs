// アポイントのカードの「案内メールの送信有無」（2026-11-30 ml・2026-12-02 本番に出すときに足した確かめ）
//   ・やり直し用の apoMailState(fsEmail, to) と、送信有無を見る apoMailSeen(g) が別の名前で1つずつあるか
//     （同じ名前で2つ書くと後ろの定義で上書きされ、アポのやり直しが静かに壊れる。11/30 の作業中の版はそうなっていた）
//   ・Gmail を見に行くのは「下書きが残っていて、商談から7日以内」だけで、答えは3分覚える（30人が何度開いても見に行きすぎない）
//   ・画面に新しい定期処理を足していない
//   node dev/mcapomail_seen_test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scanTimers } from "./mcperf.mjs";

const src = readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
const count = (re) => (src.match(re) || []).length;
assert.equal(count(/async function apoMailState\(/g), 1, "apoMailState は1つだけ");
assert.equal(count(/async function apoMailSeen\(/g), 1, "apoMailSeen は1つだけ");
assert.match(src, /apoMailState\(fs\.email, email\)/, "やり直しは FS の Gmail を探す apoMailState を呼ぶ");
assert.match(src, /rows\.map\(\(g\) => apoMailSeen\(g\)/, "アポの一覧は apoMailSeen を呼ぶ");
console.log("ok 名前がぶつかっていない");

const body = src.slice(src.indexOf("async function apoMailSeen("), src.indexOf('app.get("/api/mccall/apos"'));
assert.match(body, /if \(m\.sent\) return \{ state: "sent"/, "自動で送ったものは Gmail を見に行かずに送信済み");
assert.match(body, /7 \* 86400e3\) return draft/, "商談から7日を過ぎたら見に行かない");
assert.match(body, /Date\.now\(\) - hit\.t < 3 \* 60e3\) return hit\.v/, "答えは3分覚える");
console.log("ok Gmail を見に行くのは下書きが残っている7日以内だけ・3分覚える");

const t = scanTimers().filter((x) => /public\/mccall\.js/.test(x.file) && /mail/i.test(x.code));
assert.equal(t.length, 0, "案内メールのために画面の定期処理を足していない");
console.log("ok 画面の定期処理は増えていない");
