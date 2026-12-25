// mcsize.js — かけるリストの会社の「従業員数」と「採用人数（採用目標）」を、出どころ付きで調べて埋める（2026-12-08 福井さん
//   「従業員数は全件埋められるはずなので、調査で100%埋まっている状態にして。採用目標もマイナビなどから調査」）
//
// なぜ作ったか：
//   割り振りの ICP 条件（採用目標6名以上・従業員100名以上）を入れるのに、かけるリストの会社の約半分は従業員数が分からなかった。
//   ICP（mcicp.js の queueOut・mccuts.js の配った会社の確かめ）が読む従業員数は「元の行の列」と「企業調査（research.employees）」だけで、
//   マイナビの企業ページや Web 調べで分かった人数も届いていなかった。
//   ここでは、会社ごとに次の順で当たり、見つかった値を「値・出どころの URL・調べた日」と一緒に mc_size に残し、
//   ICP が読む場所（mc_call_leads.research の employees・headcount。空のときだけ）にも写す。
//     ① いま DB にある値（マイナビの企業ページの会社データ・足りない情報の Web 調べ・マイナビの募集人数）… 通信なし
//     ② gBizINFO（国の法人情報・無料）の従業員数
//     ③ 「会社名 従業員数」の Web 検索。社名が題に入った結果だけを使い、抜粋の「従業員数○名」を読む（公式サイト・マイナビ・求人サイトの会社情報を先に）
//     ④ 公式サイトの会社概要ページ・抜粋で取れなかった結果のページを読む
//     ⑤ マイナビ（新卒）の企業ページ：従業員・募集人数・過去3年間の新卒採用者数
//     ⑥ 「会社名 採用予定人数」の Web 検索（リクナビ・キャリタスなどの抜粋）
//   どれでも見つからなかった会社は、当たった道を tried に残し、30日後に調べ直す（推測で埋めない）。
//   2026-12-15 オーナー「Brave の有料検索の代わりに、無料のスクレイピングをコードで」：採用人数が要る会社は、検索の前に
//   server/mchires.js の検索なしの道（新卒媒体の企業ページ（マイナビ以外）→ 公式サイト・メールのドメインのサイトの採用ページ）を当てる。
//
// お金：かからない。AI・有料の API（Brave など）は使わない。検索は鍵のいらない検索（mcresearch.js の freeWebSearch・1回ずつ間をあける）。
// 重さ：夜の窓（21:00〜翌7:00）だけ動く。同時2社・1晩の上限 MCCALL_SIZE_DAILY（既定3000社）。DB は1社ごとに主キーで読み書きするだけ。
//   環境変数 MCCALL_SIZE=0 で止める。
import { dbPool } from "./db.js";
import { inNight, nightSince, nightUntil, nightDeny, regNightJob, onNightTick } from "./mcnight.js";
import { searchOn, freeSearchStats, gbizFor, pickOfficial } from "./mcresearch.js";
import { politeGet } from "./mcintent_fetch.js";
import { readHiresFree, saveFree, ensureFree, hiresFreeStats, FREE_DAYS, ensurePage, hiresFromIntent, PAGE_DAYS } from "./mchires.js";   // 採用人数を検索なしで読む道（新卒媒体のページ・公式サイトの採用ページ）
import { ckeyOf } from "./mcseg.js";
import { mailsIn, mnJudge, leadDomains, saveMnMail } from "./mcmnid.js";   // マイナビの社名＋問合せ先のメールで同じ名前の別の会社を見分ける（2026-12-15）
import { rowOfLead, lazySql } from "./mcrowlink.js";   // リードと行の結び方の入口（前は SQL に直書き）
import { empNum, empParse, empNormSql, empBandSql, EMP_MAX } from "./mcmodel_band.js";   // 従業員数の数の読み方（切り口と同じ決まり）

const P = () => dbPool();
const killed = () => process.env.MCCALL_SIZE === "0";
const CONC = Math.max(1, Math.min(4, parseInt(process.env.MCCALL_SIZE_CONC || "2", 10) || 2));
const DAILY = Math.max(0, parseInt(process.env.MCCALL_SIZE_DAILY || "3000", 10) || 0);
const MAX_MS = 75e3;   // 1社にかける時間の上限（検索の間あけ待ちも入る）
// 調べ方の版。上げると、前の版で「見つからない」だった会社をもう一度選ぶ（2：Yahoo に断られた日に Bing だけで決めていたのをやめた）
export const SIZE_V = 2;

