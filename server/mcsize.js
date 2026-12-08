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
//
// お金：かからない。AI・有料の API（Brave など）は使わない。検索は鍵のいらない検索（mcresearch.js の freeWebSearch・1回ずつ間をあける）。
// 重さ：夜の窓（21:00〜翌7:00）だけ動く。同時2社・1晩の上限 MCCALL_SIZE_DAILY（既定3000社）。DB は1社ごとに主キーで読み書きするだけ。
//   環境変数 MCCALL_SIZE=0 で止める。
import { dbPool } from "./db.js";
import { inNight, nightSince, nightDeny, regNightJob, onNightTick } from "./mcnight.js";
import { freeWebSearch, gbizFor, pickOfficial } from "./mcresearch.js";
import { extractEmployeesRegex } from "./companyenrich.js";
import { ckeyOf } from "./mcseg.js";

const P = () => dbPool();
const killed = () => process.env.MCCALL_SIZE === "0";
const CONC = Math.max(1, Math.min(4, parseInt(process.env.MCCALL_SIZE_CONC || "2", 10) || 2));
const DAILY = Math.max(0, parseInt(process.env.MCCALL_SIZE_DAILY || "3000", 10) || 0);
const MAX_MS = 75e3;   // 1社にかける時間の上限（検索の間あけ待ちも入る）
const PAGE_MS = 8000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
export const SIZE_V = 1;

// ───── 文字の扱い（DB を使わない。dev/mcsize_test.mjs で試す） ─────
const nk = (s) => String(s ?? "").normalize("NFKC");
// 会社名をそろえる（題・本文に同じ会社の名前が入っているかを見るため）。法人の種類・記号・空白を外す
export const nameKey = (s) => nk(s).toLowerCase().replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人(社団|財団)?|学校法人|協同組合|\(株\)|\(有\)|\(同\)|㈱|㈲|[\s・.,、。'"「」()（）\-ー‐&＆]/g, "");
const toInt = (s) => { const n = parseInt(nk(s).replace(/[,，\s]/g, ""), 10); return Number.isFinite(n) ? n : null; };
// 抜粋・本文から従業員数を読む（ラベルのすぐ後の数だけ。「職員募集 3名」のような募集の数を拾わないよう、ラベルは人数を表すものに限る）
export function empFromText(text) {
  const t = nk(text).replace(/\s+/g, " ");
  const m = t.match(/(?:従業員数|従業員|社員数|職員数|従業者数|正社員数)\s*(?:\(単体\)|\(連結\)|\(グループ\))?\s*[:：,、]?\s*(?:約|単体|連結)?\s*([0-9][0-9,]{0,8})\s*(?:名|人)/);
  if (!m) return null;
  const n = toInt(m[1]);
  return n && n > 0 && n < 2000000 ? n : null;
}
// 採用の予定人数（「採用予定人数 10名」「募集人数：5～10名」「採用予定数 若干名」）。範囲は下の数（多めに見て ICP に入れないため）。若干名は数にしない
export function plannedFromText(text) {
  const t = nk(text).replace(/\s+/g, " ");
  const m = t.match(/(採用予定人数|採用予定数|募集人数|採用人数)\s*[:：,、]?\s*(?:約)?\s*([0-9]{1,4})\s*(?:[～〜~\-]\s*([0-9]{1,4}))?\s*名/);
  if (!m) return null;
  const n = toInt(m[2]);
  return n && n > 0 && n < 5000 ? { n, text: m[0].slice(0, 40) } : null;
}
// マイナビの会社概要の「過去3年間の新卒採用者数（男女別） 2026年 13 名 9 名 22 名 …」→ いちばん新しい年の合計
export function hiredFromMynavi(text) {
  const t = nk(text).replace(/\s+/g, " ");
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
async function getText(url, ms = PAGE_MS) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); if (t.unref) t.unref();
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "ja" }, redirect: "follow", signal: c.signal });
    if (!r.ok) return { text: "", html: "", url: r.url || url };
    const ct = r.headers.get("content-type") || "";
    if (ct && !/html|text/i.test(ct)) return { text: "", html: "", url: r.url || url };
    const html = (await r.text()).slice(0, 800000);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#40;|&lpar;/g, "(").replace(/&#41;|&rpar;/g, ")").replace(/\s+/g, " ").trim();
    return { text, html, url: r.url || url };
  } catch { return { text: "", html: "", url }; } finally { clearTimeout(t); }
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
  for (let i = 0; i < pages.length; i++) {
    const pg = i === 0 ? top : await getText(pages[i]);
    if (!pg.text) continue;
    const n = empFromText(pg.text) || toInt((extractEmployeesRegex(pg.text) || "").replace(/名$/, ""));
    if (n) return { n, url: pg.url, src: "公式サイト（会社概要）" };
  }
  return null;
}
// マイナビの企業ページ（会社概要）。corpId が分かれば 27卒・28卒のページを順に読む
const MYNAVI_RE = /job\.mynavi\.jp\/(\d\d)\/pc\/(?:search\/corp(\d+)|corpinfo\/[^?]*\?corpId=(\d+))/;
export function mynaviCorp(url) { const m = String(url || "").match(MYNAVI_RE); return m ? { year: m[1], id: m[2] || m[3] } : null; }
async function readMynavi(corpId, name) {
  const k = nameKey(name);
  for (const y of ["27", "28"]) {
    const url = `https://job.mynavi.jp/${y}/pc/search/corp${corpId}/outline.html`;
    const pg = await getText(url);
    if (!pg.text || !nameKey(pg.text.slice(0, 6000)).includes(k)) continue;
    const emp = (() => { const m = nk(pg.text).match(/従業員\s*([0-9][0-9,]{0,8})\s*名/); return m ? toInt(m[1]) : null; })() || empFromText(pg.text);
    const planned = plannedFromText(pg.text);
    const hired = hiredFromMynavi(pg.text);
    return { url, year: y, emp, planned, hired };
  }
  return null;
}

