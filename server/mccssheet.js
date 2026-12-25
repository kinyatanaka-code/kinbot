// CS管理の「更新進捗シート」の取り込み（2026-12-15 福井さん「今期の分をこのシートをもとにすべて埋めて」「✖企業は来期に表示されないように」）
//   シート（ユーザー更新進捗一覧）の1行＝1社の今期の更新。会社×更新月で、更新管理の手入力の列（mc_cs_renew）に入れる。
//   顧客リスト（MOCHICA の CSV）に無い会社（解約した会社など）も、シートにあれば今期に出す（福井さんの答え「出す」）。
//     その会社は鍵を「n:会社名キー」にして、シートの名前・プランで出す（リスト外の印を付ける）。
//   すでに更新を済ませて CSV の有料終了月が来期に進んだ会社も、今期の行はシートの更新月で残る（今期の結果を見返せるように）。
//   入れ方：fill（既定）＝SHOBO で空いている項目だけシートの値で埋める（CS が SHOBO で入れた値は変えない）／over＝シートに値がある項目は上書き
//   シートは読むだけで、書きかえない。取り込みは管理者が押したときだけ（自動では回さない）
//   2026-12-25 オーナー「ユーザー更新の最新状況はこのスプシの〇✕を正とする」→ 取り込み元を【FY27】CS管理シートに替え、
//     truth＝確度・状況・計上は表の値で上書き、ほかは fill と同じく空だけ埋める入れ方を足した。
//     ただし SHOBO の画面で人が最近直した確度・状況・計上は上書きしない（manualEdits で見つけて、一覧で返す）
import { normCompanyKey } from "./db.js";
import { RN_PLANS, RN_KAKUDO, RN_JOUKYOU, RN_WF, RN_LOST, RN_WON, RENEW_STAGES } from "./mccs.js";

// 【FY27】CS管理シート（12/25 から正）。12/15 に取り込んだ「更新進捗シート」1bSPJ2i0… は同じ表の古い写しで、49社の値がずれていた
export const SHEET_ID = "1OhL73E1necBElUJYwB0faYQfCWDDZFsXnwprrX4AcBI";
export const SHEET_NAME = "【FY27】CS管理シート";
// truth で表の値を正にする列（mc_cs_renew の列名）
export const TRUTH_COLS = ["kakudo", "joukyou", "keijo"];
export const SHEET_RANGE = "ユーザー更新進捗一覧!A1:AK1500";
const MAX_ROWS = 3000;

const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const para = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, n);
// 見出しは「ＷＦ\n有無」のように全角・改行が混ざるので、そろえてから比べる
const hkey = (v) => String(v ?? "").normalize("NFKC").replace(/\s+/g, "");
// シートの見出し → 項目。同じ名前の列（LINE の「プラン」「開始月」など）があるので、名前が完全に同じ列だけ当てる
const HEAD = { "ID": "coid", "企業名": "name", "更新月": "ym", "プラン_更新前": "planBefore", "プラン_更新後": "planAfter", "内部取引率": "rate", "確度": "kakudo", "状況": "joukyou",
  "Sarcus回収": "sarcus", "計上": "keijo", "WF有無": "wfNeed", "WF進捗": "wfDone", "サーカスNo.": "sarcusNo", "他社検討状況": "rival", "受失注項目": "result", "メモ": "memo" };

