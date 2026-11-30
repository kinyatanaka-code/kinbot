// 利用ATSの推定の試験（kinbot-for-mochica src/core/ats/detect.test.ts を JS にしたもの）
// ATS未導入判定（エントリー動線の分類・detect.ts）の純ロジックテスト（ネット不要）。
//
// 移植元: ASUMO `tests/ats-detect.test.ts`（全件・入力と期待値は変えていない）。その元は saiyo_tantousha_poc `test/ats-detect.test.js`（eb2a6401）。入力と期待値は poc と同じ（＝契約）。
// cheerio を lib/ats/html.ts（正規表現の軽量な木）に置き換えたので、ここが通ることが
// 「DOM の書き直しで判定が変わっていない」ことの証拠になる。
//
// 移していないもの（poc の取得層・学習層のテスト。asumo はどちらも持たない）:
//   - collectEntryPages / pageRoleOf（probe-ats.js＝どのページを見に行くか）
//       … asumo は ATS のために新しいページを取りに行かない（lib/ats/observe.ts）。
//   - clusterFingerprints / normVendorLabel / stratify（learn-ats-fingerprints.js＝指紋の学習）
//       … 学習は BALES 22,892件のラベルが要るので poc に残し、成果物（lib/ats/fingerprints.json）だけ持ち込む。

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  atsTalkGuide,
  classifyEntryLink,
  detectEntryOnPage,
  isMediaHost,
  isSocialHost,
  registrableDomain,
  sameCompanyHost,
  summarizeAts } from "../server/mcats_detect.js";
import { FINGERPRINTS } from "../server/mcats_observe.js";

// 自前辞書の代わりにテスト用の最小辞書を使う（本番辞書に依存しない＝テストが環境で揺れない）。
const DICT = {
  hosts: {
    "vendor-a.jp": { host: "vendor-a.jp", side: "ats", vendor: "ベンダーA", companies: 12, level: 3 },
    "formsaas.jp": { host: "formsaas.jp", side: "diy", vendor: "", companies: 8, level: 3 },
  },
  scripts: { "vendor-b.com/mypage.js": { side: "ats", vendor: "ベンダーB", level: 2 } },
};
const sum = (html, opts = {}, ctx = {}) => {
  const d = detectEntryOnPage(html, { pageUrl: "https://acme.co.jp/recruit/", pageRole: "採用", dict: DICT, ...opts });
  return summarizeAts(d.signals, { pagesOk: 4, ...ctx });
};

describe("ドメイン同一性", () => {
  test("registrableDomain が co.jp の2段TLDを正しく畳む", () => {
    assert.equal(registrableDomain("recruit.acme.co.jp"), "acme.co.jp");
    assert.equal(registrableDomain("www.acme.com"), "acme.com");
    assert.equal(registrableDomain("job.vendor-a.jp"), "vendor-a.jp");
  });
  test("sameCompanyHost がサブドメイン差を同一企業とみなす", () => {
    assert.equal(sameCompanyHost("recruit.acme.co.jp", "www.acme.co.jp"), true);
    assert.equal(sameCompanyHost("vendor-a.jp", "acme.co.jp"), false);
  });
});