// ───── 1社を調べる（DB は使わない） ─────
//   t = { company, site, have: { emp:{n,src,url}|null, hires:{...}|null }, mynaviUrl, corporateNumber }
//   返り値 { emp:{n,text,src,url}|null, hires:{n,text,year,kind,src,url}|null, tried:[...] }
export async function researchSize(t, { search = freeWebSearch, gbiz = gbizFor, read = readMynavi, site = empFromSite } = {}) {
  const name = nk(t.company).trim();
  const tried = [];
  let emp = t.have && t.have.emp ? t.have.emp : null;
  let hires = t.have && t.have.hires ? t.have.hires : null;
  const needEmp = !emp, needHires = !hires;
  let officialHost = hostOf(abs(t.site || ""));
  let mynavi = mynaviCorp(t.mynaviUrl);
  // ② gBizINFO
  if (!emp && gbiz) {
    tried.push("gBizINFO");
    const g = await gbiz(name).catch(() => null);
    const n = g && toInt(g.employee_number || String(g.employees || "").replace(/名$/, ""));
    if (n) emp = { n, src: "gBizINFO（国の法人情報）", url: g.corporate_number ? `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${g.corporate_number}` : "https://info.gbiz.go.jp/" };
    if (!officialHost && g && g.company_url) officialHost = hostOf(abs(g.company_url));
  }
  // ③ 「会社名 従業員数」の検索。抜粋から読む
  let hits = [];
  if (!emp || !mynavi) {
    tried.push("Web検索（従業員数）");
    const res = await search(`${name} 従業員数`, 10).catch(() => []);
    if (!officialHost) { const off = pickOfficial(res, name); if (off) officialHost = hostOf(off.url); }
    hits = sameCompany(res, name, officialHost);
    if (!mynavi) for (const h of hits) { const c = mynaviCorp(h.url); if (c) { mynavi = c; break; } }
    if (!emp) for (const h of hits) { const n = empFromText(`${h.title} ${h.desc}`); if (n) { emp = { n, src: `${srcLabel(h.url, officialHost)}（検索結果の抜粋）`, url: h.url }; break; } }
  }
  // ④ 公式サイトの会社概要 → 抜粋で取れなかった結果のページ（同じ会社の名前がページにあるものだけ）
  if (!emp && (t.site || officialHost)) {
    tried.push("公式サイト");
    const r = await site(t.site || `https://${officialHost}`, name).catch(() => null);
    if (r) emp = r;
  }
  if (!emp) {
    const k = nameKey(name);
    for (const h of hits.filter((x) => !mynaviCorp(x.url)).slice(0, 3)) {
      const pg = await getText(h.url);
      if (!pg.text || !nameKey(pg.text.slice(0, 8000)).includes(k)) continue;
      const n = empFromText(pg.text);
      if (n) { emp = { n, src: srcLabel(h.url, officialHost), url: pg.url }; break; }
    }
    if (hits.length) tried.push("検索結果のページ");
  }
  // ⑤ マイナビ（新卒）の企業ページ
  if ((!emp || !hires) && !mynavi) {
    tried.push("Web検索（マイナビ）");
    const res = await search(`${name} マイナビ 新卒`, 10).catch(() => []);
    for (const h of sameCompany(res, name, officialHost)) { const c = mynaviCorp(h.url); if (c) { mynavi = c; break; } }
  }
  if ((!emp || !hires) && mynavi) {
    tried.push("マイナビの企業ページ");
    const m = await read(mynavi.id, name).catch(() => null);
    if (m) {
      if (!emp && m.emp) emp = { n: m.emp, src: `マイナビ20${m.year}（会社概要）`, url: m.url };
      if (!hires && m.planned) hires = { n: m.planned.n, year: `20${m.year}年卒`, kind: "新卒・募集人数", src: `マイナビ20${m.year}`, url: m.url };
      //   採用実績が0名の年は採用目標の手がかりにならないので使わない（次の検索で予定人数を探す）
      if (!hires && m.hired && m.hired.n > 0) hires = { n: m.hired.n, year: `${m.hired.year}年`, kind: "新卒・採用実績", src: `マイナビ20${m.year}（過去3年間の新卒採用者数）`, url: m.url };
    }
  }
  // ⑥ 「会社名 採用予定人数」の検索（リクナビ・キャリタスなどの抜粋）
  if (!hires) {
    tried.push("Web検索（採用予定人数）");
    const res = await search(`${name} 採用予定人数`, 10).catch(() => []);
    for (const h of sameCompany(res, name, officialHost)) {
      const p = plannedFromText(`${h.title} ${h.desc}`);
      if (p) { const y = (nk(h.url).match(/\/(20\d\d)\//) || nk(h.desc).match(/(20\d\d)年卒/) || [])[1]; hires = { n: p.n, year: y ? `${y}年卒` : "", kind: /転職|tenshoku|doda|next\.rikunabi|en-japan/.test(h.url) ? "中途・募集人数" : "新卒・募集人数", src: `${srcLabel(h.url, officialHost)}（検索結果の抜粋）`, url: h.url }; break; }
    }
  }
  const empOut = emp ? { ...emp, text: emp.text || `${emp.n}名` } : null;
  const hiresOut = hires ? { ...hires, text: hires.text || `${hires.n}名（${[hires.year, hires.kind].filter(Boolean).join(" ")}・${hires.src}）` } : null;
  return { emp: needEmp ? empOut : null, hires: needHires ? hiresOut : null, tried };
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
  _ensured = true;
}
// 見つかった値だけ置き換える（前に見つかった値は、今回見つからなかっただけでは消さない）
export async function saveSize(ckey, company, r, { by = "" } = {}) {
  await ensureSize();
  const e = r.emp, h = r.hires, found = !!(e || h);
  const next = new Date(Date.now() + (found ? 90 : 30) * 86400e3);
  await P().query(`INSERT INTO mc_size (ckey, company, emp, emp_text, emp_src, emp_url, emp_at, hires, hires_text, hires_year, hires_kind, hires_src, hires_url, hires_at, tried, tries, v, at, next_at)
    VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $3::int IS NOT NULL THEN now() END,$7,$8,$9,$10,$11,$12,CASE WHEN $7::int IS NOT NULL THEN now() END,$13,1,$14,now(),$15)
    ON CONFLICT (ckey) DO UPDATE SET company=$2,
      emp=COALESCE($3, mc_size.emp), emp_text=COALESCE($4, mc_size.emp_text), emp_src=COALESCE($5, mc_size.emp_src), emp_url=COALESCE($6, mc_size.emp_url),
      emp_at=CASE WHEN $3::int IS NOT NULL THEN now() ELSE mc_size.emp_at END,
      hires=COALESCE($7, mc_size.hires), hires_text=COALESCE($8, mc_size.hires_text), hires_year=COALESCE($9, mc_size.hires_year), hires_kind=COALESCE($10, mc_size.hires_kind),
      hires_src=COALESCE($11, mc_size.hires_src), hires_url=COALESCE($12, mc_size.hires_url), hires_at=CASE WHEN $7::int IS NOT NULL THEN now() ELSE mc_size.hires_at END,
      tried=$13, tries=COALESCE(mc_size.tries,0)+1, v=$14, at=now(), next_at=$15`,
  [ckey, company, e ? e.n : null, e ? String(e.text || `${e.n}名`).slice(0, 60) : null, e ? String(e.src || "").slice(0, 80) : null, e ? String(e.url || "").slice(0, 400) : null,
    h ? h.n : null, h ? String(h.text || "").slice(0, 120) : null, h ? String(h.year || "").slice(0, 20) : null, h ? String(h.kind || "").slice(0, 30) : null,
    h ? String(h.src || "").slice(0, 80) : null, h ? String(h.url || "").slice(0, 400) : null,
    JSON.stringify({ tried: r.tried || [], by: by || "auto", at: new Date().toISOString() }), SIZE_V, next]);
  await applySize({ ckeys: [ckey] });
}
// 従業員数は、ICP（mcicp.js queueOut・mccuts.js の配った会社の確かめ・db.js のリスト管理の対象外）が読む research.employees に写す。
//   research に値がある会社は触らない（企業調査が自分で見つけた値を上書きしない）。出どころは empBy・empUrl・empAt に残す。
//   企業調査が後から research を書き直したときは、mcplay.js の researchOne がここをもう一度呼ぶ（値が消えないように）。
//   採用人数は research には写さない（research.headcount は「今の募集と確かめた」印があるときだけ読まれるため）。
//   切り口の採用人数の推定（mccall.js の HIRE_EST）が mc_size.hires を直に読む
export async function applySize({ ckeys = null, leadIds = null } = {}) {
  await ensureSize();
  const w = ckeys ? `c.seg->>'ckey' = ANY($1::text[])` : leadIds ? `c.id = ANY($1::int[])` : "TRUE";
  const args = ckeys ? [ckeys] : leadIds ? [leadIds] : [];
  const a = await P().query(`UPDATE mc_call_leads c SET research = COALESCE(c.research, '{}'::jsonb) || jsonb_build_object('employees', s.emp_text, 'empBy', s.emp_src, 'empUrl', s.emp_url, 'empAt', s.emp_at)
    FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND ${w} AND s.emp IS NOT NULL AND COALESCE(c.research->>'employees', '') = ''`, args);
  return { emp: a.rowCount };
}

// ───── 調べる会社を選ぶ ─────
//   かけるリスト（切り口と同じ範囲）で、従業員数か採用人数が分からない会社。担当のいる会社 → 今日かけるリスト → そのほか の順
const EMP_SRC = `COALESCE(NULLIF(c.data->>'numberOfEmployees',''), NULLIF(c.data->>'従業員数',''), NULLIF(c.data->>'NumberOfEmployees',''), NULLIF(c.research->>'employees',''),
  CASE WHEN c.src = 'bales' THEN (SELECT COALESCE(NULLIF(b.data->>'numberOfEmployees',''), NULLIF(b.data->>'従業員数','')) FROM mochica_bales_rows b
    WHERE b.list_key = split_part(c.src_key, '|', 1) AND b.row_key = split_part(c.src_key, '|', 2) LIMIT 1) END)`;
//   採用人数が分かっているか：聞いた数 → SF → 切り口の推定（HIRE_EST。mc_size 自身も入る）。HIRE_EST は使うときに読む（mccall.js を先に読まないため）
const hiresSrc = (est) => `COALESCE(NULLIF(c.hearing->>'target',''), NULLIF(c.xd->>'hiresSf',''), (${est})::text)`;
export async function pickCompanies(n = 40) {
  await ensureSize();
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow } = await import("./mccuts.js");
  const { HIRE_EST } = await import("./mccall.js");
  await cutsEnsureFlow();
  const ids = await cutsScope();
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '120s'");
    const r = await cl.query(`SELECT DISTINCT ON (k) * FROM (
        SELECT c.seg->>'ckey' AS k, c.company, c.info->>'web' AS web, c.research->>'site' AS rsite, (${EMP_SRC}) AS emp_now, (${hiresSrc(HIRE_EST)}) AS hires_now,
          (SELECT m.data->>'url' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed') AS mynavi_url,
          (SELECT w.data->>'site' FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey') AS wsite,
          (SELECT w.data->>'employees' FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey') AS wemp,
          (SELECT im.state->'evidence'->'会社データ'->>'従業員数' FROM mc_intent_media im WHERE im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> '') AS memp,
          (SELECT im.url FROM mc_intent_media im WHERE im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> '') AS murl,
          (SELECT m.data->>'plannedHires' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed') AS mplanned,
          CASE WHEN (${WHO}) IS NOT NULL THEN 0 WHEN c.list_id = 7 THEN 1 ELSE 2 END AS pri, c.id
        FROM mc_call_leads c
        WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2
          AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND s.next_at > now())) x
      WHERE emp_now IS NULL OR hires_now IS NULL
      ORDER BY k, pri, id`, [ids]);
    await cl.query("COMMIT");
    return r.rows.sort((a, b) => a.pri - b.pri || a.id - b.id).slice(0, n);
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
// 選んだ行 → researchSize に渡す形（DB にもうある値は「持っている値」として渡し、通信しないで済ませる）
export function targetOf(r) {
  //   n:-1 ＝ 元の行・企業調査などで分かっている（ここでは調べない・保存もしない）
  const have = { emp: r.emp_now ? { n: -1 } : null, hires: r.hires_now ? { n: -1 } : null };
  const pre = {};
  const me = r.memp && toInt(String(r.memp).replace(/[^0-9,]/g, ""));
  if (!r.emp_now && me) pre.emp = { n: me, src: "マイナビの企業ページ（会社データ）", url: r.murl || "" };
  const we = r.wemp && toInt(String(r.wemp).replace(/[^0-9,]/g, ""));
  if (!r.emp_now && !pre.emp && we) pre.emp = { n: we, src: "Web 調べ（公式サイトの会社概要）", url: r.wsite || "" };
  const mp = r.mplanned && plannedFromText(`募集人数 ${r.mplanned}`);
  if (!r.hires_now && mp) pre.hires = { n: mp.n, year: "", kind: "新卒・募集人数", src: "マイナビ（新卒）", url: r.mynavi_url || "" };
  return { ckey: r.k, company: r.company, site: r.web || r.rsite || r.wsite || "", mynaviUrl: r.mynavi_url || r.murl || "", have: { emp: have.emp || pre.emp || null, hires: have.hires || pre.hires || null }, pre };
}

// ───── 夜の窓で回す ─────
let _running = 0, _busy = new Set(), _queue = [], _last = null, _pumping = false, _pauseUntil = 0, _forceUntil = 0, _forceLeft = 0;
const _night = { done: 0, emp: 0, hires: 0, none: 0, key: "" };
async function nightCount() { return +(await P().query(`SELECT count(*)::int AS n FROM mc_size WHERE at >= $1 AND (tried->>'by') = 'auto'`, [nightSince()])).rows[0].n; }
async function one(t) {
  let out;
  let tm; const cap = new Promise((_, no) => { tm = setTimeout(() => no(new Error("時間切れ")), MAX_MS); });
  try { out = await Promise.race([researchSize(t), cap]); }
  catch (e) { out = { emp: null, hires: null, tried: [`打ち切り（${String(e.message).slice(0, 60)}）`] }; }
  finally { clearTimeout(tm); }
  //   DB にもうあった値（マイナビの会社データ・Web 調べ）は、通信せずに見つかった値として残す
  if (!out.emp && t.pre && t.pre.emp) out.emp = { ...t.pre.emp, text: `${t.pre.emp.n}名` };
  if (!out.hires && t.pre && t.pre.hires) out.hires = { ...t.pre.hires, text: `${t.pre.hires.n}名（${t.pre.hires.kind}・${t.pre.hires.src}）` };
  if (out.emp && out.emp.n < 0) out.emp = null;
  if (out.hires && out.hires.n < 0) out.hires = null;
  await saveSize(t.ckey, t.company, out, { by: "auto" });
  _night.done++; if (out.emp) _night.emp++; if (out.hires) _night.hires++; if (!out.emp && !out.hires) _night.none++;
  _last = { company: t.company, at: new Date().toISOString(), emp: out.emp ? out.emp.n : null, hires: out.hires ? out.hires.n : null };
}
export async function sizePump() {
  const forced = Date.now() < _forceUntil && _forceLeft > 0;
  if (killed() || (!inNight() && !forced)) { if (!forced) _queue = []; return; }
  if (_pumping || Date.now() < _pauseUntil || !P()) return;
  _pumping = true;
  try {
    const nk_ = nightSince().toISOString(); if (_night.key !== nk_) Object.assign(_night, { done: 0, emp: 0, hires: 0, none: 0, key: nk_ });
    if (!forced) { const n = await nightCount().catch(() => null); if (n == null || n >= DAILY) return; }
    let room = CONC - _running;
    while (room-- > 0) {
      if (forced && _forceLeft <= 0) return;
      if (!_queue.length) _queue = (await pickCompanies(60).catch((e) => { console.error("[mcsize] 調べる会社を選べませんでした", e.message); _pauseUntil = Date.now() + 10 * 60e3; return []; })).filter((x) => !_busy.has(x.k)).map(targetOf);
      const t = _queue.shift(); if (!t) return;
      if (_busy.has(t.ckey)) continue;
      _busy.add(t.ckey); _running++; if (forced) _forceLeft--;
      one(t).catch((e) => { _pauseUntil = Date.now() + 10 * 60e3; console.error("[mcsize] 保存できなかったので10分休みます", t.company, e.message); })
        .finally(() => { _busy.delete(t.ckey); _running--; setTimeout(() => sizePump().catch(() => {}), 300); });
    }
  } finally { _pumping = false; }
}
regNightJob("size", "従業員数・採用人数の調べ（出どころ付き）", () => ({ running: _running > 0,
  note: `この夜 ${_night.done}社（従業員数 ${_night.emp}・採用人数 ${_night.hires}・見つからない ${_night.none}）・同時 ${CONC}社・1晩の上限 ${DAILY}社${_last ? `・最後 ${_last.company}` : ""}${killed() ? "・MCCALL_SIZE=0 で止めています" : ""}` }));
let _started = false;
export function startSize() {
  if (_started || killed()) return; _started = true;
  onNightTick(() => sizePump());
  setTimeout(() => ensureSize().catch((e) => console.error("[mcsize] 表を作れませんでした", e.message)), 50e3);
}

// ───── 数え（管理者）：かけるリストで、ICP が読める従業員数・採用人数がどれだけ埋まったか ─────
let _memo = { at: 0, v: null };
export async function sizeStats({ fresh = false, emp = 100, hires = 6 } = {}) {
  if (!fresh && _memo.v && Date.now() - _memo.at < 10 * 60e3 && _memo.v.rule.emp === emp && _memo.v.rule.hires === hires) return _memo.v;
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
        EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey') AS tried
      FROM mc_call_leads c
      WHERE ${[...BASE, callableSql()].join(" AND ")}`, [ids])).rows;
    await cl.query("COMMIT");
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
  const { empSmall99 } = await import("./mcicp.js");
  //   従業員数の判定：帯の書き方（「50～100人未満」など）は下の数で見る
  const eNum = (v) => { const s = nk(v).replace(/[〜~]/g, "～").replace(/[,，]/g, ""); const m = s.match(/^(\d+)/) || s.match(/(\d+)/); return m ? Number(m[1]) : null; };
  const hLo = { "1〜2名": 1, "3〜5名": 3, "6〜10名": 6, "11〜20名": 11, "21名以上": 21, "21〜50名": 21, "51名以上": 51 };
  const hNum = (v) => { if (v == null || v === "") return null; if (hLo[v] != null) return hLo[v]; const m = nk(v).match(/(\d+)/); return m ? Number(m[1]) : null; };
  const t = { n: 0, emp: 0, hires: 0, both: 0, tried: 0, icpIn: 0, icpOut: 0, icpUnk: 0, empOut: 0, hiresOut: 0 };
  const a = { n: 0, emp: 0, hires: 0, icpIn: 0, icpOut: 0, icpUnk: 0 };
  for (const r of rows) {
    const en = r.e ? eNum(r.e) : null, hn = hNum(r.h);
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
  const v = { ok: true, at: new Date().toISOString(), rule: { emp, hires }, all: t, assigned: a,
    rate: { emp: t.n ? t.emp / t.n : 0, hires: t.n ? t.hires / t.n : 0 }, size: prog, empBySrc: bySrc,
    note: "all＝かけるリストの会社（切り口・充足率と同じ範囲）。assigned＝そのうち担当がいる会社。emp＝ICP が読む従業員数がある（元の行の列か企業調査）。hires＝採用人数が分かる（聞いた数・SF・推定）。icpOut＝どちらかが条件を下回る、icpIn＝両方満たす、icpUnk＝外れはしないが分からない値がある" };
  _memo = { at: Date.now(), v }; return v;
}

export function registerMcSize(app, { adminOnly }) {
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
