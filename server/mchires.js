// mchires.js — 採用人数を、検索を使わずに読む道（2026-12-15 オーナー「Brave の有料検索の代わりに、無料の Web スクレイピングをコードで」）
//
// なぜ作ったか：
//   夜の調べ（server/mcsize.js）で採用人数が埋まらない会社は、ほとんどが「検索に止められた」か「マイナビの列（robots の決まりで2分に1社）の順番待ち」だった。
//   検索（Yahoo）は1晩に約70回しか使えないので、検索を使わなくても読める場所を先に当てる：
//     ① 新卒媒体の企業ページ（マイナビ以外）。新卒媒体の掲載調べ（server/mcmedia.js）が見つけた URL がリードの newgrad.media にすでにある。
//        あさがくナビ・インターンシップガイド・キャリアチケット・地域の就職サイトなどは「採用予定人数」「採用人数」を載せている。
//        マイナビはここでは読まない（robots の Crawl-delay 120秒を守る別の列 mcsize.js の mynaviLane が読む）。
//     ② 会社の公式サイトの採用ページ（トップ → 「採用情報」「新卒採用」「募集要項」へのリンクをたどる）。
//   お金：かからない。AI・有料の API・検索は使わない。
//   礼儀：ページは politeGet（server/mcintent_fetch.js）で読む＝robots.txt を守る・同じサイトには3秒以上あける・Crawl-delay を守る・
//     社内の住所へは行かない・名乗り（User-Agent）は連絡先を含まない一般的な名前。429・403 を返したサイトは30分読まない（ここで覚える）。
//   1社で読むページは最大 MAX_PAGES 枚。
//
// 数の決まり（試験：dev/mchires_test.mjs）：
//   ・「5〜10名」のような幅は下の数（多めに見て ICP に入れないため。mcsize.js の plannedFromText と同じ）。「10名程度」「約10名」「10名以上」は 10。
//   ・「若干名」は数にしない。別に「若干名」とだけ返す（保存も別の印。採用人数の値にはしない）。
//   ・予定（採用予定人数・募集人数）を実績（前年度採用実績・採用者数）より先に使う。卒年が分かればいちばん新しい卒年を使う。
//   ・中途の募集（「中途採用」「キャリア採用」の近くの「募集人数 1名」）は、年の採用目標ではないので使わない（ICP の外に誤って出さないため）。
//     公式サイトでは、近くに新卒の言葉（新卒・○年卒・学生・大卒）があるときだけ使う。新卒媒体のページは新卒とみなす。
import { politeGet } from "./mcintent_fetch.js";
import { extractAnchors, findRecruitLinks, htmlToText } from "./mcintent_html.js";
import { mailsIn } from "./mcmnid.js";   // マイナビの問合せ先のメール（同じ名前の別の会社の数を使わないため。2026-12-18）

const nk = (s) => String(s ?? "").normalize("NFKC");
const MAX_PAGES = 4;
// 予定の言葉と実績の言葉。長いものを先に（「採用予定人数」を「採用予定」で切らない）
const PLAN_L = ["採用予定人数", "採用予定数", "募集予定人数", "採用予定者数", "募集人数", "募集人員", "採用人数", "採用予定", "採用数"];
const DONE_L = ["前年度採用実績", "前年度の採用実績", "採用実績数", "新卒採用者数", "新卒等採用者数", "採用者数", "入社実績", "採用実績"];
const LABEL_RE = new RegExp(`(${[...PLAN_L, ...DONE_L].sort((a, b) => b.length - a.length).join("|")})`, "g");
const MID_RE = /(中途|キャリア採用|経験者採用|既卒者のみ|パート|アルバイト|契約社員|派遣)/;
const NEW_RE = /(新卒|新規学卒|[0-9]{2}卒|20[0-9]{2}年卒|20[0-9]{2}年3月卒|学生|大卒|大学卒|卒業予定|総合職|一般職|内定)/;
// 数の形：「10名」「5〜10名」「約10名」「10名程度」「10名以上」「10人」。年（2027年）は「名」が付かないので拾わない
const NUM_RE = /(?:約|およそ)?\s*([0-9]{1,4})\s*(?:[～〜~\-－―ー]\s*([0-9]{1,4}))?\s*(?:名|人)/;
const FEW_RE = /若干(?:名)?/;
// 卒年：「2027年卒」「27卒」「2027年3月卒」「2027年度」（入社年度）
function yearOf(s, { last = false } = {}) {
  const t = nk(s);
  if (last) {   // 前の文からは、いちばん近い（後ろの）卒年を使う
    const all = [...t.matchAll(/(20[2-3][0-9])\s*年\s*(?:3月)?\s*(?:卒|度卒|度)|(?:^|[^0-9])([2-3][0-9])\s*卒/g)];
    const m = all[all.length - 1]; return m ? (m[1] || `20${m[2]}`) : "";
  }
  let m = t.match(/(20[2-3][0-9])\s*年\s*(?:3月)?\s*(?:卒|度卒|度)/); if (m) return m[1];
  m = t.match(/(?:^|[^0-9])([2-3][0-9])\s*卒/); if (m) return `20${m[1]}`;
  m = t.match(/(20[2-3][0-9])\s*年\s*(?:4月)?\s*入社/); if (m) return m[1];   // 4月入社＝その年の3月卒
  return "";
}

