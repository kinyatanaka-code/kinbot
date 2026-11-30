// 利用ATSの推定の試験（kinbot-for-mochica src/core/ats/scope.test.ts を JS にしたもの）
// 新卒/中途スコープ判定と採否ゲート（scope.ts）のテスト。
//
// 移植元: ASUMO `tests/ats-scope.test.ts`。[1]〜[8]・[10] は入力と期待値をそのまま移した。
// [9] は ASUMO では company_attributes に書く行（observeAtsAndLine）で凍結していたものを、
// Salesforce の ATS__c に書く値（toSfAtsValue）で同じ不変条件として凍結し直した（入力の HTML は同じ）。
// その元は saiyo_tantousha_poc `test/ats-scope.test.js`（eb2a6401）。「今年」は NOW に固定した。
//
// 2026-08-28に35社を目視した結果、旧ロジックの適合率は45.7%（19社が誤り）だった。
// 誤りは全部この4パターンのどれかなので、パターンごとに1本ずつ回帰テストを置く。
//
//   A) 中途採用のATSを新卒のATSとして出した   … 全体の約6割
//   B) 新卒採用をしていない会社に印を付けた
//   C) 本文に製品名の文字列が出ただけで確定した（確度0.6）
//   D) ベンダーの製品紹介ページへのリンクを導入済みと読んだ
//
// ここで守る不変条件はひとつ。
//   **確定を出すのは、ATSのURL/ページ自体に新卒の証拠がある時だけ。**
//   参照元ページの雰囲気や文脈だけでは確定しない（取りこぼしてよいが、誤って載せない）。

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  GRADE,
  gradeEvidence,
  isArticleContext,
  isPlausibleGradYear,
  SCOPE,
  scopeOf,
  scopeOfUrl,
  scoreWords } from "../server/mcats_scope.js";
import { atsPageUrl, contextAround, detectAtsByHtml, isVendorOwnPage, stripTags } from "../server/mcats_vendor.js";
import { scanCompany, scanFromPages } from "../server/mcats_scan.js";
import { observeAts } from "../server/mcats_observe.js";
import { toSfAtsValue } from "../server/mcats_sfpick.js";

const NOW = new Date("2026-09-24T00:00:00+09:00");
const grade = (ev) => gradeEvidence({ now: NOW, ...ev });

describe("[1] 新卒/中途の語彙", () => {
  test("スコープ", () => {
    assert.equal(scopeOf({ text: "新卒採用エントリー", now: NOW }).scope, SCOPE.SHINSOTSU);
    assert.equal(scopeOf({ text: "中途採用の募集要項", now: NOW }).scope, SCOPE.CHUTO);
    assert.equal(scopeOf({ text: "新卒採用と中途採用を行っています", now: NOW }).scope, SCOPE.BOTH);
    assert.equal(scopeOf({ text: "会社概要", now: NOW }).scope, SCOPE.UNKNOWN);
  });
  test("決め手になる語・ならない語", () => {
    assert.ok(scoreWords("2027年3月卒業見込みの大学生", NOW).strongS >= 3, "「卒業見込」は決め手（strongS）");
    assert.ok(scoreWords("プレエントリー受付中", NOW).strongS >= 3, "「プレエントリー」も決め手");
    assert.equal(scoreWords("新卒の方へ", NOW).strongS, 0, "「新卒」単独は決め手にしない");
  });
});

// 「第二新卒歓迎」は中途求人の常套句。ここを新卒に数えると中途ページが全部新卒になる。
describe("[2] 第二新卒の罠（中途ページを新卒と読まない）", () => {
  test("第二新卒は新卒に加算せず中途として数える", () => {
    const daini = scoreWords("第二新卒歓迎／経験者採用／職務経歴書をご提出ください", NOW);
    assert.equal(daini.shinsotsu, 0);
    assert.ok(daini.chuto >= 3);
    assert.equal(scopeOf({ text: "第二新卒歓迎 中途採用", now: NOW }).scope, SCOPE.CHUTO);
  });
});

