// ASUMO のインテントと、SHOBO に移したもの（server/mcintent_*.js）が、同じ入力で同じ結果になるかを比べる（2026-11-30 福井さん Item 14）
//
// 何を比べるか（どれも ASUMO の関数と移した関数の両方に同じものを入れ、出てきたものをまるごと突き合わせる）：
//   1. 求人媒体（マイナビ）の企業ページの読み取り：ASUMO の試験に入っている実ページの断片（tests/fixtures/intent-proof/*.html）を全部
//      （媒体の URL の形・着地の判定・採用の事実・会社概要・インテントの入力の形）
//   2. 媒体の事実 → シグナル（前年の採用の失敗・卒年面の募集人数・初任給）：実ページ＋乱数で作った入力を、前回の控えをつないで2回ずつ
//   3. 採用ページの読み取りと前回比（extractRecruit・diffRecruit）：実ページの断片を2枚ずつ組にして
//   4. 点・帯・半減期・期限（summarizeIntent）と、その場で作るシグナル（ATS の更改期・人事の薄さ・先回り）：乱数の入力で
//
// 使い方（ASUMO のリポジトリは読むだけ。何も書き込まない）：
//   node --import file:///C:/Users/shofu/asumo/node_modules/tsx/dist/loader.mjs dev/mcintent_asumo_check.mjs
//   ASUMO の場所が違うときは ASUMO_DIR=<場所>。ASUMO が無い環境では比べずに終わる（本番の precheck では回さない）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ASUMO = process.env.ASUMO_DIR || "C:/Users/shofu/asumo";
if (!fs.existsSync(path.join(ASUMO, "lib", "signals", "triggers.ts"))) { console.log(`ASUMO が見つからないので比べません（${ASUMO}）`); process.exit(0); }
const A = (p) => import(pathToFileURL(path.join(ASUMO, p)).href);
const K = (p) => import(pathToFileURL(path.join(ROOT, "server", p)).href);

