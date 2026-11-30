// mcats_company.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/company.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * 1社ぶん: 応募画面まで読んで新卒ATSとエントリー動線を判定する（取得は注入。ここは通信しない）。
 *
 * 移植元: ASUMO `lib/ats/probe.ts` の probeCompanyAts と startOf（判断の部分だけ）。
 * polite 取得（robots・間隔・キャッシュ）・DB 保存・対象選び・環境変数は移していない。それは adapters 側の仕事で、
 * ここには「どこから始めるか」「読めたページのうちどれを会社自身のページとして動線判定に使うか」だけを置く。
 * どちらも判定を左右する規則なので、取得係ごとに書き直すと食い違う。
 */

import { isMediaHost, sameCompanyHost } from "./mcats_detect.js";
import { observeAts } from "./mcats_observe.js";
import { scanCompany } from "./mcats_scan.js";
import { hostOfUrl } from "./mcats_vendor.js";

/** 1社あたりの取得上限の既定（応募画面の確認を含む。ASUMO の ATS_PROBE_MAX_FETCH の既定と同じ）。 */
export const DEFAULT_MAX_FETCH = 4;

const normUrl = (u) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/(index\.(html?|php))?$/i, "").toLowerCase();

/** サイトの入口（ドメイン直下・/index.html）か。 */
function isSiteEntrance(u) {
  try {
    return /^\/(index\.(html?|php))?$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

/**
 * どこから始めるか。始められない会社（公式サイトも採用ページも無い・媒体のページしか無い）は null。
 * 採用ページとしてトップが入っている会社がある（巡回が採用ページを見つけられなかった）。
 * それを採用ページとして渡すと scanCompany が採用ページを探しに行かない（新卒リンクしか辿らない）ので、
 * サイトの入口や公式サイトと同じURLは採用ページとして扱わない。
 */
export function startOf(input) {
  const ok = (u) => {
    const s = String(u ?? "").trim();
    if (!/^https?:\/\//i.test(s)) return "";
    return isMediaHost(hostOfUrl(s)) ? "" : s; // 媒体のページはその会社の応募導線の証拠にならない
  };
  const site = ok(input.url);
  const raw = ok(input.recruitUrl);
  const recruit = raw && !isSiteEntrance(raw) && normUrl(raw) !== normUrl(site) ? raw : "";
  if (!recruit && !site) return raw ? { start: raw, recruit: "" } : null;
  return { start: site || recruit, recruit };
}

/**
 * 1社ぶん判定する。**例外は投げない**（取得係が投げても、取得失敗として扱う）。
 * 動線（未導入の型）は**自社サイトのページだけ**で見る（応募画面は ATS の画面＝その会社の動線ではない）。
 */
export async function scanCompanyAts(input, fetcher) {
  const now = input.now;
  const s = startOf(input);
  const seen = [];
  // 取得係の例外で1社の判定ごと落とさない（ほかの会社の処理を止めない）。失敗は err として scanCompany に返す
  const recording = async (url) => {
    let r;
    try {
      r = await fetcher(url);
    } catch (e) {
      r = { err: `fetcher-threw: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (r.err === undefined) seen.push({ url: r.finalUrl || url, html: r.html });
    return r;
  };
  const companyHost = s ? hostOfUrl(s.start) || hostOfUrl(s.recruit) : "";
  const maxFetch = input.maxFetch ?? DEFAULT_MAX_FETCH;
  const scan = s
    ? await scanCompany({ name: input.name, host: companyHost, url: s.start, recruit: s.recruit || undefined }, recording, { maxFetch, now })
    : await scanCompany({ name: input.name, host: "", url: "" }, recording, { now });

  const own = [];
  const pages = [];
  const dedupe = new Set();
  for (const p of seen) {
    if (dedupe.has(p.url)) continue;
    dedupe.add(p.url);
    const host = hostOfUrl(p.url);
    const mine = !!companyHost && sameCompanyHost(host, companyHost);
    pages.push({ url: p.url, host, own: mine });
    if (!mine) continue;
    const isStart = p.url === s?.start || p.url.replace(/\/$/, "") === (s?.start ?? "").replace(/\/$/, "");
    own.push({ url: p.url, html: p.html, role: isStart && !s?.recruit ? "top" : "recruit" });
  }
  const observation = observeAts({ pages: own, now, ats: scan, dict: input.dict });
  return { scan, observation, pages, skipped: s ? "" : "公式サイトも採用ページも分からない（媒体のページだけでは応募導線を判定しない）" };
}
