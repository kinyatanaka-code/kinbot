// 顧客リストの「今の有効ユーザー」の決め方の確かめ（2026-12-02 福井さん「顧客リストは CSV の企業が正。SF からの抽出条件を明確に」）
//   有効＝A か B に当たり、C に当たらない会社（server/mccust.js の build）
//     A. 完了予定日が今日以降の、閉じていない更新の商談がある
//     B. 12か月以内に受注（新規・更新07・追加）がある
//     C. 除く：最後の受注より後にキャンセルが確定していて、閉じていない更新の商談も無い
//   node dev/mccust_active_test.mjs
import assert from "node:assert/strict";
import { _build as build } from "../server/mccust.js";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";

const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const day = (n) => { const d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const acct = (id, rt = "Mochica") => ({ Id: `001${String(id).padStart(12, "0")}`, Name: `会社${id}`, RecordType: { Name: rt } });
const renew = (id, d, stage = "02：更新意志未確認") => ({ AccountId: `001${String(id).padStart(12, "0")}`, CloseDate: d, StageName: stage });
const won = (id, d, type, extra = {}) => ({ AccountId: `001${String(id).padStart(12, "0")}`, CloseDate: d, RecordType: { Name: type },
  StageName: type === "リピート用" ? "07：更新" : "受注", IsWon: true, IsClosed: true, Amount: 100000, ...extra });
// SF の代わり：聞かれた SOQL で、取引先・閉じていない更新・受注のどれを返すかを分ける
const fakeSf = (accts, renews, wons) => async (_owner, soql) =>
  /FROM Account WHERE acount_status__c/.test(soql) && !/FROM Opportunity/.test(soql) ? accts : /IsClosed = false/.test(soql) ? renews : wons;
const sfInfo = async () => ({ instanceUrl: "https://example.my.salesforce.com/" });

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok", name); };

const accts = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => acct(i)).concat([acct(9, "BPO")]);
const renews = [
  renew(1, day(-800)), renew(1, day(90)),   // 1：閉じ忘れの古い更新＋これからの更新 → A
  renew(2, day(-700)),                      // 2：閉じ忘れの古い更新だけ・3か月前に更新の受注 → B
  renew(3, day(-700)),                      // 3：閉じ忘れの古い更新だけ・受注は2年前 → 更新日を過ぎた
  renew(4, day(200)),                       // 4：キャンセル確定のあとも、これからの更新がある → A
  renew(6, day(-30)),                       // 6：キャンセル確定・過ぎた更新・1年内の受注 → B（更新の商談が残っているので C ではない）
];
const wons = [
  won(2, day(-90), "リピート用"),
  won(3, day(-730), "新規"),
  won(4, day(-300), "新規"), won(4, day(-100), "MOCHICA（キャンセル）"),
  won(5, day(-60), "追加商談_MOCHICA"), won(5, day(-30), "MOCHICA（キャンセル）"),   // 5：キャンセル確定・更新の商談なし → 解約（C）
  won(6, day(-200), "新規"), won(6, day(-100), "MOCHICA（キャンセル）"),
  won(7, day(-395), "新規"),                                                       // 7：13か月前の受注だけ → 対象外
  won(8, day(-800), "新規"), won(8, day(-400), "リピート用", { StageName: "99：解約", IsWon: false }),   // 8：最後の更新が 99 → 解約（99）
];
const out = await build(fakeSf(accts, renews, wons), sfInfo, "owner");
const by = Object.fromEntries(out.rows.map((r) => [Number(r.id.slice(3)), r]));

await t("A：閉じ忘れの古い更新があっても、これからの更新があれば有効（次の更新はこれからの日付）", () => {
  assert.equal(by[1].state, "active"); assert.equal(by[1].why, "renew"); assert.equal(by[1].renew, day(90));
});
await t("B：過ぎた更新だけでも、12か月以内に受注していれば有効（次の更新は過ぎた日付のまま出す）", () => {
  assert.equal(by[2].state, "active"); assert.equal(by[2].why, "won"); assert.equal(by[2].renew, day(-700));
});
await t("過ぎた更新だけで、12か月以内の受注が無ければ「更新日を過ぎた」", () => { assert.equal(by[3].state, "overdue"); assert.equal(by[3].active, false); });
await t("キャンセル確定のあとも、これからの更新があれば有効", () => { assert.equal(by[4].state, "active"); assert.equal(by[4].why, "renew"); });
await t("C：キャンセル確定・更新の商談なしは、12か月以内に受注していても解約", () => { assert.equal(by[5].state, "cancel"); assert.equal(by[5].active, false); });
await t("キャンセル確定でも、更新の商談が残り12か月以内に受注していれば有効", () => { assert.equal(by[6].state, "active"); assert.equal(by[6].why, "won"); });
await t("12か月を過ぎた受注だけなら対象外", () => { assert.equal(by[7].state, "none"); });
await t("最後の更新が 99：解約なら解約（99）", () => { assert.equal(by[8].state, "churn"); });
await t("Mochica 以外の取引先は一覧に入れず数だけ返す", () => { assert.equal(by[9], undefined); assert.equal(out.other.BPO, 1); });

// 重さ：SF の控えを作るのは10分に1回（開いたときだけ）なので、止まってよい上限は onceMs（100ms）
const N = SCALE.customers;
const bigA = rowsOf(N, (i) => acct(i));
const bigR = rowsOf(N, (i) => renew(i, day((i % 7) * 120 - 400)));
const bigW = rowsOf(N * 3, (i) => won(i % N, day(-(i % 1000)), ["新規", "リピート用", "追加商談_MOCHICA", "MOCHICA（キャンセル）"][i % 4]));
await perf(`顧客 ${N} 社・更新 ${N} 件・受注 ${N * 3} 件で有効を決める`, () => build(fakeSf(bigA, bigR, bigW), sfInfo, "owner"), { ms: 500, block: BUDGET.onceMs });

console.log(`${n}件 ok`);
