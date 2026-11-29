// MOCHICALL のインテント：HTML から本文・リンク・採用ページへのリンクを取り出す（ASUMO lib/fetchx/extract.ts から必要な分だけ移植。2026-11-30）
// 通信しない純粋な関数だけを置く

const ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", yen: "¥", middot: "・",
};
function decodeEntities(s) {
    return s
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[String(name).toLowerCase()] ?? m);
}
/**
 * ページに実際には出ていない部分を落とす（script/style/noscript/template とHTMLコメント）。
 *
 * ★ コメントの除去は必須。実データには「移転前の支社の電話番号」「旧サイトのフッタ」が
 *   コメントアウトされたまま残っているページがあり、これを拾うと**使われていない番号へ架電する**。
 *   DOMパーサ（poc の cheerio）は当然コメントを本文として扱わないので、
 *   ここを削らないと書き直しの時点で挙動が変わってしまう。
 */
function stripNonContent(html) {
    return String(html ?? "")
        .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ");
}
/** HTML → 可視テキスト。 */
export function htmlToText(html) {
    return decodeEntities(stripNonContent(html).replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}
export function extractAnchors(html) {
    const out = [];
    // 閉じタグの `</a >`（`>` の前に空白）は実データに存在する。ここを厳密に書くと
    // tel: リンクを取り落とし、番号の出所が「本文の正規表現」に格下げされる。
    for (const m of stripNonContent(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
        const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
        if (!href)
            continue;
        const value = decodeEntities((href[1] ?? href[2] ?? href[3] ?? "").trim());
        if (!value)
            continue;
        out.push({ href: value, text: htmlToText(m[2]) });
    }
    return out;
}
/* ========================= 採用ページへのリンクを探す（ASUMO extract.ts の findRecruitLinks） ========================= */
const RECRUIT_HINTS = ["採用", "リクルート", "recruit", "careers", "career", "求人", "join us", "jobs", "新卒", "中途", "エントリー", "entry"];
const STRONG_PATH = /(recruit|career|saiyo|job|entry)/i;
/** 内部リンクに採用ページが無いときに試す定番パス（多すぎると相手の負荷になるので絞る）。 */
export const COMMON_RECRUIT_PATHS = ["/recruit/", "/careers/", "/saiyo/", "/recruit/newgraduate/"];
/** 外部の採用媒体（ここへのリンクも採用活動中の手がかり）。 */
const MEDIA_HOST = /(rikunabi|mynavi|en-japan|doda|type\.jp|wantedly|green-japan|onecareer|engage|herp|jobcan)/i;
const NAVI_HOST = /(^|\.)(mynavi\.jp|rikunabi\.com)$/i;
/**
 * 媒体上の「会社の採用ページではない」画面（予約リスト・ログイン中継・会員画面・応募登録・終了ページ）。
 *
 * 実測（2026-09-29）: マイナビ企業ページのヘッダにある `/28/pc/search/bookmark_list/entry_reserve_all.html`
 * は "entry" を含むので採点に当たり、`…/common/displayRelayScreen/displayForLogin?__u=…`（ログイン中継画面）へ
 * 転送される。採用ページとして観測していた983件のうち **288件がこの中継画面**で、全件が同じ指紋・
 * 全件に「マイナビ掲載」と誤記されていた。本物の企業ページ（【秋採用実施中】などを含む）は捨てられていた。
 * `/finish/` は卒年サイトの終了ページ（`/26/…/outline.html` → `/finish/2026/finish26.html`）。
 */
const NAVI_NOT_COMPANY_PAGE = /(bookmark_list|displayForLogin|displayRelayScreen|registEntry|\/user\/|\/finish\/)/i;
/**
 * 媒体ホスト上の、会社の採用ページとして選んではいけないリンクか。
 * **クエリ付きURLも全部外す**——job.mynavi.jp の robots.txt は `Disallow: /*?` で全面禁止しており、
 * 会員画面・応募登録・説明会予約はどれもクエリ付き（取りに行けば robots 違反になる）。
 */
function isNaviNonCompanyLink(u) {
    if (!NAVI_HOST.test(u.hostname))
        return false;
    return u.href.includes("?") || NAVI_NOT_COMPANY_PAGE.test(u.pathname);
}
/**
 * トップページの `<a>` から採用系リンクを見つけてスコア順に返す。
 *
 * ★ **起点が媒体のページなら何も返さない。** 媒体の企業ページは会社のサイトではないので、
 *   そこから辿った先を「その会社の採用ページ」と呼ぶ根拠が無い（実測の288件はこの経路）。
 *   媒体ページ自体の読み取りは lib/research/media.ts の担当。
 * ★ 会社のサイトから媒体へ張られたリンクのうち、予約リスト・ログイン中継・会員画面・終了ページ・
 *   クエリ付きURLは返さない（isNaviNonCompanyLink）。媒体の企業ページ（`/27/pc/search/corpN/outline.html`）は
 *   従来どおり外部の手がかりとして返す。普通の会社のサイトの結果は変えない。
 */
export function findRecruitLinks(baseUrl, html) {
    let base;
    try {
        base = new URL(baseUrl);
    }
    catch {
        return [];
    }
    if (NAVI_HOST.test(base.hostname))
        return [];
    const scored = [];
    const seen = new Set();
    for (const a of extractAnchors(html)) {
        let u;
        try {
            u = new URL(a.href, base);
        }
        catch {
            continue;
        }
        if (u.protocol !== "http:" && u.protocol !== "https:")
            continue;
        u.hash = "";
        const key = u.toString();
        if (seen.has(key))
            continue;
        seen.add(key);
        if (isNaviNonCompanyLink(u))
            continue;
        const hay = (u.pathname + " " + a.text).toLowerCase();
        let score = 0;
        for (const h of RECRUIT_HINTS)
            if (hay.includes(h.toLowerCase()))
                score += STRONG_PATH.test(u.pathname) ? 2 : 1;
        if (MEDIA_HOST.test(u.host))
            score += 2;
        if (score > 0)
            scored.push({ url: key, score, external: u.host !== base.host });
    }
    return scored.sort((a, b) => b.score - a.score);
}
