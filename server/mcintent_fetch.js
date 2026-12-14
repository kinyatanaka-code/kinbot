// MOCHICALL のインテント：会社の採用ページを「行儀よく」読む（ASUMO lib/fetchx/polite.ts・robots.ts・ssrf-guard.ts と lib/signals/fetch.ts の移植。2026-11-30）
//
// 守ること（ASUMO と同じ）：
//   - robots.txt を読み、断られているページは読まない（Crawl-delay も守る。長すぎるサイトは今回は飛ばす）
//   - 同じサイトには間をあけて当てる（既定3秒）。1社あたり最大4枚（トップ→採用ページ→2枚目）で打ち切る
//   - 社内の住所（127.0.0.1・10.x など）には行かない（リストの URL を書き換えられても中を覗かれないように）
//   - HTML 以外（PDF など）は読まない。大きすぎる本文は途中で切る。Shift_JIS・EUC-JP のサイトも文字化けせずに読む
// ASUMO の取得の控え（ファイルのキャッシュ）は持たない：SHOBO は1社を月1回しか読まないので、控えても当たらない
import dns from "node:dns/promises";
import net from "node:net";
import { COMMON_RECRUIT_PATHS, extractAnchors, findRecruitLinks, htmlToText } from "./mcintent_html.js";
import { extractRecruit, mergeExtract } from "./mcintent_detect.js";

/* ============================ 社内の住所に行かない（ASUMO ssrf-guard.ts） ============================ */
const BLOCKED = new net.BlockList();
// IPv4（RFC 6890 の特殊用途。公開インターネットで到達できない帯をすべて）
for (const [addr, prefix] of [
    ["0.0.0.0", 8], // 「この網」
    ["10.0.0.0", 8], // 私設
    ["100.64.0.0", 10], // キャリアグレード NAT
    ["127.0.0.0", 8], // ループバック
    ["169.254.0.0", 16], // リンクローカル（クラウドのメタデータ 169.254.169.254 を含む）
    ["172.16.0.0", 12], // 私設
    ["192.0.0.0", 24], // IETF プロトコル割当
    ["192.0.2.0", 24], // 文書用
    ["192.88.99.0", 24], // 6to4 中継（廃止）
    ["192.168.0.0", 16], // 私設
    ["198.18.0.0", 15], // ベンチマーク
    ["198.51.100.0", 24], // 文書用
    ["203.0.113.0", 24], // 文書用
    ["224.0.0.0", 4], // マルチキャスト
    ["240.0.0.0", 4], // 予約（255.255.255.255 を含む）
]) {
    BLOCKED.addSubnet(addr, prefix, "ipv4");
}
// IPv6
for (const [addr, prefix] of [
    ["::", 128], // 未指定
    ["::1", 128], // ループバック
    ["100::", 64], // 破棄
    ["2001:db8::", 32], // 文書用
    ["fc00::", 7], // ユニークローカル（Fly の 6PN fdaa::/16 を含む）
    ["fe80::", 10], // リンクローカル
    ["ff00::", 8], // マルチキャスト
]) {
    BLOCKED.addSubnet(addr, prefix, "ipv6");
}
/** 名前だけで内側と分かるもの（DNS を引く前に断る）。 */
const INTERNAL_NAME = /(^|\.)(localhost|internal|local|localdomain|home\.arpa)$/i;
/** IPv6 の中に IPv4 を埋めた形（::ffff:a.b.c.d / 64:ff9b::a.b.c.d / ::a.b.c.d）から IPv4 を取り出す。 */
function embeddedV4(ip) {
    const m = /^(?:::ffff:|64:ff9b::|::)(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (m)
        return m[1];
    // 16進で書かれた射影（::ffff:7f00:1）
    const h = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (h) {
        const hi = parseInt(h[1], 16);
        const lo = parseInt(h[2], 16);
        return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    }
    return null;
}
/** そのアドレスが公開インターネットのものか。IP として読めなければ偽。 */
export function isPublicAddress(ip) {
    const bare = ip.replace(/^\[|\]$/g, "").replace(/%.*$/, ""); // [::1] とゾーンID（fe80::1%eth0）を外す
    const kind = net.isIP(bare);
    if (kind === 4)
        return !BLOCKED.check(bare, "ipv4");
    if (kind === 6) {
        const v4 = embeddedV4(bare);
        if (v4)
            return net.isIP(v4) === 4 && !BLOCKED.check(v4, "ipv4");
        return !BLOCKED.check(bare, "ipv6");
    }
    return false;
}
// 手元の試験で 127.0.0.1 の試しのサーバーを読むときだけ開ける（本番では設定しない）
function privateHostsAllowed() {
    return process.env.MCCALL_INTENT_ALLOW_PRIVATE === "1";
}
/**
 * そのURLへ取りに行ってよいか。よければ null、だめなら理由（ログ・戻り値の error に載せる短い語）。
 * 例外は投げない（DNS が引けないのも「行かない」で返す——どうせ fetch も失敗する）。
 */
export async function blockedDestination(url) {
    if (url.protocol !== "http:" && url.protocol !== "https:")
        return "unsupported-protocol";
    if (privateHostsAllowed())
        return null;
    // URL のユーザー情報（http://user:pass@host/）は送らない。他人の認証情報を運ぶ踏み台にしない
    if (url.username || url.password)
        return "credentials-in-url";
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host)
        return "empty-host";
    if (net.isIP(host))
        return isPublicAddress(host) ? null : "private-address";
    if (INTERNAL_NAME.test(host))
        return "private-address";
    let addrs;
    try {
        addrs = await dns.lookup(host, { all: true, verbatim: true });
    }
    catch {
        return "dns-failed";
    }
    if (addrs.length === 0)
        return "dns-failed";
    return addrs.every((a) => isPublicAddress(a.address)) ? null : "private-address";
}

