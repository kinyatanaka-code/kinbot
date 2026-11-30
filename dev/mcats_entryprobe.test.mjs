// 利用ATSの推定の試験（kinbot-for-mochica src/core/ats/entry-probe.test.ts を JS にしたもの）
// エントリー画面（応募画面）からの ATS 判定（ASUMO 2026-10-07 追加分）のテスト。
//
// 移植元: ASUMO `tests/ats-entry-probe.test.ts`。
//   [1]〜[5] は入力と期待値をそのまま移した。
//   [6] は DB 保存（lib/ats/probe.ts の probeAndRecord・atsProbeTargets）を除き、判断の部分だけを
//       scanCompanyAts（company.ts）＋ toSfAtsValue で凍結し直した（入力の SITE は同じ）。
//   [7] 競合バッティングの印（lib/competitor-signal・competitor-battle）は移していない（このモジュールの外）。
//
// 凍結すること:
//   [1] 応募画面の実ホスト（snar.jp・i-webs.jp・jposting.net・n-ats.hrmos.co・arwrk.net …）を ATS と判定する
//       ＝旧定義は製品サイトのドメインしか持たず、応募画面を1社も ATS と読めていなかった
//   [2] テナントのサブドメイン直下は応募画面（ベンダー本体ではない）。HERP の /v1/ もテナント
//   [3] ゲートの語彙: 全角数字の卒年・「2027年新卒」を読む／「2025年新卒入社」は読まない／
//       新卒と中途が並ぶ応募画面は「中途用」と言い切らず要確認／n-ats は着地だけで新卒の証拠
//   [4] 画面の作り（独自ドメインで動く ATS）は企業の外のページにだけ当てる
//   [5] 1社の判定（scanCompany）: 自社 /entry → ATS へ転送された応募画面で確定／媒体へは降りない／
//       別ドメインの採用サイトへ1段行く
//   [6] 確定したATS名だけ書く／トップが採用ページとして入っていても採用ページを探しに行く

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  detectAtsByUrl,
  detectAtsPlatform,
  isNewGradProductHost,
  isVendorOwnPage } from "../server/mcats_vendor.js";
import { GRADE, cycleScore, extractGradYears, gradeEvidence } from "../server/mcats_scope.js";
import { landedAtsRef, scanCompany, worthDescending } from "../server/mcats_scan.js";
import { scanCompanyAts, startOf } from "../server/mcats_company.js";
import { toSfAtsValue } from "../server/mcats_sfpick.js";

const NOW = new Date("2026-10-07T00:00:00+09:00");

/** 決まったページだけを返す取得係（ネットワークに出ない）。呼ばれたURLを記録する。 */
function fakeFetcher(pages) {
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    const p = pages[url];
    if (p === undefined) return { err: "not-found" };
    return typeof p === "string" ? { html: p, finalUrl: url } : p;
  };
  return { get, calls };
}

describe("[1] 応募画面の実ホスト", () => {
  test("各ATSの応募画面を判定できる", () => {
    assert.equal(detectAtsByUrl("https://acme-recruit.snar.jp/index.aspx")?.id, "sonar");
    assert.equal(detectAtsByUrl("https://mypage.3010.i-webs.jp/acme2028/")?.id, "iweb");
    assert.equal(detectAtsByUrl("https://mypage.1170.i-web.jpn.com/acme2021/")?.id, "iweb");
    assert.equal(detectAtsByUrl("https://jsf.jposting.net/acme/mypage/signup.php")?.id, "jobsuite");
    assert.equal(detectAtsByUrl("https://public.n-ats.hrmos.co/acme/jobs/1")?.id, "hrmos");
    assert.equal(detectAtsByUrl("https://arwrk.net/recruit/acme")?.id, "airwork");
    assert.equal(detectAtsByUrl("https://www.e2r.jp/ja/acme2028/")?.id, "e2r");
    assert.equal(detectAtsByUrl("https://ats-entry.hito-link.jp/sites/acme/matter/matters")?.id, "hito-link");
    assert.equal(detectAtsByUrl("https://forms.office.com/r/abc")?.kind, "form");
  });
  test("n-ats だけが新卒専用のホスト（hrmos.co/pages は中途にも使う）", () => {
    assert.ok(isNewGradProductHost("https://public.n-ats.hrmos.co/acme/jobs/1"));
    assert.ok(!isNewGradProductHost("https://hrmos.co/pages/acme/jobs"));
    assert.ok(!isNewGradProductHost("https://acme.snar.jp/"));
  });
});

