// MOCHICALL：架電メモから会社の情報（検討時期・採用目標人数・採用ニーズ など）を最新にする（2026-12-22 福井さん）
//
// なぜ作ったか：
//   架電メモに「6月から検討」「27卒は5名採用予定」「母集団形成に困っている」と書いても、会社の情報（mc_call_leads.hearing）は
//   ・ラベル付きの書き方（「検討時期：6月」）しか読まず
//   ・空欄のときしか入れず（前の古い値が残り続ける）
//   ・担当者と話せた記録のときしか保存しなかった（受付で聞いた「採用は5名」は残らない）。
//   ここでメモをふつうの文のまま読み、新しく聞いた値を「最新」として上書きする（福井さん決定：メモで上書き。その通話で手で直した欄だけはメモより先）。
//
// 読み方：AI は使わない（お金がかからない）。決まった言い方だけを正規表現で拾う。拾えないものは拾わない（それらしい値で埋めない）。
//   「担当者不在」のような架電の様子を採用の困りごとと取り違えないよう、困りごとは「困って・課題・悩み」などが同じ文にあるときだけ読む。
//
// 過去のメモ（MOCHICALL の記録）からのまとめての更新は、17:00 以降に1回だけ（福井さん「更新は17:00以降」）。
//   古いメモで、あとから手で入れた値を上書きしないよう「その会社の情報が最後に更新された時刻（hearing.at）より新しいメモ」か「空欄」だけに入れる。
//   変えた値は mc_memo_facts_log に前の値と一緒に残し、まとめて戻せる（/api/mccall/memo-facts/undo）。
import { getSettings, saveSettings } from "./db.js";

const nk = (s) => String(s ?? "").normalize("NFKC");
const MONTH_RE = "(1[0-2]|[1-9])";
// ヒアリングの鍵と画面の名前（server/mchearing.js の label と同じ）
export const MEMO_KEYS = { when: "検討時期", start28: "28卒の選考開始", target: "採用目標人数", hired: "内定承諾人数", contact: "接触人数", need: "採用ニーズ", line: "LINE", ats: "採用管理ツール" };
const NUM_KEYS = new Set(["target", "hired", "contact"]);

// 文に分ける。メモは「。」・改行・「／」で区切って書かれることが多い
const sentences = (t) => t.split(/[\n。！!？?／]+/).map((s) => s.trim()).filter(Boolean);
// 過去の話（「去年は」「前年度」「実績」）なら、今年の目標・今の時期として読まない
const PAST = /(去年|昨年|前年|前期|昨年度|前年度|実績|以前|前回は|26卒)/;
// 新卒以外の採用の話（「中途は2名」）は、新卒の採用目標として読まない
const NOT_NEWGRAD = /(中途|キャリア採用|アルバイト|バイト|パート|派遣)/;
// 否定（「困っていない」「課題はない」）
const NO_PAIN = /(特に)?(困って(い)?(ない|ません)|課題(は|も)?(特に)?(ない|無い|なし|ありません)|悩み(は|も)?(特に)?(ない|無い|なし|ありません)|問題(は|も)?(特に)?(ない|無い|なし|ありません))/;
const PAIN_CTX = /(困|課題|悩|ニーズ|苦戦|苦労|大変|足りな|不足|うまくいかな|上手くいかな|改善したい|解決したい|増やしたい|減らしたい)/;
// 言葉のすぐ後ろ（区切り＝空白・読点・句点まで、16字まで）。「〜は課題感はないが」のような打ち消しを、その言葉にだけ当てるため
const clauseAfter = (s, end, n = 16) => { const t = s.slice(end, end + n); const cut = t.search(/[\s、。,；;]/); return cut < 0 ? t : t.slice(0, cut); };
const NEG_AFTER = /(ない|なく|なし|無し|無い|じゃない|ではない|ではなく|なかった|おらず|ません)/;
const NEG_USE ="(使って|利用して|導入して|入れて|やって)(い)?(ない|ません)|未導入|やめ|解約|なし|無し";