/* ============================ robots.txt（ASUMO robots.ts） ============================ */
const cache = new Map();
const ROBOTS_TTL_MS = 6 * 60 * 60 * 1000; // 6時間。suspend で消えるので短くて十分
/** 保持する origin の上限。TTL だけでは期限切れの項目が**消えず**（読まれた時に無視されるだけ）、
 *  調査ジョブが訪れた origin の数だけ Map が育つ。1組織 1,000 社×関連サイトで数千件になり、
 *  1GB のマシン1台で Web と同居しているプロセスにとっては無視できない。溢れたら古い順に捨てる。 */
const ROBOTS_MAX_ORIGINS = 2_000;
/** 期限切れを捨て、それでも上限を超えていれば古い順に落とす（Map は挿入順を保つ）。 */
function evictRobots() {
    const now = Date.now();
    for (const [k, v] of cache) {
        if (now - v.at >= ROBOTS_TTL_MS)
            cache.delete(k);
    }
    while (cache.size >= ROBOTS_MAX_ORIGINS) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined)
            break;
        cache.delete(oldest);
    }
}
/** 名乗り（User-Agent）。ASUMO の名前と住所は使わない（2026-11-30）。ふつうのブラウザのふりはしない＝robots.txt でこちらを止められるように */
export function userAgent() {
    return process.env.MCCALL_INTENT_UA || "Mozilla/5.0 (compatible; MochicallIntentBot/1.0)";
}
/**
 * robots.txt を User-agent ごとの Disallow / Allow グループへ分解する。
 *
 * 連続する `User-agent:` 行は同じグループにまとめる（`User-agent: A` `User-agent: B` `Disallow: /x`
 * は A と B の両方に効く）。これを取り違えると、直前のグループのルールを別UAへ誤って適用する。
 *
 * `Crawl-delay:` も拾う。**これを捨ててはいけない**——求人媒体を調査対象にすると決めた以上
 * （docs/ICP定義と企業情報調査_洗練_20260825.md §5-1）、相手が明示した間隔を守れるかどうかが
 * 「読んでよいか」の実質的な条件になる。job.mynavi.jp は `User-agent: *` に `Crawl-delay: 120` を
 * 置いている。既定の4秒で回すと相手の要求の30倍の速さで叩くことになる。
 */
