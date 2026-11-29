// リスト管理の「切り口」タブ（2026-11-27 福井さん「18の切り口で全件把握」「今かける理由と保存した絞り込み」）
//   MOCHICALL のリード（mc_call_leads。SF・BALES・CSV・DOC から入れたもの）を、18の切り口ごとの件数とアポ率で見る。
//   押すと条件に足し（含む／除く）、条件どうしは「すべて満たす」か「どれかを満たす」。
//   軸の式は「条件で割り振る」（SEG_DIMS）と同じものを使う（画面ごとに数が食い違わないように）。
//   本番にまだデータが無い切り口は、件数を作らずに「まだ無い／一部だけ」と出す（空のまま壊れないように）。
//   2026-11-29：失注の次回アクション日・リスケ・公式 LINE・採用イベント・インテントを、夜の読み直しで作る印（mc_call_leads.xd。mcxdata.js）から数える。
//   これらは「値が分かる件数の割合」で、本番で数えられる（半分以上）／一部だけ／まだ無い を毎回決める（st: "auto"）。
//   読むのは DB だけ。外のサービス（SF・ASUMO など）は呼ばない
import { dbPool, mcBalesTiers, mcBalesSetLeadSource, ensureMcFlowRows } from "./db.js";
import { SEG_DIMS, SEG_CONDS, refreshSeg, whenMonthsSql, HIRE_EST } from "./mccall.js";
import { ensureXd } from "./mcxdata.js";
import { ckeyOf } from "./mcseg.js";
import { XV, LOST_NEXT_ORDER, EVENT_ORDER, RESCH_ORDER, LINE_ORDER, HIRES_ORDER, INTENT_ORDER, INTENT_UNREAD } from "./mcxmark.js";

