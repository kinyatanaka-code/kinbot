// 社名変更の調べ：電話かメールが同じなのに社名が違う会社の中から、「社名が変わっただけの同じ会社」を見つける（2026-12-24 福井さん）
//
// なぜ作ったか：
//   福井さん「同じメールアドレスおよび電話番号で異なる社名登録の企業群を、全件社名変更の有無を調べて最新のものにして」。
//   電話が同じ会社には、親子会社・グループ・支店・登録の誤りも混ざっている。名前の形や推測で決めると、別の会社の社名に書き換えてしまう。
//   国税庁の法人番号公表サイトには、法人ごとの変更履歴（前の商号と変わった日）が出ているので、それに載っているものだけを「社名変更」とする。
//
// どう調べるか：
//   ① 電話の末尾10けたかメールが同じで、社名が2つ以上ある組を集める（会社名の書き方の違いは同じ社名とみなす）
//   ② 組の中の社名を、取り込み済みの国税庁の全件データ（mc_houjin。今の登記の名前だけが入っている）と突き合わせる
//   ③ 今の登記に見つかった会社の変更履歴のページを1社ずつ読み、同じ組の別の社名が「前の商号」に載っていれば、社名変更と決める
//   ・公開のページを1秒あまりに1社の速さで順に読む（一度に多く読まない）。読んだ結果は mc_houjin_hist に残し、同じ会社は読み直さない
//   ・途中で止まっても（再起動など）、もう一度動かせば続きから読む。続けて読めないときは止まる
//   ・AI・お金のかかるサービスは使わない。このファイルは社名を書き換えない（調べるだけ）
//
// 決めないもの（人が見る）：
//   split   … 前の商号が、今も別の法人として登記にある（持株会社になって、事業を同じ名前の新しい会社に移した形）。書き換えると別の会社になる
//   holding … 新しい名前だけが「ホールディングス」。事業は別の子会社に移っていることが多い
//   merged  … 社名変更ではなく、合併で無くなった会社
//   many    … 前の商号が同じ会社が2つ以上見つかった
//   place   … 法人格の無い名前（「明和病院」「ホンダカーズ〇〇」など）。運営する法人の名前が変わっただけで、病院名・店名は今もそのままのことが多い
import { dbPool } from "./db.js";
import { inNight } from "./mcnight.js";
import { normName, normPhone, normAddress, nfkc, foldText } from "./mcnorm.js";
import { companyRelation } from "./mcmodel_company.js";
import { rowSkipKind } from "./mcrebuild.js";
import { matchHoujin } from "./mcentity.js";
import { ensureHoujinTables, withSeen, lookKey } from "./mchoujin.js";

const P = () => dbPool();
const HIST = "mc_houjin_hist";
const PAGE = "https://www.houjin-bangou.nta.go.jp/henkorireki-johoto.html?selHouzinNo=";
const UA = "Mozilla/5.0 (compatible; history-reader/1.0)";   // 外のサイトへの名乗りに、社内の名前・プロジェクト名は入れない
const GAP_MS = Number(process.env.MC_RENAME_GAP_MS || 1100);   // 1社ごとに空ける時間
const HIST_DAYS = 60;      // この日数より古い控えは読み直す
const CAND_MAX = 3;        // 同じ名前の法人が同じ県にこの数より多いときは、どれか決められないので読まない
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MERGE_LEGAL = /(株式会社|有限会社|合同会社|合資会社|合名会社)$/;   // 後株のとき、終わりの法人格を外して比べる
// 法人の名前と言える形か：株式会社などの法人格があるか、組合・基金のように名前そのものが法人を表すもの
const FORM = /(組合|連合会|企業団|基金|公社|公庫|機構)(?![^\s]*(店|病院|園))/;
const hasForm = (n) => !!n.cls || FORM.test(nfkc(n.body));
const HD = /(ホールディングス|ホールディング|ホルディングス|HD|HOLDINGS?)$/i;

