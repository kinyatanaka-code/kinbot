// mccutweb.js — 切り口に足りない情報を、AI を使わずに Web 検索と公式サイトの読み取りで埋める（2026-11-30 福井さん
//   「Claude のトークンや Gemini API に頼らずに、ワークフロー的な Web 検索とスクレイピングで、リードの不足情報（切り口で使う情報）の調査を
//    すべてのかけるリストで行えるように」）
//
// なぜ別に作ったか：
//   企業調査（mcplay.js の researchPump → mcresearch.js）は「かける」に出す前の下調べで、閉じていない・保管でないリストの、まだ調べていない会社だけを見る。
//   切り口（mccuts.js）が数える範囲（MOCHICA の閉じていないリスト全部。保管のリストも入る）とずれていて、都道府県・業種・競合 ATS などは
//   調べても切り口に入っていなかった。ここでは「切り口で値が分からない会社」だけを選び、足りない項目だけを調べて埋める。
//
// 流れ（1社ごと。会社名の鍵 ckey で1回だけ調べ、同じ会社がいくつのリストにあっても重ねて調べない）：
//   ① 足りない項目を見る（都道府県が住所から分かっていない・業種が無い・採用の情報が無い・競合 ATS が分からない・公式 LINE が分からない・マイナビ未確認）
//   ② 手持ちの企業調査（research）から埋める（通信なし）
//   ③ gBizINFO（国の法人情報・無料）で本社の住所・業種・公式サイト
//   ④ 公式サイトを決める：元のデータ → 企業調査で見つけたサイト → gBizINFO → 最後に鍵のいらない Web 検索（1社1回まで・1日の上限あり）
//   ⑤ 公式サイトのトップ・会社概要・採用ページを読む（robots.txt を守る・1社3ページまで・ページの間を空ける）
//      → 住所（都道府県・市区町村）・事業内容（業種・業界）・従業員数・ATS のリンク・公式 LINE・今の募集（新卒・中途・採用人数）
//   ⑥ マイナビの掲載が未確認なら、いまあるマイナビの調べの順番に入れる（mccall.js の mynaviEnqueue）
//   ⑦ 保存（mc_cut_web）。切り口と「条件で割り振る」の式（mccall.js の SEG_DIMS・mccuts.js）が、元のデータで分からないときにここの値を読む
//
// 大事にしていること：
//   ・AI は使わない（Gemini・Claude の費用を増やさない）。抜き出しは決まった言い回しと URL の形だけ
//   ・見つからないものは空にする（それらしい値で切り口を間違わせない）。採用の情報は mcfresh.js の「今の募集か」の関所を通ったものだけ
//   ・競合 ATS は「公式サイトから ATS へのリンクがある」までしか言えない（中途用の ATS のこともある）ので「要確認」と分けて出す
//   ・自動で回すのは夜の窓（21:00〜翌7:00）だけ。何もしなければ動く（2026-12-25 オーナー）。切り口の画面の「止める」か、環境変数 MCCALL_CUTWEB=0 で止められる
//   ・1日の上限は DB の「今日調べた数」から数える（再起動で 0 に戻って上限を超えた 11/19〜20 の失敗をくり返さない）
import { inNight, regNightJob } from "./mcnight.js";
import { promises as dnsP } from "node:dns";
import { dbPool } from "./db.js";
import { freeWebSearch, gbizFor, pickOfficial, corpKey, recruitFacts } from "./mcresearch.js";
import { gbizConfigured } from "./gbizinfo.js";
import { prefFromAddress, cityFromAddress, ckeyOf } from "./mcseg.js";
import { Industry } from "./mcmodel_industry.js";
import { extractEmployeesRegex } from "./companyenrich.js";
import { lineInHtml } from "./mcxmark.js";
import { recruitClock, CHECK_V, STALE_DAYS } from "./mcfresh.js";
import { ensureXd } from "./mcxdata.js";
import { mynaviEnqueue, refreshSeg } from "./mccall.js";
import { SEG_V } from "./mcseg.js";
import { extractCompanyOutline } from "./mcintent_media.js";   // ASUMO の会社概要の読み取り（設立・資本金・従業員数。表と定義リストを形のまま読む）
import { siteHours } from "./mchours.js";                     // 公式サイトに書いてある営業時間（読んだページのついでに拾う。お金はかからない）
import { listKeyOfLead, rowKeyOfLead, rowOfLead } from "./mcrowlink.js";   // リード⇄行の結び方（server/mcrowlink.js）

const P = () => dbPool();
const BIZ = "MOCHICA";
export const WEB_V = 1;   // 抜き出し方を変えたら上げる（古い結果は調べ直す）
const DAILY = Math.max(0, parseInt(process.env.MCCALL_CUTWEB_DAILY || "1500", 10) || 0);            // 1日に調べる会社の上限
const SEARCH_DAILY = Math.max(0, parseInt(process.env.MCCALL_CUTWEB_SEARCH_DAILY || "300", 10) || 0); // そのうち Web 検索を使う会社の上限（企業調査・マイナビと同じ検索先を分け合うので小さく）
const CONC = Math.max(1, Math.min(4, parseInt(process.env.MCCALL_CUTWEB_CONC || "2", 10) || 2));
const PAGE_GAP_MS = 1000;   // 同じサイトのページを続けて読むときの間（相手のサーバーに負担をかけない）
const PAGE_MS = 8000;       // 1ページを待つ時間
const MAX_MS = 60000;       // 1社にかける時間の上限
const killed = () => process.env.MCCALL_CUTWEB === "0";
// 自動の Web 調べは、夜の窓（21:00〜翌7:00）だけ既定で回す（2026-12-25 オーナー）。止めるのは MCCALL_CUTWEB=0 か、切り口の画面の「止める」。
//   2026-12-01 に止めていたのは、60秒ごとに全リードの重い集計を流して DB のつなぎをふさいでいたため。なので
//   ・業務時間中は動かさない（cutWebPump の inNight）・会社は PICK_N 社ずつまとめて選ぶ（重い集計は1〜2時間に1回）
//   ・調べる会社が無い・選べなかったときは PICK_REST_MS 休む（同じ集計を毎分くり返さない）
const PICK_N = 300, PICK_REST_MS = 30 * 60e3;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// 項目（切り口のどれを埋めるか）。画面の「足りない項目」の並びもこの順
export const FIELDS = [
  { k: "pref", label: "都道府県（住所）", cuts: "都道府県" },
  { k: "gyoshu", label: "業種・業界", cuts: "業種・業界" },
  { k: "recruit", label: "採用の情報（新卒・中途・人数）", cuts: "採用ニーズ・採用人数" },
  { k: "ats", label: "競合 ATS", cuts: "競合 ATS の利用" },
  { k: "line", label: "公式 LINE", cuts: "公式 LINE の利用" },
  { k: "mynavi", label: "マイナビ掲載", cuts: "マイナビ掲載" },
  // 従業員数は切り口には無いが、会社の項目（mcfacts.js）・対象外の判定・トークの規模感に使う（2026-12-01 第5段）
  { k: "emp", label: "従業員数", cuts: "（切り口なし）会社の項目" },
];
export const STEPS = [
  { k: "need", label: "足りない項目を見る" },
  { k: "have", label: "手持ちの企業調査から" },
  { k: "gbiz", label: "gBizINFO" },
  { k: "site", label: "公式サイトを決める" },
  { k: "read", label: "公式サイトを読む" },
  { k: "mynavi", label: "マイナビ" },
  { k: "save", label: "保存して切り口に反映" },
];