export function parseRobots(txt) {
    const groups = [];
    let cur = null;
    let lastWasAgent = false;
    for (const raw of String(txt ?? "").split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, "").trim();
        if (!line)
            continue;
        const idx = line.indexOf(":");
        if (idx < 0)
            continue;
        const field = line.slice(0, idx).trim().toLowerCase();
        const value = line.slice(idx + 1).trim();
        if (field === "user-agent") {
            if (!cur || !lastWasAgent) {
                cur = { agents: [], rules: [], crawlDelaySec: null };
                groups.push(cur);
            }
            cur.agents.push(value.toLowerCase());
            lastWasAgent = true;
        }
        else if (field === "disallow" || field === "allow") {
            if (!cur) {
                cur = { agents: ["*"], rules: [], crawlDelaySec: null };
                groups.push(cur);
            }
            cur.rules.push({ type: field, path: value });
            lastWasAgent = false;
        }
        else if (field === "crawl-delay") {
            // 直前の User-agent グループに属する。グループが無い robots.txt は無視する。
            const n = Number(value);
            if (cur && Number.isFinite(n) && n >= 0)
                cur.crawlDelaySec = n;
            lastWasAgent = false;
        }
        else {
            lastWasAgent = false;
        }
    }
    return groups;
}
/**
 * robots.txt のパターンを正規表現へ。RFC 9309 のワイルドカードを解釈する。
 *   `*` … 任意の文字列   `$`（末尾のみ）… パスの終端
 *
 * **前方一致だけの実装では足りない。** job.mynavi.jp の規則は
 * `Disallow: /conts/kigyo/*` `Disallow: /*?` `Disallow: /*.jpg$` のように
 * ほぼ全部がワイルドカードで書かれていて、`startsWith` では1つも当たらない
 * ＝禁止されているURLを取りに行ってしまう。求人媒体を回すと決めた以上ここは実装必須。
 */
function patternToRe(pattern) {
    const anchored = pattern.endsWith("$");
    const body = anchored ? pattern.slice(0, -1) : pattern;
    const src = body
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    // 照合の強さ（最長一致の判定に使う）はワイルドカードを除いた実文字数で測る。
    const weight = body.replace(/\*/g, "").length;
    return { re: new RegExp("^" + src + (anchored ? "$" : "")), weight };
}
/** パターンのコンパイル結果を使い回す（1ページごとに正規表現を作り直さない）。
 *  鍵は robots.txt に書かれたパターン文字列そのもので、訪れた origin の数に比例して増える。
 *  上限に当たったら丸ごと捨てる（作り直しは安い。LRU を持つほどの規模ではない）。 */
const reCache = new Map();
const RE_CACHE_MAX = 5_000;
function compiled(pattern) {
    let c = reCache.get(pattern);
    if (!c) {
        if (reCache.size >= RE_CACHE_MAX)
            reCache.clear();
        c = patternToRe(pattern);
        reCache.set(pattern, c);
    }
    return c;
}
/**
 * 指定パスが許可されているか（最長一致＋同長なら Allow 優先。RFC 9309）。
 * 自分の UA に当たるグループを優先し、無ければ `*` のグループを使う。
 */
export function groupFor(groups, ua) {
    if (!groups || groups.length === 0)
        return null;
    const agent = (ua || "*").toLowerCase();
    // 自分の UA を名指ししているグループが最優先。無ければ `*`。
    // 名指しグループが複数当たることは通常ないが、当たったら**より制約の強い先頭**を採る。
    const named = groups.find((grp) => grp.agents.some((a) => a !== "*" && agent.includes(a)));
    if (named)
        return named;
    // `*` が複数回現れる robots.txt が実在する（job.mynavi.jp は末尾にもう1つ空の `*` を置く）。
    // 規則を持っているほうを採らないと、空グループに当たって全許可・遅延なしになる。
    const stars = groups.filter((grp) => grp.agents.includes("*"));
    return stars.find((grp) => grp.rules.length > 0 || grp.crawlDelaySec !== null) ?? stars[0] ?? null;
}
/**
 * その UA が守るべき最小間隔（ミリ秒）。指定が無ければ null。
 * 呼び出し側（lib/fetchx/polite.ts）は自前の既定値との**大きいほう**を使う。
 */