// ---- 変更履歴のページを読む（DB・通信なし）----
const text = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/[ \t\r\n]+/g, " ").trim();
/** 「令和5年10月3日」→ "2023-10-03"。読めなければ "" */
export function eraDate(v) {
  const m = nfkc(v).match(/(令和|平成|昭和)(元|\d+)年(\d+)月(\d+)日/); if (!m) return "";
  const y = { 令和: 2018, 平成: 1988, 昭和: 1925 }[m[1]] + (m[2] === "元" ? 1 : Number(m[2]));
  return `${y}-${String(m[3]).padStart(2, "0")}-${String(m[4]).padStart(2, "0")}`;
}
/** ページの HTML → { no, name（今の商号）, closed, olds:[{ name, at }]（前の商号・新しい順）, merged:[{ name, no, at }] }。番号の違う・形の違うページは null */
export function parseHistory(html, no) {
  const h = String(html || "");
  const dd = (label) => { const m = h.match(new RegExp(`<dt>\\s*${label}\\s*</dt>\\s*<dd[^>]*>([\\s\\S]*?)</dd>`)); return m ? text(m[1].replace(/<div class="furigana">[\s\S]*?<\/div>/g, "")) : ""; };
  if (dd("法人番号") !== String(no) || !dd("商号又は名称")) return null;
  const olds = [], merged = []; let closed = "";
  const at0 = h.indexOf('class="corpHistory1'); const body = at0 >= 0 ? h.slice(at0) : "";
  for (const li of body.split(/<li class="corpHistoryLayout"/).slice(1)) {
    const f = {};
    for (const m of li.matchAll(/<span class="title[^"]*">([\s\S]*?)<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/g)) f[text(m[1])] = m[2];
    const why = text(f["変更の事由"]), at = eraDate(text(f["事由発生年月日"]));
    if (/商号又は名称の変更/.test(why)) { const name = text(String(f["旧情報"] || "").replace(/<div class="furigana">[\s\S]*?<\/div>/g, "")); if (name && name.length <= 150) olds.push({ name, at }); }
    else if (/閉鎖|解散|清算/.test(why) && !closed) closed = at || why.slice(0, 30);
    // 合併した相手は「（日付）（住所）（社名）（番号）を合併」と切れ目なく書かれているので、住所ごと置いて、比べるときに終わりの一致で見る
    if (/合併/.test(why)) for (const m of nfkc(text(li)).matchAll(/([^\s()]{2,200})\((\d{13})\)を合併/g)) merged.push({ name: m[1], no: m[2], at });
  }
  return { no: String(no), name: dd("商号又は名称"), closed, olds, merged };
}

// ---- 組を集めて、どの法人の履歴を読むかを決める（DB・通信なし）----
const telKey = (v) => { const p = normPhone(v); return p && p.key ? p.key : ""; };
const mailKey = (v) => { const s = String(v || "").trim().toLowerCase(); return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s) ? s : ""; };
/**
 * rows＝[{ l, k, co, tel, mail, addr }] → 組の一覧 [{ key, kind: "tel"|"mail", names: [{ co, n（normName）, rows: [行の位置] }] }]
 * 書き方の違い（companyRelation が same・1字違い）だけの組は返さない
 */
