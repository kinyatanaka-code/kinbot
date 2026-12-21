// 採用人数を検索なしで読む道（server/mchires.js）の試験。DB も通信も使わない。
//   node dev/mchiresfree_test.mjs
//   ページの抜粋は 2026-12-15 に実際の新卒媒体・公式サイトから取ったもの（人数の欄のまわりだけ）
import assert from "node:assert/strict";
import { hiresFromPage, readHiresFree, deepLinks, mediaPages, keyOf } from "../server/mchires.js";
import { researchSize, mailSite } from "../server/mcsize.js";
import { perf } from "./mcperf.mjs";

// ---- 実際のページの抜粋 ----
//   あさがくナビの募集要項（予定と前年度の実績が並ぶ欄）。予定を使い、卒年を残す
const GAKUJO = "応募条件・採用実績 応募資格 大学院、大学、短大、専門、高専 2027年3月卒業予定の方 採用予定学科 学部学科不問 応募・選考時の提出書類 エントリーシート 採用予定人数／実績 2027年卒予定：10名 前年度採用実績：9名 採用実績校 愛知県立芸術大学、愛媛大学";
assert.deepEqual(hiresFromPage(GAKUJO, { newgrad: true }), { n: 10, few: false, year: "2027年卒", kind: "新卒・募集人数", text: "採用予定人数/実績 2027年卒予定:10名 前年度" });
//   幅（6名～10名）は下の数
const GAKUJO2 = "採用予定学科 学部学科不問 採用予定人数／実績 2027年卒予定：6名～10名 前年度採用実績：9名 採用実績校 青山学院大学";
assert.equal(hiresFromPage(GAKUJO2, { newgrad: true }).n, 6);
//   インターンシップガイド（公式サイトからの引用）「10名程度」は 10
const IG = "●研修制度 新入社員研修で適性を考慮した配属決定、ジョブローテーション制度 ●採用人数 10名程度 ＜引用元＞ https://www.example.co.jp/company/recruit/ ●定期採用募集要項 ・大学・短大・高専・専門学校・大学院を2027年3月";
assert.equal(hiresFromPage(IG, { newgrad: true }).n, 10);
//   ワンキャリア「募集人数 21〜25名 募集内訳 総合職21名~25名予定」
assert.equal(hiresFromPage("募集人数 21〜25名 募集内訳 営業事務系総合職21名~25名予定 募集の特徴", { newgrad: true }).n, 21);

// ---- 書き方の取り扱い ----
assert.equal(hiresFromPage("26卒 採用予定人数 5名", { newgrad: true }).year, "2026年卒");
assert.equal(hiresFromPage("28卒 募集人数 3名", { newgrad: true }).n, 3);
//   若干名は数にしない（few で返す）
const few = hiresFromPage("採用予定人数 若干名 勤務地 東京", { newgrad: true });
assert.equal(few.n, null); assert.equal(few.few, true);
//   予定が若干名なら、前年度の実績の数があっても若干名
assert.equal(hiresFromPage("採用予定人数 若干名 前年度採用実績 4名", { newgrad: true }).few, true);
//   「◯〜◯名」「10名程度」「約10名」「10名以上」
assert.equal(hiresFromPage("採用予定数 20〜30名程度", { newgrad: true }).n, 20);
assert.equal(hiresFromPage("採用予定人数 約10名", { newgrad: true }).n, 10);
assert.equal(hiresFromPage("募集人数 10名以上", { newgrad: true }).n, 10);
assert.equal(hiresFromPage("採用予定人数 １５名", { newgrad: true }).n, 15);   // 全角数字
//   卒年が新しい方を使う
assert.equal(hiresFromPage("2027年卒 採用予定人数 8名 2028年卒 採用予定人数 12名", { newgrad: true }).n, 12);
//   年ごとの表（2023年 5名 2024年 7名）は実績・いちばん新しい年
assert.deepEqual(hiresFromPage("採用人数 2023年 5名 2024年 7名", { newgrad: true }), { n: 7, few: false, year: "2024年", kind: "新卒・採用実績", text: "採用人数 2023年 5名 2024年 7名" });
//   0名の実績は使わない
assert.equal(hiresFromPage("過去の採用実績 2025年 0名", { newgrad: true }), null);
//   中途の募集の「1名」は使わない（年の採用目標ではない）
assert.equal(hiresFromPage("中途採用 営業職 募集人数 1名 勤務地 大阪"), null);
assert.equal(hiresFromPage("キャリア採用 募集人数 2名", { newgrad: true }), null);
//   公式サイトでは、近くに新卒の言葉が無ければ使わない
assert.equal(hiresFromPage("募集人数 3名 勤務地 本社"), null);
assert.equal(hiresFromPage("新卒採用 2027年卒 募集要項 採用予定人数 15名 初任給 22万円").n, 15);
//   ラベルと数のあいだにほかの数（電話・日付）があれば使わない
assert.equal(hiresFromPage("採用人数 お問い合わせ 06-1234-5678 3名", { newgrad: true }), null);
assert.equal(hiresFromPage("お知らせ 採用ページを更新しました", { newgrad: true }), null);