export function crawlDelayMs(groups, ua) {
    const g = groupFor(groups, ua);
    if (!g || g.crawlDelaySec === null)
        return null;
    return Math.round(g.crawlDelaySec * 1000);
}
export function isAllowed(groups, ua, urlPath) {
    if (!groups || groups.length === 0)
        return true;
    const g = groupFor(groups, ua);
    if (!g)
        return true;
    let decision = true;
    let matchLen = -1;
    for (const r of g.rules) {
        if (r.path === "")
            continue; // 空 Disallow は「全許可」の意味
        const { re, weight } = compiled(r.path);
        if (!re.test(urlPath) || weight < matchLen)
            continue;
        // 同じ長さで Allow と Disallow が並んだら Allow を採る（RFC 9309 の慣習）
        if (weight === matchLen && r.type !== "allow")
            continue;
        matchLen = weight;
        decision = r.type === "allow";
    }
    return decision;
}
/** origin の robots.txt を取得して解析（メモリキャッシュ・失敗は許可扱いの空グループ）。 */
export async function getRobots(origin, opts = {}) {
    const hit = cache.get(origin);
    if (hit && Date.now() - hit.at < ROBOTS_TTL_MS)
        return hit.groups;
    let txt = "";
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 10_000);
    const onAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onAbort);
    try {
        // 転送は自前でたどり、各段の行き先を確かめる（lib/fetchx/ssrf-guard.ts）。
        // follow に任せると、robots.txt が社内アドレスへ 302 したときにそのまま取りに行く。
        // 5段は Google のクローラが robots.txt の転送をたどる上限と同じ。
        let url = new URL(origin + "/robots.txt");
        for (let hop = 0; hop <= 5; hop++) {
            if (await blockedDestination(url))
                break; // 取れない＝許可扱い（下の慣習と同じ）
            const res = await fetch(url, {
                headers: { "User-Agent": userAgent() },
                signal: ac.signal,
                redirect: "manual",
            });
            const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
            if (location) {
                await res.body?.cancel();
                url = new URL(location, url);
                continue;
            }
            if (res.ok)
                txt = (await res.text()).slice(0, 200_000); // 巨大な robots.txt でメモリを食わない
            break;
        }
    }
    catch {
        /* 取得失敗は許可扱い（慣習）。空文字のまま解析すれば全許可になる */
    }
    finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
    }
    const groups = parseRobots(txt);
    evictRobots();
    cache.set(origin, { groups, at: Date.now() });
    return groups;
}
/** テスト用: メモリキャッシュを空にする。 */
export function clearRobotsCache() {
    cache.clear();
}

/* ============================ 文字コード（ASUMO polite.ts の detectCharset・decodeHtmlBytes） ============================ */
const SJIS_LABELS = new Set(["shift_jis", "shift-jis", "sjis", "x-sjis", "windows-31j", "ms932", "cp932", "ms_kanji", "csshiftjis"]);
const EUCJP_LABELS = new Set(["euc-jp", "x-euc-jp", "eucjp", "cseucpkdfmtjapanese"]);
function normalizeCharset(label, fromMeta) {
    const l = label.trim().replace(/^["']+|["']+$/g, "").toLowerCase();
    if (!l) return null;
    if (SJIS_LABELS.has(l)) return "shift_jis";
    if (EUCJP_LABELS.has(l)) return "euc-jp";
    if (fromMeta && l.startsWith("utf-16")) return "utf-8";
    try { return new TextDecoder(l).encoding; } catch { return null; }
}
function parseAttrs(src) {
    const out = new Map();
    const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    for (const m of src.matchAll(re)) { const name = m[1].toLowerCase(); if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? ""); }
    return out;
}
function metaCharset(bytes, limit) {
    const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, limit)).toString("latin1").replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
    for (const m of head.matchAll(/<meta\b([^>]*)>/gi)) {
        const attrs = parseAttrs(m[1]);
        let label = attrs.get("charset");
        if (label === undefined) {
            if ((attrs.get("http-equiv") ?? "").trim().toLowerCase() !== "content-type") continue;
            const cm = /charset\s*=\s*["']?\s*([^\s"';]+)/i.exec(attrs.get("content") ?? "");
            if (!cm) continue;
            label = cm[1];
        }
        const cs = normalizeCharset(label, true);
        if (cs) return cs;
    }
    return null;
}
export function decodeHtmlBytes(bytes, contentType) {
    let charset = "", source = "default";
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { charset = "utf-8"; source = "bom"; }
    else {
        const h = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType || "");
        const hc = h ? normalizeCharset(h[1], false) : null;
        if (hc) { charset = hc; source = "header"; }
        else { const mc = metaCharset(bytes, 4096); if (mc) { charset = mc; source = "meta"; } }
    }
    if (source === "default") {
        // どこにも名乗りが無く、UTF-8 として壊れているときだけ、<meta> を広く探し直す
        try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch {
            const late = metaCharset(bytes, 64 * 1024);
            if (late && late !== "utf-8") { try { return new TextDecoder(late).decode(bytes); } catch { /* 下へ */ } }
            return new TextDecoder("utf-8").decode(bytes);
        }
    }
    try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

