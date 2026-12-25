// 会社データの新しいモデル（2026-12-14 オーナー「会社データを、ちゃんとした正規化の処理と正規化ルールに従ってきれいにする」）
//
// なぜ作ったか：
//   段階2（mccompany.js）は「会社名・電話・ドメインのどれかが合えば同じ会社」でまとめ、電話だけが同じで社名の違う2社を「電話が同じ」で結んでいた。
//   そのため1つの電話番号に何社も付き、架電画面で同じ番号に別の会社としてかけてしまう。支店・親子・グループも名前の形だけで見分けていた。
//   ここでは正規化のルール（mcnorm.js）と国の法人番号（mchoujin.js）で法人を決め、次の形にそろえる：
//     法人（法人番号で一意）→ 事業所（本社・支店・営業所・病院・工場・部署。住所と電話を持つ）→ 電話番号（1番号は1事業所＝1法人だけ）→ リードの行
//   同じ法人の支店どうしは関係ではなく、同じ法人の別の事業所。グループ・親子・持株会社・合併の承継は、法人どうしの関係として別の表に持つ。
//
// 段階のルール（列を足す→両方に書く→新旧を比べる→フラグで読み先を切り替える→古い読み方を消す）の「新旧を比べる」まで：
//   ・新しい表に夜の窓で書き（いまは管理者が手で動かす。夜の自動は MCCALL_ENTITY_AUTO=1 のときだけ）、段階2の表（mc_company・mc_company_row・mc_company_rel）はそのまま。読み先は切り替えない（架電画面はまだ段階2を読む）。
//   ・数字は check=normalize（mochicall_rebuild_check）で返す。重い組み立ては夜の窓（21:00〜翌7:00）だけ。AI・お金のかかるサービスは使わない。
//
// 置き場所（同じものを別の列・変数に写さない）：
//   mc_corp       … 法人（番号・法人番号〔一意〕・代表の行・突き合わせ方・なくなった日と移った先）。名前は法人番号があれば mc_houjin、無ければ代表の行から読む
//   mc_site       … 事業所（法人・見分ける鍵・名前・種類・都道府県・市区町村）。法人の代表の場所は鍵が ""
//   mc_site_row   … 行の番号 → 事業所（法人は事業所から辿る）
//   mc_phone      … 電話番号 → 事業所（主キーが電話番号＝1番号は1事業所だけ）・種類・持ち主の決め方
//   mc_phone_drop … 「この番号は〇〇社のもの」として、その行の会社から外した番号（行のデータは消さない。架電画面ではその会社にその番号を出さない）
//   mc_phone_open … 持ち主を決めきれない番号と候補の法人（架電でつながったときに、架電画面で候補の社名を1タップして決める。2026-12-24 オーナー）
//   mc_phone_pick … 人が決めた番号の持ち主（だれが・いつ・どの会社に）。組み立て直しでも、いちばん強い根拠として使う。消さない
//   mc_corp_rel   … 法人どうしの関係（向きつき parent→child・種類・出どころ・確からしさ）。手で確かめたもの（src=manual）は夜に消さない
//   作った晩の数字は mc_rebuild_check の id=3。
import { createHmac, randomBytes } from "node:crypto";
import { dbPool, mcBalesMainKey } from "./db.js";
import { inNight, nightKey, nightRefuse, onNightTick, regNightJob } from "./mcnight.js";
import { normName, normPhone, normDomain, normAddress, nfkc, foldText, RULES_SUMMARY } from "./mcnorm.js";
import { corpRelation, oldNames, shareWord, clsDiffer, clsGroup, placeSet } from "./mccorprel.js";
import { rowSkipKind } from "./mcrebuild.js";
import { isPlaceholderName } from "./mcmodel_company.js";
import { assignCompanyIds } from "./mccompany.js";
import { edinetRels, edinetState } from "./mcedinet.js";
import { matchHoujin, withSeen, ensureHoujinTables, houjinMeta, houjinProgress, houjinSettledTonight, houjinDisabled, KIND_LABEL } from "./mchoujin.js";

export { matchHoujin };   // 法人番号の突き合わせは mchoujin.js（取り込みのしぼり込みと同じ1か所）。前からここを読んでいる mcrename.js のために残す
const P = () => dbPool();
const CHK = "mc_rebuild_check";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setImmediate(r));

// 架電の結果・コメントで「この番号はこの会社ではない」と分かる言葉
export const NEG_WORDS = "番号違|別会社|別の会社|違う会社|会社が違|番号が違|会社違";
const NEG_RE = new RegExp(NEG_WORDS);
// 持株会社の名前の終わり
//   比べる相手は foldText を通した名前（長音を捨て、小さいかなを大きくする）なので、言葉の方も同じように通しておく
const HD_RE = new RegExp(`(${["グループホールディングス", "ホールディングス", "ホールディング", "ホルディングス", "hd", "holdings"].map(foldText).join("|")})$`);
// 関係の種類と出どころ（画面・数字に出す言葉）
export const REL_KIND_LABEL = { holding: "持株会社と子会社", parent: "親会社と子会社", group: "グループ", alliance: "提携", successor: "合併・承継（承継した法人→なくなった法人）" };
export const REL_SRC_LABEL = { houjin: "法人番号データ", edinet: "EDINET", name: "社名の規則", phone: "社名の規則＋電話が同じ", domain: "社名の規則＋ドメインが同じ", manual: "手で確認" };
export const OWNER_HOW_LABEL = { only: "1社だけが使う", own: "自社（ネオキャリア）の番号", person: "電話で確かめた（架電画面）", callresult: "架電の結果（番号違い・別会社）", sf: "SF の取引先", group: "グループの代表番号（親会社・持株会社）", area: "市外局番と所在地", closed: "ほかの会社が閉鎖ずみ（法人番号データ）", rows: "行の数と新しさ" };
const DOMAIN_GROUP_MAX = 10;   // ドメインが同じ法人がこれより多いとき（信用金庫の shinkin.co.jp など）は、関係を作らない（組が増えすぎて役に立たない）
const MANY = 5;                // これ以上の法人が同じ番号を使うときは、代行・コールセンターの番号かもしれないので、行の数・市外局番では決めない

// 使わない行の種類。段階2の rowSkipKind は社名が1字の会社（「株式会社林」）を「社名が無い」とみなすので、法人格が書かれていれば社名のある行に戻す
//   （社名が無い行は電話だけでほかの会社に付くため、同じ番号の「医療法人林」と1社になっていた。2026-12-26 オーナーの決め「別の法人は1社にまとめない」）
//   伏せ字・見本（「株式会社○」「〇」「×」「A」「1」「様」「他」）は、今までどおり社名が無いとみなす
const ONE_CHAR = /^(?![〇様他某無不同各外何])[\p{Script=Han}\p{Script=Katakana}]$/u;
const skipKind = (co) => { const k = rowSkipKind(co); if (k !== "noname" || isPlaceholderName(co)) return k; const n = normName(co); return n.legal && ONE_CHAR.test(n.core) ? "" : k; };
const push = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, a = []); a.push(v); return a; };
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
// 1つの鍵に値が1つなら値のまま、2つ以上なら Set で持つ（ほとんどの電話・ドメインは1社だけなので、Set を作らずに済む）
const addMulti = (m, k, v) => { const e = m.get(k); if (e === undefined) m.set(k, v); else if (e instanceof Set) e.add(v); else if (e !== v) m.set(k, new Set([e, v])); };
const multiVals = (e) => (e instanceof Set ? [...e] : e === undefined ? [] : [e]);
const majority = (arr) => { const c = new Map(); let best = "", bn = 0; for (const v of arr) { if (!v) continue; const n = (c.get(v) || 0) + 1; c.set(v, n); if (n > bn) { best = v; bn = n; } } return best; };

/**
 * 行から法人・事業所・電話の持ち主・関係を組み立てる（DB なし）。
 * rows＝[{ id, co, tel, url, addr, neg（行の架電の結果に「番号違い・別会社」）, at（取り込んだ時刻 ms） }]（残す行を先に並べる。先の行が代表）
 * opt：houjin＝[mc_houjin の行]、negLogs＝[{ row（行の位置）, tel }]（MOCHICALL の架電の記録で番号違い・別会社）、
 *      sfRecs＝[{ company, phones }]（SF の取引先の索引。無ければ null）、picks＝[{ tel, i（決めたときの行の位置。無くなっていれば undefined）, no, core }]（人が決めた持ち主）、
 *      edinet＝[{ jcn（提出会社の法人番号）, name, addr, kind }]（有価証券報告書の関係会社）、seen＝法人番号と突き合わせずみの組（loadSeen）、oldCompanyOfRow＝(i)=>段階2の会社の番号（前の数を数えるだけ）
 */