// ---- 媒体の URL・リンクのたどり方 ----
assert.deepEqual(mediaPages("https://www.gakujo.ne.jp/campus/company/baseinfo/41843/"), ["https://www.gakujo.ne.jp/campus/company/employ/41843/"]);
assert.deepEqual(mediaPages("https://internshipguide.jp/companies/company/4578"), ["https://internshipguide.jp/companies/company/4578"]);
const links = deepLinks("https://www.example.co.jp/recruit/", `<a href="/recruit/career/">中途採用</a><a href="/recruit/new/youkou.html">新卒採用 募集要項</a><a href="https://other.example.com/x">募集要項</a><a href="/news/">お知らせ</a><a href="/recruit/entry/">エントリー</a>`);
assert.equal(links[0].url, "https://www.example.co.jp/recruit/new/youkou.html");
assert.ok(!links.some((x) => /other\.example\.com|news|entry/.test(x.url)));
assert.ok(!links.some((x) => /career/.test(x.url) && x.s > 0 && x.s >= links[0].s));
//   メールのドメイン：フリーメール・プロバイダは使わない
assert.equal(mailSite("gmail.com"), ""); assert.equal(mailSite("coffee.ocn.ne.jp"), ""); assert.equal(mailSite("minato-kiko.co.jp"), "minato-kiko.co.jp");

// ---- 1社ぶん（通信を差し替える） ----
const pagesOf = (m) => async (url) => (m[url] != null ? { html: m[url], finalUrl: url } : { error: "http-404" });
const T = "<html><body>";
//   新卒媒体：企業ページに無ければ同じサイトの募集要項へ1枚たどる。マイナビは読まない
{
  const seen = [];
  const get = async (url) => { seen.push(url); return pagesOf({
    "https://media.example.jp/c/1/": `${T}会社紹介 <a href="/c/1/youkou/">募集要項</a>`,
    "https://media.example.jp/c/1/youkou/": `${T}2028年卒 採用予定人数 12名`,
  })(url); };
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), media: ["https://job.mynavi.jp/28/pc/search/corp1/outline.html", "https://media.example.jp/c/1/"] }, { get });
  assert.equal(r.hires.n, 12); assert.equal(r.hires.year, "2028年卒");
  assert.ok(!seen.some((u) => /mynavi/.test(u)));
}
//   公式サイト：トップ → 採用 → 新卒の募集要項
{
  const get = pagesOf({
    "https://www.test.co.jp/": `${T}株式会社テスト <a href="/recruit/">採用情報</a> <a href="/company/">会社概要</a>`,
    "https://www.test.co.jp/recruit/": `${T}採用情報 <a href="/recruit/career/">中途採用</a> <a href="/recruit/fresh/">新卒採用</a>`,
    "https://www.test.co.jp/recruit/fresh/": `${T}新卒採用 募集要項 2027年卒 採用予定人数 8名 初任給`,
  });
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), site: "https://www.test.co.jp/" }, { get });
  assert.equal(r.hires.n, 8); assert.equal(r.hires.src, "公式サイト（採用ページ）"); assert.ok(r.pages <= 4);
}
//   メールのドメインのサイト：トップに社名が無ければ使わない（採用代行のドメインなど）
{
  const get = pagesOf({ "https://www.saiyo-daiko.example/": `${T}採用代行のサービス <a href="/recruit/">採用</a>`, "https://www.saiyo-daiko.example/recruit/": `${T}新卒 採用予定人数 30名` });
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), mailDomain: "saiyo-daiko.example" }, { get });
  assert.equal(r.hires, null); assert.ok(r.tried.includes("社名が出ないサイト（使わない）"));
}
//   若干名だけのときは hires は空・few に残す
{
  const get = pagesOf({ "https://media.example.jp/c/2/": `${T}採用予定人数 若干名` });
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), media: ["https://media.example.jp/c/2/"] }, { get });
  assert.equal(r.hires, null); assert.equal(r.few.few, true);
}