export function buildGroups(rows) {
  const by = new Map();
  const put = (key, i) => { if (!key) return; let a = by.get(key); if (!a) by.set(key, a = []); a.push(i); };
  rows.forEach((r, i) => {
    if (rowSkipKind(r.co)) return;   // 自社・テスト・社名の無い行は見ない
    r.n = normName(r.co); if (!r.n.usable) return;
    const t = telKey(r.tel), m = mailKey(r.mail);
    if (t) put("t" + t, i); if (m) put("m" + m, i);
  });
  const out = [];
  for (const [key, idx] of by) {
    if (idx.length < 2) continue;
    const names = new Map();
    for (const i of idx) { const n = rows[i].n; const x = names.get(n.full); if (x) x.rows.push(i); else names.set(n.full, { co: rows[i].co, n, rows: [i] }); }
    if (names.size < 2) continue;
    const list = [...names.values()];
    const differ = list.some((a, i) => list.slice(i + 1).some((b) => { const r = companyRelation(a.co, b.co); return !(r.kind === "same" || r.near); }));
    if (differ) out.push({ key, kind: key[0] === "t" ? "tel" : "mail", names: list });
  }
  return out;
}
/** 社名の付け足し（支店名など）を外しても登記に合うかを見る。返り値は matchHoujin の答え＋候補の番号 */
export function lookName(rows, x, idx) {
  let best = null;
  for (const i of x.rows.slice(0, 5)) {
    const r = rows[i], m = matchHoujin(x.n, normAddress(r.addr || ""), normPhone(r.tel || ""), idx);
    if (m.st === "ok") { const sure = /都道府県|市区町村|市外局番/.test(m.how) && !/法人格が違う|ふりがな/.test(m.how); if (!best || best.st !== "ok" || (sure && !best.sure)) best = { st: "ok", sure, nos: [m.h.no], h: m.h }; if (sure) break; }
    else if (!best) {
      let c = m.st === "none" ? [] : (idx.byKey.get(x.n.full) || idx.byKey.get(x.n.core) || []).filter((h) => !h.closeDate && (!x.n.cls || !h.cls || h.cls === x.n.cls));
      const p = normPhone(r.tel || ""), a = normAddress(r.addr || ""), prefs = a.pref ? [a.pref] : p && p.kind === "fixed" ? p.prefs || [] : [];
      if (prefs.length && c.some((h) => prefs.includes(h.pref))) c = c.filter((h) => prefs.includes(h.pref));
      best = { st: m.st, sure: false, nos: c.length <= CAND_MAX ? c.map((h) => h.no) : [], n: c.length };
    }
  }
  return best || { st: "none", sure: false, nos: [] };
}
/** 履歴を読む法人の番号：同じ組に「今の登記に確かには見つからない別の社名」がある会社だけ（両方とも登記にあるなら、社名変更ではない） */
export function numbersToRead(rows, groups, idx) {
  const memo = new Map(), nos = new Set();
  const look = (x) => { const k = `${x.n.full}|${x.n.cls}|${x.rows[0]}`; if (!memo.has(k)) memo.set(k, lookName(rows, x, idx)); return memo.get(k); };
  for (const g of groups) {
    g.look = g.names.map(look);
    g.look.forEach((l, i) => { if (l.nos.length && g.look.some((o, j) => j !== i && !o.sure)) for (const n of l.nos) nos.add(n); });
  }
  return nos;
}
/**
 * 履歴と突き合わせて決める。hist＝Map(番号→parseHistory の形)、nowNames＝今も開いている法人の鍵を引く idx
 * 返り値 [{ st, old（前の社名）, now, no, at, key, kind, rows:[行の位置], site }]。st は "ok"（社名変更）か、上に書いた「決めないもの」
 */
export function judgeRenames(rows, groups, hist) {
  const out = new Map();
  for (const g of groups) {
    const nos = new Set(); g.look.forEach((l) => l.nos.forEach((n) => nos.add(n)));
    g.names.forEach((x, i) => {
      const hit = [], mg = [];
      for (const no of nos) {
        const h = hist.get(no); if (!h) continue;
        const cur = normName(h.name);
        if (cur.core === x.n.core || cur.full === x.n.full) continue;   // 今の名前と同じ（法人格だけの違いも含む）
        const o = h.olds.find((e) => { const n = normName(e.name); return (n.full === x.n.full || n.full === x.n.core) && x.rows.some((r) => !rows[r].n.cls || !n.cls || n.cls === rows[r].n.cls); });
        if (o) hit.push({ h, at: o.at, old: o.name, cls: normName(o.name).cls });
        else if (x.n.core.length >= 3 && h.merged.some((e) => { const t = foldText(e.name.replace(MERGE_LEGAL, "")); return t.endsWith(x.n.full) || t.endsWith(x.n.core); })) mg.push({ h, at: "", old: x.co });
      }
      const pick = hit[0] || mg[0]; if (!pick) return;
      const st0 = !hit.length ? "merged" : new Set(hit.map((z) => z.h.no)).size > 1 ? "many" : pick.h.closed ? "merged"
        : g.look[i].sure && !g.look[i].nos.includes(pick.h.no) ? "split" : HD.test(nfkc(normName(pick.h.name).body)) && !HD.test(nfkc(x.n.body)) ? "holding" : "ok";
      for (const r of x.rows) {
        // 組の中では「明和病院」と「医療法人明和病院」を同じ社名として扱っているので、法人格は行ごとに見る
        const rn = rows[r].n; if (pick.cls && rn.cls && pick.cls !== rn.cls) continue;
        const st = st0 === "ok" && !hasForm(rn) ? "place" : st0;
        const id = `${rows[r].l}\u0000${rows[r].k}`; const was = out.get(id);
        if (was && (was.st === "ok" || st !== "ok")) { if (was.st === "ok" && st === "ok" && was.no !== pick.h.no) was.st = "many"; continue; }
        out.set(id, { st, i: r, l: rows[r].l, k: rows[r].k, co: rows[r].co, old: pick.old, now: newLabel(pick.h.name, rn), no: pick.h.no, at: pick.at, key: g.key, kind: g.kind });
      }
    });
  }
  return [...out.values()];
}
/** 書き込む社名：今の商号（全角英数字は半角にそろえる）＋元の付け足し（支店名など）。付け足しが今の商号に入っていれば足さない */
export function newLabel(name, n) {
  const s = nfkc(name).replace(/\s*\(外字が含まれています。?\)/g, "").trim();   // 国税庁の注記は社名ではない
  const site = n && n.site ? n.site.label.replace(/^[\s\/・,、\-|]+/, "") : "";   // 「株式会社〇〇/総務部」の区切りの記号は残さない
  return site && !s.includes(site) ? `${s} ${restore(n.display, site)}` : s;
}
const restore = (display, lower) => { const i = display.toLowerCase().indexOf(lower); return i >= 0 ? display.slice(i, i + lower.length) : lower; };