export async function buildEntities(rows, opt = {}) {
  const t0 = Date.now(), N = rows.length;
  const st = {
    rows: N, named: 0, noName: 0, own: 0, test: 0,
    names: { withLegal: 0, pre: 0, post: 0, byLegal: {}, siteSplit: 0, siteByKind: {}, notes: 0, siteExamples: [], noteExamples: [] },
    phones: { rows: 0, valid: 0, invalid: 0, byKind: {}, invalidWhy: {}, ext: 0, fixed0: 0, others: 0, invalidExamples: [] },
    domains: { rows: 0, usable: 0, byKind: {} },
    address: { rows: 0, pref: 0, city: 0, prefByPhone: 0 },
  };
  // ---- ①② 行ごとの正規化と、法人番号の突き合わせ ----
  //   行ごとの値は「列の配列」で持つ（36万行それぞれに正規化の結果の入れ物を作ると、数百MB を食ってサーバーが止まるおそれがあるため。2026-12-14 に作り物の36万行で測った）
  const byKey = new Map(), byKana = new Map(), byNo = new Map();
  for (const h of opt.houjin || []) { byNo.set(h.no, h); push(byKey, h.nkey, h); if (h.kkey) push(byKana, h.kkey, h); }
  const places = placeSet(new Set((opt.houjin || []).map((h) => h.city)));
  const idx = { byKey, byKana, seen: opt.seen || null };
  const hs = { houjinRecords: byNo.size, rowsTried: 0, rowsMatched: 0, byHow: {}, many: 0, none: 0, far: 0, shortNames: 0, new: 0, attachedByName: 0, closedMatched: 0 };
  const SK = new Array(N), CORE = new Array(N), CLS = new Array(N), SITE = new Array(N), TEL = new Array(N), TK = new Array(N), DOM = new Array(N), APREF = new Array(N), ACITY = new Array(N), LOC = new Array(N), MNO = new Array(N), MHOW = new Array(N), MST = new Array(N);
  const key = new Array(N).fill(null), coreNos = new Map();
  const intern = new Map(); const K = (s) => { const v = intern.get(s); if (v !== undefined) return v; intern.set(s, s); return s; };   // 同じ会社の鍵の文字を1つにまとめる（行の数だけ文字を作らない）
  const manyNames = new Map(), noneNames = new Map(), farNames = new Map();
  for (let i = 0; i < N; i++) {
    if (i % 20000 === 19999) await tick();
    const r = rows[i];
    const skip = skipKind(r.co);
    const n = skip === "noname" ? null : normName(r.co);
    const p = normPhone(r.tel), d = normDomain(r.url), a = normAddress(r.addr);
    const loc = a.pref || (p.kind === "fixed" && p.prefs.length === 1 ? p.prefs[0] : "");
    SK[i] = skip; CORE[i] = n ? n.core : ""; CLS[i] = n ? n.cls : ""; SITE[i] = n && n.site ? n.site : null;
    TEL[i] = p.valid ? p.key : ""; TK[i] = p.kind; DOM[i] = d.usable ? d.domain : ""; APREF[i] = a.pref; ACITY[i] = a.city; LOC[i] = loc; MNO[i] = ""; MHOW[i] = ""; MST[i] = "";
    if (skip === "noname") st.noName++; else st.named++;
    if (skip === "own") st.own++; if (skip === "test") st.test++;
    if (n) {
      if (n.legal) { st.names.withLegal++; bump(st.names.byLegal, n.legal); if (n.legalPos === "pre") st.names.pre++; else if (n.legalPos === "post") st.names.post++; }
      if (n.site) { st.names.siteSplit++; bump(st.names.siteByKind, n.site.kind); if (st.names.siteExamples.length < 15 && st.names.siteExamples.filter((y) => y.kind === n.site.kind).length < 3) st.names.siteExamples.push({ name: String(r.co).slice(0, 60), body: n.body, site: n.site.label, kind: n.site.kind }); }
      if (n.notes.length) { st.names.notes++; if (st.names.noteExamples.length < 8) st.names.noteExamples.push({ name: String(r.co).slice(0, 60), notes: n.notes.join("／").slice(0, 40) }); }
    }
    if (r.tel && String(r.tel).trim()) {
      st.phones.rows++;
      if (p.valid) { st.phones.valid++; bump(st.phones.byKind, p.kindLabel || p.kind); } else { st.phones.invalid++; bump(st.phones.invalidWhy, p.why || "読めない"); if (st.phones.invalidExamples.length < 10) st.phones.invalidExamples.push({ raw: String(r.tel).slice(0, 30), why: p.why }); }
      if (p.ext) st.phones.ext++; if (p.fixed0) st.phones.fixed0++; if (p.others.length) st.phones.others++;
    }
    if (r.url && String(r.url).trim()) { st.domains.rows++; if (d.usable) st.domains.usable++; bump(st.domains.byKind, d.kind || "読めない"); }
    if (r.addr && String(r.addr).trim()) { st.address.rows++; if (a.pref) st.address.pref++; if (a.city) st.address.city++; }
    if (!a.pref && loc) st.address.prefByPhone++;
    // 法人番号
    if (skip === "noname") continue;
    if (skip === "own" || skip === "test") { key[i] = K("x:" + (n.core || foldText(r.co))); continue; }
    if (!n.usable) { key[i] = K("n:" + (n.full || n.core) + "#" + clsGroup(n.cls) + "@" + (TEL[i] || loc || "行" + i)); hs.shortNames++; continue; }   // 社名の芯が1字以下の行は、付け足しまで含めた名前・法人格の組・電話番号ごとにまとめる（1字の社名は法人番号と突き合わせないので、番号の違う「株式会社林」は同じ会社と言えない）
    hs.rowsTried++;
    let m = matchHoujin(n, a, p, idx);
    if (m.st === "ok" && clsDiffer(n, m.h)) m = { st: "far", n: 1, prefs: [m.h.pref] };   // 「医療法人〇〇」に「株式会社〇〇」の法人番号を付けない（株式と有限などの違いは、組織変更があるので付ける）
    if (m.st === "ok") {
      hs.rowsMatched++; bump(hs.byHow, m.how); if (m.h.closeDate) hs.closedMatched++;
      MNO[i] = m.h.no; MHOW[i] = m.how; key[i] = K("h:" + m.h.no);
      let s = coreNos.get(n.core); if (!s) coreNos.set(n.core, s = new Set()); s.add(m.h.no);
    } else {
      hs[m.st]++; MST[i] = m.st;
      if (m.st === "new") continue;   // 取り込みのあとに来た社名（まだ突き合わせていない）。次の取り込みで決まる
      const nm = m.st === "many" ? manyNames : m.st === "far" ? farNames : noneNames;
      const e = nm.get(n.core); if (e) e.rows++; else if (nm.size < 20000) nm.set(n.core, { company: String(r.co).slice(0, 60), rows: 1, candidates: m.n || 0, prefs: m.prefs || [], rowPref: loc || "" });
    }
  }
  // 法人番号の付かなかった行：同じ社名の行が1つの法人番号にだけ付いていれば、その法人とみなす（所在地の書かれていない行など）。
  //   ただし、法人格が違う・候補が複数あった（many）・所在地が合わなかった（far）・行の所在地や市外局番の県がその法人の県と違う行は付けない
  //   （大阪の「山田工業」の行が、東京の山田工業の法人番号にまとまってしまうため。2026-12-14 verifier の指摘）
  //   支店・営業所などの名前が付いた行（「山田製作所 大阪支店」）は、住所が支店の県なので、所在地では外さない
  //   同じ社名でも、医療法人と株式会社のように法人格の組が違うものは別の会社。1つの社名に組が2つ以上あるときだけ、鍵に組を足す
  const groupsOf = new Map(); for (let i = 0; i < N; i++) if (CLS[i] && CORE[i]) addMulti(groupsOf, CORE[i], clsGroup(CLS[i]));
  for (let i = 0; i < N; i++) {
    if (key[i] || SK[i] === "noname") continue;
    const s = coreNos.get(CORE[i]);
    if (s && s.size === 1) {
      const no = [...s][0], h = byNo.get(no), branch = !!(SITE[i] && SITE[i].kind !== "本社");
      const prefs = APREF[i] ? [APREF[i]] : TK[i] === "fixed" ? normPhone(TEL[i]).prefs : [];
      const placeOk = branch || (MST[i] !== "many" && MST[i] !== "far" && MST[i] !== "new" && (!prefs.length || prefs.includes(h.pref)));
      if ((!CLS[i] || !h.cls || CLS[i] === h.cls) && placeOk) { key[i] = K("h:" + no); hs.attachedByName++; continue; }
    }
    //   同じ社名の法人が国内に2つ以上あって決まらない行は、県ごと（県も分からなければ電話ごと）に分ける。全国の同名の会社が1つになり、
    //   先につながった別の県の法人番号のせいで、同じ番号の同じ会社とまとまらなくなっていた（2026-12-25）
    key[i] = K("n:" + CORE[i] + (groupsOf.get(CORE[i]) instanceof Set ? "#" + clsGroup(CLS[i]) : "") + (MST[i] === "none" ? "" : "@" + (LOC[i] || TEL[i])));
  }

  // ---- ③ 電話でつなぐもの：会社名の無い行・名前の書き方の揺れ ----
  const par = new Map(); const find = (k) => { let r = k; while (par.has(r) && par.get(r) !== r) r = par.get(r); let c = k; while (par.has(c) && par.get(c) !== r) { const nx = par.get(c); par.set(c, r); c = nx; } return r; };
  const cg = new Map();   // まとまりの法人格の組。法人格の書かれていない行を間にはさんで、医療法人と株式会社がつながらないように
  for (let i = 0; i < N; i++) if (key[i] && !cg.has(key[i])) { const g = key[i].startsWith("h:") ? clsGroup((byNo.get(key[i].slice(2)) || {}).cls) : clsGroup(CLS[i]); if (g) cg.set(key[i], g); }
  const unite = (a, b) => { a = find(a); b = find(b); if (a === b) return false; if (b.startsWith("h:") && !a.startsWith("h:")) [a, b] = [b, a]; const g = cg.get(a) || cg.get(b); if (cg.get(b) && cg.get(b) !== g) return false; if (g) cg.set(a, g); par.set(b, a); return true; };   // 法人番号のある方を根に
  const repName = new Map(); for (let i = 0; i < N; i++) if (key[i] && SK[i] !== "noname" && !repName.has(key[i])) repName.set(key[i], String(rows[i].co));
  const oldOf = new Map(); for (let i = 0; i < N; i++) if (key[i] && SK[i] !== "noname" && String(rows[i].co).includes("旧")) for (const o of oldNames(rows[i].co)) push(oldOf, key[i], o);   // 会社 → 社名に書かれた旧社名
  const isOld = (a, b) => { const L = oldOf.get(a); if (!L) return false; const y = normName(repName.get(b)); return L.some((o) => o.core === y.core && !clsDiffer(o, y)); };
  const telKeys = new Map();   // 電話 → 使っている会社の鍵（1つなら文字のまま、2つ以上なら Set。名前のある行だけ・テストの行は除く）
  for (let i = 0; i < N; i++) { if (!key[i] || !TEL[i] || SK[i] === "test") continue; addMulti(telKeys, TEL[i], key[i]); }
  let nearMerged = 0, movedRows = 0;
  const moves = new Map(), local = (k) => k.startsWith("n:") && k.includes("@");   // moves：電話＋いまの鍵 → 付け替える法人（1つに決まらなければ ""）
  const move = (tel, from, to) => { const k = tel + "\u0000" + from, o = moves.get(k); moves.set(k, o === undefined || o === to ? to : ""); };
  const strong = new Set();   // 所在地まで合って法人番号の決まった「電話＋法人」
  for (let i = 0; i < N; i++) if (TEL[i] && MNO[i] && telKeys.get(TEL[i]) instanceof Set && /^社名＋(都道府県|市区町村)/.test(MHOW[i])) strong.add(TEL[i] + "\u0000" + key[i]);
  for (const [tel, e] of telKeys) {
    if (!(e instanceof Set) || e.size > 20) continue;
    const list = [...e].filter((k) => !k.startsWith("x:"));
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const A = list[a], B = list[b];
      const ra = find(A), rb = find(B);
      if (ra === rb) continue;
      const hA = ra.startsWith("h:"), hB = rb.startsWith("h:"), rel = corpRelation(repName.get(A), repName.get(B));
      //   旧社名の注記：その番号の行だけを、いまの社名の会社へ付け替える（会社ごとまとめると、同じ旧社名のほかの会社の行まで入る）。
      //   旧社名の側に法人番号があれば、その名前の法人がいまもあるということなので、別の会社のまま
      if (rel.kind !== "same" && isOld(A, B) !== isOld(B, A)) { const o = isOld(A, B) ? B : A; if (!find(o).startsWith("h:")) { move(tel, o, o === B ? A : B); continue; } }
      if (rel.kind !== "same" && !rel.near) continue;
      // 法人番号が違う2社はまとめない（まとめた先の法人番号で比べる。行の鍵で比べると、つながりをたどって別の法人どうしがまとまる）
      if (!(hA && hB) && !(hA && local(B)) && !(hB && local(A))) { if (unite(A, B)) nearMerged++; continue; }
      if (rel.kind !== "same") continue;
      // 会社ごとはまとめず、この番号の行だけを、法人番号の決まっている方へ付け替える
      //   ・同名の法人が複数あって決まらなかった行 → 同じ番号・同じ社名の法人
      //   ・登記名が同じ2つの法人に分かれた行 → 市外局番などの弱い根拠で付いた方を、所在地まで合った方へ
      if (hB && local(A)) move(tel, A, B); else if (hA && local(B)) move(tel, B, A);
      else if (A.startsWith("h:") && B.startsWith("h:")) {
        const x = byNo.get(A.slice(2)), y = byNo.get(B.slice(2)), sA = strong.has(tel + "\u0000" + A), sB = strong.has(tel + "\u0000" + B);
        if (x && y && x.nkey === y.nkey && x.cls === y.cls && sA !== sB) move(tel, sA ? B : A, sA ? A : B);
      } else if (A.startsWith("n:") !== B.startsWith("n:")) move(tel, A.startsWith("n:") ? A : B, A.startsWith("n:") ? B : A);
    }
  }
  if (moves.size) {
    for (let i = 0; i < N; i++) {
      const to = key[i] && TEL[i] ? moves.get(TEL[i] + "\u0000" + key[i]) : ""; if (!to) continue;
      const h = byNo.get(find(to).slice(2)); if (h && clsDiffer({ cls: CLS[i] }, h)) continue;   // 法人格の組が違う行は動かさない
      key[i] = to; MNO[i] = ""; movedRows++;
    }
    telKeys.clear(); for (let i = 0; i < N; i++) if (key[i] && TEL[i] && SK[i] !== "test") addMulti(telKeys, TEL[i], key[i]);
  }
  let nonameAttached = 0, nonameAlone = 0;
  for (let i = 0; i < N; i++) {
    if (key[i]) continue;
    const e = TEL[i] ? telKeys.get(TEL[i]) : null;
    const roots = e ? new Set(multiVals(e).filter((k) => !k.startsWith("x:")).map(find)) : null;
    // 名前のある会社に決まらない行は、同じ電話の名前の無い行どうしで1つにまとめる（同じ番号で別々の会社にすると、決めきれない番号が増えるだけ）
    if (roots && roots.size === 1) { key[i] = [...roots][0]; nonameAttached++; } else { key[i] = TEL[i] ? K("r:t" + TEL[i]) : "r:" + i; nonameAlone++; }
  }

  // ---- ④ 法人と事業所 ----
  const corps = [], cIdx = new Map(), corpOf = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const k = find(key[i]); let c = cIdx.get(k);
    if (c == null) { c = corps.length; cIdx.set(k, c); corps.push({ key: k, no: k.startsWith("h:") ? k.slice(2) : "", own: k.startsWith("x:"), rows: [], rep: -1, how: "" }); }
    const C = corps[c]; C.rows.push(i); corpOf[i] = c; if (C.rep < 0 && SK[i] !== "noname") C.rep = i;
    if (!C.how && MNO[i] && C.no === MNO[i]) C.how = MHOW[i];
  }
  for (const C of corps) {
    if (C.rep < 0) C.rep = C.rows[0];
    const h = C.no ? byNo.get(C.no) : null;
    C.h = h || null;
    C.name = h ? h.name : String(rows[C.rep].co || "").slice(0, 80);
    C.core = h ? (normName(h.name).core) : CORE[C.rep];
    C.pref = h ? h.pref : majority(C.rows.map((i) => LOC[i]));
    if (!C.how) C.how = h ? "社名が同じ（同じ社名の行が法人番号の付いた1法人だけ）" : "";
  }
  const sites = [], siteOf = new Int32Array(N);
  for (let c = 0; c < corps.length; c++) {
    const C = corps[c]; let m = null; C.sites = [];
    for (const i of C.rows) {
      const sv = SITE[i], sk = sv && sv.kind !== "本社" ? foldText(sv.label) : "";
      let s = m ? m.get(sk) : (C.sites.length && sk === "" ? C.sites[0] : undefined);
      if (s == null) {
        s = sites.length; if (!m) { m = new Map(); for (const x of C.sites) m.set(sites[x].skey, x); } m.set(sk, s);
        sites.push({ corp: c, skey: sk, label: sk ? sv.label : "", kind: sk ? sv.kind : "代表", rows: [] }); C.sites.push(s);
      }
      sites[s].rows.push(i); siteOf[i] = s;
    }
  }
  for (const S of sites) {
    const C = corps[S.corp];
    if (!S.skey && C.h) { S.pref = C.h.pref; S.city = C.h.city; }
    else { S.pref = majority(S.rows.map((i) => APREF[i])) || majority(S.rows.map((i) => LOC[i])); S.city = majority(S.rows.map((i) => ACITY[i])); }
  }

  const corpByNo = new Map(); corps.forEach((C, c) => { if (C.no) corpByNo.set(C.no, c); });
  const byCore = new Map(); for (let c = 0; c < corps.length; c++) if (!corps[c].own && corps[c].core.length >= 2 && !corps[c].key.startsWith("r:")) push(byCore, corps[c].core, c);
  //   有価証券報告書の親子・関連会社：提出会社は法人番号で、相手は社名・法人格・都道府県で、うちの法人に1つだけ当たるときだけ使う
  const edinet = [], edTop = new Set(), es = { rows: (opt.edinet || []).length, filerOutside: 0, notFound: 0, many: 0, used: 0 };
  for (const x of opt.edinet || []) {
    const f = corpByNo.get(x.jcn); if (f == null) { es.filerOutside++; continue; }
    const n = normName(x.name), pref = normAddress(x.addr).pref;
    const hit = (byCore.get(n.core) || []).filter((c) => { const cls = corps[c].h ? corps[c].h.cls : CLS[corps[c].rep]; return c !== f && (!cls || !n.cls || cls === n.cls) && (!pref || !corps[c].pref || pref === corps[c].pref); });
    if (hit.length !== 1) { es[hit.length ? "many" : "notFound"]++; continue; }
    const p = x.kind === "parent" ? hit[0] : f, c = x.kind === "parent" ? f : hit[0]; es.used++;
    edinet.push({ p, c, kind: x.kind === "aff" ? "group" : HD_RE.test(corps[p].core) ? "holding" : "parent" }); if (x.kind !== "aff") edTop.add(`${p}|${c}`);
  }

  // ---- ⑤ 電話の持ち主（1番号＝1事業所＝1法人） ----
  //   電話と法人の順に並べた行の番号で、番号ごとの組を順に見る（番号ごとに入れ物を作らない）
  const neg = new Set((opt.negLogs || []).map((x) => `${x.row}\u0000${x.tel}`));
  const cand = [];
  for (let i = 0; i < N; i++) {
    if (!TEL[i] || SK[i] === "test") continue;
    if (key[i].startsWith("r:") && telKeys.has(TEL[i])) continue;   // 会社名の無い行は、名前のある会社が使う番号の持ち主の候補にしない（どの会社か分からないため）
    cand.push(i);
  }
  const ord = Int32Array.from(cand).sort((a, b) => (TEL[a] < TEL[b] ? -1 : TEL[a] > TEL[b] ? 1 : corpOf[a] - corpOf[b] || a - b));
  const groups = function* () { for (let g = 0; g < ord.length;) { let e = g + 1; while (e < ord.length && TEL[ord[e]] === TEL[ord[g]]) e++; yield [g, e]; g = e; } };
  const contested = new Set(); let telCount = 0;
  for (const [g, e] of groups()) { telCount++; if (corpOf[ord[g]] !== corpOf[ord[e - 1]]) contested.add(TEL[ord[g]]); }
  // SF の取引先・リードの索引から、争いのある番号に載っている社名だけを拾う
  const sfMap = new Map(); let sfUsed = false;
  if (opt.sfRecs) { sfUsed = true; let k = 0; for (const rec of opt.sfRecs) { if (++k % 50000 === 0) await tick(); for (const ph of rec.phones || []) { const t = normPhone(ph).key; if (t && contested.has(t)) push(sfMap, t, normName(rec.company).core); } } }
  const phones = [], drops = [], open = [];
  const ps = { keys: telCount, contestedBefore: contested.size, contestedRows: 0, decided: 0, byHow: {}, open: 0, openWhy: {}, rowsDropped: 0, decidedExamples: [], openExamples: [], oldShared: 0 };
  const pickOf = new Map((opt.picks || []).map((x) => [x.tel, x])); ps.picks = pickOf.size; ps.picksLost = 0;
  const relPairs = [];   // 電話が同じで社名に関係のある法人の組（⑥で関係にする）
  const pickSite = (c, uRows) => { const cnt = new Map(); for (const i of uRows) cnt.set(siteOf[i], (cnt.get(siteOf[i]) || 0) + 1); let best = -1, bn = -1; for (const s of corps[c].sites) { const n = cnt.get(s) || 0; if (n > bn) { best = s; bn = n; } } return best; };
  const nameOf = (c) => corps[c].name;
  let ci = 0;
  for (const [g, e] of groups()) {
    if (++ci % 20000 === 0) await tick();
    const i0 = ord[g], tel = TEL[i0], kind = TK[i0];
    if (corpOf[i0] === corpOf[ord[e - 1]]) { phones.push({ tel, site: pickSite(corpOf[i0], ord.subarray(g, e)), kind, how: "only" }); continue; }
    const m = new Map();   // 法人 → { rows, neg, at }（争いのある番号だけ作る）
    for (let j = g; j < e; j++) {
      const i = ord[j], c = corpOf[i]; let u = m.get(c); if (!u) m.set(c, u = { rows: [], neg: false, at: 0 });
      u.rows.push(i); if (rows[i].neg || neg.has(`${i}\u0000${tel}`)) u.neg = true; if ((rows[i].at || 0) > u.at) u.at = rows[i].at || 0;
    }
    for (const [, u] of m) ps.contestedRows += u.rows.length;
    const cands = [...m.keys()];
    let owner = -1, how = "", why = "";
    // 人が電話で確かめて決めた持ち主（いちばん強い根拠）。決めたときの行 → 法人番号 → 社名の順に、いまの候補の中から探す
    const pk = pickOf.get(tel);
    if (pk) {
      const c = pk.i != null && m.has(corpOf[pk.i]) ? corpOf[pk.i] : pk.no && m.has(corpByNo.get(pk.no)) ? corpByNo.get(pk.no) : cands.filter((x) => pk.core && (corps[x].core === pk.core || CORE[corps[x].rep] === pk.core))[0];
      if (c != null) { owner = c; how = "person"; } else ps.picksLost++;
    }
    const ownC = cands.filter((c) => corps[c].own);
    if (owner < 0 && ownC.length) { owner = ownC[0]; how = "own"; }
    let ok = cands.filter((c) => !m.get(c).neg && !corps[c].own);
    if (owner < 0) {
      if (!ok.length) why = "どの会社でも架電で「番号違い・別会社」";
      else if (ok.length === 1 && ok.length < cands.length) { owner = ok[0]; how = "callresult"; }
    }
    if (owner < 0 && !why) {
      const sf = sfMap.get(tel) || [];
      const sfHit = ok.filter((c) => sf.includes(corps[c].core) || (CORE[corps[c].rep] && sf.includes(CORE[corps[c].rep])));
      if (sfHit.length === 1) { owner = sfHit[0]; how = "sf"; }
    }
    // グループの代表番号：候補のどれかが、ほかの全部の親会社・持株会社に見える（社名の規則）
    //   持ち主が SF や人の決めで先に決まっていても、会社どうしの関係は調べて残す（飛ばすと、電話で分かる親子・グループが抜ける。2026-12-25）
    if (how !== "own" && !why && ok.length >= 2 && ok.length <= 20) {
      const tops = new Map();
      for (let a = 0; a < ok.length; a++) for (let b = a + 1; b < ok.length; b++) {
        const ed = edTop.has(`${ok[a]}|${ok[b]}`) ? "a" : edTop.has(`${ok[b]}|${ok[a]}`) ? "b" : "";   // 有価証券報告書で親子と分かっている組は、社名の形より先に見る
        if (ed) { push(tops, ed === "a" ? ok[a] : ok[b], ed === "a" ? ok[b] : ok[a]); continue; }
        const r = corpRelation(nameOf(ok[a]), nameOf(ok[b]), places);
        if (r.kind === "parent" || r.kind === "branch") { const top = r.top === "a" ? ok[a] : ok[b], sub = top === ok[a] ? ok[b] : ok[a]; push(tops, top, sub); relPairs.push({ p: top, c: sub, kind: r.kind === "branch" ? "group" : HD_RE.test(corps[top].core) ? "holding" : "parent", via: "phone", hint: tel }); }
        else if (r.kind === "group" || r.kind === "branch_sib") relPairs.push({ p: Math.min(ok[a], ok[b]), c: Math.max(ok[a], ok[b]), kind: "group", via: "phone", hint: tel });
      }
      if (owner < 0) for (const [t, subs] of tops) if (new Set(subs).size === ok.length - 1) { owner = t; how = "group"; break; }
    }
    if (owner < 0 && !why && ok.length < MANY) {
      // 市外局番と所在地（固定電話だけ）：所在地が番号の県に合う法人が1つだけで、ほかは所在地が分かって合わない（か、合う方は法人番号の住所）
      const prefs = kind === "fixed" ? normPhone(tel).prefs : [];
      if (prefs.length) {
        const hit = ok.filter((c) => corps[c].pref && prefs.includes(corps[c].pref)), miss = ok.filter((c) => corps[c].pref && !prefs.includes(corps[c].pref));
        //   所在地の分からない候補があるときは、合う方が法人番号の住所で、ほかに法人番号の付いた候補が無いときだけ決める（2026-12-14 verifier の指摘で絞った）
        if (hit.length === 1 && (miss.length === ok.length - 1 || (corps[hit[0]].no && ok.every((c) => c === hit[0] || !corps[c].no)))) { owner = hit[0]; how = "area"; }
      }
      if (owner < 0) {
        // 行の数と新しさ：行の数がほかの2倍以上で、いちばん新しい行も持つ法人
        const s = [...ok].sort((x, y) => m.get(y).rows.length - m.get(x).rows.length);
        const top = m.get(s[0]), second = m.get(s[1]);
        if (top.rows.length >= 2 * second.rows.length && ok.every((c) => m.get(c).at <= top.at)) { owner = s[0]; how = "rows"; }
      }
    }
    //   持ち主が法人番号データで閉鎖ずみのとき、合併で承継した会社か、ほかに1つだけある営業中の会社へ移す（なくなった会社の社名で電話しないように。2026-12-26）
    //   所在地まで合っていない法人番号（社名だけで付いたもの）は、別の会社の閉鎖かもしれないので使わない。承継先が分かっていてこの番号に無いとき、
    //   法人番号の無い会社の行の方が多いときも動かさない。人・架電の結果で決まったものは動かさない
    if (!why && ["sf", "group", "area", "rows", ""].includes(how)) {
      const shut = (c) => !!(corps[c].h && corps[c].h.closeDate) && !/^社名だけ/.test(corps[c].how), alive = ok.filter((c) => corps[c].h && !corps[c].h.closeDate);
      if (owner >= 0 ? shut(owner) : ok.length > 1 && ok.length < MANY && ok.filter(shut).length === ok.length - 1) {
        const sNo = owner >= 0 ? corps[owner].h.successor : "", s = sNo ? corpByNo.get(sNo) : null;
        const to = sNo ? (s != null && alive.includes(s) ? s : -1) : alive.length === 1 && ok.every((c) => corps[c].h || m.get(c).rows.length < m.get(alive[0]).rows.length) ? alive[0] : -1;
        if (to >= 0) { owner = to; how = "closed"; }
      }
    }
    if (owner < 0) {
      why = why || (ok.length >= MANY ? `${ok.length}社が使う番号（代行・コールセンター・グループの共通番号かもしれない）` : "根拠が足りない（行の数・新しさ・所在地で差がつかない）");
      ps.open++; bump(ps.openWhy, why.replace(/^\d+社/, "5社以上"));
      open.push({ tel, corps: cands, why });
      if (ps.openExamples.length < 30) ps.openExamples.push({ tel, kind: normPhone(tel).kindLabel, why, companies: cands.slice(0, 6).map((c) => ({ name: nameOf(c), rows: m.get(c).rows.length, pref: corps[c].pref || "", corpNo: corps[c].no || "" })) });
      continue;
    }
    ps.decided++; bump(ps.byHow, OWNER_HOW_LABEL[how]);
    phones.push({ tel, site: pickSite(owner, m.get(owner).rows), kind, how });
    for (const [c, u] of m) if (c !== owner) for (const i of u.rows) { drops.push({ row: i, tel, owner, why: OWNER_HOW_LABEL[how] }); ps.rowsDropped++; }
    if (ps.decidedExamples.length < 15) ps.decidedExamples.push({ tel, how: OWNER_HOW_LABEL[how], owner: nameOf(owner), others: cands.filter((c) => c !== owner).slice(0, 4).map(nameOf) });
  }
  // 前（段階2）：段階2の会社で数えた「1つの番号に2社以上」の番号の数
  if (opt.oldCompanyOfRow) {
    const old = new Map();
    for (let i = 0; i < N; i++) { if (!TEL[i] || SK[i] === "test") continue; const oc = opt.oldCompanyOfRow(i); if (oc == null) continue; addMulti(old, TEL[i], oc); }
    for (const [, e] of old) if (e instanceof Set) ps.oldShared++;
  }

  // ---- ⑥ 法人どうしの関係 ----
  const rels = new Map();
  const addRel = (p, c, kind, src, conf, hint = "") => {
    if (p === c || corps[p].own || corps[c].own) return;
    const k = `${p}\u0000${c}\u0000${kind}`, o = rels.get(k);
    if (!o || conf > o.conf) rels.set(k, { p, c, kind, src, conf, hint: String(hint || "").slice(0, 80) });
  };
  for (const e of relPairs) addRel(e.p, e.c, e.kind, "phone", e.kind === "group" ? 0.5 : 0.6, e.hint);
  //   ドメインが同じ別の法人（会社のドメインだけ。貸しサーバ・求人サイト・フリーメールは除く）
  const domCorps = new Map();
  for (let i = 0; i < N; i++) { if (!DOM[i] || SK[i] === "own" || SK[i] === "test") continue; addMulti(domCorps, DOM[i], corpOf[i]); }
  let domTooMany = 0;
  for (const [dom, s] of domCorps) {
    if (!(s instanceof Set)) continue; if (s.size > DOMAIN_GROUP_MAX) { domTooMany++; continue; }
    const list = [...s];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const r = corpRelation(nameOf(list[a]), nameOf(list[b]), places);
      if (r.kind === "parent" || r.kind === "branch") { const top = r.top === "a" ? list[a] : list[b], sub = top === list[a] ? list[b] : list[a]; addRel(top, sub, r.kind === "branch" ? "group" : HD_RE.test(corps[top].core) ? "holding" : "parent", "domain", 0.6, dom); }
      else if (r.kind || (!/\.(lg|go)\.jp$/.test(dom) && shareWord(nameOf(list[a]), nameOf(list[b])))) addRel(Math.min(list[a], list[b]), Math.max(list[a], list[b]), "group", "domain", r.kind ? 0.5 : 0.4, dom);   // 役所のドメインに載っているだけの会社どうし、社名に共通の言葉が無い会社どうし（求人サイトなどの共用のドメイン）は、グループではない
    }
  }
  //   持株会社の名前（「〇〇ホールディングス」と「〇〇」）。電話・ドメインが同じでなくても、名前の芯がそのまま同じなら関係とみなす
  for (let c = 0; c < corps.length; c++) {
    const C = corps[c]; if (C.own || !HD_RE.test(C.core)) continue;
    const base = C.core.replace(HD_RE, ""); if (base.length < 2) continue;
    //   名前だけが根拠なので、同じ県にちょうど1つのときだけ（よくある名前では、1社しか無くても別の会社だった。2026-12-26）
    const subs = (byCore.get(base) || []).filter((d) => d !== c), near = subs.filter((d) => C.pref && corps[d].pref === C.pref);
    if (near.length === 1) addRel(c, near[0], "holding", "name", subs.length === 1 ? 0.7 : 0.4, base);
  }
  //   法人番号データの承継（合併でなくなった法人 → 承継した法人）
  let successorOutside = 0;
  for (let c = 0; c < corps.length; c++) { const h = corps[c].h; if (!h || !h.successor) continue; const s = corpByNo.get(h.successor); if (s != null) addRel(s, c, "successor", "houjin", 1, h.successor); else successorOutside++; }
  for (const x of edinet) addRel(x.p, x.c, x.kind, "edinet", x.kind === "group" ? 0.8 : 0.95);
  const relList = [...rels.values()];
  const rs = { total: relList.length, byKind: {}, bySrc: {}, examples: [], domainTooMany: domTooMany, successorOutside, edinet: es };
  for (const e of relList) { bump(rs.byKind, REL_KIND_LABEL[e.kind] || e.kind); bump(rs.bySrc, REL_SRC_LABEL[e.src] || e.src); }
  const exKinds = new Map(); for (const e of relList) { const a = push(exKinds, e.kind, e); if (a.length > 4) a.pop(); }
  for (const [, a] of exKinds) for (const e of a) rs.examples.push({ kind: REL_KIND_LABEL[e.kind], src: REL_SRC_LABEL[e.src], conf: e.conf, parent: nameOf(e.p), child: nameOf(e.c), hint: e.hint || undefined });

  // ---- 数字 ----
  const withNo = corps.filter((C) => C.no).length;
  const top = (m, k = 15) => [...m.values()].sort((x, y) => y.rows - x.rows).slice(0, k);
  const siteKinds = {}; for (const S of sites) bump(siteKinds, S.kind);
  const multi = corps.filter((C) => C.sites.length > 1);
  const stats = {
    rules: RULES_SUMMARY, ...st,
    houjin: { ...hs, rowsMatchedPct: hs.rowsTried ? +(100 * hs.rowsMatched / hs.rowsTried).toFixed(1) : 0,
      rowsWithNoPct: N ? +(100 * corps.reduce((s, C) => s + (C.no ? C.rows.length : 0), 0) / N).toFixed(1) : 0,
      manyExamples: top(manyNames), noneExamples: top(noneNames), farExamples: top(farNames, 10), manyNames: manyNames.size, noneNames: noneNames.size, farNames: farNames.size },
    corps: { after: corps.length, withNo, withNoPct: corps.length ? +(100 * withNo / corps.length).toFixed(1) : 0, withoutNo: corps.length - withNo, own: corps.filter((C) => C.own).length,
      nearMerged, movedRows, nonameAttached, nonameAlone },
    sites: { total: sites.length, byKind: siteKinds, corpsWithManySites: multi.length,
      examples: multi.sort((x, y) => y.sites.length - x.sites.length).slice(0, 8).map((C) => ({ company: C.name, sites: C.sites.length, labels: C.sites.slice(0, 6).map((s) => sites[s].label || "（代表）") })) },
    phonesShared: { ...ps, sfIndex: sfUsed ? { used: true, contestedWithSf: sfMap.size } : { used: false } },
    relations: rs,
    ms: Date.now() - t0,
  };
  return { corps, sites, siteOf, corpOf, phones, drops, open, rels: relList, stats };
}