// ページの文から採用人数を読む。返り値 { n, few, year, kind, text } か null
//   kind：「新卒・募集人数」「新卒・採用実績」。few：若干名（n は null）。text：読んだ所（40字）
//   newgrad＝このページは新卒のページと分かっている（新卒媒体）。false のときは近くに新卒の言葉が要る
export function hiresFromPage(text, { newgrad = false } = {}) {
  const t = nk(text).replace(/\s+/g, " ");
  if (t.length < 8) return null;
  const cand = [];
  let m; LABEL_RE.lastIndex = 0;
  let guard = 0;
  while ((m = LABEL_RE.exec(t)) && guard++ < 200) {
    const label = m[1];
    const plan = PLAN_L.includes(label);
    // ラベルの後ろ60字（次のラベルの手前まで）を読む
    let win = t.slice(m.index + label.length, m.index + label.length + 60);
    const nx = win.slice(1).search(/(採用予定|募集人数|募集人員|採用人数|採用実績|採用者数|従業員|資本金|設立|勤務地|給与|初任給|応募資格|選考)/);
    if (nx >= 0) win = win.slice(0, nx + 1);
    const before = t.slice(Math.max(0, m.index - 120), m.index);
    // 「／実績」のように、予定と実績が並んだ欄（「採用予定人数／実績 2027年卒予定：10名 前年度採用実績：9名」）は、最初の数を予定として読む
    //   「採用人数 2023年 5名 2024年 7名」のような年ごとの表は過去の実績。いちばん新しい年の数を実績として読む
    const yrs = /^\s*[:：]?\s*(?:\([^)]{0,10}\)\s*)?20[0-9]{2}\s*年(?!\s*(?:3月)?\s*卒)/.test(win)
      ? [...win.matchAll(/(20[0-9]{2})\s*年\s*(?:度)?\s*[:：]?\s*([0-9]{1,4})\s*(?:名|人)/g)] : [];
    if (yrs.length) {
      const last = yrs.sort((x, y) => Number(y[1]) - Number(x[1]))[0];
      const n = Number(last[2]);
      const ctx0 = `${before} ${label}${win}`;
      if (n > 0 && n < 5000 && (newgrad || NEW_RE.test(ctx0)) && !(MID_RE.test(before.slice(-60) + label) && !NEW_RE.test(before.slice(-40) + win)))
        cand.push({ few: false, n, plan: false, year: last[1], yearKind: "年", text: (label + win).slice(0, 40).trim() });
      continue;
    }
    const num = win.match(NUM_RE), few = win.match(FEW_RE);
    const numAt = num ? win.indexOf(num[0]) : 1e9, fewAt = few ? win.indexOf(few[0]) : 1e9;
    if (!num && !few) continue;
    // 数の前に別の数（電話・郵便番号・日付）が無いか：ラベルと数のあいだは短く、ほかの数字を挟まない（卒年は除く）
    const gapTxt = win.slice(0, Math.min(numAt, fewAt)).replace(/20[0-9]{2}\s*年\s*(?:3月)?\s*(?:卒|度)?|[0-9]{2}\s*卒/g, "");
    if (/[0-9]/.test(gapTxt) || gapTxt.length > 30) continue;
    const ctx = `${before} ${label}${win}`;
    const mid = MID_RE.test(before.slice(-60) + label + win) && !NEW_RE.test(before.slice(-40) + win);
    if (mid) continue;
    if (!newgrad && !NEW_RE.test(ctx)) continue;
    //   卒年は、数より前に書かれたものだけ（後ろの「2028年卒」は次の欄の卒年）
    const year = yearOf(win.slice(0, Math.min(numAt, fewAt))) || yearOf(before.slice(-50), { last: true });
    if (fewAt < numAt) { cand.push({ few: true, n: null, plan, year, text: (label + win).slice(0, 40).trim() }); continue; }
    const a = Number(num[1]), b = num[2] ? Number(num[2]) : null;
    const n = b != null ? Math.min(a, b) : a;
    if (!(n >= 0 && n < 5000)) continue;
    // 実績の0名は採用目標の手がかりにならない（mcsize.js と同じ）
    if (!plan && n === 0) continue;
    if (plan && n === 0) continue;
    cand.push({ few: false, n, plan, year, text: (label + win).slice(0, 40).trim() });
  }
  if (!cand.length) return null;
  // 予定 → 実績、卒年の新しい順、数のあるもの → 若干名（予定が「若干名」なら、実績の数があっても若干名として返す）
  cand.sort((x, y) => (y.plan - x.plan) || (Number(y.year || 0) - Number(x.year || 0)) || (x.few - y.few));
  const c = cand[0];
  return { n: c.n, few: c.few, year: c.year ? `${c.year}${c.yearKind || "年卒"}` : "", kind: c.plan ? "新卒・募集人数" : "新卒・採用実績", text: c.text };
}