// ---- 夜の調べ（researchSize）から：採用人数が要る会社は検索より先に読む・見つかれば採用人数の検索をしない ----
{
  const qs = [];
  const r = await researchSize({ company: "株式会社テスト", have: { emp: { n: -1 } }, media: ["https://media.example.jp/c/1/"] }, {
    search: async (q) => { qs.push(q); return []; }, gbiz: null, read: async () => null, site: async () => null,
    free: async () => ({ hires: { n: 9, year: "2027年卒", kind: "新卒・募集人数", src: "media.example.jp（新卒媒体の企業ページ）", url: "https://media.example.jp/c/1/", text: "9名" }, few: null, pages: 1, tried: ["新卒媒体（media.example.jp）"] }),
  });
  assert.equal(r.hires.n, 9); assert.ok(!qs.some((q) => /採用予定人数|マイナビ/.test(q)), qs.join(","));
}
//   前に読んだ会社（freeDone）は読み直さない
{
  let called = 0;
  await researchSize({ company: "株式会社テスト", have: { emp: { n: -1 } }, freeDone: true }, { search: async () => [], gbiz: null, read: async () => null, site: async () => null, free: async () => { called++; return null; } });
  assert.equal(called, 0);
}
//   検索なしの調べ（noSearch）でも読む
{
  let called = 0;
  const r = await researchSize({ company: "株式会社テスト", have: { emp: { n: -1 } }, site: "https://www.test.co.jp/" }, { noSearch: true, gbiz: null, read: async () => null, site: async () => null,
    free: async () => { called++; return { hires: null, few: null, pages: 2, tried: ["公式サイトの採用ページ"] }; } });
  assert.equal(called, 1); assert.equal(r.free.pages, 2); assert.equal(r.wait, true);
}