describe("[2] テナントかベンダー本体か", () => {
  test("テナントのサブドメインは直下でも応募画面", () => {
    assert.ok(!isVendorOwnPage("https://acme-recruit.snar.jp/"), "<企業>.snar.jp/ は応募画面");
    assert.ok(isVendorOwnPage("https://snar.jp/"), "素のドメインは本体");
    assert.ok(isVendorOwnPage("https://www.sonar-ats.jp/"), "www は本体");
    assert.ok(isVendorOwnPage("https://blog.sonar-ats.jp/x"), "blog. 等はベンダーのサイト");
  });
  test("HERP の /v1/ と n-ats の形はテナント", () => {
    assert.ok(!isVendorOwnPage("https://herp.careers/v1/acme/abc"));
    assert.ok(!isVendorOwnPage("https://public.n-ats.hrmos.co/acme/events/1"));
    assert.ok(isVendorOwnPage("https://hrmos.co/ats/"), "製品ページは本体のまま");
  });
});

describe("[3] ゲートの語彙", () => {
  const ats = (url, text) =>
    gradeEvidence({ kind: "ats", source: "link", atsUrl: url, linkContext: "", atsPageText: text, now: NOW });

  test("全角数字の卒年を読む（２０２７年卒）", () => {
    assert.equal(cycleScore("【新卒】マイページ登録申込・２０２７年卒対象", NOW), 3);
    assert.deepEqual(extractGradYears({ text: "２０２８年卒の方", now: NOW }), ["28"]);
  });
  test("「2027年新卒」「28新卒」「2028年度新卒」を卒年として読む", () => {
    assert.equal(cycleScore("2027年新卒採用", NOW), 3);
    assert.equal(cycleScore("【28新卒採用】営業", NOW), 3);
    assert.deepEqual(extractGradYears({ text: "2028年度新卒採用", now: NOW }), ["28"]);
  });
  test("「2025年新卒入社の先輩」は卒年にしない（社員紹介＝過去の入社年）", () => {
    assert.equal(cycleScore("2025年新卒入社の先輩が活躍しています", NOW), 0);
  });
  test("新卒と中途が並ぶ応募画面は中途用にしない（要確認）", () => {
    const g = ats("https://acme-recruit.snar.jp/index.aspx", "▼ 新卒採用 キャリア採用 職種一覧 総合職 一般職");
    assert.equal(g.grade, GRADE.REVIEW);
  });
  test("中途だけの画面は従来どおり中途用（職種名の「新卒採用担当」は新卒の証拠にしない）", () => {
    assert.equal(ats("https://acme-recruit.snar.jp/index.aspx", "キャリア採用 経験者採用 職務経歴書").grade, GRADE.CHUTO);
    assert.equal(ats("https://hrmos.co/pages/acme/jobs", "新卒採用担当（中途） 経験者採用 職務経歴書").grade, GRADE.CHUTO);
  });
  test("n-ats は本文が読めなくても（JS描画）着地だけで確定", () => {
    const g = gradeEvidence({ kind: "ats", source: "link", atsUrl: "https://public.n-ats.hrmos.co/acme/jobs/1", linkContext: "エントリー", atsPageText: "", now: NOW });
    assert.equal(g.grade, GRADE.CONFIRMED);
  });
  test("応募画面の本文に卒年があれば確定・製品名の文字列だけなら要確認のまま", () => {
    assert.equal(ats("https://mypage.3010.i-webs.jp/acme/", "株式会社アクメ 2028新卒採用マイページ ログイン").grade, GRADE.CONFIRMED);
    assert.equal(gradeEvidence({ kind: "ats", source: "marker", atsUrl: "", linkContext: "sonar ATS", now: NOW }).grade, GRADE.REVIEW);
  });
});