describe("[3] URLパスからの判定", () => {
  test("卒年・新卒/中途のパス", () => {
    assert.equal(scopeOfUrl("https://www.career-cloud.asia/27/form/entry?id=1", true, NOW).scope, SCOPE.SHINSOTSU);
    assert.equal(scopeOfUrl("https://mypage.3010.i-webs.jp/risu_group2027/applicant/login", true, NOW).scope, SCOPE.SHINSOTSU);
    assert.equal(scopeOfUrl("https://www.career-cloud.asia/mid/entry/job/offer/x", true, NOW).scope, SCOPE.CHUTO);
    assert.equal(scopeOfUrl("https://example.co.jp/recruit/shinsotsu/", false, NOW).scope, SCOPE.SHINSOTSU);
    assert.equal(scopeOfUrl("https://example.co.jp/careers/", false, NOW).scope, SCOPE.UNKNOWN, "/careers/ だけでは決めない");
  });
  test("卒年の妥当範囲（今年-1〜+8）", () => {
    assert.ok(!isPlausibleGradYear(20, NOW), "去年より前は拾わない");
    assert.ok(isPlausibleGradYear(NOW.getFullYear() + 1 - 2000, NOW), "来年の卒年は拾う");
  });
});

describe("[4] 採否ゲート（確定を出す条件）", () => {
  const base = { kind: "ats", source: "embed" };

  // (C) 本文マーカーだけ＝実URLが無い → 絶対に確定にしない
  //     実測: 株式会社リクルートマネジメントソリューションズ（自社サイトに製品名の文字列）
  test("(C) マーカーのみ・実URLなしは要確認", () => {
    assert.equal(grade({ ...base, source: "marker", atsUrl: "" }).grade, GRADE.REVIEW);
    assert.equal(grade({ ...base, atsUrl: "" }).grade, GRADE.REVIEW);
  });

  // (D) ベンダー自身の製品ページ → 導入の証拠ではない
  test("(D) ベンダー本体のページは要確認", () => {
    assert.equal(grade({ ...base, atsUrl: "https://hrmos.co/ats/" }).grade, GRADE.REVIEW);
    assert.equal(grade({ ...base, atsUrl: "https://hrmos.co/" }).grade, GRADE.REVIEW);
    assert.equal(grade({ ...base, atsUrl: "https://hrmos.co/pages/acme/jobs" }).grade, GRADE.REVIEW, "テナントURLでも本文未確認なら要確認");
  });

  test("紹介記事の文脈は要確認", () => {
    assert.equal(grade({ ...base, atsUrl: "https://hrmos.co/pages/x/jobs", linkContext: "導入事例のご紹介" }).grade, GRADE.REVIEW);
    assert.ok(isArticleContext("ATS比較ランキング") && !isArticleContext("新卒採用エントリー"));
  });

  // (A) 中途のATSを新卒として出さない
  test("(A) 中途のATSは中途用", () => {
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs",
      atsPageText: "中途採用 キャリア採用 職務経歴書 第二新卒歓迎",
    }).grade, GRADE.CHUTO, "ATSページが中途なら中途用");
    assert.equal(grade({ ...base, atsUrl: "https://www.career-cloud.asia/mid/entry/job/offer/acme" }).grade, GRADE.CHUTO, "URLが/mid/");
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs", linkContext: "中途採用｜キャリア採用はこちら",
    }).grade, GRADE.CHUTO, "導線の文言が中途");
  });

  test("確定になる2経路", () => {
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs",
      atsPageText: "【新卒】広告営業 2027年3月卒業見込みの大学・大学院生 中途採用も実施中",
    }).grade, GRADE.CONFIRMED, "ATSページに新卒の募集");
    const byUrl = grade({ ...base, atsUrl: "https://www.career-cloud.asia/27/form/entry?id=1" });
    assert.equal(byUrl.grade, GRADE.CONFIRMED, "ATS URLに卒年");
    assert.equal(byUrl.scope, SCOPE.SHINSOTSU);
  });

  // 求人一覧は新卒と中途が混ざる。中途が多くても新卒の決め手が1つあれば確定にする
  test("中途が多くても新卒の決め手があれば確定", () => {
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs",
      atsPageText: "中途採用 キャリア採用 経験者 転職 職務経歴書 パート 契約社員 ／ 新卒採用 2027年卒",
    }).grade, GRADE.CONFIRMED);
  });

  // **確定に使ってはいけない証拠**（ここを緩めると誤出荷が戻る）
  // 実測: 株式会社ジェイ・スポーツ。ナビに新卒/中途が並び、リンク先は中途のHRMOS、新卒はsonar。
  test("参照元の文脈・参照元ページが新卒でも確定にしない", () => {
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/jcom/jobs/1", linkContext: "新卒採用 新卒 エントリー",
    }).grade, GRADE.REVIEW);
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs", pageScope: { shinsotsu: 20, chuto: 0 },
    }).grade, GRADE.REVIEW);
  });

  // (B) 新卒採用をやっていない会社
  test("(B) 新卒の記載が無く中途のみ → 新卒採用なし", () => {
    assert.equal(grade({
      ...base, atsUrl: "https://hrmos.co/pages/acme/jobs",
      pageHasShinsotsu: false, pageScope: { shinsotsu: 0, chuto: 9 },
    }).grade, GRADE.NO_SHINSOTSU);
  });

  test("ATS以外は対象外", () => {
    assert.equal(grade({ kind: "media", atsUrl: "https://job.mynavi.jp/x" }).grade, GRADE.NONE);
  });
});