describe("リンク単体の分類", () => {
  test("Googleフォーム → google_form", () => {
    const c = classifyEntryLink("https://docs.google.com/forms/d/e/1FAIpQL/viewform", { baseHost: "acme.co.jp" });
    assert.equal(c?.entry_type, "google_form");
    assert.equal(c?.level, 3);
    assert.equal(classifyEntryLink("https://forms.gle/abc123", { baseHost: "acme.co.jp" })?.entry_type, "google_form");
  });
  test("mailto → mail_direct / tel → phone_only", () => {
    assert.equal(classifyEntryLink("mailto:saiyo@acme.co.jp", {})?.entry_type, "mail_direct");
    assert.equal(classifyEntryLink("tel:03-1234-5678", {})?.entry_type, "phone_only");
    assert.equal(classifyEntryLink("mailto:", {}), null);
  });
  test("エントリーシートPDFだけを pdf_download にする", () => {
    const es = classifyEntryLink("/recruit/entrysheet.pdf", { baseHost: "acme.co.jp", anchor: "エントリーシートをダウンロード" });
    assert.equal(es?.entry_type, "pdf_download");
    // 会社案内PDFは動線ではない
    assert.equal(classifyEntryLink("/ir/report2026.pdf", { baseHost: "acme.co.jp", anchor: "決算資料" }), null);
  });
  test("媒体は media_only / 自社ドメインは own_form", () => {
    assert.equal(classifyEntryLink("https://job.mynavi.jp/28/pc/corpinfo/", { baseHost: "acme.co.jp" })?.entry_type, "media_only");
    assert.equal(classifyEntryLink("https://recruit.acme.co.jp/entry/", { baseHost: "www.acme.co.jp", entryCtx: true })?.entry_type, "own_form");
  });
  test("エントリー文脈の無い内部リンクは動線にしない（own_form の暴発防止）", () => {
    // これを許すと1ページ100件超の own_form が湧く（実サイトで確認済み）
    assert.equal(classifyEntryLink("/company/history.html", { baseHost: "acme.co.jp", entryCtx: false }), null);
  });
  test("辞書ヒットで ats_vendor / diy を出し分ける", () => {
    const a = classifyEntryLink("https://job.vendor-a.jp/acme/entry", { baseHost: "acme.co.jp", dict: DICT });
    assert.equal(a?.entry_type, "ats_vendor");
    assert.equal(a?.side, "ats");
    assert.equal(a?.vendor, "ベンダーA");
    const b = classifyEntryLink("https://formsaas.jp/f/xyz", { baseHost: "acme.co.jp", dict: DICT });
    assert.equal(b?.entry_type, "generic_form", "フォームSaaSはATS扱いしない（未導入側）");
    assert.equal(b?.side, "diy");
  });
  test("辞書に無い外部ホストは level2 の unknown に留める", () => {
    const c = classifyEntryLink("https://unknown-host.example/entry", { baseHost: "acme.co.jp", dict: DICT });
    assert.equal(c?.entry_type, "ats_vendor");
    assert.equal(c?.side, "unknown");
    assert.equal(c?.level, 2);
  });
  test("SNS/解析は動線として拾わない", () => {
    assert.equal(classifyEntryLink("https://twitter.com/acme", { baseHost: "acme.co.jp" }), null);
    assert.equal(classifyEntryLink("https://www.googletagmanager.com/gtm.js", { baseHost: "acme.co.jp" }), null);
    assert.equal(isSocialHost("www.instagram.com"), true);
    assert.equal(isMediaHost("job.mynavi.jp"), true);
    assert.equal(isMediaHost("recruit.acme.co.jp"), false);
  });
});