// ---- DB ----
let _tables = null;
export function ensureRenameTables() {
  if (!_tables) _tables = (async () => {
    await ensureHoujinTables();
    await P().query(`CREATE TABLE IF NOT EXISTS ${HIST} (no TEXT PRIMARY KEY, name TEXT, closed TEXT, olds JSONB, merged JSONB, ok BOOLEAN NOT NULL DEFAULT true, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}
/** 電話かメールが、社名の違うほかの行と同じ行だけを読む（30万行を全部メモリに載せないため、しぼり込みは DB でする） */
async function loadRows() {
  const co = `COALESCE(NULLIF(r.data->>'companyName',''), NULLIF(r.data->>'company_name',''), NULLIF(r.data->>'会社情報：会社名',''), '')`;
  return (await P().query(`WITH b AS (
      SELECT r.list_key AS l, r.row_key AS k, ${co} AS co,
        COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), NULLIF(r.data->>'会社情報：電話',''), '') AS tel,
        lower(btrim(COALESCE(NULLIF(r.data->>'email',''), NULLIF(r.data->>'担当者情報：メール',''), ''))) AS mail,
        COALESCE(NULLIF(r.data->>'companyAddress',''), NULLIF(r.data->>'住所',''), NULLIF(r.data->>'所在地',''), NULLIF(r.data->>'本社所在地',''), NULLIF(r.data->>'address',''), NULLIF(r.data->>'都道府県',''), '') AS addr
      FROM mochica_bales_rows r JOIN mochica_bales_lists x ON x.list_key = r.list_key AND x.run_at = r.run_at
      WHERE x.status IS DISTINCT FROM 'running' AND r.dup_of IS NULL),
    c AS (SELECT b.*, right(regexp_replace(b.tel, '\\D', '', 'g'), 10) AS td FROM b WHERE b.co <> ''),
    t AS (SELECT td FROM c WHERE length(td) >= 9 GROUP BY td HAVING min(co) <> max(co)),
    m AS (SELECT mail FROM c WHERE mail LIKE '%@%' GROUP BY mail HAVING min(co) <> max(co))
    SELECT c.l, c.k, c.co, c.tel, c.mail, c.addr FROM c WHERE c.td IN (SELECT td FROM t) OR c.mail IN (SELECT mail FROM m)`)).rows;
}
/** 組に出てくる社名の法人だけを mc_houjin から引く */
async function loadIndex(groups) {
  const keys = new Set(); for (const g of groups) for (const x of g.names) { keys.add(x.n.full); keys.add(x.n.core); }
  const byKey = new Map(), all = [...keys];
  for (let i = 0; i < all.length; i += 5000) {
    const rs = (await P().query(`SELECT no, name, kind, pref, city, close_date AS "closeDate", nkey, cls FROM mc_houjin WHERE nkey = ANY($1::text[])`, [all.slice(i, i + 5000)])).rows;
    for (const h of rs) { let a = byKey.get(h.nkey); if (!a) byKey.set(h.nkey, a = []); a.push(h); }
  }
  return { byKey, byKana: new Map() };
}

const _st = { running: false, step: "", note: "", at: null, error: "", groups: 0, want: 0, have: 0, read: 0, miss: 0 };
let _stop = false, _plan = null;
export const renameProgress = () => ({ ..._st });
async function makePlan() {
  const rows = await loadRows(); await new Promise((r) => setImmediate(r));
  //   取り込みのあとに来た社名は、法人番号の表（候補だけにしぼってある。mchoujin.js）とまだ突き合わせていない。登記に無いと読み違えないよう、その社名のある組は次の取り込みまで見ない
  const { out } = await withSeen(async (seen) => {
  const known = (i) => !seen || seen.has(lookKey(rows[i].n, normAddress(rows[i].addr || ""), normPhone(rows[i].tel || "")));
  const groups = buildGroups(rows).filter((g) => g.names.every((x) => x.rows.slice(0, 5).every(known))); await new Promise((r) => setImmediate(r));
  return { groups, idx: await loadIndex(groups) }; });
  const { groups, idx } = out;
  const nos = numbersToRead(rows, groups, idx);
  return (_plan = { rows, groups, nos, at: Date.now() });
}
async function loadHist(nos) {
  const m = new Map(), a = [...nos];
  for (let i = 0; i < a.length; i += 5000) for (const h of (await P().query(`SELECT no, name, closed, olds, merged FROM ${HIST} WHERE ok AND no = ANY($1::text[])`, [a.slice(i, i + 5000)])).rows)
    m.set(h.no, { ...h, closed: h.closed || "", olds: h.olds || [], merged: h.merged || [] });
  return m;
}
/** 履歴を読む（続きから）。fetchPage は試験で差し替える */
export async function runRenameScan({ max = 0, gap = GAP_MS, fetchPage = null } = {}) {
  if (_st.running) return { done: false, note: "いま動いています" };
  Object.assign(_st, { running: true, step: "同じ電話・メールの組を集める", note: "", at: new Date().toISOString(), error: "", groups: 0, want: 0, have: 0, read: 0, miss: 0 }); _stop = false;
  const get = fetchPage || (async (no) => { const r = await fetch(PAGE + no, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30e3) }); if (!r.ok) throw new Error(`国税庁のページを読めません（${r.status}）`); return r.text(); });
  try {
    await ensureRenameTables();
    const plan = await makePlan();
    _st.groups = plan.groups.length; _st.want = plan.nos.size;
    const have = new Set((await P().query(`SELECT no FROM ${HIST} WHERE at > now() - make_interval(days => $1)`, [HIST_DAYS])).rows.map((r) => r.no));
    let todo = [...plan.nos].filter((n) => !have.has(n)); _st.have = plan.nos.size - todo.length;
    if (max > 0) todo = todo.slice(0, max);
    _st.step = "変更履歴を読む"; let bad = 0;
    for (const no of todo) {
      if (_stop) { _st.note = "止めました（もう一度動かすと続きから読みます）"; break; }
      const t0 = Date.now();
      try {
        const h = parseHistory(await get(no), no);
        await P().query(`INSERT INTO ${HIST} (no, name, closed, olds, merged, ok, at) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,now())
          ON CONFLICT (no) DO UPDATE SET name=EXCLUDED.name, closed=EXCLUDED.closed, olds=EXCLUDED.olds, merged=EXCLUDED.merged, ok=EXCLUDED.ok, at=now()`,
          [no, h ? h.name : null, h ? h.closed : null, JSON.stringify(h ? h.olds : []), JSON.stringify(h ? h.merged : []), !!h]);
        if (h) _st.read++; else _st.miss++; bad = 0;
      } catch (e) {
        bad++; _st.error = String(e && e.message || e).slice(0, 200);
        if (bad >= 5) throw new Error(`続けて読めないので止めました：${_st.error}`);   // 相手が困っているかもしれないので、続けて読みに行かない
        await sleep(gap * 5);
      }
      const left = gap - (Date.now() - t0); if (left > 0) await sleep(left);
    }
    _st.step = "完了"; _st.note = _st.note || `履歴を ${_st.read.toLocaleString()}社 読みました`;
    console.log(`[mcrename] ${_st.note}`);
    return { done: !_stop, ...renameProgress(), running: false };
  } catch (e) {
    _st.error = String(e && e.message || e).slice(0, 200); _st.note = `止まりました（${_st.step}）：${_st.error}`; console.warn("[mcrename]", _st.note);
    return { done: false, note: _st.note };
  } finally { _st.running = false; }
}
/** 結果：種類ごとの数と一覧。まだ読んでいない法人の数（left）も返す（全部読む前の数字を結論にしないため） */
export async function renameReport({ st = "", limit = 200, offset = 0, fresh = false } = {}) {
  await ensureRenameTables();
  const plan = !fresh && _plan && Date.now() - _plan.at < 30 * 60e3 ? _plan : await makePlan();
  const hist = await loadHist(plan.nos), items = judgeRenames(plan.rows, plan.groups, hist);
  const tally = {}, pairs = {}, gs = {};
  for (const x of items) { tally[x.st] = (tally[x.st] || 0) + 1; (pairs[x.st] ||= new Set()).add(`${normName(x.old).full}|${x.no}`); (gs[x.st] ||= new Set()).add(x.key); }
  const hitKeys = new Set(items.map((x) => x.key));
  // 決まらなかった組の内わけ（なぜ分からないか）
  const rest = { bothNow: 0, noneNow: 0, noRecord: 0 };
  for (const g of plan.groups) {
    if (hitKeys.has(g.key)) continue;
    if (g.look.every((l) => l.sure)) rest.bothNow++;            // どの社名も、今の登記にある別々の法人
    else if (!g.look.some((l) => l.nos.length)) rest.noneNow++;   // どの社名も、今の登記から1つに決められない
    else rest.noRecord++;                                         // 履歴を読んだが、前の商号としては載っていない
  }
  const list = items.filter((x) => !st || x.st === st).sort((a, b) => (a.no < b.no ? -1 : a.no > b.no ? 1 : a.co < b.co ? -1 : 1));
  return { groups: plan.groups.length, tel: plan.groups.filter((g) => g.kind === "tel").length, mail: plan.groups.filter((g) => g.kind === "mail").length, rows: plan.rows.length, want: plan.nos.size, have: hist.size, left: plan.nos.size - hist.size,
    byRows: tally, byCompanies: Object.fromEntries(Object.entries(pairs).map(([k, v]) => [k, v.size])), byGroups: Object.fromEntries(Object.entries(gs).map(([k, v]) => [k, v.size])), rest,
    total: list.length, items: list.slice(offset, offset + limit).map(({ i, ...x }) => x) };
}

/** 書き換え（mcrenamefix.js）に渡す：社名変更と決まった行の全部と、まだ読んでいない法人の数 */
export async function renameItems() { const r = await renameReport({ st: "ok", limit: 1e6, fresh: true }); return { items: r.items, left: r.left }; }
export const invalidateRenamePlan = () => { _plan = null; };

export function registerMcRename(app, { adminOnly }) {
  // 様子と結果（report=1 のとき。st＝ok・split・holding・merged・many でしぼる）
  app.get("/api/mccall/rename", adminOnly(async (req, res) => {
    const q = req.query || {};
    const report = q.report === "1" ? await renameReport({ st: String(q.st || ""), limit: Math.min(5000, Math.max(0, parseInt(q.limit, 10) || 0) || 200), offset: Math.max(0, parseInt(q.offset, 10) || 0), fresh: q.fresh === "1" }) : undefined;
    res.json({ ok: true, progress: renameProgress(), report });
  }));
  // 調べを始める（裏で動く）。組を集めるときに大きな表を1回読むので、夜の窓の外では force が要る
  app.post("/api/mccall/rename/scan", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (b.stop) { _stop = true; return res.json({ ok: true, note: "次の1社で止めます", progress: renameProgress() }); }
    if (_st.running) return res.json({ ok: true, started: false, progress: renameProgress() });
    if (!inNight() && b.force !== true) return res.status(409).json({ error: "昼のあいだは動かしません（今すぐ動かすなら force を付けてください）", night: true, canForce: true });
    runRenameScan({ max: Math.max(0, parseInt(b.max, 10) || 0) }).catch(() => {});
    res.json({ ok: true, started: true, note: "裏で調べ始めました" });
  }));
}
