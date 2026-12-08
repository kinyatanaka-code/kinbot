// 従業員数・採用人数の調べ（server/mcsize.js）の試験。DB は使わない。
//   node dev/mcsize_test.mjs          … 文字の読み取りだけ（通信なし）
//   LIVE=1 node dev/mcsize_test.mjs   … 実際の会社で検索・ページ読みまで（当たり率と1社の時間を見る）
import assert from "node:assert/strict";
import { empFromText, plannedFromText, hiredFromMynavi, sameCompany, nameKey, mynaviCorp, srcLabel, researchSize } from "../server/mcsize.js";
import { perf } from "./mcperf.mjs";

// ---- 読み取り ----
assert.equal(empFromText("本社: 東京都 ; 資本金: 7,000万円 ; 従業員: 844名（2026年3月）."), 844);
assert.equal(empFromText("従業員数, 844名（2026年3月31日現在）. 売上高"), 844);
assert.equal(empFromText("従業員数 約1,200人（連結）"), 1200);
assert.equal(empFromText("職員募集 3名"), null);   // 募集の数は拾わない
assert.equal(empFromText("設立 1963年 資本金 1000万円"), null);
assert.deepEqual(plannedFromText("採用予定人数 10名"), { n: 10, text: "採用予定人数 10名" });
assert.equal(plannedFromText("募集人数：5～10名").n, 5);
assert.equal(plannedFromText("採用予定数 若干名"), null);
assert.deepEqual(hiredFromMynavi("過去3年間の新卒採用者数（男女別） 2026年 13 名 9 名 22 名 2025年 10 名 3 名 13 名"), { n: 22, year: "2026" });
assert.equal(nameKey("(株)タカゾノ"), nameKey("株式会社タカゾノ"));
assert.deepEqual(mynaviCorp("https://job.mynavi.jp/28/pc/search/corp38445/outline.html"), { year: "28", id: "38445" });
assert.equal(srcLabel("https://www.takazono.co.jp/company/", "www.takazono.co.jp"), "公式サイト");
const hits = sameCompany([
  { url: "https://doda.jp/x", title: "株式会社タカゾノの転職・企業概要", desc: "" },
  { url: "https://other.example.com/", title: "別の会社", desc: "" },
  { url: "https://www.takazono.co.jp/company/", title: "会社概要｜株式会社タカゾノ", desc: "" },
], "株式会社タカゾノ", "www.takazono.co.jp");
assert.deepEqual(hits.map((h) => h.url), ["https://www.takazono.co.jp/company/", "https://doda.jp/x"]);
// 検索が止められても落ちない（何も見つからず、当たった道が残る）
const none = await researchSize({ company: "株式会社テスト", have: {} }, { search: async () => [], gbiz: null, read: async () => null, site: async () => null });
assert.equal(none.emp, null); assert.ok(none.tried.length >= 2);
// 持っている値は調べない
const skip = await researchSize({ company: "株式会社テスト", have: { emp: { n: -1 }, hires: { n: -1 } } }, { search: async () => { throw new Error("呼ばれない"); }, gbiz: null });
assert.equal(skip.emp, null); assert.equal(skip.hires, null);
console.log("OK 読み取り");
// 重さ：読むページは最大 800KB。1ページの読み取り（3つの式）でサーバーを 50ms 以上止めない
const big = "会社概要 事業内容 ".repeat(50000) + " 従業員 844名 過去3年間の新卒採用者数（男女別） 2026年 13 名 9 名 22 名 採用予定人数 10名";
await perf("800KB のページから従業員数・採用人数を読む", () => { const r = [empFromText(big), plannedFromText(big), hiredFromMynavi(big)]; assert.equal(r[0], 844); return r; }, { ms: 300, block: 50 });

if (process.env.LIVE === "1") {
  const names = (process.env.NAMES || "ルノン株式会社,シチズンファインデバイス株式会社,株式会社タカゾノ,岐セン株式会社,株式会社ワキタ商会,株式会社美西,エムエスティ保険サービス株式会社,株式会社東洋商品研究所,ヤマハサウンドシステム株式会社,みどり産業株式会社,宝種苗株式会社,大阪ダイハツ販売株式会社,株式会社椿本マシナリー,矢崎ネットワークシステムズ株式会社,栃誠工機株式会社,ビッグボーン商事株式会社,株式会社ユービーエム,平和技研株式会社,CKD日機電装株式会社,環境整備株式会社").split(",");
  let e = 0, h = 0; const T0 = Date.now();
  for (const n of names) {
    const t0 = Date.now();
    const r = await researchSize({ company: n, have: {} }, { gbiz: null });
    if (r.emp) e++; if (r.hires) h++;
    console.log(`${n}\t従業員 ${r.emp ? `${r.emp.n}（${r.emp.src} ${r.emp.url}）` : "-"}\t採用 ${r.hires ? r.hires.text : "-"}\t${((Date.now() - t0) / 1000).toFixed(1)}秒\t${r.tried.join(">")}`);
  }
  console.log(`従業員数 ${e}/${names.length}・採用人数 ${h}/${names.length}・1社あたり ${((Date.now() - T0) / names.length / 1000).toFixed(1)}秒`);
}
