// 顧客リストの CSV 取り込みの確かめ（2026-11-30 福井さん「顧客リストを CSV で読み取れるように」）
//   node dev/mccust_csv_test.mjs
import assert from "node:assert/strict";
import { csvMap, csvRows, mergeCsv } from "../server/mccust.js";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("見出しで列を当てる（取引先ID は会社名にしない・最終更新日時は更新日にしない・担当者名は当てない）", () => {
  const m = csvMap(["取引先ID", "取引先名", "担当者名", "営業担当", "最終更新日時", "契約更新日", "住所"]);
  assert.equal(m.sfid, 0); assert.equal(m.name, 1); assert.equal(m.owner, 3); assert.equal(m.renew, 5); assert.equal(m.pref, 6);
});

t("会社名の列が無ければ断る", () => {
  assert.ok(csvRows(["電話番号", "メール"], [["03", "a@b"]]).error);
});

t("行を顧客の形に（日付・都道府県・空行）", () => {
  const { rows } = csvRows(["会社名", "所在地", "契約開始日", "更新日"], [
    ["株式会社テスト", "東京都千代田区丸の内1-1", "2025/4/1", "2026年4月1日"], ["", "", "", ""], ["サンプル（株）", "大阪市北区", "45748", "不明"]]);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].pref, rows[0].since, rows[0].renew], ["東京都", "2025-04-01", "2026-04-01"]);
  assert.deepEqual([rows[1].pref, rows[1].since, rows[1].renew], ["大阪府", "2025-04-01", ""]);
});

t("SF と突き合わせる（ID → 会社名・SF に無い会社は足す・同じ会社は1社）", () => {
  const data = { rows: [{ id: "001000000000001AAA", name: "株式会社テスト", state: "active", active: true }, { id: "001000000000002AAA", name: "別の会社", state: "none", active: false }] };
  const csv = { id: 1, rows: [{ name: "テスト", sfid: "" }, { name: "ＮＥＷ社", sfid: "" }, { name: "NEW社", sfid: "" }, { name: "x", sfid: "001000000000002" }] };
  const out = mergeCsv(data, csv);
  assert.equal(out.csv.matched, 2); assert.equal(out.csv.only, 1);
  assert.equal(out.rows.length, 3);
  assert.ok(out.rows[0].inCsv && out.rows[1].inCsv);
  assert.equal(out.rows[2].src, "csv");
  assert.equal(mergeCsv(data, null).csv, null);
});

console.log(`${n}件 ok`);