// ───── 文字の扱い（DB を使わない。dev/mcsize_test.mjs で試す） ─────
const nk = (s) => String(s ?? "").normalize("NFKC");
// 会社名をそろえる（題・本文に同じ会社の名前が入っているかを見るため）。法人の種類・記号・空白を外す
export const nameKey = (s) => nk(s).toLowerCase().replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人(社団|財団)?|学校法人|協同組合|\(株\)|\(有\)|\(同\)|㈱|㈲|[\s・.,、。'"「」()（）\-ー‐&＆]/g, "");
// 長いページは、ラベルの近く（後ろ200字）だけを切り出してから読む（800KB のページ全体を NFKC にかけるとサーバーを長く止めるため）
//   ラベルは漢字なので NFKC の前でも見つかる。数字の「３」だけは全角のことがあるので両方で探す
function near(text, re, after = 200, max = 8) {
  const s = String(text ?? "");
  if (s.length < 4000) return s;
  const out = []; const g = new RegExp(re.source, "g"); let m;
  while ((m = g.exec(s)) && out.length < max) { out.push(s.slice(m.index, m.index + after)); g.lastIndex = m.index + 1; }
  return out.join(" | ");
}
const toInt = (s) => { const n = parseInt(nk(s).replace(/[,，\s]/g, ""), 10); return Number.isFinite(n) ? n : null; };
// 抜粋・本文から従業員数を読む（ラベルのすぐ後の数だけ。「職員募集 3名」のような募集の数を拾わないよう、ラベルは人数を表すものに限る）
export function empFromText(text) {
  const t = nk(near(text, /従業員|社員数|職員数|従業者数/)).replace(/\s+/g, " ");
  const m = t.match(/(?:従業員数|従業員|社員数|職員数|従業者数|正社員数)\s*(?:\(単体\)|\(連結\)|\(グループ\))?\s*[:：,、]?\s*(?:約|単体|連結)?\s*([0-9][0-9,]{0,8})\s*(?:名|人)/);
  if (!m) return null;
  const n = toInt(m[1]);
  return n && n > 0 && n < 2000000 ? n : null;
}
// 採用の予定人数（「採用予定人数 10名」「募集人数：5～10名」「採用予定数 若干名」）。範囲は下の数（多めに見て ICP に入れないため）。若干名は数にしない
export function plannedFromText(text) {
  const t = nk(near(text, /採用予定|募集人数|採用人数/)).replace(/\s+/g, " ");
  const m = t.match(/(採用予定人数|採用予定数|募集人数|採用人数)\s*[:：,、]?\s*(?:約)?\s*([0-9]{1,4})\s*(?:[～〜~\-]\s*([0-9]{1,4}))?\s*名/);
  if (!m) return null;
  const n = toInt(m[2]);
  return n && n > 0 && n < 5000 ? { n, text: m[0].slice(0, 40) } : null;
}
// マイナビの会社概要の「過去3年間の新卒採用者数（男女別） 2026年 13 名 9 名 22 名 …」→ いちばん新しい年の合計
export function hiredFromMynavi(text) {
  const t = nk(near(text, /過去[3３]年間の新卒採用者数/, 300, 2)).replace(/\s+/g, " ");
  const m = t.match(/過去3年間の新卒採用者数\s*\(男女別\)\s*(20\d\d)\s*年\s*([0-9-]+)\s*名\s*([0-9-]+)\s*名\s*([0-9-]+)\s*名/);
  if (m) { const n = toInt(m[4]); if (n != null && n >= 0) return { n, year: m[1] }; }
  const m2 = t.match(/過去3年間の新卒採用者数[^0-9]{0,30}(20\d\d)\s*年\s*(?:採用者\s*)?([0-9]{1,4})\s*名/);
  if (m2) { const n = toInt(m2[2]); if (n != null) return { n, year: m2[1] }; }
  return null;
}
// 検索結果の並べ方：公式サイト → マイナビ → 新卒・転職サイトの会社情報 → 会社データベース → そのほか
const RANKS = [
  [/job\.mynavi\.jp/, "マイナビ（新卒）"], [/job\.rikunabi\.com/, "リクナビ（新卒）"], [/career-tasu\.jp/, "キャリタス就活"], [/tenshoku\.mynavi\.jp/, "マイナビ転職"],
  [/doda\.jp/, "doda"], [/next\.rikunabi\.com/, "リクナビNEXT"], [/en-japan\.com/, "エン転職"], [/kyujinbox\.com/, "求人ボックス"], [/en-gage\.net/, "engage"],
  [/baseconnect\.in/, "Baseconnect"], [/salesnow\.jp/, "SalesNow"], [/musubu\.in/, "Musubu"], [/alarmbox\.jp/, "アラームボックス"], [/houjin\.jp|houjin-bangou/, "法人番号の情報サイト"],
  [/syukatsu-kaigi\.jp/, "就活会議"], [/onecareer\.jp/, "ONE CAREER"], [/openwork\.jp|vorkers\.com/, "OpenWork"], [/jobtalk\.jp|kaisha-hyouban/, "口コミサイト"],
  [/shachomeikan\.jp/, "社長名鑑"], [/metoree\.com/, "Metoree"], [/ullet\.com/, "ullet"], [/buffett-code\.com/, "バフェット・コード"], [/kabutan\.jp|minkabu\.jp|nikkei\.com/, "株価・企業情報サイト"],
];
const SKIP = /(wikipedia\.org\/wiki\/.*一覧|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|tiktok\.com|indeed\.com|google\.|bing\.com|yahoo\.co\.jp\/search)/i;
//   知っている求人サイト・会社データベースの名前を先に見る（検索から当てた「公式サイト」が、就活サイトのページのこともあるため）
export function srcLabel(url, officialHost = "") {
  let host = ""; try { host = new URL(url).host; } catch {}
  for (const [re, label] of RANKS) if (re.test(url)) return label;
  if (officialHost && host && host.replace(/^www\./, "") === officialHost.replace(/^www\./, "")) return "公式サイト";
  return host || "Web";
}
function rankOf(url, officialHost) {
  const l = srcLabel(url, officialHost);
  if (l === "公式サイト") return 0;
  const i = RANKS.findIndex(([, label]) => label === l);
  return i >= 0 ? 1 + i : 50;
}
// 検索結果から同じ会社のものだけ（題に社名が入っている）を、出どころの順に並べる
export function sameCompany(results, name, officialHost = "") {
  const k = nameKey(name);
  if (k.length < 2) return [];
  return (results || []).filter((r) => r && r.url && !SKIP.test(r.url) && nameKey(r.title).includes(k))
    .sort((a, b) => rankOf(a.url, officialHost) - rankOf(b.url, officialHost));
}

// ───── 通信 ─────
//   ページは kinbot の決まりどおり robots.txt を守って読む（mcintent_fetch.js の politeGet：断られたページは読まない・Crawl-delay を守る・社内の住所へは行かない）。
//   slow＝マイナビのように Crawl-delay が長い（120秒）サイトも待って読む。ふだんは30秒を超えるサイトは飛ばす
async function getText(url, { slow = false } = {}) {
  try {
    const r = await politeGet(url, slow ? { maxCrawlDelayMs: 130e3 } : {}).catch(() => null);
    if (!r || !r.html) return { text: "", html: "", url: (r && r.finalUrl) || url, error: (r && r.error) || "read-failed" };
    const html = String(r.html).slice(0, 800000);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#40;|&lpar;/g, "(").replace(/&#41;|&rpar;/g, ")").replace(/\s+/g, " ").trim();
    return { text, html, url: r.finalUrl || url };
  } catch { return { text: "", html: "", url, error: "read-failed" }; }
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
const abs = (u) => (u && !/^https?:\/\//i.test(u) ? `https://${u}` : u);
// 公式サイトの会社概要を読む（トップ・よくある場所・トップからの「会社概要」リンク。6ページまで）。読めたページの URL も返す
async function empFromSite(site, name) {
  const base = abs(String(site || "").trim()).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return null;
  const top = await getText(base + "/");
  const links = [];
  if (top.html) {
    const re = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
    while ((m = re.exec(top.html)) && links.length < 6) {
      if (!/(会社概要|会社案内|企業情報|会社情報|企業概要|about|company|corporate|profile|outline|gaiyou|gaiyo)/i.test(m[1] + m[2].replace(/<[^>]+>/g, ""))) continue;
      try { const u = new URL(m[1], base + "/").href; if (hostOf(u) === hostOf(base + "/") && !links.includes(u)) links.push(u); } catch {}
    }
  }
  const pages = [top, ...[...new Set([...links, `${base}/company/`, `${base}/about/`, `${base}/company/outline/`, `${base}/corporate/`])].slice(0, 5)];
  //   トップページの数は使わない（「従業員 5名が表彰」のようなお知らせの数を拾い、844名の会社を5名とした。2026-12-08 の試し）。
  //   会社概要らしいページの「従業員数 ○名」だけを読む
  for (let i = 1; i < pages.length; i++) {
    const pg = await getText(pages[i]);
    if (!pg.text || pg.url.replace(/\/+$/, "") === base) continue;
    const n = empFromText(pg.text);
    if (n) return { n, url: pg.url, src: "公式サイト（会社概要）" };
  }
  return null;
}
// マイナビの企業ページ（会社概要）。corpId が分かれば 27卒・28卒のページを順に読む
const MYNAVI_RE = /job\.mynavi\.jp\/(\d\d)\/pc\/(?:search\/corp(\d+)|corpinfo\/[^?]*\?corpId=(\d+))/;
export function mynaviCorp(url) { const m = String(url || "").match(MYNAVI_RE); return m ? { year: m[1], id: m[2] || m[3] } : null; }
// マイナビの会社概要の本文 → 従業員・募集人数・過去3年間の新卒採用者数（ページを読むほかの処理＝新卒媒体の掲載調べ mcmediaads.js も使う）
export function mynaviFacts(text) {
  const emp = (() => { const m = nk(near(text, /従業員/)).match(/従業員\s*([0-9][0-9,]{0,8})\s*名/); return m ? toInt(m[1]) : null; })() || empFromText(text);
  return { emp, planned: plannedFromText(text), hired: hiredFromMynavi(text) };
}
//   マイナビは robots.txt で Crawl-delay 120秒なので、1ページ読むのに最大2分待つ（夜の別の列 mynaviLane で1社ずつ読む）
//   domains＝そのリードの会社のメール・Web のドメインを返す関数（ページにメールがあったときだけ呼ぶ）。
//   メールのドメインが違えば同じ名前の別の会社なので読まない（{ other } を返す。2026-12-15 福井さん・server/mcmnid.js）
export async function readMynavi(corpId, name, { domains = null } = {}) {
  const k = nameKey(name);
  for (const y of ["27", "28"]) {
    const url = `https://job.mynavi.jp/${y}/pc/search/corp${corpId}/outline.html`;
    const pg = await getText(url, { slow: true });
    if (!pg.text || !nameKey(pg.text.slice(0, 6000)).includes(k)) continue;
    const mails = mailsIn((pg.text.match(/(?:問合せ先|問い合わせ先|問合わせ先|連絡先)[\s\S]{0,600}/g) || []).join(" "));
    if (mails.length && domains) {
      const j = mnJudge({ mails }, { name, domains: await domains().catch(() => []) });
      if (j.v === "other") return { other: j.why, url, mails, judge: j };
    }
    return { url, year: y, ...mynaviFacts(pg.text) };
  }
  return null;
}

// ───── 1社を調べる（DB は使わない） ─────
//   t = { company, site, have: { emp:{n,src,url}|null, hires:{...}|null }, mynaviUrl, corporateNumber }
//   返り値 { emp:{n,text,src,url}|null, hires:{n,text,year,kind,src,url}|null, tried:[...] }
//   trace を渡すと、検索ごとの件数と同じ会社の件数を入れる（本番で当たりが悪いときに、どこで落ちたかを見るため）
//   検索：Yahoo を先に使い、同じ会社の結果が2件に届かなければ Bing でも探して合わせる。
//     共通の freeWebSearch は一度失敗した検索先を15分休ませるので、その間は Bing だけになり当たりが大きく落ちた（手元の試しで 20/20 → 3/5）。
//     ここでは休ませず、毎回 Yahoo から試す（間あけは共通の1.2秒）
//     検索先に止められた（両方とも答えが無い）ときは null を返す。呼んだ側は「見つからない」と保存せず、休んでから調べ直す
//     （止められた日に「見つからない」と保存すると、30日間その会社を調べなくなるため）
//     間あけ：共通の1.2秒に加えて、この調べの検索は SEARCH_GAP_MS（既定3秒）あける（手元で続けて当てたら、数十社で両方に止められた）
const SEARCH_GAP_MS = Math.max(0, parseInt(process.env.MCCALL_SIZE_SEARCH_GAP_MS || "3000", 10) || 0);
let _sNext = 0;
async function gap() { const w = Math.max(0, _sNext - Date.now()); _sNext = Math.max(Date.now(), _sNext) + SEARCH_GAP_MS; if (w) await new Promise((r) => setTimeout(r, w)); }
//     Yahoo に断られた（429 など）ときは、Bing だけでは決めない：Bing は日本語の社名を「株式会社」だけで探すことがあり、
//     その結果で「見つからない」と保存すると誤りになるため（2026-12-08 の試しで、5社とも Wikipedia の「株式会社」の記事が返った）
//     断られたら15分は Yahoo に当てない（429＝「多すぎるので待って」の合図を守る）。その間も gBizINFO の道は進める
let _restUntil = 0;
//   gBizINFO（国の API）にも続けて当てすぎないよう、1社ごとに0.5秒あける（検索が休みのあいだは gBizINFO だけで次々に進むため）
let _gNext = 0;
async function gbizGap() { const w = Math.max(0, _gNext - Date.now()); _gNext = Math.max(Date.now(), _gNext) + 500; if (w) await new Promise((r) => setTimeout(r, w)); }
export const searchResting = () => Date.now() < _restUntil;
async function bothSearch(q, n, name) {
  if (searchResting()) return null;
  await gap();
  const y = await searchOn("yahoo", q, n);
  if (y == null) { _restUntil = Date.now() + 15 * 60e3; return null; }
  if (sameCompany(y, name).length >= 2) return y.map((x) => ({ ...x, by: "yahoo" }));
  const b = await searchOn("bing", q, n);
  return [...(y || []).map((x) => ({ ...x, by: "yahoo" })), ...(b || []).map((x) => ({ ...x, by: "bing" }))];
}
// 抜粋の候補から従業員数を選ぶ：知っている出どころ（マイナビ・求人サイト・会社DB・公式サイト）を先に。
//   知らないサイトだけのときは、2つ以上が近い数（2割以内）で合っているときだけ使う（商工会議所の支店のページなど、別の数を拾うのを避ける）
export function pickEmp(hits, sureHost = "") {
  const c = [];
  for (const h of hits) { const n = empFromText(`${h.title} ${h.desc}`); if (n) c.push({ n, h, known: rankOf(h.url, sureHost) < 50 }); }
  const k = c.find((x) => x.known);
  if (k) return { n: k.n, src: `${srcLabel(k.h.url, sureHost)}（検索結果の抜粋）`, url: k.h.url };
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) {
    if (hostOf(c[i].h.url) !== hostOf(c[j].h.url) && Math.abs(c[i].n - c[j].n) <= 0.2 * Math.max(c[i].n, c[j].n))
      return { n: c[i].n, src: `${srcLabel(c[i].h.url, sureHost)}（検索結果の抜粋・${hostOf(c[j].h.url)} と一致）`, url: c[i].h.url };
  }
  return null;
}
//   mynaviNow：マイナビの企業ページをこの場で読む（2分待つことがある）。夜の処理では false にして、見つけたマイナビの番号だけを返し、別の列（mynaviLane）で読む
//   noSearch：検索を使わない（検索が休みのあいだ・昼の負荷の小さい調べ）。検索が要る分は「あとで検索で調べる」（wait）として返す
export async function researchSize(t, { search: search0 = null, gbiz = gbizFor, read = readMynavi, site = empFromSite, free = readHiresFree, trace = null, mynaviNow = true, noSearch = false } = {}) {
  const name = nk(t.company).trim();
  const tried = [];
  let blocked = 0, asked = 0, skipped = 0;
  const search = async (q, n) => {
    //   検索を使わない調べでは聞かずに「あとで」にする（止められたのと同じ扱い。見つからないとは決めない）
    if (noSearch) { skipped++; return []; }
    asked++;
    const r = search0 ? await search0(q, n) : await bothSearch(q, n, name);
    if (r == null) blocked++;
    if (trace) trace.push({ q, n: (r || []).length, same: sameCompany(r, name).length, by: r == null ? "止められた" : [...new Set(r.map((x) => x.by).filter(Boolean))].join("+"), top: (r || []).slice(0, 3).map((x) => `${hostOf(x.url)} ${String(x.title).slice(0, 30)}`) });
    return r || [];
  };
  let emp = t.have && t.have.emp ? t.have.emp : null;
  let hires = t.have && t.have.hires ? t.have.hires : null;
  const needEmp = !emp, needHires = !hires;
  //   sureHost＝元のデータ・gBizINFO で分かった公式サイト（出どころに「公式サイト」と書くのはこれだけ）。officialHost＝検索から当てたものも入る（並べ方と会社概要の読みに使う）
  let officialHost = hostOf(abs(t.site || "")), sureHost = officialHost;
  let mynavi = mynaviCorp(t.mynaviUrl);
  // ② gBizINFO（採用人数だけが要る会社でも、公式サイトが分からなければ gBizINFO のサイトの URL を使う。2026-12-15）
  let freeOut = null;
  const wantFree = needHires && free && !t.freeDone;
  if ((!emp || (wantFree && !officialHost && !t.mailDomain && !(t.media || []).length)) && gbiz) {
    tried.push("gBizINFO");
    await gbizGap();
    const g = await gbiz(name).catch(() => null);
    const n = g && toInt(g.employee_number || String(g.employees || "").replace(/名$/, ""));
    if (n && !emp) emp = { n, src: "gBizINFO（国の法人情報）", url: g.corporate_number ? `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${g.corporate_number}` : "https://info.gbiz.go.jp/" };
    if (!officialHost && g && g.company_url) sureHost = officialHost = hostOf(abs(g.company_url));
  }
  // ②' 公式サイトが分かっていれば、検索より先に会社概要を読む（2026-12-14 福井さん：検索は1晩に数百回しか使えないので、検索の要らない道を先に当てる）
  let siteDone = false;
  if (!emp && sureHost) {
    tried.push("公式サイト"); siteDone = true;
    const r = await site(t.site || `https://${sureHost}`, name).catch(() => null);
    if (r) emp = r;
  }
  // ②'' 採用人数：検索なしの道（server/mchires.js）。マイナビの企業ページが分かっていても先に読む（マイナビの列は2分に1社で待ちが長いため）
  //   見つからなかった会社は mc_hires_free に残し、FREE_DAYS 日は読み直さない（freeDone）
  if (wantFree && !hires) {
    freeOut = await free({ company: name, key: nameKey(name), site: t.site || (sureHost ? `https://${sureHost}` : ""), mailDomain: t.mailDomain || "", media: t.media || [] }).catch(() => null);
    if (freeOut) {
      tried.push(...freeOut.tried);
      if (freeOut.hires) hires = freeOut.hires;
    }
  }
  // ③ 「会社名 従業員数」の検索。抜粋から読む
  let hits = [];
  //   マイナビの企業ページを探すためだけの検索は、採用人数が要るときだけ（2026-12-14：検索の回数を減らす）
  if (!emp || (!mynavi && !hires)) {
    tried.push("Web検索（従業員数）");
    const res = await search(`${name} 従業員数`, 10).catch(() => []);
    if (!officialHost) { const off = pickOfficial(res, name); if (off) officialHost = hostOf(off.url); }
    hits = sameCompany(res, name, officialHost);
    if (!mynavi) for (const h of hits) { const c = mynaviCorp(h.url); if (c) { mynavi = c; break; } }
    if (!emp) emp = pickEmp(hits, sureHost);
  }
  // ④ マイナビ（新卒）の企業ページ（表の形で「従業員 ○名」と書いてあり、いちばん確か。公式サイトを読むより先に見る）
  if ((!emp || !hires) && !mynavi) {
    tried.push("Web検索（マイナビ）");
    const res = await search(`${name} マイナビ 新卒`, 10).catch(() => []);
    for (const h of sameCompany(res, name, officialHost)) { const c = mynaviCorp(h.url); if (c) { mynavi = c; break; } }
  }
  if ((!emp || !hires) && mynavi && mynaviNow) {
    tried.push("マイナビの企業ページ");
    const m = await read(mynavi.id, name).catch(() => null);
    if (m) {
      if (!emp && m.emp) emp = { n: m.emp, src: `マイナビ20${m.year}（会社概要）`, url: m.url };
      if (!hires && m.planned) hires = { n: m.planned.n, year: `20${m.year}年卒`, kind: "新卒・募集人数", src: `マイナビ20${m.year}`, url: m.url };
      //   採用実績が0名の年は採用目標の手がかりにならないので使わない（次の検索で予定人数を探す）
      if (!hires && m.hired && m.hired.n > 0) hires = { n: m.hired.n, year: `${m.hired.year}年`, kind: "新卒・採用実績", src: `マイナビ20${m.year}（過去3年間の新卒採用者数）`, url: m.url };
    }
  }
  // ⑤ 公式サイトの会社概要 → 抜粋で取れなかった結果のページ（同じ会社の名前がページにあるものだけ）
  if (!emp && !siteDone && (t.site || officialHost)) {
    tried.push("公式サイト");
    const r = await site(t.site || `https://${officialHost}`, name).catch(() => null);
    //   検索から当てたサイトは本当に公式か分からないので、出どころはサイトの名前（ホスト）で書く
    if (r) emp = sureHost ? r : { ...r, src: `${hostOf(r.url)}（会社概要）` };
  }
  if (!emp) {
    const k = nameKey(name);
    for (const h of hits.filter((x) => !mynaviCorp(x.url)).slice(0, 3)) {
      const pg = await getText(h.url);
      if (!pg.text || !nameKey(pg.text.slice(0, 8000)).includes(k)) continue;
      const n = empFromText(pg.text);
      if (n) { emp = { n, src: srcLabel(h.url, sureHost), url: pg.url }; break; }
    }
    if (hits.length) tried.push("検索結果のページ");
  }
  // ⑥ 「会社名 採用予定人数」の検索（リクナビ・キャリタスなどの抜粋）
  if (!hires) {
    tried.push("Web検索（採用予定人数）");
    const res = await search(`${name} 採用予定人数`, 10).catch(() => []);
    for (const h of sameCompany(res, name, officialHost)) {
      const p = plannedFromText(`${h.title} ${h.desc}`);
      if (p) { const y = (nk(h.url).match(/\/(20\d\d)\//) || nk(h.desc).match(/(20\d\d)年卒/) || [])[1]; hires = { n: p.n, year: y ? `${y}年卒` : "", kind: /転職|tenshoku|doda|next\.rikunabi|en-japan/.test(h.url) ? "中途・募集人数" : "新卒・募集人数", src: `${srcLabel(h.url, sureHost)}（検索結果の抜粋）`, url: h.url }; break; }
    }
  }
  const empOut = emp ? { ...emp, text: emp.text || `${emp.n}名` } : null;
  const hiresOut = hires ? { ...hires, text: hires.text || `${hires.n}名（${[hires.year, hires.kind].filter(Boolean).join(" ")}・${hires.src}）` } : null;
  //   blocked＝聞いた検索がすべて止められた（見つからないのではなく、調べられなかった）
  //   partial＝検索の一部が止められた（足りない値は、検索が使えるときにもう一度調べる）
  //   wait＝検索を使えなかった（止められた・使わなかった）ために、まだ分からない値が残っている（「見つからない」とは決めない）。
  //   マイナビの企業ページが分かっていて別の列で読むときは、足りない値はそちらで埋まるかを先に見るので待たない
  const missing = (needEmp && !empOut) || (needHires && !hiresOut);
  const wait = (blocked + skipped) > 0 && missing && !(mynavi && !mynaviNow);
  if (blocked || wait) tried.push("検索に止められた（あとで調べ直す）");
  return { emp: needEmp ? empOut : null, hires: needHires ? hiresOut : null, tried, mynaviId: mynavi ? mynavi.id : "", wait, searched: asked - blocked, free: freeOut,
    blocked: asked > 0 && blocked === asked && !empOut && !hiresOut, partial: blocked > 0 && missing };
}

// ───── 保存と、ICP が読む場所への写し ─────
let _ensured = false;
export async function ensureSize() {
  if (_ensured) return;
  await P().query(`CREATE TABLE IF NOT EXISTS mc_size (ckey TEXT PRIMARY KEY, company TEXT,
    emp INT, emp_text TEXT, emp_src TEXT, emp_url TEXT, emp_at TIMESTAMPTZ,
    hires INT, hires_text TEXT, hires_year TEXT, hires_kind TEXT, hires_src TEXT, hires_url TEXT, hires_at TIMESTAMPTZ,
    tried JSONB, tries INT DEFAULT 0, v INT, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
  await P().query(`CREATE INDEX IF NOT EXISTS mc_size_next ON mc_size (next_at)`);
  //   mynavi_id＝検索で見つけたマイナビの企業番号（企業ページは別の列で2分に1社ずつ読む）・mynavi_at＝読んだ時刻・pri＝読む順（0＝担当がいる会社）
  await P().query(`ALTER TABLE mc_size ADD COLUMN IF NOT EXISTS mynavi_id TEXT, ADD COLUMN IF NOT EXISTS mynavi_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS pri INT`);
  _ensured = true;
}
// 見つかった値だけ置き換える（前に見つかった値は、今回見つからなかっただけでは消さない）
export async function saveSize(ckey, company, r, { by = "" } = {}) {
  await ensureSize();
  const e = r.emp, h = r.hires, found = !!(e || h);
  //   次に調べ直す時刻：検索に止められて調べ切れていない → 6時間後／見つかった → 90日後／どの道でも見つからない → 30日後
  //   retryAt＝検索の休みが明ける時刻（2026-12-14：止められた会社は6時間待たず、休みが明けたらその夜のうちに調べ直す）
  const next = r.retryAt ? new Date(r.retryAt) : new Date(Date.now() + (r.blocked || r.partial || r.wait ? 0.25 : found ? 90 : 30) * 86400e3);
  //   検索を使えずに途中までの回は、前に当たった道（tried）を消さずに足す（何を調べ済みかが分からなくならないように）
  const keepTried = !!(r.blocked || r.partial || r.wait);
  await P().query(`INSERT INTO mc_size (ckey, company, emp, emp_text, emp_src, emp_url, emp_at, hires, hires_text, hires_year, hires_kind, hires_src, hires_url, hires_at, tried, tries, v, at, next_at)
    VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $3::int IS NOT NULL THEN now() END,$7,$8,$9,$10,$11,$12,CASE WHEN $7::int IS NOT NULL THEN now() END,$13,1,$14,now(),$15)
    ON CONFLICT (ckey) DO UPDATE SET company=$2,
      emp=COALESCE($3, mc_size.emp), emp_text=COALESCE($4, mc_size.emp_text), emp_src=COALESCE($5, mc_size.emp_src), emp_url=COALESCE($6, mc_size.emp_url),
      emp_at=CASE WHEN $3::int IS NOT NULL THEN now() ELSE mc_size.emp_at END,
      hires=COALESCE($7, mc_size.hires), hires_text=COALESCE($8, mc_size.hires_text), hires_year=COALESCE($9, mc_size.hires_year), hires_kind=COALESCE($10, mc_size.hires_kind),
      hires_src=COALESCE($11, mc_size.hires_src), hires_url=COALESCE($12, mc_size.hires_url), hires_at=CASE WHEN $7::int IS NOT NULL THEN now() ELSE mc_size.hires_at END,
      tried=CASE WHEN $18::boolean AND jsonb_typeof(mc_size.tried->'tried') = 'array'
        THEN jsonb_set($13::jsonb, '{tried}', (SELECT COALESCE(jsonb_agg(DISTINCT x), '[]'::jsonb) FROM jsonb_array_elements(mc_size.tried->'tried' || ($13::jsonb->'tried')) x))
        ELSE $13::jsonb END,
      tries=COALESCE(mc_size.tries,0)+1, v=$14, at=now(), next_at=$15,
      mynavi_id=COALESCE(NULLIF($16,''), mc_size.mynavi_id), pri=COALESCE($17, mc_size.pri)`,
  [ckey, company, e ? e.n : null, e ? String(e.text || `${e.n}名`).slice(0, 60) : null, e ? String(e.src || "").slice(0, 80) : null, e ? String(e.url || "").slice(0, 400) : null,
    h ? h.n : null, h ? String(h.text || "").slice(0, 120) : null, h ? String(h.year || "").slice(0, 20) : null, h ? String(h.kind || "").slice(0, 30) : null,
    h ? String(h.src || "").slice(0, 80) : null, h ? String(h.url || "").slice(0, 400) : null,
    JSON.stringify({ tried: r.tried || [], by: by || "auto", at: new Date().toISOString() }), SIZE_V, next, String(r.mynaviId || ""), r.pri == null ? null : r.pri, keepTried]);
  //   INSERT のときも mynavi_id・pri を入れる（ON CONFLICT の側だけでは、最初の1回に入らないため）
  if (r.mynaviId || r.pri != null) await P().query(`UPDATE mc_size SET mynavi_id = COALESCE(NULLIF($2,''), mynavi_id), pri = COALESCE($3, pri) WHERE ckey=$1`, [ckey, String(r.mynaviId || ""), r.pri == null ? null : r.pri]);
  await applySize({ ckeys: [ckey] });
}
// マイナビの企業ページを読んだ結果を入れる（分からなかった項目だけ。読んだ時刻は必ず入れて、同じ会社を読み直し続けない）
export async function saveMynavi(ckey, m) {
  await ensureSize();
  const e = m && m.emp ? { n: m.emp, src: `マイナビ20${m.year}（会社概要）`, url: m.url } : null;
  let h = null;
  if (m && m.planned) h = { n: m.planned.n, year: `20${m.year}年卒`, kind: "新卒・募集人数", src: `マイナビ20${m.year}`, url: m.url };
  else if (m && m.hired && m.hired.n > 0) h = { n: m.hired.n, year: `${m.hired.year}年`, kind: "新卒・採用実績", src: `マイナビ20${m.year}（過去3年間の新卒採用者数）`, url: m.url };
  await P().query(`UPDATE mc_size SET mynavi_at = now(),
      emp = COALESCE(emp, $2), emp_text = COALESCE(emp_text, $3), emp_src = CASE WHEN emp IS NULL THEN $4 ELSE emp_src END, emp_url = CASE WHEN emp IS NULL THEN $5 ELSE emp_url END, emp_at = CASE WHEN emp IS NULL AND $2::int IS NOT NULL THEN now() ELSE emp_at END,
      hires = COALESCE(hires, $6), hires_text = COALESCE(hires_text, $7), hires_year = CASE WHEN hires IS NULL THEN $8 ELSE hires_year END, hires_kind = CASE WHEN hires IS NULL THEN $9 ELSE hires_kind END,
      hires_src = CASE WHEN hires IS NULL THEN $10 ELSE hires_src END, hires_url = CASE WHEN hires IS NULL THEN $11 ELSE hires_url END, hires_at = CASE WHEN hires IS NULL AND $6::int IS NOT NULL THEN now() ELSE hires_at END
    WHERE ckey = $1`,
  [ckey, e ? e.n : null, e ? `${e.n}名` : null, e ? e.src : null, e ? e.url : null,
    h ? h.n : null, h ? `${h.n}名（${h.year} ${h.kind}・${h.src}）` : null, h ? h.year : null, h ? h.kind : null, h ? h.src : null, h ? h.url : null]);
  await applySize({ ckeys: [ckey] });
  return { emp: e, hires: h };
}
// 従業員数は、ICP（mcicp.js queueOut・mccuts.js の配った会社の確かめ・db.js のリスト管理の対象外）が読む research.employees に写す。
//   research に値がある会社は触らない（企業調査が自分で見つけた値を上書きしない）。出どころは empBy・empUrl・empAt に残す。
//   企業調査が後から research を書き直したときは、mcplay.js の researchOne がここをもう一度呼ぶ（値が消えないように）。
//   採用人数は research には写さない（research.headcount は「今の募集と確かめた」印があるときだけ読まれるため）。
//   切り口の採用人数の推定（mccall.js の HIRE_EST）が mc_size.hires を直に読む
//   2026-12-14：research の値が人数として読めない（「2020年設立」だけ、など。帯が決まらない）ときも置き換える。前の文は employeesWas に残す
export const empUnreadSql = (x) => `((SELECT ${empBandSql("z.t")} FROM (SELECT ${empNormSql(x)} AS t) z) IS NULL)`;
export async function applySize({ ckeys = null, leadIds = null } = {}) {
  await ensureSize();
  const w = ckeys ? `c.seg->>'ckey' = ANY($1::text[])` : leadIds ? `c.id = ANY($1::int[])` : "TRUE";
  const args = ckeys ? [ckeys] : leadIds ? [leadIds] : [];
  const a = await P().query(`UPDATE mc_call_leads c SET research = COALESCE(c.research, '{}'::jsonb) || jsonb_build_object('employees', s.emp_text, 'empBy', s.emp_src, 'empUrl', s.emp_url, 'empAt', s.emp_at)
      || CASE WHEN COALESCE(c.research->>'employees', '') <> '' THEN jsonb_build_object('employeesWas', c.research->>'employees') ELSE '{}'::jsonb END
    FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND ${w} AND s.emp IS NOT NULL
      AND (COALESCE(c.research->>'employees', '') = '' OR (${empUnreadSql("c.research->>'employees'")} AND COALESCE(c.research->>'employees', '') IS DISTINCT FROM s.emp_text))`, args);
  return { emp: a.rowCount };
}

// ───── 調べる会社を選ぶ ─────
//   かけるリスト（切り口と同じ範囲）で、従業員数か採用人数が分からない会社。担当のいる会社 → 今日かけるリスト → そのほか の順
export const EMP_SRC = lazySql(() => `COALESCE(NULLIF(c.data->>'numberOfEmployees',''), NULLIF(c.data->>'従業員数',''), NULLIF(c.data->>'NumberOfEmployees',''), NULLIF(c.research->>'employees',''),
  CASE WHEN c.src = 'bales' THEN (SELECT COALESCE(NULLIF(b.data->>'numberOfEmployees',''), NULLIF(b.data->>'従業員数','')) FROM mochica_bales_rows b
    WHERE ${rowOfLead("c", "b")} LIMIT 1) END)`);
//   採用人数が分かっているか：聞いた数 → SF → 切り口の推定（HIRE_EST。mc_size 自身も入る）。HIRE_EST は使うときに読む（mccall.js を先に読まないため）
const hiresSrc = (est) => `COALESCE(NULLIF(c.hearing->>'target',''), NULLIF(c.xd->>'hiresSf',''), (${est})::text)`;
//   2026-12-14 福井さん「4項目の充足を100%に」：
//   ・かけるリストに調べる会社が残っていないときは、閉じていないリストの全件（充足率の「全件」と同じ範囲）から選ぶ（all）。
//   ・分かっているかは充足率の切り口と同じ式で見る（同じ会社のほかの行で分かった会社・「採用予定なし」と聞いた会社は調べない）。
//     従業員数は、値があっても人数として読めない（「2020年設立」だけ、など）会社は調べる（2026-12-14）。
//   ・新卒媒体の掲載調べ（server/mcmedia.js）がマイナビの一覧で見つけた会社は、その企業ページの URL を使う（マイナビを検索で探さずに済む）
//   2026-12-14 福井さん「検索に止められる動きを直し、担当がいる会社から集中して」：
//   ・noSearch＝検索を使わずに進められる会社だけ（従業員数が分からない会社＝gBizINFO・公式サイトで読める／マイナビの企業ページが分かる会社）。
//     検索が休みのあいだに、検索の要る会社を「止められた」として使い切らないため。
//   ・skip＝この夜、検索なしではもう当たった会社（同じ会社に gBizINFO を何度も聞かない）。owned＝担当がいる会社だけ（昼の調べ）
export async function pickCompanies(n = 40, { all = false, noSearch = false, skip = [], owned = false } = {}) {
  await ensureSize(); await ensureFree();
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow, fillCuts } = await import("./mccuts.js");
  const { HIRE_EST } = await import("./mccall.js");
  await cutsEnsureFlow();
  const ids = await cutsScope();
  const C = new Map(fillCuts().map((c) => [c.k, c.st]));
  const okSql = (k) => (C.has(k) ? `((${C.get(k)}) IN ('k','n'))` : "false");
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '120s'");
    const r = await cl.query(`SELECT DISTINCT ON (k) * FROM (
        SELECT c.seg->>'ckey' AS k, c.company, c.info->>'web' AS web, c.research->>'site' AS rsite, (${EMP_SRC}) AS emp_now, (${hiresSrc(HIRE_EST)}) AS hires_now,
          ${okSql("emp")} AS emp_ok, ${okSql("hires")} AS hires_ok,
          (SELECT x->>'url' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' THEN c.newgrad->'media' ELSE '[]'::jsonb END) x WHERE x->>'id' = 'job-mynavi' LIMIT 1) AS ng_mynavi,
          (SELECT m.data->>'url' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed') AS mynavi_url,
          (SELECT w.data->>'site' FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey') AS wsite,
          (SELECT w.data->>'employees' FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey') AS wemp,
          (SELECT im.state->'evidence'->'会社データ'->>'従業員数' FROM mc_intent_media im WHERE im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> '') AS memp,
          (SELECT im.url FROM mc_intent_media im WHERE im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> '') AS murl,
          (SELECT jsonb_build_array(im.state->'evidence'->'卒年面', im.state->'faces', im.state->'evidence'->'採用実績系列') FROM mc_intent_media im WHERE im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> '') AS ihires,
          (SELECT m.data->>'plannedHires' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed') AS mplanned,
          ${FREE_COLS},
          CASE WHEN (${WHO}) IS NOT NULL THEN 0 WHEN c.list_id = 7 THEN 1 ELSE ${all ? 3 : 2} END AS pri, c.id
        FROM mc_call_leads c
        WHERE ${(all ? BASE : [...BASE, callableSql()]).join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2
          ${owned ? `AND (${WHO}) IS NOT NULL` : ""}
          AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND s.next_at > now() AND COALESCE(s.v, 0) >= ${SIZE_V})) x
      WHERE (NOT emp_ok OR NOT (hires_now IS NOT NULL OR hires_ok))
        ${noSearch ? `AND (NOT emp_ok OR COALESCE(ng_mynavi, mynavi_url, murl, mplanned) IS NOT NULL
          OR (hires_now IS NULL AND NOT hires_ok AND NOT free_done AND (ng_media IS NOT NULL OR COALESCE(web, rsite, wsite, bsite) IS NOT NULL OR ('.' || mail) !~* '${FREE_MAIL_RE.replace(/'/g, "''")}')))
        AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = x.k AND s.mynavi_id IS NOT NULL AND s.mynavi_at IS NULL)` : ""}
        ${skip.length ? `AND NOT (k = ANY($2::text[]))` : ""}
      ORDER BY k, pri, id`, skip.length ? [ids, skip] : [ids]);
    await cl.query("COMMIT");
    const out = r.rows.sort((a, b) => a.pri - b.pri || a.id - b.id).slice(0, n);
    //   かけるリストに残りが無ければ、全件から選ぶ（かけるリストを先に終わらせる。担当がいる会社だけの昼の調べは広げない）
    return out.length || all || owned ? out : pickCompanies(n, { all: true, noSearch, skip });
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
//   検索なしの採用人数の道（server/mchires.js）に渡すもの：新卒媒体の企業ページ（マイナビ以外）・BALES の会社 URL・メールのドメイン・前に読んだか
//   メールは社名のドメインだけ使う（フリーメール・プロバイダ・自社と SF のドメインは外す。サイトのトップに社名が出るかは mchires.js で確かめる）
const FREE_COLS = `(SELECT jsonb_agg(x->>'url') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' THEN c.newgrad->'media' ELSE '[]'::jsonb END) x
      WHERE x->>'id' NOT IN ('job-mynavi') AND x->>'url' ~ '^https?://[^/]+/.') AS ng_media,
    NULLIF(c.data->>'companyUrl', '') AS bsite,
    lower(substring(translate(COALESCE(NULLIF(c.data->>'email',''), NULLIF(c.data->>'Email',''), NULLIF(c.data->>'メールアドレス',''), ''), '＠', '@') from '@([A-Za-z0-9.-]+[.][A-Za-z]{2,})')) AS mail,
    EXISTS (SELECT 1 FROM mc_hires_free f WHERE f.ckey = c.seg->>'ckey' AND f.at > now() - interval '${FREE_DAYS} days') AS free_done`;
const FREE_MAIL_RE = String.raw`(^|\.)(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|nifty|biglobe|so-net|plala|ocn|docomo|ezweb|softbank|i\.softbank|au|dion|odn|zaq|eonet|excite|infoweb|mopera|jcom|kcn|ttcn|vodafone|wakwak|mbr|neo-career|salesforce|mynavi|rikunabi|example)\.`;   // SQL（~*）と JS で同じ決まりを使う
const FREE_MAIL = new RegExp(FREE_MAIL_RE, "i");
export const mailSite = (d) => (d && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) && !FREE_MAIL.test(`.${d}`) ? d.replace(/^(mail|mx|smtp)\./, "") : "");
// 選んだ行 → researchSize に渡す形（DB にもうある値は「持っている値」として渡し、通信しないで済ませる）
const EMP_SRC_MEDIA = "マイナビの企業ページ（会社データ）", EMP_SRC_WEB = "Web 調べ（公式サイトの会社概要）";
export function targetOf(r) {
  //   n:-1 ＝ 元の行・企業調査などで分かっている（ここでは調べない・保存もしない）
  //   従業員数は帯が決まるか（emp_ok）だけで見る（値があっても「2020年設立」のように人数として読めなければ調べる）
  const have = { emp: r.emp_ok ? { n: -1 } : null, hires: r.hires_now || r.hires_ok ? { n: -1 } : null };
  const pre = {};
  //   数は empNum で読む（前は数字を全部つなげていて、「50名（2024年4月現在）」を 5020244 にしていた。2026-12-14）
  const me = r.memp && empNum(r.memp);
  if (!r.emp_ok && me) pre.emp = { n: me, src: EMP_SRC_MEDIA, url: r.murl || "" };
  const we = r.wemp && empNum(r.wemp);
  if (!r.emp_ok && !pre.emp && we) pre.emp = { n: we, src: EMP_SRC_WEB, url: r.wsite || "" };
  const mp = r.mplanned && plannedFromText(`募集人数 ${r.mplanned}`);
  if (!r.hires_now && mp) pre.hires = { n: mp.n, year: "", kind: "新卒・募集人数", src: "マイナビ（新卒）", url: r.mynavi_url || "" };
  //   インテントがマイナビの企業ページから読んで残した募集人数・採用実績（2026-12-16。ページを読み直さない）
  if (!r.hires_now && !r.hires_ok && !pre.hires && Array.isArray(r.ihires)) {
    const ih = hiresFromIntent({ faces: r.ihires[0], faces2: r.ihires[1], hired: r.ihires[2] });
    if (ih) pre.hires = { ...ih, src: REUSE_INTENT, url: r.murl || "" };
  }
  return { ckey: r.k, company: r.company, pri: r.pri, site: r.web || r.rsite || r.wsite || r.bsite || "", mynaviUrl: r.mynavi_url || r.murl || r.ng_mynavi || "", have: { emp: have.emp || pre.emp || null, hires: have.hires || pre.hires || null }, pre,
    media: Array.isArray(r.ng_media) ? r.ng_media.slice(0, 6) : [], mailDomain: mailSite(r.mail || ""), freeDone: !!r.free_done };
}

// ───── 入っている従業員数の読み直し（2026-12-14 福井さん「誤っていそうな値を数え、直せるものは直す」） ─────
//   ① 数え（読むだけ）：リードの従業員数の文（EMP_SRC）を、前の読み方（文中の最初の数）と今の読み方（empParse）で帯にして比べる。
//      年に見える数（1900〜2099）を前の読み方で使っていた件数・帯が変わった件数・読めなくなった（調べ直しに回る）件数を数える。
//      リードの値そのものは書き換えない（読み方を直したので、切り口・充足率・ICP は次に数えたときから正しくなる）。
//   ② 直す：DB にあった値から写した従業員数（マイナビの会社データ・Web 調べ）は、前は数字を全部つなげていた（「50名（2024年4月現在）」→ 5020244）。
//      元の文を今の読み方で読み直し、違えば mc_size とリードの research（mc_size から写した値だけ）を直す。読めなければ値を外して調べ直しに回す。
//   夜の窓で、サーバーが起きてから1回だけ動く（DB の読みは1回・書くのは違う行だけ）。結果は mc_fill_snap の 'empcheck' に残し、充足率の道具が返す
const OLD_BAND = (t) => `(SELECT CASE WHEN o.t ~ '^～' THEN (CASE WHEN o.n BETWEEN 1 AND 30 THEN '1〜29人' ELSE '分からない' END) WHEN o.n IS NULL OR o.n <= 0 THEN '分からない'
    WHEN o.n < 30 THEN '1〜29人' WHEN o.n < 100 THEN '30〜99人' WHEN o.n < 300 THEN '100〜299人' WHEN o.n < 1000 THEN '300〜999人' ELSE '1000人以上' END
  FROM (SELECT ${t} AS t, NULLIF(substring(${t} from '([0-9]{1,8})'), '')::bigint AS n) o)`;
const OLD_NORM = (x) => `regexp_replace(translate(COALESCE(${x}, ''), '０１２３４５６７８９，〜~', '0123456789,～～'), '[,\\s]', '', 'g')`;
let _repaired = false, _repairRun = null;
export function empRepair() {
  if (_repairRun) return _repairRun;
  _repairRun = (async () => {
    await ensureSize();
    const t0 = Date.now();
    const { cutsScope, BASE, callableSql, cutsEnsureFlow } = await import("./mccuts.js");
    await cutsEnsureFlow();
    const ids = await cutsScope();
    const cl = await P().connect();
    let cnt, pats = [];
    try {
      await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '300s'");
      cnt = (await cl.query(`SELECT call, count(*)::int AS n, count(*) FILTER (WHERE old_y)::int AS old_year, count(*) FILTER (WHERE ob <> nb)::int AS changed,
          count(*) FILTER (WHERE ob <> '分からない' AND nb = '分からない')::int AS to_unknown, count(*) FILTER (WHERE ob <> nb AND nb <> '分からない')::int AS band_fixed,
          count(*) FILTER (WHERE old_y AND nb = '1000人以上')::int AS year_kept
        FROM (SELECT ${callableSql()} AS call, ${OLD_BAND("x.ot")} AS ob, COALESCE(${empBandSql("x.t")}, '分からない') AS nb,
            COALESCE(NULLIF(substring(x.ot from '([0-9]{1,8})'), '')::bigint BETWEEN 1900 AND 2099, false) AS old_y
          FROM mc_call_leads c, LATERAL (SELECT ${OLD_NORM("e.v")} AS ot, ${empNormSql("e.v")} AS t FROM (SELECT (${EMP_SRC}) AS v OFFSET 0) e) x
          WHERE ${BASE.join(" AND ")} AND x.ot <> '') q GROUP BY 1`, [ids])).rows;
      //   読めなくなった書き方の多いもの（数字は N に置き換える）。どんな書き方を読めていないかを見て、読み方を足すため（2026-12-14）
      pats = (await cl.query(`SELECT regexp_replace(left(x.t, 30), '[0-9]+', 'N', 'g') AS p, count(*)::int AS n
          FROM mc_call_leads c, LATERAL (SELECT ${OLD_NORM("e.v")} AS ot, ${empNormSql("e.v")} AS t FROM (SELECT (${EMP_SRC}) AS v OFFSET 0) e) x
          WHERE ${BASE.join(" AND ")} AND x.ot <> '' AND ${OLD_BAND("x.ot")} <> '分からない' AND ${empBandSql("x.t")} IS NULL
          GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, [ids])).rows;
      await cl.query("COMMIT");
    } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
    const sum = (rows) => rows.reduce((a, r) => { for (const k of ["n", "old_year", "changed", "to_unknown", "band_fixed", "year_kept"]) a[k] = (a[k] || 0) + r[k]; return a; }, {});
    const leads = { all: sum(cnt), call: sum(cnt.filter((r) => r.call)), unreadable: pats };
    // ② DB にあった値から写した従業員数の読み直し
    const rows = (await P().query(`SELECT s.ckey, s.emp, s.emp_text, s.emp_src,
        CASE WHEN s.emp_src = $1 THEN (SELECT im.state->'evidence'->'会社データ'->>'従業員数' FROM mc_intent_media im WHERE im.ckey = s.ckey AND COALESCE(im.fp,'') <> '' LIMIT 1)
          ELSE (SELECT w.data->>'employees' FROM mc_cut_web w WHERE w.ckey = s.ckey) END AS raw
      FROM mc_size s WHERE s.emp IS NOT NULL AND s.emp_src IN ($1, $2)`, [EMP_SRC_MEDIA, EMP_SRC_WEB]).catch(() => ({ rows: [] }))).rows;
    const size = { checked: rows.length, fixed: 0, cleared: 0, noSource: 0, leadsFixed: 0, leadsCleared: 0, samples: [] };
    for (const r of rows) {
      if (r.raw == null || String(r.raw).trim() === "") { size.noSource++; continue; }
      const n = empNum(r.raw);
      if (n === r.emp) continue;
      if (size.samples.length < 10) size.samples.push({ ckey: r.ckey, raw: String(r.raw).slice(0, 60), was: r.emp, now: n });
      //   リードの research は、mc_size から写した値（同じ文・同じ出どころ）だけを直す（企業調査が自分で見つけた値は触らない）
      const mine = `seg->>'ckey' = $1 AND research->>'employees' = $2 AND research->>'empBy' = $3`;
      if (n) {
        await P().query(`UPDATE mc_size SET emp = $2, emp_text = $3 WHERE ckey = $1`, [r.ckey, n, `${n}名`]);
        size.leadsFixed += (await P().query(`UPDATE mc_call_leads SET research = research || jsonb_build_object('employees', $4::text) WHERE ${mine}`, [r.ckey, r.emp_text, r.emp_src, `${n}名`])).rowCount;
        size.fixed++;
      } else {
        await P().query(`UPDATE mc_size SET emp = NULL, emp_text = NULL, emp_src = NULL, emp_url = NULL, emp_at = NULL, next_at = now() WHERE ckey = $1`, [r.ckey]);
        size.leadsCleared += (await P().query(`UPDATE mc_call_leads SET research = research - 'employees' - 'empBy' - 'empUrl' - 'empAt' WHERE ${mine}`, [r.ckey, r.emp_text, r.emp_src])).rowCount;
        size.cleared++;
      }
    }
    const v = { at: new Date().toISOString(), ms: Date.now() - t0, leads, size,
      note: "leads＝リードの従業員数の文（元の行の列・企業調査）を、前の読み方（文中の最初の数）と今の読み方で比べた件数（all＝全件・call＝かけるリスト）。old_year＝前の読み方が年に見える数（1900〜2099）を使っていた・changed＝帯が変わった・band_fixed＝別の帯に直った・to_unknown＝読めなくなった（調べ直しに回る）・year_kept＝年に見える数で、今も数だけの値なので 1000人以上のまま（「2020」だけの値。人数かもしれないので変えない）・unreadable＝読めなくなった書き方の多いもの（数字は N）。size＝DB にあった値から写した従業員数（数字がつながっていた）の読み直し：fixed＝数を直した・cleared＝読めないので外して調べ直し・leadsFixed／leadsCleared＝リードに写していた値を直した件数" };
    await P().query(`INSERT INTO mc_fill_snap (scope, data, at) VALUES ('empcheck', $1, now()) ON CONFLICT (scope) DO UPDATE SET data = EXCLUDED.data, at = now()`, [JSON.stringify(v)]).catch(() => {});
    console.log(`[mcsize] 従業員数の読み直し：全件 ${leads.all.n || 0}件のうち帯が変わった ${leads.all.changed || 0}件（年に見える数 ${leads.all.old_year || 0}件）・写した値 ${rows.length}件のうち直した ${size.fixed}件・外した ${size.cleared}件（${Math.round(v.ms / 1000)}秒）`);
    return v;
  })().finally(() => { _repairRun = null; });
  return _repairRun;
}

// ───── ほかの処理が読んだページの使い回し（2026-12-16 オーナー「お金を使わず採用人数を100%に」） ─────
//   マイナビは robots.txt の Crawl-delay 120秒を4つの処理（新卒媒体の掲載調べ・インテント・この調べ・マイナビの調べ）が1つの予約表で分け合い、
//   夜の10時間で約300ページしか読めない。そのうえ掲載調べが社名を知るために1晩に最大360社の会社概要を開くので、
//   この調べのマイナビの列には1晩約107社しか回ってこなかった（12/15 夜）。決まりを破らずに増やすため、
//   ・インテントが企業ページから読んで mc_intent_media に残した募集人数・採用実績・従業員数
//   ・掲載調べが開いたページから読んで mc_hires_page に残した採用人数・従業員数（server/mchires.js stashFromHtml）
//   を先に使い、足りている会社はマイナビを読みに行かない。
export const REUSE_INTENT = "新卒媒体の企業ページ（インテントの読み取り）", REUSE_PAGE = "マイナビ（掲載調べの読み取り）";
const REUSE_SQL = (where, lim = "") => `SELECT s.ckey, s.company, s.mynavi_id, (s.emp IS NULL) AS need_emp, (s.hires IS NULL) AS need_hires,
    im.url AS iurl, im.state->'evidence'->'卒年面' AS iface, im.state->'faces' AS ifaces, im.state->'evidence'->'採用実績系列' AS ihired,
    im.state->'evidence'->'会社データ'->>'従業員数' AS iemp,
    p.url AS purl, p.n AS pn, p.few AS pfew, p.year AS pyear, p.kind AS pkind, p.text AS ptext, p.emp AS pemp, p.mails AS pmails
  FROM mc_size s
  LEFT JOIN mc_intent_media im ON im.ckey = s.ckey AND COALESCE(im.fp,'') <> ''
  LEFT JOIN LATERAL (SELECT * FROM mc_hires_page p WHERE s.mynavi_id IS NOT NULL AND p.corp = s.mynavi_id AND p.at > now() - interval '${PAGE_DAYS} days' ORDER BY p.at DESC LIMIT 1) p ON true
  WHERE (s.hires IS NULL OR s.emp IS NULL) AND (im.ckey IS NOT NULL OR p.url IS NOT NULL) AND ${where} ${lim}`;
//   1行 → 使える値（DB は使わない。試験 dev/mchiresfree_test.mjs）
export function reuseOf(r) {
  let hires = null, emp = null;
  if (r.need_hires) {
    if (r.pn > 0) hires = { n: r.pn, year: r.pyear || "", kind: r.pkind || "新卒・募集人数", src: REUSE_PAGE, url: r.purl };
    else { const ih = hiresFromIntent({ faces: r.iface, faces2: r.ifaces, hired: r.ihired }); if (ih) hires = { ...ih, src: REUSE_INTENT, url: r.iurl || "" }; }
  }
  if (r.need_emp) {
    const pe = r.pemp > 0 ? r.pemp : null, ie = r.iemp ? empNum(String(r.iemp)) : null;
    if (pe) emp = { n: pe, src: REUSE_PAGE, url: r.purl }; else if (ie) emp = { n: ie, src: REUSE_INTENT, url: r.iurl || "" };
  }
  //   足りない値がすべて分かったときだけ「マイナビを読んだ」印を付ける（従業員数がまだなら、マイナビの列が会社概要を読む）
  const done = (!r.need_hires || !!hires) && (!r.need_emp || !!emp);
  return { hires, emp, done };
}
//   控えたマイナビの会社概要に問合せ先のメールがあれば、リードの会社のメールと見比べる（readMynavi と同じ確かめ。2026-12-18）。
//   同じ名前の別の会社なら、その数は使わず、マイナビの調べも「見つからない」にする（saveMnMail が mc_size の企業番号も外す）
async function pageGuard(r) {
  if (!r || !r.purl || !r.pmails) return r;
  //   リードのメールを読むのは重い（mc_call_leads の ckey に索引が無い）ので、控えの数を本当に使うときだけ見比べる。
  //   使えば値が入って次から選ばれず、別の会社なら企業番号が外れて選ばれないので、1社につき1回で済む
  if (!((r.need_hires && r.pn > 0) || (r.need_emp && r.pemp > 0))) return r;
  const mails = String(r.pmails).split(",").filter(Boolean);
  const j = mnJudge({ mails }, { name: r.company, domains: await leadDomains(r.ckey).catch(() => []) });
  if (j.v !== "other") return r;
  await saveMnMail(r.ckey, { mails, judge: j, url: r.purl }).catch(() => {});
  _reuse.other++;
  return { ...r, purl: null, pn: null, pfew: null, pyear: null, pkind: null, ptext: null, pemp: null, pmails: null };
}
async function reuseWrite(r, u) {
  const e = u.emp, h = u.hires;
  if (!e && !h) return false;
  await P().query(`UPDATE mc_size SET
      emp = COALESCE(emp, $2), emp_text = CASE WHEN emp IS NULL THEN $3 ELSE emp_text END, emp_src = CASE WHEN emp IS NULL THEN $4 ELSE emp_src END,
      emp_url = CASE WHEN emp IS NULL THEN $5 ELSE emp_url END, emp_at = CASE WHEN emp IS NULL AND $2::int IS NOT NULL THEN now() ELSE emp_at END,
      hires = COALESCE(hires, $6), hires_text = CASE WHEN hires IS NULL THEN $7 ELSE hires_text END, hires_year = CASE WHEN hires IS NULL THEN $8 ELSE hires_year END,
      hires_kind = CASE WHEN hires IS NULL THEN $9 ELSE hires_kind END, hires_src = CASE WHEN hires IS NULL THEN $10 ELSE hires_src END,
      hires_url = CASE WHEN hires IS NULL THEN $11 ELSE hires_url END, hires_at = CASE WHEN hires IS NULL AND $6::int IS NOT NULL THEN now() ELSE hires_at END,
      mynavi_at = CASE WHEN $12::boolean AND mynavi_id IS NOT NULL THEN COALESCE(mynavi_at, now()) ELSE mynavi_at END
    WHERE ckey = $1`,
  [r.ckey, e ? e.n : null, e ? `${e.n}名` : null, e ? e.src : null, e ? String(e.url || "").slice(0, 400) : null,
    h ? h.n : null, h ? `${h.n}名（${[h.year, h.kind].filter(Boolean).join(" ")}・${h.src}）`.slice(0, 120) : null, h ? String(h.year || "").slice(0, 20) : null, h ? String(h.kind || "").slice(0, 30) : null,
    h ? h.src : null, h ? String(h.url || "").slice(0, 400) : null, u.done]);
  return true;
}
//   夜の窓で1時間に1回：mc_size の空いた値をまとめて埋める（ページは読まない）
const _reuse = { key: "", hires: 0, emp: 0, rows: 0, lane: 0, other: 0, at: null, ms: 0 };
export async function reuseDrain({ limit = 50000 } = {}) {
  await ensureSize(); await ensurePage();
  const t0 = Date.now();
  const rows = (await P().query(REUSE_SQL("TRUE", `LIMIT ${Math.max(1, limit | 0)}`))).rows;
  let hires = 0, emp = 0; const ck = [];
  for (const r0 of rows) {
    const r = await pageGuard(r0);
    const u = reuseOf(r);
    if (await reuseWrite(r, u)) { ck.push(r.ckey); if (u.hires) hires++; if (u.emp) emp++; }
  }
  for (let i = 0; i < ck.length; i += 500) await applySize({ ckeys: ck.slice(i, i + 500) });
  Object.assign(_reuse, { rows: rows.length, hires: _reuse.hires + hires, emp: _reuse.emp + emp, at: new Date().toISOString(), ms: Date.now() - t0 });
  console.log(`[mcsize] ほかの処理が読んだページの使い回し：${rows.length}行を見て 採用人数 ${hires}社・従業員数 ${emp}社を埋めました（${Date.now() - t0}ms・ページは読んでいません）`);
  return { rows: rows.length, hires, emp };
}
//   マイナビの列の1社：読みに行く前に控えを見る。足りていれば true（読まない）
async function reuseLane(ckey) {
  const r0 = (await P().query(REUSE_SQL("s.ckey = $1"), [ckey]).catch(() => ({ rows: [] }))).rows[0];
  if (!r0) return false;
  const r = await pageGuard(r0);
  //   別の会社と分かったら、マイナビの企業番号が外れたのを確かめてから読みに行かない（外れていなければ列が読んで確かめ直す。同じ会社をくり返し選ばないため）
  if (r0.purl && !r.purl) {
    const left = (await P().query(`SELECT 1 FROM mc_size WHERE ckey = $1 AND mynavi_id IS NOT NULL AND mynavi_at IS NULL`, [ckey]).catch(() => ({ rows: [1] }))).rows.length;
    return !left;
  }
  const u = reuseOf(r);
  if (await reuseWrite(r, u)) { await applySize({ ckeys: [ckey] }); _reuse.lane++; if (u.hires) _reuse.hires++; if (u.emp) _reuse.emp++; }
  return u.done;
}

// ───── 夜の窓で回す ─────
let _queueRest = false, _running = 0, _busy = new Set(), _queue = [], _last = null, _pumping = false, _pauseUntil = 0, _forceUntil = 0, _forceLeft = 0;
const _night = { done: 0, emp: 0, hires: 0, none: 0, blocked: 0, mynavi: 0, kept: 0, searches: 0, free: 0, freeHit: 0, few: 0, key: "" };
//   昼の調べ（担当がいる会社だけ・検索なし。MCCALL_SIZE_DAY=1 のときだけ）の数え。日本時間の日付ごと
const _day = { done: 0, emp: 0, hires: 0, none: 0, blocked: 0, mynavi: 0, kept: 0, searches: 0, free: 0, freeHit: 0, few: 0, key: "" };
async function nightCount() { return +(await P().query(`SELECT count(*)::int AS n FROM mc_size WHERE at >= $1 AND (tried->>'by') = 'auto'`, [nightSince()])).rows[0].n; }
//   検索を使えずに何も分からなかった会社（この夜、検索なしではもう当たった）。検索が休みのあいだは選ばない。夜が変わったら空にする
const _noSearchDone = new Set();
const SKIP_MAX = 20000;
//   noSearch：検索を使わない（検索が休み中・昼）。戻り値 "kept"＝何も分からず保存しなかった（列に戻した）
async function one(t, { noSearch = false, st = _night } = {}) {
  let out;
  let tm; const cap = new Promise((_, no) => { tm = setTimeout(() => no(new Error("時間切れ")), MAX_MS); });
  try { out = await Promise.race([researchSize(t, { mynaviNow: false, noSearch }), cap]); }
  catch (e) { out = { emp: null, hires: null, tried: [`打ち切り（${String(e.message).slice(0, 60)}）`] }; }
  finally { clearTimeout(tm); }
  out.pri = t.pri;
  //   検索なしの道を読んだ記録（見つからなくても残す。FREE_DAYS 日は同じ会社のサイトを読み直さない）
  if (out.free && out.free.pages > 0) { await saveFree(t.ckey, t.company, out.free).catch((e) => console.error("[mcsize] 採用ページの記録を残せませんでした", e.message)); st.free = (st.free || 0) + 1; if (out.free.hires) st.freeHit = (st.freeHit || 0) + 1; if (!out.free.hires && out.free.few) st.few = (st.few || 0) + 1; }
  //   DB にもうあった値（マイナビの会社データ・Web 調べ）は、通信せずに見つかった値として残す
  if (!out.emp && t.pre && t.pre.emp) out.emp = { ...t.pre.emp, text: `${t.pre.emp.n}名` };
  if (!out.hires && t.pre && t.pre.hires) out.hires = { ...t.pre.hires, text: `${t.pre.hires.n}名（${t.pre.hires.kind}・${t.pre.hires.src}）` };
  if (out.emp && out.emp.n < 0) out.emp = null;
  if (out.hires && out.hires.n < 0) out.hires = null;
  //   検索を使えずに足りない値が残った会社（2026-12-14 福井さん「止められた会社をため込まない」）：
  //   ・何も分からなかった → 保存しない（列に戻す）。前は「止められた・6時間後」と保存して、検索の休み中に1晩で1,691社を使い切っていた
  //   ・分かった値がある → 値は残し、検索の休みが明けたら（retryAt）その夜のうちに調べ直す
  if (out.wait || out.blocked) {
    if (_noSearchDone.size < SKIP_MAX) _noSearchDone.add(t.ckey);
    if (!out.emp && !out.hires && !out.mynaviId) { st.kept++; return "kept"; }
    out.retryAt = Math.max(_restUntil, Date.now() + 15 * 60e3);
    st.blocked++;
  }
  await saveSize(t.ckey, t.company, out, { by: "auto" });
  st.done++; if (out.emp) st.emp++; if (out.hires) st.hires++; if (!out.emp && !out.hires && !out.wait && !out.blocked) st.none++;
  if (out.searched) st.searches += out.searched;
  _last = { company: t.company, at: new Date().toISOString(), emp: out.emp ? out.emp.n : null, hires: out.hires ? out.hires.n : null };
  return "saved";
}
export async function sizePump() {
  const forced = Date.now() < _forceUntil && _forceLeft > 0;
  if (killed() || (!inNight() && !forced)) { if (!forced) _queue = []; return; }
  if (P()) mynaviLane().catch(() => {});   // マイナビの列は検索を使わないので、検索で休んでいるあいだも進める
  //   入っている従業員数の読み直し（夜の窓で、起きてから1回）
  if (P() && inNight() && !_repaired) { _repaired = true; empRepair().catch((e) => console.error("[mcsize] 従業員数の読み直しで止まりました（次にサーバーが起きた夜にもう一度）", e.message)); }
  //   ほかの処理が読んだページの使い回し（夜の窓のあいだ1時間に1回。ページは読まない）。マイナビの社名読みを優先しているあいだはマイナビの列が止まるので、
  //   社名読みが夜のあいだに開いて控えたページを、朝を待たずに使う
  { const k = String(Math.floor(Date.now() / 3600e3)); if (P() && inNight() && _reuse.key !== k) { _reuse.key = k; reuseDrain().catch((e) => console.error("[mcsize] 読んだページの使い回しで止まりました", e.message)); } }
  if (_pumping || Date.now() < _pauseUntil || !P()) return;
  _pumping = true;
  try {
    const nk_ = nightSince().toISOString(); if (_night.key !== nk_) { Object.assign(_night, { done: 0, emp: 0, hires: 0, none: 0, blocked: 0, mynavi: 0, kept: 0, searches: 0, free: 0, freeHit: 0, few: 0, key: nk_ }); _noSearchDone.clear(); }
    if (!forced) { const n = await nightCount().catch(() => null); if (n == null || n >= DAILY) return; }
    //   検索が休みのあいだは、検索なしで進められる会社だけを選ぶ（2026-12-14）。休みに入った・明けたら、選び直す
    const rest = searchResting();
    if (rest !== _queueRest) { _queue = []; _queueRest = rest; }
    let room = CONC - _running;
    while (room-- > 0) {
      if (forced && _forceLeft <= 0) return;
      if (!_queue.length) _queue = (await pickCompanies(60, rest ? { noSearch: true, skip: [..._noSearchDone] } : {}).catch((e) => { console.error("[mcsize] 調べる会社を選べませんでした", e.message); _pauseUntil = Date.now() + 10 * 60e3; return []; })).filter((x) => !_busy.has(x.k)).map(targetOf);
      const t = _queue.shift();
      //   検索なしで進められる会社が残っていなければ、検索の休みが明けるまで待つ（止められた会社をため込まない）
      if (!t) { if (rest) _pauseUntil = Math.max(_pauseUntil, _restUntil); return; }
      if (_busy.has(t.ckey)) continue;
      _busy.add(t.ckey); _running++; if (forced) _forceLeft--;
      one(t, { noSearch: rest }).catch((e) => { _pauseUntil = Date.now() + 10 * 60e3; console.error("[mcsize] 保存できなかったので10分休みます", t.company, e.message); })
        .finally(() => { _busy.delete(t.ckey); _running--; setTimeout(() => sizePump().catch(() => {}), 300); });
    }
  } finally { _pumping = false; }
}
// マイナビの企業ページの列：robots.txt の Crawl-delay 120秒を守り、1社ずつ順に読む（1晩で多くて300社）。担当がいる会社から
import { busyFlag } from "./mclock.js";   // 二重に走らせない印の部品（server/mclock.js）。前の手書きの印と同じ動き
const _mLock = busyFlag(); let _mLast = null, _mHeld = false;   // _mHeld：マイナビの社名読みを先にするため控えている
// 読む順番（2026-12-25 オーナー）：今日の分 → 担当あり → いまのかけるリスト → ほか。
//   前は調べた時点で保存した順位（mc_size.pri）で選んでいたので、かけるリストから外れた会社に2分に1回の枠を使っていた。
//   かけるリストの判定は重いので、順位は1時間に1回だけ作って控える（作れなければ前の控えのまま、10分後にもう一度）。インテントのマイナビ読み（mcintent.js）も同じ順位を使う
export const RANK_ELSE = 3;
const RANK_MS = 3600e3;
let _rank = { at: 0, m: new Map() }, _rankRun = null;
export async function mynaviRanks() {
  if (Date.now() - _rank.at < RANK_MS) return _rank.m;
  if (!_rankRun) _rankRun = buildRanks().then((m) => { _rank = { at: Date.now(), m }; },
    (e) => { console.warn("[mcsize] マイナビを読む順番を作れませんでした（10分後にもう一度）", e.message); _rank = { at: Date.now() - RANK_MS + 10 * 60e3, m: _rank.m }; }).finally(() => { _rankRun = null; });
  await _rankRun; return _rank.m;
}
async function buildRanks() {
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow } = await import("./mccuts.js");
  const { priorityCkeys } = await import("./mcintent.js");
  await cutsEnsureFlow();
  const ids = await cutsScope(), prio = await priorityCkeys();   // つなぎを持つ前に読む
  const m = new Map(), cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '120s'");
    const r = await cl.query(`SELECT c.seg->>'ckey' AS k, min(CASE WHEN (${WHO}) IS NOT NULL THEN 1 ELSE 2 END) AS r FROM mc_call_leads c
      WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2 GROUP BY 1`, [ids]);
    await cl.query("COMMIT");
    for (const x of r.rows) m.set(x.k, Number(x.r));
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
  for (const [k, v] of prio) m.set(k, Math.min(m.get(k) ?? RANK_ELSE, v >= 2 ? 0 : 1));   // 2＝今日の分・1＝手持ち
  return m;
}
let _mOrder = { at: 0, day: null, q: [] };
const PENDING = "mynavi_id IS NOT NULL AND mynavi_at IS NULL AND (hires IS NULL OR emp IS NULL)";
//   次に読む1社。並べた列の先頭から、まだ読んでいない会社を返す（ほかの処理が読み終えた会社は飛ばす）。列は1時間で作り直す
async function nextMynavi(day) {
  for (let built = false; ;) {
    if (!_mOrder.q.length || _mOrder.day !== day || Date.now() - _mOrder.at > RANK_MS) {
      if (built) return null;
      built = true;
      const ranks = day ? new Map() : await mynaviRanks();   // 昼（MCCALL_SIZE_DAY=1）は担当がいる会社（pri=0）だけなので、重い判定を流さない
      const rows = (await P().query(`SELECT ckey FROM mc_size WHERE ${PENDING} ${day ? "AND pri = 0" : ""} ORDER BY pri NULLS LAST, at`)).rows;
      const rk = (k) => ranks.get(k) ?? RANK_ELSE;
      _mOrder = { at: Date.now(), day, q: rows.map((x) => x.ckey).sort((a, b) => rk(a) - rk(b)) };   // 同じ順位の中は前と同じ（保存した順位・古い順）
      if (!_mOrder.q.length) return null;
    }
    const k = _mOrder.q.shift();
    const r = (await P().query(`SELECT ckey, company, mynavi_id FROM mc_size WHERE ckey = $1 AND ${PENDING}`, [k])).rows[0];
    if (r) return r;
  }
}
//   昼（MCCALL_SIZE_DAY=1）は担当がいる会社（pri=0）だけを読む
async function mynaviLane() {
  if (_mLock.busy || killed()) return;
  _mLock.enter();
  try {
    for (;;) {
      const forced = Date.now() < _forceUntil;
      const day = !inNight() && !forced;
      if (day && !dayOn()) return;
      //   マイナビの社名読みが動いている間は控える（2026-12-15 オーナーの決定3。2分に1回の枠を社名読みに回す。会社は選ばないので「分からない」にもならない）。
      //   sizePump が夜の間くり返し呼ぶので、社名読みが終わるか残りが基準以下になれば、すぐ続きを読む
      const nf = await import("./mcmedia.js").then((m) => m.mynaviNamesFirst()).catch(() => null);
      if (nf && nf.on) { _mHeld = true; return; }
      _mHeld = false;
      const r = await nextMynavi(day);
      if (!r) return;
      //   ほかの処理がもう読んだ会社なら、マイナビに当てずに次へ（2026-12-16）
      if (await reuseLane(r.ckey).catch(() => false)) { (day ? _day : _night).reused = ((day ? _day : _night).reused || 0) + 1; continue; }
      let m = await readMynavi(r.mynavi_id, r.company, { domains: () => leadDomains(r.ckey) }).catch(() => null);
      //   同じ名前の別の会社のページだった → 数は入れず、マイナビの調べも「見つからない」にする（読んだ時刻は入れて、読み直し続けない）
      if (m && m.other) { await saveMnMail(r.ckey, { mails: m.mails, judge: m.judge, url: m.url }).catch(() => {}); m = null; }
      await saveMynavi(r.ckey, m);
      (day ? _day : _night).mynavi++; _mLast = { company: r.company, at: new Date().toISOString(), found: !!m };
    }
  } catch (e) { console.error("[mcsize] マイナビの列で止まりました", e.message); }
  finally { _mLock.leave(); }
}
// ───── 昼の調べ（2026-12-14 福井さん「担当がいる会社を先に、昼の空き時間にも負荷の小さい範囲で」） ─────
//   担当がいる会社だけ・検索は使わない（検索は架電画面の企業調査も使うので、昼に取り合わない）・1分に1社・1日 MCCALL_SIZE_DAY_CAP 社まで。
//   gBizINFO（国の API）・公式サイトの会社概要・マイナビの企業ページ（2分に1社）だけを読む。DB は1社ごとに主キーで読み書きするだけで、
//   調べる会社を選ぶ重い問い合わせは60社に1回。自動で回る処理が増えるので既定は止めている（MCCALL_SIZE_DAY=1 で動く。田中さんの許可を取ってから）
const dayOn = () => process.env.MCCALL_SIZE_DAY === "1" && !killed();
const DAY_CAP = Math.max(0, parseInt(process.env.MCCALL_SIZE_DAY_CAP || "500", 10) || 0);
const _dayDone = new Set(); let _dayQueue = [], _dayBusy = false, _dayPause = 0;
const jstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
export async function sizeDayTick() {
  if (!dayOn() || inNight() || _dayBusy || Date.now() < _dayPause || !P()) return;
  _dayBusy = true;
  try {
    const d = jstDay(); if (_day.key !== d) { Object.assign(_day, { done: 0, emp: 0, hires: 0, none: 0, blocked: 0, mynavi: 0, kept: 0, searches: 0, free: 0, freeHit: 0, few: 0, key: d }); _dayDone.clear(); _dayQueue = []; }
    mynaviLane().catch(() => {});
    if (_day.done + _day.kept >= DAY_CAP) return;
    if (!_dayQueue.length) {
      const t0 = Date.now();
      _dayQueue = (await pickCompanies(60, { owned: true, noSearch: true, skip: [..._dayDone] })).map(targetOf);
      console.log(`[mcsize] 昼の調べ：担当がいる会社 ${_dayQueue.length}社を選びました（${Date.now() - t0}ms）`);
      //   担当がいる会社に検索なしで調べられる会社が残っていなければ、1時間あけて見直す
      if (!_dayQueue.length) { _dayPause = Date.now() + 60 * 60e3; return; }
    }
    const t = _dayQueue.shift();
    if (!t || _busy.has(t.ckey)) return;
    _dayDone.add(t.ckey);
    _busy.add(t.ckey);
    try { await one(t, { noSearch: true, st: _day }); } finally { _busy.delete(t.ckey); }
  } catch (e) { _dayPause = Date.now() + 10 * 60e3; console.error("[mcsize] 昼の調べで止まりました（10分休みます）", e.message); }
  finally { _dayBusy = false; }
}
regNightJob("size", "従業員数・採用人数の調べ（出どころ付き）", () => ({ running: _running > 0 || _mLock.busy,
  note: `この夜 ${_night.done}社（従業員数 ${_night.emp}・採用人数 ${_night.hires}・見つからない ${_night.none}・検索に止められて値の一部だけ ${_night.blocked}社・検索なしで分からず列に戻した ${_night.kept}社・検索 ${_night.searches}回${searchResting() ? "・いま検索は休み中" : ""}）・検索なしの採用ページ ${_night.free}社（採用人数 ${_night.freeHit}・若干名 ${_night.few}・読んだページ ${hiresFreeStats.pages}枚）・読まずに控えで埋めた ${_night.reused || 0}社（1時間ごとのまとめ埋めとマイナビの列で 採用人数 ${_reuse.hires}・従業員数 ${_reuse.emp}。サーバーが起きてから）・マイナビの企業ページ ${_night.mynavi}社（2分に1社${_mHeld ? "。いまはマイナビの社名読みを先にするため控えています" : ""}）・同時 ${CONC}社・1晩の上限 ${DAILY}社${_last ? `・最後 ${_last.company}` : ""}${killed() ? "・MCCALL_SIZE=0 で止めています" : ""}${dayOn() ? `・昼（担当がいる会社・検索なし）${_day.key} ${_day.done}社（従業員数 ${_day.emp}・採用人数 ${_day.hires}・マイナビ ${_day.mynavi}）／上限 ${DAY_CAP}社` : ""}` }));
let _started = false;
export function startSize() {
  if (_started || killed()) return; _started = true;
  onNightTick(() => sizePump());
  //   昼の調べ（既定で止めている。MCCALL_SIZE_DAY=1）。1分に1回・1社ずつ
  const dt = setInterval(() => sizeDayTick().catch(() => {}), 60e3); dt.unref?.();
  setTimeout(() => ensureSize().catch((e) => console.error("[mcsize] 表を作れませんでした", e.message)), 50e3);
  //   かけるリストの残りを AI で読む列（2026-12-14 田中さんの決定。合計 2,700円まで。server/mcsizeai.js）。この調べと同じ所から動かす
  import("./mcsizeai.js").then((m) => m.startSizeAi()).catch((e) => console.error("[mcsize] AI の読み取りを動かせませんでした", e.message));
}

// ───── 数え（管理者）：かけるリストで、ICP が読める従業員数・採用人数がどれだけ埋まったか ─────
import { ttlBox } from "./mcttl.js";   // 期限つきの控えの部品（server/mcttl.js）。前の { at, v } の手書きと同じ動き
const _memo = ttlBox(10 * 60e3);
export async function sizeStats({ fresh = false, emp = 100, hires = 6 } = {}) {
  { const m = _memo.get(); if (!fresh && m && m.rule.emp === emp && m.rule.hires === hires) return m; }
  await ensureSize();
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow } = await import("./mccuts.js");
  const { HIRE_EST } = await import("./mccall.js");
  await cutsEnsureFlow();
  const ids = await cutsScope();
  const cl = await P().connect();
  let rows;
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '180s'");
    //   従業員数は ICP と同じ読み方（元の行の列 → 企業調査）。採用人数は切り口の採用人数と同じ（聞いた数 → SF → 推定）
    rows = (await cl.query(`SELECT (${EMP_SRC}) AS e, ${hiresSrc(HIRE_EST)} AS h, ((${WHO}) IS NOT NULL) AS asg,
        EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey') AS tried,
        (SELECT jsonb_agg(DISTINCT x->>'id') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' THEN c.newgrad->'media' ELSE '[]'::jsonb END) x) AS ng
      FROM mc_call_leads c
      WHERE ${[...BASE, callableSql()].join(" AND ")}`, [ids])).rows;
    await cl.query("COMMIT");
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
  const { empSmall99 } = await import("./mcicp.js");
  //   従業員数の判定：帯の書き方（「50～100人未満」など）は下の数で見る
  const eNum = (v) => empParse(v).n;   // 「2020年設立・従業員50名」の 2020 を使わない（mcmodel_band.js）
  const hLo = { "1〜2名": 1, "3〜5名": 3, "6〜10名": 6, "11〜20名": 11, "21名以上": 21, "21〜50名": 21, "51名以上": 51 };
  const hNum = (v) => { if (v == null || v === "") return null; if (hLo[v] != null) return hLo[v]; const m = nk(v).match(/(\d+)/); return m ? Number(m[1]) : null; };
  const t = { n: 0, emp: 0, hires: 0, both: 0, tried: 0, icpIn: 0, icpOut: 0, icpUnk: 0, empOut: 0, hiresOut: 0 };
  const a = { n: 0, emp: 0, hires: 0, icpIn: 0, icpOut: 0, icpUnk: 0 };
  //   採用人数が分からない会社が、どの新卒媒体に載っているか（2026-12-18 オーナー「当たりのよい媒体の掲載調べを、当たり率を測ってから増やす」）。
  //   none＝マイナビ以外の媒体が1つも無い（検索なしの媒体の道では読めない会社）・mynaviOnly＝そのうちマイナビには載っている
  const ngLeft = { n: 0, none: 0, mynaviOnly: 0, by: {} };
  for (const r of rows) {
    const en = r.e ? eNum(r.e) : null, hn = hNum(r.h);
    if (hn == null) {
      const ids = Array.isArray(r.ng) ? r.ng.filter(Boolean) : [];
      ngLeft.n++; if (!ids.some((x) => x !== "job-mynavi")) { ngLeft.none++; if (ids.length) ngLeft.mynaviOnly++; }
      for (const x of ids) ngLeft.by[x] = (ngLeft.by[x] || 0) + 1;
    }
    const eOk = en == null ? (empSmall99(r.e) === true ? false : null) : en >= emp;
    const hOk = hn == null ? null : hn >= hires;
    const out = eOk === false || hOk === false, inn = eOk === true && hOk === true;
    for (const x of r.asg ? [t, a] : [t]) {
      x.n++; if (r.e) x.emp++; if (hn != null) x.hires++;
      if (out) x.icpOut++; else if (inn) x.icpIn++; else x.icpUnk++;
    }
    if (r.e && hn != null) t.both++; if (r.tried) t.tried++; if (eOk === false) t.empOut++; if (hOk === false) t.hiresOut++;
  }
  const prog = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE emp IS NOT NULL)::int AS emp, count(*) FILTER (WHERE hires IS NOT NULL)::int AS hires,
      count(*) FILTER (WHERE emp IS NULL AND hires IS NULL)::int AS none FROM mc_size`)).rows[0];
  const bySrc = (await P().query(`SELECT emp_src AS src, count(*)::int AS n FROM mc_size WHERE emp IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 20`)).rows;
  //   検索なしの採用人数の道（server/mchires.js）：読んだ会社・数が分かった会社・「若干名」とだけ分かった会社（若干名は採用人数に入れていない）
  await ensureFree();
  const free = (await P().query(`SELECT count(*)::int AS tried, count(*) FILTER (WHERE n IS NOT NULL)::int AS found,
      count(*) FILTER (WHERE n IS NULL AND few IS NOT NULL)::int AS few, COALESCE(sum(pages), 0)::int AS pages FROM mc_hires_free`)).rows[0];
  //   ほかの処理が読んだページの控え（mc_hires_page）：控えた数・採用人数のある数・マイナビの分
  await ensurePage();
  const page = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE n IS NOT NULL)::int AS hires, count(*) FILTER (WHERE corp IS NOT NULL)::int AS mynavi FROM mc_hires_page`)).rows[0];
  //   検索なしの道の媒体ごとの当たり率：読みに行った媒体（tried の「新卒媒体（host）」）と、そこで数が分かった会社（src が同じ host で始まる）
  const freeBy = (await P().query(`SELECT h AS host, count(*)::int AS tried, count(*) FILTER (WHERE f.n IS NOT NULL AND f.src LIKE h || '%')::int AS hit,
      count(*) FILTER (WHERE f.n IS NULL AND f.few IS NOT NULL)::int AS few
    FROM mc_hires_free f, jsonb_array_elements_text(CASE WHEN jsonb_typeof(f.tried) = 'array' THEN f.tried ELSE '[]'::jsonb END) t, substring(t from '^新卒媒体（(.+)）$') h
    WHERE h IS NOT NULL GROUP BY h ORDER BY 2 DESC LIMIT 40`).catch(() => ({ rows: [] }))).rows;
  ngLeft.by = Object.fromEntries(Object.entries(ngLeft.by).sort((x, y) => y[1] - x[1]).slice(0, 40));
  const v = { ok: true, at: new Date().toISOString(), rule: { emp, hires }, all: t, assigned: a,
    rate: { emp: t.n ? t.emp / t.n : 0, hires: t.n ? t.hires / t.n : 0 }, size: prog, empBySrc: bySrc, search: freeSearchStats(), hiresFree: { ...free, fetch: hiresFreeStats, byMedia: freeBy, left: ngLeft }, reuse: { ..._reuse, pages: page },
    note: "all＝かけるリストの会社（切り口・充足率と同じ範囲）。assigned＝そのうち担当がいる会社。emp＝ICP が読む従業員数がある（元の行の列か企業調査）。hires＝採用人数が分かる（聞いた数・SF・推定）。icpOut＝どちらかが条件を下回る、icpIn＝両方満たす、icpUnk＝外れはしないが分からない値がある。hiresFree＝検索なしの採用人数の道（新卒媒体・公式サイトの採用ページ）で読んだ会社（tried）・数が分かった（found）・若干名だけ（few。採用人数には入れない）" };
  return _memo.set(v);
}