const P = () => dbPool();
// 切り口タブの集計は並列のワーカーを使わずに流す（2026-11-30 本番で「could not resize shared memory segment … No space left on device」）。
//   Railway の Postgres は共有メモリ（/dev/shm）が小さく、20本ほどの集計を同時に流すと、並列のハッシュ結合が共有メモリを使い切って落ちるため
async function qs(sql, params) {
  const c = await P().connect();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL max_parallel_workers_per_gather = 0");
    const r = await c.query(sql, params); await c.query("COMMIT"); return r;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
const BIZ = "MOCHICA";
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

// アポ率（いまある数え方）：アポ＝前回の結果が「アポ獲得」のリード ÷ 架電したリード（前回の結果が未架電でないもの）。
//   別の作業でアポの見込み（予測）ができたら、ここの2つの式を置き換えるだけで、画面のアポ率がそちらに変わる
const apoRate = () => ({ apo: `((${SEG_DIMS.lastResult.sql}) ~ 'アポ獲得')`, called: `((${SEG_DIMS.lastResult.sql}) <> '未架電')` });

// 切り口の並び。st：ok＝本番で数えられる／part＝一部だけ（データが少ない・推定まじり）／none＝まだ無い（件数を出さない）
//   mccall.js と読み込みが輪になっているので、SEG_DIMS を使う式は呼ばれたときに作る
let _cuts = null;
function cuts() {
  if (_cuts) return _cuts;
  const MN = `(SELECT m.data FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey')`;
  //   検討時期：④選考開始時期と㉖予算検討時期の先に来るほう → SF の検討開始時期。聞いた日から数えるので「時期が過ぎた」も出る（mccall.js whenMonthsSql）
  const WM = whenMonthsSql("c");
  const when = `CASE WHEN ${WM} < 0 THEN '時期が過ぎた' WHEN ${WM} = 0 THEN '今月' WHEN ${WM} = 1 THEN '来月' WHEN ${WM} <= 3 THEN '2〜3か月後' WHEN ${WM} IS NOT NULL THEN '4か月以上先'
    WHEN c.hearing->>'when' = '未定' OR c.hearing->>'budgetWhen' = '未定' THEN '未定と言われた' ELSE '分からない' END`;
  const YET = "まだ計算していない";
  const XD = (k) => `COALESCE(NULLIF(c.xd->>'${k}',''), ${lit(YET)})`;
  const H = (k) => `COALESCE(c.hearing->>'${k}','')`;
  const TG = `NULLIF(left(regexp_replace(COALESCE(c.hearing->>'target',''), '[^0-9]', '', 'g'), 6), '')`;
  //   足りない情報の Web 調べ（mccutweb.js・会社ごと）の値。元のデータ・架電・企業調査で分からないときだけ使う（2026-11-30 福井さん）
  const WB = (k) => `(SELECT NULLIF(w.data->>'${k}','') FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey')`;
  const bucket = (n) => `(CASE WHEN ${n} <= 2 THEN '1〜2名' WHEN ${n} <= 5 THEN '3〜5名' WHEN ${n} <= 10 THEN '6〜10名' WHEN ${n} <= 20 THEN '11〜20名' ELSE '21名以上' END)`;
  const d = (k) => ({ sql: SEG_DIMS[k].sql, multi: !!SEG_DIMS[k].multi, none: SEG_DIMS[k].none, order: SEG_DIMS[k].order });
  _cuts = [
    { k: "source", no: 1, label: "リードソース", st: "ok", src: "SF の LeadSource／BALES の leadSources／CSV の列", ...d("source"), top: 12 },
    { k: "hot", no: 2, label: "ホット／ウォーム／コールド", st: "ok", src: "担当者名・ニーズ・検討時期のそろった数（3＝ホット・2＝ウォーム・1以下＝コールド）", ...d("hot") },
    { k: "stage", no: 3, label: "リードステージ", st: "ok", src: "BALES・SF・DOC のステージ（取り込んだときの値）", ...d("stage"), top: 12 },
    { k: "lastResult", no: 4, label: "最終架電の結果", st: "ok", src: "MOCHICALL の前回の結果と BALES の架電結果の新しい方。どちらにも無ければ SF の前回の結果（last_action_status__c・夜の読み直し）",
      sql: `CASE WHEN (${SEG_DIMS.lastResult.sql}) = '未架電' AND COALESCE(c.sfx->>'last_action_status__c','') <> '' THEN 'SF：' || left(c.sfx->>'last_action_status__c', 30) ELSE (${SEG_DIMS.lastResult.sql}) END`, top: 12 },
    { k: "lost", no: 5, label: "失注理由", st: "part", src: "SF の失注理由（大）。SF から足したリードと、SF のリードに結びついたリード（夜の読み直し）。BALES・CSV だけのリードには失注の情報が無い",
      sql: `CASE WHEN jsonb_typeof(c.seg->'lost') = 'object' THEN COALESCE(NULLIF(c.seg->'lost'->>'reason',''),'理由なし') WHEN COALESCE(c.sfx->>'Lostopp_reason1__c','') <> '' THEN left(c.sfx->>'Lostopp_reason1__c', 60) ELSE '失注なし' END`, top: 12 },
    { k: "when", no: 6, label: "予算検討時期", st: "auto", unk: ["分からない"], src: "架電で聞いた ④選考開始時期・㉖予算検討時期（先に来るほう）→ SF の検討開始時期", sql: when,
      order: ["今月", "来月", "2〜3か月後", "4か月以上先", "時期が過ぎた", "未定と言われた", "分からない"] },
    { k: "followup", no: 7, label: "設定済みの次回アクション", st: "ok", src: "MOCHICALL の掛け直し（約束・自動）", ...d("followup") },
    { k: "segments", no: 8, label: "採用ニーズ（採用区分）", st: "part", src: "企業調査・マイナビ・架電で聞いたこと・足りない情報の Web 調べ（公式サイトの今の募集）からの推定まじり", ...d("segments") },
    { k: "person", no: 9, label: "採用担当者名", st: "ok", src: "BALES の判定・SF の氏名・架電で聞けた名前", sql: `CASE WHEN ${SEG_CONDS.name.sql} THEN '判明している' ELSE '分からない' END`, order: ["判明している", "分からない"] },
    { k: "lostNext", no: 10, label: "失注の次回アクション日", st: "auto", unk: [XV.unknownSf, YET], sql: XD("lostNext"), order: [...LOST_NEXT_ORDER, YET],
      src: "SF の失注の次回アクション日（Lostopp_nextaction__c・夜の読み直し）。3年より先・2000年より前は入力ミスの疑い" },
    { k: "resch", no: 11, label: "リスケ企業", st: "auto", unk: [YET], sql: XD("resch"), order: [...RESCH_ORDER, YET],
      src: "MOCHICALL のアポの日程変更・アポのあとの「リスケ」の記録／kinbot のアポ（MOCHICA）のリスケ／SF の失注理由「リスケのため未商談」（夜に作り直す）" },
    { k: "last", no: 12, label: "最終架電からの空き日数", st: "ok", src: "MOCHICALL と BALES の最後にかけた日時", ...d("last") },
    { k: "competitor", no: 13, label: "競合 ATS の利用", st: "part", src: "SF の ATS・バッティング負け／架電の断り理由 → 足りない情報の Web 調べ（公式サイトから ATS へのリンク。中途用のこともあるので要確認）", ...d("competitor") },
    { k: "line", no: 14, label: "公式 LINE の利用", st: "auto", unk: ["分からない"], order: LINE_ORDER,
      sql: `CASE WHEN ${H("line")} = '利用している' OR ${H("atsLine")} = '連携している' THEN ${lit(LINE_ORDER[0])} WHEN c.xd->>'line' = ${lit(LINE_ORDER[1])} THEN ${lit(LINE_ORDER[1])}
        WHEN ${H("line")} = '利用していない' OR ${H("atsLine")} = '連携していない' THEN ${lit(LINE_ORDER[2])} WHEN c.xd->>'line' = ${lit(LINE_ORDER[3])} THEN ${lit(LINE_ORDER[3])}
        WHEN ${WB("line")} = 'あり' THEN ${lit(LINE_ORDER[1])} WHEN ${WB("line")} = 'なし' THEN ${lit(LINE_ORDER[3])} ELSE '分からない' END`,
      src: "架電で聞いた ⑪LINE 連携・⑫採用での LINE 利用 → 企業調査 → 足りない情報の Web 調べ（どちらも公式サイトの LINE 公式アカウントのリンク・友だち追加の案内）" },
    { k: "mynavi", no: 15, label: "マイナビ掲載", st: "ok", src: "MOCHICALL のマイナビの調べ（調べた会社だけ）",
      sql: `CASE WHEN ${MN}->>'status' = 'listed' THEN '掲載あり' WHEN ${MN}->>'status' IN ('none','notfound') THEN '掲載なし' ELSE '未確認' END`, order: ["掲載あり", "掲載なし", "未確認"] },
    { k: "pref", no: 16, label: "都道府県", st: "ok", src: "住所 → 足りない情報の Web 調べの住所（公式サイト・gBizINFO・検索結果）→ 無ければ市外局番から推定", ...d("pref"), top: 12 },
    { k: "event", no: 17, label: "採用イベントの参加", st: "auto", unk: [XV.unknownSf, YET], sql: XD("event"), order: [...EVENT_ORDER, YET],
      src: "SF のキャンペーンメンバー（キャンペーン名・参加状況・日付。夜の読み直しで一緒に読む）。参加状況の言葉で参加／申込のみに分ける" },
    // インテント（2026-11-30 福井さん「ASUMO の URL を使わず、ASUMO の実装を SHOBO に移して」）：SHOBO が採用ページを月1回読んで作る（mcintent.js）
    { k: "intent", no: 18, label: "インテント", st: "auto", unk: [INTENT_UNREAD, YET], sql: XD("intent"), order: [...INTENT_ORDER, YET],
      src: "会社の採用ページを月1回読み、前回との差（秋採用・募集人数の増加・新しい卒年の開始など）と ATS の更改期から ASUMO と同じ式で点を付ける（70点以上＝窓が開いている・40点以上＝予兆あり）" },
    { k: "hires", no: 19, label: "採用人数", st: "auto", unk: ["分からない"], order: HIRES_ORDER,
      sql: `CASE WHEN ${TG} IS NOT NULL AND ${TG}::int > 0 THEN (CASE WHEN ${TG}::int <= 2 THEN '1〜2名' WHEN ${TG}::int <= 5 THEN '3〜5名' WHEN ${TG}::int <= 10 THEN '6〜10名' WHEN ${TG}::int <= 20 THEN '11〜20名' ELSE '21名以上' END)
        ELSE COALESCE(NULLIF(c.xd->>'hiresSf',''), CASE WHEN ${HIRE_EST} > 0 THEN ${bucket(HIRE_EST)} END, '分からない') END`,
      src: "架電で聞いた採用目標人数 → SF の採用人数（Number_of_hires__c・夜の読み直し）→ 推定（企業調査・マイナビの採用予定人数・足りない情報の Web 調べ）" },
    { k: "trigger", no: 20, label: "インテントのトリガー", st: "auto", unk: ["トリガーなし"], multi: true, none: "トリガーなし",
      sql: `ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.xd->'intentTr') = 'array' THEN c.xd->'intentTr' ELSE '[]'::jsonb END))`, src: "インテントの点を上げた理由（前年の採用が失敗した・採用計画が急拡大した など。ASUMO の9つのトリガー）", top: 12 },
    // 業界・業種（2026-11-30 福井さん「リスト管理の切り口に業界と業種を追加」）。式は「条件で割り振る」の業界・業種と同じ（mcseg.js）
    { k: "gyokai", no: 21, label: "業界", st: "auto", unk: ["不明"], src: "日本標準産業分類の大分類。業種の言葉 → 足りない情報の Web 調べ（公式サイトの事業内容・gBizINFO）→ 会社名から当てる（当たらなければ不明）", ...d("gyokai"), top: 12 },
    { k: "gyoshu", no: 22, label: "業種", st: "auto", unk: ["不明"], src: "BALES の業種（businessCategory）／SF の業種（Industry）／CSV の「業種」列／DOC の業種（取り込んだときの値）→ 足りない情報の Web 調べ（公式サイトの事業内容・gBizINFO の業種）", ...d("gyoshu"), top: 12 },
  ];
  return _cuts;
}
const live = () => cuts().filter((c) => c.st !== "none" && c.sql);

// 値が当たるかの式（1社に値が複数ある軸は「どれか」が当たれば）
function hitSql(c, p, vals) {
  p.push(vals); const i = p.length;
  return c.multi ? `(COALESCE(NULLIF(${c.sql}, '{}'), ARRAY[${lit(c.none || "不明")}]) && $${i}::text[])` : `((${c.sql}) = ANY($${i}::text[]))`;
}
const vals = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).slice(0, 80)).filter(Boolean))].slice(0, 100) : []);
// 条件 f = { inc: {軸: [値]}, exc: {軸: [値]}, mode: "all"|"any", q }。skip の軸は外して数える（その軸の中で選び足せるように）。
//   含む：同じ軸の中は「どれか」、軸どうしは mode。除く：mode によらず、いつも外す
// MOCHICALL のリード（src_key＝「リストの鍵|行の鍵」）を、リスト管理の行に結びつける式
const RL = `regexp_replace(c.src_key, '[|][^|]*$', '')`, RK = `regexp_replace(c.src_key, '^.*[|]', '')`;
//   リスト管理の行に担当がいるか（kinbot で割り振った担当・インサイドへの引き継ぎ）。段7と、グループの「担当あり／なし」で同じ式を使う
const ASG = `EXISTS (SELECT 1 FROM mochica_bales_rows br WHERE br.list_key = ${RL} AND br.row_key = ${RK} AND (NULLIF(NULLIF(br.assign_name, ''), '__none__') IS NOT NULL
      OR EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key = br.list_key AND h.row_key = br.row_key)))`;
