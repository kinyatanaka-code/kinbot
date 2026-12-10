// 正規化の入口（server/mcnormalize.js）の試験。DB・通信なし。node dev/mcnormalize_test.mjs
// 2026-12-10 データ構造の整理 第2弾：各ファイルに写してあった関数を入口の import に替えた。
// 下の legacy* は替える前の写しを1文字も変えずに残した見本。入口と見本が同じ答えを返すことを確かめる。
import assert from "node:assert/strict";
import * as N from "../server/mcnormalize.js";
import { telKey as anaTelKey } from "../server/mccallana.js";

let n = 0, ng = 0;
const t = (name, fn) => { n++; try { fn(); } catch (e) { ng++; console.log("NG", name, "\n   ", String(e.message).split("\n")[0]); } };

// ---- 替える前の写し（見本） ----
const digits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");
const legacyTelKey = (v) => { let d = digits(v); if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2); return d.length >= 9 ? d : ""; };   // mccallana.js:20・mchist.js:16・mcplay.js:27
const legacyJstDay = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);                                         // mchist・mcfill・mcbulkfix・mctodayana ほか
const legacyJstDay2 = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);                                              // mcdash.js:53
const legacyJst = (t) => new Date(t + 9 * 3600e3);                                                                                        // mcapo.js:55・mcflow.js:37

// 現場に近い番号：ハイフン・全角・+81・括弧・内線・短い・同じ数字の連続・空・数・null
const PHONES = ["03-1234-5678", "０３－１２３４－５６７８", "+81 3-1234-5678", "+81-90-1234-5678", "819012345678", "8112345678", "(03)1234-5678",
  "03-1234-5678 内線123", "1234-5678", "0000000000", "0120-123-456", "", null, undefined, 0, 312345678, "tel:0312345678", "81-3-1234-5678", "8131234567890"];
t("電話の鍵は3か所の写し（telKey）と同じ", () => { for (const p of PHONES) { assert.equal(N.phoneKey(p), legacyTelKey(p), String(p)); assert.equal(anaTelKey(p), legacyTelKey(p), String(p)); } });

// 日本時間の0〜9時（UTC では前の日）・月末・年末・うるう日をまたぐ時刻
const TIMES = [Date.UTC(2026, 11, 9, 14, 59, 59), Date.UTC(2026, 11, 9, 15, 0, 0), Date.UTC(2026, 11, 10, 0, 30), Date.UTC(2026, 11, 31, 15, 0),
  Date.UTC(2028, 1, 28, 15, 0), Date.UTC(2026, 2, 31, 14, 59), 0, Date.now()];
t("日付（jstDay）は写しと同じ", () => { for (const x of TIMES) assert.equal(N.jstDay(x), legacyJstDay(x), String(x)); assert.equal(N.jstDay(), legacyJstDay()); assert.equal(N.jstDay(), legacyJstDay2()); });
t("Date（jstShift）は写しと同じ時刻", () => { for (const x of TIMES) assert.equal(N.jstShift(x).getTime(), legacyJst(x).getTime()); });
t("時（jstHour）は日本時間", () => { assert.equal(N.jstHour(Date.UTC(2026, 11, 9, 15, 0)), 0); assert.equal(N.jstHour(Date.UTC(2026, 11, 10, 0, 30)), 9); });
t("読めない時刻は前と同じく例外", () => { assert.throws(() => legacyJstDay(NaN)); assert.throws(() => N.jstDay(NaN)); });
t("会社名の鍵は mcmodel_company と同じ（入口は包むだけ）", () => {
  for (const c of ["株式会社ネオキャリア", "ネオキャリア（株）", "㈱ネオ・キャリア", "ＮＥＯ　ＣＡＲＥＥＲ株式会社", "", null]) assert.equal(N.companyKey(c), N.CompanyName.of(c).key);
});

// 差し替えたファイルが読み込めること（import の名前の間違いは node --check では見つからないため）
const FILES = ["mccallana", "mchist", "mcplay", "mcxmark", "mclistana", "mctodayana", "mcfill", "mcbulkfix", "mccutweb", "mcintent", "mcusage", "mccust", "mcshobomcp", "mcdash", "mcapo", "mcflow", "mcapojob", "mcaporeply", "mccalfill", "mcquality", "mcskipana", "mcsfsync", "mccall"];
for (const f of FILES) { n++; try { await import(`../server/${f}.js`); } catch (e) { ng++; console.log("NG 読み込み", f, String(e.message).split("\n")[0]); } }

console.log(`mcnormalize_test: ${n - ng}/${n} 合格`);
process.exit(ng ? 1 : 0);
