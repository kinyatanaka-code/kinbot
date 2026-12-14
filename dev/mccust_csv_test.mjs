// 顧客リストの CSV 取り込みの確かめ（2026-11-30 福井さん「顧客リストを CSV で読み取れるように」）
//   node dev/mccust_csv_test.mjs
import assert from "node:assert/strict";
import { csvMap, csvRows, mergeCsv, likeWords, lookupSf, applyEdits, custKeys } from "../server/mccust.js";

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

// ── MOCHICA の書き出し（見出しが途中に紛れる・見出しが無い）と、1社ずつ足す・外す（2026-12-10 福井さん）
const HEAD = ["ログインID", "アカウント", "アカウント納品", "アカウント納品日", "会社ID", "法人名", "LINEアカウント登録企業名", "基本年間プラン", "現在利用プラン", "更新前プラン",
  "アップグレードプラン①", "アップグレード①開始月", "アップグレードプラン②", "アップグレード②開始月", "Email", "LINE@ID", "無料開始月", "有料開始月", "有料終了月", "利用期間", "作成日", "備考欄", "12月"];
const mc = (id, st, name, plan, end) => [id, st, "済み", "2020/01/06", "9" + id, name, name + "【採用】", "ミニマムプラン", plan, "", "", "", "", "", "a@example.com", "@x", "", "2026/02", end, "0", "2020/01/05", "", "01月"];

t("MOCHICA の書き出し：見出しが無くても場所で読む・途中の見出しの行は飛ばす・有効以外は入れない", () => {
  const rows = [mc("240", "有効", "株式会社ティエム2", "スタンダード", "2027/01"), HEAD, mc("241", "無効", "解約した会社", "", ""), mc("242", "有効", "株式会社テスト", "ミドルプラン", "2027/07")];
  const p = csvRows(rows[0], rows.slice(1));
  assert.equal(p.error, undefined);
  assert.equal(p.rows.length, 2); assert.equal(p.skipped, 1);
  assert.deepEqual([p.rows[0].name, p.rows[0].mcid, p.rows[0].plan, p.rows[0].end, p.rows[0].since], ["株式会社ティエム2", "240", "スタンダード", "2027-01", "2020-01-05"]);
  assert.equal(p.labels.name, "法人名");   // 途中の見出しから列の名前が分かる
});

t("MOCHICA の書き出し：見出しが1行目でも、更新前プランを次の更新にしない", () => {
  const p = csvRows(HEAD, [mc("10", "有効", "株式会社A", "ライト", "2026/12")]);
  assert.equal(p.rows.length, 1); assert.equal(p.rows[0].renew, ""); assert.equal(p.rows[0].plan, "ライト"); assert.equal(p.rows[0].end, "2026-12");
  // ふつうの見出しの CSV は今までどおり
  assert.equal(csvRows(["会社名"], [["株式会社B"]]).rows[0].name, "株式会社B");
});

t("手で外す・足す（CSV を取り込み直しても効く・SF で有効な会社を外すと④に印・CSV が無くても足した会社で一覧になる）", () => {
  const csv = { id: 3, rows: [{ name: "株式会社ネオキャリア", sfid: "" }, { name: "（株）ネオキャリア", sfid: "" }, { name: "株式会社A", sfid: "" }] };
  const del = { id: 1, op: "del", keys: custKeys({ sfid: "001000000000009AAA", names: ["株式会社ネオキャリア"] }), name: "株式会社ネオキャリア", sfid: "001000000000009" };
  const add = { id: 2, op: "add", keys: custKeys({ sfid: "https://x.my.salesforce.com/lightning/r/Account/001000000000008AAA/view", names: ["株式会社C"] }), name: "株式会社C", sfid: "001000000000008" };
  assert.ok(del.keys.includes("001000000000009")); assert.ok(add.keys.includes("001000000000008"));
  const eff = applyEdits(csv, [del, add]);
  assert.deepEqual(eff.rows.map((r) => r.name), ["株式会社A", "株式会社C"]);   // ネオキャリアは2行とも外れる
  assert.equal(eff.removedN, 2); assert.equal(eff.rawN, 3);
  assert.equal(applyEdits(csv, []), csv);
  const data = { rows: [{ id: "001000000000009AAA", name: "株式会社ネオキャリア", active: true }, { id: "001000000000008AAA", name: "シー", active: true }, { id: "001000000000001AAA", name: "株式会社A", active: true }] };
  const out = mergeCsv(data, eff);
  const by = Object.fromEntries(out.rows.map((r) => [r.name, r]));
  assert.equal(by["株式会社ネオキャリア"].bucket, "nocsv"); assert.equal(by["株式会社ネオキャリア"].removed, true);
  assert.equal(by["シー"].inCsv, true);   // 足した会社は SF の取引先ID で当たる
  assert.equal(by["株式会社A"].bucket, "both");
  assert.equal(out.csv.removed.length, 1); assert.equal(out.csv.added.length, 1); assert.equal(out.csv.removedN, 2);
  const only = applyEdits(null, [add]);
  assert.equal(only.id, 0); assert.equal(only.rows.length, 1); assert.equal(only.sfBase, true);
});

t("CSV が無いとき：顧客リスト＝SF で有効な会社＋手で足した−手で外した（外す印が効く）", () => {
  const data = { rows: [
    { id: "001000000000009AAA", name: "株式会社ネオキャリア", active: true }, { id: "001000000000001AAA", name: "株式会社A", active: true },
    { id: "001000000000002AAA", name: "解約した会社", active: false }] };
  const del = { id: 1, op: "del", keys: custKeys({ sfid: "001000000000009AAA", names: ["株式会社ネオキャリア"] }), name: "株式会社ネオキャリア", sfid: "001000000000009" };
  const add = { id: 2, op: "add", keys: custKeys({ names: ["SF に無い会社"] }), name: "SF に無い会社", sfid: "" };
  // 直しが1つも無くても、SF で有効な会社が顧客リストになる（表に「外す」が出る）
  const none = mergeCsv(data, applyEdits(null, []));
  assert.equal(none.csv.sfBase, true);
  assert.deepEqual(none.rows.filter((r) => r.inCsv).map((r) => r.name), ["株式会社ネオキャリア", "株式会社A"]);
  // 外すと顧客リストから消え、手で外した会社に出る。足した会社は SF に無くても入る
  const out = mergeCsv(data, applyEdits(null, [del, add]));
  const by = Object.fromEntries(out.rows.map((r) => [r.name, r]));
  assert.equal(by["株式会社ネオキャリア"].inCsv, false); assert.equal(by["株式会社ネオキャリア"].removed, true);
  assert.equal(by["株式会社A"].inCsv, true); assert.equal(by["解約した会社"].inCsv, false);
  assert.equal(by["SF に無い会社"].inCsv, true); assert.equal(by["SF に無い会社"].src, "csv");
  assert.equal(out.csv.removed.length, 1); assert.equal(out.csv.removedN, 1); assert.equal(out.csv.rawN, 2);
});

console.log(`${n}件 ok`);