//   だれの持ちか（担当の名前 → 無ければ引き継ぎ先）。グループのカードに「だれに何件」を出すため
const WHO = `COALESCE((SELECT NULLIF(NULLIF(br.assign_name, ''), '__none__') FROM mochica_bales_rows br WHERE br.list_key = ${RL} AND br.row_key = ${RK} AND NULLIF(NULLIF(br.assign_name, ''), '__none__') IS NOT NULL LIMIT 1),
      (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = ${RL} AND h.row_key = ${RK} LIMIT 1))`;
function where(f, p, skip = "") {
  const inc = [], exc = [];
  for (const c of live()) {
    if (c.k === skip) continue;
    const a = vals((f.inc || {})[c.k]); if (a.length) inc.push(hitSql(c, p, a));
    const b = vals((f.exc || {})[c.k]); if (b.length) exc.push(`NOT ${hitSql(c, p, b)}`);
  }
  const w = [];
  if (inc.length) w.push(f.mode === "any" ? `(${inc.join(" OR ")})` : inc.join(" AND "));
  w.push(...exc);
  //   流れの段（2026-11-29）：流れの帯で押した段まで来た会社だけ（リスト管理の行に結びつく MOCHICALL のリード）。段7＝段6まで来て担当がある
  //   2026-11-30 福井さん「デモの流れを切り口に」：flowDrop＝その段で落ちた会社だけ（段n で落ちた＝段n-1 で止まった）。flowWhy＝落ちた理由を1つに絞る
  const st = parseInt(f.flow, 10);
  if (st >= 1 && st <= 7) {
    if (f.flowDrop && st >= 2) {
      let fw = st === 7 ? "fr.st >= 6" : `fr.st = ${st - 1}`;
      if (f.flowWhy && st <= 6) { p.push(f.flowWhy); fw += ` AND fr.drop = $${p.length}`; }
      w.push(`c.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${RL} AND fr.row_key = ${RK} AND ${fw})`);
      if (st === 7) w.push(`NOT ${ASG}`);
    } else {
      w.push(`c.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${RL} AND fr.row_key = ${RK} AND fr.st >= ${Math.min(st, 6)})`);
      if (st === 7) w.push(ASG);
    }
  }
  const q = String(f.q || "").trim().slice(0, 60).replace(/[\\%_]/g, (m) => `\\${m}`);
  if (q) { p.push(`%${q}%`); w.push(`concat_ws(' ', c.company, c.person, c.phone) ILIKE $${p.length}`); }
  return w;
}
// 数える範囲：閉じていない MOCHICA のリスト（キャリミキは除く）の、終わっていない・重複でないリード
async function scope() {
  return (await P().query(`SELECT id FROM mc_call_lists WHERE biz=$1 AND NOT closed AND COALESCE(product,'mochica') <> 'careermixer'`, [BIZ])).rows.map((r) => r.id);
}
const BASE = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL"];

