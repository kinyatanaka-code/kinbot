// MOCHICA の正規化（会社名・電話・日本時間）の入口。2026-12-10 データ構造の整理 第2弾（findings.md 手順1）
//
// なぜ作ったか：
//   会社名・電話番号・日本時間の日付を作る小さな関数が、mc*.js のあちこちに同じ中身で写されていた
//   （telKey が3か所、jstDay が十数か所）。写しがあると、片方だけ直したときに結果がずれる。
//   そこで「使う側はここから読む」1つの入口にする。中身は既にある mcmodel_*.js をそのまま借りる薄い包みで、
//   決まり（法人格の並び・+81 の扱い・9桁以上・同じ数字の連続）は1文字も変えていない。
//   変えると保存済みの重複の鍵（mc_lead_keys）とずれて、同じ会社が二重に入るため。
//
// 置き場所が server/lib/ でないのは、福井さんのコミットは server/mc*.js の外を直せない決まり（dev/owner-guard.mjs）があるため。
// kincall・kinbot と共通の db.js の normCompanyKey・uniTel は、決まりが違うのでここには入れない（入れると鍵が変わる）。
// DB・通信なし。
export { CompanyName, companyKeyOf as companyKey } from "./mcmodel_company.js";
export { PhoneNumber, phoneKeyOf as phoneKey, phoneTail10 } from "./mcmodel_phone.js";
export { nk, digitsOnly } from "./mcmodel_text.js";
export { JstDate, jstYmd } from "./mcmodel_jst.js";

/** 日本時間と世界標準時（UTC）の差（ミリ秒）。 */
export const JST_MS = 9 * 3600e3;

// ここから下の3つは、各ファイルに写してあった `new Date(t + 9 * 3600e3)` の形をそのまま1つにしたもの。
// t は「ミリ秒の数」を渡す（Date を渡すと足し算が文字の連結になって壊れるのは前の写しと同じ）。
// 読めない値を "" にしたいときは jstYmd（mcmodel_jst.js）を使う。こちらは前と同じく読めない値で例外になる。

/** 日本時間の時刻を UTC の欄に入れた Date（getUTCHours などで日本時間が読める）。 */
export const jstShift = (t = Date.now()) => new Date(t + JST_MS);
/** 日本時間の日付 "YYYY-MM-DD"。 */
export const jstDay = (t = Date.now()) => jstShift(t).toISOString().slice(0, 10);
/** 日本時間の時（0〜23）。 */
export const jstHour = (t = Date.now()) => jstShift(t).getUTCHours();
