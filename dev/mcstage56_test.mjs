// 第5段・第6段（2026-12-01 福井さん）の確かめ：会社の項目のまとめ・営業時間・担当者の印象・履歴を見せないリスト・アポの録音の一覧
//   DB も通信も使わない（決まりを書いた純粋な関数と、偽のサイト・偽の Google で確かめる）。
//   node dev/mcstage56_test.mjs
import assert from "node:assert/strict";
import { phoneKind, parseCountRange, countLabel, yenLabel, mergeFacts, tallyFacts, FACT_ITEMS } from "../server/mcfacts.js";
import { parseHoursText, siteHours, periodsToWin, hoursOf, fitToHours, placesHours } from "../server/mchours.js";
import { cleanImp, impText, IMP } from "../server/mcimp.js";
import { blindOn, recAllowed, blindLabel, blindScope } from "../server/mcblind.js";
import { recState, filterApoRecs, apoRecFacets } from "../server/mcaporec.js";

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} ${name}`); };
const item = (items, k) => items.find((x) => x.k === k);

// ───── 会社の項目（mcfacts.js）─────
await ok("電話の種類：番号の頭で見分ける", () => {
  assert.equal(phoneKind("0120-123-456").kind, "フリーダイヤル");
  assert.equal(phoneKind("0800 123 4567").kind, "フリーダイヤル");
  assert.equal(phoneKind("0570-000-111").kind, "ナビダイヤル");
  assert.equal(phoneKind("050-1234-5678").kind, "IP電話");
  assert.equal(phoneKind("090-1234-5678").kind, "携帯");
  assert.equal(phoneKind("+81 90 1234 5678").kind, "携帯");
  assert.equal(phoneKind("03-1234-5678").kind, "固定電話");
  assert.match(phoneKind("０３－１２３４－５６７８").note, /東京都/);
  assert.equal(phoneKind("").kind, "");
  assert.equal(phoneKind("1234").kind, "");
});
await ok("人数の書き方を範囲に（ASUMO の parseCountRange と同じ読み方）", () => {
  assert.deepEqual(parseCountRange("613"), { min: 613, max: 613 });
  assert.deepEqual(parseCountRange("100〜300名"), { min: 100, max: 300 });
  assert.deepEqual(parseCountRange("約50名"), { min: 50, max: 50 });
  assert.deepEqual(parseCountRange("従業員 4,342人（2024年3月時点・連結）（単体：2,953人）"), { min: 4342, max: 4342 });
  assert.equal(parseCountRange("不明"), null);
  assert.equal(parseCountRange(""), null);
  assert.equal(countLabel("1200"), "1,200名");
  assert.equal(countLabel("100-300"), "100〜300名");
  assert.equal(countLabel("非公開"), "");
  assert.equal(yenLabel(30000000), "3,000万円");
  assert.equal(yenLabel(120000000), "1.2億円");
});
await ok("重ねる順：人が入れた値・元のデータ・架電が、自動の値より先", () => {
  const lead = { src: "csv", phone: "03-1111-2222", seg: { gyoshu: "建設業", gyokai: "建設", pref: "東京都", prefBy: "住所" },
    hearing: { target: 12, need: "困りごと：応募が少ない／ほしい人：新卒・中途", at: "2026-11-28T03:00:00Z" }, fill: { gyoshu: { v: "総合建設", by: "human", at: "2026-11-29T00:00:00Z" } } };
  const items = mergeFacts({ lead, data: { 従業員数: "250", 住所: "東京都千代田区丸の内1-1" },
    web: { employees: "999名", gyoshu: "Web の業種", pref: "大阪府", headcount: "30名", hiring: "新卒採用の情報あり", sources: ["https://www.example.co.jp/"] },
    media: { ev: { 会社データ: { 従業員数: 800, 資本金: 50000000 }, 卒年面: { 27: { 募集人数: { 下限: 21, 表記: "21〜25名" } } } }, url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html" },
    mynavi: { status: "listed", industry: "建設", url: "https://job.mynavi.jp/x" }, research: { employees: "70名", biz: "土木", location: "福岡県福岡市" } });
  assert.equal(item(items, "employees").v, "250名"); assert.equal(item(items, "employees").by, "src");
  assert.equal(item(items, "gyoshu").v, "総合建設"); assert.equal(item(items, "gyoshu").by, "human"); assert.match(item(items, "gyoshu").note, /業界：建設/);
  assert.match(item(items, "location").v, /東京都千代田区/); assert.equal(item(items, "location").pref, "東京都");
  assert.equal(item(items, "hires").v, "12名"); assert.equal(item(items, "hires").by, "call");
  assert.equal(item(items, "segments").v, "新卒・中途"); assert.equal(item(items, "segments").by, "call");
  assert.equal(item(items, "phoneKind").v, "固定電話");
  assert.equal(item(items, "capital").v, "5,000万円"); assert.equal(item(items, "capital").by, "media");
  assert.equal(items.length, FACT_ITEMS.length);
});
await ok("元のデータに無いときは マイナビの企業ページ → Web 調べ → 企業調査 → 推定 の順。どこにも無ければ未取得", () => {
  const base = { lead: { src: "bales", phone: "06-1111-2222", seg: { pref: "大阪府", prefBy: "電話" } } };
  const a = mergeFacts({ ...base, media: { ev: { 会社データ: { 従業員数: 800 }, 卒年面: { 27: { 募集人数: { 下限: 21, 表記: "" } }, 26: { 募集人数: { 下限: 9, 表記: "9名" } } } }, url: "https://m" },
    web: { employees: "120名", founded: 1985, capitalManYen: 3000 }, mynavi: { status: "listed", industry: "商社" } });
  assert.equal(item(a, "employees").v, "800名"); assert.equal(item(a, "employees").by, "media");
  assert.equal(item(a, "hires").v, "21名"); assert.match(item(a, "hires").src, /27卒/);   // 新しい卒年が先
  assert.equal(item(a, "gyoshu").v, "商社"); assert.equal(item(a, "segments").v, "新卒");
  assert.equal(item(a, "location").v, "大阪府"); assert.equal(item(a, "location").by, "guess");
  assert.equal(item(a, "founded").v, "1985年"); assert.equal(item(a, "capital").v, "3,000万円");
  const b = mergeFacts({ ...base, web: { employees: "120名", hiring: "中途採用の情報あり" }, research: { employees: "70名" } });
  assert.equal(item(b, "employees").v, "120名"); assert.equal(item(b, "employees").by, "web");
  assert.equal(item(b, "segments").v, "中途");
  const c = mergeFacts({ lead: { src: "csv", phone: "" } });
  assert.ok(c.every((x) => !x.v && x.how), "値が無い項目は、どうすれば埋まるかを持つ");
  // マイナビの採用実績（計画ではない）は、募集人数が無いときだけ・注記つき
  const d = mergeFacts({ ...base, media: { ev: { 採用実績系列: [{ 年: 2024, 人数: 5 }, { 年: 2025, 人数: 8 }] }, url: "https://m" } });
  assert.equal(item(d, "hires").v, "8名"); assert.match(item(d, "hires").note, /実績/);
});
await ok("埋まり具合を足し上げる", () => {
  const t = tallyFacts([{ employees: "src", gyoshu: "web", location: "-", hires: "-", segments: "media", phoneKind: "calc", founded: "-", capital: "-", n: 3 },
    { employees: "-", gyoshu: "web", location: "guess", hires: "call", segments: "-", phoneKind: "calc", founded: "-", capital: "-", n: 1 }]);
  assert.equal(t.all, 4);
  const e = t.items.find((x) => x.k === "employees"); assert.equal(e.have, 3); assert.equal(e.none, 1); assert.equal(e.rate, 0.75);
  assert.deepEqual(t.items.find((x) => x.k === "gyoshu").by, { web: 4 });
});

// ───── 営業時間（mchours.js）─────
await ok("文字の営業時間を読む", () => {
  assert.deepEqual(parseHoursText("平日 9:00〜18:00"), { open: 540, close: 1080, days: "平日", text: "平日 9:00〜18:00" });
  assert.equal(parseHoursText("午前9時から午後6時").text, "9:00〜18:00");
  assert.equal(parseHoursText("9時〜6時").text, "9:00〜18:00");
  assert.equal(parseHoursText("10:00-19:00（土日祝休み）").text, "平日 10:00〜19:00");
  assert.equal(parseHoursText("8:30～17:30 年中無休").days, "毎日");
  assert.equal(parseHoursText("平日 ９：００～１７：３０").text, "平日 9:00〜17:30");
  for (const bad of ["", "100-200名", "03-1234-5678", "2024-12-01", "12:00〜13:00", "随時", "22:00〜翌5:00"]) assert.equal(parseHoursText(bad), null, bad);
});
await ok("公式サイトの行から、見出しのある営業時間だけを拾う（勤務時間・本文の時刻は拾わない）", () => {
  assert.equal(siteHours(["会社概要", "営業時間", "平日 9:00〜18:00", "定休日 土日祝"]).text, "平日 9:00〜18:00");
  assert.equal(siteHours(["電話受付：10:00〜17:00（平日）"]).label, "電話受付");
  assert.equal(siteHours(["勤務時間 9:00〜18:00", "お電話は9時〜18時の間にどうぞ"]), null);
  assert.equal(siteHours([]), null);
});
await ok("Google の periods → 平日の営業時間", () => {
  const wk = [1, 2, 3, 4, 5].map((d) => ({ open: { day: d, hour: 9, minute: 0 }, close: { day: d, hour: 18, minute: 0 } }));
  assert.equal(periodsToWin(wk).text, "平日 9:00〜18:00");
  assert.equal(periodsToWin([...wk, { open: { day: 6, hour: 10, minute: 0 }, close: { day: 6, hour: 15, minute: 0 } }]).text, "毎日 9:00〜18:00");
  assert.equal(periodsToWin([]), null);
});
await ok("3つの出どころを1つに：聞いた値 → Google → 公式サイト。いる時間は別に添える", () => {
  const wk = [1, 2, 3, 4, 5].map((d) => ({ open: { day: d, hour: 10, minute: 0 }, close: { day: d, hour: 19, minute: 0 } }));
  const all = hoursOf({ gate: { biz: "平日 9:00〜17:00", hours: "午前" }, places: { found: true, periods: wk }, web: { bizHours: "平日 8:30〜17:30" } });
  assert.equal(all.text, "平日 9:00〜17:00"); assert.equal(all.by, "call"); assert.equal(all.iru, "午前"); assert.equal(all.win.close, 1020);
  assert.equal(hoursOf({ gate: {}, places: { found: true, periods: wk }, web: { bizHours: "平日 8:30〜17:30" } }).by, "places");
  assert.equal(hoursOf({ web: { bizHours: "平日 8:30〜17:30", bizHoursLabel: "受付時間" } }).src, "公式サイト（受付時間）");
  assert.equal(hoursOf({ gate: { hours: "夕方" } }).iru, "夕方");
  assert.equal(hoursOf({ gate: { hours: "夕方" } }).win, null);
  assert.equal(hoursOf({}), null);
  // 読めない書き方（「土日祝も営業」）でも、聞いた文字はそのまま出す。時刻が無いので掛け直しは動かさない
  const free = hoursOf({ gate: { biz: "土日祝も営業" } }); assert.equal(free.text, "土日祝も営業"); assert.equal(free.win, null);
});
await ok("掛け直しの時刻を営業時間の中へ寄せる", () => {
  const win = parseHoursText("平日 10:00〜17:00");
  const now = new Date("2026-12-01T01:00:00Z");   // 火 10:00 JST
  const at = (iso) => new Date(iso);
  // 翌日 9:00 → 翌日 10:15（始業の15分あと）
  assert.equal(fitToHours(at("2026-12-02T00:00:00Z"), win, { now }).at.toISOString(), "2026-12-02T01:15:00.000Z");
  // 翌日 17:00 → 翌日 16:30（終業の30分前）
  assert.equal(fitToHours(at("2026-12-02T08:00:00Z"), win, { now }).at.toISOString(), "2026-12-02T07:30:00.000Z");
  // 中に入っていれば動かさない
  const inside = fitToHours(at("2026-12-02T05:00:00Z"), win, { now }); assert.equal(inside.moved, false);
  // 今日の 17:30 で、寄せた先（16:30）がもう過ぎている → 次の平日の始まり。金曜なら月曜へ
  const late = fitToHours(at("2026-12-04T08:30:00Z"), win, { now: new Date("2026-12-04T08:00:00Z") });
  assert.equal(late.at.toISOString(), "2026-12-07T01:15:00.000Z"); assert.match(late.why, /営業時間/);
  // 営業時間が分からないときは何もしない
  assert.equal(fitToHours(at("2026-12-02T00:00:00Z"), null).moved, false);
});
await ok("Google の地図の情報：電話 → 会社名の順に上限の回数まで。名前の合わない結果は使わない（偽の Google）", async () => {
  const wk = [1, 2, 3, 4, 5].map((d) => ({ open: { day: d, hour: 9, minute: 0 }, close: { day: d, hour: 18, minute: 0 } }));
  const calls = [];
  const fake = (answers) => async (url, o) => { const q = JSON.parse(o.body).textQuery; calls.push(q); return new Response(JSON.stringify({ places: answers[calls.length - 1] || [] }), { status: 200 }); };
  // 1回目（電話）は別の会社が返る → 使わない。2回目（会社名＋都道府県）で当たる
  let r = await placesHours({ company: "株式会社テスト製作所", phone: "03-1111-2222", pref: "東京都" }, { key: "k", maxQ: 2,
    fetchFn: fake([[{ displayName: { text: "別の会社ビル管理" }, regularOpeningHours: { periods: wk } }], [{ id: "p1", displayName: { text: "テスト製作所 本社" }, regularOpeningHours: { periods: wk }, businessStatus: "OPERATIONAL" }]]) });
  assert.equal(r.found, true); assert.equal(r.queries, 2); assert.deepEqual(calls, ["03-1111-2222", "株式会社テスト製作所 東京都"]);
  // 上限1回なら電話だけで終わり、見つからない
  calls.length = 0;
  r = await placesHours({ company: "株式会社テスト製作所", phone: "03-1111-2222", pref: "東京都" }, { key: "k", maxQ: 1, fetchFn: fake([[]]) });
  assert.equal(r.found, false); assert.equal(r.queries, 1);
  // 回数の上限で止められたら、そこでやめる
  r = await placesHours({ company: "株式会社テスト製作所" }, { key: "k", fetchFn: async () => new Response("", { status: 429 }) });
  assert.equal(r.rateLimited, true);
});

// ───── 担当者の印象（mcimp.js）─────
await ok("印象：選べる値だけを残す。1つも無ければ付けない", () => {
  assert.deepEqual(cleanImp({ mood: "好意的", ease: "話しやすい", power: "決裁に近い" }, { person: " 田中 太郎 " }), { mood: "好意的", ease: "話しやすい", power: "決裁に近い", person: "田中 太郎" });
  assert.deepEqual(cleanImp({ mood: "否定的", ease: "変な値" }), { mood: "否定的" });
  assert.equal(cleanImp({ mood: "最高" }), null);
  assert.equal(cleanImp(null), null); assert.equal(cleanImp("好意的"), null);
  assert.equal(impText({ mood: "好意的", ease: "話しやすい", power: "決裁に近い" }), "印象 好意的・話しやすい・決裁に近い");
  assert.equal(impText({ mood: "普通", ease: "普通", power: "分からない" }), "印象 普通");
  assert.equal(impText({ power: "担当者" }), "決裁者ではない（担当者）");
  assert.equal(impText(null), "");
  assert.equal(IMP.mood.opts.length, 3);   // 1段目は3つだけ（入力を増やしすぎない）
});

// ───── 過去の履歴を見せないリスト（mcblind.js）─────
await ok("伏せる相手：管理者には見える・全員／インターンだけ", () => {
  const all = { hide_history: true, hide_scope: "all" }, intern = { hide_history: true, hide_scope: "intern" }, show = { hide_history: false, hide_scope: "all" };
  assert.equal(blindOn(all, { admin: false, intern: true }), true);
  assert.equal(blindOn(all, { admin: false, intern: false }), true);
  assert.equal(blindOn(all, { admin: true }), false);
  assert.equal(blindOn(intern, { admin: false, intern: true }), true);
  assert.equal(blindOn(intern, { admin: false, intern: false }), false);
  assert.equal(blindOn(show, { admin: false, intern: true }), false);
  assert.equal(blindOn({ hide_history: true }, { intern: false }), true);   // 前からある伏せたリスト（hide_scope なし）は全員に伏せる
  assert.equal(blindOn(null, {}), false);
  assert.equal(blindScope("x"), "all");
  assert.equal(blindLabel(intern), "インターンだけに伏せる"); assert.equal(blindLabel(show), "見せる");
});
await ok("伏せたリストの録音：かけた本人と、そのアポの担当 FS だけ", () => {
  assert.equal(recAllowed({ blind: false, caller: "a@x", u: "b@x" }), true);
  assert.equal(recAllowed({ blind: true, caller: "A@x", u: "a@x" }), true);
  assert.equal(recAllowed({ blind: true, caller: "a@x", fsEmail: "fs@x", u: "fs@x" }), true);
  assert.equal(recAllowed({ blind: true, caller: "a@x", fsEmail: "fs@x", u: "c@x" }), false);
  assert.equal(recAllowed({ blind: true, caller: "a@x", fsEmail: "", u: "" }), false);
});

// ───── アポの録音の一覧（mcaporec.js）─────
await ok("録音の様子・絞り込み・選ぶ欄", () => {
  assert.equal(recState({ rec: { recId: "r1" } }), "ok");
  assert.equal(recState({ rec: { status: "none" } }), "none");
  assert.equal(recState({ rec: null }), "wait");
  assert.equal(recState({ via: "mail", rec: null }), "mail");
  const items = [
    { id: 1, company: "A社", person: "佐藤", setter: "山田", setterKey: "y@x", fs: "鈴木", team: "A チーム", list: "11月リスト", listId: 3, rec: "ok" },
    { id: 2, company: "B社", person: "", setter: "田村", setterKey: "t@x", fs: "鈴木", team: "B チーム", list: "11月リスト", listId: 3, rec: "wait" },
    { id: 3, company: "C社", person: "", setter: "山田", setterKey: "y@x", fs: "", team: "A チーム", list: "失注リスト", listId: 5, rec: "none" },
  ];
  assert.deepEqual(filterApoRecs(items, { user: "y@x" }).map((a) => a.id), [1, 3]);
  assert.deepEqual(filterApoRecs(items, { team: "B チーム" }).map((a) => a.id), [2]);
  assert.deepEqual(filterApoRecs(items, { list: 5 }).map((a) => a.id), [3]);
  assert.deepEqual(filterApoRecs(items, { rec: true }).map((a) => a.id), [1]);
  assert.deepEqual(filterApoRecs(items, { q: "鈴木", user: "y@x" }).map((a) => a.id), [1]);
  const f = apoRecFacets(items);
  assert.deepEqual(f.people.map((p) => p.key).sort(), ["t@x", "y@x"]);
  assert.deepEqual(f.teams, ["A チーム", "B チーム"]);
  assert.deepEqual(f.lists.map((l) => l.id).sort(), [3, 5]);
});

// ───── Web 調べ（mccutweb.js）：会社概要の表から従業員数・設立・資本金、ついでに営業時間（偽のサイト）─────
await ok("Web 調べ：従業員数が足りない会社は会社概要を読み、設立・資本金・営業時間も拾う", async () => {
  const W = await import("../server/mccutweb.js");
  const PAGES = {
    "https://www.outline-test.co.jp/": `<html><body><a href="/company/">会社概要</a><a href="/recruit/">採用情報</a></body></html>`,
    "https://www.outline-test.co.jp/company/": `<html><body><table>
      <tr><th>設立</th><td>1985年4月</td></tr><tr><th>資本金</th><td>3,000万円</td></tr><tr><th>従業員数</th><td>128名（2026年4月現在）</td></tr>
      <tr><th>所在地</th><td>〒100-0005 東京都千代田区丸の内1-1-1</td></tr><tr><th>営業時間</th><td>平日 9:00〜17:30</td></tr></table></body></html>`,
  };
  const seen = [];
  const fakeFetch = async (u) => { seen.push(u); const b = PAGES[u]; return b == null ? new Response("nf", { status: 404, headers: { "content-type": "text/html" } }) : new Response(b, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }); };
  const deps = { fetchFn: fakeFetch, lookup: async () => ["203.0.113.7"], gap: 0, gbizOn: false, now: new Date("2026-12-01T03:00:00Z"), enqueueMynavi: () => 0, search: async () => [] };
  const r = await W.runCompany({ company: "株式会社アウトライン試験", web: "www.outline-test.co.jp", need: { emp: true } }, deps);
  assert.equal(r.data.employees, "128名"); assert.equal(r.data.founded, 1985); assert.equal(r.data.capitalManYen, 3000);
  assert.equal(r.data.bizHours, "平日 9:00〜17:30");
  assert.ok(r.data.filled.includes("employees") && r.data.filled.includes("bizHours"));
  assert.deepEqual(r.data.left, []);
  assert.ok(seen.includes("https://www.outline-test.co.jp/company/"), "会社概要を読んでいる");
  // 従業員数が企業調査で分かっていれば、サイトは読まない（読むページを増やさない）
  seen.length = 0;
  const r2 = await W.runCompany({ company: "株式会社アウトライン試験", web: "www.outline-test.co.jp", need: { emp: true }, research: { employees: "70名" } }, deps);
  assert.equal(r2.data.employees, "70名"); assert.equal(seen.filter((u) => !/robots/.test(u)).length, 0);
});

console.log(`すべて通りました（${n}件）`);
process.exit(0);
