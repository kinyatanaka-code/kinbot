// mcats_scan.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/scan.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * 1社の「**新卒で使っているATS**」判定（証拠集め → 新卒証拠ゲート → 出荷可否）。
 *
 * 移植元: saiyo_tantousha_poc `src/enrich-ats-all.js` の1社ぶんの処理（scanCompany / linksOf /
 * collectAtsRefs / probeRank / pack / memo / crmCompare。eb2a6401・2026-09-24 同期）。
 * 母集団づくり・ジャーナル・CSV書き出し（＝poc のバッチ運用）は移していない。
 *
 * ── 取得は注入する（ここはネットワークを知らない） ──────────────────────
 * poc は politeGet を直に呼んでいた。asumo では `PageFetcher` を引数で受ける:
 *   - 自律調査（lib/jobs/enrich.ts）… **既に読んだページだけ**を返す（scanFromPages）。
 *                                      この判定のために新しい取得は1回もしない。
 *   - 精度検証（scripts/ats-eval.ts）… poc の取得キャッシュから読むだけ（オフライン再生）。
 *
 * ── ■ 2026-09 改訂の要点（poc の注記をそのまま残す） ─────────────────────
 *   旧: 「サイトのどこかに hrmos.co が出たらこの会社のATS」→ 中途採用のATSを大量に誤採用
 *       （目視監査35社で適合率45.7%）。
 *   新: 「**新卒の導線から辿り着いたATS**であることを確認できた時だけ採用」。
 *     1) 追跡の優先順位を新卒に寄せる（「新卒採用」リンク > 一般の採用リンク）
 *     2) ATSの参照ごとに **実URL** と **周辺文脈（直前の見出し・アンカー文言）** を保持
 *     3) 可能ならATSページ自体を1回取得して、新卒か中途かを本文で確かめる
 *     4) 採否は lib/ats/scope.ts の gradeEvidence() に一本化。
 *        確定＝新卒の直接証拠あり。それ以外（要確認/中途用/新卒採用なし）は **ATS を空にする**。
 *        → 旧ロジックが確定扱いしていた「本文に製品名の文字列だけ（確度0.6）」は全部落ちる。
 *
 * ── ■ asumo 2026-10-07 改訂: エントリーボタンの飛び先（応募画面）を読む ───────────
 *   本番で実際に取得する経路（lib/ats/probe.ts）ができたので、手順3の「1段降りる」を応募画面の確認として完成させた。
 *     - 降りた先が応募画面そのもの（自社の /entry から ATS へ転送／企業独自ドメインで動く ATS）なら、
 *       その画面を ATS の参照に数え、手元の本文で新卒か中途かをその場で確かめる（landedAtsRef）。
 *       旧版は着地した画面を「自社の次のページ」として読むだけで、画面自身のホストを参照に数えていなかった。
 *     - 求人媒体・SNS・汎用フォームへは降りない（worthDescending）。媒体の画面は企業のATSの証拠にならず、
 *       job.mynavi.jp は Crawl-delay 120秒なので、降りた1回で1社の持ち時間を使い切る。
 *   ゲート（gradeEvidence）は同じ。確定にできる経路は「応募画面の本文／URLに新卒の証拠」のまま。
 */

import { attr, closest, elementsByTag, parseHtml, textOf } from "./mcats_html.js";
import {
  atsPageUrl,
  detectAtsByHtml,
  detectAtsByUrl,
  detectAtsPlatform,
  hostOfUrl,
  normalizeAtsName,
  stripTags } from "./mcats_vendor.js";
import { isInfraHost, isMediaHost, isSocialHost } from "./mcats_detect.js";
import { extractGradYears, GRADE, gradeEvidence, SCOPE, scopeOf } from "./mcats_scope.js";

/** 判定ロジックの版（6=poc の会社説明会を証拠から除外／7=asumo 2026-10-07 応募画面の確認・ホスト追加・ゲートの語彙）。
 *  poc の出力CSVの「スキーマ」列と同じ列に出る。 */
export const SCAN_SCHEMA = 7;