describe("[5] HTMLからの証拠取り出し", () => {
  test("埋め込みの実URLと直前の見出しを持ち、文脈込みで中途用になる", () => {
    const html = "<html><body>"
      + "<h2>中途採用</h2><p>キャリア採用の応募はこちら</p>"
      + '<script src="https://hrmos.co/pages/acme/embed.js"></script>'
      + "</body></html>";
    const hits = detectAtsByHtml(html, "https://example.co.jp/recruit/");
    assert.equal(hits.length, 1);
    assert.equal(hits[0].url, "https://hrmos.co/pages/acme/embed.js");
    assert.ok(hits[0].context.includes("中途採用"), "直前の見出しを文脈に含む");
    assert.equal(grade({ kind: "ats", source: hits[0].source, atsUrl: hits[0].url, linkContext: hits[0].context }).grade, GRADE.CHUTO);
  });
});

describe("[6] ATSページURLの正規化（アセット→読めるページ）", () => {
  test("atsPageUrl", () => {
    assert.equal(atsPageUrl("https://hrmos.co/pages/acme/embed.js"), "https://hrmos.co/pages/acme/jobs");
    assert.equal(atsPageUrl("https://hrmos.co/pages/acme/jobs?category=123"), "https://hrmos.co/pages/acme/jobs");
    assert.equal(atsPageUrl("https://hrmos.co/pages/acme/jobs/0001"), "https://hrmos.co/pages/acme/jobs");
    assert.equal(atsPageUrl("https://www.career-cloud.asia/27/form/entry?id=1"), "https://www.career-cloud.asia/27/form/entry?id=1");
    assert.equal(atsPageUrl("https://x.sonar-ats.jp/a/b/app.css"), "https://x.sonar-ats.jp/a/b/");
  });
});

describe("[7] ベンダー自身のページ判定", () => {
  test("isVendorOwnPage", () => {
    assert.ok(isVendorOwnPage("https://hrmos.co/ats/"), "hrmos.co/ats/ はベンダー本体");
    assert.ok(!isVendorOwnPage("https://hrmos.co/pages/acme/jobs"), "テナントURLは顧客");
    assert.ok(isVendorOwnPage("https://sonar-ats.jp/"), "sonar-ats.jp 直は本体");
    assert.ok(!isVendorOwnPage("https://acme.sonar-ats.jp/entry"), "サブドメインは顧客テナント");
    assert.ok(isVendorOwnPage("https://career-cloud.asia/column/ats-hikaku"), "/column/ は本体のメディア");
  });
});