// ───── 夜ごとの伸び（2026-12-14 福井さん「1晩で何社増えたかを正確に数える」） ─────
//   mc_size の「見つけた時刻」（emp_at・hires_at）・マイナビの企業ページを読んだ時刻（mynavi_at）・調べた時刻（at）を、夜の窓（21:00〜翌7:00）ごとに数える。
//   前の数え方（/size/missing の at）は、両方埋まった行・マイナビの列で埋まった行を数えられなかった。
//   by＝出どころ別（AI の列・マイナビ・gBizINFO・検索・公式サイト）。day＝その夜の前の昼（7:00〜21:00。昼の調べ・人の取り込み）。
//   mc_size の数え（数万行を1回ずつ読むだけ）で、かけるリストの範囲は見ない（充足率は充足率の道具で見る）
export async function sizeNights(nights = 3) {
  await ensureSize();
  const out = [];
  const n = Math.max(1, Math.min(14, nights | 0 || 3));
  const s0 = nightSince().getTime();
  const len = nightUntil().getTime() - s0;
  for (let i = 0; i < n; i++) {
    const since = new Date(s0 - i * 86400e3), until = new Date(s0 - i * 86400e3 + len), daySince = new Date(until.getTime() - 86400e3);
    const r = (await P().query(`SELECT
        count(*) FILTER (WHERE emp_at >= $1 AND emp_at < $2)::int AS emp, count(*) FILTER (WHERE hires_at >= $1 AND hires_at < $2)::int AS hires,
        count(*) FILTER (WHERE (emp_at >= $1 AND emp_at < $2) OR (hires_at >= $1 AND hires_at < $2))::int AS any,
        count(*) FILTER (WHERE mynavi_at >= $1 AND mynavi_at < $2)::int AS mynavi_read,
        count(*) FILTER (WHERE at >= $1 AND at < $2)::int AS touched,
        count(*) FILTER (WHERE at >= $1 AND at < $2 AND COALESCE(tried->'tried', '[]'::jsonb) @> '["検索に止められた（あとで調べ直す）"]'::jsonb)::int AS blocked,
        count(*) FILTER (WHERE emp_at >= $3 AND emp_at < $1)::int AS day_emp, count(*) FILTER (WHERE hires_at >= $3 AND hires_at < $1)::int AS day_hires
      FROM mc_size`, [since, until, daySince])).rows[0];
    const by = (await P().query(`SELECT 'emp' AS k, CASE WHEN emp_src LIKE 'AI%' THEN 'AI' WHEN emp_src LIKE 'マイナビ%' THEN 'マイナビ' WHEN emp_src LIKE 'gBiz%' THEN 'gBizINFO'
          WHEN emp_src LIKE '%検索結果%' THEN '検索の抜粋' ELSE 'サイト・そのほか' END AS src, count(*)::int AS n FROM mc_size WHERE emp_at >= $1 AND emp_at < $2 GROUP BY 1, 2
        UNION ALL SELECT 'hires', CASE WHEN hires_src LIKE 'AI%' THEN 'AI' WHEN hires_src LIKE '%の読み取り）' THEN 'ほかの処理が読んだページ（通信なし）' WHEN hires_src LIKE 'マイナビ%' THEN 'マイナビ' WHEN hires_src LIKE '%検索結果%' THEN '検索の抜粋'
          WHEN hires_src LIKE '%新卒媒体%' THEN '新卒媒体（検索なし）' WHEN hires_src LIKE '%採用ページ%' THEN '採用ページ（検索なし）' ELSE 'サイト・そのほか' END, count(*)::int
          FROM mc_size WHERE hires_at >= $1 AND hires_at < $2 GROUP BY 1, 2`, [since, until])).rows;
    const bySrc = { emp: {}, hires: {} };
    for (const x of by) bySrc[x.k][x.src] = x.n;
    out.push({ night: new Date(since.getTime() + 9 * 3600e3).toISOString().slice(0, 10), since: since.toISOString(), until: until.toISOString(), ...r, by: bySrc });
  }
  return { ok: true, at: new Date().toISOString(), nights: out,
    note: "night＝夜の窓が始まった日（日本時間）。emp・hires＝その夜に従業員数・採用人数が見つかった会社（emp_at・hires_at。AI の列・マイナビの列も入る）・any＝どちらかが見つかった会社・mynavi_read＝マイナビの企業ページを読んだ会社・touched＝調べた会社・blocked＝そのうち検索に止められて値の一部だけ残した会社・day_emp/day_hires＝その夜の前の昼に見つかった数。by＝出どころ別。数えは mc_size 全体（かけるリストの外も入る）" };
}