describe("[4] 画面の作り（独自ドメインで動く ATS）", () => {
  const IWEB = `<html><head><script src="http://css3-mediaqueries-js.googlecode.com/svn/trunk/css3-mediaqueries.js"></script></head>
    <body><script type='text/javascript'><!-- if (clientType == "SP") { } --></script>アクメ 2028 マイページ ログイン</body></html>`;
  test("i-web のテンプレートを独自ドメインでも見分ける", () => {
    const h = detectAtsPlatform(IWEB, "https://acme.saiyo.jp/2028/");
    assert.equal(h?.id, "iweb");
    assert.equal(h?.source, "page");
  });
  test("独自ドメインの応募画面はドメイン直下でもベンダー本体扱いしない", () => {
    const g = gradeEvidence({ kind: "ats", source: "page", atsUrl: "https://recruit-acme.example.jp/", linkContext: "", atsPageText: "2028年卒 新卒採用マイページ", now: NOW });
    assert.equal(g.grade, GRADE.CONFIRMED);
  });
  test("企業自身のドメインのページには当てない（自社ページがATSの部品を借りているだけ）", () => {
    assert.equal(landedAtsRef("https://www.acme.co.jp/recruit/", IWEB, { url: "https://www.acme.co.jp/recruit/", context: "" }, "acme.co.jp"), null);
    assert.equal(landedAtsRef("https://acme.saiyo.jp/2028/", IWEB, { url: "https://www.acme.co.jp/entry/", context: "" }, "acme.co.jp")?.det.id, "iweb");
  });
  test("媒体・SNS・汎用フォーム・PDF には降りない", () => {
    assert.ok(!worthDescending("https://job.mynavi.jp/27/pc/search/corp1/outline.html"));
    assert.ok(!worthDescending("https://www.instagram.com/acme/"));
    assert.ok(!worthDescending("https://forms.gle/abc"));
    assert.ok(!worthDescending("https://www.acme.co.jp/entry.pdf"));
    assert.ok(worthDescending("https://www.acme.co.jp/entry/"));
    assert.ok(worthDescending("https://acme-recruit.snar.jp/"));
  });
});

describe("[5] 1社の判定（scanCompany）", () => {
  test("自社の /entry から ATS へ転送された応募画面で確定する", async () => {
    const { get } = fakeFetcher({
      "https://www.acme.co.jp/recruit/": `<html><body><h2>採用情報</h2><a href="/recruit/entry/">ENTRY</a></body></html>`,
      "https://www.acme.co.jp/recruit/entry/": { html: "<html><body>【2027卒】新卒採用 マイページ登録</body></html>", finalUrl: "https://acme-recruit.snar.jp/index.aspx" },
    });
    const r = await scanCompany({ name: "acme", host: "www.acme.co.jp", url: "https://www.acme.co.jp/", recruit: "https://www.acme.co.jp/recruit/" }, get, { now: NOW });
    assert.equal(r.grade, GRADE.CONFIRMED);
    assert.equal(r.confirmed?.id, "sonar");
    assert.match(r.trail, /応募画面確認/);
    assert.deepEqual(r.years, ["27"]);
  });
  test("媒体のエントリーリンクには降りない（Crawl-delay 120秒の媒体で1社の持ち時間を使い切らない）", async () => {
    const { get, calls } = fakeFetcher({
      "https://www.acme.co.jp/recruit/": `<html><body><a href="https://job.mynavi.jp/27/pc/search/corp1/outline.html">マイナビからエントリー</a></body></html>`,
    });
    await scanCompany({ name: "acme", host: "www.acme.co.jp", url: "https://www.acme.co.jp/", recruit: "https://www.acme.co.jp/recruit/" }, get, { now: NOW });
    assert.ok(!calls.some((u) => u.includes("mynavi")), calls.join(" "));
  });
  test("自社に採用ページが無ければ、別ドメインの採用サイトへ1段行く", async () => {
    const { get, calls } = fakeFetcher({
      "https://www.acme.co.jp/": `<html><body><a href="https://acme.saiyo-site.example.com/">採用情報</a></body></html>`,
      "https://acme.saiyo-site.example.com/": `<html><body><a href="https://mypage.3010.i-webs.jp/acme2028/">2028新卒 エントリー</a></body></html>`,
    });
    const r = await scanCompany({ name: "acme", host: "www.acme.co.jp", url: "https://www.acme.co.jp/" }, get, { now: NOW });
    assert.ok(calls.includes("https://acme.saiyo-site.example.com/"));
    assert.equal(r.confirmed?.id, "iweb", `${r.grade} ${r.reason}`);
  });
});