// 本文をどこまで読むか。HRMOSの求人一覧は4万字級で、「2027年3月卒業見込み」のような
// 決め手が後半に出る。2万字で切ると新卒の証拠を落として中途と誤判定するため広く取る。
const TEXT_MAX = 200000;

// ── リンク抽出（アンカー文言つき）───────────────────────────────
// 新卒か中途かはリンクの**文言**で決まるので、URLだけでなくテキストも持つ。
const RECRUIT_RE = /(採用|リクルート|recruit|careers?|求人|新卒|中途|エントリー|entry|募集|join)/i;
const ENTRY_RE = /(エントリー|応募|entry|apply|マイページ|プレエントリー|登録)/i;
const SHINSOTSU_LINK_RE = /(新卒|新卒採用|しんそつ|shinsotsu|newgrad|new-grad|newgraduate|freshers?|graduate|20[23]\d年卒|[23]\d卒)/i;
const CHUTO_LINK_RE = /(中途|キャリア採用|経験者|転職|chuto|midcareer|mid-career|experienced)/i;

// 採用サイトは別サブドメイン（recruit.example.co.jp）に切ってあることが多い。
// `host !== base.host` を「外部」とすると自社の採用サイトを辿れないので、
// 登録ドメイン（co.jp/ne.jp 等の2階層TLDを考慮）が同じなら自社扱いにする。
const TWO_LEVEL_TLD = /\.(co|ne|or|ac|go|gr|ed|lg)\.(jp|uk|kr|nz|za|il|in)$/i;
function regDomain(host) {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  const parts = h.split(".");
  const keep = TWO_LEVEL_TLD.test(h) ? 3 : 2;
  return parts.slice(-keep).join(".");
}

