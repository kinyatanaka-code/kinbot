// 新卒媒体の掲載を確かめるための取得（2026-11-30 福井さん「全新卒媒体の掲載状態を調べる仕組み」）。
//   媒体のサイトに迷惑をかけないことをいちばんに置く：
//   - robots.txt で禁止された URL は取りに行かない（取る前に必ず確かめる。読めない robots は「全部許可」ではなく、
//     404 のときだけ許可とみなし、5xx・つながらないときはその媒体を止める）
//   - 同じサイトには間をあけて1本ずつ（Crawl-delay があればそれに従い、無ければ媒体ごとの間隔。既定 2 秒）
//   - 失敗は 5xx・429 だけ間をあけて2回までやり直す
//   AI も有料の検索も使わない（媒体のページを読むだけ）
import zlib from "node:zlib";
import { hostSlot } from "./mcintent_fetch.js";   // 同じサイトに当てる時刻の予約（インテント・従業員数の調べと1つの表で持つ）

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 MOCHICA-media-check/1.0";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class RobotsDenied extends Error { constructor(url) { super(`robots.txt で禁止されている URL です：${url}`); this.code = "ROBOTS"; } }
// 「ここで止める」の合図（夜の窓が閉じた。2026-12-02）。失敗ではないので、読み取りの側は「途中で止めた」として続きの印を残す
export class StopNow extends Error { constructor() { super("止める合図が出たので、次のページは読みません"); this.code = "STOP"; } }

// robots.txt を読んで「User-agent: *」のまとまりの決まりを返す（MOCHICA-media-check という名前のまとまりがあればそちらを使う）
export function parseRobots(text) {
  const groups = []; let cur = null; let lastWasAgent = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue;
    }
    lastWasAgent = false; if (!cur) continue;
    if (key === "disallow" || key === "allow") cur.rules.push({ allow: key === "allow", path: val });
    else if (key === "crawl-delay") { const d = parseFloat(val); if (d >= 0) cur.delay = d; }
  }
  const mine = groups.find((g) => g.agents.some((a) => a && a !== "*" && "mochica-media-check".includes(a)));
  const star = groups.filter((g) => g.agents.includes("*"));
  const pick = mine ? [mine] : star;
  return { rules: pick.flatMap((g) => g.rules), delay: pick.map((g) => g.delay).find((d) => d != null) ?? null };
}

