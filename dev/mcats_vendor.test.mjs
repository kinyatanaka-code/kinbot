// 利用ATSの推定の試験（kinbot-for-mochica src/core/ats/vendor.test.ts を JS にしたもの）
// vendor.ts（エントリーURL → 利用ATS）のテスト。
//
// 移植元: ASUMO `tests/ats-vendor.test.ts`（全件・入力と期待値は変えていない）。
// その元は saiyo_tantousha_poc `test/ats.test.js`（eb2a6401）。入力と期待値は poc と同じ（＝契約）。
// 移していないもの:
//   [7] CLI（enrich-ats.js）の列自動検出・出力列 … asumo は CSV の CLI を持たない。
//       「URLだけで新卒の証拠まで取れたら確定（確度1.00）」は scope.test.ts の
//       scanCompany 手順0 で同じ入力（job.axol.jp/27/…）を凍結している。
//
// 押さえるべき点:
//   1) 実例URL（career-cloud.asia → 採用一括かんりくん、axol → AOL、hrmos → HRMOS）
//   2) サブドメイン一致は可・部分文字列一致は不可（career-cloud.asia.evil.com を誤検知しない）
//   3) 自社ドメインにフォームを埋め込む構成（iframe/script）をHTMLから拾えること
//   4) 種別の優先（ATS > フォーム > 媒体）。媒体リンクが同居してもATSを主判定にする
//   5) 汎用フォーム/媒体のみ＝ATS未導入シグナルとして営業メモに出ること

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { detectAts, detectAtsByHtml, detectAtsByUrl, hostMatches, normalizeAtsName, registry, salesHint } from "../server/mcats_vendor.js";
import { crmCompare } from "../server/mcats_scan.js";

describe("[1] エントリーURLからのベンダー判定", () => {
  test("career-cloud.asia → 採用一括かんりくん", () => {
    const k = detectAts("https://www.career-cloud.asia/27/form/entry?id=16849397703997");
    assert.equal(k.name, "採用一括かんりくん");
    assert.equal(k.vendor, "HRクラウド株式会社");
    assert.equal(k.kind, "ats");
    assert.ok(k.confidence >= 0.9);
  });
  test("各ベンダーのホスト", () => {
    assert.equal(detectAts("https://job.axol.jp/27/s/example/entry").id, "aol");
    assert.equal(detectAts("https://mail.axol.jp/x").id, "aol", "サブドメイン一致");
    assert.equal(detectAts("https://hrmos.co/pages/example/jobs/1234").id, "hrmos");
    assert.equal(detectAts("https://example.sonar-ats.jp/entry").id, "sonar");
    assert.equal(detectAts("https://job.i-web.jp/example/").id, "iweb");
    assert.equal(detectAts("https://ats.jobcan.jp/entry/xxx").id, "jobcan");
  });
  test("mochica.jp → MOCHICA（自社フラグ）", () => {
    assert.equal(detectAts("https://mochica.jp/entry/abc").id, "mochica");
    assert.equal(detectAts("https://mochica.jp/entry/abc").own, true);
  });
  test("スキーム省略・大文字ホストも判定できる", () => {
    assert.equal(detectAts("career-cloud.asia/27/form/entry").id, "kanrikun");
    assert.equal(detectAts("HTTPS://JOB.AXOL.JP/27/s/x").id, "aol");
  });
});

describe("[2] 誤検知の防止", () => {
  test("部分文字列・似た別ドメインは一致しない", () => {
    assert.equal(detectAtsByUrl("https://career-cloud.asia.evil.com/x"), null);
    assert.equal(detectAtsByUrl("https://notcareer-cloud.asia/x"), null);
  });
  test("hostMatches は `.` 境界を必須にする", () => {
    assert.ok(hostMatches("axol.jp", "axol.jp"));
    assert.ok(hostMatches("job.axol.jp", "axol.jp"));
    assert.ok(!hostMatches("myaxol.jp", "axol.jp"));
    assert.ok(!hostMatches("axol.jp.evil.com", "axol.jp"));
  });
  test("空URL・非URL・未登録の自社ドメインは判定不能", () => {
    assert.equal(detectAts("").found, false);
    assert.equal(detectAts("担当者に確認").found, false);
    assert.equal(detectAts("https://example.co.jp/recruit/entry/").found, false);
  });
});