// ───── 読み取り（通信しない。試験から直接呼べる） ─────
import { nk as nk } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const unEnt = (s) => String(s || "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_, n) => { const c = +n; return c > 0 && c < 0x10ffff ? String.fromCodePoint(c) : " "; });
// HTML → 行の並び。会社概要は表（<th>所在地</th><td>東京都…</td>）が多いので、セルと段落の切れ目を改行にして「見出しの次の行が値」と読めるようにする
export function textLines(html) {
  const s = String(html || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|td|th|dt|dd|h[1-6]|section|table|ul|ol|header|footer|span)>/gi, "\n").replace(/<[^>]+>/g, " ");
  return unEnt(s).split(/\n/).map((x) => nk(x)).filter(Boolean);
}
// 見出し（labels）の値：同じ行の「見出し：値」か、見出しだけの行の次の行
export function labeled(lines, labelRe, { max = 80, test = null } = {}) {
  const re = new RegExp(`^(?:【|■|●|◆|・)?\\s*(?:${labelRe})\\s*(?:】)?\\s*[:：]?\\s*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re); if (!m) continue;
    //   値が2行に分かれていることがある（「〒600-8000」の次の行に「京都府…」）ので、次の2行をつないだものも見る
    for (const v0 of [m[1], lines[i + 1] || "", `${lines[i + 1] || ""} ${lines[i + 2] || ""}`]) {
      const v = nk(v0).replace(/^[:：|｜]\s*/, "").slice(0, max);
      if (v.length < 2 || v.length >= max && !test) continue;
      if (test ? test(v) : true) return v;
    }
  }
  return "";
}
// 住所 → 都道府県・市区町村。本社の見出し → 郵便番号のある行 の順（支店の住所を拾わないよう、見出しのある本社を先に見る）
export function addressOf(lines) {
  const ok = (v) => !!prefFromAddress(v) && !/支店|営業所|工場|出張所|事業所/.test(v.slice(0, 6));
  let a = labeled(lines, "本社所在地|本店所在地|本社住所|本社|本店|所在地|住所|所在", { max: 90, test: ok });
  if (!a) { const l = lines.find((x) => /〒\s*\d{3}\s*[-－ー−]\s*\d{4}/.test(x) && prefFromAddress(x)); if (l) a = l.replace(/^.*?〒\s*\d{3}\s*[-－ー−]\s*\d{4}\s*/, "").slice(0, 90); }
  if (!a) return null;
  const pref = prefFromAddress(a); if (!pref) return null;
  return { pref, city: cityFromAddress(a, pref), addr: a.slice(0, 60) };
}
// 事業内容（業種の言葉）。メニューの並び（「事業内容 会社概要 採用情報」）を拾わないよう、空白で区切った語が並ぶものは使わない
export function industryOf(lines) {
  const v = labeled(lines, "事業内容|事業概要|主な事業|主要事業|業務内容|業種|事業領域", { max: 60, test: (x) => (x.match(/ /g) || []).length < 3 && !/会社概要|採用情報|お問い合わせ|アクセス/.test(x) });
  return v.replace(/。.*$/, "").slice(0, 40);
}

// ATS（採用管理）のドメイン。kinbot-for-mochica の利用 ATS 判定（ASUMO から移した REGISTRY）の ATS の種類だけ。
//   ベンダーの宣伝ページ（hrmos.co/ のようなトップ）を拾わないよう、会社ごとのページ（パスがある・サブドメインがある）だけを数える
const ATS = [
  [["career-cloud.asia"], "採用一括かんりくん"], [["axol.jp"], "AOL"], [["hrmos.co"], "HRMOS"], [["i-web.jp", "i-webs.jp", "i-web.jpn.com"], "i-web"],
  [["sonar-ats.jp", "snar.jp"], "sonar ATS"], [["jobsuite.jp", "jposting.net"], "JobSuite"], [["herp.careers", "herp.cloud"], "HERP"], [["talentio.com"], "Talentio"],
  [["saiyo-kakaricho.com"], "採用係長"], [["en-gage.net"], "engage"], [["arwrk.net"], "Airワーク"], [["e2r.jp"], "e2R"], [["talent-p.net"], "タレントパレット"],
  [["job-gear.net", "job-gear.jp"], "JOBGEAR"], [["hitomgr.jp", "saiyo-job.jp"], "HITO-Manager"], [["hito-link.jp"], "HITO-Link"], [["greenhouse.io"], "Greenhouse"],
  [["lever.co"], "Lever"], [["myworkdayjobs.com"], "Workday"], [["smartrecruiters.com"], "SmartRecruiters"], [["workable.com"], "Workable"], [["mochica.jp"], "MOCHICA"],
];
// ジョブカンは勤怠などほかの製品もあるので、採用管理（ats.jobcan.jp など）だけ
const JOBCAN_ATS = /(^|\.)(ats|recruit|saiyo)[.-][a-z0-9.-]*jobcan\.(jp|ne\.jp)$|(^|\.)jobcan\.(jp|ne\.jp)$/;
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
const hostIs = (h, d) => h === d || h.endsWith(`.${d}`);
export function atsOfUrls(urls) {
  const out = new Map();
  for (const u of urls) {
    let x; try { x = new URL(u); } catch { continue; }
    const h = x.hostname.toLowerCase(); const tenant = (x.pathname.replace(/\/+$/, "") !== "") || !/^(www\.)?[^.]+\.[^.]+(\.jp)?$/.test(h) || /^[^.]+\.(hrmos\.co|herp\.careers|talentio\.com|snar\.jp|e2r\.jp)$/.test(h);
    if (!tenant) continue;
    let name = ""; for (const [ds, n] of ATS) if (ds.some((d) => hostIs(h, d))) { name = n; break; }
    if (!name && /jobcan\.(jp|ne\.jp)$/.test(h) && JOBCAN_ATS.test(h) && /ats|recruit|saiyo/.test(`${h}${x.pathname}`)) name = "ジョブカン採用管理";
    if (name && !out.has(name)) out.set(name, u.slice(0, 200));
  }
  return [...out].map(([name, url]) => ({ name, url }));
}
// ページの中のリンク（a・iframe・form・script）。相対の URL は読んだページから直す
export function linksOf(html, base) {
  const out = []; const s = String(html || "");
  for (const m of s.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
    try { out.push({ url: new URL(unEnt(m[1]).trim(), base).href, text: nk(unEnt(m[2].replace(/<img[^>]*alt=["']([^"']*)["'][^>]*>/gi, " $1 ").replace(/<[^>]+>/g, " "))).slice(0, 60) }); } catch {}
  }
  for (const m of s.matchAll(/<(?:iframe|script|form)\b[^>]*?(?:src|action)\s*=\s*["']([^"']+)["']/gi)) { try { out.push({ url: new URL(unEnt(m[1]).trim(), base).href, text: "" }); } catch {} }
  return out.filter((l) => /^https?:/.test(l.url));
}
const baseDomain = (h) => { const p = String(h || "").replace(/^www\./, "").split("."); return p.slice(/\.(co|or|ne|ac|go|ed|lg|gr)\.jp$/.test(h) ? -3 : -2).join("."); };
// 会社概要・採用のページを選ぶ（同じ会社のサイトの中だけ。採用はサブドメイン recruit.〜 も可）
export function pickPages(links, site) {
  const bd = baseDomain(hostOf(site)); const same = (u) => { const h = hostOf(u); return h && baseDomain(h) === bd; };
  const skip = /\.(pdf|jpe?g|png|gif|zip|docx?|xlsx?)(\?|$)/i;
  const score = (l, txtRe, urlRe) => (txtRe.test(l.text) ? 3 : 0) + (urlRe.test(l.url.replace(/^https?:\/\/[^/]+/, "")) ? 2 : 0) + (urlRe.test(hostOf(l.url)) ? 1 : 0);
  const best = (txtRe, urlRe) => links.filter((l) => same(l.url) && !skip.test(l.url) && l.url.split("#")[0].replace(/\/$/, "") !== String(site).replace(/\/$/, ""))
    .map((l) => ({ ...l, s: score(l, txtRe, urlRe) })).filter((l) => l.s >= 2).sort((a, b) => b.s - a.s || a.url.length - b.url.length)[0];
  const about = best(/会社概要|会社情報|企業情報|企業概要|会社案内|会社紹介|企業データ|法人概要|事業所概要/, /company|about|corporate|profile|outline|gaiyo|gaiyou|kaisya|kaisha|overview/i);
  const recruit = best(/採用|リクルート|求人|募集|新卒|中途|キャリア|エントリー/, /recruit|saiyo|saiyou|career|jobs?\b|entry|employ/i);
  return { about: about ? about.url.split("#")[0] : "", recruit: recruit ? recruit.url.split("#")[0] : "" };
}

// ───── 通信（相手に優しく・危ない先には行かない） ─────
// 社内の機械（localhost・社内の IP）を読ませないよう、IP の直書き・内向きの名前は読まない
export function safeUrl(u) {
  let x; try { x = new URL(String(u || "").trim()); } catch { return ""; }
  if (!/^https?:$/.test(x.protocol) || x.username || x.password) return "";
  //   末尾のドット（「localhost.」）も同じ名前として見る。公開の名前のまま IP を指す名前（nip.io など）も読まない
  const h = x.hostname.toLowerCase().replace(/\.+$/, "");
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /^0x/.test(h)
    || /(^|\.)(localhost|localdomain|local|internal|lan|home|corp|nip\.io|sslip\.io|xip\.io)$/.test(h)) return "";
  if (x.port && !["80", "443"].includes(x.port)) return "";
  return x.href;
}
// 社内・自分自身の IP か（名前を引いた先がここなら読まない）
export function privateIp(ip) {
  const s = String(ip || "").toLowerCase();
  if (s.includes(":")) {
    const m4 = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m4) return privateIp(m4[1]);
    return s === "::1" || s === "::" || /^(fc|fd|fe[89ab])/.test(s);
  }
  const p = s.split(".").map(Number); if (p.length !== 4 || p.some((x) => !(x >= 0 && x <= 255))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
const realLookup = async (h) => (await dnsP.lookup(h, { all: true })).map((x) => x.address);
// 文字コード：日本の会社のサイトは Shift_JIS・EUC-JP がまだ多い（UTF-8 として読むと文字化けして何も抜き出せない）
function decode(buf, ctype) {
  const head = Buffer.from(buf.slice(0, 4000)).toString("latin1");
  const cs = (String(ctype || "").match(/charset=["']?([\w-]+)/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
  const name = /shift.?jis|sjis|x-sjis|windows-31j|cp932/i.test(cs) ? "shift_jis" : /euc-?jp/i.test(cs) ? "euc-jp" : "utf-8";
  try { return new TextDecoder(name).decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); }
}
//   lookup：名前を IP に引く（試験では偽物）。allow：別のサイトへ飛ばされたとき、そこを読んでよいか（robots.txt）。signal：1社の打ち切り
export async function fetchHtml(url, { fetchFn = globalThis.fetch, ms = PAGE_MS, lookup = realLookup, allow = null, signal = null } = {}) {
  let u = safeUrl(url); if (!u) return { status: 0, html: "", finalUrl: url, err: "読まない先（内向き・IP の直書き）" };
  const c = new AbortController(); const tm = setTimeout(() => c.abort(), ms); if (tm.unref) tm.unref();
  const onAbort = () => c.abort();
  if (signal) { if (signal.aborted) c.abort(); else signal.addEventListener("abort", onAbort, { once: true }); }
  try {
    // 飛び先も毎回確かめる（公式サイトから社内向けの先へ飛ばされても読まない）
    for (let hop = 0; hop < 4; hop++) {
      if (c.signal.aborted) return { status: 0, html: "", finalUrl: u, err: "時間切れ" };
      const ips = await lookup(new URL(u).hostname.replace(/\.+$/, "")).catch(() => []);
      if (!ips.length) return { status: 0, html: "", finalUrl: u, err: "名前を引けない" };
      if (ips.some(privateIp)) return { status: 0, html: "", finalUrl: u, err: "社内向けの IP を指している" };
      const r = await fetchFn(u, { headers: { "user-agent": UA, "accept-language": "ja", accept: "text/html,application/xhtml+xml" }, redirect: "manual", signal: c.signal });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
        const nx = safeUrl(new URL(r.headers.get("location"), u).href); if (!nx) return { status: 0, html: "", finalUrl: u, err: "読まない先に飛ばされた" };
        if (allow && new URL(nx).origin !== new URL(u).origin && !(await allow(nx))) return { status: 0, html: "", finalUrl: nx, err: "飛び先の robots.txt で断られた" };
        u = nx; continue;
      }
      const ct = r.headers.get("content-type") || "";
      if (!r.ok || (ct && !/html|xml|text\/plain/i.test(ct))) return { status: r.status, html: "", finalUrl: u };
      const buf = new Uint8Array(await r.arrayBuffer()).slice(0, 900000);
      return { status: r.status, html: decode(buf, ct), finalUrl: u };
    }
    return { status: 0, html: "", finalUrl: u, err: "飛び先が多すぎる" };
  } catch (e) { return { status: 0, html: "", finalUrl: u, err: c.signal.aborted ? "時間切れ" : String(e.message || e).slice(0, 80) }; }
  finally { clearTimeout(tm); if (signal) signal.removeEventListener("abort", onAbort); }
}
// robots.txt：すべてのロボット向け（User-agent: *）の Disallow を守る。読めなければ読んでよいとする（多くの会社のサイトには無い）。
//   続けて書いた User-agent 行は1つの組（「User-agent: a」「User-agent: *」の次の規則は * にも効く）。* と行末の $ も読む
const _robots = new Map();
export function robotsAllows(txt, path) {
  let on = false, prevUA = false; const dis = [], allow = [];
  for (const raw of String(txt || "").split(/\r?\n/)) {
    const l = raw.replace(/#.*$/, "").trim(); const m = l.match(/^([\w-]+)\s*:\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { if (!prevUA) on = false; on = on || v === "*"; prevUA = true; continue; }
    prevUA = false;
    if (on && k === "disallow" && v) dis.push(v); else if (on && k === "allow" && v) allow.push(v);
  }
  const re = (pt) => { const end = pt.endsWith("$"); const body = end ? pt.slice(0, -1) : pt;
    return new RegExp(`^${body.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*")}${end ? "$" : ""}`); };
  const hit = (arr) => Math.max(-1, ...arr.filter((pt) => re(pt).test(path)).map((pt) => pt.length));
  return hit(allow) >= hit(dis);
}
async function robotsOk(url, fetchFn, lookup = realLookup) {
  let x; try { x = new URL(url); } catch { return false; }
  const key = x.origin; let r = _robots.get(key);
  if (!r || Date.now() - r.at > 6 * 3600e3) {
    const g = await fetchHtml(`${x.origin}/robots.txt`, { fetchFn, lookup, ms: 5000 }).catch(() => ({ status: 0, html: "" }));
    r = { txt: g.status === 200 ? g.html.slice(0, 50000) : "", at: Date.now() }; _robots.set(key, r);
    if (_robots.size > 3000) _robots.delete(_robots.keys().next().value);
  }
  return robotsAllows(r.txt, x.pathname + x.search);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───── 1社ぶんの流れ（ワークフロー）。通信は deps で差し替えられる（試験では偽物を入れる） ─────
//   t：{ company, need: {pref, gyoshu, recruit, ats, line, mynavi}, web, research }（pickCompanies が作る）
//   返す：{ data（保存する値）, steps（段ごとの結果）}
export async function runCompany(t, deps = {}) {
  const { fetchFn = globalThis.fetch, lookup = realLookup, signal = null, search = freeWebSearch, gbiz = gbizFor, gbizOn = gbizConfigured(), canSearch = () => true, now = new Date(), gap = PAGE_GAP_MS, enqueueMynavi = (c) => mynaviEnqueue([c]) } = deps;
  //   searched・pages は毎回入れる（前回の値が保存のときに残って、今日の数に入らないように）
  const name = nk(t.company); const steps = []; const data = { v: WEB_V, sources: [], searched: false, pages: 0 };
  const step = (k, st, why, extra = {}) => steps.push({ k, st, why: String(why || "").slice(0, 140), ...extra });
  const need = { ...(t.need || {}) };
  const left = () => Object.keys(need).filter((k) => need[k]);
  const src = (u) => { if (u && data.sources.length < 6 && !data.sources.includes(u)) data.sources.push(String(u).slice(0, 200)); };
  const setPref = (a, by) => { if (!a || !a.pref || !need.pref) return; data.pref = a.pref; data.city = a.city || ""; data.addr = a.addr || ""; data.prefBy = by; need.pref = false; };
  const setInd = (word, by) => { const w = nk(word).slice(0, 40); if (!w || !need.gyoshu) return; const gk = Industry.gyokai(w, name); data.gyoshu = w; data.gyokai = gk; data.gyoshuBy = by; need.gyoshu = false; };

  // ① 足りない項目
  data.need = left();
  if (!data.need.length) { step("need", "skip", "足りない項目はありません"); data.filled = []; data.left = []; return { data, steps }; }
  step("need", "ok", data.need.map((k) => (FIELDS.find((f) => f.k === k) || {}).label || k).join("・"));

  // ② 手持ちの企業調査（同じ会社のどれかのリードで調べたもの）
  const R = t.research || {}; const had = [];
  if (need.pref && R.location) { const a = addressOf([String(R.location)]) || (prefFromAddress(R.location) ? { pref: prefFromAddress(R.location), city: cityFromAddress(R.location, prefFromAddress(R.location)), addr: String(R.location).slice(0, 60) } : null); if (a) { setPref(a, "企業調査（gBizINFO の住所）"); had.push("都道府県"); } }
  if (need.gyoshu && R.biz && Industry.gyokai(R.biz, "")) { setInd(R.biz, "企業調査（事業内容）"); had.push("業種"); }
  if (R.employees) { data.employees = String(R.employees).slice(0, 20); need.emp = false; }
  step("have", had.length ? "ok" : "none", had.length ? `${had.join("・")}を埋めた` : "使える値なし");

  // ③ gBizINFO（都道府県か業種が足りないときだけ）
  let site = safeUrl(t.web && !/^https?:/.test(t.web) ? `https://${t.web}` : t.web) || safeUrl(t.researchSite) || "";
  if ((need.pref || need.gyoshu || !site) && gbizOn) {
    const g = await Promise.resolve(gbiz(name)).catch(() => null);
    if (g) {
      if (g.location) setPref(addressOf([String(g.location)]) || { pref: prefFromAddress(g.location), city: cityFromAddress(g.location, prefFromAddress(g.location)), addr: String(g.location).slice(0, 60) }, "gBizINFO（登記の住所）");
      if (g.industry && Industry.gyokai(g.industry, "")) setInd(g.industry, "gBizINFO（業種）");
      if (!data.employees && g.employees) data.employees = String(g.employees).slice(0, 20);
      if (data.employees) need.emp = false;
      if (!site && g.company_url) site = safeUrl(/^https?:/.test(g.company_url) ? g.company_url : `https://${g.company_url}`);
      if (g.corporate_number) src(`https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${g.corporate_number}`);
      step("gbiz", "ok", [g.location && "住所", g.industry && "業種", g.company_url && "公式サイト"].filter(Boolean).join("・") || "同じ名前の法人は見つかったが使える値なし");
    } else step("gbiz", "none", "同じ名前の法人が1社に決まらない（別の会社の情報を出さないため使わない）");
  } else step("gbiz", "skip", gbizOn ? "都道府県・業種は分かっている" : "gBizINFO の鍵（GBIZINFO_TOKEN）が未設定");

  // ④ 公式サイト：読む必要が残っているときだけ。検索は1社1回まで・上限の内側だけ
  const needSite = need.pref || need.gyoshu || need.recruit || need.ats || need.line || need.emp;
  if (!needSite) step("site", "skip", "サイトを読まなくても埋まった");
  else if (site) step("site", "ok", `元のデータ・企業調査・gBizINFO のサイト：${hostOf(site)}`);
  else if (!canSearch()) step("site", "none", "今日の Web 検索の上限に達したので明日に回す");
  else {
    data.searched = true;
    const rs = await Promise.resolve(search(`${name} 会社概要`, 8)).catch(() => []);
    if (!rs || !rs.length) step("site", "fail", "Web 検索の結果が無い（検索先に止められた可能性。日を改めて調べ直す）");
    else {
      const off = pickOfficial(rs, name); if (off) site = safeUrl(off.url.replace(/^(https?:\/\/[^/]+).*$/, "$1"));
      // 検索結果の説明文（その会社の名前が出ているものだけ）にも住所が載っていることが多い
      const ck = corpKey(name);
      const mine = rs.filter((r) => ck && corpKey(`${r.title} ${r.desc}`).includes(ck));
      if (need.pref) { for (const r of mine) { const a = addressOf([nk(r.desc)]); if (a) { setPref(a, "Web 検索の結果（住所）"); src(r.url); break; } } }
      step("site", site ? "ok" : "none", site ? `Web 検索で見つけた：${hostOf(site)}` : "公式サイトらしい結果が無い（会社名がタイトルに無い・求人サイトだけ）");
    }
  }

  // ⑤ 公式サイトを読む（トップ → 会社概要 → 採用ページ。1社3ページまで）
  if (site && needSite) {
    const pages = []; let blocked = 0;
    const read = async (u, role) => {
      if (!u || pages.length >= 3 || pages.some((p) => p.url === u) || (signal && signal.aborted)) return null;
      if (!(await robotsOk(u, fetchFn, lookup))) { blocked++; return null; }
      if (pages.length) await sleep(gap);
      const g = await fetchHtml(u, { fetchFn, lookup, signal, allow: (x) => robotsOk(x, fetchFn, lookup) }); const pg = { url: u, role, ok: g.status === 200 && !!g.html, html: g.html || "", finalUrl: g.finalUrl || u, err: g.err || (g.status !== 200 ? `HTTP ${g.status}` : "") };
      pages.push(pg); return pg;
    };
    const top = await read(site, "top");
    if (top && top.ok) {
      src(site);
      const links = linksOf(top.html, top.finalUrl);
      const pk = pickPages(links, top.finalUrl);
      if (need.pref || need.gyoshu || need.emp) await read(pk.about, "about");
      if (need.recruit || need.ats) await read(pk.recruit, "recruit");
      const okPages = pages.filter((p) => p.ok);
      const allLinks = okPages.flatMap((p) => linksOf(p.html, p.finalUrl));
      const byRole = (r) => okPages.filter((p) => p.role === r).flatMap((p) => textLines(p.html));
      const linesAll = [...byRole("about"), ...byRole("top")];
      const got = [];
      if (need.pref) { const a = addressOf(byRole("about")) || addressOf(byRole("top")); if (a) { setPref(a, "公式サイト（住所）"); got.push("都道府県"); } }
      if (need.gyoshu) {
        const w = industryOf(byRole("about")) || industryOf(byRole("top"));
        if (w) { setInd(w, "公式サイト（事業内容）"); got.push("業種"); }
        else { const desc = (top.html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']{10,300})["']/i) || [])[1];
          //   事業内容の見出しが無いサイトは、会社が自分で書いた説明文から業界だけを当てる（業種の言葉は空のまま）
          const gk = Industry.gyokai(unEnt(desc || ""), ""); if (gk) { data.gyokai = gk; data.gyoshuBy = "公式サイト（説明文から業界だけ）"; need.gyoshu = false; got.push("業界"); } }
      }
      // 会社概要の表（ASUMO の読み取り＝extractCompanyOutline）：従業員数・設立・資本金。見出しの隣の値だけを読むので、本文の数字と取り違えない。
      //   表で読めなかった従業員数だけ、今までの言い回しの読み取り（extractEmployeesRegex）で補う
      const outlines = [...okPages.filter((p) => p.role === "about"), ...okPages.filter((p) => p.role === "top")].map((p) => extractCompanyOutline(p.html, p.finalUrl, now));
      const ol = (k) => { const o = outlines.find((x) => x[k]); return o ? o[k].value : null; };
      if (!data.employees && ol("employees")) data.employees = `${ol("employees")}名`;
      if (!data.employees) { const e = extractEmployeesRegex(linesAll.join("\n")); if (e) data.employees = e; }
      if (ol("founded")) data.founded = ol("founded");
      if (ol("capitalManYen")) data.capitalManYen = ol("capitalManYen");
      if (need.emp && data.employees) got.push("従業員数");
      need.emp = false;   // 読めたサイトに無い＝「見つからない」も分かったことにする（次の調べ直しまで読まない）
      // 営業時間（見出しのあるものだけ）。掛け直しの時間帯に使う（mchours.js）
      const bh = siteHours(linesAll);
      if (bh) { data.bizHours = bh.text; data.bizHoursLabel = bh.label; }
      if (need.ats) {
        const a = atsOfUrls(allLinks.map((l) => l.url));
        data.ats = a.map((x) => x.name); data.atsOther = a.filter((x) => x.name !== "MOCHICA").map((x) => x.name).join("・"); data.mochica = a.some((x) => x.name === "MOCHICA");
        if (a.length) { data.atsUrl = a[0].url; got.push(`ATS（${data.ats.join("・")}）`); }
        need.ats = false;   // 読めたサイトにリンクが無い＝「見つからない」も分かったことにする（もう一度は読まない）
      }
      if (need.line) {
        const ln = okPages.map((p) => lineInHtml(p.html)).find(Boolean) || "";
        data.line = ln ? "あり" : "なし"; if (/^https?:/.test(ln)) data.lineUrl = ln.slice(0, 200); need.line = false; if (ln) got.push("公式 LINE");
      }
      if (need.recruit) {
        const rtext = [...byRole("recruit"), ...byRole("top")].join("\n");
        const r = await recruitFacts({ name, results: [], siteText: rtext, site, employees: data.employees || "", clock: recruitClock(now), pageOf: null }).catch(() => null);
        if (r && (r.hiring || r.headcount || r.roles)) { data.hiring = r.hiring; data.headcount = r.headcount; data.roles = r.roles; data.recruitAt = now.toISOString(); need.recruit = false; got.push("採用の情報"); }
        const rp = okPages.find((p) => p.role === "recruit"); if (rp) src(rp.url);
      }
      data.pages = pages.length;
      step("read", got.length ? "ok" : "none", `${okPages.length}/${pages.length}ページ読めた${blocked ? `・robots.txt で ${blocked}ページ止めた` : ""}：${got.length ? `${got.join("・")}を埋めた` : "当てはまる言い回しが無い"}`,
        { pages: pages.map((p) => ({ url: p.url, role: p.role, ok: p.ok, err: p.err })) });
    } else step("read", "fail", blocked ? "robots.txt で読むのを断られている" : `トップページを読めない（${(top && top.err) || "不明"}）`);
  } else if (needSite) step("read", "skip", "公式サイトが分からない");
  else step("read", "skip", "読まなくても埋まった");

  // ⑥ マイナビ（未確認のときだけ。いまあるマイナビの調べの順番に入れる＝同じ検索を2回しない）
  //   自動の調べ（enqueueMynavi: null）では、AI と有料の検索を使うマイナビの調べに回さない（2026-12-25。夜の自動の処理で AI の回数を増やさないため）
  if (need.mynavi && !enqueueMynavi) { step("mynavi", "skip", "自動の調べでは回さない（マイナビの掲載企業の一覧との突き合わせで分かる）"); need.mynavi = false; }
  else if (need.mynavi) { const n = await Promise.resolve(enqueueMynavi(name)).catch(() => 0); step("mynavi", "ok", n ? "マイナビの調べの順番に入れた（結果はマイナビの調べに入る）" : "マイナビの調べで調べ中か、最近調べた"); need.mynavi = false; }
  else step("mynavi", "skip", "マイナビは確認済み");

  data.filled = ["pref", "gyoshu", "gyokai", "ats", "line", "hiring", "headcount", "employees", "founded", "capitalManYen", "bizHours"].filter((k) => (Array.isArray(data[k]) ? data[k].length : data[k]));
  data.left = left();
  return { data, steps };
}

// ───── 表・選び方・回し方 ─────
let _ready = null;
export function ensureCutWeb() {
  if (_ready) return _ready;
  _ready = (async () => {
    // 会社ごと（会社名の鍵）。next_at＝次に調べ直してよい時刻
    await P().query(`CREATE TABLE IF NOT EXISTS mc_cut_web (ckey TEXT PRIMARY KEY, company TEXT, data JSONB, steps JSONB, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_cut_web_at ON mc_cut_web(at)`);
    // 自動で回すかどうか（管理者が画面で決める。1行だけ）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_cut_web_ctl (id INT PRIMARY KEY, on_ BOOLEAN NOT NULL DEFAULT false, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    // 初めて表を作ったときは「調べる」にしておく（2026-11-30 福井さん「デプロイして、全件のリードで実施して」）。
    //   一度でも管理者が止めた・始めたら、その選び方を守る（ON CONFLICT で上書きしない）。MCCALL_CUTWEB_AUTOSTART=0 なら最初は止めておく
    if (process.env.MCCALL_CUTWEB_AUTOSTART !== "0") await P().query(`INSERT INTO mc_cut_web_ctl (id, on_, by_user) VALUES (1, true, '初回の起動（福井さん：全件のリードで実施）') ON CONFLICT (id) DO NOTHING`);
    await ensureXd().catch(() => {});
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
// 企業調査の採用の項目を使ってよいか（mccall.js の RX と同じ決まり：今の募集と確かめた・日が経っていない）
const RXH = `(CASE WHEN c.research->'check'->>'v' = '${CHECK_V}' AND (c.research->'check'->>'at')::timestamptz > now() - interval '${STALE_DAYS} days' THEN c.research->>'hiring' END)`;
// 数える・調べる範囲：MOCHICA の全件のリード（2026-11-30 福井さん「全件のリードで実施して」）。閉じたリスト・かけ終わったリードも入れる（キャリミキと重複は除く）。
//   調べる順番は、かけるリスト（閉じていないリストの、終わっていないリード）の会社が先（pickCompanies の ORDER BY）
const SCOPE = `l.biz = '${BIZ}' AND COALESCE(l.product,'mochica') <> 'careermixer' AND c.dup_of IS NULL`;
// 会社ごとの「足りない」の印（同じ会社のリードのどれか1つでも分かっていれば、分かっているとする）
const NEED_SQL = {
  pref: `bool_and(COALESCE(c.seg->>'prefBy','') <> '住所')`,
  gyoshu: `bool_and(COALESCE(c.seg->>'gyoshu','') = '')`,
  recruit: `bool_and(COALESCE(${RXH},'') = '' AND COALESCE(c.hearing->>'target','') = '')`,
  ats: `bool_and(COALESCE(c.seg->>'ats','') = '')`,
  line: `bool_and(COALESCE(c.xd->>'line','') = '' AND COALESCE(c.hearing->>'line','') = '' AND COALESCE(c.hearing->>'atsLine','') = '')`,
  // 従業員数：元のデータ（CSV・SF の見出し／BALES は pickCompanies で BALES の行を見る）と企業調査のどれにも無い
  emp: `bool_and(COALESCE(c.data->>'従業員数', c.data->>'numberOfEmployees', c.research->>'employees', '') = '' AND __BALES_EMP__)`,
};
async function qs(sql, params) {
  // 本番の Postgres は共有メモリが小さく、並列の集計で落ちたことがある（mccuts.js と同じ）。並列のワーカーを使わずに流す
  const cl = await P().connect();
  try { await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); const r = await cl.query(sql, params); await cl.query("COMMIT"); return r; }
  catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
// まだ調べていない（か、調べ直す時刻が来た）会社を、だれかの「かける」に早く出る順に n 社
//   今日かけるリスト → 1日以内に掛け直す → ホット → 古いリード の順。足りない項目が1つも無い会社は選ばない
export async function pickCompanies(n, { ckey = "" } = {}) {
  await ensureCutWeb();
  //   会社名の鍵（seg.ckey）は、リストを開いたときにしか計算されない。閉じたリストなどで計算していないリードがあれば、先に8秒まで埋める（残りは次の回）
  const stale = (await P().query(`SELECT DISTINCT c.list_id FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE ${SCOPE} AND (c.seg IS NULL OR COALESCE((c.seg->>'v')::int,0) < $1) LIMIT 200`, [SEG_V]).catch(() => ({ rows: [] }))).rows.map((x) => x.list_id);
  if (stale.length) await refreshSeg(stale, { budgetMs: 8000 }).catch((e) => console.error("[mccutweb] 会社名の鍵を計算できませんでした", e.message));
  //   手持ち300件（リスト管理で配った会社）にある会社を、今日かけるリストの次に先に調べる（充足率 Item 15：かけに出る前に足りない情報を埋める）。
  //   表が無い環境（リスト管理をまだ使っていない）では、この並びを使わない
  //   BALES のリードの従業員数は BALES の行（mochica_bales_rows）にあるので、その表があるかも同じ1回で見る（問い合わせを増やさない）
  const reg = (await P().query(`SELECT to_regclass('mochica_bales_hold') AS t, to_regclass('mochica_bales_rows') AS r`).catch(() => ({ rows: [{}] }))).rows[0];
  const hasHold = !!reg.t, hasRows = !!reg.r;
  const held = hasHold ? `bool_or(c.src = 'bales' AND EXISTS (SELECT 1 FROM mochica_bales_hold h WHERE h.list_key = ${listKeyOfLead("c")} AND h.row_key = ${rowKeyOfLead("c")}))` : "false";
  const balesEmp = hasRows ? `NOT (EXISTS (SELECT 1 FROM mochica_bales_rows br WHERE ${rowOfLead("c", "br")} AND COALESCE(br.data->>'numberOfEmployees','') <> ''))` : "true";
  const p = []; let only = "";
  if (ckey) { p.push(ckey); only = `AND c.seg->>'ckey' = $${p.length}`; }
  const rows = (await qs(`WITH g AS (
      SELECT c.seg->>'ckey' AS k, min(c.company) AS company,
        ${Object.entries(NEED_SQL).map(([k, s]) => `${s.replace("__BALES_EMP__", () => balesEmp)} AS n_${k}`).join(", ")},
        max(NULLIF(c.info->>'web','')) AS web,
        (array_agg(c.research ORDER BY c.research_at DESC NULLS LAST) FILTER (WHERE c.research IS NOT NULL))[1] AS research,
        bool_or(NOT l.closed AND NOT c.done) AS open, bool_or(l.today_src AND NOT c.done) AS today, bool_or(c.next_at IS NOT NULL AND c.next_at <= now() + interval '1 day') AS soon, max(COALESCE(c.hot,0)) AS hot, min(c.id) AS first_id, ${held} AS held
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      WHERE ${SCOPE} AND COALESCE(c.company,'') <> '' AND length(COALESCE(c.seg->>'ckey','')) >= 2 ${only}
      GROUP BY 1)
    SELECT g.*, (SELECT m.data->>'status' FROM mc_mynavi m WHERE m.ckey = g.k) AS mn,
      -- 従業員数は、前の Web 調べ・マイナビの企業ページ（ASUMO の移植＝mc_intent_media）で分かっていれば、もう調べない
      (COALESCE(w.data->>'employees','') <> '' OR EXISTS (SELECT 1 FROM mc_intent_media im WHERE im.ckey = g.k AND COALESCE(im.fp,'') <> '' AND (im.state->'evidence'->'会社データ'->>'従業員数') IS NOT NULL)) AS emp_known
    FROM g LEFT JOIN mc_cut_web w ON w.ckey = g.k
    WHERE ${ckey ? "true" : "(w.ckey IS NULL OR w.next_at IS NULL OR w.next_at <= now() OR COALESCE((w.data->>'v')::int,0) < " + WEB_V + ")"}
    ORDER BY g.open DESC, g.today DESC, g.held DESC, g.soon DESC, g.hot DESC, g.first_id LIMIT ${Math.max(1, n | 0)}`, p)).rows;
  return rows.map((r) => {
    const R = r.research || {};
    const site = (Array.isArray(R.sources) ? R.sources : []).find((u) => /^https?:/.test(u) && !/gbiz\.go\.jp|mynavi|rikunabi|doda|indeed|en-gage|wantedly|airwork|arwrk|hellowork|townwork|baitoru|kyujinbox|offerbox|onecareer|bizreach|green-japan|type\.jp|en-japan/.test(u)) || "";
    // 保存した「今日の Web の値」がある会社でも、項目ごとに調べ直す（調べ直す時刻が来た会社）
    return { ckey: r.k, company: r.company, web: r.web || "", researchSite: site, research: { location: R.location || "", biz: R.biz || "", employees: R.employees || "" },
      need: { pref: !!r.n_pref, gyoshu: !!r.n_gyoshu, recruit: !!r.n_recruit, ats: !!r.n_ats, line: !!r.n_line, mynavi: !r.mn || r.mn === "error", emp: !!r.n_emp && !r.emp_known } };
  });
}
// 次に調べ直す時刻：埋まった・足りないものが無い → 30日／何も分からなかった → 14日／検索に止められた・サイトを読めなかった → 3日
function nextAfter(data, steps) {
  const fail = steps.some((s) => s.st === "fail");
  const d = !data.need || !data.need.length || data.filled.length ? 30 : fail ? 3 : 14;
  return new Date(Date.now() + d * 86400e3);
}
export async function saveCompany(t, { data, steps }) {
  await P().query(`INSERT INTO mc_cut_web (ckey, company, data, steps, at, next_at) VALUES ($1,$2,$3,$4,now(),$5)
    ON CONFLICT (ckey) DO UPDATE SET company=$2, data = CASE WHEN COALESCE((mc_cut_web.data->>'v')::int,0) = $6
      -- 前に分かった値は、今回分からなかった項目では消さない（読めない日があっても切り口の値が消えないように）
      THEN COALESCE(mc_cut_web.data,'{}'::jsonb) || jsonb_strip_nulls($3::jsonb) ELSE $3::jsonb END
      -- 調査表（CSV）で「公式 LINE あり」と人の調べで分かった会社は、Web の自動読みで「なし」に戻さない（自動読みは LINE の導線を見落とすことがある）
      || CASE WHEN mc_cut_web.data->>'lineSrc' = 'csv' THEN jsonb_build_object('line','あり','lineSrc','csv') ELSE '{}'::jsonb END, steps=$4, at=now(), next_at=$5`,
  [t.ckey, t.company, JSON.stringify(data), JSON.stringify(steps.concat([{ k: "save", st: "ok", why: data.filled.length ? `${data.filled.length}項目を保存` : "分かった値なし（次に調べ直す時刻だけ保存）" }])), nextAfter(data, steps), WEB_V]);
}

// ---- 1日の数（DB から数える）・回し方 ----
const JST_DAY0 = `((now() AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo')`;
async function todayCounts() {
  const r = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE data->>'searched' = 'true')::int AS s, COALESCE(sum((data->>'pages')::int),0)::int AS pages FROM mc_cut_web WHERE at >= ${JST_DAY0}`)).rows[0];
  return { n: r.n, searched: r.s, pages: r.pages };
}
let _on = { v: false, at: 0 };
async function isOn() {
  if (killed()) return false;
  if (Date.now() - _on.at < 30e3) return _on.v;
  const r = (await P().query(`SELECT on_ FROM mc_cut_web_ctl WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
  _on = { v: !!(r && r.on_), at: Date.now() }; return _on.v;
}
let _running = 0, _busy = new Set(), _queue = [], _last = null, _searchedToday = 0, _day = "";
import { jstDay } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
async function one(t, deps = {}) {
  const ac = new AbortController();
  const run = runCompany(t, { canSearch: () => _searchedToday < SEARCH_DAILY, signal: ac.signal, ...deps });
  let tm; const cap = new Promise((_, no) => { tm = setTimeout(() => { ac.abort(); no(new Error(`${MAX_MS / 1000}秒を超えたので打ち切りました`)); }, MAX_MS); });
  let out;
  try { out = await Promise.race([run, cap]); }
  catch (e) {
    // 打ち切ったら読み取りも止め（signal）、止まるまで待ってから次へ（走り続ける読み取りと次の調べが重ならないように）。
    //   足りない項目は残したまま「失敗」として保存し、3日後に調べ直す
    const late = await run.catch(() => null);
    const need = Object.keys(t.need || {}).filter((k) => t.need[k]);
    out = { data: { v: WEB_V, need, filled: [], left: need, sources: [], searched: !!(late && late.data && late.data.searched), pages: (late && late.data && late.data.pages) || 0 },
      steps: [{ k: "read", st: "fail", why: String(e.message || e).slice(0, 140) }] };
  } finally { clearTimeout(tm); }
  if (out.data.searched) _searchedToday++;
  await saveCompany(t, out);
  _last = { company: t.company, at: new Date().toISOString() };
  return out;
}
let _pumping = false, _pauseUntil = 0, _pickUntil = 0;
export async function cutWebPump(deps = {}) {
  if (!inNight()) { _queue = []; return; }   // 回すのは夜の窓（21:00〜翌7:00）だけ（2026-12-02 福井さん）。読みかけの1社は読み切る
  if (_pumping || Date.now() < _pauseUntil || !P() || !(await isOn())) return;
  _pumping = true;   // 終わった調べから続けて呼ばれても、同時に CONC 社を超えないように1本ずつ
  try { await pumpOnce(deps); } finally { _pumping = false; }
}
async function pumpOnce(deps) {
  if (_day !== jstDay()) { _day = jstDay(); const c = await todayCounts().catch(() => null); if (!c) return; _searchedToday = c.searched; }
  const c = await todayCounts().catch(() => null); if (!c || c.n >= DAILY) return;
  let room = Math.min(CONC - _running, DAILY - c.n);
  while (room-- > 0) {
    if (!_queue.length) {
      if (Date.now() < _pickUntil) return;
      _queue = (await pickCompanies(PICK_N).catch((e) => { console.error("[mccutweb] 調べる会社を選べませんでした", e.message); return []; })).filter((x) => !_busy.has(x.ckey));
      if (!_queue.length) _pickUntil = Date.now() + PICK_REST_MS;
    }
    const t = _queue.shift(); if (!t) return;
    if (_busy.has(t.ckey)) continue;
    _busy.add(t.ckey); _running++;
    //   保存に失敗した（DB の不調など）ときは10分休む（次に調べ直す時刻が入らず、同じ会社をすぐ読み直し続けないように）
    one(t, { enqueueMynavi: null, ...deps }).catch((e) => { _pauseUntil = Date.now() + 10 * 60e3; console.error("[mccutweb] 1社の調べを保存できなかったので10分休みます", t.company, e.message); })
      .finally(() => { _busy.delete(t.ckey); _running--; setTimeout(() => cutWebPump(deps).catch(() => {}), 500); });
  }
}
//   夜の様子（充足率の道具 mochicall_fill_stats の night.jobs）。止まっているときは、何で止まっているかを出す
regNightJob("cutweb", "足りない情報の Web 調べ（公式サイト・gBizINFO。AI は使わない）", () => ({ running: _running > 0,
  note: `${killed() ? "環境変数 MCCALL_CUTWEB=0 で止めています" : _on.at && !_on.v ? "切り口の画面で止めています" : `1日の上限 ${DAILY}社（うち Web 検索 ${SEARCH_DAILY}社）・いま ${_running}社・列 ${_queue.length}社・検索を使った会社 ${_searchedToday}社`}${_last ? `・最後 ${_last.company}` : ""}` }));
let _started = false;
export function startCutWeb() {
  if (_started) return; _started = true;
  if (killed()) { setTimeout(() => ensureCutWeb().catch((e) => console.error("[mccutweb] 始められませんでした", e.message)), 30e3); return; }
  setInterval(() => cutWebPump().catch(() => {}), 60e3);
  setTimeout(() => ensureCutWeb().then(() => cutWebPump()).catch((e) => console.error("[mccutweb] 始められませんでした", e.message)), 30e3);
}

// ---- 画面の数字：項目ごとの「元のデータで分かる／Web で埋めた／まだ分からない」と、段ごとの結果 ----
import { ttlBox } from "./mcttl.js";   // 期限つきの控えの部品（server/mcttl.js）。前の { at, v } の手書きと同じ動き
const _covMemo = ttlBox(3 * 60e3);
async function coverage(fresh = false) {
  if (!fresh && _covMemo.get()) return _covMemo.get();
  const W = (k) => `NULLIF(w.data->>'${k}','')`;
  const r = (await qs(`SELECT count(*)::int AS all_,
      count(*) FILTER (WHERE c.seg->>'prefBy' = '住所')::int AS pref_src, count(*) FILTER (WHERE COALESCE(c.seg->>'prefBy','') <> '住所' AND ${W("pref")} IS NOT NULL)::int AS pref_web,
      count(*) FILTER (WHERE COALESCE(c.seg->>'gyoshu','') <> '')::int AS gyoshu_src, count(*) FILTER (WHERE COALESCE(c.seg->>'gyoshu','') = '' AND (${W("gyoshu")} IS NOT NULL OR ${W("gyokai")} IS NOT NULL))::int AS gyoshu_web,
      count(*) FILTER (WHERE COALESCE(${RXH},'') <> '' OR COALESCE(c.hearing->>'target','') <> '')::int AS recruit_src,
      count(*) FILTER (WHERE COALESCE(${RXH},'') = '' AND COALESCE(c.hearing->>'target','') = '' AND (${W("hiring")} IS NOT NULL OR ${W("headcount")} IS NOT NULL) AND (w.data->>'recruitAt')::timestamptz > now() - interval '${STALE_DAYS} days')::int AS recruit_web,
      count(*) FILTER (WHERE COALESCE(c.seg->>'ats','') <> '')::int AS ats_src, count(*) FILTER (WHERE COALESCE(c.seg->>'ats','') = '' AND COALESCE(w.data->>'atsOther','') <> '')::int AS ats_web,
      count(*) FILTER (WHERE COALESCE(c.xd->>'line','') <> '' OR COALESCE(c.hearing->>'line','') <> '' OR COALESCE(c.hearing->>'atsLine','') <> '')::int AS line_src,
      count(*) FILTER (WHERE COALESCE(c.xd->>'line','') = '' AND COALESCE(c.hearing->>'line','') = '' AND COALESCE(c.hearing->>'atsLine','') = '' AND ${W("line")} IS NOT NULL)::int AS line_web,
      count(*) FILTER (WHERE m.data->>'status' IN ('listed','none','notfound'))::int AS mynavi_src,
      count(*) FILTER (WHERE COALESCE(c.data->>'従業員数', c.data->>'numberOfEmployees', c.research->>'employees', '') <> '')::int AS emp_src,
      count(*) FILTER (WHERE COALESCE(c.data->>'従業員数', c.data->>'numberOfEmployees', c.research->>'employees', '') = '' AND ${W("employees")} IS NOT NULL)::int AS emp_web,
      count(DISTINCT c.seg->>'ckey')::int AS companies, count(DISTINCT w.ckey)::int AS done_companies
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      LEFT JOIN mc_cut_web w ON w.ckey = c.seg->>'ckey' LEFT JOIN mc_mynavi m ON m.ckey = c.seg->>'ckey'
    WHERE ${SCOPE}`)).rows[0];
  const fields = FIELDS.map((f) => { const s = r[`${f.k}_src`] || 0, w = r[`${f.k}_web`] || 0; return { k: f.k, label: f.label, cuts: f.cuts, src: s, web: w, unknown: Math.max(0, r.all_ - s - w) }; });
  //   段ごとの結果（調べた会社の最後の結果）
  const st = (await P().query(`SELECT s->>'k' AS k, s->>'st' AS st, count(*)::int AS n FROM mc_cut_web w, jsonb_array_elements(COALESCE(w.steps,'[]'::jsonb)) s GROUP BY 1, 2`)).rows;
  const steps = STEPS.map((s) => ({ ...s, ok: 0, none: 0, fail: 0, skip: 0, ...Object.fromEntries(st.filter((x) => x.k === s.k).map((x) => [x.st, x.n])) }));
  const v = { all: r.all_, companies: r.companies, doneCompanies: r.done_companies, fields, steps };
  return _covMemo.set(v);
}

export function registerMcCutWeb(app, { adminOnly }) {
  // 状態：自動で回っているか・今日の数・項目ごとの埋まり具合・段ごとの結果・最近調べた会社
  app.get("/api/mccall/cutweb", adminOnly(async (req, res) => {
    await ensureCutWeb();
    const [cov, today, recent, ctl] = await Promise.all([coverage(req.query.fresh === "1"), todayCounts(),
      P().query(`SELECT company, data, steps, at FROM mc_cut_web ORDER BY at DESC LIMIT 15`).then((x) => x.rows),
      P().query(`SELECT on_, by_user, at FROM mc_cut_web_ctl WHERE id=1`).then((x) => x.rows[0] || null)]);
    res.json({ ok: true, on: !!(ctl && ctl.on_) && !killed(), killed: killed(), offMsg: "", by: ctl ? ctl.by_user : "", switchedAt: ctl ? ctl.at : null,
      today, caps: { daily: DAILY, search: SEARCH_DAILY, conc: CONC }, running: _running, last: _last, gbiz: gbizConfigured(), ...cov,
      recent: recent.map((r) => ({ company: r.company, at: r.at, filled: (r.data || {}).filled || [], need: (r.data || {}).need || [], data: r.data || {}, steps: r.steps || [] })) });
  }));
  // 自動で回す・止める（管理者だけ）。止めても、調べた値は残る（切り口はそのまま読む）
  app.post("/api/mccall/cutweb/switch", adminOnly(async (req, res) => {
    await ensureCutWeb();
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_CUTWEB=0 で止められています。Railway の環境変数を外してから押してください" });
    const on = !!(req.body || {}).on;
    await P().query(`INSERT INTO mc_cut_web_ctl (id, on_, by_user, at) VALUES (1,$1,$2,now()) ON CONFLICT (id) DO UPDATE SET on_=$1, by_user=$2, at=now()`, [on, String(req.user || "").toLowerCase()]);
    _on = { v: on, at: Date.now() };
    console.log(`[mccutweb] 足りない情報の Web 調べを${on ? "始めました" : "止めました"} by ${req.user}`);
    if (on) { _pickUntil = 0; cutWebPump().catch(() => {}); }
    res.json({ ok: true, on });
  }));
  // 1社だけ今すぐ試す（管理者だけ。自動で回していなくても使える。今日の数には入る）。会社名で、切り口の範囲のリードから探す
  app.post("/api/mccall/cutweb/try", adminOnly(async (req, res) => {
    await ensureCutWeb();
    const name = nk((req.body || {}).company).slice(0, 80); const k = ckeyOf(name);
    if (k.length < 2) return res.status(400).json({ error: "会社名を入れてください" });
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_CUTWEB=0 で止められています。Railway の環境変数を外してから押してください" });
    const c = await todayCounts(); if (c.n >= DAILY) return res.status(429).json({ error: `今日はもう ${DAILY}社調べました（1日の上限）。明日もう一度押してください` });
    if (_busy.has(k)) return res.status(409).json({ error: "その会社はいま調べています。少し待ってから画面を読み直してください" });
    _busy.add(k);   // 選んでいるあいだに自動の調べが同じ会社を取らないよう、先に「調べ中」にする
    try {
      const [t] = await pickCompanies(1, { ckey: k });
      if (!t) return res.status(404).json({ error: "MOCHICA のリードに、その会社名のリードがありません。会社名を確かめてください" });
      const out = await one(t); _covMemo.invalidate(); res.json({ ok: true, company: t.company, need: t.need, ...out });
    } finally { _busy.delete(k); }
  }));
}

// ---- 調査表（CSV）から「公式 LINE あり」を入れる（2026-12-07 福井さん「LINE友達採用アカウントの調査表で公式LINE情報を充足させて」）----
//   切り口「公式 LINE の利用」は、聞いた・企業調査で分からない会社を、この表（mc_cut_web の data.line）で埋める。
//   人が調べた「あり」だけ入れる（調査表に載っていない・ATS が別の会社を「なし」とは言えないので、「なし」は作らない）。
//   Web の自動読みですでに「あり」の会社は触らない。「なし」だった会社は、人の調べを優先して「あり」にする（lineSrc='csv' の印で、のちの自動読みに戻されない）。
//   rows：[{ company, names:[会社名の候補], url }]。apply が true のときだけ書く（既定は数えるだけ）。
export async function importLineCsv(rows, { apply = false } = {}) {
  await ensureCutWeb();
  const items = [];
  for (const r of (Array.isArray(rows) ? rows : []).slice(0, 2000)) {
    const keys = [...new Set((Array.isArray(r && r.names) && r.names.length ? r.names : [r && r.company]).map((n) => ckeyOf(String(n || ""))).filter((k) => k.length >= 2))];
    if (keys.length) items.push({ company: String(r.company || "").slice(0, 120), keys, url: /^https?:\/\//.test(String(r.url || "")) ? String(r.url).slice(0, 200) : "" });
  }
  const allKeys = [...new Set(items.flatMap((i) => i.keys))];
  // リード側の会社名の鍵（MOCHICA の全件。切り口が数える範囲と同じ SCOPE）
  const leads = new Map((await P().query(`SELECT c.seg->>'ckey' AS k, min(c.company) AS company FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE ${SCOPE} AND c.seg->>'ckey' = ANY($1) GROUP BY 1`, [allKeys])).rows.map((x) => [x.k, x.company]));
  const have = new Map((await P().query(`SELECT ckey, data->>'line' AS line FROM mc_cut_web WHERE ckey = ANY($1)`, [[...leads.keys()]])).rows.map((x) => [x.ckey, x.line || ""]));
  const out = { ok: true, apply: !!apply, rows: items.length, matched: 0, unmatched: [], already: 0, fromNashi: 0, written: 0, samples: [] };
  const seen = new Set();
  for (const it of items) {
    const k = it.keys.find((x) => leads.has(x));
    if (!k) { out.unmatched.push(it.company); continue; }
    if (seen.has(k)) continue; seen.add(k);
    out.matched++;
    if (have.get(k) === "あり") { out.already++; continue; }
    if (have.get(k) === "なし") out.fromNashi++;
    if (out.samples.length < 8) out.samples.push(`${it.company} → ${leads.get(k)}`);
    if (!apply) continue;
    const patch = { line: "あり", lineSrc: "csv", ...(it.url ? { lineUrl: it.url } : {}) };
    await P().query(`INSERT INTO mc_cut_web (ckey, company, data, steps, at, next_at) VALUES ($1,$2,$3,$4,now(),NULL)
      ON CONFLICT (ckey) DO UPDATE SET data = COALESCE(mc_cut_web.data,'{}'::jsonb) || $5::jsonb`,
    [k, leads.get(k), JSON.stringify({ v: WEB_V, sources: [], searched: false, pages: 0, filled: ["line"], ...patch }),
      JSON.stringify([{ k: "line", st: "ok", why: "調査表（LINE友達採用アカウント）で公式 LINE を確認" }]), JSON.stringify(patch)]);
    out.written++;
  }
  return out;
}
