// 従業員数・採用人数の調べ（server/mcsize.js）の試験。DB は使わない。
//   node dev/mcsize_test.mjs          … 文字の読み取りだけ（通信なし）
//   LIVE=1 node dev/mcsize_test.mjs   … 実際の会社で検索・ページ読みまで（当たり率と1社の時間を見る）
import assert from "node:assert/strict";
import { empFromText, plannedFromText, hiredFromMynavi, sameCompany, nameKey, mynaviCorp, srcLabel, researchSize, pickEmp } from "../server/mcsize.js";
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
// 抜粋の選び方：知っている出どころを先に。知らないサイトだけのときは2つが近い数で合っているときだけ
assert.equal(pickEmp([{ url: "https://www.kawaguchicci.or.jp/x", title: "ルノン株式会社", desc: "従業員数 16名" }, { url: "https://job.mynavi.jp/27/pc/search/corp38445/outline.html", title: "ルノン(株)の会社概要", desc: "従業員: 130名" }]).n, 130);
assert.equal(pickEmp([{ url: "https://www.kawaguchicci.or.jp/x", title: "ルノン株式会社", desc: "従業員数 16名" }]), null);
assert.equal(pickEmp([{ url: "https://a.example.jp/x", title: "ルノン株式会社", desc: "従業員数 130名" }, { url: "https://b.example.jp/y", title: "ルノン株式会社", desc: "社員数 128名" }]).n, 130);
// 検索先に止められた（null）ときは「調べられなかった」（blocked）。0件はふつうの「見つからない」
const blk = await researchSize({ company: "株式会社テスト", have: {} }, { search: async () => null, gbiz: null, mynaviNow: false, site: async () => null });
assert.equal(blk.blocked, true);
// gBizINFO で従業員数が取れて、検索は止められた → 見つかった値は残し、採用人数はあとで調べ直す（partial）
const part = await researchSize({ company: "株式会社テスト", have: {} }, { search: async () => null, gbiz: async () => ({ employee_number: "231", corporate_number: "1" }), mynaviNow: false, site: async () => null });
assert.equal(part.emp.n, 231); assert.equal(part.blocked, false); assert.equal(part.partial, true);
const zero = await researchSize({ company: "株式会社テスト", have: {} }, { search: async () => [], gbiz: null, mynaviNow: false, site: async () => null });
assert.equal(zero.blocked, false);
// 夜の処理ではマイナビの企業ページは読まず、番号だけ返す（別の列で2分に1社ずつ読む）
const mn = await researchSize({ company: "ルノン株式会社", have: {} }, { gbiz: null, mynaviNow: false, site: async () => null, read: async () => { throw new Error("読まない"); },
  search: async () => [{ url: "https://job.mynavi.jp/27/pc/search/corp38445/outline.html", title: "ルノン(株)の会社概要", desc: "従業員: 130名" }] });
assert.equal(mn.mynaviId, "38445"); assert.equal(mn.emp.n, 130);
// 2026-12-14 検索を使わない調べ（検索の休み中・昼）：検索は聞かず、足りない値は wait（見つからないとは決めない）
let asked = 0;
const ns = await researchSize({ company: "株式会社テスト", have: {} }, { search: async () => { asked++; return []; }, gbiz: async () => ({ employee_number: "231", corporate_number: "1" }), mynaviNow: false, site: async () => null, noSearch: true });
assert.equal(asked, 0); assert.equal(ns.emp.n, 231); assert.equal(ns.wait, true); assert.ok(ns.tried.includes("検索に止められた（あとで調べ直す）"));
const ns0 = await researchSize({ company: "株式会社テスト", have: {} }, { gbiz: null, mynaviNow: false, site: async () => null, noSearch: true });
assert.equal(ns0.emp, null); assert.equal(ns0.wait, true); assert.equal(ns0.blocked, false);
// 公式サイトが分かっていれば検索より先に読み、従業員数が取れたら従業員数の検索はしない
const qs = [];
const sf = await researchSize({ company: "株式会社テスト", site: "https://test.example.jp", have: { hires: { n: -1 } } }, { search: async (q) => { qs.push(q); return []; }, gbiz: null, mynaviNow: false,
  site: async () => ({ n: 320, src: "公式サイト（会社概要）", url: "https://test.example.jp/company/" }) });
assert.equal(sf.emp.n, 320); assert.equal(qs.filter((q) => /従業員数/.test(q)).length, 0); assert.equal(sf.wait, false);
// マイナビの企業ページが分かっている会社は、検索なしでも待たない（別の列で読む）
const nm = await researchSize({ company: "株式会社テスト", mynaviUrl: "https://job.mynavi.jp/27/pc/search/corp38445/outline.html", have: { emp: { n: -1 } } }, { gbiz: null, mynaviNow: false, site: async () => null, noSearch: true });
assert.equal(nm.mynaviId, "38445"); assert.equal(nm.wait, false);
console.log("OK 読み取り");
// 重さ：読むページは最大 800KB。1ページの読み取り（3つの式）でサーバーを 50ms 以上止めない
const big = "会社概要 事業内容 ".repeat(50000) + " 従業員 844名 過去3年間の新卒採用者数（男女別） 2026年 13 名 9 名 22 名 採用予定人数 10名";
await perf("800KB のページから従業員数・採用人数を読む", () => { const r = [empFromText(big), plannedFromText(big), hiredFromMynavi(big)]; assert.equal(r[0], 844); return r; }, { ms: 300, block: 50 });

if (process.env.LIVE === "1") {
  const names = (process.env.NAMES || "ルノン株式会社,シチズンファインデバイス株式会社,株式会社タカゾノ,岐セン株式会社,株式会社ワキタ商会,株式会社美西,エムエスティ保険サービス株式会社,株式会社東洋商品研究所,ヤマハサウンドシステム株式会社,みどり産業株式会社,宝種苗株式会社,大阪ダイハツ販売株式会社,株式会社椿本マシナリー,矢崎ネットワークシステムズ株式会社,栃誠工機株式会社,ビッグボーン商事株式会社,株式会社ユービーエム,平和技研株式会社,CKD日機電装株式会社,環境整備株式会社").split(",");
  const keep = setInterval(() => {}, 1000);   // politeGet の待ちは unref なので、試験のプロセスが途中で終わらないように
  let e = 0, h = 0; const T0 = Date.now();
  for (const n of names) {
    const t0 = Date.now();
    const r = await researchSize({ company: n, have: {} }, { gbiz: null, mynaviNow: false });
    if (r.emp) e++; if (r.hires) h++;
    console.log(`${n}\t従業員 ${r.emp ? `${r.emp.n}（${r.emp.src} ${r.emp.url}）` : "-"}\t採用 ${r.hires ? r.hires.text : "-"}\t${((Date.now() - t0) / 1000).toFixed(1)}秒\t${r.tried.join(">")}`);
  }
  clearInterval(keep);
  console.log(`従業員数 ${e}/${names.length}・採用人数 ${h}/${names.length}・1社あたり ${((Date.now() - T0) / names.length / 1000).toFixed(1)}秒`);
}