describe("ページ判定: 未導入の各型", () => {
  test("Googleフォーム導線 → 未導入 / google_form", () => {
    const r = sum(`<html><body><main>
    <h1>2028年卒 新卒採用</h1>
    <p>エントリーは下記フォームよりお願いします。</p>
    <a href="https://docs.google.com/forms/d/e/1FAIpQLSxxxx/viewform">エントリーフォームはこちら</a>
  </main></body></html>`);
    assert.equal(r.ATS判定, "未導入");
    assert.equal(r.entry_type, "google_form");
    assert.equal(r.重症度, 4);
    assert.ok(r.確度 >= 70, `確度=${r.確度}`);
  });
  test("メール直記載（本文のみ・リンク無し） → 未導入 / mail_direct", () => {
    const r = sum(`<html><body><section>
    <h2>新卒採用エントリー</h2>
    <p>ご応募は採用担当 saiyo@acme.co.jp までメールにてお願いいたします。</p>
  </section></body></html>`);
    assert.equal(r.ATS判定, "未導入");
    assert.equal(r.entry_type, "mail_direct");
  });
  test("エントリーシートPDF → 未導入 / pdf_download（最重症）", () => {
    const r = sum(`<html><body><div class="entry">
    <h2>応募方法</h2>
    <a href="/recruit/es2028.pdf">エントリーシート（PDF）をダウンロード</a>
    <p>ご記入の上、郵送してください。</p>
  </div></body></html>`);
    assert.equal(r.entry_type, "pdf_download");
    assert.equal(r.重症度, 5);
  });
  test("説明会予約が電話のみ → 未導入 / phone_only", () => {
    const r = sum(`<html><body><div>
    <h2>会社説明会のご予約</h2>
    <p>説明会のご予約は お電話（03-1234-5678）にて受け付けております。</p>
  </div></body></html>`);
    assert.equal(r.entry_type, "phone_only");
    assert.equal(r.重症度, 5);
  });
  test("お知らせ欄の代表電話は phone_only にしない（受付動詞が番号の近くに要る）", () => {
    // 実測の誤検出: 採用ページのニュース欄に日付と代表電話が並んでいるだけの社を phone_only にしていた
    const r = sum(`<html><body><section>
    <h2>エントリー受付について</h2>
    <p>お知らせ 2026年07月07日 【展示会を開催中です】 2026年07月03日 【カタログが新しくなりました】
    本社 03-1234-5678 お知らせ一覧 募集要項 現在募集は行っておりません</p>
  </section></body></html>`);
    assert.notEqual(r.entry_type, "phone_only", "根拠: " + r.根拠);
  });
  test("電話は他の動線があれば主動線にしない（どのページにも電話はある）", () => {
    const r = sum(`<html><body>
    <p>説明会のご予約はお電話 03-1234-5678 まで</p>
    <a href="https://docs.google.com/forms/d/e/1FAI/viewform">エントリーはこちら</a>
  </body></html>`);
    assert.equal(r.entry_type, "google_form");
    assert.ok(/電話のみ/.test(r.動線内訳), "内訳には電話も残る: " + r.動線内訳);
  });
  test("媒体リンクしか無い → 未導入 / media_only", () => {
    const r = sum(`<html><body><div>
    <h2>採用情報</h2>
    <a href="https://job.mynavi.jp/28/pc/search/corp123/outline.html">マイナビ2028のエントリーページへ</a>
  </div></body></html>`);
    assert.equal(r.ATS判定, "未導入");
    assert.equal(r.entry_type, "media_only");
  });
});

describe("ページ判定: 導入済（除外）", () => {
  test("辞書確定ベンダーへ遷移 → 導入済（除外）", () => {
    const r = sum(`<html><body><div>
    <a href="https://job.vendor-a.jp/acme/entry/">新卒エントリー（マイページ登録）</a>
  </div></body></html>`);
    assert.equal(r.ATS判定, "導入済");
    assert.equal(r.entry_type, "ats_vendor");
    assert.equal(r.ベンダー, "ベンダーA");
    assert.equal(r.重症度, 0);
  });
  test("ベンダーJSの読み込みだけでも導入済の傍証になる（採用面のみ）", () => {
    const r = sum(`<html><head><script src="https://vendor-b.com/mypage.js"></script></head>
    <body><a href="/recruit/entry/">エントリー</a></body></html>`);
    assert.equal(r.ATS判定, "導入済");
    assert.equal(r.ベンダー, "ベンダーB");
  });
  test("辞書に無い外部ホストは「要確認」で止める（未導入と誤って言い切らない）", () => {
    const r = sum('<html><body><a href="https://unknown-ats.example/acme/entry">エントリーはこちら</a></body></html>');
    assert.equal(r.ATS判定, "要確認");
    assert.ok(/辞書/.test(r.根拠), r.根拠);
  });
  test("ベンダー導線と手作業導線が同居したら導入済を優先（誤って架電しない）", () => {
    const r = sum(`<html><body>
    <a href="mailto:saiyo@acme.co.jp">お問い合わせ・エントリーはこちら</a>
    <a href="https://job.vendor-a.jp/acme/entry/">新卒エントリー</a>
  </body></html>`);
    assert.equal(r.ATS判定, "導入済");
  });
});