// DOC の生リード：MOCHICALL のリストごとの件数と、統合リードと同じ会社の数（統合リードの作り直しごとに1回だけ数える）
let _docMemo = { key: "", v: null };
const tel10 = (v) => { const d = String(v || "").normalize("NFKC").replace(/[^0-9]/g, ""); if (d.length < 10) return ""; const t = d.slice(-10); return /^(\d)\1+$/.test(t) ? "" : t; };
async function docTier(madeAt) {
  const lists = (await P().query(`SELECT l.id, l.name, l.closed, count(c.id) AS n, max(c.created_at) AS at FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE c.src = 'doc' AND c.dup_of IS NULL AND l.biz = $1 GROUP BY l.id, l.name, l.closed ORDER BY max(c.created_at) DESC NULLS LAST LIMIT 60`, [BIZ])).rows;
  if (!lists.length) return { n: 0, lists: [], inUni: 0 };
  const key = `${madeAt || ""}|${lists.map((l) => `${l.id}:${l.n}`).join(",")}`;
  if (_docMemo.key === key) return _docMemo.v;
  const uni = (await P().query(`SELECT COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co, COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel
    FROM mochica_bales_uni u JOIN mochica_bales_rows r ON r.list_key = u.list_key AND r.row_key = u.row_key`).catch(() => ({ rows: [] }))).rows;
  const ck = new Set(), tl = new Set(); for (const r of uni) { const k = ckeyOf(r.co); if (k.length >= 2) ck.add(k); const t = tel10(r.tel); if (t) tl.add(t); }
  const docs = (await P().query(`SELECT c.company, c.phone FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.src = 'doc' AND c.dup_of IS NULL AND l.biz = $1`, [BIZ])).rows;
  const inUni = docs.filter((d) => ck.has(ckeyOf(d.company)) || tl.has(tel10(d.phone))).length;
  const v = { n: docs.length, inUni, lists: lists.map((l) => ({ id: l.id, name: l.name, closed: !!l.closed, n: +l.n, at: l.at })) };
  _docMemo = { key, v }; return v;
}