// ---------------------------------------------------------------------------
// DB（夜の窓で、読んで・組み立てて・書く）
// ---------------------------------------------------------------------------
let _tables = null;
export function ensureEntityTables() {
  if (!_tables) _tables = (async () => {
    const q = (s) => P().query(s);
    await q(`CREATE SEQUENCE IF NOT EXISTS mc_corp_id_seq`);
    await q(`CREATE SEQUENCE IF NOT EXISTS mc_site_id_seq`);
    await q(`CREATE TABLE IF NOT EXISTS mc_corp (id BIGINT PRIMARY KEY, corp_no TEXT, rep_row_id BIGINT, how TEXT, made_at TIMESTAMPTZ DEFAULT now(), gone_at TIMESTAMPTZ, merged_into BIGINT)`);
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS ux_mc_corp_no ON mc_corp (corp_no) WHERE corp_no IS NOT NULL`);   // 法人番号で一意
    await q(`CREATE TABLE IF NOT EXISTS mc_site (id BIGINT PRIMARY KEY, corp_id BIGINT NOT NULL, skey TEXT NOT NULL, label TEXT, kind TEXT, pref TEXT, city TEXT, made_at TIMESTAMPTZ DEFAULT now(), gone_at TIMESTAMPTZ)`);
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS ux_mc_site_corp_key ON mc_site (corp_id, skey)`);
    await q(`CREATE TABLE IF NOT EXISTS mc_site_row (row_id BIGINT PRIMARY KEY, site_id BIGINT NOT NULL)`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_site_row_site ON mc_site_row (site_id)`);
    await q(`CREATE TABLE IF NOT EXISTS mc_phone (tel TEXT PRIMARY KEY, site_id BIGINT NOT NULL, kind TEXT, how TEXT, at TIMESTAMPTZ DEFAULT now())`);   // 1番号は1事業所だけ
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_phone_site ON mc_phone (site_id)`);
    await q(`CREATE TABLE IF NOT EXISTS mc_phone_drop (row_id BIGINT NOT NULL, tel TEXT NOT NULL, owner_corp BIGINT, why TEXT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (row_id, tel))`);
    await q(`CREATE TABLE IF NOT EXISTS mc_phone_open (tel TEXT PRIMARY KEY, corps BIGINT[], why TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE TABLE IF NOT EXISTS mc_phone_pick (tel TEXT PRIMARY KEY, row_id BIGINT, corp_no TEXT, name TEXT NOT NULL, corps BIGINT[], why TEXT, by_email TEXT, lead_id BIGINT, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await q(`CREATE TABLE IF NOT EXISTS mc_corp_rel (parent BIGINT NOT NULL, child BIGINT NOT NULL, kind TEXT NOT NULL, src TEXT NOT NULL, conf REAL, hint TEXT, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (parent, child, kind))`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_corp_rel_child ON mc_corp_rel (child)`);
    await q(`CREATE TABLE IF NOT EXISTS ${CHK} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}
const has = async (sql, p) => ((await P().query(sql, p)).rows.length > 0);
const colExists = (t, c) => has(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [t, c]);

/** 組み立てに使うものを DB から読む（行・法人番号・架電の結果・段階2の会社・前の晩の番号） */
async function loadInputs({ sf = null } = {}) {
  const main = await mcBalesMainKey().catch(() => "");
  const rs = (await P().query(`SELECT r.id::text AS id, COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co,
      COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel,
      COALESCE(r.data->>'companyUrl', r.data->>'company_url', '') AS url,
      COALESCE(NULLIF(r.data->>'companyAddress',''), NULLIF(r.data->>'住所',''), NULLIF(r.data->>'所在地',''), NULLIF(r.data->>'本社所在地',''), NULLIF(r.data->>'address',''), NULLIF(r.data->>'都道府県',''), '') AS addr,
      (concat_ws(' ', r.data->>'callResult', r.data->>'lastCalledComment', r.data->>'lastActivityComment') ~ $2) AS neg,
      extract(epoch FROM l.run_at) * 1000 AS at
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE l.status IS DISTINCT FROM 'running' AND r.id IS NOT NULL
    ORDER BY (l.list_key = $1) DESC, (COALESCE(l.src,'') NOT IN ('csv','sf')) DESC, l.run_at DESC NULLS LAST, (r.dup_of IS NULL) DESC, r.seq`, [main, NEG_WORDS])).rows;
  const rows = rs.map((r) => ({ id: r.id, co: r.co, tel: r.tel, url: r.url, addr: r.addr, neg: !!r.neg, at: Number(r.at) || 0 }));
  const pos = new Map(rows.map((r, i) => [r.id, i]));
  await ensureHoujinTables();
  const { seen, out: houjin } = await withSeen(async () => (await P().query(`SELECT no, name, kind, pref, city, close_date AS "closeDate", close_cause AS "closeCause", successor, nkey, cls, kkey FROM mc_houjin`)).rows);
  // MOCHICALL の架電の記録で「番号違い・別会社」と書いたもの（リードの行の番号 row_id があるものだけ）
  let negLogs = [];
  if (await colExists("mc_call_leads", "row_id").catch(() => false)) {
    const ls = (await P().query(`SELECT c.row_id::text AS row_id, g.phone FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id
      WHERE c.row_id IS NOT NULL AND NOT COALESCE(g.undone, false) AND concat_ws(' ', g.memo, g.reason) ~ $1`, [NEG_WORDS]).catch(() => ({ rows: [] }))).rows;
    for (const x of ls) { const i = pos.get(x.row_id), t = normPhone(x.phone).key; if (i != null && t) negLogs.push({ row: i, tel: t }); }
  }
  // 段階2の会社（前の数を数えるだけ）と、前の晩の法人の番号（引き継ぐため）
  const oldCo = new Map((await P().query(`SELECT row_id::text AS r, company_id::text AS c FROM mc_company_row`).catch(() => ({ rows: [] }))).rows.map((x) => [x.r, x.c]));
  await ensureEntityTables();
  const prev = new Map((await P().query(`SELECT sr.row_id::text AS r, s.corp_id::text AS c FROM mc_site_row sr JOIN mc_site s ON s.id = sr.site_id`)).rows.map((x) => [x.r, x.c]));
  const prevSites = new Map((await P().query(`SELECT id::text AS id, corp_id::text AS c, skey FROM mc_site`)).rows.map((x) => [`${x.c}\u0000${x.skey}`, x.id]));
  const before = (await P().query(`SELECT (SELECT count(*) FROM mc_company WHERE gone_at IS NULL)::int AS stage2, (SELECT count(*) FROM mc_company_rel WHERE kind = 'phone')::int AS stage2_phone`).catch(() => ({ rows: [{}] }))).rows[0];
  const picks = (await P().query(`SELECT tel, row_id::text AS r, corp_no AS no, name, at FROM mc_phone_pick`)).rows.map((x) => ({ tel: x.tel, at: +x.at, i: pos.get(x.r), no: x.no || "", core: normName(x.name).core }));
  const edinet = await edinetRels().catch(() => []);
  // SF の取引先の索引：手で動かしたときだけ作る（2026-12-24 オーナー）。2行以上が使う番号に載っている取引先だけを持つ
  let sfRecs = null; const sfInfo = { asked: !!sf, calls: 0, read: 0, kept: 0, error: "" };
  if (sf) {
    _st.step = "SF の取引先を読む";
    try {
      const one = new Set(), two = new Set(); for (const r of rows) { const t = normPhone(r.tel).key; if (t) (one.has(t) ? two : one).add(t); }
      const x = await (await import("./mcsfsync.js")).sfAcctPhones(await sf(), (p) => two.has(normPhone(p).key));
      sfRecs = x.recs; Object.assign(sfInfo, { calls: x.calls, read: x.read, kept: x.recs.length, cached: x.cached, at: new Date().toISOString() });
    } catch (e) { sfInfo.error = String(e && e.message || e).slice(0, 200); console.warn("[mcentity] SF の取引先を読めなかったので、SF を根拠に使わずに組み立てます：", sfInfo.error); }
  }
  return { rows, houjin, negLogs, oldCo, prev, prevSites, before, sfRecs, sfInfo, picks, edinet, seen };
}

const _st = { running: false, step: "", note: "", at: null, error: "" };
export const entityProgress = () => ({ ..._st });

let _sfOwner = null;   // SF を読むときの持ち主（registerMcEntity で受け取る）
/** 1回組み立てて書く（夜の窓の中だけ。force なら窓の外でも）。sf＝SF の取引先も読んで持ち主の根拠に使う（手で動かしたときだけ。夜の自動では使わない）。戻り値 { done, note } */
export async function entityStep({ force = false, now, sf = false } = {}) {
  if (_st.running) return { done: false, note: "いま動いています" };
  if (!force && !inNight(now)) return { done: false, note: "夜の窓の外なので動きません" };
  Object.assign(_st, { running: true, step: "読む", note: "", at: new Date().toISOString(), error: "" });
  try {
    const t = (await P().query(`SELECT to_regclass('mochica_bales_rows') AS r, to_regclass('mochica_bales_lists') AS l`)).rows[0];
    if (!t.r || !t.l) { _st.note = "リスト管理の表がまだありません"; return { done: false, note: _st.note }; }
    if (!(await colExists("mochica_bales_rows", "id")) || (await has(`SELECT 1 FROM mochica_bales_rows WHERE id IS NULL LIMIT 1`))) {
      _st.note = "段階1の行の番号（mochica_bales_rows.id）がまだ揃っていません。揃った夜から組み立てます"; return { done: false, note: _st.note };
    }
    const inp = await loadInputs({ sf: sf ? _sfOwner : null });
    _st.step = "組み立てる";
    const b = await buildEntities(inp.rows, { houjin: inp.houjin, negLogs: inp.negLogs, sfRecs: inp.sfRecs, picks: inp.picks, edinet: inp.edinet, seen: inp.seen, oldCompanyOfRow: (i) => inp.oldCo.get(inp.rows[i].id) });
    inp.houjin = inp.oldCo = inp.sfRecs = inp.seen = null;   // 組み立てが済んだら手放す（書く間のメモリを減らす）
    _st.step = "番号を決める";
    const { rows } = inp;
    const groups = b.corps.map((C) => C.rows.map((i) => rows[i].id));
    const { idOf, retired } = assignCompanyIds(groups, inp.prev);
    const need = idOf.filter((x) => x == null).length;
    const fresh = need ? (await P().query(`SELECT nextval('mc_corp_id_seq')::text AS id FROM generate_series(1, $1)`, [need])).rows.map((x) => x.id) : [];
    let k = 0; for (let g = 0; g < idOf.length; g++) if (idOf[g] == null) idOf[g] = fresh[k++];
    const siteId = new Array(b.sites.length); let needS = 0;
    b.sites.forEach((S, s) => { const id = inp.prevSites.get(`${idOf[S.corp]}\u0000${S.skey}`); if (id) siteId[s] = id; else needS++; });
    const freshS = needS ? (await P().query(`SELECT nextval('mc_site_id_seq')::text AS id FROM generate_series(1, $1)`, [needS])).rows.map((x) => x.id) : [];
    k = 0; for (let s = 0; s < siteId.length; s++) if (siteId[s] == null) siteId[s] = freshS[k++];
    _st.step = "書く";
    const was = ((await P().query(`SELECT result FROM ${CHK} WHERE id = 3`)).rows[0] || {}).result;   // 前の回の数字（前後を並べて見るため、要るものだけ残す）
    const prevRun = was && was.phonesShared ? { at: was.at, rows: was.rows, corps: was.corps && was.corps.after, withNo: was.corps && was.corps.withNo, houjinRecords: was.houjin && was.houjin.houjinRecords, rowsMatched: was.houjin && was.houjin.rowsMatched, contested: was.phonesShared.contestedBefore, decided: was.phonesShared.decided, open: was.phonesShared.open, byHow: was.phonesShared.byHow, relations: was.relations && was.relations.total } : null;
    const hMeta = await houjinMeta().catch(() => null);   // 取引の外で読む（取引の途中に別の接続で問い合わせない）
    const c = await P().connect();
    const ins = async (sql, cols, n, size = 5000) => { for (let i = 0; i < n; i += size) await c.query(sql, cols.map((f) => { const a = []; for (let j = i; j < Math.min(n, i + size); j++) a.push(f(j)); return a; })); };
    try {
      await c.query("BEGIN");
      await c.query(`SELECT pg_advisory_xact_lock(${PICK_LOCK})`);   // 書いている間は、架電画面の「決める・戻す」を断る（待たせずに、少しおいて押してもらう）
      await c.query(`UPDATE mc_corp SET corp_no = NULL WHERE corp_no IS NOT NULL`);   // 法人番号の一意の決まりに、入れ替えの途中でぶつからないように
      await ins(`INSERT INTO mc_corp (id, corp_no, rep_row_id, how) SELECT * FROM unnest($1::bigint[], $2::text[], $3::bigint[], $4::text[])
        ON CONFLICT (id) DO UPDATE SET corp_no = EXCLUDED.corp_no, rep_row_id = EXCLUDED.rep_row_id, how = EXCLUDED.how, gone_at = NULL, merged_into = NULL`,
        [(j) => idOf[j], (j) => b.corps[j].no || null, (j) => rows[b.corps[j].rep].id, (j) => b.corps[j].how || null], b.corps.length);
      const used = new Set(idOf), gone = retired.map((x) => [x.id, idOf[x.intoGroup]]).filter((x) => !used.has(x[0]));
      if (gone.length) await c.query(`UPDATE mc_corp o SET gone_at = now(), merged_into = x.dst FROM unnest($1::bigint[], $2::bigint[]) AS x(id, dst) WHERE o.id = x.id AND o.gone_at IS NULL`, [gone.map((x) => x[0]), gone.map((x) => x[1])]);
      await c.query(`UPDATE mc_corp SET gone_at = now() WHERE gone_at IS NULL AND NOT (id = ANY($1::bigint[]))`, [idOf]);
      await ins(`INSERT INTO mc_site (id, corp_id, skey, label, kind, pref, city) SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
        ON CONFLICT (id) DO UPDATE SET corp_id = EXCLUDED.corp_id, skey = EXCLUDED.skey, label = EXCLUDED.label, kind = EXCLUDED.kind, pref = EXCLUDED.pref, city = EXCLUDED.city, gone_at = NULL`,
        [(j) => siteId[j], (j) => idOf[b.sites[j].corp], (j) => b.sites[j].skey, (j) => b.sites[j].label || null, (j) => b.sites[j].kind, (j) => b.sites[j].pref || null, (j) => b.sites[j].city || null], b.sites.length);
      await c.query(`UPDATE mc_site SET gone_at = now() WHERE gone_at IS NULL AND NOT (id = ANY($1::bigint[]))`, [siteId]);
      await c.query(`DELETE FROM mc_site_row`);
      await ins(`INSERT INTO mc_site_row (row_id, site_id) SELECT * FROM unnest($1::bigint[], $2::bigint[])`, [(j) => rows[j].id, (j) => siteId[b.siteOf[j]]], rows.length, 10000);
      await c.query(`DELETE FROM mc_phone`);
      await ins(`INSERT INTO mc_phone (tel, site_id, kind, how) SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[])`,
        [(j) => b.phones[j].tel, (j) => siteId[b.phones[j].site], (j) => b.phones[j].kind, (j) => b.phones[j].how], b.phones.length, 10000);
      await c.query(`DELETE FROM mc_phone_drop`);
      await ins(`INSERT INTO mc_phone_drop (row_id, tel, owner_corp, why) SELECT * FROM unnest($1::bigint[], $2::text[], $3::bigint[], $4::text[]) ON CONFLICT DO NOTHING`,
        [(j) => rows[b.drops[j].row].id, (j) => b.drops[j].tel, (j) => idOf[b.drops[j].owner], (j) => b.drops[j].why], b.drops.length);
      await c.query(`DELETE FROM mc_phone_open`);
      for (const o of b.open) await c.query(`INSERT INTO mc_phone_open (tel, corps, why) VALUES ($1, $2::bigint[], $3) ON CONFLICT (tel) DO NOTHING`, [o.tel, o.corps.map((x) => idOf[x]), o.why]);
      await c.query(`DELETE FROM mc_corp_rel WHERE src <> 'manual'`);
      await ins(`INSERT INTO mc_corp_rel (parent, child, kind, src, conf, hint) SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::real[], $6::text[]) ON CONFLICT DO NOTHING`,
        [(j) => idOf[b.rels[j].p], (j) => idOf[b.rels[j].c], (j) => b.rels[j].kind, (j) => b.rels[j].src, (j) => b.rels[j].conf, (j) => b.rels[j].hint || null], b.rels.length);
      //   読んだあと・組み立てている間に、架電画面で決めた・取り消したものを、上の書き込みに重ねる
      const p0 = new Map(inp.picks.map((x) => [x.tel, x.at])), p1 = new Map((await c.query(`SELECT p.tel, p.at, COALESCE(s.corp_id, (SELECT c.id FROM mc_corp c WHERE c.corp_no = p.corp_no AND c.gone_at IS NULL LIMIT 1))::text AS corp FROM mc_phone_pick p LEFT JOIN mc_site_row sr ON sr.row_id = p.row_id LEFT JOIN mc_site s ON s.id = sr.site_id`)).rows.map((x) => [x.tel, x]));
      for (const [tel, x] of p1) if (x.corp && p0.get(tel) !== +x.at) await setOwner(c, tel, x.corp, await candsOf(c, tel));
      for (const tel of p0.keys()) if (!p1.has(tel)) await reopen(c, tel, [], "決めたあとに取り消された");
      const stats = { ...b.stats, before: { stage2Companies: inp.before.stage2 ?? null, stage2PhoneRelations: inp.before.stage2_phone ?? null },
        corps: { ...b.stats.corps, before: inp.before.stage2 ?? null, keptIds: b.corps.length - need, newIds: need, retiredIds: gone.length },
        evidence: { negRowsFromBales: inp.rows.filter((r) => r.neg).length, negFromCallLogs: inp.negLogs.length, sf: inp.sfInfo, edinetRows: inp.edinet.length }, prevRun,
        houjinFile: hMeta, done: true, at: new Date().toISOString() };
      await c.query(`INSERT INTO ${CHK} (id, result, made_at) VALUES (3, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`, [JSON.stringify(stats)]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    _st.step = "完了"; _st.note = `会社データを組み立てました（法人 ${b.corps.length}・法人番号つき ${b.stats.corps.withNo}・事業所 ${b.sites.length}・電話 ${b.phones.length}・決めきれない番号 ${b.open.length}・関係 ${b.rels.length}）。読み先は段階2のままです`;
    console.log(`[mcentity] ${_st.note}`);
    return { done: true, note: _st.note };
  } catch (e) {
    _st.error = String(e && e.message || e).slice(0, 200); _st.note = `止まりました（${_st.step}）：${_st.error}`;
    console.warn("[mcentity]", _st.note);
    return { done: false, note: _st.note };
  } finally { _st.running = false; }
}

// ---------------------------------------------------------------------------
// 決めきれない番号を、架電画面で1タップして決める（2026-12-24 オーナー）
// ---------------------------------------------------------------------------
const PICK_WHY = "電話で確かめた（架電画面）";
const CORP_NAMES = `SELECT c.id::text AS id, c.corp_no AS no, h.name AS hname, h.pref, COALESCE(NULLIF(r.data->>'companyName',''), r.data->>'company_name', '') AS rname
  FROM mc_corp c LEFT JOIN mc_houjin h ON h.no = c.corp_no LEFT JOIN mochica_bales_rows r ON r.id = c.rep_row_id WHERE c.id = ANY($1::bigint[])`;
const corpName = (x) => nfkc(x.hname || x.rname).slice(0, 80);
/** その番号のうち、持ち主を決めきれないものと候補の会社（主キーで引くだけ。無ければ空）。company＝いま開いている会社（候補の先頭に出す）。by＝見ている人：この人が1日以内に決めた番号は done（決めた社名）つきで返す（次の会社へ進んだあとでも、開き直して戻せるように） */
export async function phoneOpenOf(phones, company = "", by = "") {
  const tels = new Map(); for (const p of phones || []) { const t = normPhone(p).key; if (t && !tels.has(t)) tels.set(t, String(p)); }
  if (!tels.size) return [];
  await ensureEntityTables();
  const os = (await P().query(`SELECT tel, corps::text[] AS corps, '' AS done FROM mc_phone_open WHERE tel = ANY($1::text[])
    UNION ALL SELECT tel, corps::text[], name FROM mc_phone_pick WHERE tel = ANY($1::text[]) AND by_email = $2 AND at > now() - interval '1 day'`, [[...tels.keys()], by])).rows; if (!os.length) return [];
  await ensureHoujinTables();
  const names = new Map((await P().query(CORP_NAMES, [[...new Set(os.flatMap((o) => o.corps))]])).rows.map((x) => [x.id, x])), me = normName(company).core;
  return os.map((o) => ({ tel: o.tel, phone: tels.get(o.tel), ...(o.done ? { done: o.done } : {}), items: o.corps.map((id) => names.get(id)).filter((x) => x && corpName(x)).map((x) => ({ corp: x.id, name: corpName(x), pref: x.pref || "", mine: !!me && [normName(x.hname || "").core, normName(x.rname).core].includes(me) })).sort((a, b) => b.mine - a.mine) })).filter((o) => o.items.length >= 2);
}
/** その番号の候補の会社（決めきれない一覧にあればそれ。無ければ、いまの持ち主と、外した行の会社） */
async function candsOf(c, tel) {
  const o = (await c.query(`SELECT corps::text[] AS corps FROM mc_phone_open WHERE tel = $1`, [tel])).rows[0]; if (o) return o.corps;
  return (await c.query(`SELECT s.corp_id::text AS c FROM mc_phone p JOIN mc_site s ON s.id = p.site_id WHERE p.tel = $1
    UNION SELECT s.corp_id::text FROM mc_phone_drop d JOIN mc_site_row sr ON sr.row_id = d.row_id JOIN mc_site s ON s.id = sr.site_id WHERE d.tel = $1`, [tel])).rows.map((x) => x.c);
}
/** 番号の持ち主を corp にする（取引の中で呼ぶ）。ほかの会社の行は消さず、外した記録に残す。会社がもう無ければ null */
async function setOwner(c, tel, corp, cands) {
  const rs = (await c.query(`SELECT sr.row_id::text AS r, s.id::text AS s, s.corp_id::text AS c, COALESCE(NULLIF(b.data->>'companyTel1',''), NULLIF(b.data->>'company_tel1',''), b.data->>'personalTel', '') AS tel
    FROM mc_site s JOIN mc_site_row sr ON sr.site_id = s.id JOIN mochica_bales_rows b ON b.id = sr.row_id WHERE s.corp_id = ANY($1::bigint[])`, [[...new Set([...cands, corp])]])).rows.filter((x) => normPhone(x.tel).key === tel);
  const mine = rs.filter((x) => x.c === corp), site = majority(mine.map((x) => x.s)) || ((await c.query(`SELECT id::text AS s FROM mc_site WHERE corp_id = $1 AND gone_at IS NULL ORDER BY skey LIMIT 1`, [corp])).rows[0] || {}).s;
  if (!site) return null;
  await c.query(`INSERT INTO mc_phone (tel, site_id, kind, how) VALUES ($1,$2,$3,'person') ON CONFLICT (tel) DO UPDATE SET site_id = EXCLUDED.site_id, how = EXCLUDED.how, at = now()`, [tel, site, normPhone(tel).kind]);
  await c.query(`DELETE FROM mc_phone_drop WHERE tel = $1`, [tel]);
  const other = rs.filter((x) => x.c !== corp).map((x) => x.r);
  if (other.length) await c.query(`INSERT INTO mc_phone_drop (row_id, tel, owner_corp, why) SELECT r, $2, $3, $4 FROM unnest($1::bigint[]) AS r`, [other, tel, corp, PICK_WHY]);
  await c.query(`DELETE FROM mc_phone_open WHERE tel = $1`, [tel]);
  return { row: mine[0] ? mine[0].r : null, dropped: other.length };
}
/** 人の決めで持ち主になっている番号を「決めきれない」に戻す（取引の中で呼ぶ）。組み立て直しで会社の番号が変わっていることがあるので、候補はいまの行から出す。人の決めでなくなっていれば何もしない */
async function reopen(c, tel, corps, why) {
  if (!((await c.query(`SELECT how FROM mc_phone WHERE tel = $1 FOR UPDATE`, [tel])).rows[0] || {}).how?.startsWith("person")) return;
  const now = await candsOf(c, tel), cands = now.length >= 2 ? now : corps;
  if (cands.length < 2) { await c.query(`UPDATE mc_phone SET how = 'only' WHERE tel = $1`, [tel]); return; }   // もう1社しか使っていない番号
  await c.query(`DELETE FROM mc_phone WHERE tel = $1`, [tel]); await c.query(`DELETE FROM mc_phone_drop WHERE tel = $1`, [tel]);
  await c.query(`INSERT INTO mc_phone_open (tel, corps, why) VALUES ($1, $2::bigint[], $3) ON CONFLICT (tel) DO NOTHING`, [tel, cands, why]);
}
const PICK_LOCK = 20261225;   // 組み立ての書き込みと、架電画面の「決める・戻す」がぶつからないための印の番号
/** 1つの取引で動かす。組み立てが書いている間は、待たせずに断る */
async function pickTx(fn) {
  await ensureEntityTables(); await ensureHoujinTables();
  const c = await P().connect();
  try {
    await c.query("BEGIN");
    const free = (await c.query(`SELECT pg_try_advisory_xact_lock_shared(${PICK_LOCK}) AS ok`)).rows[0].ok;
    const r = free ? await fn(c) : { ok: false, status: 409, error: "会社データを組み立て直しているところです。1分ほどおいて、もう一度押してください" };
    await c.query(r.ok ? "COMMIT" : "ROLLBACK"); return r;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
/** 決めきれない番号の持ち主を、候補の中の1社に決める */
export const pickPhoneOwner = ({ tel, corp, by = "", leadId = null }) => pickTx(async (c) => {
  const o = (await c.query(`SELECT tel, corps::text[] AS corps, why FROM mc_phone_open WHERE tel = $1 FOR UPDATE`, [String(tel)])).rows[0], id = String(corp);
  if (!o) return { ok: false, status: 409, error: "この番号の会社は、もう決まっています。会社を開き直すと最新になります" };
  if (!o.corps.includes(id)) return { ok: false, status: 400, error: "候補にない会社です。会社を開き直して、もう一度選んでください" };
  const nm = (await c.query(CORP_NAMES, [[id]])).rows[0], s = nm && await setOwner(c, o.tel, id, o.corps);
  if (!s) return { ok: false, status: 409, error: "この会社はもうまとめ直されています。会社を開き直して、もう一度選んでください" };
  await c.query(`INSERT INTO mc_phone_pick (tel, row_id, corp_no, name, corps, why, by_email, lead_id, at) VALUES ($1,$2,$3,$4,$5::bigint[],$6,$7,$8,now())
    ON CONFLICT (tel) DO UPDATE SET row_id=EXCLUDED.row_id, corp_no=EXCLUDED.corp_no, name=EXCLUDED.name, corps=EXCLUDED.corps, why=EXCLUDED.why, by_email=EXCLUDED.by_email, lead_id=EXCLUDED.lead_id, at=now()`, [o.tel, s.row, nm.no || null, corpName(nm), o.corps, o.why, by || null, leadId]);
  return { ok: true, tel: o.tel, corp: id, name: corpName(nm), dropped: s.dropped };
});
/** 決めたのを取り消して、「決めきれない」に戻す（押し間違い用。決めた本人だけ。admin はだれのでも） */
export const unpickPhoneOwner = ({ tel, by = "", admin = false }) => pickTx(async (c) => {
  const p = (await c.query(`SELECT tel, corps::text[] AS corps, why, by_email FROM mc_phone_pick WHERE tel = $1 FOR UPDATE`, [String(tel)])).rows[0];
  if (!p) return { ok: false, status: 404, error: "この番号は、まだだれも決めていません" };
  if (!admin && p.by_email !== by) return { ok: false, status: 403, error: "ほかの人が決めた番号です。戻すときは管理者に伝えてください" };
  await c.query(`DELETE FROM mc_phone_pick WHERE tel = $1`, [p.tel]);
  await reopen(c, p.tel, p.corps || [], p.why);
  return { ok: true, tel: p.tel };
});

/** 確かめ（check=normalize）：夜に作った数字と、いまの表の様子 */
export async function normalizeCheck() {
  await ensureEntityTables(); await ensureHoujinTables();
  const saved = (await P().query(`SELECT result, made_at FROM ${CHK} WHERE id = 3`)).rows[0] || null;
  const live = (await P().query(`SELECT
      (SELECT count(*) FROM mc_corp WHERE gone_at IS NULL)::int AS corps,
      (SELECT count(*) FROM mc_corp WHERE gone_at IS NULL AND corp_no IS NOT NULL)::int AS corps_with_no,
      (SELECT count(*) FROM mc_site WHERE gone_at IS NULL)::int AS sites,
      (SELECT count(*) FROM mc_site_row)::int AS site_rows,
      (SELECT count(*) FROM mc_phone)::int AS phones,
      (SELECT count(*) FROM mc_phone_drop)::int AS phone_drops,
      (SELECT count(*) FROM mc_phone_open)::int AS phones_open,
      (SELECT count(*) FROM mc_corp_rel)::int AS relations,
      (SELECT count(*) FROM mc_phone_pick)::int AS phones_picked,
      (SELECT count(*) FROM mc_houjin)::int AS houjin_records,
      (SELECT count(*) FROM mc_corp c WHERE c.gone_at IS NULL AND c.corp_no IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mc_houjin h WHERE h.no = c.corp_no))::int AS corp_no_not_in_houjin,
      (SELECT count(*) FROM (SELECT p.tel FROM mc_phone p JOIN mc_site s ON s.id = p.site_id GROUP BY p.tel HAVING count(DISTINCT s.corp_id) > 1) z)::int AS phones_on_many_corps`)).rows[0];
  const rowsNow = (await P().query(`SELECT count(*)::int AS n, count(sr.row_id)::int AS with_site FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running' LEFT JOIN mc_site_row sr ON sr.row_id = r.id`).catch(() => ({ rows: [{}] }))).rows[0];
  live.rows_now = rowsNow.n ?? null; live.rows_without_site = rowsNow.n != null ? rowsNow.n - rowsNow.with_site : null;
  const last = saved ? saved.result : null;
  const note = !last ? "まだ組み立てていません（夜の窓に、管理者が mochicall_rebuild_check の check=normalize・fresh=true で動かします。夜の自動は MCCALL_ENTITY_AUTO=1 のときだけ）"
    : `夜に組み立てた数字です（${new Date(saved.made_at).toISOString()}）。読み先は段階2のまま（架電画面はまだ段階2の会社を読みます）`;
  return { ok: !!(last && last.done), progress: entityProgress(), houjin: { progress: houjinProgress(), last: await houjinMeta().catch(() => null) }, live, last, lastAt: saved ? saved.made_at : null, note,
    houjinMB: await P().query(`SELECT round(pg_total_relation_size('mc_houjin') / 1048576.0)::int AS mb`).then((r) => r.rows[0].mb).catch(() => null), edinet: await edinetState().catch(() => null), external: EXTERNAL };
}
const SAMPLE_KEY = randomBytes(16);   // SESSION_SECRET が無い環境だけで使う（決まった文字にすると、印から番号を当てられる）
const SAMPLE_KINDS = ["sf", "rows", "area", "group", "closed", "rel", "open"];
/**
 * 組み立ての正しさを人の目で確かめるための標本（読むだけ。管理者だけ。2026-12-25 オーナー）。
 * kind＝番号の持ち主の決め方（sf・rows・area・group）・rel（関係）・open（決めきれない番号）。seed が同じなら同じ標本になる。
 * ids＝前に返した id。組み立て直したあとに、同じ標本がどうなったかを見る（番号そのものは出さず、サーバーの鍵と seed と番号から作った印で引く。鍵が無いと印から番号は当てられない）
 */
