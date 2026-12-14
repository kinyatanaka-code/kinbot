// 署名のローマ字・携帯の取得元をそろえる（2026-12-07 福井さん）の確かめ。
//   順番：① MOCHICALL の入力 → ② メンバー管理の値 → ③ 今までの自動。①が入っている人の結果は変えない。
//   node dev/mcsendersrc_test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pickRomajiMobile, apoMailGaps, romajiName } from "../server/mcapomail.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// ① MOCHICALL に入っている人は変わらない（メンバー管理に別の値があっても）
let r = pickRomajiMobile({ own: { romaji: "Sho　Fukui", mobile: "080-6813-0780" }, mem: { nameRoman: "Shou Fukui", phone: "090-1111-2222" }, kana: "フクイ ショウ", sigMobile: "080-0000-0000" });
assert.equal(r.romaji, "Sho　Fukui"); assert.equal(r.mobile, "080-6813-0780");
assert.equal(r.romajiFrom, "mochicall"); assert.equal(r.mobileFrom, "mochicall");
assert.ok(r.romajiConflict && r.mobileConflict, "④ 食い違いの印");
assert.equal(r.romajiOwn, true);
// ④ 同じ値（大文字小文字・空白の違いだけ）は食い違いにしない
r = pickRomajiMobile({ own: { romaji: "Sho　Fukui", mobile: "080-6813-0780" }, mem: { nameRoman: "sho fukui", phone: "08068130780" } });
assert.ok(!r.romajiConflict && !r.mobileConflict);
// ② MOCHICALL が空でメンバー管理にある人はメンバー管理の値（署名の形＝全角の空白・数字とハイフン）
r = pickRomajiMobile({ own: {}, mem: { nameRoman: "Kinya Tanaka", phone: "090-1234-5678" }, kana: "タナカ キンヤ", sigMobile: "080-0000-0000" });
assert.equal(r.romaji, "Kinya　Tanaka"); assert.equal(r.mobile, "090-1234-5678");
assert.equal(r.romajiFrom, "member"); assert.equal(r.mobileFrom, "member"); assert.equal(r.romajiOwn, false);
assert.ok(!r.romajiConflict && !r.mobileConflict);
// ② の形が足りないとき（姓名が分かれていないローマ字・固定電話）は使わず③へ
r = pickRomajiMobile({ own: {}, mem: { nameRoman: "Tanaka", phone: "03-5908-8405" }, kana: "タナカ キンヤ", sigMobile: "080-9999-0000" });
assert.equal(r.romaji, romajiName("タナカ キンヤ")); assert.equal(r.romajiFrom, "auto");
assert.equal(r.mobile, "080-9999-0000"); assert.equal(r.mobileFrom, "auto");
// ③ 両方空なら今までの自動
r = pickRomajiMobile({ own: {}, mem: {}, kana: "ヤマダ コウジ", sigMobile: "" });
assert.equal(r.romaji, "Koji　Yamada"); assert.equal(r.romajiFrom, "auto"); assert.equal(r.mobile, ""); assert.equal(r.mobileFrom, "");
r = pickRomajiMobile({});
assert.equal(r.romaji, ""); assert.equal(r.mobile, "");

// 案内メールを送れる人が増える数（携帯・ローマ字が MOCHICALL に無く、メンバー管理にある人）。30人の作り話で数える
const people = rowsOf(30, (i) => ({
  own: i < 10 ? { romaji: `Ichi　Name${i}`, mobile: `080-1000-${String(1000 + i)}` } : {},                  // 10人：MOCHICALL に入力済み
  mem: i >= 10 && i < 22 ? { nameRoman: `Taro Sei${i}`, phone: `090-2000-${String(1000 + i)}` } : {},       // 12人：メンバー管理だけ
  kana: i >= 22 ? "" : "セイ タロウ", sigMobile: i >= 26 ? "070-3000-1111" : "",                            // 残り：自動（フリガナあり／なし）
}));
const sendable = (pk) => !apoMailGaps({ sender: { name: "山田 太郎", sei: "山田", seiSure: true, romaji: pk.romaji, mobile: pk.mobile }, sameAsFs: true }).length;   // 12-10 から姓・ローマ字は送るのを止めないので、型どおりに作れるか（apoMailGaps）で数える
const before = people.filter((p) => sendable({ romaji: String(p.own.romaji || "").trim() || romajiName(p.kana), mobile: String(p.own.mobile || "").trim() || p.sigMobile }));
const after = people.filter((p) => sendable(pickRomajiMobile(p)));
console.log(`案内メールを送れる人（試験の30人）：前 ${before.length}人 → 後 ${after.length}人（増えた ${after.length - before.length}人）`);
// 12-09 から携帯は要らないので、増える数は数えず「前に型どおりだった人は後も型どおり」だけを確かめる
assert.ok(before.every((b) => after.includes(b)), "前に送れた人は、後も送れる");
// 前に出ていた署名の値は、①が入っている人では1文字も変わらない
for (const p of people.filter((x) => x.own.romaji)) { const k = pickRomajiMobile(p); assert.equal(k.romaji, p.own.romaji); assert.equal(k.mobile, p.own.mobile); }

// 呼び出し側（senderOf・mailPeople）が、読んだ一覧を人数ぶん読み直さずに渡し、取得元を返していること
const src = readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
assert.ok(/pickRomajiMobile\(\{ own, mem:/.test(src) && /pre && pre\.mem/.test(src) && /senderOf\(\{ user: email, headers: \{\} \}, \{ c, st, names, mem \}\)/.test(src));
assert.ok(/from: \{ romaji: s\.src\.romajiFrom/.test(src));

// 重さ：30人ぶんを1回ずつ（送信1回あたりは1人ぶん）
await perf("senderOf の決め方（30人）", () => { for (let i = 0; i < SCALE.users; i++) pickRomajiMobile(people[i]); }, { ms: 50 });
await perf("senderOf の決め方（1回）", () => pickRomajiMobile(people[12]), { ms: 50 });
console.log("OK");