/* ============================ 1ページ読む（ASUMO polite.ts の politeGet を、SHOBO で要る分だけ） ============================ */
const HOST_GAP_MS = Math.max(1000, parseInt(process.env.MCCALL_INTENT_HOST_GAP_MS || "3000", 10) || 3000);
const MAX_CRAWL_DELAY_MS = 30000;   // これより長い Crawl-delay のサイトは、待たずに今回は飛ばす（1社で巡回全体が止まらないように）
const TIMEOUT_MS = 12000;
const MAX_BYTES = 2 * 1024 * 1024;
const _lastHit = new Map();   // ホスト → 最後に当てた時刻
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
// 同じサイトに当てる時刻を1つ予約する（ここの politeGet と、新卒媒体の一覧の読み取り mcmediafetch.js の両方が使う）。
//   2026-12-14：マイナビ（Crawl-delay 120秒）を、媒体の一覧の読み取りとインテント・従業員数の調べがそれぞれ2分おきに読んでいて、
//   合わせると相手の求める間隔の半分になっていた。予約の表を1つにして、どの処理から読んでも同じサイトには間をあけて1本ずつにする。
//   notBefore＝呼んだ側が自分で決めた「この時刻より前には当てない」（媒体の読み取りの間隔）
export function hostSlot(host, gapMs, notBefore = 0) {
    if (_lastHit.size > 5000) _lastHit.clear();
    const slot = Math.max(Date.now(), notBefore, (_lastHit.get(host) || 0) + gapMs);
    _lastHit.set(host, slot);
    return slot;
}
export const politeStats = { fetched: 0, blocked: 0, failed: 0 };

async function readCapped(res) {
    if (!res.body) return new Uint8Array(0);
    const reader = res.body.getReader(); const parts = []; let n = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); n += value.byteLength;
        if (n >= MAX_BYTES) { try { await reader.cancel(); } catch {} break; }
    }
    return new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))).subarray(0, MAX_BYTES));
}

/**
 * 1ページ読む。返すのは { html, finalUrl } か { error }（例外は投げない）。
 * リダイレクトは自分でたどり、行き先ごとに社内の住所・robots.txt を確かめ直す。
 */
// maxCrawlDelayMs：求人媒体の巡回（mcintent_media.js）だけ、マイナビの Crawl-delay 120秒を待って読むために広げる（1社ずつ順に読むので、ほかの会社は止めない）
export async function politeGet(url, { signal, fetchFn = globalThis.fetch, maxCrawlDelayMs = MAX_CRAWL_DELAY_MS } = {}) {
    let u;
    try { u = new URL(url); } catch { return { finalUrl: url, error: "invalid-url" }; }
    for (let hop = 0; hop <= 5; hop++) {
        if (signal?.aborted) return { finalUrl: u.href, error: "aborted" };
        const bad = await blockedDestination(u);
        if (bad) { politeStats.blocked++; return { finalUrl: u.href, error: bad }; }
        const groups = await getRobots(u.origin, { signal });
        const ua = userAgent();
        if (!isAllowed(groups, ua, u.pathname + u.search)) { politeStats.blocked++; return { finalUrl: u.href, blocked: true, error: "robots-disallow" }; }
        const cd = crawlDelayMs(groups, ua);
        if (cd != null && cd > maxCrawlDelayMs) { politeStats.blocked++; return { finalUrl: u.href, blocked: true, error: "crawl-delay-too-long" }; }
        const gap = Math.max(HOST_GAP_MS, cd || 0);
        // 当てる時刻を先に予約してから待つ（同じサイトに2社ぶんが同時に来ても、間をあけて順に当てる）
        const slot = hostSlot(u.host, gap);
        if (slot > Date.now()) await sleep(slot - Date.now());
        const ac = new AbortController(); const t = setTimeout(() => ac.abort(), TIMEOUT_MS); if (t.unref) t.unref();
        const onAbort = () => ac.abort(); signal?.addEventListener("abort", onAbort);
        try {
            const res = await fetchFn(u.href, { redirect: "manual", signal: ac.signal,
                headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "ja,en;q=0.8" } });
            const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
            if (loc) { try { await res.body?.cancel(); } catch {} u = new URL(loc, u); continue; }
            if (!res.ok) { try { await res.body?.cancel(); } catch {} politeStats.failed++; return { finalUrl: u.href, status: res.status, error: `http-${res.status}` }; }
            const ct = res.headers.get("content-type") || "";
            if (ct && !/html|xml|text\/plain/i.test(ct)) { try { await res.body?.cancel(); } catch {} politeStats.failed++; return { finalUrl: u.href, error: "not-html" }; }
            const html = decodeHtmlBytes(await readCapped(res), ct);
            politeStats.fetched++;
            return { html, finalUrl: u.href, status: res.status };
        } catch (e) {
            politeStats.failed++;
            return { finalUrl: u.href, error: ac.signal.aborted ? "timeout" : String(e && e.message || e).slice(0, 80) };
        } finally { clearTimeout(t); signal?.removeEventListener("abort", onAbort); }
    }
    return { finalUrl: u.href, error: "too-many-redirects" };
}