describe("[3] HTML埋め込みからの判定", () => {
  test("iframe埋め込みのsonarを検出（確度はURL一致より低い）", () => {
    const html = '<html><body><h1>エントリー</h1><iframe src="https://example.sonar-ats.jp/form/abc"></iframe></body></html>';
    const e = detectAts("https://example.co.jp/recruit/entry/", { html });
    assert.equal(e.id, "sonar");
    assert.equal(e.source, "embed");
    assert.ok(e.confidence < 0.95 && e.confidence >= 0.7);
  });
  test("プロトコル相対のscript・form action からも拾う", () => {
    assert.equal(detectAts("https://example.co.jp/", { html: '<script src="//career-cloud.asia/js/form.js"></script>' }).id, "kanrikun");
    assert.equal(detectAts("https://example.co.jp/", { html: '<form action="https://job.axol.jp/27/s/x/entry" method="post"></form>' }).id, "aol");
  });
  test("自ホストへの参照・相対URLは使わない", () => {
    assert.equal(detectAtsByHtml('<a href="https://example.co.jp/a">a</a>', "https://example.co.jp/").length, 0);
    assert.equal(detectAtsByHtml('<iframe src="/form/entry"></iframe>', "https://example.co.jp/").length, 0);
  });
  test("マーカー（Contact Form 7）を拾う・確度は埋め込みより低い", () => {
    const html = '<div class="wpcf7 wpcf7-form"><input name="your-name"></div>';
    const d = detectAts("https://example.co.jp/entry/", { html });
    assert.equal(d.id, "wpcf7");
    assert.ok(d.confidence < 0.85);
  });
});

describe("[4] リダイレクトと優先順位", () => {
  test("リダイレクト先で判定", () => {
    const r = detectAts("https://example.co.jp/entry", { finalUrl: "https://job.axol.jp/28/s/x/entry" });
    assert.equal(r.id, "aol");
    assert.equal(r.source, "redirect");
  });
  test("ATSが媒体より優先され、媒体は併用として残る", () => {
    const mixed = detectAts("https://example.co.jp/recruit/", {
      html: '<iframe src="https://example.sonar-ats.jp/f/1"></iframe><a href="https://job.mynavi.jp/27/pc/">マイナビ</a>',
    });
    assert.equal(mixed.id, "sonar");
    assert.ok(mixed.others.some((o) => o.id === "mynavi"));
  });
  test("リクナビは媒体・Googleフォームは汎用フォーム", () => {
    assert.equal(detectAts("https://job.rikunabi.com/2027/company/r1234/").kind, "media");
    assert.equal(detectAts("https://docs.google.com/forms/d/e/xxxx/viewform").id, "google-forms");
    assert.equal(detectAtsByUrl("https://docs.google.com/spreadsheets/d/x"), null, "docs.google.com でもフォーム以外は不一致");
  });
});

describe("[5] 営業メモ", () => {
  test("種別ごとの一言", () => {
    assert.match(salesHint(detectAts("https://example.sonar-ats.jp/e")), /リプレイス/);
    assert.match(salesHint(detectAts("https://mochica.jp/e")), /既存顧客/);
    assert.match(salesHint(detectAts("https://form.run/@example")), /新規導入/);
    assert.match(salesHint(detectAts("https://job.rikunabi.com/2027/company/r1/")), /未導入/);
    assert.match(salesHint(detectAts("https://example.co.jp/")), /目視/);
  });
});