// ---- ほかの処理が読んだページの使い回し（2026-12-16） ----
{
  const { hiresFromIntent } = await import("../server/mchires.js");
  const { reuseOf } = await import("../server/mcsize.js");
  //   インテントの卒年面：新しい卒年の募集人数（下の数）。faces（前の観測）より evidence（今回）が勝つ
  assert.deepEqual(hiresFromIntent({ faces: { "27卒": { 募集人数: { 下限: 8, 上限: 10, 表記: "8〜10名" } } }, faces2: { "26卒": { 募集人数: { 下限: 5, 表記: "5名" } } } }),
    { n: 8, year: "2027年卒", kind: "新卒・募集人数", text: "8〜10名" });
  //   募集人数が無ければ、新しい年の採用実績（0名は使わない）
  assert.deepEqual(hiresFromIntent({ hired: [{ 年: 2024, 人数: 3 }, { 年: 2025, 人数: 0 }, { 年: 2023, 人数: 9 }] }).n, 3);
  assert.equal(hiresFromIntent({ faces: { "27卒": { 募集人数: null } } }), null);   // 若干名は募集人数が空で入る
  //   本番のインテントの鍵は「27」の形（mcintent_media.js gradKeyOf）。evidence の卒年面と state.faces の両方
  assert.deepEqual(hiresFromIntent({ faces: { "27": { 卒年: "27", 募集人数: { 下限: 12, 上限: 15, 表記: "12〜15名" } } } }), { n: 12, year: "2027年卒", kind: "新卒・募集人数", text: "12〜15名" });
  assert.equal(hiresFromIntent({ faces2: { "27": { 募集人数: { 下限: 4, 表記: "4名" } }, "28": { 募集人数: { 下限: 6, 表記: "6名" } } } }).n, 6);
  //   控えの1行：掲載調べのページ（数）→ インテント の順・足りない値がそろったときだけ done
  const row = { need_hires: true, need_emp: true, pn: 12, pyear: "2028年卒", pkind: "新卒・募集人数", purl: "https://job.mynavi.jp/28/pc/search/corp1/outline.html", pemp: null,
    iface: { "27卒": { 募集人数: { 下限: 3 } } }, iemp: null };
  const u1 = reuseOf(row);
  assert.equal(u1.hires.n, 12); assert.equal(u1.emp, null); assert.equal(u1.done, false, "従業員数がまだなので、マイナビの列は会社概要を読む");
  const u2 = reuseOf({ ...row, pn: null, iemp: "230" });
  assert.equal(u2.hires.n, 3); assert.equal(u2.emp.n, 230); assert.equal(u2.done, true);
  assert.equal(reuseOf({ need_hires: false, need_emp: true, pemp: 45, purl: "u" }).done, true);
}
//   掲載調べの控えがあるページは読みに行かない
{
  let fetched = 0;
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), media: ["https://www.onecareer.jp/companies/1/recruitment_courses"] },
    { get: async () => { fetched++; return { error: "http-404" }; }, cache: async () => ({ n: 21, year: "", kind: "新卒・募集人数", text: "募集人数 21〜25名" }) });
  assert.equal(r.hires.n, 21); assert.equal(fetched, 0); assert.equal(r.pages, 0);
}
//   ワンキャリアはサイトポリシーで自動取得を断っているので開かない（控えが無ければ何もしない・2026-12-21）。
//   スカウト型（人数欄が無い）は読まず、当たりのよい地域の就職サイト・paiza を先に読む
{
  const seen = [];
  const pg = pagesOf({ "https://paiza.jp/recruiters/c/1": `${T}2027年卒 採用予定人数 8名` });
  const r = await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), site: "https://www.test-corp.example/",
    media: ["https://www.onecareer.jp/companies/1/recruitment_courses", "https://job-draft.com/companies/1", "https://labbase.jp/c/1", "https://paiza.jp/recruiters/c/1"] },
    { get: async (u) => { seen.push(u); return pg(u); }, cache: async () => null });
  assert.equal(r.hires && r.hires.n, 8, JSON.stringify(r));
  assert.ok(!seen.some((u) => /onecareer|job-draft|labbase/.test(u)), JSON.stringify(seen));
  assert.ok(!r.tried.some((x) => /onecareer/.test(x)), JSON.stringify(r.tried));
  //   公式サイトのリンクの先がワンキャリアでも開かない
  const seen2 = [];
  const pg2 = pagesOf({ "https://www.test-corp.example/": `${T}<a href="https://www.onecareer.jp/companies/1/recruitment_courses/9">新卒採用</a>` });
  await readHiresFree({ company: "株式会社テスト", key: keyOf("株式会社テスト"), site: "https://www.test-corp.example/", media: [] },
    { get: async (u) => { seen2.push(u); return pg2(u); }, cache: async () => null });
  assert.ok(!seen2.some((u) => /onecareer/.test(u)), JSON.stringify(seen2));
}

// ---- 重さ：800KB のページを読んでも止まらない ----
const big = ("会社のお知らせ ".repeat(20000) + GAKUJO).slice(0, 800000);
await perf("800KB のページから採用人数を読む", () => { const r = hiresFromPage(big, { newgrad: true }); assert.equal(r.n, 10); }, { ms: 300 });
console.log("mchiresfree_test OK");