/* ============================ 1社ぶんの採用ページ（ASUMO lib/signals/fetch.ts。politeGet は上のもの） ============================ */
const DEEP_LINK_RANK = [
    { re: /(募集要項|採用要項|募集概要)/, score: 5 }, // 人数・卒年・締切が最も載っている
    { re: /(新卒採用|新卒|学生|20\d{2}年卒|2\d卒)/, score: 4 },
    { re: /(説明会|セミナー|イベント|オープンカンパニー)/, score: 3 },
    { re: /(エントリー|応募|募集職種|求人情報)/, score: 2 },
    { re: /(中途採用|キャリア採用|経験者採用)/, score: 1 },
];
/**
 * HTMLでないもの。**採用ページのリンクにはPDFが普通に混ざる**（募集要項PDF・説明会案内）。
 * politeGet は content-type を見ずに本文を文字列で返すので、PDFをそのまま渡すと
 * htmlToText がバイナリを7万字のテキストに変え、指紋が毎回変わって全社が「変化」になる。
 * 実測でも1社目の巡回30社中1社が募集要項PDFを掴んでいた。
 */
const NON_HTML = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif|svg|webp|mp4|mp3|csv)(\?|#|$)/i;
/** ページ内のリンク先ホスト（媒体の検出に使う。本文に社名が出ていなくてもリンクで分かる）。 */
function linkHostsOf(baseUrl, html) {
    const out = new Set();
    for (const a of extractAnchors(html)) {
        try {
            out.add(new URL(a.href, baseUrl).host);
        }
        catch {
            // 相対でもURLでもない href は無視（mailto:・tel:・javascript:）
        }
    }
    return [...out];
}
/**
 * ページ内のリンク（絶対URL＋文言）。
 * **ホストだけでは足りない**——媒体の卒年は `job.mynavi.jp/28/...` のようにパスに入っており、
 * 中途の募集口はリンクの文言でしか数えられない。
 */
function linksOf(baseUrl, html) {
    const out = [];
    for (const a of extractAnchors(html)) {
        let href = "";
        try {
            href = new URL(a.href, baseUrl).toString();
        }
        catch {
            continue;
        }
        out.push({ href, text: String(a.text ?? "") });
    }
    return out;
}
function deepPageBudget() {
    const n = Number(process.env.MCCALL_INTENT_DEEP_PAGES);
    return Number.isFinite(n) && n >= 0 ? Math.min(2, Math.floor(n)) : 1;
}
/**
 * 2枚目に読むリンクを1本だけ選ぶ。**同一ホスト・HTMLのみ・今読んだページ以外**。
 * 外部（媒体）へは行かない——媒体の企業ページを読むのは別の巡回（npm run media:sync）の仕事で、
 * あちらは Crawl-delay 120秒を守って回している。ここから叩くと二重に当てることになる。
 */
export function pickDeepLink(pageUrl, links) {
    let host = "";
    try {
        host = new URL(pageUrl).host;
    }
    catch {
        return "";
    }
    let best = "";
    let bestScore = 0;
    for (const l of links) {
        if (!l.href || NON_HTML.test(l.href))
            continue;
        let u;
        try {
            u = new URL(l.href);
        }
        catch {
            continue;
        }
        if (u.host !== host)
            continue;
        const clean = u.toString().split("#")[0];
        if (clean === pageUrl.split("#")[0])
            continue;
        const hay = `${l.text} ${u.pathname}`;
        for (const r of DEEP_LINK_RANK) {
            if (!r.re.test(hay))
                continue;
            if (r.score > bestScore) {
                bestScore = r.score;
                best = clean;
            }
            break;
        }
    }
    return best;
}
/**
 * 1社ぶんの採用ページを取って、次回と比べられる構造にする。
 * 取れなければ null（呼び出し側が失敗として刻む）。
 */
export async function fetchRecruitSnapshot(v, signal) {
    let pages = 0;
    // ① 前回たどり着いた採用ページが分かっていれば、そこへ直行する（1枚で済む）
    /**
     * 主ページを読み終えたあと、材料が足りていなければ2枚目を1枚だけ追う。
     * 2枚目の抽出は主ページのものと**合成**する（別々に持つと、どちらを正とするかが決まらない）。
     */
    async function withDeep(url, html, hosts) {
        const links = linksOf(url, html);
        const extract = extractRecruit(html, hosts, links);
        if (deepPageBudget() < 1 || signal.aborted)
            return { url, extract, pagesFetched: pages };
        const deep = pickDeepLink(url, links);
        if (!deep)
            return { url, extract, pagesFetched: pages };
        const r = await politeGet(deep, { signal });
        pages++;
        if (!r.html)
            return { url, extract, pagesFetched: pages };
        const deepUrl = r.finalUrl || deep;
        const deepLinks = linksOf(deepUrl, r.html);
        const merged = mergeExtract(extract, extractRecruit(r.html, [...new Set([...hosts, ...deepLinks.map((l) => hostOf(l.href))])], deepLinks));
        // ★ 返す url は**主ページのまま**にする。2枚目に差し替えると、次回の巡回が入口を見失い、
        //   さらに「採用ページのURLが変わった」＝改装として毎回誤検知する。
        return { url, extract: merged, pagesFetched: pages, deepUrl };
    }
    const known = (v.knownRecruitUrl ?? "").trim();
    if (known && !NON_HTML.test(known)) {
        const r = await politeGet(known, { signal });
        pages++;
        if (r.html) {
            const url = r.finalUrl || known;
            return await withDeep(url, r.html, linkHostsOf(url, r.html));
        }
        // 採用ページが消えている（改装・URL変更）ときはトップから辿り直す
    }
    const site = (v.siteUrl ?? "").trim();
    if (!site)
        return null;
    const top = await politeGet(site, { signal });
    pages++;
    if (!top.html)
        return null;
    const topUrl = top.finalUrl || site;
    const links = findRecruitLinks(topUrl, top.html);
    const internal = links.filter((l) => !l.external && !NON_HTML.test(l.url));
    let recruitUrl = internal.length ? internal[0].url : "";
    let recruitHtml = "";
    if (!recruitUrl) {
        let origin = "";
        try {
            origin = new URL(topUrl).origin;
        }
        catch {
            origin = "";
        }
        // 定番パスは**1つだけ**試す。全部試すと1社で6枚叩くことになる。
        for (const p of COMMON_RECRUIT_PATHS.slice(0, 1)) {
            if (signal.aborted || !origin)
                break;
            const probe = await politeGet(origin + p, { signal });
            pages++;
            if (!probe.html)
                break;
            if (/採用|recruit|career|求人|エントリー/i.test(htmlToText(probe.html))) {
                recruitUrl = probe.finalUrl || origin + p;
                recruitHtml = probe.html;
            }
            break;
        }
    }
    if (recruitUrl && !recruitHtml && !signal.aborted) {
        const r = await politeGet(recruitUrl, { signal });
        pages++;
        if (r.html) {
            recruitHtml = r.html;
            recruitUrl = r.finalUrl || recruitUrl;
        }
    }
    // 採用ページが見つからなければトップを対象にする。**「採用ページが無い」も情報**で、
    // トップに秋採用や媒体リンクが出ていることは珍しくない（何も返さないと毎月やり直しになる）。
    const html = recruitHtml || top.html;
    const url = recruitHtml ? recruitUrl : topUrl;
    const hosts = [...new Set([...linkHostsOf(topUrl, top.html), ...(recruitHtml ? linkHostsOf(url, recruitHtml) : [])])];
    return await withDeep(url, html, hosts);
}
function hostOf(href) {
    try {
        return new URL(href).host;
    }
    catch {
        return "";
    }
}