let _savedInit = false;
async function ensureSaved() {
  if (_savedInit) return; _savedInit = true;
  // 保存した絞り込み（管理者どうしで共有する）。条件は画面の形（inc・exc・mode・q）のまま持つ
  await P().query(`CREATE TABLE IF NOT EXISTS mc_cut_saved (id SERIAL PRIMARY KEY, name TEXT NOT NULL, filters JSONB NOT NULL, by_user TEXT, created_at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
}
const cleanFilters = (f) => {
  const x = f && typeof f === "object" ? f : {}; const keys = new Set(live().map((c) => c.k));
  const pick = (o) => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).filter(([k]) => keys.has(k)).map(([k, v]) => [k, vals(v)]).filter(([, v]) => v.length));
  const st = parseInt(x.flow, 10);
  const flow = st >= 1 && st <= 7 ? st : 0, flowDrop = !!(x.flowDrop && flow >= 2);
  return { inc: pick(x.inc), exc: pick(x.exc), mode: x.mode === "any" ? "any" : "all", q: String(x.q || "").slice(0, 60), flow, flowDrop,
    flowWhy: flowDrop && flow <= 6 ? String(x.flowWhy || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 80) : "" };
};
//   段で絞る式が読む表（まだ流れを一度も数えていなくても、切り口の画面が壊れないように）
const ensureFlowTable = () => ensureMcFlowRows().catch(() => {});
// 切り口の条件に合う会社を、リスト管理の行（[list_key, row_key]）で返す（割り振りの「いまの絞り込みを配る」で使う：server/mcflow.js）。
//   MOCHICALL に CSV で直接入れたリードなど、リスト管理の行が無いものは配れないので含めない
export async function cutsBalesKeys(filters) {
  const f = cleanFilters(filters), ids = await scope(); await ensureFlowTable();
  const p = [ids]; const w = [...BASE, "c.src = 'bales'", ...where(f, p)];
  return (await P().query(`SELECT DISTINCT regexp_replace(c.src_key, '[|][^|]*$', '') AS l, regexp_replace(c.src_key, '^.*[|]', '') AS k FROM mc_call_leads c WHERE ${w.join(" AND ")} LIMIT 20000`, p)).rows.map((r) => [r.l, r.k]);
}
// グループ（2026-11-30 福井さん「切り口で作ったリードのまとまりをグループとし、段のタブに出して、グループごとに割り振る」）。
//   中身は保存した絞り込み（mc_cut_saved）の条件そのもの。会社の一覧を写して持つのではなく、開くたび・配るたびに条件で数え直す
//   （取り込みや架電で中身が変わっても、グループが古いままにならないように。配るときは server/mcflow.js がここで条件を読む）
export async function cutGroupOf(id) {
  await ensureSaved();
  const n = parseInt(id, 10); if (!(n > 0)) return null;
  const r = (await P().query(`SELECT id, name, filters FROM mc_cut_saved WHERE id=$1`, [n])).rows[0];
  return r ? { id: r.id, name: r.name, filters: cleanFilters(r.filters) } : null;
}
//   段で見るタブを開くたびに数えるので、30秒ためる（グループを作る・消す・配ると捨てる）
let _grpMemo = null;
export const cutGroupsReset = () => { _grpMemo = null; };
async function groupStats() {
  if (_grpMemo && Date.now() - _grpMemo.at < 30e3) return _grpMemo.v;
  await ensureSaved(); await ensureXd().catch(() => {});
  const gs = (await P().query(`SELECT id, name, filters, by_user, created_at FROM mc_cut_saved ORDER BY created_at DESC LIMIT 200`)).rows;
  const ids = await scope(); const A = apoRate();
  if (gs.some((g) => g.filters && g.filters.flow)) await ensureFlowTable();
  //   グループごとの前回の割り振り（取り消したものは「取り消した」と出す）
  const last = new Map((await P().query(`SELECT DISTINCT ON (src->>'group') src->>'group' AS g, id, at, by_user, undone_at, jsonb_array_length(COALESCE(items, '[]'::jsonb)) AS n
    FROM mc_flow_batches WHERE COALESCE(src->>'group', '') <> '' ORDER BY src->>'group', id DESC`).catch(() => ({ rows: [] }))).rows.map((r) => [String(r.g), r]));
  const out = [];
  //   本番の DB の共有メモリが小さいので、グループは1つずつ順に数える（同時に流さない）
  for (const g of gs) {
    const f = cleanFilters(g.filters);
    const base = { id: g.id, name: g.name, filters: f, by_user: g.by_user, created_at: g.created_at, last: last.get(String(g.id)) || null };
    try {
      const p = [ids]; const w = [...BASE, ...where(f, p)];
      const t = (await qs(`SELECT count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called FROM mc_call_leads c WHERE ${w.join(" AND ")}`, p)).rows[0];
      //   配れるのはリスト管理の行がある会社（BALES・SF・CSV から入ったもの）だけ。その中の担当あり／なしと、だれに何件
      const who = (await qs(`SELECT ${WHO} AS who, count(*) AS n FROM mc_call_leads c WHERE ${[...w, "c.src = 'bales'"].join(" AND ")} GROUP BY 1 ORDER BY 2 DESC`, p)).rows;
      const free = +((who.find((x) => x.who == null) || {}).n || 0), bales = who.reduce((a, x) => a + +x.n, 0);
      out.push({ ...base, n: +t.n, apo: +t.apo, called: +t.called, bales, free, owners: who.filter((x) => x.who != null).slice(0, 12).map((x) => ({ who: x.who, n: +x.n })) });
    } catch (e) { console.error(`[mccuts] グループ ${g.id} を数えられませんでした`, e.message); out.push({ ...base, err: "数えられませんでした" }); }
  }
  _grpMemo = { at: Date.now(), v: out };
  return out;
}

export function registerMcCuts(app, { adminOnly, guard, isAdmin }) {
  // 18の切り口の件数・アポ率と、条件に合うリードの先頭50件
  app.post("/api/mccall/cuts", guard(async (req, res) => {
    const f = cleanFilters((req.body || {}).filters);
    await ensureXd().catch(() => {});
    const ids = await scope(); if (f.flow) await ensureFlowTable();
    // 属性（seg）をまだ計算していないリードがあれば、4秒までで埋める（残りは次に開いたとき）
    const filled = await refreshSeg(ids, { budgetMs: 4000 }).catch(() => 0);
    const A = apoRate();
    const out = await Promise.all(cuts().map(async (c) => {
      const head = { k: c.k, no: c.no, label: c.label, st: c.st, st2: c.st2 || "", src: c.src };
      if (c.st === "none" || !c.sql) return { ...head, items: [] };
      // 「どれかを満たす」のときは、ほかの軸を足すほど増える向きなので、除く・キーワードだけをかけて数える
      const p = [ids]; const w = [...BASE, ...where(f.mode === "any" ? { exc: f.exc, q: f.q } : f, p, c.k)];
      const vx = c.multi ? "v" : c.sql;
      const from = c.multi ? `mc_call_leads c, LATERAL unnest(COALESCE(NULLIF(${c.sql}, '{}'), ARRAY[${lit(c.none || "不明")}])) AS v` : "mc_call_leads c";
      let items = (await qs(`SELECT ${vx} AS v, count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called
        FROM ${from} WHERE ${w.join(" AND ")} GROUP BY 1 ORDER BY 2 DESC LIMIT 120`, p)).rows.map((r) => ({ v: r.v, n: +r.n, apo: +r.apo, called: +r.called }));
      if (c.order) items.sort((a, b) => (c.order.indexOf(a.v) + 1 || 99) - (c.order.indexOf(b.v) + 1 || 99));
      //   値が分かる件数の割合で、本番で数えられる（半分以上）／一部だけ／まだ無い を決める（取り込みが進むと表示が変わる）
      if (c.st === "auto") { const all = items.reduce((a, x) => a + x.n, 0), known = items.filter((x) => !(c.unk || []).includes(x.v)).reduce((a, x) => a + x.n, 0);
        head.st = !known ? "none" : known * 2 >= all ? "ok" : "part"; head.st2 = !known ? "まだ無い" : ""; head.cov = { known, all }; }
      // 多い軸は上位だけ出し、残りは「そのほか」にまとめる（選んでいる値は残す）
      if (c.top && items.length > c.top) { const keep = new Set([...vals((f.inc || {})[c.k]), ...vals((f.exc || {})[c.k])]);
        const head2 = items.filter((x, i) => i < c.top || keep.has(x.v)); const rest = items.filter((x) => !head2.includes(x));
        items = [...head2, { v: "", label: `そのほか ${rest.length}種類`, n: rest.reduce((a, x) => a + x.n, 0), apo: rest.reduce((a, x) => a + x.apo, 0), called: rest.reduce((a, x) => a + x.called, 0), rest: true }]; }
      return { ...head, multi: c.multi, items };
    }));
    const p = [ids]; const w = [...BASE, ...where(f, p)];
    const t = (await qs(`SELECT count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called FROM mc_call_leads c WHERE ${w.join(" AND ")}`, p)).rows[0];
    const all = (await qs(`SELECT count(*) AS n FROM mc_call_leads c WHERE ${BASE.join(" AND ")}`, [ids])).rows[0];
    // 当てはまるリードの一覧（2026-11-30 福井さん：デモのリード一覧のように列を選べる形）。切り口の値はすべての切り口ぶんを返し、画面で出す列を選ぶ。
    //   流れの段・ICP スコア・落ちた理由はリスト管理の行に結びつくリードだけ（mc_flow_rows）。件数は 50／200／500 から選ぶ
    const lim = [50, 200, 500].includes(Number((req.body || {}).limit)) ? Number(req.body.limit) : 50;
    if (!f.flow) await ensureFlowTable();
    const xs = live().map((c) => `(${c.sql}) AS "x_${c.k}"`).join(", ");
    //   先に並びの上から lim 件だけ選び、切り口の値と流れの段はその分だけ計算する（全件に計算してから切ると重く、本番の DB の共有メモリを使い切ったため）。
    //   一覧が作れなくても件数と切り口は出す（rowsErr を画面に出す）
    let rows = [], rowsErr = "";
    try {
      rows = (await qs(`WITH pick AS (SELECT c.id FROM mc_call_leads c WHERE ${w.join(" AND ")} ORDER BY COALESCE(c.hot,0) DESC, c.id LIMIT ${lim})
        SELECT c.id, c.company, c.person, c.phone, c.assigned_to, (SELECT x.name FROM mc_call_lists x WHERE x.id = c.list_id) AS list,
          fr.st AS flow_st, fr.icp AS flow_icp, fr.band AS flow_band, fr.drop AS flow_drop, ${xs}
        FROM pick JOIN mc_call_leads c ON c.id = pick.id LEFT JOIN mc_flow_rows fr ON c.src = 'bales' AND fr.list_key = ${RL} AND fr.row_key = ${RK}
        ORDER BY COALESCE(c.hot,0) DESC, c.id`, p)).rows
        .map((r) => { const x = {}; for (const k of Object.keys(r)) if (k.startsWith("x_")) { const v = r[k]; x[k.slice(2)] = Array.isArray(v) ? v.join("・") : v; delete r[k]; } return { ...r, x }; });
    } catch (e) { rowsErr = e.message; console.error("[mccuts] 当てはまるリードの一覧を作れませんでした", e.message); }
    res.json({ ok: true, filled, total: +t.n, apo: +t.apo, called: +t.called, all: +all.n, cuts: out, rows, rowsErr, limit: lim, filters: f, admin: !!isAdmin(req) });
  }));
  // リスト管理の5段（生リード・統合リード・温度・ステージ）の件数（2026-11-27 福井さん）。リスト管理のほかの読み取りと同じく、ログインしていれば読める
  //   DOC から MOCHICALL に入れたリード（2026-11-29 福井さん「DOC の取り込みを生リードの段に」）も、生リードの段に1リスト1枚で出す。
  //   DOC は BALES の表（mochica_bales_rows）を通らず MOCHICALL のリードに直接入るので、統合リードの合計（温度・ステージとそろえる数）には足さず、
  //   統合リードの会社（会社名の鍵・電話の末尾10けた）と同じものの数を添える
  app.get("/api/mochica/bales/tiers", guard(async (req, res) => {
    const t = await mcBalesTiers();
    let doc = null; try { doc = await docTier(t && t.made_at); } catch (e) { console.error("[mccuts] DOC の生リードを数えられませんでした", e.message); }
    res.json({ ok: true, ...t, doc });
  }));
  // 取り込み（生リード）のリードソース名を変える（2026-11-27 福井さん「リードソース名を画面で編集できるように」）
  app.put("/api/mochica/bales/lists/:key/lead-source", guard(async (req, res) => {
    const r = await mcBalesSetLeadSource(String(req.params.key), String((req.body || {}).name ?? ""));
    if (!r) return res.status(404).json({ error: "リストが見つかりません。画面を読み直してください" });
    console.log(`[mcBales] リードソース名を変えました：${r.list_key} → ${r.lead_source || "（なし）"} by ${req.user}`);
    res.json({ ok: true, ...r });
  }));
  // 保存した絞り込み（管理者どうしで共有）
  app.get("/api/mccall/cuts/saved", guard(async (req, res) => {
    await ensureSaved();
    const rows = (await P().query(`SELECT id, name, filters, by_user, created_at FROM mc_cut_saved ORDER BY created_at DESC LIMIT 200`)).rows;
    res.json({ ok: true, items: rows, admin: !!isAdmin(req) });
  }));
  app.post("/api/mccall/cuts/saved", adminOnly(async (req, res) => {
    await ensureSaved();
    const name = String((req.body || {}).name || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: "絞り込みの名前を入れてください" });
    const f = cleanFilters((req.body || {}).filters);
    if (!Object.keys(f.inc).length && !Object.keys(f.exc).length && !f.q && !f.flow) return res.status(400).json({ error: "条件がありません。切り口の項目を押して条件を足してから保存してください" });
    const r = (await P().query(`INSERT INTO mc_cut_saved (name, filters, by_user) VALUES ($1, $2, $3) RETURNING id, name, filters, by_user, created_at`, [name, JSON.stringify(f), String(req.user || "").toLowerCase()])).rows[0];
    cutGroupsReset();
    res.json({ ok: true, item: r });
  }));
  // 消すのは保存した絞り込み1つだけ（リードには何もしない）。画面で確かめてから呼ぶ
  app.delete("/api/mccall/cuts/saved/:id", adminOnly(async (req, res) => {
    await ensureSaved();
    const id = parseInt(req.params.id, 10); if (!(id > 0)) return res.status(400).json({ error: "消す絞り込みが分かりません" });
    const r = await P().query(`DELETE FROM mc_cut_saved WHERE id=$1`, [id]);
    cutGroupsReset();
    console.log(`[mccuts] グループ（保存した絞り込み） ${id} を消しました by ${req.user}`);
    res.json({ ok: true, deleted: r.rowCount });
  }));
  // グループの件数（段で見るタブの「グループ」の段）。件数・アポ率・担当あり／なし・だれに何件・前回の割り振り。読むのは DB だけ
  app.get("/api/mccall/cuts/groups", guard(async (req, res) => {
    if (req.query.fresh === "1") cutGroupsReset();
    res.json({ ok: true, items: await groupStats(), admin: !!isAdmin(req) });
  }));
}