export const sheetYm = (v) => { const m = String(v || "").normalize("NFKC").trim().match(/^(\d{4})[\/\-.年](\d{1,2})/); return m && +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${m[2].padStart(2, "0")}` : ""; };
const bool = (v) => /^(true|1|済|〇|○|✓|yes)$/i.test(String(v ?? "").trim());

// 受注項目は、シートの選択肢の文言が SHOBO と少しちがう（レベル3・4は「（リッチメッセージ、選考機能、自動アクション）」が2回入っている）。
//   末尾の（レベルN）の番号で、SHOBO の受注項目に当てる
const wonLevel = (v) => { const m = String(v).match(/（レベル(\d)）$/); return (m && RN_WON.find((w) => w.endsWith(`（レベル${m[1]}）`))) || ""; };
// シートの値（2次元の配列）を、決まった形の行にする。選択肢にない値は空にして、何がおかしかったかを返す
export function sheetParse(values) {
  const vals = Array.isArray(values) ? values : [];
  // 見出しの行を探す（いまのシートは2行目。1行目はまとめの見出し）
  let hi = -1;
  for (let i = 0; i < Math.min(vals.length, 6); i++) { const h = (vals[i] || []).map(hkey); if (h.includes("企業名") && h.includes("更新月")) { hi = i; break; } }
  if (hi < 0) return { error: "シートに「企業名」「更新月」の見出しが見つかりません。シートの形が変わっていないか確かめてください。", rows: [], odd: [] };
  const col = {};
  (vals[hi] || []).forEach((h, i) => { const k = HEAD[hkey(h)]; if (k && col[k] == null) col[k] = i; });
  const g = (r, k) => (col[k] == null ? "" : r[col[k]]);
  const rows = [], odd = [];
  const pick = (r, k, list, name, fix) => { const v = line(g(r, k), 200); if (!v) return ""; if (list.includes(v)) return v; const f = fix && fix(v); if (f) return f; odd.push(`${name}：${k}「${v.slice(0, 30)}」`); return ""; };
  for (const r of vals.slice(hi + 1)) {
    if (!Array.isArray(r)) continue;
    const name = line(g(r, "name"), 120); if (!name) continue;
    const ym = sheetYm(g(r, "ym"));
    if (!ym) { odd.push(`${name}：更新月「${line(g(r, "ym"), 20)}」を読めない`); continue; }
    let rate = null; const rt = String(g(r, "rate") ?? "").normalize("NFKC").trim().replace(/%$/, "");
    if (rt) { let n = Number(rt); if (Number.isFinite(n)) { if (n > 1) n /= 100; if (n >= 0 && n <= 1) rate = Math.round(n * 1000) / 1000; } if (rate == null) odd.push(`${name}：内部取引率「${rt.slice(0, 10)}」`); }
    // WF：シートは「有無（あり/なし）」と「進捗（済み）」の2列。SHOBO は1列（不要／済み／空＝要るがまだ）
    const wfDone = line(g(r, "wfDone"), 10), wfNeed = line(g(r, "wfNeed"), 10);
    const wf = wfDone === "済み" ? "済み" : wfNeed === "なし" ? "不要" : "";
    const sarNo = line(g(r, "sarcusNo"), 300);
    rows.push({ coid: line(g(r, "coid"), 20).normalize("NFKC"), name, cycle: ym,
      planBefore: pick(r, "planBefore", RN_PLANS, name), planAfter: pick(r, "planAfter", RN_PLANS, name), rate,
      kakudo: pick(r, "kakudo", RN_KAKUDO, name), joukyou: pick(r, "joukyou", RN_JOUKYOU, name),
      sarcus: bool(g(r, "sarcus")), keijo: bool(g(r, "keijo")), wf: RN_WF.includes(wf) ? wf : "",
      sarcusNo: /^(https?:\/\/[^\s<>"]+|[\w-]{1,40})$/.test(sarNo) ? sarNo : "", rival: line(g(r, "rival"), 200),
      result: pick(r, "result", [...RN_LOST, ...RN_WON], name, wonLevel), memo: para(g(r, "memo"), 2000) });
    if (rows.length >= MAX_ROWS) break;
  }
  return { rows, odd };
}

// シートの行を、顧客リストの会社に当てる。当て方：シートの ID（MOCHICA の会社ID）→ 社名（株式会社などを外して比べる）
//   custRows＝顧客リストの行（CSV があるときは CSV の会社だけを渡す）、accts＝CSV のアカウント（会社ID → 会社の鍵）
//   当たらない会社は「n:会社名キー」を鍵にして、リスト外として入れる
//   会社名キーを顧客2万社ぶん作ると続けて50ms以上かかるので、2000社ごとに手を放して、ほかの人の頼みを先に通す
const yieldNow = () => new Promise((r) => setImmediate(r));
export async function sheetMatch(rows, custRows, accts = [], aidOf) {
  const byCo = new Map(), byName = new Map();
  for (const a of accts || []) if (a && a.aid) { for (const k of [a.coid, a.mcid]) { const c = String(k || "").normalize("NFKC").trim(); if (c && !byCo.has(c)) byCo.set(c, a.aid); } }
  const nameOf = new Map();
  let i = 0;
  for (const r of custRows || []) {
    if (++i % 2000 === 0) await yieldNow();
    const aid = aidOf(r); if (!aid) continue;
    nameOf.set(aid, r.name || "");
    const c = r.csvRow || {};
    for (const k of [c.coid]) { const s = String(k || "").normalize("NFKC").trim(); if (s && !byCo.has(s)) byCo.set(s, aid); }
    for (const n of [r.name, c.name]) { const k = normCompanyKey(n || ""); if (k && !byName.has(k)) byName.set(k, aid); }
  }
  const out = [], seen = new Set(); let byId = 0, byNm = 0, off = 0, dup = 0;
  for (const s of rows || []) {
    const key = normCompanyKey(s.name);
    let aid = (s.coid && byCo.get(s.coid)) || "", how = "id";
    if (!aid && key) { aid = byName.get(key) || ""; how = "name"; }
    let inList = !!aid;
    if (!aid) { if (!key) continue; aid = ("n:" + key).slice(0, 82); how = "off"; inList = false; }
    if (seen.has(aid + "|" + s.cycle)) { dup++; continue; }   // 同じ会社・同じ月が2行あれば上の行を使う
    seen.add(aid + "|" + s.cycle);
    if (how === "id") byId++; else if (how === "name") byNm++; else off++;
    out.push({ ...s, aid, inList, how, listName: inList ? nameOf.get(aid) || s.name : s.name });
  }
  return { rows: out, n: { byId, byName: byNm, off, dup } };
}

// 1社の今の値（mc_cs_renew の行）とシートの値から、書く列を決める。
//   fill：SHOBO で空いている項目だけ／over：シートに値がある項目は上書き（シートが空の項目は SHOBO の値を残す）
//   truth：確度・状況・計上は表の値で上書き（計上は表で未なら未に戻す）、ほかは fill と同じ（2026-12-25 オーナー「表の〇✕を正」）
//   Sarcus回収と計上は「済」だけを写す（シートで未でも、SHOBO で済にしたものは戻さない）。回収済みなら進捗も最後の段（画面の決まりと同じ）
export function sheetPatch(cur, s, mode = "fill") {
  const c = cur || {}, p = {};
  const over = mode === "over", truth = mode === "truth";
  const put = (col, v, force) => { if (v === "" || v == null) return; const now = c[col]; if (over || force ? String(now ?? "") !== String(v) : (now == null || now === "")) p[col] = v; };
  put("plan_after", s.planAfter); put("kakudo", s.kakudo, truth); put("joukyou", s.joukyou, truth); put("wf", s.wf); put("sarcus_no", s.sarcusNo);
  put("rival", s.rival); put("result", s.result); put("memo", s.memo);
  if (s.rate != null && (over ? Number(c.rate) !== s.rate || c.rate == null : c.rate == null)) p.rate = s.rate;
  if (s.sarcus && !c.sarcus) p.sarcus = true;
  // まだ行の無い会社で表が未なら、書かなくても未のまま
  if (truth) { if (!!c.keijo !== !!s.keijo && (cur || s.keijo)) p.keijo = !!s.keijo; }
  else if (s.keijo && !c.keijo) p.keijo = true;
  const last = RENEW_STAGES[RENEW_STAGES.length - 1];
  if (s.sarcus && c.stage !== last) p.stage = last;
  return p;
}

// SHOBO の画面で人が直した確度・状況・計上を、活動記録（mc_cs_history の kind='renew'）から拾う。
//   画面で直すと「更新（2026/12 終了分）：確度 △ → 〇、計上 未 → 済」の形で残る（mccs.js の PUT /renew）。
//   シートの取り込み・取り込みの取り消しの記録（本文に「更新進捗シート」）は人の手直しに数えない。
//   返す：「aid|cycle|列」→ { aid, cycle, col, at, by, to }（同じ列を何度も直したら最後の1回）
const MANUAL_LBL = { 確度: "kakudo", 状況: "joukyou", 計上: "keijo" };
export function manualEdits(hist) {
  const m = new Map();
  for (const h of hist || []) {
    const b = String((h && h.body) || "");
    if (!b || b.includes("更新進捗シート")) continue;
    const cm = b.match(/^更新（(\d{4})\/(\d{2}) 終了分）：([\s\S]*)$/); if (!cm) continue;
    const cycle = `${cm[1]}-${cm[2]}`;
    for (const part of cm[3].split("、")) {
      const lm = part.match(/^(確度|状況|計上) ([\s\S]*?) → ([\s\S]*)$/); if (!lm) continue;
      const col = MANUAL_LBL[lm[1]], k = `${h.aid}|${cycle}|${col}`, at = new Date(h.at).getTime() || 0, prev = m.get(k);
      if (!prev || at >= prev.t) m.set(k, { aid: h.aid, cycle, col, at: h.at, by: h.by_user || "", to: lm[3], t: at });
    }
  }
  return m;
}

// 前の更新で確度✕だった会社は、次の更新（12か月以内）を出さない（2026-12-15 福井さん「✖企業は来期に表示されないように」）。
//   ✕＝更新しない見込みなので、来期の表に残すと数字（目標・社数）が膨らむ。12か月より先に別の契約で戻ってきた会社は出す
const ymN = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
export function lostIndex(renewRows) {
  const m = new Map();
  for (const r of renewRows || []) if (r && r.kakudo === "✕" && /^\d{4}-\d{2}$/.test(r.cycle || "")) (m.get(r.aid) || m.set(r.aid, []).get(r.aid)).push(r.cycle);
  return m;
}
export function lostBefore(lost, aid, end) {
  if (!/^\d{4}-\d{2}$/.test(end || "")) return "";
  const n = ymN(end); let hit = "";
  for (const c of lost.get(aid) || []) { const d = n - ymN(c); if (d > 0 && d <= 12 && c > hit) hit = c; }
  return hit;
}

// 顧客リストの外（n:…）の会社の鍵を、シートの社名から作る（画面や試験で同じ鍵を作るため）
export const offAid = (name) => { const k = normCompanyKey(name || ""); return k ? ("n:" + k).slice(0, 82) : ""; };