export async function entitySample({ kind = "sf", seed = "a", n = 25, offset = 0, ids = null } = {}) {
  if (!SAMPLE_KINDS.includes(kind)) return { error: "kind は " + SAMPLE_KINDS.join("・") + " のどれかにしてください" };
  await ensureEntityTables(); await ensureHoujinTables();
  seed = String(seed).slice(0, 20); n = Math.min(50, Math.max(1, Math.floor(+n) || 25)); offset = Math.max(0, Math.floor(+offset) || 0);
  const label = seed; seed = createHmac("sha256", process.env.SESSION_SECRET || SAMPLE_KEY).update("mcsample|" + seed).digest("hex");
  const q = async (sql, p) => (await P().query(sql, p)).rows, H = (x) => `left(md5($1 || ${x}), 12)`, want = ids && ids.length ? ids.map((x) => String(x).replace(/^t/, "")).slice(0, 50) : null;
  if (kind === "rel") {
    // 関係の印は「親-子-種類」（会社の番号は組み立て直しても引き継ぐ）。無くなった関係は、2社がいまどうなったか（まとまった先）を返す
    const rs = want ? want.map((x) => x.split("-")).filter((x) => /^\d{1,15}$/.test(x[0]) && /^\d{1,15}$/.test(x[1])).map(([p, c, k]) => ({ p, c, kind: k }))
      : await q(`SELECT parent::text AS p, child::text AS c, kind FROM mc_corp_rel ORDER BY ${H("parent || '-' || child || '-' || kind")} LIMIT $2 OFFSET $3`, [seed, n, offset]);
    const now = new Map((await q(`SELECT parent::text AS p, child::text AS c, kind, src, conf, hint FROM mc_corp_rel WHERE parent = ANY($1::bigint[]) OR child = ANY($1::bigint[])`, [rs.flatMap((x) => [x.p, x.c])])).map((x) => [`${x.p}-${x.c}-${x.kind}`, x]));
    const info = await sampleCorps(q, rs.flatMap((x) => [x.p, x.c]));
    return { kind, seed: label, offset, total: (await q("SELECT count(*)::int AS n FROM mc_corp_rel"))[0].n, items: rs.map((x) => { const id = `${x.p}-${x.c}-${x.kind}`, r = now.get(id); return { id, now: !!r, rel: x.kind, src: r && r.src, conf: r && r.conf, hint: r && r.src === "domain" ? r.hint : undefined, parent: info.get(x.p) || null, child: info.get(x.c) || null }; }) };
  }
  const T = kind === "open" ? "mc_phone_open" : "mc_phone", w = kind === "open" ? "" : `WHERE how = '${kind}'`;
  const tels = want ? await q(`SELECT x.tel, ${H("x.tel")} AS id FROM (SELECT tel FROM mc_phone UNION SELECT tel FROM mc_phone_open) x WHERE ${H("x.tel")} = ANY($2::text[])`, [seed, want])
    : await q(`SELECT tel, ${H("tel")} AS id FROM ${T} ${w} ORDER BY id LIMIT $2 OFFSET $3`, [seed, n, offset]);
  const list = tels.map((x) => x.tel);
  const own = new Map((await q(`SELECT p.tel, p.how, p.kind, s.corp_id::text AS c, s.label FROM mc_phone p JOIN mc_site s ON s.id = p.site_id WHERE p.tel = ANY($1::text[])`, [list])).map((x) => [x.tel, x]));
  const dropped = new Map(); for (const x of await q(`SELECT d.tel, s.corp_id::text AS c, count(*)::int AS n FROM mc_phone_drop d JOIN mc_site_row sr ON sr.row_id = d.row_id JOIN mc_site s ON s.id = sr.site_id WHERE d.tel = ANY($1::text[]) GROUP BY 1, 2`, [list])) push(dropped, x.tel, x);
  const op = new Map((await q(`SELECT tel, corps::text[] AS corps, why FROM mc_phone_open WHERE tel = ANY($1::text[])`, [list])).map((x) => [x.tel, x]));
  const cs = [...own.values()].map((x) => x.c).concat([...dropped.values()].flat().map((x) => x.c), [...op.values()].flatMap((x) => x.corps));
  const info = await sampleCorps(q, cs, new Set(list));
  const at = (c, tel) => { const x = info.get(c); if (!x) return null; const { byTel, ...o } = x; return { ...o, here: byTel.get(tel) || [] }; };
  return { kind, seed: label, offset, total: (await q(`SELECT count(*)::int AS n FROM ${T} ${w}`))[0].n,
    items: tels.map(({ tel, id }) => { const o = own.get(tel), p = op.get(tel), np = normPhone(tel);
      return { id: "t" + id, area: np.prefs.join("・") || np.kindLabel, how: o ? o.how : "open", why: p && p.why, owner: o ? at(o.c, tel) : undefined, others: (o ? (dropped.get(tel) || []).map((x) => x.c) : p ? p.corps : []).slice(0, 8).map((c) => at(c, tel)) }; }) };
}
/** 標本に出す会社のようす（登記名・所在地・行の社名・ドメイン・架電の「番号違い」）。tels＝この番号の行だけを別に返す */
async function sampleCorps(q, corps, tels = null) {
  const ids = [...new Set(corps)], out = new Map(); if (!ids.length) return out;
  for (const c of await q(`SELECT c.id::text AS id, c.corp_no AS no, c.how, c.gone_at IS NOT NULL AS gone, c.merged_into::text AS into, h.name, h.pref, h.city, h.close_date AS close FROM mc_corp c LEFT JOIN mc_houjin h ON h.no = c.corp_no WHERE c.id = ANY($1::bigint[])`, [ids]))
    out.set(c.id, { corp: c.id, no: c.no || "", reg: c.name ? [c.name, c.pref, c.city, c.close ? "閉鎖 " + c.close : ""].filter(Boolean).join(" ") : "", how: c.how || "", ...(c.gone ? { gone: true, into: c.into } : {}), rows: 0, names: [], byTel: new Map() });
  //   1社につき2000行まで読む（行の多い会社が混ざっても、ほかの会社の行が欠けないように、会社ごとに区切る）。行の数は全部を数えた数
  const rs = await q(`SELECT x.c, x.total, COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co, COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel,
      COALESCE(r.data->>'companyUrl', r.data->>'company_url', '') AS url, COALESCE(NULLIF(r.data->>'companyAddress',''), NULLIF(r.data->>'住所',''), NULLIF(r.data->>'所在地',''), NULLIF(r.data->>'本社所在地',''), NULLIF(r.data->>'address',''), NULLIF(r.data->>'都道府県',''), '') AS addr,
      (concat_ws(' ', r.data->>'callResult', r.data->>'lastCalledComment', r.data->>'lastActivityComment') ~ $2) AS neg
    FROM (SELECT s.corp_id::text AS c, sr.row_id, count(*) OVER w0 ::int AS total, row_number() OVER (PARTITION BY s.corp_id ORDER BY sr.row_id) AS k
      FROM mc_site s JOIN mc_site_row sr ON sr.site_id = s.id WHERE s.corp_id = ANY($1::bigint[]) WINDOW w0 AS (PARTITION BY s.corp_id)) x JOIN mochica_bales_rows r ON r.id = x.row_id WHERE x.k <= 2000 ORDER BY x.row_id`, [ids, NEG_WORDS]);
  for (const r of rs) {
    const o = out.get(r.c); if (!o) continue; o.rows = r.total; if (r.total > 2000) o.cut = "2000行までを見ました";
    const name = nfkc(r.co).slice(0, 60), k = normPhone(r.tel).key; if (o.names.length < 4 && !o.names.includes(name)) o.names.push(name);
    if (!tels || !tels.has(k)) continue;
    const a = o.byTel.get(k) || []; if (!o.byTel.has(k)) o.byTel.set(k, a);
    const line = [name, nfkc(r.addr).slice(0, 24), normDomain(r.url).domain || "", r.neg ? "番号違いの記録" : ""].filter(Boolean).join(" | "), e = a.find((x) => x.row === line);
    if (e) e.n++; else if (a.length < 5) a.push({ row: line, n: 1 });
  }
  return out;
}
/** 社名の芯が1字の会社（「株式会社林」など）が、法人格や県の違いを越えて1社にまとまっている数（読むだけ） */
export async function entityShortNames() {
  await ensureEntityTables();
  const rs = (await P().query(`SELECT s.corp_id::text AS c, x.co, x.tel, x.addr, k.corp_no AS no FROM (SELECT r.id, COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co, COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel,
      COALESCE(NULLIF(r.data->>'companyAddress',''), NULLIF(r.data->>'住所',''), NULLIF(r.data->>'所在地',''), NULLIF(r.data->>'本社所在地',''), NULLIF(r.data->>'address',''), NULLIF(r.data->>'都道府県',''), '') AS addr FROM mochica_bales_rows r) x
    JOIN mc_site_row sr ON sr.row_id = x.id JOIN mc_site s ON s.id = sr.site_id JOIN mc_corp k ON k.id = s.corp_id WHERE length(x.co) BETWEEN 1 AND 16`)).rows;
  const m = new Map(); let rows = 0, seen = 0;
  for (const r of rs) {
    if (++seen % 5000 === 0) await tick();   // ほかの人の画面を待たせない
    const n = normName(r.co); if (n.core.length !== 1 || skipKind(r.co)) continue; rows++;
    const p = normPhone(r.tel), pref = normAddress(r.addr).pref || (p.kind === "fixed" && p.prefs.length === 1 ? p.prefs[0] : "");
    let o = m.get(r.c); if (!o) m.set(r.c, o = { names: new Set(), cls: new Set(), prefs: new Set(), rows: 0, no: r.no || "" }); o.rows++; if (o.names.size < 6) o.names.add(nfkc(r.co)); if (n.cls) o.cls.add(clsGroup(n.cls)); if (pref) o.prefs.add(pref);
  }
  const all = [...m.values()], out = (o) => ({ names: [...o.names], rows: o.rows, legalKinds: [...o.cls], prefs: [...o.prefs].slice(0, 8), no: o.no });
  const cls = all.filter((o) => o.cls.size > 1), pref = all.filter((o) => o.prefs.size > 1);
  return { rows, corps: all.length, withNo: all.filter((o) => o.no).length, manyLegalKinds: cls.length, manyPrefs: pref.length, examples: [...cls, ...pref.filter((o) => o.cls.size < 2)].slice(0, 40).map(out) };
}
/** 読み先を正規化した会社に変えたら何が変わるかの見込み（読むだけ。数えるだけで、何も切り替えない）。いまの読み先＝段階2・統合リードと比べる */
export async function entityReadDiff() {
  await ensureEntityTables();
  const one = async (sql) => (await P().query(sql)).rows[0], bad = (e) => ({ error: String(e.message).slice(0, 120) });
  const own = (await one("SELECT to_regclass('mc_owner') IS NOT NULL AS ok")).ok ? "SELECT cid, name FROM mc_owner WHERE cid IS NOT NULL" : "SELECT NULL::bigint AS cid, NULL::text AS name WHERE false";
  // 行 → 段階2の会社 → 正規化した会社の組は1回だけ数えて、使い回す（37万行を何度も読まない）
  const r = await one(`WITH x AS MATERIALIZED (SELECT m.company_id AS o, s.corp_id AS c, count(*)::int AS n FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
        JOIN mc_company_row m ON m.row_id = r.id JOIN mc_site_row sr ON sr.row_id = r.id JOIN mc_site s ON s.id = sr.site_id GROUP BY 1, 2),
      so AS (SELECT o, count(*)::int AS k, sum(n)::int AS n FROM x GROUP BY o), sc AS (SELECT c, count(*)::int AS k, sum(n)::int AS n FROM x GROUP BY c),
      w AS MATERIALIZED (SELECT x.o, x.c, o.name FROM x JOIN (${own}) o ON o.cid = x.o), wc AS (SELECT c, count(DISTINCT name) AS k FROM w GROUP BY c), wo AS (SELECT o, count(DISTINCT c) AS k FROM w GROUP BY o)
    SELECT json_build_object('stage2', (SELECT count(*) FROM so), 'corps', (SELECT count(*) FROM sc), 'rows', (SELECT sum(n) FROM so), 'uni', (SELECT count(*) FROM mochica_bales_uni)) AS size,
      (SELECT json_build_object('stage2_split', count(*), 'into_corps', COALESCE(sum(k),0), 'rows', COALESCE(sum(n),0)) FROM so WHERE k > 1) AS split,
      (SELECT json_build_object('corps_merging', count(*), 'from_stage2', COALESCE(sum(k),0), 'rows', COALESCE(sum(n),0)) FROM sc WHERE k > 1) AS merge,
      json_build_object('owned_stage2', (SELECT count(*) FROM wo), 'owned_corps', (SELECT count(*) FROM wc), 'corps_two_owners', (SELECT count(*) FROM wc WHERE k > 1), 'owned_split', (SELECT count(*) FROM wo WHERE k > 1)) AS owner`);
  return {
    ...r,
    leads: await one(`SELECT count(DISTINCT d.row_id)::int AS rows_losing_phone, count(DISTINCT c.id)::int AS call_leads_losing_phone FROM mc_phone_drop d LEFT JOIN mc_call_leads c ON c.row_id = d.row_id`).catch(bad),
    leadCorps: await one(`SELECT count(*)::int AS leads, count(DISTINCT m.company_id)::int AS stage2, count(DISTINCT s.corp_id)::int AS corps FROM mc_call_leads c JOIN mc_company_row m ON m.row_id = c.row_id JOIN mc_site_row sr ON sr.row_id = c.row_id JOIN mc_site s ON s.id = sr.site_id`).catch(bad),
  };
}
// 外のデータ（グループ・親子）を取れるか（2026-12-14 に調べた。鍵・登録が要るものは使っていない）
export const EXTERNAL = {
  houjin: "国税庁の法人番号公表サイトの全件データ：登録も鍵も要らない（無料）。夜の窓に読む（いまは管理者が手で動かす。週1回の自動は MCCALL_HOUJIN_AUTO=1 のとき）。親子・グループの情報は無い（合併の承継先だけある）",
  gbizinfo: "gBizINFO：API にはトークンの申請（無料・利用者登録）が要る。中身は法人の基本情報・補助金・届出・表彰・財務などで、親会社・子会社・グループの情報は無い",
  edinet: "EDINET（有価証券報告書の「関係会社の状況」）：API v2 は API キーの発行（無料・アカウント登録と電話の確認）が要る。上場会社などの提出会社と、その親会社・子会社・関連会社だけ。キーを環境変数 EDINET_API_KEY に入れて、管理者が手で動かしたときだけ読む（mcedinet.js）",
};