const monthOf = (m) => { const n = +m; return n >= 1 && n <= 12 ? `${n}月` : ""; };
const addMonth = (at, k) => { const d = new Date(new Date(at).getTime() + 9 * 3600e3); return `${((d.getUTCMonth() + k) % 12) + 1}月`; };

// メモ1つから、ヒアリングの鍵ごとの値と、読み取ったもとの言葉（why）を返す。
//   opts.at：メモを書いた日時（「来月から検討」の「来月」を決める）。opts.pains：[[困りごとの名前, 正規表現の文字列]]（mccall.js の PAINS）
//   opts.choices：{ pains:[], who:[] }（mccall.js の NEED_CHOICES）
export function readMemoHearing(memo, { at = new Date(), pains = [], choices = { pains: [], who: [] } } = {}) {
  const t = nk(memo).replace(/\r/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
  const vals = {}, why = {};
  if (!t.trim()) return { vals, why };
  const put = (k, v, w) => { if (v == null || v === "" || Object.hasOwn(vals, k)) return; vals[k] = v; why[k] = String(w || "").trim().slice(0, 40); };
  const ss = sentences(t);
  for (const s of ss) {
    // ── 28卒の選考開始（「28卒の選考は3月から」「選考開始時期：3月」）。27卒の話は読まない。検討時期より先に見る（「3月から選考開始」を検討時期にしない）
    { const m = new RegExp(`選考(?:の)?(?:開始)?(?:時期|予定)?(?:は|が|:)?\\s*${MONTH_RE}月`).exec(s) || new RegExp(`${MONTH_RE}月(?:頃|ごろ|中|以降|から|に|末)*(?:の)?選考`).exec(s);
      if (m && !/27卒/.test(s) && !PAST.test(s)) put("start28", monthOf(m[1]), m[0]);
      else if (/選考(?:の)?(?:開始)?(?:時期)?(?:は|が|:)?\s*(?:まだ)?未定/.test(s) && !/27卒/.test(s)) put("start28", "未定", "選考開始は未定"); }
    // ── 検討時期（「検討時期：6月」「6月から検討」「来月検討」「検討時期は未定」）
    //   「検討時期夏ごろ6月」のように、時期と月のあいだに短い言葉が入る書き方も読む（2026-12-22 一括更新の確かめで拾えていなかった）。
    //   あいだに「未定」「、」があるときは読まない（「検討時期未定、3月に再架電」を3月にしない）
    { const lab = new RegExp(`検討(?:開始)?(?:時期|予定)(?:は|が|:)?([^0-9。、,\\n]{0,6}?)${MONTH_RE}月`).exec(s);
      const after = new RegExp(`${MONTH_RE}月(?:頃|ごろ|中|中旬|下旬|上旬|以降|から|に|末|あたり)*(?:に|から|で)?(?:再)?(?:検討|考え|動き|動く|見直|比較|話を聞)`).exec(s);
      let m = (lab && !/未定|過ぎ|終わ/.test(lab[1]) ? Object.assign([lab[0], lab[2]], { index: lab.index }) : null)
        || new RegExp(`検討(?:開始)?(?:時期|予定)?(?:は|が|:)?\\s*${MONTH_RE}月`).exec(s) || after;
      // 「12月検討2月更新」：「検討」のすぐ前に月があれば、そちらが検討の月（後ろの「2月」は更新の月）。2026-12-22 一括更新の確かめで2月にしていた
      if (m && after && m !== after && /\d月$/.test(s.slice(0, m.index))) m = after;
      const next = /(再来月|来月)(?:頃|ごろ|中|以降|から|に|末)*(?:に|から)?(?:再)?(?:検討|考え|動き|動く|見直)/.exec(s);
      if (m && !/選考/.test(s.slice(Math.max(0, m.index - 4), m.index + m[0].length + 4)) && !PAST.test(s)) put("when", monthOf(m[1]), m[0]);
      else if (next) put("when", addMonth(at, next[1] === "再来月" ? 2 : 1), next[0]);
      else if (/(検討(?:開始)?時期|検討時期|時期)(?:は|も|:)?\s*(?:まだ)?未定/.test(s)) put("when", "未定", "検討時期は未定"); }
    // ── 内定承諾人数（「内定承諾3名」「内定者は2名」）。辞退は読まない
    //   型の「・内定承諾人数:1」のように単位が無い書き方も、「:」のあとの数なら読む
    //   「内定承諾人数:60%」の％は割合なので人数にしない（2026-12-22 一括更新で 12→60 にしていた）
    { const m = /内定承諾(?:人数|数|者数)?\s*:\s*(\d{1,4})(?![\d.%])/.exec(s) || /内定(?:承諾)?(?:者)?(?:数|人数)?(?:は|が|:)?\s*(?:現在|今|いま)?\s*(\d{1,4})\s*(?:名|人)/.exec(s);
      if (m && !PAST.test(s.slice(0, m.index + 2)) && !/辞退/.test(m[0])) put("hired", +m[1], m[0]); }
    // ── 接触人数（「接触人数30名」「接触できているのは20人」）
    //   型の「・接触人数:80」（単位なし）を先に読む。「面接接触は2人」は面接の人数なので読まない（2026-12-22 一括更新で 80→2 にしていた）
    { const m = /(?<!面接)接触(?:人数|数)\s*:\s*(\d{1,5})(?![\d.%])/.exec(s) || /(?<!面接)接触(?:人数|数|できている(?:人数|数|の)?)?(?:は|が|:)?\s*(?:約|およそ)?\s*(\d{1,5})\s*(?:名|人)/.exec(s);
      if (m && !PAST.test(s)) put("contact", +m[1], m[0]); }
    // ── 採用目標人数（「採用目標5名」「5名採用予定」「10人くらい採りたい」）。中途・アルバイト・去年の実績は読まない
    { const m = /採用目標(?:人数|数)?\s*:\s*(\d{1,4})(?![\d.%])/.exec(s) || /(?:採用(?:目標|予定)(?:人数|数)?|採用(?:人数|数)|目標(?:人数)?|採りたい|取りたい|採用したい)(?:は|が|:)?\s*(?:約|およそ|年間|毎年)?\s*(\d{1,4})\s*(?:名|人)/.exec(s)
        || /(\d{1,4})\s*(?:名|人)(?:ほど|くらい|ぐらい|程度|前後)?(?:を)?(?:採用(?:予定|したい|目標|する予定)|採りたい|取りたい|採る予定|の採用(?:予定|目標))/.exec(s);
      const head = m ? s.slice(Math.max(0, m.index - 12), m.index + m[0].length) : "";
      if (m && !/内定|接触|応募|エントリー|説明会/.test(head) && !(NOT_NEWGRAD.test(head) && !/新卒|2[6-9]卒/.test(head)) && !PAST.test(head)) put("target", +m[1], m[0]); }
    // ── LINE（採用で使っているか）
    { if (new RegExp(`(LINE|ライン)(?:公式)?(?:アカウント)?(?:は|を|も)?(?:${NEG_USE})`, "i").test(s)) put("line", "利用していない", "LINE は使っていない");
      // 「使っている」と書いてあるときだけ読む。「公式LINE」という言葉だけでは読まない（2026-12-22 一括更新の確かめで、
      //   「公式ライン効果見込めない」「公式LINEなどで内定辞退改善」（こちらの提案の話）を「使っている」にしていたため）
      //   「公式LINEで学生に配信している」のように、あいだに短い言葉（8字まで）が入っても読む
      //   LINE WORKS（社内のチャット）は採用の LINE ではないので読まない（2026-12-22 一括更新の確かめ）
      else { const m = /(?:LINE|ライン)(?!\s*(?:WORKS|ワークス))(?:公式)?(?:アカウント)?(?:は|を|で|も)?[^。、,\n]{0,8}?(?:運用して|運用中|配信して|使って(?:い|る|お)|利用して(?:い|る|お)|利用中|導入して(?:い|る|お)|導入済|活用して(?:い|る|お)|やって(?:い|る))/i.exec(s);
        const end = m ? m.index + m[0].length : 0;
        // 「LINE を導入したい」「LINE は検討中」「効果があるか見定める」はまだ使っていないので読まない。「〜使っていない」も読まない
        //   「LINEを使ってるは聞けていない」も読まない（聞けていない・分からない）
        if (m && !/(したい|検討|予定|興味|提案|考え|ほしい|欲しい|効果|見定|かどうか|聞け|聞いて|確認|わから|分から|不明)/.test(s.slice(m.index, end + 12)) && !/^(?:ない|ません|なかった|る?か)/.test(s.slice(end, end + 4))) put("line", "利用している", m[0]); } }
    // ── 採用管理ツール（「ATS は使っていない」「HRMOS を使っている」）。名前は mchearing.js の ATS_NAMES の言い方だけ
    { if (new RegExp(`(ATS|採用管理(?:システム|ツール)?)(?:は|を|も)?(?:${NEG_USE}|ない)`, "i").test(s)) put("ats", "利用していない", "ATS は使っていない");
      else { const a = [[/HRMOS|ハーモス/i, "HRMOS"], [/ジョブカン(?!勤怠|労務|経費|給与)/, "ジョブカン"], [/かんりくん|管理くん/, "採用一括かんりくん"], [/i-?web|アイウェブ/i, "i-web"], [/sonar|ソナー/i, "sonar"], [/HERP/i, "HERP"], [/e2R/i, "e2R"], [/\bAOL\b/, "AOL"]]
          .find(([re]) => re.test(s));
        if (a) { const i = s.search(a[0]); const after = s.slice(i, i + 24); if (!new RegExp(NEG_USE).test(after) && !/(検討|比較|提案|前は|以前)/.test(s)) put("ats", `利用している：${a[1]}`, a[1]); } }
    }
  }
  // ── 採用ニーズ（困りごと・ほしい人）。困りごとは「困って・課題・悩み」などがある文だけ（「担当者不在」を困りごとにしない）
  { const found = [], who = [];
    let none = "";
    for (const s of ss) {
      // 「〜は問題はないが、求めている学生に出会えて…」のように「が」で続くときは、困っていないとは言い切れないので読まない
      { const np = NO_PAIN.exec(s); if (np && !/以外/.test(s) && !/^が/.test(s.slice(np.index + np[0].length))) { none = s; continue; } }
      if (!PAIN_CTX.test(s)) continue;
      for (const [label, re] of pains) {
        if (!(choices.pains || []).includes(label)) continue;
        // 「採用担当の不在・交代」は、採用担当の話のときだけ（架電の「担当者不在」と分ける）
        if (label === "採用担当の不在・交代" && !/採用(?:の)?担当/.test(s)) continue;
        // 「採用単価が高い」は採用の費用の話のときだけ（「（うちの）価格が高い」という断りを困りごとにしない）
        if (label === "採用単価が高い" && !/採用(?:の)?(?:単価|コスト|費)|一人当たり|1人当たり/.test(s)) continue;
        // 「移行率」は歩留まりの言い方（メモでよく使う。2026-12-22 一括更新の確かめで拾えていなかった）
        const rx = new RegExp(label === "選考の歩留まり" ? `${re}|移行率` : re, "g");
        // 言葉ごとに、そのすぐ後ろ（区切りまで）を見る。「歩留りは課題感はないが」「内定辞退とかは課題じゃない」「歩留りニーズなし」は困りごとにしない。
        //   「歩留りよりも母集団が課題」の「歩留り」は比べているだけなので読まない（2026-12-22 一括更新の確かめで読み違えていた）
        //   「応募が少ない」「手が回らない」の「ない」は困りごとの言葉の続きなので、すぐ後ろの「ない・なく」は打ち消しに数えない
        //   「工数も足りない」「人が集まらない」も困りごとそのものの言い方なので外して見る
        const hit = [...s.matchAll(rx)].some((m) => { const end = m.index + m[0].length; return !/^り?(?:より)/.test(s.slice(end))
          && !NEG_AFTER.test(clauseAfter(s, end).replace(/^な(?:い|く|かった)/, "").replace(/(?:足り|少|回ら|来|集まら|間に合わ|追いつか|でき)な(?:い|く)/g, "")); });
        if (hit && !found.includes(label)) found.push(label);
      }
    }
    for (const s of ss) {
      for (const [re, label] of [[/(?<!第二)新卒|2[7-9]卒/, "新卒"], [/高卒|高校生/, "高卒"], [/中途|キャリア採用/, "中途"], [/アルバイト|バイト|パート/, "パート・アルバイト"]]) {
        if (!(choices.who || []).includes(label)) continue;
        const m = re.exec(s); if (!m) continue;
        const after = s.slice(m.index + m[0].length, m.index + m[0].length + 16);
        if (!/^(?:の)?(?:採用)?(?:を|も|が|は)?(?:強化|増や|採りたい|取りたい|採用したい|ほしい|欲しい|募集|探し|メイン|中心|に力)/.test(after)) continue;
        if (new RegExp(`^(?:採用)?(?:は|を|も)?(?:${NEG_USE}|予定(?:は|が)?(?:ない|無い|ありません))`).test(after)) continue;
        // 「新卒に力を入れてなく」「新卒に力をいれておらず」「中途に力入れているわけでもない」は、ほしい人ではない（2026-12-22 一括更新の確かめ）
        if (NEG_AFTER.test(clauseAfter(s, m.index + m[0].length))) continue;
        if (!who.includes(label)) who.push(label);
      }
    }
    const order = (arr, all) => (all || []).filter((x) => arr.includes(x));
    if (found.length) { vals.need_pains = order(found, choices.pains); why.need_pains = found.join("・"); }
    else if (none && (choices.pains || []).includes("特に困っていない")) { vals.need_pains = ["特に困っていない"]; why.need_pains = none.slice(0, 40); }
    if (who.length) { vals.need_who = order(who, choices.who); why.need_who = who.join("・"); }
  }
  return { vals, why };
}

// 「困りごと：〜／ほしい人：〜」の文（server/mchearing.js・画面の needText と同じ形）
function needParts(t, choices) {
  const s = String(t || ""); const o = /その他：([^／]*)/.exec(s);
  return { pains: (choices.pains || []).filter((x) => s.includes(x)), who: (choices.who || []).filter((x) => s.includes(x)), other: o ? o[1].trim() : "", free: s };
}
function needText(p) {
  return [p.pains.length && `困りごと：${p.pains.map((x) => (x === "その他" && p.other ? `その他：${p.other}` : x)).join("・")}`, p.who.length && `ほしい人：${p.who.join("・")}`].filter(Boolean).join("／");
}
const same = (a, b) => String(a ?? "") === String(b ?? "");
const empty = (v) => v == null || v === "";

// 読んだ値を今のヒアリングに重ねる。
//   keep：この通話で手で直した鍵（メモより先）。ifNewer：true なら「空欄」か「at が hearing.at より新しい」ときだけ入れる（過去のメモの一括更新）
//   返す changes は [{ k, label, from, to, why }]。値が同じなら changes に入れない
export function applyMemoHearing(old, read, { at = new Date(), by = "", keep = new Set(), ifNewer = false, choices = { pains: [], who: [] } } = {}) {
  const h = { ...(old || {}) }; const changes = [];
  const atIso = new Date(at).toISOString();
  const newer = !h.at || new Date(atIso).getTime() > new Date(h.at).getTime();
  const may = (k, cur) => !keep.has(k) && (!ifNewer || empty(cur) || newer);
  const v = (read && read.vals) || {}, why = (read && read.why) || {};
  for (const k of ["when", "start28", "target", "hired", "contact", "line", "ats"]) {
    if (empty(v[k]) || !may(k, h[k])) continue;
    const to = NUM_KEYS.has(k) ? +v[k] : v[k];
    if (same(h[k], to)) continue;
    // 採用管理ツール：前に「利用している：HRMOS」と名前まで聞いていて、メモが名前なしの同じ状態なら変えない
    if (k === "ats" && String(h.ats || "").startsWith(String(to)) && !String(to).includes("：")) continue;
    changes.push({ k, label: MEMO_KEYS[k], from: empty(h[k]) ? "" : String(h[k]), to: String(to), why: why[k] || "" });
    h[k] = to;
  }
  if ((v.need_pains || v.need_who) && may("need", h.need)) {
    const p = needParts(h.need, choices);
    // 前に自由に書いた文（選択肢に当たらない）は消したくないので、困りごとが読めたときだけ置きかえる
    const freeOnly = !empty(h.need) && !p.pains.length && !p.who.length;
    const nx = { pains: v.need_pains || (freeOnly ? [] : p.pains), who: v.need_who || p.who, other: v.need_pains ? "" : p.other };
    const to = needText(nx);
    if (to && !same(h.need, to) && !(freeOnly && !v.need_pains)) {
      changes.push({ k: "need", label: MEMO_KEYS.need, from: String(h.need || ""), to, why: [why.need_pains, why.need_who].filter(Boolean).join("・") });
      h.need = to;
    }
  }
  if (changes.length && (newer || !h.at)) { h.at = atIso; if (by) h.by = by; }
  return { hearing: changes.length ? h : (old || null), changes };
}

// 記録のときの「この通話で手で直した鍵」：送られてきたヒアリング（hand）で、前の値と違うもの
export function handKeys(old, hand) {
  const o = old || {}, s = new Set();
  for (const [k, val] of Object.entries(hand || {})) if (!empty(val) && !same(o[k], val)) s.add(k);
  return s;
}

// ── 変えた値の控え（戻せるように）。run は一括更新の回の名前、記録のときは 'call'
export async function ensureMemoFactsTable(P) {
  await P().query(`CREATE TABLE IF NOT EXISTS mc_memo_facts_log (id BIGSERIAL PRIMARY KEY, lead_id INT NOT NULL, log_id BIGINT, run TEXT NOT NULL,
    k TEXT NOT NULL, old_v TEXT, new_v TEXT, why TEXT, by_who TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), undone BOOLEAN NOT NULL DEFAULT false)`);
  await P().query(`CREATE INDEX IF NOT EXISTS mc_memo_facts_log_run ON mc_memo_facts_log (run)`);
  await P().query(`CREATE INDEX IF NOT EXISTS mc_memo_facts_log_lead ON mc_memo_facts_log (lead_id)`);
}
// 表は最初に使うときに1回だけ作る（mccall.js の ensure を大きくしないため）
let _tbl = null;
const ready = (P) => (_tbl ||= ensureMemoFactsTable(P).catch((e) => { _tbl = null; throw e; }));
export async function logMemoFacts(P, rows) {
  if (!rows.length) return;
  await ready(P);
  const cols = 7, params = [];
  const vals = rows.map((r, i) => { params.push(r.leadId, r.logId || null, r.run, r.k, r.from ?? "", r.to ?? "", String(r.why || "").slice(0, 80)); return `(${Array.from({ length: cols }, (_, j) => `$${i * cols + j + 1}`).join(",")})`; });
  await P().query(`INSERT INTO mc_memo_facts_log (lead_id, log_id, run, k, old_v, new_v, why) VALUES ${vals.join(",")}`, params);
}

// ── 過去のメモからまとめて更新する（17:00 以降に1回だけ）
//   リードを500社ずつ読み、1社の中は古いメモから順に重ねる。DB の書き込みは「読んだときと同じ hearing のまま」のときだけ（その間に人が直したら触らない）
export async function backfillMemoFacts(P, { dry = true, run = "", pains = [], choices = { pains: [], who: [] }, batch = 500, maxLeads = 0, sample = 30 } = {}) {
  const st = { run, dry, leads: 0, memos: 0, leadsChanged: 0, changes: 0, byKey: {}, skippedBusy: 0, sample: [], startedAt: new Date().toISOString() };
  let cursor = 0;
  for (;;) {
    const ids = (await P().query(`SELECT DISTINCT lead_id FROM mc_call_logs WHERE NOT undone AND COALESCE(memo,'') <> '' AND lead_id > $1 ORDER BY lead_id LIMIT $2`, [cursor, batch])).rows.map((r) => r.lead_id);
    if (!ids.length) break;
    cursor = ids[ids.length - 1];
    const leads = new Map((await P().query(`SELECT id, hearing FROM mc_call_leads WHERE id = ANY($1::int[])`, [ids])).rows.map((r) => [r.id, r.hearing]));
    const logs = (await P().query(`SELECT id, lead_id, created_at, caller, memo FROM mc_call_logs WHERE NOT undone AND COALESCE(memo,'') <> '' AND lead_id = ANY($1::int[]) ORDER BY lead_id, created_at, id`, [ids])).rows;
    const byLead = new Map(); for (const g of logs) { if (!byLead.has(g.lead_id)) byLead.set(g.lead_id, []); byLead.get(g.lead_id).push(g); }
    const audit = [];
    for (const [leadId, gs] of byLead) {
      if (!leads.has(leadId)) continue;
      st.leads++; const orig = leads.get(leadId); let h = orig; const ch = [];
      for (const g of gs) {
        st.memos++;
        const r = applyMemoHearing(h, readMemoHearing(g.memo, { at: g.created_at, pains, choices }), { at: g.created_at, by: g.caller, ifNewer: true, choices });
        if (r.changes.length) { h = r.hearing; for (const c of r.changes) ch.push({ ...c, logId: g.id, at: g.created_at }); }
      }
      if (!ch.length) continue;
      // 同じ鍵が何度も変わったときは、最初の前の値と最後の値だけを控える
      const last = new Map(); for (const c of ch) last.set(c.k, { ...c, from: last.has(c.k) ? last.get(c.k).from : c.from });
      const net = [...last.values()].filter((c) => !same(c.from, c.to));
      if (!net.length) continue;
      if (!dry) {
        const u = await P().query(`UPDATE mc_call_leads SET hearing=$2 WHERE id=$1 AND hearing IS NOT DISTINCT FROM $3::jsonb`, [leadId, h, orig == null ? null : JSON.stringify(orig)]);
        if (!u.rowCount) { st.skippedBusy++; continue; }
        for (const c of net) audit.push({ leadId, logId: c.logId, run, k: c.k, from: c.from, to: c.to, why: c.why });
      }
      st.leadsChanged++; st.changes += net.length;
      for (const c of net) st.byKey[c.k] = (st.byKey[c.k] || 0) + 1;
      if (st.sample.length < sample) st.sample.push({ leadId, changes: net.map(({ k, label, from, to, why }) => ({ k, label, from, to, why })) });
    }
    if (audit.length) await logMemoFacts(P, audit);
    if (maxLeads && st.leads >= maxLeads) break;
    await new Promise((r) => setImmediate(r));   // ほかの頼み（架電画面）を待たせないよう、500社ごとに一度ゆずる
  }
  st.endedAt = new Date().toISOString();
  return st;
}

// 一括更新を戻す：その回で変えた値のうち、いまも変えたときの値のままの鍵だけを前の値へ（その後に人や別の記録が直した値は触らない）
//   k を渡すと、その項目だけを戻す（2026-12-22 LINE だけを戻すため）
export async function undoMemoFactsRun(P, run, { k = "" } = {}) {
  await ready(P);
  const rows = (await P().query(`SELECT id, lead_id, k, old_v, new_v FROM mc_memo_facts_log WHERE run=$1 AND NOT undone AND ($2 = '' OR k = $2) ORDER BY id DESC`, [run, k])).rows;
  let back = 0, kept = 0;
  for (const r of rows) {
    const cur = (await P().query(`SELECT hearing FROM mc_call_leads WHERE id=$1`, [r.lead_id])).rows[0];
    const h = (cur && cur.hearing) || {};
    if (!same(h[r.k], r.new_v)) { kept++; continue; }
    const nx = { ...h }; if (empty(r.old_v)) delete nx[r.k]; else nx[r.k] = NUM_KEYS.has(r.k) ? +r.old_v : r.old_v;
    await P().query(`UPDATE mc_call_leads SET hearing=$2 WHERE id=$1`, [r.lead_id, nx]);
    await P().query(`UPDATE mc_memo_facts_log SET undone=true WHERE id=$1`, [r.id]);
    back++;
  }
  return { back, kept };
}

// 変えた値の一覧（確かめるため）。会社名と、読み取ったもとの言葉つき
export async function listMemoFacts(P, { run = "", k = "", limit = 500 } = {}) {
  await ready(P);
  return (await P().query(`SELECT f.id, f.lead_id, c.company, f.run, f.k, f.old_v, f.new_v, f.why, f.undone, f.at, f.log_id
    FROM mc_memo_facts_log f LEFT JOIN mc_call_leads c ON c.id = f.lead_id
    WHERE ($1 = '' OR f.run = $1) AND ($2 = '' OR f.k = $2) ORDER BY f.id LIMIT $3`, [run, k, Math.min(Math.max(1, limit), 2000)])).rows;
}

// ── 17:00 以降に1回だけ回す見張り（5分おきに時刻と「もう回したか」を見るだけ。回し終えたら止まる）
//   MC_MEMO_FACTS_BACKFILL_OFF=1 で回さない。回した結果は settings.memoFactsBackfill に残す（/api/mccall/memo-facts/status で見られる）
export const BACKFILL_AFTER = "2026-12-22T17:00:00+09:00";
export function startMemoFactsBackfill(P, deps) {
  if (process.env.MC_MEMO_FACTS_BACKFILL_OFF === "1") return null;
  let busy = false;
  const tick = async () => {
    if (busy || !P() || Date.now() < Date.parse(BACKFILL_AFTER)) return;
    busy = true;
    try {
      if (deps.before) await deps.before();
      const s = (await getSettings()).memoFactsBackfill || {};
      if (s.done || (s.startedAt && Date.now() - Date.parse(s.startedAt) < 60 * 60e3 && !s.error)) { if (s.done) clearInterval(timer); return; }
      const run = `backfill-${new Date().toISOString().slice(0, 16)}`;
      await saveSettings({ memoFactsBackfill: { run, startedAt: new Date().toISOString() } });
      console.log(`[memo-facts] 過去の架電メモから会社の情報を更新します（${run}）`);
      const r = await backfillMemoFacts(P, { pains: deps.pains, choices: deps.choices, dry: false, run });
      await saveSettings({ memoFactsBackfill: { ...r, done: true, sample: r.sample.slice(0, 10) } });
      console.log(`[memo-facts] 終わりました：メモ ${r.memos} 件・${r.leads} 社を読み、${r.leadsChanged} 社の ${r.changes} 項目を更新`);
      clearInterval(timer);
    } catch (e) {
      console.error("[memo-facts] 一括更新が止まりました（5分後にもう一度）", e.message);
      await saveSettings({ memoFactsBackfill: { error: String(e.message).slice(0, 200), at: new Date().toISOString() } }).catch(() => {});
    } finally { busy = false; }
  };
  const timer = setInterval(tick, 5 * 60e3);
  if (timer.unref) timer.unref();
  setTimeout(tick, 60e3).unref?.();
  return timer;
}