/** `<a>` を「新卒らしさ」で並べて返す。 */
export function linksOf(baseUrl, html) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const doc = parseHtml(html);
  const seen = new Set();
  const out = [];
  for (const a of elementsByTag(doc, "a")) {
    const href = attr(a, "href");
    if (!href) continue;
    let u;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    u.hash = "";
    const key = u.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    const text = textOf(a).replace(/\s+/g, " ").trim().slice(0, 120);
    // 見出し代わりの祖先（section/li/div）のテキストも文脈に入れる。
    // 「新卒採用」の見出しの下にあるボタンは文言が「エントリー」だけのことが多い。
    const box = closest(a, ["li", "section", "article", "div"]);
    const around = box ? textOf(box).replace(/\s+/g, " ").trim().slice(0, 300) : "";
    let dpath = u.pathname + u.search;
    try {
      dpath = decodeURIComponent(dpath);
    } catch {
      /* 不正な%エスケープはそのまま */
    }
    const self = key.replace(/\/$/, "") === String(baseUrl).split("#")[0].replace(/\/$/, "");
    if (self) continue; // 自分自身へのリンク（ロゴ等）は辿っても無駄
    const label = text + " " + around;
    const recruit = RECRUIT_RE.test(dpath) || RECRUIT_RE.test(label);
    const entry = ENTRY_RE.test(dpath) || ENTRY_RE.test(text);
    if (!recruit && !entry) continue;
    const shinsotsu = SHINSOTSU_LINK_RE.test(dpath) || SHINSOTSU_LINK_RE.test(text);
    const chuto = (CHUTO_LINK_RE.test(dpath) || CHUTO_LINK_RE.test(text)) && !shinsotsu;
    // パス一致はテキスト一致より強い手がかり（`/recruit/` は確実に採用ページ、
    // 「採用情報」というテキストはトップのロゴやパンくずにも付く）。
    // サイトのルート（`/`）は採用ページではないので下げる。
    const score = (shinsotsu ? 8 : 0)
      + (SHINSOTSU_LINK_RE.test(around) && !shinsotsu ? 2 : 0)
      + (ENTRY_RE.test(dpath) ? 4 : entry ? 2 : 0)
      + (RECRUIT_RE.test(dpath) ? 3 : recruit ? 1 : 0)
      - (chuto ? 8 : 0)
      - (CHUTO_LINK_RE.test(around) && !chuto && !shinsotsu ? 2 : 0)
      - (u.pathname === "/" ? 4 : 0);
    const sameSite = regDomain(u.hostname) === regDomain(base.hostname);
    out.push({
      url: key, text, context: [text, around].filter(Boolean).join(" | "),
      external: !sameSite, sameSite, recruit, entry, shinsotsu, chuto, score,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ── 1社の判定 ────────────────────────────────────────────────────

/**
 * ページから「ATS参照」を文脈つきで全部集める。
 * 埋め込み（iframe/script/form action）とリンク（<a href>）の両方を見る。
 */
export function collectAtsRefs(pageUrl, html) {
  const refs = [];
  for (const h of detectAtsByHtml(html, pageUrl)) {
    refs.push({ det: h, atsUrl: h.url || "", context: h.context || "", fromUrl: pageUrl });
  }
  // <a href> がATSホストへ直接飛ぶ場合（最も多い形）。アンカー文言が最良の文脈になる。
  for (const l of linksOf(pageUrl, html)) {
    if (!l.external) continue;
    const d = detectAtsByUrl(l.url);
    if (!d) continue;
    refs.push({ det: { ...d, source: "link", confidence: 0.9, evidence: `リンク先 ${hostOfUrl(l.url)}` }, atsUrl: l.url, context: l.context, fromUrl: pageUrl });
  }
  return refs;
}

// ── エントリーボタンの飛び先（応募画面）── asumo 2026-10-07 追加 ─────────────
const NON_HTML = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif|svg|webp|mp4)(\?|#|$)/i;

/** 1段降りる価値のあるリンクか。媒体・SNS・解析・汎用フォーム・PDF には降りない。 */
export function worthDescending(url) {
  const host = hostOfUrl(url);
  if (!host || NON_HTML.test(url)) return false;
  if (isMediaHost(host) || isSocialHost(host) || isInfraHost(host)) return false;
  const d = detectAtsByUrl(url);
  return !d || d.kind === "ats";
}

/**
 * 降りた先のページが**応募画面（ATS）そのもの**なら、その参照を返す（違えば null）。
 *   - 着地URLが登録済みのATSホスト … 自社の /entry から転送されて着いた（source="redirect"）か、直リンク（"link"）
 *   - 企業の外のドメインで、画面の作りがATSの基盤 … 企業独自ドメインで動く応募画面（source="page"。vendor.ts detectAtsPlatform）
 * 企業自身のドメインのページには画面の作りを当てない（自社の採用ページがATSの画像を借りているだけで、
 * 自社ページの「新卒」の文字を根拠に確定させないため）。
 */
export function landedAtsRef(
  finalUrl,
  html,
  link,
  companyHost
) {
  const byUrl = detectAtsByUrl(finalUrl);
  if (byUrl) {
    if (byUrl.kind !== "ats") return null;
    const redirected = hostOfUrl(finalUrl) !== hostOfUrl(link.url);
    return {
      det: { ...byUrl, source: redirected ? "redirect" : "link", confidence: 0.9, evidence: `${redirected ? "エントリーの転送先" : "エントリーのリンク先"} ${hostOfUrl(finalUrl)}` },
      atsUrl: finalUrl,
      context: link.context,
      fromUrl: link.url,
    };
  }
  if (companyHost && regDomain(hostOfUrl(finalUrl)) === regDomain(companyHost)) return null;
  const byPage = detectAtsPlatform(html, finalUrl);
  if (!byPage || byPage.kind !== "ats") return null;
  return { det: byPage, atsUrl: finalUrl, context: link.context, fromUrl: link.url };
}

/** ATS種別の参照だけ、確度降順で。 */
const atsOnly = (refs) => refs.filter((r) => r.det.kind === "ats").sort((a, b) => b.det.confidence - a.det.confidence);

/**
 * どのATS URLから確かめに行くかの優先度。
 *   +6 URL自体が新卒（卒年 /27/・shinsotsu）
 *   +3 リンク周辺の文言が新卒
 *   -6 URL自体が中途（/mid/・chuto）→ 最後に回す
 *   +1 <a href>由来（埋め込みアセットより実ページに近い）
 */
function probeRank(r, now) {
  const u = scopeOf({ url: r.atsUrl, atsHost: true, now });
  const c = scopeOf({ text: r.context, now });
  let s = 0;
  if (u.strongS >= 3) s += 6;
  if (u.strongC >= 3) s -= 6;
  if (c.shinsotsu > c.chuto && c.shinsotsu >= 3) s += 3;
  if (c.chuto > c.shinsotsu && c.chuto >= 3) s -= 3;
  if (r.det.source === "link" || r.det.source === "url") s += 1;
  return s;
}

/** ページ取得（注入）。取れなければ err（robots拒否・失敗は理由つき＝黙って落とさない）。 */

/** 1社の判定結果。**ATS（confirmed）は grade が「確定」の時だけ埋まる**。 */

function newState(now) {
  return { now, refs: [], others: new Map(), pageScope: null, hasShinsotsu: undefined, pageYears: new Set(), trail: [] };
}

function noteOthers(st, list) {
  for (const o of list) if (o.kind !== "ats" && !st.others.has(o.id)) st.others.set(o.id, o.name);
}

/** 1ページぶんの証拠を取り込む（poc の absorb）。 */
function absorb(st, pageUrl, html) {
  const found = detectAtsByHtml(html, pageUrl);
  noteOthers(st, found);
  st.refs.push(...collectAtsRefs(pageUrl, html));
  const text = stripTags(html).slice(0, TEXT_MAX);
  // 採用ページ側に出る卒年（「27卒 エントリー受付中」）も拾う。
  // ATSのURL/ページに卒年が無くても、どの卒年で動いているかはここに書いてある。
  for (const y of extractGradYears({ text, now: st.now })) st.pageYears.add(y);
  const sc = scopeOf({ text, url: pageUrl, now: st.now });
  if (!st.pageScope || sc.shinsotsu > st.pageScope.shinsotsu) st.pageScope = sc;
  if (sc.shinsotsu >= 3) st.hasShinsotsu = true;
  else if (st.hasShinsotsu === undefined) st.hasShinsotsu = false;
}

/** 営業が読む一言。確定していない時は「使うな」と分かる文言にする。 */
function memoOf(det, g, chutoName, reviewName) {
  if (det) {
    if (det.own) return "既存顧客（MOCHICA導入済み）";
    return `新卒で競合ATS導入済み（${det.vendor || det.name}）＝リプレイス提案`;
  }
  if (g.grade === GRADE.CHUTO) return `中途のみ${chutoName ? `（${chutoName}）` : ""}＝新卒は別。新卒の運用を要ヒアリング`;
  if (g.grade === GRADE.NO_SHINSOTSU) return "新卒採用の記載なし＝対象外の可能性";
  if (g.grade === GRADE.REVIEW) return `要目視${reviewName ? `（${reviewName}の疑い・証拠不十分）` : ""}`;
  return "判定不能（要目視）";
}

/**
 * 結果を作る。**confirmed は grade が「確定」の時だけ埋める**。ここが誤出荷を止める唯一の場所。
 */
function pack(
  st,
  det,
  g,
  atsUrl,
  graded,
  fetches,
  chutoName = "",
  reviewName = ""
) {
  const confirmed = !!det && g.grade === GRADE.CONFIRMED;
  return {
    grade: g.grade,
    reason: g.reason || "",
    scope: g.scope || SCOPE.UNKNOWN,
    years: g.years || [],
    confirmed: confirmed ? det : null,
    confidence: confirmed ? g.confidence || det.confidence || 0 : 0,
    atsUrl: atsUrl || "",
    chutoAts: chutoName,
    reviewAts: reviewName,
    graded,
    others: [...st.others.values()],
    memo: memoOf(confirmed ? det : null, g, chutoName, reviewName),
    trail: st.trail.join("→"),
    fetches,
  };
}

/**
 * 集めた参照を最後にまとめて gradeEvidence() にかけ、**確定が1つでもあればそれを採用**。
 * 無ければ 中途用／新卒採用なし／要確認 のいずれかを理由つきで残す。
 */
function finalize(
  st,
  fetches,
  probe = { ref: null, text: "" },
  chutoSeen = new Map()
) {
  const graded = atsOnly(st.refs).map((r) => ({
    ref: r,
    g: gradeEvidence({
      kind: "ats", source: r.det.source, atsUrl: r.atsUrl, linkContext: r.context,
      atsPageText: probe.ref && r === probe.ref ? probe.text : "",
      pageScope: st.pageScope, pageHasShinsotsu: st.hasShinsotsu, now: st.now,
    }),
  }));
  const confirmed = graded.find((x) => x.g.grade === GRADE.CONFIRMED);
  if (confirmed) {
    // 卒年はATS側の証拠を優先し、無ければ採用ページで見えた卒年で補う
    const years = confirmed.g.years && confirmed.g.years.length ? confirmed.g.years : [...st.pageYears].sort();
    return pack(st, confirmed.ref.det, { ...confirmed.g, years }, confirmed.ref.atsUrl, graded, fetches);
  }

  for (const [, c] of chutoSeen) {
    if (!graded.some((x) => x.ref.det.id === c.det.id && x.g.grade === GRADE.CONFIRMED)) {
      graded.push({ ref: { det: c.det, atsUrl: c.url, context: "", fromUrl: "" }, g: c.g });
    }
  }
  const chuto = graded.find((x) => x.g.grade === GRADE.CHUTO);
  if (chuto) return pack(st, null, chuto.g, chuto.ref.atsUrl, graded, fetches, chuto.ref.det.name);

  const review = graded[0];
  if (review) return pack(st, null, review.g, review.ref.atsUrl, graded, fetches, "", review.ref.det.name);

  // ATS参照が1つも無い。新卒の記載も無ければ「新卒採用なし」として残す
  const g = st.hasShinsotsu === false && st.pageScope && st.pageScope.chuto >= 3
    ? { grade: GRADE.NO_SHINSOTSU, reason: "採用ページに新卒の記載なし（中途のみ）", scope: SCOPE.CHUTO }
    : { grade: GRADE.NONE, reason: "ATSの参照が見つからない", scope: SCOPE.UNKNOWN };
  const out = pack(st, null, g, "", [], fetches);
  if (!out.trail) out.trail = "—";
  return out;
}

/**
 * 1社スキャン（poc scanCompany の移植）。取得は fetcher に任せる。
 *
 * ■ 1社あたりの手順（証拠が確定した時点で打ち切り）
 *   0) 既知URLがATSホストで、URL自体に新卒の印（卒年 /27/ 等）があれば取得せず確定
 *   1) 起点ページ取得 → ATS参照（iframe/script/a/form action）を文脈つきで収集
 *   2) 新卒採用ページを探して取得（「新卒」を含むリンクを最優先）
 *   3) 新卒ページ内のエントリー導線を1つ追い、ATSページ本文で新卒/中途を確かめる
 *      （飛び先が応募画面そのものなら、その画面で確かめる。媒体・SNS・汎用フォームへは降りない）
 */
export async function scanCompany(
  t,
  fetcher,
  opts
) {
  const now = opts.now;
  const maxFetch = opts.maxFetch ?? 4; // 1社あたりの取得上限（ATSページ確認の1回分を含む）
  const st = newState(now);
  let fetches = 0;
  const start = t.recruit || t.url;
  if (!start) return { ...pack(st, null, { grade: GRADE.NONE, reason: "", scope: SCOPE.UNKNOWN }, "", [], 0), trail: "起点URLなし", memo: "判定不能（要目視）" };

  /** `www.` 有無で片方しか応答しないサイトが一定数あるため、失敗したらもう一方を1回だけ試す。 */
  const fetchPage = async (url) => {
    const first = await fetcher(url);
    if (!first.err || first.err === "robots-disallow") return first;
    let alt = "";
    try {
      const u = new URL(url);
      u.hostname = /^www\./i.test(u.hostname) ? u.hostname.replace(/^www\./i, "") : "www." + u.hostname;
      alt = u.toString();
    } catch {
      return first;
    }
    const second = await fetcher(alt);
    return second.err ? first : second;
  };

  let atsPageText = ""; // ATSページ本文（取れた時だけ）
  let probedRef = null; // 本文を取った参照（本文はこの参照にだけ効かせる）
  const chutoSeen = new Map(); // 中途だと確認できたATS

  // 0) 起点URL自体がATSホスト。URLに新卒の印があれば取得せず確定できる
  const byUrl = detectAtsByUrl(start);
  if (byUrl && byUrl.kind === "ats") {
    const g0 = gradeEvidence({ kind: "ats", source: "url", atsUrl: start, linkContext: "", now });
    if (g0.grade === GRADE.CONFIRMED) {
      st.trail.push("URLホストのみ（取得なし）");
      return pack(st, byUrl, g0, start, [], 0);
    }
    st.refs.push({ det: byUrl, atsUrl: start, context: "", fromUrl: start });
  }

  // 1) 起点ページ
  const p1 = await fetchPage(start);
  fetches++;
  if (p1.err !== undefined) {
    const out = pack(st, null, { grade: GRADE.NONE, reason: "", scope: SCOPE.UNKNOWN }, "", [], fetches);
    return { ...out, trail: `起点取得失敗（${p1.err}）`, memo: "判定不能（要目視）" };
  }
  st.trail.push(t.recruit ? "採用ページ" : "トップ");
  absorb(st, p1.finalUrl, p1.html);
  // リダイレクト先がATSなら参照に足す
  if (p1.finalUrl && hostOfUrl(p1.finalUrl) !== hostOfUrl(start)) {
    const dr = detectAtsByUrl(p1.finalUrl);
    if (dr) st.refs.push({ det: { ...dr, source: "redirect", evidence: `リダイレクト先 ${hostOfUrl(p1.finalUrl)}` }, atsUrl: p1.finalUrl, context: "", fromUrl: start });
  }

  // 2) 新卒の採用ページへ（「新卒」を含むリンクを最優先。中途リンクは追わない）
  let page = { url: p1.finalUrl, html: p1.html };
  const links1 = linksOf(p1.finalUrl, p1.html);
  // 自社ドメインの採用ページが無ければ、別ドメインの採用サイト（toho-engineering.saiyo-joho.com・
  // dealersaiyo.nissan.co.jp のように採用だけ外に切り出した会社）へも1段だけ行く（asumo 2026-10-07）。
  // 求人媒体・SNS・汎用フォームは除く（worthDescending）。
  const nextRecruit = links1.find((l) => l.shinsotsu && l.sameSite)
    || links1.find((l) => l.recruit && !l.chuto && l.sameSite)
    || links1.find((l) => l.recruit && !l.chuto && !l.sameSite && worthDescending(l.url));
  if (nextRecruit && fetches < maxFetch && !t.recruit) {
    const p2 = await fetchPage(nextRecruit.url);
    fetches++;
    if (p2.err === undefined) {
      st.trail.push(nextRecruit.shinsotsu ? "新卒採用ページ" : "採用ページ");
      page = { url: p2.finalUrl, html: p2.html };
      absorb(st, p2.finalUrl, p2.html);
    }
  } else if (t.recruit && fetches < maxFetch) {
    // 起点が採用ページの時は、その中の「新卒」リンクを1つだけ深掘りする
    const deeper = links1.find((l) => l.shinsotsu && l.sameSite);
    if (deeper) {
      const p2 = await fetchPage(deeper.url);
      fetches++;
      if (p2.err === undefined) {
        st.trail.push("新卒採用ページ");
        page = { url: p2.finalUrl, html: p2.html };
        absorb(st, p2.finalUrl, p2.html);
      }
    }
  }

  // 3) 「新卒の入口にあるATS」を探して確かめる。
  //    「hrmos.co を見つけた」で止めず、そのページが新卒かを本文で読む。ここが改訂の肝。
  //
  //    降りる → 確かめる を交互に回す。ポイントは2つ。
  //     (a) 中途と分かっているURL（career-cloud.asia/**mid**/… 等）は**確かめに行かない**。
  //         そこに着地しただけで「中途用」と結論すると、新卒と中途で同じベンダーを
  //         使い分けている会社を落とす（監査の取りこぼし6社中4社がこれ）。
  //     (b) 有望な候補が無ければサイトを1段降りる。日本のコーポレートサイトは
  //         「トップ→採用トップ→新卒採用→エントリー」の3段が普通で、ATSは最下層にしか出ない。
  const probed = new Set();
  const visited = new Set([start, page && page.url].filter(Boolean));
  /** 確かめに行く価値のあるATS参照（未取得かつ、URLが中途と断定できないもの）。 */
  const promising = () => atsOnly(st.refs).filter((r) => r.atsUrl
    && !probed.has(atsPageUrl(r.atsUrl))
    && scopeOf({ url: r.atsUrl, atsHost: true, now }).strongC < 3);

  while (fetches < maxFetch) {
    const cands = promising().sort((a, b) => probeRank(b, now) - probeRank(a, now));
    if (!cands.length) {
      // 候補なし → 1段降りる（新卒リンク優先。中途リンクは追わない）。
      // 求人媒体・SNS・汎用フォームへは降りない（asumo 2026-10-07）: 媒体の画面は企業のATSの証拠にならないうえ、
      // job.mynavi.jp は Crawl-delay 120秒で、降りた1回で1社の持ち時間を使い切る。
      const next = page && linksOf(page.url, page.html)
        .find((l) => !l.chuto && (l.shinsotsu || l.entry) && !visited.has(l.url) && worthDescending(l.url));
      if (!next) break;
      visited.add(next.url);
      const pn = await fetchPage(next.url);
      fetches++;
      if (pn.err !== undefined) continue;
      // エントリーボタンの飛び先が**応募画面そのもの**（自社ページからの転送でATSに着いた／企業独自ドメインで動くATS）。
      // 本文はもう手元にあるので、その場で新卒か中途かを確かめる（同じ画面を取り直さない）。asumo 2026-10-07 追加。
      // 旧: 着地した画面を「自社の次のページ」として読むだけで、画面自身のホストをATSの参照に数えていなかった。
      const landed = landedAtsRef(pn.finalUrl, pn.html, next, t.host);
      if (landed) {
        st.refs.push(landed);
        probed.add(atsPageUrl(landed.atsUrl));
        st.trail.push("応募画面確認");
        noteOthers(st, detectAtsByHtml(pn.html, pn.finalUrl));
        const text = stripTags(pn.html).slice(0, TEXT_MAX);
        const g = gradeEvidence({
          kind: "ats", source: landed.det.source, atsUrl: landed.atsUrl,
          linkContext: landed.context, atsPageText: text, pageScope: st.pageScope, pageHasShinsotsu: st.hasShinsotsu, now,
        });
        if (g.grade === GRADE.CONFIRMED) {
          atsPageText = text;
          probedRef = landed;
          break;
        }
        if (g.grade === GRADE.CHUTO) chutoSeen.set(landed.det.id, { det: landed.det, g, url: landed.atsUrl });
        continue;
      }
      st.trail.push(next.shinsotsu ? "新卒ページ" : "エントリーページ");
      page = { url: pn.finalUrl, html: pn.html };
      absorb(st, pn.finalUrl, pn.html);
      continue;
    }
    const target = cands[0]; // cands.length は直前で確かめた
    // 埋め込みで拾えるのは embed.js のようなアセットが多いので、読める求人ページへ寄せる
    const probe = atsPageUrl(target.atsUrl);
    probed.add(probe);
    const p3 = await fetchPage(probe);
    fetches++;
    if (p3.err !== undefined) continue;
    st.trail.push("ATSページ確認");
    atsPageText = stripTags(p3.html).slice(0, TEXT_MAX);
    probedRef = target;
    // ATSページ内から更に別ATSが見えることがある（媒体経由の中継など）
    noteOthers(st, detectAtsByHtml(p3.html, p3.finalUrl));
    const g = gradeEvidence({
      kind: "ats", source: target.det.source, atsUrl: target.atsUrl,
      linkContext: target.context, atsPageText, pageScope: st.pageScope, pageHasShinsotsu: st.hasShinsotsu, now,
    });
    if (g.grade === GRADE.CONFIRMED) break;
    atsPageText = ""; // 確定しなかった本文は他の参照に流用しない
    probedRef = null;
    if (g.grade === GRADE.CHUTO) chutoSeen.set(target.det.id, { det: target.det, g, url: target.atsUrl });
  }

  // 4) 採否を決める
  return finalize(st, fetches, { ref: probedRef, text: atsPageText }, chutoSeen);
}

/**
 * **既に読んだページだけ**から判定する（取得を一切しない版）。
 *
 * 自律調査（lib/jobs/enrich.ts）が電話・会社概要・採用実態のために取得したページを、
 * そのまま読み直す。ATSページ本文の確認（poc の手順3）はできないので、
 * 確定は「ATSのURL自体に新卒の印がある」経路（career-cloud.asia/27/… 等）だけになる
 * ＝**取りこぼしは増えるが、誤って確定にすることは増えない**（ゲートは同じ gradeEvidence）。
 */
export function scanFromPages(
  pages,
  opts
) {
  const st = newState(opts.now);
  for (const p of pages) {
    if (!p.html) continue;
    // 既知URLがATSホストなら、その参照も足す（poc の手順0と同じ扱い）
    const byUrl = detectAtsByUrl(p.url);
    if (byUrl && byUrl.kind === "ats") st.refs.push({ det: byUrl, atsUrl: p.url, context: "", fromUrl: p.url });
    absorb(st, p.url, p.html);
  }
  const out = finalize(st, 0);
  out.trail = pages.length ? `読込済み${pages.length}ページ（追加取得なし）` : "—";
  return out;
}

// ── CRM・ヒアリング値との突合 ──────────────────────────────────
/**
 * CRM（asumo ではヒアリングの recruit.ats）の手入力値とURL判定を突き合わせる。
 * 媒体リンク（マイナビ等）はATSの証拠にならないので、ATS種別の時だけ「一致/不一致」を判定する。
 * それ以外は事実だけ書き、CRMが古いのかURLが弱いのかを人が読んで分けられるようにする。
 */
export function crmCompare(crmRaw, detected, kind) {
  const crm = normalizeAtsName(crmRaw);
  const isAts = kind === "ats";
  if (crm.status === "empty") {
    if (isAts) return `CRM未記入→新卒利用を確認（${detected}）`;
    return "";
  }
  if (crm.status === "none") {
    if (isAts) return `要確認：CRMは「無し」だが新卒で${detected}を確認`;
    return "CRM「無し」・新卒ATSは未確認";
  }
  // CRMにツール名がある
  if (isAts) return crm.name === detected ? "一致" : `要確認：不一致（CRM:${crm.name}／新卒実測:${detected}）`;
  return "CRMのみ（新卒での利用は未確認）";
}

// ── poc と同じ形の出力行（精度検証・CSV比較用） ─────────────────────
export const SCAN_HEADERS = ["企業名", "ホスト", "ATS", "ATSベンダー", "ATS種別", "ATS確度", "ATS根拠",
  "判定グレード", "卒年", "新卒根拠", "用途", "ATS URL", "中途ATS", "候補ATS", "ATS併用",
  "営業メモ", "CRM利用中ATS", "CRMとの一致", "判定経路", "取得回数", "起点URL", "判定日", "スキーマ"];

/** 判定結果 → poc の ats-scan-all.csv と同じ列の1行。 */
export function toScanRow(t, r, today) {
  const det = r.confirmed;
  return {
    企業名: t.name,
    ホスト: t.host,
    ATS: det ? det.name : "",
    ATSベンダー: det ? det.vendor : "",
    ATS種別: det ? det.kindLabel : "",
    ATS確度: det ? r.confidence.toFixed(2) : "",
    ATS根拠: det ? det.evidence : "",
    判定グレード: r.grade,
    卒年: r.years.map((y) => y + "卒").join("/"),
    新卒根拠: r.reason,
    用途: r.scope,
    "ATS URL": r.atsUrl,
    中途ATS: r.chutoAts,
    候補ATS: r.graded.map((x) => `${x.ref.det.name}(${x.g.grade}:${x.g.reason})`).join(" / "),
    ATS併用: r.others.join(" / "),
    営業メモ: r.memo,
    CRM利用中ATS: t.crmAts || "",
    CRMとの一致: crmCompare(t.crmAts, det ? det.name : "", det ? det.kind : ""),
    判定経路: r.trail,
    取得回数: String(r.fetches),
    起点URL: t.recruit || t.url,
    判定日: today,
    スキーマ: String(SCAN_SCHEMA),
  };
}