// パスの決まりの照合（* と $ に対応。いちばん長く当たった決まりが勝ち、同じ長さなら Allow が勝つ＝Google と同じ考え方）
function ruleMatch(rulePath, path) {
  if (!rulePath) return -1;
  const anchored = rulePath.endsWith("$"); const body = anchored ? rulePath.slice(0, -1) : rulePath;
  const re = new RegExp("^" + body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
  return re.test(path) ? body.length : -1;
}
export function robotsAllows(robots, pathWithQuery) {
  let best = -1, allow = true;
  for (const r of robots.rules) {
    if (!r.allow && r.path === "") continue;   // 「Disallow:」の空は全部許可の意味
    const n = ruleMatch(r.path, pathWithQuery);
    if (n > best || (n === best && n >= 0 && r.allow)) { best = n; allow = r.allow; }
  }
  return allow;
}

// 媒体1つを読むあいだに使う取得の道具。媒体ごとに1つ作る（間隔と robots をその媒体の中で持つ）
//   ua：ブラウザを名乗ると断るサイトがあるので、媒体ごとに名乗りを変えられる（"honest" で MOCHICA-media-check だけを名乗る）
export const HONEST_UA = "Mozilla/5.0 (compatible; MOCHICA-media-check/1.0)";
export function makeFetcher({ delayMs = 2000, timeoutMs = 25000, maxBytes = 12e6, log = () => {}, fetchImpl = globalThis.fetch, ua = "", shouldStop = null } = {}) {
  const UA_ = ua === "honest" ? HONEST_UA : (ua || UA);
  const robotsCache = new Map(); const lastAt = new Map();
  // セッションの Cookie が無いと2ページ目以降を出さない媒体があるので、サイトごとに受け取った Cookie を持ち回る
  const jar = new Map();
  const cookieOf = (origin) => { const m = jar.get(origin); return m && m.size ? [...m].map(([k, v]) => `${k}=${v}`).join("; ") : ""; };
  const keepCookies = (origin, res) => {
    const list = typeof res.headers?.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    if (!list.length) return; const m = jar.get(origin) || new Map();
    for (const c of list) { const kv = String(c).split(";")[0]; const i = kv.indexOf("="); if (i > 0) m.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
    jar.set(origin, m);
  };
  let pages = 0; const statuses = {};   // 返ってきた HTTP の番号ごとの回数（断られているのか、作りが変わったのかを見分けるため）
  async function robotsFor(origin) {
    if (robotsCache.has(origin)) return robotsCache.get(origin);
    let r;
    try {
      const res = await fetchImpl(origin + "/robots.txt", { headers: { "User-Agent": UA_ }, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
      if (res.status >= 200 && res.status < 300) r = parseRobots(await res.text());
      else if (res.status === 401 || res.status === 403) {
        // S3・CloudFront に置いたサイトは、ファイルが無いときに 404 ではなく 403（AccessDenied）を返す。これは「robots.txt が無い」と同じ。
        //   それ以外の 403（Cloudflare などの遮断）は、読みに来るなという意味なので止める
        const body = await res.text().catch(() => "");
        //   AWS の API Gateway も、無い道（/robots.txt）には 403「Missing Authentication Token」を返す（これも「無い」と同じ）
        if (/AmazonS3|CloudFront/i.test(String(res.headers.get("server") || "") + " " + String(res.headers.get("x-cache") || "")) || /<Code>(AccessDenied|NoSuchKey)<\/Code>/.test(body)
          || /MissingAuthenticationToken/i.test(String(res.headers.get("x-amzn-errortype") || ""))) r = { rules: [], delay: null };
        else throw new Error(`robots.txt が読めません（${res.status}：閉じられている）`);
      }
      else if (res.status >= 400 && res.status < 500) r = { rules: [], delay: null };   // robots が無い（404 など）＝決まりが無い
      else throw new Error(`robots.txt が読めません（${res.status}）`);
    } catch (e) { throw new Error(`${origin} の robots.txt を確かめられないので止めました：${e.message}`); }
    robotsCache.set(origin, r); lastAt.set(origin, Date.now());   // robots.txt を取ったのも1回と数え、次のページまで間隔をあける
    hostSlot(new URL(origin).host, 0);   // ほかの処理（インテント・従業員数の調べ）にも、いま当てたことを知らせる
    return r;
  }
  //   2026-12-14：当てる時刻は、ほかの処理（server/mcintent_fetch.js の politeGet。インテント・従業員数の調べ）と1つの予約の表で決める。
  //   マイナビ（Crawl-delay 120秒）を、ここと politeGet がそれぞれ2分おきに読み、合わせると相手の求める間隔の半分になっていたため
  async function wait(origin, robots) {
    const gap = Math.max(delayMs, (robots.delay || 0) * 1000);
    const slot = hostSlot(new URL(origin).host, gap, (lastAt.get(origin) || 0) + gap);
    lastAt.set(origin, slot);
    if (slot > Date.now()) await sleep(slot - Date.now());
  }
  // 1ページ取る。返り値 { status, url（たどり着いた先）, text }。robots で禁止なら RobotsDenied を投げる
  async function get(url, { headers = {}, method = "GET", body, binary = false, accept } = {}) {
    if (shouldStop && shouldStop()) throw new StopNow();   // ページの切れ目で止まる（読みかけのページは読み切っている）
    const u = new URL(url); const robots = await robotsFor(u.origin);
    if (!robotsAllows(robots, u.pathname + u.search)) throw new RobotsDenied(url);
    for (let attempt = 0; ; attempt++) {
      await wait(u.origin, robots); pages++;
      let res;
      try {
        res = await fetchImpl(url, { method, body, redirect: "follow", signal: AbortSignal.timeout(timeoutMs),
          headers: { "User-Agent": UA_, "Accept-Language": "ja,en;q=0.8", Accept: accept || "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.5", ...(cookieOf(u.origin) ? { Cookie: cookieOf(u.origin) } : {}), ...headers } });
        keepCookies(u.origin, res);
      } catch (e) {
        if (attempt < 2) { await sleep(5000 * (attempt + 1)); continue; }
        throw new Error(`${url} につながりませんでした：${e.message}`);
      }
      // たどり着いた先が別のサイトなら、そこの robots も確かめる（読んでしまう前に）
      statuses[res.status] = (statuses[res.status] || 0) + 1;
      if (res.url && new URL(res.url).origin !== u.origin) {
        const ru = new URL(res.url); const rr = await robotsFor(ru.origin);
        if (!robotsAllows(rr, ru.pathname + ru.search)) { try { await res.body?.cancel(); } catch {} throw new RobotsDenied(res.url); }
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { try { await res.body?.cancel(); } catch {} await sleep(15000 * (attempt + 1)); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new Error(`${url} が大きすぎます（${buf.length} バイト）`);
      let data = buf;
      if (/\.gz($|\?)/i.test(new URL(res.url || url).pathname) || (buf[0] === 0x1f && buf[1] === 0x8b)) { try { data = zlib.gunzipSync(buf); } catch {} }
      return { status: res.status, url: res.url || url, text: binary ? "" : decodeBody(data, res.headers), buffer: binary ? data : undefined, headers: res.headers };
    }
  }
  async function getText(url, o) { const r = await get(url, o); return r.status === 200 ? r.text : ""; }
  async function getJson(url, o) { const r = await get(url, { accept: "application/json", ...o }); if (r.status !== 200) return null; try { return JSON.parse(r.text); } catch { return null; } }
  // サイトマップを読む（索引ならたどる。.gz も読む）。loc を順に返す。filter に当たる子サイトマップだけたどれる
  async function* sitemap(url, { childFilter = () => true, depth = 0 } = {}) {
    const xml = await getText(url); if (!xml) return;
    const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
    if (/<sitemapindex/i.test(xml) && depth < 3) { for (const l of locs) if (childFilter(l)) yield* sitemap(l, { childFilter, depth: depth + 1 }); return; }
    for (const l of locs) yield l;
  }
  return { get, getText, getJson, sitemap, log, get pages() { return pages; }, get statuses() { return { ...statuses }; } };
}

// 文字コード：Content-Type か <meta charset> に Shift_JIS・EUC-JP とあれば読み替える（古い地方媒体に多い）。無ければ UTF-8
export function decodeBody(buf, headers) {
  const ct = String((headers && typeof headers.get === "function" ? headers.get("content-type") : "") || "");
  let cs = (ct.match(/charset=["']?([\w-]+)/i) || [])[1] || "";
  if (!cs) { const head = buf.subarray(0, 4096).toString("latin1"); cs = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || (head.match(/<\?xml[^>]+encoding=["']([\w-]+)/i) || [])[1] || ""; }
  cs = cs.toLowerCase();
  const label = /^(shift[_-]?jis|sjis|x-sjis|windows-31j|cp932|ms932)$/.test(cs) ? "shift_jis" : /^(euc-jp|x-euc-jp)$/.test(cs) ? "euc-jp" : "";
  if (label) { try { return new TextDecoder(label).decode(buf); } catch {} }
  return buf.toString("utf8");
}

// HTML の小さな道具（媒体ごとの読み取りで使い回す）
export function stripTags(s) {
  return String(s || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+/g, " ").trim();
}
import { PREFS } from "./mcconst.js"; export { PREFS };   // 中身は server/mcconst.js（決まった言葉の一覧。前は mcseg.js と同じ47の写し）
// 住所などの文から都道府県を1つ取り出す（見つからなければ ""）
export function prefOf(s) { const t = String(s || ""); let best = "", at = Infinity; for (const p of PREFS) { const i = t.indexOf(p); if (i >= 0 && i < at) { at = i; best = p; } } return best; }