describe("フォーム送信先", () => {
  test("自社ドメインへPOSTするエントリーフォーム → own_form(level3)", () => {
    const r = sum(`<html><body><form action="/recruit/entry/confirm.php" method="post">
    <h2>エントリーフォーム</h2><input name="name"><button>応募する</button>
  </form></body></html>`);
    assert.equal(r.ATS判定, "未導入");
    assert.equal(r.entry_type, "own_form");
  });
  test("検索フォームはエントリー動線として拾わない", () => {
    const d = detectEntryOnPage('<html><body><form action="/search"><input name="q"><button>検索</button></form></body></html>', {
      pageUrl: "https://acme.co.jp/", pageRole: "トップ", dict: DICT,
    });
    assert.equal(d.signals.filter((s) => s.source === "form").length, 0);
  });
});

describe("取得できなかった時", () => {
  test("1ページも取れなければ「不明」（未導入と言い切らない）", () => {
    const r = summarizeAts([], { pagesOk: 0 });
    assert.equal(r.ATS判定, "不明");
    assert.equal(r.確度, 0);
  });
  test("取れたが動線ゼロなら「不明」（確度は低いまま）", () => {
    const r = sum("<html><body><p>当社は〇〇を製造しています。</p></body></html>");
    assert.equal(r.ATS判定, "不明");
    assert.ok(r.確度 <= 45, `確度=${r.確度}`);
  });
});

describe("トーク指針", () => {
  test("atsTalkGuide が entry_type ごとに違う入口を返す", () => {
    assert.match(atsTalkGuide("未導入", "pdf_download", ""), /手作業|最重症/);
    assert.match(atsTalkGuide("未導入", "phone_only", ""), /夜間|取りこぼ/);
    assert.match(atsTalkGuide("導入済", "ats_vendor", "ベンダーA"), /除外|乗り換え/);
  });
});

// ── asumo で足した凍結 ──────────────────────────────────────────
describe("指紋辞書（poc の成果物）", () => {
  test("版・生成日・出所コミットを持つ", () => {
    assert.equal(typeof FINGERPRINTS.version, "number");
    assert.equal(typeof FINGERPRINTS.generatedAt, "string");
    assert.match(FINGERPRINTS.source.commit, /^[0-9a-f]{40}$/);
    assert.equal(FINGERPRINTS.source.repo, "saiyo_tantousha_poc");
    assert.ok(FINGERPRINTS.hosts && typeof FINGERPRINTS.hosts === "object");
  });
  test("辞書に無い外部ホストは本番辞書でも「要確認」止まり（未導入と言い切らない）", () => {
    const d = detectEntryOnPage('<html><body><a href="https://unknown-ats.example/acme/entry">エントリーはこちら</a></body></html>', {
      pageUrl: "https://acme.co.jp/recruit/", pageRole: "採用", dict: FINGERPRINTS,
    });
    assert.notEqual(summarizeAts(d.signals, { pagesOk: 4 }).ATS判定, "未導入");
  });
});

describe("HTMLの書き直し（cheerio → lib/ats/html.ts）で崩れやすい所", () => {
  test("フッター内のリンクはアンカー文言だけを文脈にする（祖先の class を読む）", () => {
    const d = detectEntryOnPage(`<html><body><div class="l-footer"><ul><li>
      <a href="https://unknown-host.example/x">リンク</a></li></ul><p>エントリーはこちらから受け付けています</p></div></body></html>`, {
      pageUrl: "https://acme.co.jp/recruit/", pageRole: "採用", dict: DICT,
    });
    const s = d.signals.find((x) => x.host === "unknown-host.example");
    assert.ok(s, "外部リンクは証跡として残る");
    assert.equal(s.footer, true);
    assert.equal(s.entry_ctx, false, "フッターの周辺文言でエントリー文脈にしない");
  });
  test("コメントアウトされた導線・script の中の文字は拾わない", () => {
    const r = sum(`<html><body><!-- <a href="https://docs.google.com/forms/d/e/OLD/viewform">旧エントリー</a> -->
      <script>var s = "saiyo@acme.co.jp エントリー";</script><p>会社概要</p></body></html>`);
    assert.equal(r.ATS判定, "不明");
  });
});