describe("[8] タグ落とし・文脈切り出し", () => {
  test("stripTags / contextAround", () => {
    assert.ok(!stripTags("<script>var 中途採用=1;</script><p>新卒採用</p>").includes("var"), "scriptの中身は落とす");
    assert.ok(contextAround('<h1>新卒採用</h1><a href="x">エントリー</a>', 30).includes("新卒採用"), "前後の文脈を拾う");
  });
});

// ── ASUMO で足した凍結: 弱い証拠は**どの出力層でも**確定として出ない ─────────────
// 旧ロジック（ホスト検出＝導入済み）の適合率45.7%の最大の原因が (C) 本文マーカー（確度0.6）。
// ゲート（gradeEvidence）だけでなく、1社の判定（scan）と Salesforce に書く値（toSfAtsValue）まで
// 通して「確定として出ない」ことを固める。ここが落ちたら ATS__c に誤ったATS名が入る。
describe("[9] 弱い証拠（確度0.6の本文文字列のみ）は確定として出荷しない", () => {
  // HR系企業が記事で製品名を書いているだけ＋新卒の語が並ぶページ（実URLなし）
  const MARKER_ONLY = `<html><body><h1>新卒採用情報</h1>
    <p>2027年卒の新卒採用エントリー受付中。プレエントリーはこちら。</p>
    <p>当社は採用一括かんりくんや sonar ATS などのATSの導入支援もしています。</p>
    <a href="/recruit/entry/">エントリー</a></body></html>`;

  test("detectAtsByHtml は確度0.6の marker としてしか出さない", () => {
    const hits = detectAtsByHtml(MARKER_ONLY, "https://acme.co.jp/recruit/");
    assert.ok(hits.length >= 1);
    for (const h of hits) {
      assert.equal(h.source, "marker");
      assert.equal(h.confidence, 0.6);
      assert.equal(h.url, "");
    }
  });

  test("1社の判定（scanFromPages）でも確定にならず ATS は空", () => {
    const r = scanFromPages([{ url: "https://acme.co.jp/recruit/", html: MARKER_ONLY }], { now: NOW });
    assert.notEqual(r.grade, GRADE.CONFIRMED);
    assert.equal(r.confirmed, null);
    assert.equal(r.confidence, 0);
  });

  test("ATS__c にATS名を書かない（書かない＝null）", () => {
    const obs = observeAts({
      pages: [
        { url: "https://acme.co.jp/", html: '<html><body><a href="/recruit/">採用情報</a></body></html>', role: "top" },
        { url: "https://acme.co.jp/recruit/", html: MARKER_ONLY, role: "recruit" },
      ],
      now: NOW,
    });
    const d = toSfAtsValue(obs);
    assert.equal(d.value, null, d.reason);
  });

  test("ATS の疑い（要確認）がある会社は、動線が未導入に見えても「無し」を書かない", () => {
    // メール直受け（動線だけ見れば「未導入」）＋本文に製品名（ATSの疑い＝要確認）
    const html = MARKER_ONLY.replace(
      '<a href="/recruit/entry/">エントリー</a>',
      '<a href="mailto:saiyo@acme.co.jp">エントリーはメールで</a>'
    );
    const obs = observeAts({ pages: [{ url: "https://acme.co.jp/recruit/", html, role: "recruit" }], now: NOW });
    assert.equal(obs.entry.ATS判定, "未導入", "動線だけなら未導入と読める入力であること（前提）");
    assert.equal(obs.ats.grade, GRADE.REVIEW);
    const d = toSfAtsValue(obs);
    assert.equal(d.value, null, d.reason);
  });

  test("ATSの疑いが無ければ、未導入の動線（Googleフォーム）を「無し」として書く", () => {
    const html = `<html><body><h2>新卒採用エントリー</h2>
      <a href="https://docs.google.com/forms/d/e/1FAIpQL/viewform">エントリーフォームはこちら</a></body></html>`;
    const obs = observeAts({ pages: [{ url: "https://acme.co.jp/recruit/", html, role: "recruit" }], now: NOW });
    assert.equal(obs.entry.entry_type, "google_form");
    assert.equal(obs.entry.重症度, 4);
    const d = toSfAtsValue(obs);
    assert.equal(d.value, "無し", d.reason);
    assert.equal(d.evidenceUrl, "https://acme.co.jp/recruit/");
  });

  test("同じ会社でも、ATSのURL自体に卒年があれば確定として書く（ゲートの反対側）", () => {
    const html = MARKER_ONLY.replace(
      '<a href="/recruit/entry/">エントリー</a>',
      '<a href="https://www.career-cloud.asia/27/form/entry?id=1">27卒エントリー</a>'
    );
    const obs = observeAts({ pages: [{ url: "https://acme.co.jp/recruit/", html, role: "recruit" }], now: NOW });
    assert.equal(obs.ats.grade, GRADE.CONFIRMED);
    const d = toSfAtsValue(obs);
    assert.equal(d.value, "採用一括かんりくん");
    assert.ok(d.evidenceUrl?.includes("career-cloud.asia"), String(d.evidenceUrl));
  });

  test("中途用は ATS名を書かず、動線があっても「無し」にもしない", () => {
    const html = `<html><body><h2>中途採用</h2><p>キャリア採用の応募はこちら</p>
      <a href="https://hrmos.co/pages/acme/jobs">応募する（経験者採用）</a></body></html>`;
    const obs = observeAts({ pages: [{ url: "https://acme.co.jp/recruit/", html, role: "recruit" }], now: NOW });
    assert.equal(obs.ats.grade, GRADE.CHUTO);
    const d = toSfAtsValue(obs);
    assert.equal(d.value, null, d.reason);
    assert.match(d.reason, /HRMOS/);
  });
});