const SITE = {
  "https://www.acme.co.jp/": `<html><body><a href="/recruit/">採用情報</a></body></html>`,
  "https://www.acme.co.jp/recruit/": `<html><body><h2>新卒採用</h2><a href="https://acme-recruit.snar.jp/index.aspx">エントリー</a></body></html>`,
  "https://acme-recruit.snar.jp/index.aspx": `<html><body>2028年新卒採用 プレエントリー受付中</body></html>`,
};

describe("[6] 1社ぶんの判定と書く値（ASUMO probe.ts の判断部分）", () => {
  test("確定したATSは選択肢の名前で書く（根拠は応募画面のURL）", async () => {
    const o = await scanCompanyAts({ name: "アクメ", url: "https://www.acme.co.jp/", now: NOW }, fakeFetcher(SITE).get);
    assert.equal(o.scan.grade, GRADE.CONFIRMED);
    assert.equal(o.scan.confirmed?.name, "sonar ATS");
    const d = toSfAtsValue(o.observation);
    assert.equal(d.value, "sonarATS");
    assert.match(d.evidenceUrl ?? "", /snar\.jp/);
  });

  test("確定しなければATS名は1文字も書かない（理由にも確定していない名前を値として出さない）", async () => {
    const pages = { ...SITE, "https://acme-recruit.snar.jp/index.aspx": "<html><body>ログイン</body></html>" };
    const o = await scanCompanyAts({ name: "アクメ2", url: "https://www.acme.co.jp/", now: NOW }, fakeFetcher(pages).get);
    assert.equal(o.scan.grade, GRADE.REVIEW);
    const d = toSfAtsValue(o.observation);
    assert.equal(d.value, null, d.reason);
  });

  test("採用ページとしてトップが入っていても、採用ページを探しに行く", async () => {
    const o = await scanCompanyAts({ name: "アクメ", url: "https://www.acme.co.jp/", recruitUrl: "https://www.acme.co.jp/", now: NOW }, fakeFetcher(SITE).get);
    assert.equal(o.scan.confirmed?.id, "sonar", o.scan.trail);
  });

  test("媒体のURLだけの会社・URLの無い会社は始めない（媒体のページは応募導線の証拠にならない）", async () => {
    assert.equal(startOf({ url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html" }), null);
    assert.equal(startOf({ url: null, recruitUrl: null }), null);
    const { get, calls } = fakeFetcher(SITE);
    const o = await scanCompanyAts({ name: "媒体だけ", url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html", now: NOW }, get);
    assert.equal(calls.length, 0);
    assert.notEqual(o.skipped, "");
    assert.equal(toSfAtsValue(o.observation).value, null);
  });

  test("応募画面（ATSの画面）は会社の動線として数えない", async () => {
    const o = await scanCompanyAts({ name: "アクメ", url: "https://www.acme.co.jp/", now: NOW }, fakeFetcher(SITE).get);
    const ats = o.pages.find((p) => p.host === "acme-recruit.snar.jp");
    assert.equal(ats?.own, false);
    assert.ok(o.pages.filter((p) => p.own).every((p) => p.host.endsWith("acme.co.jp")));
  });

  test("取得係が例外を投げても1社の判定は落ちない（取得失敗＝書かない）", async () => {
    const o = await scanCompanyAts({ name: "落ちる", url: "https://www.acme.co.jp/", now: NOW }, async () => {
      throw new Error("接続できない");
    });
    assert.match(o.scan.trail, /起点取得失敗/);
    assert.equal(toSfAtsValue(o.observation).value, null);
  });
});