// ASUMO の media-intent.ts は DB につなぐ部分を持つので、純関数の部分だけを一時ファイルに写して読む（ASUMO の中には書かない）
function asumoMediaIntentFile() {
  const src = fs.readFileSync(path.join(ASUMO, "lib", "signals", "media-intent.ts"), "utf8");
  const cut = src.indexOf("/* ============================ DB 配線");
  assert.ok(cut > 0, "ASUMO の media-intent.ts の形が変わった（DB 配線の区切りが無い）");
  const abs = (rel) => pathToFileURL(path.join(ASUMO, "lib", "signals", rel + ".ts")).href;
  const body = src.slice(0, cut)
    .replace(/^import \{ sql \} from "drizzle-orm";$/m, "")
    .replace(/^import \{ db \} from "\.\.\/db";$/m, "")
    .replace(/^import \{ attributeDefs, companyAttributes \} from "\.\.\/db\/schema";$/m, "")
    .replace(/^import \{ nowIso \} from "\.\.\/helpers";$/m, "")
    .replace(/^import \{ currentSnapshotRow, recordSignals, saveSnapshotRow \} from "\.\/repo";$/m, "")
    .replace(/from "\.\/([a-z-]+)"/g, (_, r) => `from ${JSON.stringify(abs(r))}`)
    .replace(/from "\.\.\/research\/media"/g, `from ${JSON.stringify(pathToFileURL(path.join(ASUMO, "lib", "research", "media.ts")).href)}`);
  assert.ok(!/from "\.\.?\//.test(body), "写した media-intent に相対の import が残っている");
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mcintent-asumo-")), "media-intent-pure.ts");
  fs.writeFileSync(f, body);
  return pathToFileURL(f).href;
}

const [aMedia, aOutline, aEv, aDetect, aTrig] = await Promise.all([A("lib/research/media.ts"), A("lib/research/outline.ts"), A("lib/signals/evidence.ts"), A("lib/signals/detect.ts"), A("lib/signals/triggers.ts")]);
const aMI = await import(asumoMediaIntentFile());
const [kMedia, kDetect, kTrig] = await Promise.all([K("mcintent_media.js"), K("mcintent_detect.js"), K("mcintent_triggers.js")]);

// 比べ方：JSON にして同じか（undefined の項目は JSON に出ないので、TS の「書かない」と JS の「書かない」を同じに扱う）
const J = (v) => JSON.parse(JSON.stringify(v ?? null));
let n = 0, failed = 0;
const fails = [];
function same(what, a, k) {
  n++;
  try { assert.deepStrictEqual(J(k), J(a)); }
  catch (e) { failed++; if (fails.length < 8) fails.push(`${what}\n  ASUMO: ${JSON.stringify(J(a)).slice(0, 300)}\n  移植: ${JSON.stringify(J(k)).slice(0, 300)}`); }
}
// 再現できる乱数（毎回同じ入力で比べる）
let seed = 20261130;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const NOW = new Date("2026-11-30T03:00:00.000Z");

/* ---------- 1. 媒体の企業ページの読み取り（実ページの断片） ---------- */
const FIX = path.join(ASUMO, "tests", "fixtures", "intent-proof");
const pages = fs.readdirSync(FIX).filter((f) => f.endsWith(".html")).map((f) => {
  const html = fs.readFileSync(path.join(FIX, f), "utf8");
  // 先頭の注記に「実ページ <URL>」がある。無ければファイル名（mynavi-27-205861）から組み立てる
  const m = /(https?:\/\/job\.mynavi\.jp\/[^\s（）()]+|https?:\/\/job\.rikunabi\.com\/[^\s（）()]+)/.exec(html.slice(0, 600));
  const fm = /mynavi2?(\d{2})?-?(\d{2})-(\d+)/.exec(f);
  const url = m ? m[1] : fm ? `https://job.mynavi.jp/${fm[2]}/pc/search/corp${fm[3]}/outline.html` : "https://job.mynavi.jp/27/pc/search/corp1/outline.html";
  return { f, html, url };
});
const evidences = [];
for (const p of pages) {
  same(`parseMediaUrl ${p.f}`, aMedia.parseMediaUrl(p.url), kMedia.parseMediaUrl(p.url));
  same(`mediaLandingProblem ${p.f}`, aMedia.mediaLandingProblem(p.url, p.url), kMedia.mediaLandingProblem(p.url, p.url));
  same(`isPreviousCyclePage ${p.f}`, aMedia.isPreviousCyclePage(p.html, p.url), kMedia.isPreviousCyclePage(p.html, p.url));
  const ref = aMedia.parseMediaUrl(p.url) || aMedia.parseMediaUrl("https://job.mynavi.jp/27/pc/search/corp1/outline.html");
  const am = aMedia.extractMediaRecruit(p.html, ref, p.url), km = kMedia.extractMediaRecruit(p.html, J(ref), p.url);
  same(`extractMediaRecruit ${p.f}`, am, km);
  const ao = aOutline.extractCompanyOutline(p.html, p.url, NOW), ko = kMedia.extractCompanyOutline(p.html, p.url, NOW);
  same(`extractCompanyOutline ${p.f}`, ao, ko);
  same(`outlineHasAny ${p.f}`, aOutline.outlineHasAny(ao), kMedia.outlineHasAny(ko));
  const ae = aEv.evidenceFromMedia(am, { url: p.url, industry: "製造業", outline: aEv.outlineFactsOf(ao) });
  const ke = kMedia.evidenceFromMedia(km, { url: p.url, industry: "製造業", outline: kMedia.outlineFactsOf(ko) });
  same(`evidenceFromMedia ${p.f}`, ae, ke);
  evidences.push(ae);
}
// 採用データ（employment.html）がクエリ付きの URL に転送されたとき、パス形式の同じ面を組み立てる
for (const [u, to] of [["https://job.mynavi.jp/27/pc/search/corp90439/outline.html", "https://job.mynavi.jp/27/pc/corpinfo/displayEmployment/index?corpId=90439&recruitingCourseId=27043137"],
  ["https://job.mynavi.jp/28/pc/search/corp1/outline.html", "https://job.mynavi.jp/28/pc/corpinfo/displayEmployment/index?corpId=2&recruitingCourseId=9"]]) {
  same(`mynaviCourseUrlFromRedirect ${to}`, aMedia.mynaviCourseUrlFromRedirect(aMedia.parseMediaUrl(u), to), kMedia.mynaviCourseUrlFromRedirect(kMedia.parseMediaUrl(u), to));
}
for (const [a, b] of [["https://job.mynavi.jp/26/pc/search/corp67448/outline.html", "https://job.mynavi.jp/finish/2026/finish26.html"], ["https://job.mynavi.jp/27/pc/search/corp1/outline.html", "https://job.mynavi.jp/28/pc/search/corp1/outline.html"],
  ["https://job.mynavi.jp/27/pc/search/corp1/outline.html", "https://www.example.co.jp/"], ["https://www.example.co.jp/recruit/", "https://job.mynavi.jp/27/pc/search/corp5/outline.html"]]) {
  same(`mediaLandingProblem ${a} → ${b}`, aMedia.mediaLandingProblem(a, b), kMedia.mediaLandingProblem(a, b));
}
for (const t of ["10～15名", "若干名", "5名", "0名", "1,200名", "", "未定"]) same(`parsePlannedHeadcount ${t}`, aMedia.parsePlannedHeadcount(t), kMedia.parsePlannedHeadcount(t));
const nPages = n;

/* ---------- 2. 媒体の事実 → シグナル（前回の控えをつないで2回） ---------- */
function randMedia() {
  const gy = pick([2026, 2027, 2028]);
  const hiring = [];
  for (let y = 2025; y >= 2023; y--) if (rnd() < 0.85) { const hired = ri(0, 40), left = ri(0, Math.max(0, hired)); hiring.push({ year: y, hired, left: rnd() < 0.8 ? left : null, retention: rnd() < 0.8 && hired ? Math.round(((hired - left) / hired) * 1000) / 10 : null }); }
  const pv = ri(0, 60);
  const plannedText = pick([`${pv}名`, `${pv}～${pv + ri(1, 10)}名`, "若干名", `${pv}名程度`]);
  return { kind: "マイナビ", sourceGradYear: gy, isPreviousCycle: rnd() < 0.3, hiring, planned: rnd() < 0.85 ? kMedia.parsePlannedHeadcount(plannedText) : null, plannedBreakdown: "", target: "", selection: "", documents: "",
    contactChannels: [], briefing: "", entryRoute: { opsScore: 0 },
    quotes: [...(rnd() < 0.8 ? [{ label: "初任給", value: pick([`大卒 月給${ri(18, 30)}万円`, `月給${ri(190, 300)},000円（大卒）`, `大学卒：${ri(200000, 300000)}円`]) }] : []),
      ...(rnd() < 0.3 ? [{ label: "採用実績（人数）", value: "昨年度は計画に届かず追加募集を行いました" }] : [])] };
}
function chain(ev1, ev2, url) {
  const at1 = new Date(NOW.getTime() - ri(30, 400) * 864e5).toISOString(), at2 = NOW.toISOString();
  const a1 = aMI.mediaIntent({ evidence: ev1, prev: null, now: new Date(at1), observedAt: at1, url });
  const k1 = kMedia.mediaIntent({ evidence: J(ev1), prev: null, now: new Date(at1), observedAt: at1, url });
  same("mediaIntent 1回目 hits", a1.hits, k1.hits); same("mediaIntent 1回目 findings", a1.findings, k1.findings); same("mediaIntent 1回目 state", a1.state, k1.state);
  same("mediaFingerprint", aMI.mediaFingerprint(a1.state), kMedia.mediaFingerprint(J(k1.state)));
  const a2 = aMI.mediaIntent({ evidence: ev2, prev: aMI.parseMediaState(JSON.stringify(a1.state)), now: new Date(at2), observedAt: at2, url });
  const k2 = kMedia.mediaIntent({ evidence: J(ev2), prev: kMedia.parseMediaState(J(k1.state)), now: new Date(at2), observedAt: at2, url });
  same("mediaIntent 2回目 hits", a2.hits, k2.hits); same("mediaIntent 2回目 findings", a2.findings, k2.findings); same("mediaIntent 2回目 state", a2.state, k2.state);
  return [...a1.hits, ...a2.hits];
}
const sigSeen = new Set();
for (let i = 0; i < evidences.length; i++) for (const h of chain(evidences[i], evidences[(i + 1) % evidences.length], pages[i].url)) sigSeen.add(h.signal);
for (let i = 0; i < 400; i++) {
  const m1 = randMedia(), m2 = rnd() < 0.5 ? { ...randMedia(), sourceGradYear: m1.sourceGradYear } : randMedia();
  const e1 = aEv.evidenceFromMedia(m1, { url: "u" }), e2 = aEv.evidenceFromMedia(m2, { url: "u" });
  same("evidenceFromMedia（乱数）", e1, kMedia.evidenceFromMedia(J(m1), { url: "u" }));
  for (const h of chain(e1, e2, "u")) sigSeen.add(h.signal);
}
const nMedia = n - nPages;

/* ---------- 3. 採用ページの読み取りと前回比 ---------- */
const sitePages = pages.filter((p) => !/mynavi|^media-/.test(p.f));
const extracts = sitePages.map((p) => {
  const a = aDetect.extractRecruit(p.html, ["job.mynavi.jp"], [{ href: "https://job.mynavi.jp/28/pc/search/corp1/outline.html", text: "マイナビ2028" }]);
  same(`extractRecruit ${p.f}`, a, kDetect.extractRecruit(p.html, ["job.mynavi.jp"], [{ href: "https://job.mynavi.jp/28/pc/search/corp1/outline.html", text: "マイナビ2028" }]));
  same(`extractFingerprint ${p.f}`, aDetect.extractFingerprint(a), kDetect.extractFingerprint(J(a)));
  return a;
});
for (let i = 0; i < extracts.length; i++) for (const j of [i + 1, i + 3]) {
  const prev = extracts[i], next = extracts[j % extracts.length], at = NOW.toISOString();
  const a = aDetect.diffRecruit({ prev, next, observedAt: at, url: "https://x.example/recruit/", prevUrl: "https://x.example/recruit/old" });
  same(`diffRecruit ${sitePages[i].f}→${sitePages[j % extracts.length].f}`, a, kDetect.diffRecruit({ prev: J(prev), next: J(next), observedAt: at, url: "https://x.example/recruit/", prevUrl: "https://x.example/recruit/old" }));
  for (const h of a) sigSeen.add(h.signal);
}
same("diffRecruit 初回", aDetect.diffRecruit({ prev: null, next: extracts[0], observedAt: NOW.toISOString(), url: "u" }), kDetect.diffRecruit({ prev: null, next: J(extracts[0]), observedAt: NOW.toISOString(), url: "u" }));
const nSite = n - nPages - nMedia;

/* ---------- 4. 点・帯・半減期・期限・その場で作るシグナル ---------- */
const KEYS = Object.keys(aDetect.SIGNAL_DEFS);
same("SIGNAL_DEFS", aDetect.SIGNAL_DEFS, kDetect.SIGNAL_DEFS);
same("TRIGGERS", aTrig.TRIGGERS, kTrig.TRIGGERS);
for (let i = 0; i < 600; i++) {
  const now = new Date(NOW.getTime() - ri(0, 365) * 864e5);
  const hits = Array.from({ length: ri(0, 6) }, () => {
    const d = aDetect.SIGNAL_DEFS[pick(KEYS)], st = rnd() < 0.5 ? Math.round(rnd() * 100) / 100 : null;
    return { signal: d.key, kind: d.kind, confidence: d.confidence, weight: (d.weight ?? 1) * (st ?? 1), observedAt: new Date(now.getTime() - ri(-5, 800) * 864e5).toISOString(), evidence: d.label, ...(st != null ? { strength: st } : {}) };
  });
  same("summarizeIntent", aTrig.summarizeIntent(hits, now), kTrig.summarizeIntent(J(hits), now));
  same("intentScore", aTrig.intentScore(hits, now), kTrig.intentScore(J(hits), now));
  for (const h of hits) { same("freshness", aTrig.freshness(h, now), kTrig.freshness(J(h), now)); same("freshnessLabel", aTrig.freshnessLabel(h, now), kTrig.freshnessLabel(J(h), now)); }
  same("applyPreemptive", aDetect.applyPreemptive(hits, now), kDetect.applyPreemptive(J(hits), now));
  const ats = pick(["", "i-web", "リクナビHRTech", "なし", "sonar ATS", "未導入"]);
  same("atsRenewalSignal", aDetect.atsRenewalSignal(ats, now), kDetect.atsRenewalSignal(ats, now));
  const v = { hire: rnd() < 0.8 ? ri(0, 60) : null, employees: rnd() < 0.8 ? ri(5, 2000) : null, hasRivalAts: rnd() < 0.5 };
  same("hrThinSignal", aDetect.hrThinSignal(v, now), kDetect.hrThinSignal(v, now));
}
for (let s = -5; s <= 105; s++) same(`intentBand ${s}`, aTrig.intentBand(s), kTrig.intentBand(s));
const nScore = n - nPages - nMedia - nSite;

console.log(`ASUMO と比べた数：媒体のページ ${nPages}・媒体のシグナル ${nMedia}・採用ページ ${nSite}・点と帯 ${nScore}（実ページ ${pages.length}枚）`);
console.log(`起きたシグナル（比べた中で）：${[...sigSeen].sort().join("・")}`);
if (failed) { console.log(fails.join("\n")); console.log(`${failed} 件 ASUMO と違いました（比べた ${n} 件）`); process.exit(1); }
console.log(`すべて ASUMO と同じでした（比べた ${n} 件）`);
