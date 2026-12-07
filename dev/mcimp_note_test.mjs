// 印象の文章（note）の試験：保存できる形に整う・200字で切れる・空なら何も残さない（サーバーは起動しない）
import assert from "node:assert/strict";
import { cleanImp, impText, NOTE_MAX } from "../server/mcimp.js";

// 選択肢と文章の両方が残る
let r = cleanImp({ mood: "好意的", note: "  話し方が丁寧、\n採用に前向き " }, { person: "山田" });
assert.equal(r.mood, "好意的"); assert.equal(r.note, "話し方が丁寧、 採用に前向き"); assert.equal(r.person, "山田");
// JSON を通しても読み戻せる（DB の JSONB と同じ往復）
assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
// 文章だけでも残る
r = cleanImp({ note: "声が小さいが丁寧" }); assert.equal(r.note, "声が小さいが丁寧");
// 200字で切れる
r = cleanImp({ note: "あ".repeat(500) }); assert.equal(r.note.length, NOTE_MAX); assert.equal(NOTE_MAX, 200);
// 空・空白だけなら何も残さない
assert.equal(cleanImp({ note: "" }), null); assert.equal(cleanImp({ note: "   \n " }), null); assert.equal(cleanImp({}), null);
assert.equal(cleanImp({ mood: "好意的", note: " " }).note, undefined);
// 選択肢の文（impText）は文章の影響を受けない
assert.equal(impText({ mood: "好意的", note: "x" }), "印象 好意的");
console.log("mcimp_note_test OK");