/** 管理者の API と、夜の窓の自動の組み立て（毎晩1回。MCCALL_ENTITY_AUTO=1 のときだけ。法人番号の取り込みを試し終えてから） */
export function registerMcEntity(app, { adminOnly, getOwner = null }) {
  _sfOwner = getOwner;
  ensureEntityTables().catch(() => {});
  app.get("/api/mccall/normalize", adminOnly(async (req, res) => {
    const out = { ok: true, progress: entityProgress() };
    if (req.query && (req.query.check === "1" || req.query.check === "normalize")) out.check = await normalizeCheck();
    res.json(out);
  }));
  // 標本と、読み先を変えたときの見込み（どちらも読むだけ）
  app.get("/api/mccall/normalize/sample", adminOnly(async (req, res) => {
    const q = req.query || {}, r = q.kind === "diff" ? await entityReadDiff() : q.kind === "short" ? await entityShortNames() : await entitySample({ kind: q.kind, seed: q.seed, n: q.n, offset: q.offset, ids: q.ids ? String(q.ids).split(",") : null });
    res.status(r.error ? 400 : 200).json(r);
  }));
  // 今すぐ組み立てる（夜の窓の外は断る。force=1 で通す）。裏で動かし、すぐ返す
  app.post("/api/mccall/normalize/step", adminOnly(async (req, res) => {
    const why = nightRefuse(req, "会社データの組み立て");
    if (why) return res.status(409).json({ error: why, night: true, canForce: true });
    if (_st.running) return res.json({ ok: true, started: false, progress: entityProgress() });
    const wait = req.body && req.body.wait === true;
    const p = entityStep({ force: true, sf: !(req.body && req.body.sf === false) });
    if (wait) return res.json({ ok: true, ...(await p) });
    p.catch(() => {});
    res.json({ ok: true, started: true, note: "裏で組み立てを始めました。数分おいて check=normalize で数字を見てください" });
  }));
  if (process.env.MCCALL_ENTITY_AUTO !== "1") return;   // 夜の自動は MCCALL_ENTITY_AUTO=1 のときだけ（2026-12-14：田中さんの許可が出るまでは、管理者が手で動かす）
  regNightJob("entity", "会社データの組み立て（法人・事業所・電話の持ち主・関係）", () => ({ running: _st.running, note: _st.note || _st.step || "まだ動いていません" }));
  let doneKey = "";
  onNightTick(async () => {
    if (_st.running || doneKey === nightKey()) return;
    if (!houjinDisabled() && !houjinSettledTonight()) return;   // 法人番号の取り込み（要るなら）が終わるまで待つ
    const r = await entityStep({});
    if (r.done) doneKey = nightKey();
  });
}
