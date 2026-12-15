// 熱いリードの判定（server/mcheat.js）の試験（2026-12-01 福井さん）。DB も通信も使わない。 node dev/mcheat_test.mjs
import assert from "node:assert/strict";
import { heatOf } from "../server/mcheat.js";

const NOW = Date.parse("2026-12-01T10:00:00+09:00");
const ago = (d) => new Date(NOW - d * 864e5).toISOString();
let n = 0; const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("材料が無いリードは何も出さない", () => { const h = heatOf({ lead: {}, now: NOW }); assert.equal(h.lv, null); assert.equal(h.pts, 0); });
t("ホット度3だけでは帯を出さない（2点）", () => assert.equal(heatOf({ lead: { hot: 3 }, now: NOW }).lv, null));
t("検討開始が来月＋ホット度3＝激アツ", () => {
  const h = heatOf({ lead: { hot: 3, seg: { whenYm: "2027-01" } }, now: NOW });
  assert.equal(h.lv, "max"); assert.equal(h.pts, 5); assert.match(h.why[0].label, /来月/); assert.match(h.tip, /来月/);
});
t("月だけの検討時期（12）は今月とみなす", () => assert.equal(heatOf({ lead: { seg: { whenYm: "12" } }, now: NOW }).why[0].pt, 3));
t("月だけの検討時期（11）は先月＝まだ熱い", () => assert.match(heatOf({ lead: { seg: { whenYm: "11" } }, now: NOW }).why[0].label, /先月/));
t("月だけの検討時期（10）は来年の10月＝熱くない", () => assert.equal(heatOf({ lead: { seg: { whenYm: "10" } }, now: NOW }).why.length, 0));
t("日程調整メールを開いて未予約でも、時期の条件が無ければ出さない", () => {
  const h = heatOf({ lead: {}, books: [{ opened_at: ago(2), open_n: 3 }], now: NOW });
  assert.equal(h.pts, 4); assert.equal(h.lv, null); assert.match(h.why[0].label, /3回/);
});
t("日程調整メールの開封＋更新が来月＝激アツ", () => {
  const h = heatOf({ lead: { seg: { renewYm: "2027-01" } }, books: [{ opened_at: ago(2) }], now: NOW });
  assert.equal(h.lv, "max"); assert.equal(h.pts, 6);
});
t("ホット度3（時期が分かっているだけ）は時期の条件に数えない", () => {
  assert.equal(heatOf({ lead: { hot: 3, apo_p: 0.12 }, now: NOW }).lv, null);
});
t("検討開始が4か月後（1点）でも時期の条件になる", () => {
  assert.equal(heatOf({ lead: { seg: { whenYm: "2027-04" }, apo_p: 0.12 }, now: NOW }).lv, "hot");
});
t("予約済み・古い開封は数えない", () => assert.equal(heatOf({ lead: {}, books: [{ opened_at: ago(2), booked_at: ago(1) }, { opened_at: ago(20) }], now: NOW }).pts, 0));
t("インテントの窓が開いている＋アポ確率12%（時期なし）は出さない、聞いた時期が「来月」なら激アツ", () => {
  const L = { xd: { intent: "窓が開いている", intentTr: ["求人の増加"], intentTalk: "求人が増えていますね" }, apo_p: 0.12 };
  const h = heatOf({ lead: L, now: NOW });
  assert.equal(h.lv, null); assert.equal(h.pts, 4); assert.equal(h.tip, "求人が増えていますね");
  assert.equal(heatOf({ lead: { ...L, hearing: { when: "来月から動く" } }, now: NOW }).lv, "max");
});
t("アプローチ禁止・重複・終わったリードは出さない", () => {
  const L = { hot: 3, seg: { whenYm: "2027-01" } };
  assert.equal(heatOf({ lead: L, ban: { reason: "x" }, now: NOW }).lv, null);
  assert.equal(heatOf({ lead: { ...L, dup_of: 9 }, now: NOW }).lv, null);
  assert.equal(heatOf({ lead: { ...L, done: true }, now: NOW }).lv, null);
});
t("30日以内にお断りされたリードは出さない、40日前なら出す", () => {
  const L = { hot: 3, seg: { whenYm: "2027-01" } };
  assert.equal(heatOf({ lead: L, logs: [{ outcome: "reject", created_at: ago(5) }], now: NOW }).lv, null);
  assert.equal(heatOf({ lead: L, logs: [{ outcome: "reject", created_at: ago(40) }], now: NOW }).lv, "max");
});
t("前回の営業フォロー＋急募＋問い合わせ流入", () => {
  const h = heatOf({ lead: { seg: { source: "HP問い合わせ" }, hearing: { need: "急募で2名欠員" } }, logs: [{ outcome: "follow", created_at: ago(3) }], now: NOW });
  assert.deepEqual(h.why.map((w) => w.k).sort(), ["inbound", "last", "need"]); assert.equal(h.pts, 4); assert.equal(h.lv, null);
});
t("聞いた時期が「来月」なら2点、SF の時期が近いときは重ねない", () => {
  assert.equal(heatOf({ lead: { hearing: { when: "来月から動く" } }, now: NOW }).pts, 2);
  assert.equal(heatOf({ lead: { hearing: { when: "来月から" }, seg: { whenYm: "2027-01" } }, now: NOW }).pts, 3);
});
// 日程調整は MOCHICALL の URL と資料（doc-room）の予約画面の両方で検知する（2026-12-15）
t("資料の予約画面を開いた（doc）だけでも日程調整の合図になる", () => {
  const h = heatOf({ lead: {}, books: [{ src: "doc", opened_at: ago(1), open_n: 2 }], now: NOW });
  assert.equal(h.why[0].k, "book"); assert.match(h.why[0].label, /資料から予約画面を開いている（2回/); assert.equal(h.pts, 4);
});
t("両方開いていたら両方と出す（点は同じ4点）", () => {
  const h = heatOf({ lead: {}, books: [{ opened_at: ago(2), open_n: 1 }, { src: "doc", opened_at: ago(1), open_n: 1 }], now: NOW });
  assert.match(h.why[0].label, /日程調整の URL と資料の予約画面の両方/); assert.equal(h.pts, 4);
});
t("資料で予約まで済んだものは合図にしない", () => assert.equal(heatOf({ lead: {}, books: [{ src: "doc", opened_at: ago(1), booked_at: ago(0) }], now: NOW }).why.length, 0));
t("15日前の予約画面は数えない", () => assert.equal(heatOf({ lead: {}, books: [{ src: "doc", opened_at: ago(15) }], now: NOW }).why.length, 0));
// 重さ：今日のミックス（mctodaymix.js）は Bales のリードまとめて heatOf を回すので、リード3万件で測る
const { perf, rowsOf, SCALE } = await import("./mcperf.mjs");
const many = rowsOf(SCALE.leads || 30000, (i) => ({ hot: i % 4, apo_p: (i % 20) / 100, seg: { whenYm: i % 3 ? "2027-01" : "", source: i % 5 ? "" : "HP問い合わせ" }, xd: { intent: i % 7 ? "" : "窓が開いている" }, hearing: { when: i % 11 ? "" : "来月" } }));
await perf(`熱さの判定 ${many.length}件`, () => { for (const L of many) heatOf({ lead: L, now: NOW }); }, { ms: 1000, block: 1000 });
console.log(`${n}件すべて通りました`);