describe("[6] ベンダー定義の健全性", () => {
  const reg = registry();
  test("IDに重複が無く、種別が想定内", () => {
    const ids = new Set();
    for (const v of reg) {
      assert.ok(!ids.has(v.id), `ID重複: ${v.id}`);
      ids.add(v.id);
      assert.ok(["ats", "media", "form", "sns"].includes(v.kind), `${v.id}:${v.kind}`);
    }
    assert.ok(["kanrikun", "aol", "hrmos", "iweb", "sonar", "jobcan", "mochica"].every((id) => ids.has(id)));
  });
  test("1ホストが複数ベンダーに割り当てられていない（判定が非決定になるため）", () => {
    const owner = new Map();
    for (const v of reg) {
      for (const h of v.hosts || []) {
        assert.ok(!owner.has(h) || owner.get(h) === v.id, `${h}: ${owner.get(h)} vs ${v.id}`);
        owner.set(h, v.id);
      }
    }
  });
});

// BALESの「カスタム情報：利用中ATS」（asumo ではヒアリングの recruit.ats）は自由入力。
// ここが割れるとツール別の集計が分裂する。
describe("[8] CRM表記の名寄せ（normalizeAtsName）", () => {
  test("表記ゆれを同じツールに寄せる", () => {
    assert.equal(normalizeAtsName("sonarATS").name, "sonar ATS");
    assert.equal(normalizeAtsName("SONAR").id, normalizeAtsName("sonarATS").id);
    assert.equal(normalizeAtsName("管理くん").name, "採用一括かんりくん");
    assert.equal(normalizeAtsName("採用一括かんりくん").id, normalizeAtsName("管理くん").id);
    assert.equal(normalizeAtsName("管理君").id, "kanrikun");
    assert.equal(normalizeAtsName("AOL").id, "aol");
    assert.equal(normalizeAtsName("i-web").id, normalizeAtsName("iweb").id);
    assert.equal(normalizeAtsName("HARMOS").id, "hrmos");
    assert.equal(normalizeAtsName("キャリタスコンタクト").name, "キャリタスContact");
    assert.equal(normalizeAtsName("ＨＲＭＯＳ").id, "hrmos", "全角英字も正規化");
    assert.equal(normalizeAtsName("  ジョブカン  ").id, "jobcan", "前後空白を無視");
    assert.equal(normalizeAtsName("管理くん").vendor, "HRクラウド株式会社");
    assert.equal(normalizeAtsName("MOCHICA").own, true);
  });
  test("無し・空", () => {
    assert.equal(normalizeAtsName("無し").status, "none");
    assert.equal(normalizeAtsName("なし").status, "none");
    assert.equal(normalizeAtsName("").status, "empty");
  });
  test("未登録の製品名は原文を保持する（勝手にベンダーを推測しない）", () => {
    const unk = normalizeAtsName("HRPRIME");
    assert.equal(unk.status, "unknown");
    assert.equal(unk.name, "HRPRIME");
    assert.equal(unk.vendor, "");
    assert.equal(normalizeAtsName("HRPRIME").id, normalizeAtsName("hrprime").id);
    assert.notEqual(normalizeAtsName("HRPRIME").id, normalizeAtsName("らくるーと").id);
  });
});

// 媒体リンク（マイナビ等）はATSの証拠にならない。ここを緩めるとCRM更新の判断を誤らせる。
describe("[9] CRM値とURL判定の突合（crmCompare）", () => {
  test("一致・不一致・無しとの食い違い", () => {
    assert.equal(crmCompare("sonarATS", "sonar ATS", "ats"), "一致");
    assert.match(crmCompare("i-web", "sonar ATS", "ats"), /^要確認：不一致/);
    assert.match(crmCompare("無し", "採用一括かんりくん", "ats"), /^要確認/);
  });
  test("媒体のみは不一致・要確認にしない", () => {
    assert.doesNotMatch(crmCompare("無し", "マイナビ", "media"), /要確認/);
    assert.doesNotMatch(crmCompare("i-web", "マイナビ", "media"), /不一致/);
  });
  test("CRM未記入・検出なし", () => {
    assert.match(crmCompare("", "HRMOS採用（ハーモス）", "ats"), /確認/);
    assert.equal(crmCompare("", "", ""), "");
    assert.equal(crmCompare("無し", "", ""), "CRM「無し」・新卒ATSは未確認");
    assert.equal(crmCompare("sonarATS", "", ""), "CRMのみ（新卒での利用は未確認）");
  });
});