export function registerMcSize(app, { adminOnly }) {
  app.get("/api/mccall/size/nights", adminOnly(async (req, res) => { res.json(await sizeNights(Number(req.query.n) || 3)); }));
  app.get("/api/mccall/size/stats", adminOnly(async (req, res) => {
    res.json(await sizeStats({ fresh: req.query.fresh === "1", emp: Number(req.query.emp) || 100, hires: Number(req.query.hires) || 6 }));
  }));
  // 見つからなかった会社と、当たった道（報告用）
  app.get("/api/mccall/size/missing", adminOnly(async (req, res) => {
    await ensureSize();
    const lim = Math.min(2000, Number(req.query.limit) || 300);
    const r = await P().query(`SELECT company, emp IS NOT NULL AS emp, hires IS NOT NULL AS hires, tried->'tried' AS tried, at FROM mc_size
      WHERE emp IS NULL ${req.query.hires === "1" ? "OR hires IS NULL" : ""} ORDER BY at DESC LIMIT $1`, [lim]);
    res.json({ ok: true, n: r.rowCount, items: r.rows });
  }));
  // 1社の中身（確かめ用）
  // 1社だけ、保存せずに調べて、検索ごとの件数も返す（本番の検索先の当たり具合を確かめる用。DB は読まない）
  app.get("/api/mccall/size/try", adminOnly(async (req, res) => {
    const company = String(req.query.company || "").trim().slice(0, 80);
    if (!company) return res.status(400).json({ error: "company（会社名）を付けてください" });
    const trace = [];
    const r = await researchSize({ company, site: String(req.query.site || ""), have: {} }, { trace, mynaviNow: false });
    res.json({ ok: true, company, result: r, trace, search: freeSearchStats() });
  }));
  app.get("/api/mccall/size/one", adminOnly(async (req, res) => {
    await ensureSize();
    const k = ckeyOf(req.query.company || "");
    res.json({ ok: true, row: (await P().query(`SELECT * FROM mc_size WHERE ckey=$1`, [k])).rows[0] || null });
  }));
  // 夜の窓の外で、決まった社数だけ今すぐ回す（確かめ用。force=1 が要る・上限50社）
  app.post("/api/mccall/size/run", adminOnly(async (req, res) => {
    if (nightDeny(req, res, "従業員数・採用人数の調べ")) return;
    const n = Math.max(1, Math.min(50, Number((req.body && req.body.n) || req.query.n) || 10));
    if (!inNight()) { _forceLeft = n; _forceUntil = Date.now() + 30 * 60e3; }
    sizePump().catch(() => {});
    res.json({ ok: true, started: n, inNight: inNight() });
  }));
  // 人が調べた値を入れる（出どころの URL が要る。推測で埋めない）。rows: [{ company, emp, empUrl, empSrc, hires, hiresYear, hiresKind, hiresSrc, hiresUrl }]
  app.post("/api/mccall/size/import", adminOnly(async (req, res) => {
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.slice(0, 500) : [];
    let ok = 0; const ng = [];
    for (const x of rows) {
      const k = ckeyOf(x.company || "");
      const e = toInt(x.emp), h = toInt(x.hires);
      if (k.length < 2 || (!(e > 0) && !(h > 0))) { ng.push({ company: x.company, why: "会社名か値がありません" }); continue; }
      if ((e > 0 && !/^https?:\/\//.test(x.empUrl || "")) || (h > 0 && !/^https?:\/\//.test(x.hiresUrl || ""))) { ng.push({ company: x.company, why: "出どころの URL がありません" }); continue; }
      await saveSize(k, x.company, {
        emp: e > 0 ? { n: e, src: String(x.empSrc || "人が調べた値").slice(0, 80), url: x.empUrl } : null,
        hires: h > 0 ? { n: h, year: x.hiresYear || "", kind: x.hiresKind || "", src: String(x.hiresSrc || "人が調べた値").slice(0, 80), url: x.hiresUrl,
          text: `${h}名（${[x.hiresYear, x.hiresKind].filter(Boolean).join(" ")}・${x.hiresSrc || "人が調べた値"}）` } : null,
        tried: ["人が調べた"] }, { by: String(req.user || "admin").slice(0, 80) });
      ok++;
    }
    res.json({ ok: true, saved: ok, ng });
  }));
}
// 試験だけで使う（マイナビの列が、社名読みを先にするため控えるかを確かめる。dev/mcmedia_check.mjs）
export const _testMynavi = { lane: () => mynaviLane(), held: () => _mHeld, next: (day) => nextMynavi(day),
  setRanks: (o) => { _rank = { at: o ? Date.now() : 0, m: new Map(Object.entries(o || {})) }; _mOrder = { at: 0, day: null, q: [] }; } };