// ───── 通信 ─────
const _rest = new Map();   // ホスト → この時刻まで読まない（429・403 を返したサイト）
const REST_MS = 30 * 60e3;
export const hiresFreeStats = { pages: 0, hostsRested: 0, blocked: 0, failed: 0 };
//   社名のそろえ方（mcsize.js の nameKey と同じ。mcsize.js から読むと読み込みが輪になるので、ここに同じものを置く）
export const keyOf = (s) => nk(s).toLowerCase().replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人(社団|財団)?|学校法人|協同組合|\(株\)|\(有\)|\(同\)|㈱|㈲|[\s・.,、。'"「」()（）\-ー‐&＆]/g, "");
const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
const baseDomain = (h) => String(h || "").replace(/^www\./, "").split(".").slice(-3).join(".");
async function getPage(url, { get = politeGet } = {}) {
  const h = hostOf(url);
  if (!h) return null;
  if ((_rest.get(h) || 0) > Date.now()) return null;
  const r = await get(url).catch(() => null);
  if (!r || !r.html) {
    if (r && /http-(429|403|503)/.test(String(r.error || ""))) { _rest.set(h, Date.now() + REST_MS); hiresFreeStats.hostsRested++; }
    if (r && r.blocked) hiresFreeStats.blocked++; else hiresFreeStats.failed++;
    return null;
  }
  hiresFreeStats.pages++;
  const html = String(r.html).slice(0, 800000);
  return { url: r.finalUrl || url, html, text: htmlToText(html) };
}
// 同じサイトの中で、採用人数が載っていそうなリンク（募集要項・採用データ・新卒採用）を点の高い順に
const DEEP = [
  { re: /(募集要項|採用要項|募集概要|採用概要|採用データ|採用情報詳細|employ|requirement|youkou|guideline)/i, s: 5 },
  { re: /(新卒採用|新卒|新規学卒|20[0-9]{2}年卒|[0-9]{2}卒|graduate|fresher|newgrad|shinsotsu)/i, s: 4 },
  { re: /(採用情報|採用|recruit|saiyo|careers?)/i, s: 2 },
];
const NON_HTML = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif|svg|webp|mp4|mp3|csv)(\?|#|$)/i;
const NOT_PAGE = /(entry|login|mypage|form|contact|privacy|inquiry|toiawase|sitemap|news|blog|ir\/)/i;
export function deepLinks(pageUrl, html, { sameSite = true } = {}) {
  const base = hostOf(pageUrl), bd = baseDomain(base);
  const out = [];
  const seen = new Set([String(pageUrl).split("#")[0]]);
  for (const a of extractAnchors(html)) {
    let u; try { u = new URL(a.href, pageUrl); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || NON_HTML.test(u.pathname)) continue;
    u.hash = "";
    const k = u.toString();
    if (seen.has(k)) continue; seen.add(k);
    if (sameSite ? baseDomain(u.host) !== bd : u.host !== base) continue;
    const hay = `${a.text} ${u.pathname}`;
    if (NOT_PAGE.test(u.pathname)) continue;
    let s = 0; for (const d of DEEP) if (d.re.test(hay)) s += d.s;
    if (MID_RE.test(a.text) && !NEW_RE.test(a.text)) s -= 4;
    if (s > 0) out.push({ url: k, s });
  }
  return out.sort((a, b) => b.s - a.s);
}

// 公式サイトのページが新卒のページか：URL か題（<title>・<h1>）に新卒の言葉があり、中途の言葉が無い
//   （本文のメニューには「新卒採用」がどのページにも出るので、本文では決めない。2026-12-15 の試しで「採用人数 130名程度」の新卒の募集要項を、
//   近くに新卒の言葉が無いために読めていなかった）
const NEW_URL = /(graduate|fresh|newgrad|new-grad|new_grad|shinsotsu|shinsotu|students?|新卒)/i;
const MID_URL = /(career|mid|chuto|chuuto|experienced|中途|キャリア)/i;
function newPage(pg) {
  let path = ""; try { path = decodeURIComponent(new URL(pg.url).pathname); } catch {}
  const head = nk(`${(String(pg.html).match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i) || [])[1] || ""} ${(String(pg.html).match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i) || [])[1] || ""}`).replace(/<[^>]+>/g, " ");
  if (MID_URL.test(path) || (MID_RE.test(head) && !NEW_RE.test(head))) return false;
  return NEW_URL.test(path) || /(新卒|[0-9]{2}卒|20[0-9]{2}年卒|学生)/.test(head) || /recruit\.|saiyo\./.test(new URL(pg.url).host) && /(新卒|卒)/.test(head);
}
// サイトに社名が出ているか（メールのドメインのサイトを公式とみなす確かめ）。題・画像の説明（alt）も入るよう HTML のまま見る。
//   「○○株式会社高槻工場」のように拠点名が付いた社名は、頭の6割（4字以上）が出ていればよい
export function nameOn(html, key) {
  const k = String(key || "");
  if (k.length < 2) return false;
  const h = keyOf(String(html || "").slice(0, 300000));
  if (h.includes(k)) return true;
  const min = Math.max(4, Math.ceil(k.length * 0.6));
  for (let n = k.length - 1; n >= min; n--) if (h.includes(k.slice(0, n))) return true;
  return false;
}
// 新卒媒体の URL → 採用人数が載っている面（分かっているものだけ書き換える。ほかは企業ページを読み、無ければ同じサイトの募集要項へ1枚たどる）
export function mediaPages(url) {
  const u = String(url || "");
  //   あさがくナビ：会社の基本ページ（baseinfo）には無く、募集要項（employ）に「採用予定人数／実績」がある
  const g = u.match(/^(https:\/\/www\.gakujo\.ne\.jp\/campus\/company\/)baseinfo\/(\d+)\/?/);
  if (g) return [`${g[1]}employ/${g[2]}/`];
  return [u];
}
// 読まない媒体：マイナビ（別の列が robots の 120秒を守って読む）・ログインが要るもの・企業ページに人数が載っていないもの
//   （2026-12-15 の試し：リクナビ 11社・キャリアチケット 2社で 0社。いまの企業ページ・求人ページに採用予定人数の欄が無い）
//   2026-12-18 本番の記録（採用人数が空の会社で読んだ媒体）：ジョブドラフト 1/22・TECH OFFER 0/15・LabBase 0/14・CheerCareer 0/8 は
//   スカウト型で企業ページに人数が無い。読むと1社の上限（MAX_PAGES）を使い、公式サイトの採用ページを読む枠が減るので読まない
const MEDIA_SKIP = /(job\.mynavi\.jp|tenshoku\.mynavi\.jp|offerbox\.jp|wantedly\.com|openwork\.jp|indeed\.com|job\.rikunabi\.com|careerticket\.jp|job-draft\.com|techoffer\.jp|labbase\.jp|cheercareer\.jp)/;
// こちらから読みに行かない媒体：ワンキャリアはサイトポリシー（2026-07-15 更新）の禁止事項(14)で「明示の許可なくクローリング・
//   スクレイピング・ボットで情報を取得・蓄積すること」を断っている（2026-12-21 確かめた。robots では断っていない）。
//   規約を守るため、検索なしの道からは開かない。掲載調べの控え（mc_hires_page）にすでにある分だけ使う（通信しない）
const MEDIA_NOFETCH = /(^|[/.])onecareer\.jp/;
// 先に読む媒体（試しで人数が読めたもの）：地域の就職サイト（ジョブカフェ）2/2・あさがくナビ 1/2・インターンシップガイド 1/2
//   2026-12-18 本番の記録で足した：paiza 7/8・りゅうナビ 3/3・ふくい就職ナビ 2/2・ジョブカフェしまね 3/3（jobcafe に入る）。
//   どれも robots で企業ページを断っておらず、規約に自動取得の禁止が無い（2026-12-21 確かめた）
const MEDIA_GOOD = /(jobcafe|gakujo\.ne\.jp|internshipguide\.jp|jobpark|shushoku|paiza\.jp|ryunavi\.com|291jobs\.pref\.fukui)/;

// 1社ぶん：新卒媒体のページ → 公式サイトの採用ページ の順に読み、最初に数が分かったところで止める。
//   t = { company, site, media: [url...] }。返り値 { hires: {n,year,kind,src,url,text}|null, few: {...}|null, pages, tried: [...] }
//   get を渡すと通信を差し替えられる（試験用）
export async function readHiresFree(t, { get = politeGet, maxPages = MAX_PAGES, cache = pageFor } = {}) {
  let pages = 0, few = null;
  const tried = [];
  //   読まない媒体（ワンキャリア）へは、公式サイトのリンクからたどった先でも開かない
  const read = async (url) => { if (pages >= maxPages || MEDIA_NOFETCH.test(hostOf(url))) return null; pages++; return getPage(url, { get }); };
  const take = (r, pg, src) => {
    if (!r) return null;
    if (r.few) { if (!few) few = { few: true, year: r.year, kind: r.kind, src, url: pg.url, text: r.text }; return null; }
    return { n: r.n, year: r.year, kind: r.kind, src, url: pg.url, text: `${r.n}名（${[r.year, r.kind].filter(Boolean).join(" ")}・${src}）`, raw: r.text };
  };
  // ① 新卒媒体（マイナビ以外）。1媒体につき最大2枚（企業ページ → 募集要項）
  //   読む媒体は2つまで。控えしか使わない媒体（ワンキャリア）は通信しないので、その2つの枠に数えず後ろに足す
  const ok = [...new Set((t.media || []).filter((u) => /^https?:\/\/[^/]+\/./.test(u) && !MEDIA_SKIP.test(u)))];   // サイトの入口だけの URL（会社のページでない）は読まない
  const media = [...ok.filter((u) => !MEDIA_NOFETCH.test(hostOf(u))).sort((a, b) => MEDIA_GOOD.test(b) - MEDIA_GOOD.test(a)).slice(0, 2),
    ...ok.filter((u) => MEDIA_NOFETCH.test(hostOf(u)))];
  for (const mu of media) {
    if (pages >= maxPages) break;
    //   控えしか使わない媒体は、控えが無ければ何もしない（読んでいないので「試した」にも入れない＝媒体ごとの当たり率を汚さない）
    if (!MEDIA_NOFETCH.test(hostOf(mu))) tried.push(`新卒媒体（${hostOf(mu)}）`);
    for (const url of mediaPages(mu)) {
      //   新卒媒体の掲載調べ（mcmediaads.js）がこのページを読んだときの控え（mc_hires_page）があれば、読みに行かない（2026-12-16）
      const c = cache ? await cache(url).catch(() => null) : null;
      if (c && (c.n != null || c.few)) {
        const src = `${hostOf(url)}（新卒媒体の企業ページ）`;
        const h = take(c.n != null ? { n: c.n, year: c.year || "", kind: c.kind || "新卒・募集人数", text: c.text || "" } : { few: true, year: c.year || "", kind: c.kind || "", text: c.text || "" }, { url }, src);
        tried.push("新卒媒体の掲載調べの控え");
        if (h) return { hires: h, few, pages, tried };
        continue;
      }
      const pg = await read(url); if (!pg) continue;
      const src = `${hostOf(pg.url)}（新卒媒体の企業ページ）`;
      const h = take(hiresFromPage(pg.text, { newgrad: true }), pg, src); if (h) return { hires: h, few, pages, tried };
      const d = deepLinks(pg.url, pg.html, { sameSite: false }).find((x) => x.s >= 5);
      if (d) { const p2 = await read(d.url); const h2 = p2 && take(hiresFromPage(p2.text, { newgrad: true }), p2, src); if (h2) return { hires: h2, few, pages, tried }; }
    }
  }
  // ② 公式サイトの採用ページ（トップ → 採用のリンク → 新卒・募集要項のリンク）
  //   サイトが分からない会社は、リードのメールの社名ドメイン（mailDomain）のトップを読む。ただし、トップに社名が出ているときだけ公式とみなす
  //   （採用代行・ATS のドメインのメールもあるため。社名は key＝mcsize.js の nameKey でそろえたもの）
  const cands = [];
  const site = String(t.site || "").trim();
  if (site) cands.push({ url: /^https?:\/\//i.test(site) ? site : `https://${site}`, check: false });
  else if (t.mailDomain) for (const u of [`https://www.${t.mailDomain}/`, `https://${t.mailDomain}/`]) cands.push({ url: u, check: true });
  for (const cd of cands) {
    if (pages >= maxPages) break;
    tried.push(cd.check ? "メールのドメインのサイトの採用ページ" : "公式サイトの採用ページ");
    let start = "";
    try { const u = new URL(cd.url); start = /(recruit|saiyo|career|採用)/i.test(u.pathname) ? u.href : `${u.origin}/`; } catch { continue; }
    const pg = await read(start);
    if (!pg) continue;
    if (cd.check && !nameOn(pg.html, t.key)) { tried.push("社名が出ないサイト（使わない）"); break; }
    const src = cd.check ? `${hostOf(pg.url)}（採用ページ）` : "公式サイト（採用ページ）";
    const h0 = take(hiresFromPage(pg.text, { newgrad: newPage(pg) }), pg, src); if (h0) return { hires: h0, few, pages, tried };
    //   採用のリンク（mcintent_html.js の findRecruitLinks）と、募集要項などの深いリンクを合わせて、点の高い順に読む
    const links = [...deepLinks(pg.url, pg.html), ...findRecruitLinks(pg.url, pg.html).filter((x) => !x.external).map((x) => ({ url: x.url, s: x.score }))];
    const seen = new Set();
    const queue = links.sort((a, b) => b.s - a.s).filter((x) => !seen.has(x.url) && seen.add(x.url));
    while (queue.length && pages < maxPages) {
      const x = queue.shift();
      const p = await read(x.url); if (!p) continue;
      const h = take(hiresFromPage(p.text, { newgrad: newPage(p) }), p, src); if (h) return { hires: h, few, pages, tried };
      //   採用ページの中の募集要項・新卒のページを先に読む
      for (const d of deepLinks(p.url, p.html).slice(0, 3).reverse()) if (!seen.has(d.url)) { seen.add(d.url); queue.unshift(d); }
    }
    break;   // 読めたサイトは1つで十分（www あり・なしの両方は読まない）
  }
  return { hires: null, few, pages, tried };
}

// ───── 読んだ記録（表 mc_hires_free） ─────
//   検索なしの道を読んだ会社と結果を残す。見つからなかった会社は FREE_DAYS 日は読み直さない（同じサイトを毎晩読まないため）。
//   「若干名」はここにだけ残す（採用人数の値 mc_size.hires には入れない。数ではないので ICP の判定に使わない）
import { dbPool } from "./db.js";
export const FREE_DAYS = 30;
let _fe = false;
export async function ensureFree() {
  if (_fe) return;
  await dbPool().query(`CREATE TABLE IF NOT EXISTS mc_hires_free (ckey TEXT PRIMARY KEY, company TEXT, at TIMESTAMPTZ DEFAULT now(),
    n INT, few JSONB, url TEXT, src TEXT, pages INT, tried JSONB)`);
  _fe = true;
}
export async function saveFree(ckey, company, r) {
  await ensureFree();
  const h = r && r.hires;
  //   前に見つけた数・若干名は、今回見つからなかっただけでは消さない
  await dbPool().query(`INSERT INTO mc_hires_free (ckey, company, at, n, few, url, src, pages, tried) VALUES ($1,$2,now(),$3,$4,$5,$6,$7,$8)
    ON CONFLICT (ckey) DO UPDATE SET company=$2, at=now(), n=COALESCE($3, mc_hires_free.n), few=COALESCE($4, mc_hires_free.few),
      url=COALESCE($5, mc_hires_free.url), src=COALESCE($6, mc_hires_free.src), pages=$7, tried=$8`,
  [ckey, String(company || "").slice(0, 120), h ? h.n : null, r && r.few ? JSON.stringify(r.few) : null, h ? String(h.url || "").slice(0, 400) : null,
    h ? String(h.src || "").slice(0, 80) : null, (r && r.pages) || 0, JSON.stringify((r && r.tried) || [])]);
}

// ───── ほかの処理が読んだページの控え（表 mc_hires_page。2026-12-16） ─────
//   新卒媒体の掲載調べ（server/mcmediaads.js）は、社名を知るためにマイナビの会社概要・ワンキャリアの募集コースのページを毎晩・毎週開いている。
//   そのページに載っている採用人数（と、マイナビなら従業員数）をここに残し、夜の調べはページを読みに行かずにこれを使う。
//   マイナビは robots.txt の Crawl-delay 120秒を、掲載調べ・インテント・従業員数の調べが1つの予約表で分け合っている（夜の10時間で約300ページ）。
//   同じページを二度読まないことで、決まりを破らずに読める社数を増やす。corp＝マイナビの企業番号（URL の年が違っても同じ会社）
export const PAGE_DAYS = 60;
let _pe = false;
export async function ensurePage() {
  if (_pe) return;
  await dbPool().query(`CREATE TABLE IF NOT EXISTS mc_hires_page (url TEXT PRIMARY KEY, corp TEXT, n INT, few BOOLEAN, year TEXT, kind TEXT, text TEXT,
    emp INT, src TEXT, at TIMESTAMPTZ DEFAULT now())`);
  await dbPool().query(`CREATE INDEX IF NOT EXISTS mc_hires_page_corp ON mc_hires_page (corp)`);
  //   マイナビの問合せ先のメール（夜の調べが使う前に、リードの会社のメールと見比べる。まだ小さい新しい表なので列を足してよい）
  await dbPool().query(`ALTER TABLE mc_hires_page ADD COLUMN IF NOT EXISTS mails TEXT`);
  _pe = true;
}
//   r = { n, few, year, kind, text, emp }。数も若干名も従業員数も無ければ残さない
export async function stashPage(url, r, { corp = "", src = "" } = {}) {
  if (!url || !r || (r.n == null && !r.few && !(r.emp > 0))) return false;
  if (!dbPool()) return false;
  await ensurePage();
  await dbPool().query(`INSERT INTO mc_hires_page (url, corp, n, few, year, kind, text, emp, src, mails, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
    ON CONFLICT (url) DO UPDATE SET corp=$2, n=$3, few=$4, year=$5, kind=$6, text=$7, emp=$8, src=$9, mails=$10, at=now()`,
  [String(url).slice(0, 400), corp || null, r.n ?? null, !!r.few, r.year || null, r.kind || null, String(r.text || "").slice(0, 80), r.emp > 0 ? r.emp : null, String(src || "").slice(0, 80),
    (Array.isArray(r.mails) && r.mails.length) ? r.mails.slice(0, 5).join(",").slice(0, 300) : null]);
  return true;
}
export async function pageFor(url) {
  if (!dbPool()) return null;
  await ensurePage();
  return (await dbPool().query(`SELECT * FROM mc_hires_page WHERE url = $1 AND at > now() - interval '${PAGE_DAYS} days'`, [String(url)])).rows[0] || null;
}
// 掲載調べがページを読んだときに呼ぶ（失敗しても掲載調べは止めない）。html → 採用人数を読んで控える
export async function stashFromHtml(url, html, { corp = "", src = "", facts = null } = {}) {
  try {
    const text = htmlToText(String(html || "").slice(0, 800000));
    let r = hiresFromPage(text, { newgrad: true });
    if (facts) {   // マイナビの会社概要：mcsize.js の mynaviFacts（募集人数 → 過去3年間の新卒採用者数・従業員数）
      const f = facts(text);
      const y = (String(url).match(/job\.mynavi\.jp\/(\d\d)\//) || [])[1];
      if (f.planned) r = { n: f.planned.n, few: false, year: y ? `20${y}年卒` : "", kind: "新卒・募集人数", text: f.planned.text };
      else if (f.hired && f.hired.n > 0) r = { n: f.hired.n, few: false, year: `${f.hired.year}年`, kind: "新卒・採用実績", text: `過去3年間の新卒採用者数 ${f.hired.year}年 ${f.hired.n}名` };
      else if (!r) r = { n: null, few: false };
      //   問合せ先のメールも残す（mcsize.js の readMynavi と同じ取り方。同じ名前の別の会社の数を使わないため）
      const mails = mailsIn((text.match(/(?:問合せ先|問い合わせ先|問合わせ先|連絡先)[\s\S]{0,600}/g) || []).join(" "));
      r = { ...r, emp: f.emp || null, mails };
    }
    return await stashPage(url, r || {}, { corp, src });
  } catch { return false; }
}

// インテント（server/mcintent.js）がマイナビの企業ページから読んで mc_intent_media.state に残した採用人数（2026-12-16）
//   faces＝卒年ごとの募集人数（{"27卒": {募集人数: {下限, 上限, 表記}}}）・hired＝採用実績系列（[{年, 人数}]）。
//   新しい卒年の募集人数（下の数）→ 新しい年の採用実績（0名は使わない）の順。若干名は募集人数が空で入っているので使わない
export function hiresFromIntent({ faces = null, faces2 = null, hired = null } = {}) {
  const all = { ...(faces2 && typeof faces2 === "object" ? faces2 : {}), ...(faces && typeof faces === "object" ? faces : {}) };
  //   本番のインテントの卒年面の鍵は「27」の形（mcintent_media.js gradKeyOf）。「27卒」の形も受ける（2026-12-18 出す前の確かめで、「27卒」だけを見ていて募集人数を1件も拾えないと分かった）
  const keys = Object.keys(all).filter((k) => /^\d\d(卒)?$/.test(k)).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
  for (const k of keys) {
    const m = all[k] && all[k].募集人数;
    const n = m && Number(m.下限);
    if (n > 0 && n < 5000) return { n, year: `20${k.slice(0, 2)}年卒`, kind: "新卒・募集人数", text: String(m.表記 || `${n}名`).slice(0, 40) };
  }
  const hs = (Array.isArray(hired) ? hired : []).filter((h) => Number(h.人数) > 0 && Number(h.人数) < 5000).sort((a, b) => Number(b.年) - Number(a.年));
  if (hs.length) return { n: Number(hs[0].人数), year: `${hs[0].年}年`, kind: "新卒・採用実績", text: `${hs[0].年}年 新卒採用 ${hs[0].人数}名` };
  return null;
}