// ── scanCompany（poc の1社スキャン）の手順0: URLだけで確定できれば取得しない ──
// poc test/ats.test.js [7] の toColumns（job.axol.jp/27/… → 確定・1.00）と同じ入力。
describe("[10] scanCompany", () => {
  test("起点URLがATSで卒年つきなら取得せずに確定（確度1.00）", async () => {
    let calls = 0;
    const r = await scanCompany(
      { name: "x", host: "job.axol.jp", url: "https://job.axol.jp/27/s/x/entry" },
      async () => {
        calls++;
        return { err: "no-network" };
      },
      { now: NOW }
    );
    assert.equal(calls, 0);
    assert.equal(r.grade, GRADE.CONFIRMED);
    assert.equal(r.confirmed?.name, "アクセスオンライン（AOL/AOLC）");
    assert.equal(r.confidence.toFixed(2), "1.00");
  });

  test("ATSページ本文を確かめて、中途の求人一覧なら中途用に落とす", async () => {
    const pages = {
      "https://acme.co.jp/": '<html><body><a href="/recruit/">採用情報</a></body></html>',
      "https://acme.co.jp/recruit/": '<html><body><h2>採用情報</h2><a href="https://hrmos.co/pages/acme/jobs">募集職種一覧</a></body></html>',
      "https://hrmos.co/pages/acme/jobs": "<html><body>中途採用 キャリア採用 職務経歴書をご提出ください</body></html>",
    };
    const r = await scanCompany(
      { name: "acme", host: "acme.co.jp", url: "https://acme.co.jp/" },
      async (u) => (pages[u] ? { html: pages[u], finalUrl: u } : { err: "cache-miss" }),
      { now: NOW }
    );
    assert.equal(r.grade, GRADE.CHUTO);
    assert.equal(r.confirmed, null);
    assert.match(r.trail, /ATSページ確認/);
  });
});
