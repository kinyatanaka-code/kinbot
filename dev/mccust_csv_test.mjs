// 顧客リストの CSV 取り込みの確かめ（2026-11-30 福井さん「顧客リストを CSV で読み取れるように」）
//   node dev/mccust_csv_test.mjs
import assert from "node:assert/strict";
import { csvMap, csvRows, mergeCsv, likeWords, lookupSf } from "../server/mccust.js";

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

t("振り分け（両方で有効・CSV にあるが SF では解約・CSV だけ・SF で有効なのに CSV に無い・両方とも無し）", () => {
  const data = { rows: [
    { id: "001000000000001AAA", name: "株式会社A", active: true }, { id: "001000000000002AAA", name: "B", active: false },
    { id: "001000000000003AAA", name: "C", active: true }, { id: "001000000000004AAA", name: "D", active: false }] };
  const csv = { id: 1, rows: [{ name: "A" }, { name: "B" }, { name: "E" }, { name: "A" }], look: { e: { kind: "lead", id: "00Q" } } };
  const out = mergeCsv(data, csv);
  assert.deepEqual(out.rows.map((r) => r.bucket), ["both", "csvgone", "nocsv", "gone", "csvonly"]);
  assert.deepEqual(out.csv.buckets, { both: 1, csvgone: 1, csvonly: 1, nocsv: 1, gone: 1 });
  assert.equal(out.csv.dup, 1);
  assert.equal(out.rows[4].look.kind, "lead");
  assert.deepEqual(out.csv.looks, { acct: 0, lead: 1, none: 0, unknown: 0 });
});

t("LIKE の言葉（法人格を外す・いちばん長いかたまり・全角も半角も）", () => {
  assert.deepEqual(likeWords("株式会社ネオ キャリア"), ["キャリア"]);
  assert.deepEqual(likeWords("ＡＢＣ商事株式会社"), ["ＡＢＣ商事", "ABC商事"]);
  assert.deepEqual(likeWords("（株）X"), []);
});

await (async () => {
  // 偽の SF：取引先は「ABC商事（DOC・見込み）」、リードは「テスト（Mochica）」。名前が含むだけの別会社は当てない
  const calls = [];
  const fake = async (_o, q) => {
    calls.push(q);
    if (/FROM Account WHERE Id IN/.test(q)) return [{ Id: "001000000000009AAA", Name: "IDの会社", RecordType: { Name: "Mochica" }, acount_status__c: "見込み" }];
    if (/FROM Account/.test(q)) return [{ Id: "001A", Name: "株式会社ABC商事", RecordType: { Name: "DOC" }, acount_status__c: "見込み" }, { Id: "001B", Name: "ABC商事サービス" }];
    if (/FROM Lead/.test(q)) return [{ Id: "00QA", Company: "テスト株式会社", RecordType: { Name: "Mochica（リード）" }, Status: "未対応" }];
    return [];
  };
  const only = [
    { name: "ABC商事", key: "abc商事", csvRow: {} }, { name: "テスト", key: "テスト", csvRow: {} },
    { name: "どこにも無い", key: "どこにも無い", csvRow: {} }, { name: "x", key: "001000000000009", csvRow: { sfid: "001000000000009" } }];
  const out = await lookupSf(fake, "op", only);
  assert.equal(out.look["abc商事"].kind, "acct"); assert.equal(out.look["abc商事"].rt, "DOC");
  assert.equal(out.look["テスト"].kind, "lead");
  assert.equal(out.look["どこにも無い"].kind, "none");
  assert.equal(out.look["001000000000009"].status, "見込み");
  assert.equal(out.failed, 0);
  // SF が答えなかったときは「無い」と決めつけない
  const bad = await lookupSf(async () => { throw new Error("x"); }, "op", only.slice(0, 1));
  assert.equal(bad.failed, 1); assert.equal(bad.look["abc商事"], undefined);
  n++; console.log("ok SF で探す（取引先・リード・無し・ID・失敗）");
})();

console.log(`${n}件 ok`);
