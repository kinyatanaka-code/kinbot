// リスト管理の「切り口」タブ（2026-11-27 福井さん「18の切り口で全件把握」「今かける理由と保存した絞り込み」）
//   MOCHICALL のリード（mc_call_leads。SF・BALES・CSV・DOC から入れたもの）を、18の切り口ごとの件数とアポ率で見る。
//   押すと条件に足し（含む／除く）、条件どうしは「すべて満たす」か「どれかを満たす」。
//   軸の式は「条件で割り振る」（SEG_DIMS）と同じものを使う（画面ごとに数が食い違わないように）。
//   本番にまだデータが無い切り口は、件数を作らずに「まだ無い／一部だけ」と出す（空のまま壊れないように）。
//   2026-11-29：失注の次回アクション日・リスケ・公式 LINE・採用イベント・インテントを、夜の読み直しで作る印（mc_call_leads.xd。mcxdata.js）から数える。
//   これらは「値が分かる件数の割合」で、本番で数えられる（半分以上）／一部だけ／まだ無い を毎回決める（st: "auto"）。
//   読むのは DB だけ。外のサービス（SF・ASUMO など）は呼ばない
import { dbPool, saveSettings, mcBalesTiers, mcBalesTierMembers, mcBalesSetLeadSource, ensureMcFlowRows, FLOW_KAKERU, mcBalesFactsState, mcBalesFactsRebuild, MC_CONN_YES, MC_CONN_NO } from "./db.js";
import { stepNo } from "./mcicp.js";
import { SEG_DIMS, SEG_CONDS, refreshSeg, whenMonthsSql, HIRE_EST, leadKeys, fromBales } from "./mccall.js";
import { SF_ATS_NONE, SF_ATS_MEDIA } from "./mcats_sfpick.js";
import { ensureXd } from "./mcxdata.js";
import { ckeyOf } from "./mcseg.js";
import { GroupRepository } from "./mcmodel_grouprepo.js";
import { phoneTail10 } from "./mcmodel_phone.js";
import { importLineCsv } from "./mccutweb.js";
import { balesMemo } from "./mcbalescache.js";
import { MQL_OK_SQL } from "./mcsfsync.js";
import { XV, LOST_NEXT_ORDER, EVENT_ORDER, RESCH_ORDER, LINE_ORDER, HIRES_ORDER, INTENT_ORDER, INTENT_UNREAD } from "./mcxmark.js";
import { listKeyOfLead, rowKeyOfLead, rowOfLead, leadOfKeys, lazySql } from "./mcrowlink.js";   // リード⇄行の結び方（server/mcrowlink.js）
import { EMP_SRC, SIZE_V } from "./mcsize.js";   // 従業員数の読み方（ICP・リスト分析と同じ）と、従業員数・採用人数の調べの版
import { empParse, empNormSql, empBandSql } from "./mcmodel_band.js";   // 従業員数の数の読み方（JS と SQL で同じ決まり）

const P = () => dbPool();
// 切り口タブの集計は並列のワーカーを使わずに流す（2026-11-30 本番で「could not resize shared memory segment … No space left on device」）。
//   Railway の Postgres は共有メモリ（/dev/shm）が小さく、20本ほどの集計を同時に流すと、並列のハッシュ結合が共有メモリを使い切って落ちるため
// 同時に流す集計は、サーバー全体で3本まで（2026-12-01 福井さん「サーバー負荷を調べて」「重い処理を止めて」）。
//   前は画面を1回開くと約18本を同時に流し、DB のつなぎ（20本）をほぼ使い切って、ほかの画面やログインの確かめまで待たせていた。
//   何人が開いても3本までにして、残りは順番待ちにする（切り口の画面は少し遅くなるが、ほかの画面は止まらない）
const QS_MAX = 3;
let _qsRun = 0; const _qsWait = [];
async function qsSlot() { if (_qsRun < QS_MAX) { _qsRun++; return; } await new Promise((ok) => _qsWait.push(ok)); }
function qsDone() { const next = _qsWait.shift(); if (next) next(); else _qsRun--; }
//   リスト分析（server/mclistana.js）も同じ順番待ちに入れる（重い集計をサーバー全体で3本までにするため）
export const cutsSlot = { wait: qsSlot, done: qsDone };
async function qs(sql, params) {
  await qsSlot();
  try { return await qsRaw(sql, params); } finally { qsDone(); }
}
async function qsRaw(sql, params) {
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
//   担当接続（2026-12-01 福井さん「コールからの担当接続率と接続からのアポ率も」）：前回の結果が担当者と話せたもの。
//   アポと同じく「前回の結果」で数える（数え方をそろえないと、接続からのアポ率が 100% を超えることがあるため）。
//   担当者と話せた結果＝「担当者接触：〜」（Bales の「担当者接触ニーズなし」も）・お断り・営業フォロー・資料送付・アポ獲得。
//   受付・不在・コールのみ・使われていない番号は話せていない。問い合わせ・アプローチ禁止・窓口一本化は受付でも言われ、
//   前回の結果の名前だけでは分けられないので数えない（アポはいつも担当接続に入れる）
//   前回の結果の式は重い（記録・Bales の日時を比べる）ので、join（FROM の mc_call_leads c のうしろに付ける）で1行に1回だけ計算し、
//   apo・called・conn はその値（ar.lr）を読む。式を3か所に書くと、3万件 × 18の切り口で2倍近く遅くなったため（dev/mccuts_rates_test.mjs）
//   話せた・話せていない結果の言葉は db.js の MC_CONN_YES・MC_CONN_NO（段で見るの接続率と同じものを使う：2026-12-02）
export const apoRate = () => ({ join: `CROSS JOIN LATERAL (SELECT (${SEG_DIMS.lastResult.sql}) AS lr OFFSET 0) ar`,
  apo: `(ar.lr ~ 'アポ獲得')`, called: `(ar.lr <> '未架電')`,
  conn: `(CASE WHEN ar.lr ~ 'アポ獲得' THEN true WHEN ar.lr ~ '${MC_CONN_NO}' THEN false ELSE ar.lr ~ '${MC_CONN_YES}' END)` });

// 切り口の並び。st：ok＝本番で数えられる／part＝一部だけ（データが少ない・推定まじり）／none＝まだ無い（件数を出さない）
//   mccall.js と読み込みが輪になっているので、SEG_DIMS を使う式は呼ばれたときに作る
// 充足率（2026-11-30 福井さん「すべての切り口で、かけるリストが情報のある状態に」Item 15）：
//   1社×1切り口を k＝値が分かっている／n＝確かめた結果「無い」と分かっている／u＝未確認 の3つに分ける（fs。数えるのは server/mcfill.js）。
//   unk＝未確認の値・nv＝確認済みで無しの値。値だけで決まらない切り口（失注・トリガー）は fs の式を自分で持つ。
//   unk も nv も無い切り口（ホット度・前回の結果など）は、決まりでいつも値が決まるので k。
//   人や自動の調べで足した値は mc_call_leads.fill に { 切り口: { v, by, … } } で持つ（mcfill.js が書く）。
//   人が入れた値はいつも先に使い、自動で足した値は元の値が分からないときだけ使う（人の値を自動の値で上書きしない）
const FV = (k) => `NULLIF(c.fill->'${k}'->>'v','')`;
const withFill = (k, orig, unk) => `(CASE WHEN c.fill->'${k}'->>'by' = 'human' AND ${FV(k)} IS NOT NULL THEN ${FV(k)}
    WHEN (${orig}) = ANY(${arr(unk)}) AND ${FV(k)} IS NOT NULL THEN ${FV(k)} ELSE (${orig}) END)`;
const arr = (xs) => `ARRAY[${xs.map(lit).join(",")}]::text[]`;
//   SF に読めるリードが無い会社（SF のリードと結びついていない・SF で消された）。SF のリードの項目からしか分からない切り口は、
//   SF に無いこと自体を「確かめた結果」とみなす（Item 6：SF に立ち上げるまでは MOCHICALL 側の値で埋める）
export const NOSF = `(c.sf_lead_id IS NULL OR c.sf_lead_id !~ '^00Q' OR COALESCE(c.sfx ? '_missing', false))`;
let _cuts = null;
// マイナビの一覧に社名の分からない会社が少し残っていても「掲載なし」「確認済みで無し」と言ってよい残りの割合（一覧の％）。
//   2026-12-14 福井さん「何社残れば『無し』と言ってよいかの基準を案として出す（決めるのはオーナー）」。既定0.5（オーナー決定 2026-12-14。環境変数に 0 を入れると、1社でも残れば言わない形に戻せる）。
//   上げすぎると、名前の分からない会社に入っているリードを「無し」と誤るので、2％より上にはできない
export function myUnknownPct(env = process.env) {
  const raw = env.MCCALL_MYNAVI_UNKNOWN_PCT;
  if (raw === undefined || raw === null || String(raw).trim() === "") return 0.5;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(2, n) : 0;
}
// 同じ会社のほかの行を読めるか（会社の番号の表・リードの row_id・行の id がそろっているか）。そろうまでは読まない（式が表の無い列を読んで、切り口ごと数えられなくなるのを避ける）。
//   本番は段階1・2で全部そろっている。試験の DB や、夜の窓で作り終わる前は false。変わったら切り口の式を作り直す
let _sibOk = false, _mediaOk = false;
export async function sibCheck() {
  const r = (await P().query(`SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()
      AND ((table_name = 'mc_call_leads' AND column_name = 'row_id') OR (table_name = 'mochica_bales_rows' AND column_name = 'id')))::int AS n,
    to_regclass('mc_company_row') IS NOT NULL AS co, to_regclass('mc_media_runs') IS NOT NULL AS media,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'mc_media_runs' AND column_name = 'unknown') AS unk`)).rows[0];
  const ok = Number(r.n) === 2 && !!r.co, md = !!r.media && !!r.unk;
  //   新卒媒体の読み取りの記録（mc_media_runs と社名の分からない会社の数の列）も、無い環境ではマイナビの一覧を「読み終えていない」とみなす
  if (ok !== _sibOk || md !== _mediaOk) { _sibOk = ok; _mediaOk = md; _cuts = null; }
  return ok;
}
let _cutsPct = 0;   // 式を作ったときの MCCALL_MYNAVI_UNKNOWN_PCT（変わったら作り直す）
function cuts() {
  if (_cuts && _cutsPct === myUnknownPct()) return _cuts;
  _cutsPct = myUnknownPct();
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
  //   採用区分：架電で聞いた ⑥採用対象（「ほしい人：〜」）も足す。人が「採用していない」と答えた・選んだ値は、それを使う
  const WHO_RE = [["新卒", "新卒"], ["高卒", "高卒"], ["中途", "中途"], ["パート・アルバイト", "パート|アルバイト"]];
  const hearWho = `array_remove(ARRAY[${WHO_RE.map(([v, re]) => `CASE WHEN COALESCE(c.hearing->>'need','') ~ ${lit(`ほしい人：[^／]*(${re})`)} THEN ${lit(v)} END`).join(", ")}]::text[], NULL)`;
  const segFill = `(jsonb_typeof(c.fill->'segments'->'v') = 'array' AND jsonb_array_length(c.fill->'segments'->'v') > 0)`;
  const segSql = `(CASE WHEN ${segFill} AND (c.fill->'segments'->>'by' = 'human' OR cardinality(${SEG_DIMS.segments.sql} || ${hearWho}) = 0)
      THEN ARRAY(SELECT jsonb_array_elements_text(c.fill->'segments'->'v')) ELSE ARRAY(SELECT DISTINCT x FROM unnest(${SEG_DIMS.segments.sql} || ${hearWho}) AS x) END)`;
  //   決まりで必ず値が決まる切り口（空を作らない）：リードソースは取り込んだリストのリード元 → 取り込み元、ステージは MOCHICALL の架電の状態
  const srcSql = `COALESCE(NULLIF(c.seg->>'source',''), (SELECT NULLIF(x.lead_source,'') FROM mc_call_lists x WHERE x.id = c.list_id), '取り込み元：' || (${SEG_DIMS.origin.sql}))`;
  const stageSql = `COALESCE(NULLIF(c.seg->>'stage',''), CASE WHEN (${SEG_DIMS.lastResult.sql}) ~ 'アポ獲得' THEN 'MOCHICALL：アポ獲得' WHEN (${SEG_DIMS.lastResult.sql}) = '未架電' THEN 'MOCHICALL：未架電' ELSE 'MOCHICALL：架電中' END)`;
  const LOST_NONE = "失注なし", LOST_MC = "MOCHICALL で断り（SF に失注なし）";
  const lostSql = `CASE WHEN jsonb_typeof(c.seg->'lost') = 'object' THEN COALESCE(NULLIF(c.seg->'lost'->>'reason',''),'理由なし') WHEN COALESCE(c.sfx->>'Lostopp_reason1__c','') <> '' THEN left(c.sfx->>'Lostopp_reason1__c', 60)
      WHEN ${NOSF} AND c.last_outcome = 'reject' THEN ${lit(LOST_MC)} ELSE ${lit(LOST_NONE)} END`;
  const COMP_YES = "ATS を使っている（聞いた）", COMP_NO = "ATS を使っていない（聞いた）", COMP_SITE = "競合 ATS を利用中（サイトで推定）", COMP_SITE_NO = "新卒の ATS なし（サイトで推定）";
  //   利用ATSの推定（mcats.js）で「無し」「母集団形成の媒体で管理」と言い切れた会社は、聞けていなければ「ATS なし」側に出す（推定の ATS 名は SEG_DIMS が出す）
  const ATS_SITE_NO = `(SELECT a.value FROM mc_ats a WHERE a.ckey = c.seg->>'ckey') IN (${[SF_ATS_NONE, SF_ATS_MEDIA].map(lit).join(",")})`;
  const compSql = `(CASE WHEN (${SEG_DIMS.competitor.sql}) <> '競合の印なし' THEN (${SEG_DIMS.competitor.sql}) WHEN (c.hearing->>'ats' = '利用している' OR c.hearing->>'ats' LIKE '利用している：%') THEN ${lit(COMP_YES)}
      WHEN c.hearing->>'ats' = '利用していない' THEN ${lit(COMP_NO)} WHEN ${ATS_SITE_NO} THEN ${lit(COMP_SITE_NO)} ELSE '競合の印なし' END)`;
  //   SF にリードが無い会社は、SF の項目でしか分からない失注の次回日・採用イベントを「無し」とする（SF に無い＝失注も参加の記録も無い）
  const xdNoSf = (k, none) => `(CASE WHEN ${NOSF} AND COALESCE(c.xd->>'${k}','') IN ('', ${lit(XV.unknownSf)}) THEN ${lit(none)} ELSE ${XD(k)} END)`;
  //   足りない情報の Web 調べ（mccutweb.js）がまだの会社。調べ終われば値か「見つからない」が決まるので、それまでは「自動で調べ中」。
  //   Web 調べを止めている（画面で止めた・MCCALL_CUTWEB=0）ときは待っても埋まらないので、人が確かめる側（未確認）に出す
  const WEBYET = process.env.MCCALL_CUTWEB === "0" ? "false" : `(EXISTS (SELECT 1 FROM mc_cut_web_ctl x WHERE x.id = 1 AND x.on_) AND NOT EXISTS (SELECT 1 FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey'))`;
  // 同じ会社のほかの行（2026-12-14 福井さん「会社の番号（段階2）が入ったので、同じ会社の行どうしで値を分け合えるならそうする」）。
  //   会社の番号（mc_company_row。リスト管理の行ごと）が同じで、名前の違う行（電話・会社 URL で同じ会社と分かった行）にある値を読む。
  //   値は元の場所（行の列・mc_size・mc_mynavi・newgrad）にだけ置き、ここでは読むだけ（写さない）。支店・子会社は別の番号なので読まない。
  //   自分の値が無いときだけ読む（CASE・COALESCE の後ろに置く）ので、値のある会社では重くならない
  //   b＝同じ会社のほかの行（リスト管理）・s2＝その行の MOCHICALL のリード（無いこともある）・s＝その会社名の鍵の従業員数・採用人数の調べ
  const SIB = (sel, w, type = "text") => !_sibOk ? `NULL::${type}` : `(SELECT ${sel} FROM mc_company_row ra JOIN mc_company_row rb ON rb.company_id = ra.company_id AND rb.row_id <> ra.row_id
      JOIN mochica_bales_rows b ON b.id = rb.row_id LEFT JOIN mc_call_leads s2 ON s2.row_id = rb.row_id LEFT JOIN mc_size s ON s.ckey = s2.seg->>'ckey'
      WHERE ra.row_id = c.row_id AND ${w} LIMIT 1)`;
  // マイナビ掲載（2026-12-14 福井さん「マイナビ情報の充足を100%に」）：MOCHICALL のマイナビの調べ（1社ずつ・調べた会社だけ）に加えて、
  //   新卒媒体の掲載調べ（server/mcmedia.js）が読んでいるマイナビの掲載企業の一覧（28卒・27卒のサイトマップ＝いま載っている全社）との突き合わせを読む。
  //   一覧に載っていれば「掲載あり」。一覧を読み終えていて（直近21日に最後まで読めた回がある）、突き合わせ済みで載っていない会社は「掲載なし」。
  //   同名の別会社かもしれない（電話・Web・都道府県で確かめられない）会社と、社名が短すぎて突き合わせない会社は、決めずに未確認のまま
  const NG_MY = (a) => `(${a}.newgrad->'media' @> '[{"id":"job-mynavi"}]'::jsonb)`;
  //   2026-12-25 オーナー：同名の会社の印には、どの媒体の会社か（amb）を残す。マイナビが入っていなければ、マイナビの一覧には同名の会社も無い＝「掲載なし」。
  //   社名が2文字以下の会社は、新しい決まり（電話か Web が一致したときだけ「有」）で突き合わせた印（sc）があれば、ほかの会社と同じに読む
  const NG_NOTE = `(COALESCE(c.newgrad->>'note', '長期インターン') NOT LIKE '長期インターン%')`;
  const NG_NOTMY = `COALESCE(jsonb_typeof(c.newgrad->'amb') = 'array' AND NOT c.newgrad->'amb' @> '["job-mynavi"]'::jsonb, false)`;
  const NG_SHORT = `(length(COALESCE(c.seg->>'ckey','')) < 3 AND NOT (COALESCE(c.seg->>'ckey','') <> '' AND COALESCE(c.newgrad->>'sc','') = 'true'))`;
  const NG_CHECKED = `(c.newgrad IS NOT NULL AND (NOT ${NG_NOTE} OR ${NG_NOTMY}) AND NOT ${NG_SHORT})`;
  //   マイナビの一覧の読み取りは、名前の分からない会社を1晩で開き切れず、毎朝「中断（aborted）」で終わる作り。
  //   「最後まで読めた回（ok）」を条件にすると掲載なしがほとんど決まらないので、21日以内に3万社以上を読めた回があるか（件数）で見る
  const MY_READ = !_mediaOk ? "false" : `EXISTS (SELECT 1 FROM mc_media_runs r WHERE r.media = 'job-mynavi' AND r.started_at > now() - interval '21 days' AND r.n >= 30000)`;
  //   一覧の社名がそろっているか（2026-12-14 福井さん）：マイナビのサイトマップには企業番号しか無く、新しく載った会社は1社ずつ（2分に1社）開かないと社名が分からない。
  //   社名の分からない会社が残っているうちは、一覧に載っていないリードもその会社かもしれないので「掲載なし」と言い切れない。
  //   3万社以上を読めた回のうち、社名の分からない会社の数を残した最後の回（mc_media_runs.unknown。サーバーの入れ替わりで切れた回は数が無いので飛ばす）が0のときだけ言い切る
  //   2026-12-14：残りが一覧の MCCALL_MYNAVI_UNKNOWN_PCT ％以下なら言い切ってよい（決めるのはオーナー。既定0.5。0 を入れると1社でも残っていれば言い切らない）
  const MY_PCT = myUnknownPct();
  const MY_NAMED = !_mediaOk ? "false" : `COALESCE((SELECT r.unknown <= floor((r.n + r.unknown) * ${MY_PCT} / 100.0) FROM mc_media_runs r WHERE r.media = 'job-mynavi' AND r.unknown IS NOT NULL AND r.n >= 30000
      AND r.started_at > now() - interval '21 days' ORDER BY r.id DESC LIMIT 1), false)`;
  const MY_UNK_N = !_mediaOk ? "NULL::int" : `(SELECT r.unknown FROM mc_media_runs r WHERE r.media = 'job-mynavi' AND r.unknown IS NOT NULL ORDER BY r.id DESC LIMIT 1)`;
  //   媒体の読み直しを止めている（MC_MEDIA_OFF=1）ときは、待っても社名がそろわないので「自動で調べ中」にしない
  const MY_WAIT = process.env.MC_MEDIA_OFF === "1" ? "false" : `NOT ${MY_NAMED}`;
  //   1晩に開ける社数（2026-12-16 オーナーの決定3）：マイナビは2分に1回しか開けず、夜の窓（10時間）を全部使っても約300社が上限。
  //   12-14・15 の夜は、その枠を従業員数の調べ・インテントと分け合い、夜中の入れ替えでも止まったので、社名が分かったのは1晩60〜70社だった。
  //   社名読みを先にしている間（server/mcmedia.js の mynaviNamesFirst）は2つが控えるので、始めの数分（サイトマップを読む）を除いて1晩およそ250〜290社。
  //   この理由が出ているのは残りが MCCALL_MYNAVI_UNKNOWN_PCT ％を超えている間＝優先が効いている間なので、優先を外したとき（=0）だけ分け合う数を書く
  const MY_PACE = process.env.MCCALL_MYNAVI_NAMES_FIRST === "0" ? "夜の窓に、ほかの調べと2分に1回の枠を分け合って開くので1晩およそ60〜90社" : "夜の窓に、社名読みを先にして2分に1社ずつ開くので1晩およそ250〜290社";
  const MY_UNK_WHY = `'マイナビの一覧に社名の分からない会社が残っている（' || COALESCE(${MY_UNK_N}::text || '社', '数を数える前') || '。${MY_PACE}の社名を確かめる）'`;
  const MYNAVI = `CASE WHEN ${MN}->>'status' = 'listed' OR ${NG_MY("c")} THEN '掲載あり' WHEN ${MN}->>'status' IN ('none','notfound') THEN '掲載なし'
    WHEN ${SIB("1", `(${NG_MY("s2")} OR EXISTS (SELECT 1 FROM mc_mynavi m2 WHERE m2.ckey = s2.seg->>'ckey' AND m2.data->>'status' = 'listed'))`)} IS NOT NULL THEN '掲載あり'
    WHEN ${NG_CHECKED} AND ${MY_READ} AND ${MY_NAMED} THEN '掲載なし' ELSE '未確認' END`;
  // 新卒媒体の掲載：定期の読み取りを止めている（MC_MEDIA_OFF=1）ときは、待っても埋まらないので「自動で調べ中」にしない
  const MEDIA_AP = process.env.MC_MEDIA_OFF === "1" ? undefined : `(c.newgrad IS NULL)`;
  const MEDIA_AP_N = (media) => (MEDIA_AP ? `(${MEDIA_AP} OR ${NG_NAMEWAIT(media)})` : undefined);   // 社名がそろうのを待っている会社も自動で調べ中
  //   新卒媒体の充足（2026-12-14 福井さん「調べても無いと分かったものは確認済みで無しに」）：読める新卒媒体の掲載企業の一覧すべてと突き合わせて
  //   見つからなかった会社（値は「掲載の確認なし」のまま。採用していない、とは言わない）は「確認済みで無し」に数える。
  //   まだ突き合わせていない会社・社名が短すぎて突き合わせない会社だけを未確認にする
  const NG_SHORTNOTE = `(length(COALESCE(c.seg->>'ckey','')) < 3 AND ${NG_NOTE})`;   // 短い社名で、同名の会社はあるが電話・Web が一致しない（見つかったとは言えないので未確認のまま）
  //   2026-12-14：いちばん大きい媒体のマイナビの一覧に社名の分からない会社が残っているうちは、見つからない会社も「確認済みで無し」にしない（未確認。社名がそろえば自動で決まる）
  const NG_FS = `CASE WHEN c.newgrad IS NULL THEN 'u' WHEN c.newgrad->>'st' = '有' THEN 'k' WHEN ${NG_SHORTNOTE} THEN 'u' WHEN c.newgrad->>'note' IS NOT NULL THEN 'k' WHEN ${NG_SHORT} THEN 'u' WHEN ${MY_NAMED} THEN 'n' ELSE 'u' END`;
  const NGM_FS = `CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' AND jsonb_array_length(c.newgrad->'media') > 0 THEN 'k'
    WHEN c.newgrad IS NULL OR NOT COALESCE(c.newgrad->>'note', '長期インターン') LIKE '長期インターン%' OR ${NG_SHORT} THEN 'u' WHEN ${MY_NAMED} THEN 'n' ELSE 'u' END`;
  //   社名がそろうのを待っている会社（突き合わせ済み・社名の長さは足りる・同名の別会社の印なし）。自動で調べ中に数える
  const NG_NAMEWAIT = (media) => `(c.newgrad IS NOT NULL AND NOT ${NG_SHORT} AND ${media ? `COALESCE(c.newgrad->>'note', '長期インターン') LIKE '長期インターン%' AND NOT (CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' THEN jsonb_array_length(c.newgrad->'media') > 0 ELSE false END)` : `COALESCE(c.newgrad->>'st', '') <> '有' AND c.newgrad->>'note' IS NULL`} AND ${MY_WAIT})`;
  // 従業員数・採用人数の調べ（server/mcsize.js。夜の窓で1社ずつ・出どころ付き）がまだ終わっていない会社。終われば値か「見つからない」が決まるので、それまでは「自動で調べ中」。
  //   検索先に止められて調べ切れていない会社・見つけたマイナビの企業ページをまだ読んでいない会社も、調べ中に入れる。
  //   調べの元（会社名の鍵）が短すぎて調べに出せない会社は、待っても埋まらないので人が確かめる側（未確認）に出す
  const SZ = (w) => `EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND ${w})`;
  //   まだ埋まっていない理由（充足率の「残り」の内訳。server/mcfill.js が数える。値の式には使わない）
  //   Web 調べを止めているあいだは、待っても埋まらない（2026-12-25 オーナー「止まっているときは、止まっていると出す」）
  const WEBSTOP = `(NOT ${WEBYET} AND length(COALESCE(c.seg->>'ckey','')) >= 2 AND NOT EXISTS (SELECT 1 FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey'))`;
  const WEBSTOP_WHY = process.env.MCCALL_CUTWEB === "0" ? "足りない情報の Web 調べが止まっている（環境変数 MCCALL_CUTWEB=0 で止めている）" : "足りない情報の Web 調べが止まっている（切り口の画面で止めている）";
  const SIZE_WHY = (last, web = false) => `CASE WHEN length(COALESCE(c.seg->>'ckey','')) < 2 THEN '会社名が短く、調べに出せない' WHEN NOT ${SZ(`COALESCE(s.v, 0) >= ${SIZE_V}`)} THEN '従業員数・採用人数の調べの順番待ち（夜の窓で1社ずつ）'
    WHEN ${SZ(`COALESCE(s.tried->'tried', '[]'::jsonb) @> '["検索に止められた（あとで調べ直す）"]'::jsonb`)} THEN '検索先に止められたので、休んでから調べ直す'
    WHEN ${SZ("s.mynavi_id IS NOT NULL AND s.mynavi_at IS NULL")} THEN 'マイナビの企業ページを読む順番待ち（robots を守って2分に1社）'
    WHEN c.research_at IS NULL THEN '企業調査の順番待ち' ${web ? `WHEN ${WEBYET} THEN '足りない情報の Web 調べの順番待ち（夜の窓で1社ずつ）' WHEN ${WEBSTOP} THEN ${lit(WEBSTOP_WHY)}` : ""} ELSE ${lit(last)} END`;
  const NG_WHY = (amb, my = false) => `CASE WHEN c.newgrad IS NULL THEN '新卒媒体の一覧との突き合わせ待ち（夜に全リードへ書き込む）' WHEN ${NG_SHORT} THEN '社名が短く（法人格を除いて2文字以下）、同名の別会社と区別できないので、電話・Web で突き合わせるのを待っている（夜に全リードへ書き込む）'
    WHEN ${NG_SHORTNOTE}${my ? ` AND NOT ${NG_NOTMY}` : ""} THEN '社名が短く（法人格を除いて2文字以下）、同名の会社が載っているが、電話・Web が一致せず同じ会社と確かめられない'
    ${amb ? `WHEN ${NG_NOTE}${my ? ` AND NOT ${NG_NOTMY}` : ""} THEN '同名の別会社が載っているが、電話・Web・都道府県で同じ会社と確かめられない'` : ""} WHEN NOT ${MY_NAMED} THEN ${MY_UNK_WHY} ELSE 'そのほか' END`;
  const SIZE_AP = `(length(COALESCE(c.seg->>'ckey','')) >= 2 AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND COALESCE(s.v, 0) >= ${SIZE_V}
      AND NOT COALESCE(s.tried->'tried', '[]'::jsonb) @> '["検索に止められた（あとで調べ直す）"]'::jsonb AND NOT (s.mynavi_id IS NOT NULL AND s.mynavi_at IS NULL)))`;
  // 従業員数（2026-12-14 福井さん「従業員数の充足を100%に」）：ICP・リスト分析と同じ読み方（元の行の列 → 企業調査。mcsize.js の EMP_SRC。
  //   従業員数・採用人数の調べで見つけた値も企業調査の場所に入る）→ 同じ会社のほかの行。帯は mcmodel_band.js の EMP_BANDS と同じ区切り。
  //   数の読み方は mcmodel_band.js の empParse と同じ（2026-12-14：文中の最初の数ではなく、「従業員」などの語・「名」「人」に付いた数だけを使う。
  //   「2020年設立・従業員50名」→ 30〜99人。読めない値は「分からない」）。自分の値が読めないときは、同じ会社のほかの行の値も見る
  const SIB_EMP = `COALESCE(NULLIF(b.data->>'numberOfEmployees',''), NULLIF(b.data->>'従業員数',''), NULLIF(s2.research->>'employees',''), NULLIF(s2.data->>'numberOfEmployees',''), NULLIF(s2.data->>'従業員数',''), s.emp_text)`;
  const EMP_B = (x) => `(SELECT ${empBandSql("x.t")} FROM (SELECT ${empNormSql(x)} AS t OFFSET 0) x)`;
  const EMP_SQL = `COALESCE(${EMP_B(EMP_SRC)}, ${EMP_B(SIB(SIB_EMP, `${SIB_EMP} IS NOT NULL`))}, '分からない')`;
  //   OFFSET 0：元の値（行の列・企業調査・同じ会社の行）を1社につき1回だけ読む（式を展開されて何度も読まないように）
  //   採用人数の同じ会社のほかの行：従業員数・採用人数の調べ（mc_size）か、架電で聞いた採用目標人数
  const SIB_H = `COALESCE(NULLIF(left(regexp_replace(COALESCE(s2.hearing->>'target',''), '[^0-9]', '', 'g'), 6), '')::int, NULLIF(s.hires, 0))`;
  const SIB_HIRES = SIB(SIB_H, `COALESCE(${SIB_H}, 0) > 0`, "int");
  _cuts = [
    { k: "source", no: 1, label: "リードソース", st: "ok", src: "SF の LeadSource／BALES の leadSources／CSV の列 → 無ければ取り込んだリストのリード元 → 取り込み元（決まりで必ず埋まる）", ...d("source"), sql: srcSql, top: 12 },
    { k: "hot", no: 2, label: "ホット／ウォーム／コールド", st: "ok", src: "担当者名・ニーズ・検討時期のそろった数（3＝ホット・2＝ウォーム・1以下＝コールド）", ...d("hot") },
    { k: "stage", no: 3, label: "リードステージ", st: "ok", src: "BALES・SF・DOC のステージ（取り込んだときの値）→ 無ければ MOCHICALL の架電の状態（未架電・架電中・アポ獲得。決まりで必ず埋まる）", ...d("stage"), sql: stageSql, top: 12 },
    { k: "lastResult", no: 4, label: "最終架電の結果", st: "ok", src: "MOCHICALL の前回の結果と BALES の架電結果の新しい方。どちらにも無ければ SF の前回の結果（last_action_status__c・夜の読み直し）",
      sql: `CASE WHEN (${SEG_DIMS.lastResult.sql}) = '未架電' AND COALESCE(c.sfx->>'last_action_status__c','') <> '' THEN 'SF：' || left(c.sfx->>'last_action_status__c', 30) ELSE (${SEG_DIMS.lastResult.sql}) END`, top: 12 },
    { k: "lost", no: 5, label: "失注理由", st: "part", src: "SF の失注理由（大）。SF のリードを夜に読み直して確かめる。SF にリードが無い会社は MOCHICALL の断りで見る（断りが無ければ失注なし）",
      sql: lostSql, top: 12,
      fs: `CASE WHEN (${lostSql}) NOT IN (${lit(LOST_NONE)}) THEN 'k' WHEN c.sfx IS NOT NULL OR ${NOSF} THEN 'n' ELSE 'u' END`,
      ap: `c.sfx IS NULL` },
    { k: "when", no: 6, label: "予算検討時期", st: "auto", unk: ["分からない"], nv: ["未定と言われた"], src: "架電で聞いた ④選考開始時期・㉖予算検討時期（先に来るほう）→ SF の検討開始時期", sql: when,
      order: ["今月", "来月", "2〜3か月後", "4か月以上先", "時期が過ぎた", "未定と言われた", "分からない"] },
    { k: "followup", no: 7, label: "設定済みの次回アクション", st: "ok", src: "MOCHICALL の掛け直し（約束・自動）", ...d("followup") },
    { k: "segments", no: 8, label: "採用ニーズ（採用区分）", st: "part", src: "企業調査・マイナビ・架電で聞いた ⑥採用対象・足りない情報の Web 調べ（公式サイトの今の募集）・埋める作業で人が選んだ値（推定まじり）", ...d("segments"),
      sql: segSql, unk: ["不明"], nv: ["採用していない"], order: [...SEG_DIMS.segments.order.filter((x) => x !== "不明"), "採用していない", "不明"], ap: `(c.research_at IS NULL OR ${WEBYET})` },
    { k: "person", no: 9, label: "採用担当者名", st: "ok", src: "BALES の判定・SF の氏名・架電で聞けた名前（ヒアリングの担当者氏名）",
      sql: `CASE WHEN ${SEG_CONDS.name.sql} OR COALESCE(c.hearing->>'name','') <> '' THEN '判明している' ELSE '分からない' END`, order: ["判明している", "分からない"], unk: ["分からない"] },
    { k: "lostNext", no: 10, label: "失注の次回アクション日", st: "auto", unk: [XV.unknownSf, YET], nv: [XV.none], sql: xdNoSf("lostNext", XV.none), order: [...LOST_NEXT_ORDER, YET],
      src: "SF の失注の次回アクション日（Lostopp_nextaction__c・夜の読み直し）。3年より先・2000年より前は入力ミスの疑い。SF にリードが無い会社は「なし」",
      ap: `(c.xd IS NULL OR (NOT ${NOSF} AND c.sfx IS NULL))` },
    { k: "resch", no: 11, label: "リスケ企業", st: "auto", unk: [YET], nv: ["リスケなし"], sql: XD("resch"), order: [...RESCH_ORDER, YET], ap: `c.xd IS NULL`,
      src: "MOCHICALL のアポの日程変更・アポのあとの「リスケ」の記録／kinbot のアポ（MOCHICA）のリスケ／SF の失注理由「リスケのため未商談」（夜に作り直す）" },
    { k: "last", no: 12, label: "最終架電からの空き日数", st: "ok", src: "MOCHICALL と BALES の最後にかけた日時", ...d("last") },
    { k: "competitor", no: 13, label: "競合 ATS の利用", st: "part", src: "SF の ATS・バッティング負け／架電の断り理由／架電で聞いた ⑩採用管理ツール → 利用ATSの推定（ASUMO の判定を移植。ATS の画面に新卒の証拠がある会社だけ ATS 名、応募の受け方から ATS なし）→ 足りない情報の Web 調べ（公式サイトから ATS へのリンク。中途用のこともあるので要確認）", ...d("competitor"),
      sql: compSql, unk: ["競合の印なし"], nv: [COMP_NO, COMP_SITE_NO], order: ["競合に負けた（SF の失注）", "競合を利用中", COMP_YES, COMP_SITE, "競合 ATS のリンクあり（Web・要確認）", COMP_NO, COMP_SITE_NO, "競合の印なし"] },
    { k: "line", no: 14, label: "公式 LINE の利用", st: "auto", unk: ["分からない"], nv: [LINE_ORDER[2], LINE_ORDER[3]], order: LINE_ORDER, ap: `(c.research_at IS NULL OR ${WEBYET})`,
      sql: `CASE WHEN ${H("line")} = '利用している' OR ${H("atsLine")} = '連携している' THEN ${lit(LINE_ORDER[0])} WHEN c.xd->>'line' = ${lit(LINE_ORDER[1])} THEN ${lit(LINE_ORDER[1])}
        WHEN ${H("line")} = '利用していない' OR ${H("atsLine")} = '連携していない' THEN ${lit(LINE_ORDER[2])} WHEN c.xd->>'line' = ${lit(LINE_ORDER[3])} THEN ${lit(LINE_ORDER[3])}
        WHEN ${WB("line")} = 'あり' THEN ${lit(LINE_ORDER[1])} WHEN ${WB("line")} = 'なし' THEN ${lit(LINE_ORDER[3])} ELSE '分からない' END`,
      src: "架電で聞いた ⑪LINE 連携・⑫採用での LINE 利用 → 企業調査 → 足りない情報の Web 調べ（どちらも公式サイトの LINE 公式アカウントのリンク・友だち追加の案内）" },
    { k: "mynavi", no: 15, label: "マイナビ掲載", st: "ok", src: "MOCHICALL のマイナビの調べ（調べた会社だけ）・新卒媒体の掲載調べが読むマイナビの掲載企業の一覧（28卒・27卒の全社）との突き合わせ → 同じ会社（会社の番号）のほかの行 → 架電・埋める作業で人が確かめた値",
      sql: withFill("mynavi", MYNAVI, ["未確認"]), order: ["掲載あり", "掲載なし", "未確認"], unk: ["未確認"], nv: ["掲載なし"],
      //   自動で調べ中＝マイナビの一覧との突き合わせを待っている会社（突き合わせ前・一覧を読み終える前）。同名の別会社かもしれない会社は人が確かめる
      //   一覧に載っていない会社で、社名の分からない会社が残っているだけのもの（社名がそろえば決まる）も自動で調べ中
      ap: `((${MN} IS NULL OR ${MN}->>'status' = 'error') AND (c.newgrad IS NULL OR NOT ${MY_READ} OR (${NG_CHECKED} AND ${MY_WAIT})))`,
      why: `CASE WHEN c.newgrad IS NULL THEN '新卒媒体の一覧との突き合わせ待ち（夜に全リードへ書き込む）' WHEN NOT ${MY_READ} THEN 'マイナビの掲載企業の一覧を最後まで読み終える前' ELSE (${NG_WHY(true, true)}) END` },
    { k: "pref", no: 16, label: "都道府県", st: "ok", src: "住所 → 足りない情報の Web 調べの住所（公式サイト・gBizINFO・検索結果）→ 無ければ市外局番から推定 → 企業調査の所在地 → 埋める作業で人が選んだ値", ...d("pref"),
      sql: withFill("pref", SEG_DIMS.pref.sql, ["（未登録）"]), unk: ["（未登録）"], ap: `(c.research_at IS NULL OR ${WEBYET})`, top: 12 },
    { k: "event", no: 17, label: "採用イベントの参加", st: "auto", unk: [XV.unknownSf, YET], nv: ["参加の記録なし"], sql: xdNoSf("event", "参加の記録なし"), order: [...EVENT_ORDER, YET],
      src: "SF のキャンペーンメンバー（キャンペーン名・参加状況・日付。夜の読み直しで一緒に読む）。参加状況の言葉で参加／申込のみに分ける。SF にリードが無い会社は参加の記録なし",
      ap: `(c.xd IS NULL OR (NOT ${NOSF} AND c.sfx IS NULL))` },
    // インテント（2026-11-30 福井さん「ASUMO の URL を使わず、ASUMO の実装を SHOBO に移して」）：SHOBO が採用ページを月1回読んで作る（mcintent.js）
    //   公式サイトが分かっている会社は月1回の巡回を待てば埋まる（自動で調べ中）。サイトが分からない会社は人が確かめる側に出す
    { k: "intent", no: 18, label: "インテント", st: "auto", unk: [INTENT_UNREAD, YET], sql: XD("intent"), order: [...INTENT_ORDER, YET],
      ap: `(c.xd IS NULL OR c.research_at IS NULL OR COALESCE(c.research->>'site','') <> '' OR EXISTS (SELECT 1 FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed'))`,
      src: "会社の採用ページとマイナビの企業ページを月1回読み、前回との差（秋採用・募集人数の増加・新しい卒年の開始・前年の計画未達・初任給の引き上げなど）と ATS の更改期から ASUMO と同じ式で点を付ける（70点以上＝窓が開いている・40点以上＝予兆あり）" },
    { k: "hires", no: 19, label: "採用人数", st: "auto", unk: ["分からない"], nv: ["採用予定なし"], order: [...HIRES_ORDER.filter((x) => x !== "分からない"), "採用予定なし", "分からない"],
      sql: `CASE WHEN ${TG} IS NOT NULL AND ${TG}::int > 0 THEN (CASE WHEN ${TG}::int <= 2 THEN '1〜2名' WHEN ${TG}::int <= 5 THEN '3〜5名' WHEN ${TG}::int <= 10 THEN '6〜10名' WHEN ${TG}::int <= 20 THEN '11〜20名' ELSE '21名以上' END)
        WHEN ${FV("hires")} = '採用予定なし' THEN '採用予定なし'
        ELSE COALESCE(NULLIF(c.xd->>'hiresSf',''), CASE WHEN ${HIRE_EST} > 0 THEN ${bucket(HIRE_EST)} END, (SELECT ${bucket("h.n")} FROM (SELECT ${SIB_HIRES} AS n) h WHERE h.n > 0), '分からない') END`,
      ap: `(c.research_at IS NULL OR ${WEBYET} OR ${SIZE_AP})`, why: SIZE_WHY("どの道（gBizINFO・マイナビ・リクナビなどの検索・公式サイト）でも採用人数が見つからない", true),
      src: "架電で聞いた採用目標人数（「採用予定なし」も）→ SF の採用人数（Number_of_hires__c・夜の読み直し）→ 推定（企業調査・マイナビの採用予定人数・足りない情報の Web 調べ・従業員数と採用人数の調べ）→ 同じ会社（会社の番号）のほかの行" },
    // 従業員数（2026-12-14 福井さん「従業員数の充足を100%に」）。前は切り口に無く、充足率にも数えていなかった
    { k: "emp", no: 26, label: "従業員数", st: "auto", unk: ["分からない"], order: ["1〜29人", "30〜99人", "100〜299人", "300〜999人", "1000人以上", "分からない"], sql: EMP_SQL,
      fs: `CASE WHEN ${EMP_SQL} = '分からない' THEN 'u' ELSE 'k' END`,   // 値はいつも帯か「分からない」（NULL にならない）ので、式を1回だけ使う
      ap: `(c.research_at IS NULL OR ${SIZE_AP})`, why: SIZE_WHY("どの道（gBizINFO・マイナビ・検索・公式サイトの会社概要）でも従業員数が見つからない"),
      src: "BALES・SF・CSV の従業員数の列 → 企業調査（gBizINFO・公式サイト）→ 従業員数・採用人数の調べ（gBizINFO・マイナビの企業ページ・公式サイトの会社概要・検索結果。出どころ付き）→ 同じ会社（会社の番号）のほかの行" },
    { k: "trigger", no: 20, label: "インテントのトリガー", st: "auto", unk: ["トリガーなし"], multi: true, none: "トリガーなし",
      sql: `ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.xd->'intentTr') = 'array' THEN c.xd->'intentTr' ELSE '[]'::jsonb END))`, src: "インテントの点を上げた理由（前年の採用が失敗した・採用計画が急拡大した など。ASUMO の9つのトリガー）", top: 12,
      //   採用ページを読めた会社でトリガーが無いのは「確かめた結果、無い」。読めていない会社は未確認（インテントと同じく巡回待ち／人が確かめる）
      fs: `CASE WHEN COALESCE(c.xd->>'intent','') IN ('', ${lit(INTENT_UNREAD)}) THEN 'u' WHEN jsonb_typeof(c.xd->'intentTr') = 'array' AND jsonb_array_length(c.xd->'intentTr') > 0 THEN 'k' ELSE 'n' END`,
      ap: `(c.xd IS NULL OR c.research_at IS NULL OR COALESCE(c.research->>'site','') <> '' OR EXISTS (SELECT 1 FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed'))` },
    // 業界・業種（2026-11-30 福井さん「リスト管理の切り口に業界と業種を追加」）。式は「条件で割り振る」の業界・業種と同じ（mcseg.js）。
    //   分からない会社は、マイナビの業種・企業調査の事業内容から夜に足す（mcfill.js）・埋める作業で人が選ぶ
    { k: "gyokai", no: 21, label: "業界", st: "auto", unk: ["不明"], src: "日本標準産業分類の大分類。業種の言葉 → 足りない情報の Web 調べ（公式サイトの事業内容・gBizINFO）→ 会社名から当てる → 企業調査の事業内容 → 埋める作業で人が選んだ値", ...d("gyokai"),
      sql: withFill("gyokai", SEG_DIMS.gyokai.sql, ["不明"]), ap: `(c.research_at IS NULL OR ${MN} IS NULL OR ${WEBYET})`, top: 12 },
    { k: "gyoshu", no: 22, label: "業種", st: "auto", unk: ["不明"], src: "BALES の業種（businessCategory）／SF の業種（Industry）／CSV の「業種」列／DOC の業種 → 足りない情報の Web 調べ（公式サイトの事業内容・gBizINFO の業種）→ マイナビの業種 → 企業調査の事業内容 → 埋める作業で人が入れた値", ...d("gyoshu"),
      sql: withFill("gyoshu", SEG_DIMS.gyoshu.sql, ["不明"]), ap: `(c.research_at IS NULL OR ${MN} IS NULL OR ${WEBYET})`, top: 12 },
    // 新卒媒体の掲載（2026-11-30 福井さん「全新卒媒体の掲載状態でリード全件の新卒採用の有無を埋める」）。式は「条件で割り振る」と同じ（mccall.js SEG_DIMS.newgrad）。
    //   まだ突き合わせていない会社は、媒体の定期の読み直し（server/mcmedia.js）が埋めるので「自動で調べ中」
    { k: "newgrad", no: 23, label: "新卒媒体の掲載", st: "auto", unk: ["未確認", "掲載の確認なし"], src: "新卒媒体の掲載企業の一覧（robots を守って読める媒体を定期的に読み直す）と社名＋電話・Web・都道府県で突き合わせ。見つからない会社は「無」にせず「掲載の確認なし」（充足率では、突き合わせ済みなので確認済みで無しに数える）",
      ...d("newgrad"), ap: MEDIA_AP_N(false), fs: NG_FS, why: NG_WHY(false) },
    { k: "newgradMedia", no: 24, label: "掲載している新卒媒体", st: "auto", unk: ["掲載の確認なし"], src: "上と同じ。1社が複数の媒体に載っていれば、それぞれに数える", ...d("newgradMedia"), ap: MEDIA_AP_N(true), fs: NGM_FS, why: NG_WHY(true), top: 15 },
    // 取り込んだリスト（2026-12-01 福井さん「12/1 に SF から取り込んだ姜さんの KIJI のリードでグループを作って」）。
    //   リードソースだけでは前の取り込みの同じソースが混ざるので、「どの取り込みで入ったか」でもグループを作れるようにする。
    //   リスト管理から入ったリードはリスト管理のリスト名、それ以外（CSV・DOC を MOCHICALL に直接）は MOCHICALL のリスト名。
    //   決まりで必ず値が決まり、調べて埋めるものでもないので、充足率・かけ先分析には出さない（nofill）
    { k: "list", no: 25, label: "取り込んだリスト", st: "ok", src: "リスト管理のリスト名（SF・CSV・BALES の取り込み）→ 無ければ MOCHICALL のリスト名", nofill: true, top: 12,
      sql: `COALESCE(CASE WHEN c.src = 'bales' THEN (SELECT NULLIF(b.name, '') FROM mochica_bales_lists b WHERE b.list_key = ${RL}) END, (SELECT NULLIF(x.name, '') FROM mc_call_lists x WHERE x.id = c.list_id), '不明')` },
  ];
  for (const c of _cuts) c.fs = c.fs || fsOf(c);
  return _cuts;
}
// 1社×1切り口の充足の印（k・n・u）。unk・nv が無い切り口は、決まりで必ず値が決まるので k
function fsOf(c) {
  const U = arr(c.unk || []), N = arr(c.nv || []);
  if (!(c.unk || []).length && !(c.nv || []).length) return `'k'`;
  if (c.multi) { const v = `COALESCE(${c.sql}, '{}'::text[])`; return `CASE WHEN cardinality(${v}) = 0 OR ${v} <@ ${U} THEN 'u' WHEN ${v} <@ ${N} THEN 'n' ELSE 'k' END`; }
  //   値が NULL（まだ分からない）は「確かめ済み」にせず未確認（u）に数える（前は ELSE の k に落ちて、充足率が高く出ていた）
  return `CASE WHEN (${c.sql}) IS NULL OR (${c.sql}) = ANY(${U}) THEN 'u' WHEN (${c.sql}) = ANY(${N}) THEN 'n' ELSE 'k' END`;
}
// 未確認を「自動で調べ中（a）」と「自動では分からない（u）＝架電で聞く・埋める作業へ」に分けた印。ap の無い切り口は、人に聞くしかないので u のまま
export const fillStSql = (c) => (c.ap ? `(CASE WHEN (${c.fs}) = 'u' AND ${c.ap} THEN 'a' ELSE (${c.fs}) END)` : `(${c.fs})`);
// 充足率を数える切り口（数えられる式があるもの全部）。server/mcfill.js が使う
//   why＝まだ埋まっていない理由の式（一部の切り口だけ。充足率の「残り」の内訳に使う）
export const fillCuts = () => live().filter((c) => !c.nofill).map((c) => ({ k: c.k, no: c.no, label: c.label, st: fillStSql(c), unk: c.unk || [], nv: c.nv || [], why: c.why || null }));
const live = () => cuts().filter((c) => c.st !== "none" && c.sql);
//   埋める作業の対象外（nofill：取り込んだリストなど）も含めた全部の式。リスト分析（server/mclistana.js）が「リストの種類」で使う
export const cutDefsAll = () => live().map((c) => ({ k: c.k, label: c.label, sql: c.sql, multi: !!c.multi, order: c.order }));
// 切り口の式と並び（かけ先分析タブ：server/mctodayana.js が、今日かけるリストの会社を同じ式で分けるのに使う。画面ごとに値の言葉が食い違わないように）
export const cutDefs = () => live().filter((c) => !c.nofill).map((c) => ({ k: c.k, no: c.no, label: c.label, sql: c.sql, multi: !!c.multi, none: c.none, order: c.order, top: c.top }));

// 値が当たるかの式（1社に値が複数ある軸は「どれか」が当たれば）
function hitSql(c, p, vals) {
  p.push(vals); const i = p.length;
  return c.multi ? `(COALESCE(NULLIF(${c.sql}, '{}'), ARRAY[${lit(c.none || "不明")}]) && $${i}::text[])` : `((${c.sql}) = ANY($${i}::text[]))`;
}
const vals = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).slice(0, 80)).filter(Boolean))].slice(0, 100) : []);
// 条件 f = { inc: {軸: [値]}, exc: {軸: [値]}, mode: "all"|"any", q }。skip の軸は外して数える（その軸の中で選び足せるように）。
//   含む：同じ軸の中は「どれか」、軸どうしは mode。除く：mode によらず、いつも外す
// MOCHICALL のリード（src_key＝「リストの鍵|行の鍵」）を、リスト管理の行に結びつける式
export const RL = listKeyOfLead("c"), RK = rowKeyOfLead("c");
//   リスト管理の行に担当がいるか（kinbot で割り振った担当・インサイドへの引き継ぎ）。段7と、グループの「担当あり／なし」で同じ式を使う
const ASG = lazySql(() => `EXISTS (SELECT 1 FROM mochica_bales_rows br WHERE ${rowOfLead("c", "br")} AND (NULLIF(NULLIF(br.assign_name, ''), '__none__') IS NOT NULL
      OR EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key = br.list_key AND h.row_key = br.row_key)))`);
//   だれの持ちか（担当の名前 → 無ければ引き継ぎ先）。グループのカードに「だれに何件」を出すため
export const WHO = lazySql(() => `COALESCE((SELECT NULLIF(NULLIF(br.assign_name, ''), '__none__') FROM mochica_bales_rows br WHERE ${rowOfLead("c", "br")} AND NULLIF(NULLIF(br.assign_name, ''), '__none__') IS NOT NULL LIMIT 1),
      (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = ${RL} AND h.row_key = ${RK} LIMIT 1))`);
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
  //   2026-11-30 福井さん：MQL・かけられる・ICP 該当を架けるリスト（st 4）にまとめた。前の段2・3で頼まれたら架けるリストとして読む（stepNo）。
  //   架けるリストで落ちた＝st が 4 より小さい。ICP B 以上（5）で落ちた＝st 4、アポ獲得条件（6）で落ちた＝st 5
  const st = stepNo(f.flow);
  if (st >= 1 && st <= 7) {
    if (f.flowDrop && st >= 2) {
      let fw = st === 7 ? "fr.st >= 6" : st === FLOW_KAKERU ? `fr.st < ${FLOW_KAKERU}` : `fr.st = ${st - 1}`;
      if (f.flowWhy && st <= 6) { p.push(f.flowWhy); fw += ` AND fr.drop = $${p.length}`; }
      w.push(`c.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${RL} AND fr.row_key = ${RK} AND ${fw})`);
      if (st === 7) w.push(`NOT ${ASG}`);
    } else {
      w.push(`c.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${RL} AND fr.row_key = ${RK} AND fr.st >= ${Math.min(st, 6)})`);
      if (st === 7) w.push(ASG);
    }
  }
  //   充足率（2026-11-30 Item 15）：fillU＝その切り口が未確認（自動で調べ中も含む）の会社だけ。fillCall＝かけるリストの会社だけ（充足率の帯と同じ範囲）
  if (f.fillU) { const c = live().find((x) => x.k === f.fillU); if (c) w.push(`${fillStSql(c)} IN ('u','a')`); }
  if (f.fillCall) w.push(callableSql());
  //   リスト管理の行（2026-12-01 福井さん）：そのリストの、列が値に当たる行と同じ会社の MOCHICALL のリードだけ（結びつけは linkImp が mc_import_link に作る）
  if (f.imp && f.imp.l) w.push(impSql(f.imp, p));
  const q = String(f.q || "").trim().slice(0, 60).replace(/[\\%_]/g, (m) => `\\${m}`);
  if (q) { p.push(`%${q}%`); w.push(`concat_ws(' ', c.company, c.person, c.phone) ILIKE $${p.length}`); }
  return w;
}
// 数える範囲：閉じていない MOCHICA のリスト（キャリミキは除く）の、終わっていない・重複でないリード
async function scope() {
  await ensureCutTables();
  return (await P().query(`SELECT id FROM mc_call_lists WHERE biz=$1 AND NOT closed AND COALESCE(product,'mochica') <> 'careermixer'`, [BIZ])).rows.map((r) => r.id);
}
export const BASE = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL"];
// かけるリスト（2026-11-30 Item 15）：保管でないリストの、「かける」に出す条件（MQL）を満たし、流れで架けるリスト（MQL・かけられる・ICP 該当をまとめたもの）まで来た会社。
//   流れの印がまだ無い会社（DOC・CSV など、リスト管理の行が無いもの）は MQL だけで見る
export const callableSql = () => `(${MQL_OK_SQL.replace(/\bmql\b/g, "c.mql")} AND NOT EXISTS (SELECT 1 FROM mc_call_lists sl WHERE sl.id = c.list_id AND sl.stock)
  AND NOT (c.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${RL} AND fr.row_key = ${RK} AND fr.st < ${FLOW_KAKERU})))`;
export const groupRepo = new GroupRepository({ find: (id) => cutGroupOf(id), members: (id) => groupMembers(id), balesKeys: (f) => cutsBalesKeys(f), syncImportLink: (im, o) => syncImportLink(im, o) });   // グループの出し入れの入口
export { scope as cutsScope, where as cutsWhere, cleanFilters as cutsFilters, ensureFlowTable as cutsEnsureFlow };

// DOC の生リード：MOCHICALL のリストごとの件数と、統合リードと同じ会社の数（統合リードの作り直しごとに1回だけ数える）
let _docMemo = { key: "", v: null };
const tel10 = (v) => phoneTail10(v);   // 電話の入口は server/mcmodel_*.jsphone.js（+81 形式も 0 始まりにそろえる）
export async function docTier(madeAt) {   // export は試験（dev/mcbales_rates_test.mjs）から呼ぶため
  //   アポ・架電・担当接続も数える（DOC のカードにも3つの率を出す：2026-12-02 福井さん「すべての段で」）。切り口タブと同じく前回の結果で数える
  const A = apoRate();
  const lists = (await P().query(`SELECT l.id, l.name, l.closed, count(c.id) AS n, max(c.created_at) AS at,
      count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn
    FROM mc_call_leads c ${A.join} JOIN mc_call_lists l ON l.id = c.list_id
    WHERE c.src = 'doc' AND c.dup_of IS NULL AND l.biz = $1 GROUP BY l.id, l.name, l.closed ORDER BY max(c.created_at) DESC NULLS LAST LIMIT 60`, [BIZ])).rows;
  if (!lists.length) return { n: 0, lists: [], inUni: 0 };
  //   率は架けるたびに変わり、件数（下の控えの鍵）は変わらないので、控えに入れず毎回ここで付け直す
  const pick = (l) => ({ id: l.id, name: l.name, closed: !!l.closed, n: +l.n, at: l.at, apo: +l.apo, called: +l.called, conn: +l.conn });
  const key = `${madeAt || ""}|${lists.map((l) => `${l.id}:${l.n}`).join(",")}`;
  if (_docMemo.key === key) return { ..._docMemo.v, lists: lists.map(pick) };
  const uni = (await P().query(`SELECT COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co, COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel
    FROM mochica_bales_uni u JOIN mochica_bales_rows r ON r.list_key = u.list_key AND r.row_key = u.row_key`).catch(() => ({ rows: [] }))).rows;
  const ck = new Set(), tl = new Set(); for (const r of uni) { const k = ckeyOf(r.co); if (k.length >= 2) ck.add(k); const t = tel10(r.tel); if (t) tl.add(t); }
  const docs = (await P().query(`SELECT c.company, c.phone FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.src = 'doc' AND c.dup_of IS NULL AND l.biz = $1`, [BIZ])).rows;
  const inUni = docs.filter((d) => ck.has(ckeyOf(d.company)) || tl.has(tel10(d.phone))).length;
  const v = { n: docs.length, inUni, lists: lists.map(pick) };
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
  const flow = stepNo(x.flow), flowDrop = !!(x.flowDrop && flow >= 2);
  const fillU = live().some((c) => c.k === x.fillU) ? String(x.fillU) : "";
  return { inc: pick(x.inc), exc: pick(x.exc), mode: x.mode === "any" ? "any" : "all", q: String(x.q || "").slice(0, 60), flow, flowDrop, fillU, fillCall: !!x.fillCall,
    flowWhy: flowDrop && flow <= 6 ? String(x.flowWhy || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 80) : "", imp: impOf(x.imp) };
};
// リスト管理の行の条件 imp = { l: リストの鍵, name: 見せる名前, w: [[列, [値]], …（3つまで）] }。列どうしは「どれも」、列の中の値は「どれか」
const impOf = (v) => {
  if (!v || typeof v !== "object") return null;
  const l = String(v.l || "").slice(0, 200); if (!l) return null;
  const w = (Array.isArray(v.w) ? v.w : []).slice(0, 3).map((x) => [String((Array.isArray(x) ? x[0] : "") || "").slice(0, 80), vals(Array.isArray(x) ? x[1] : [])]).filter(([c, a]) => c && a.length);
  return { l, name: String(v.name || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 80), w };
};
// その行の条件（行の表 r に当てる）。今の取り込み（run_at）の行だけを見る
const impRowSql = (im, p) => (im.w || []).map(([col, vs]) => { p.push(col); p.push(vs); return ` AND COALESCE(r.data->>$${p.length - 1}, '') = ANY($${p.length}::text[])`; }).join("");
function impSql(im, p) {
  p.push(im.l); const li = p.length;
  return `c.id IN (SELECT k.lead_id FROM mc_import_link k JOIN mochica_bales_lists bl ON bl.list_key = k.list_key
    JOIN mochica_bales_rows r ON r.list_key = k.list_key AND r.row_key = k.row_key AND r.run_at = bl.run_at WHERE k.list_key = $${li}${impRowSql(im, p)})`;
}

// ---- リスト管理の行を MOCHICALL のリードに結びつける（2026-12-01 福井さん「すでに MOCHICALL にある会社もこのグループに入れたい」） ----
//   取り込みで「すでにある会社」として入らなかった行・統合リードで別のリストの行にまとめられた行も、同じ会社の MOCHICALL のリードとして数えるため。
//   探す順（取り込みの重複の決まりと同じ考え）：その行から入ったリード → 取り込みで「すでにある」と判定したリード（mc_callable_skip）→
//   SF のリード ID → 会社名＋電話・メール・Web・法人番号の鍵（mc_lead_keys。使わないと決めた鍵は使わない）。
//   リードは重複の代表（dup_of の先）に結びつける（数える範囲が代表だけのため）。候補が複数なら、数える範囲の終わっていないリードを先に。
//   アプローチ禁止に当たった行（ng）は結びつけない。結びつけるのは条件に当たる行だけ・30分ためる（あとから MOCHICALL に入った会社を拾い直すため）
const IMP_MAX = 20000;
let _impInit = false;
async function ensureImp() {
  if (_impInit) return; _impInit = true;
  await P().query(`CREATE TABLE IF NOT EXISTS mc_import_link (list_key TEXT, row_key TEXT, lead_id INT, how TEXT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`).catch(() => {});
}
const _impMemo = new Map();
export const impMemoReset = () => _impMemo.clear();
// 読みの前に呼ぶ「結びつけの更新」＝書き込みはここだけ、と名前で分かるように（server/mcmodel_grouprepo.js の GroupRepository が使う）
export const syncImportLink = (im, o) => linkImp(im, o);
const SFID = /^00Q[0-9A-Za-z]{12,15}$/;
export async function linkImp(im, { fresh = false } = {}) {   // mc_import_link に書く（読む前の結びつけ）。呼ぶ側は syncImportLink という名前で呼ぶ
  if (!im || !im.l) return null;
  const mk = JSON.stringify([im.l, im.w || []]); const t = _impMemo.get(mk);
  if (!fresh && t && Date.now() - t < 30 * 60e3) return null;
  await ensureImp();
  const p = [im.l];
  const rows = (await P().query(`SELECT r.row_key, r.data, r.sf->'lead'->>'id' AS sid FROM mochica_bales_rows r JOIN mochica_bales_lists bl ON bl.list_key = r.list_key AND bl.run_at = r.run_at
    WHERE r.list_key = $1 AND r.ng IS NOT TRUE${impRowSql(im, p)} LIMIT ${IMP_MAX + 1}`, p)).rows;
  if (rows.length > IMP_MAX) throw Object.assign(new Error(`条件に当たる行が ${IMP_MAX.toLocaleString()}件を超えています。列の条件を足して絞ってください`), { code: 400 });
  const ids = await scope(); const st = { rows: rows.length, own: 0, skip: 0, sf: 0, key: 0, none: 0 };
  const got = new Map();   // row_key → [代表のリード, 見つけ方]
  //   リードの id → 代表の id（候補が複数のときは、数える範囲の終わっていないものを先に）
  const canon = async (cands) => {
    const all = [...new Set(cands.map((x) => x[1]))]; if (!all.length) return new Map();
    const m = new Map((await P().query(`SELECT c.id, k.id AS cid, (k.list_id = ANY($2::int[]) AND NOT k.done) AS live FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) WHERE c.id = ANY($1::int[])`,
      [all, ids])).rows.map((r) => [r.id, r]));
    const out = new Map();
    for (const [rk, id] of cands) { const r = m.get(id); if (!r) continue; const o = out.get(rk); if (!o || (!o.live && r.live)) out.set(rk, r); }
    return out;
  };
  const put = (m, how) => { for (const [rk, r] of m) if (!got.has(rk)) { got.set(rk, [r.cid, how]); st[how]++; } };
  for (let i = 0; i < rows.length; i += 2000) {
    const ch = rows.slice(i, i + 2000), rks = ch.map((r) => r.row_key);
    const own = (await P().query(`SELECT ${rowKeyOfLead("mc_call_leads")} AS rk, id FROM mc_call_leads WHERE src = 'bales' AND src_key = ANY($1::text[])`, [rks.map((k) => `${im.l}|${k}`)])).rows;
    put(await canon(own.map((r) => [r.rk, r.id])), "own");
    const sk = (await P().query(`SELECT row_key, lead_id FROM mc_callable_skip WHERE list_key = $1 AND why = 'dup' AND lead_id IS NOT NULL AND row_key = ANY($2::text[])`, [im.l, rks]).catch(() => ({ rows: [] }))).rows;
    put(await canon(sk.filter((r) => !got.has(r.row_key)).map((r) => [r.row_key, r.lead_id])), "skip");
    const sid = new Map(); for (const r of ch) { if (got.has(r.row_key)) continue; const d = r.data || {}; const v = String(r.sid || d.sfLeadId || d["システム管理情報：Salesforce：リードID"] || "").trim(); if (SFID.test(v)) sid.set(r.row_key, v); }
    if (sid.size) {
      const by = new Map(); for (const x of (await P().query(`SELECT sf_lead_id, id FROM mc_call_leads WHERE sf_lead_id = ANY($1::text[])`, [[...new Set(sid.values())]])).rows) (by.get(x.sf_lead_id) || by.set(x.sf_lead_id, []).get(x.sf_lead_id)).push(x.id);
      put(await canon([...sid].flatMap(([rk, v]) => (by.get(v) || []).map((id) => [rk, id]))), "sf");
    }
    //   会社名＋電話などの鍵（取り込みで重複を見つけるのと同じ鍵）
    const kk = []; for (const r of ch) { if (got.has(r.row_key)) continue; const b = fromBales(r.data || {}); for (const x of leadKeys({ company: b.company, phone: b.phone, data: r.data || {} })) kk.push([r.row_key, x.kind, x.k]); }
    if (kk.length) {
      const hit = (await P().query(`SELECT x.kind, x.k, x.lead_id FROM mc_lead_keys x JOIN unnest($1::text[], $2::text[]) AS u(kind, k) ON u.kind = x.kind AND u.k = x.k`,
        [[...kk.map((x) => x[1]), ...kk.map((x) => `ign:${x[1]}`)], [...kk.map((x) => x[2]), ...kk.map((x) => x[2])]])).rows;
      const ign = new Set(hit.filter((h) => h.kind.startsWith("ign:")).map((h) => `${h.kind.slice(4)}\u0000${h.k}`));
      const lid = new Map(); for (const h of hit) if (!h.kind.startsWith("ign:") && !ign.has(`${h.kind}\u0000${h.k}`)) lid.set(`${h.kind}\u0000${h.k}`, h.lead_id);
      put(await canon(kk.map(([rk, kind, k]) => [rk, lid.get(`${kind}\u0000${k}`)]).filter((x) => x[1])), "key");
    }
    await new Promise((r) => setImmediate(r));   // 何千行でも、ほかの人の返事を止めない
  }
  st.none = rows.length - got.size;
  //   結びつけの入れ替え（条件に当たる行の分だけ。ほかの行の結びつけは残す）。手入力ではなく、数え直すたびに作る印
  const c = await P().connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM mc_import_link WHERE list_key = $1 AND row_key = ANY($2::text[])`, [im.l, rows.map((r) => r.row_key)]);
    const g = [...got];
    if (g.length) await c.query(`INSERT INTO mc_import_link (list_key, row_key, lead_id, how) SELECT $1, * FROM unnest($2::text[], $3::int[], $4::text[]) ON CONFLICT (list_key, row_key) DO UPDATE SET lead_id = EXCLUDED.lead_id, how = EXCLUDED.how, at = now()`,
      [im.l, g.map((x) => x[0]), g.map((x) => x[1][0]), g.map((x) => x[1][1])]);
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
  _impMemo.set(mk, Date.now());
  console.log(`[mccuts] リスト管理の行を MOCHICALL のリードに結びつけました：${im.l} ${st.rows}行（その行 ${st.own}・すでにある ${st.skip}・SF ${st.sf}・鍵 ${st.key}・見つからない ${st.none}）`);
  return st;
}
//   段で絞る式が読む表（まだ流れを一度も数えていなくても、切り口の画面が壊れないように）
//   切り口の式が読む表（会社の番号・従業員数と採用人数の調べ・新卒媒体の読み取りの記録）も、無ければ作る（起動の直後や試験の DB で、表が無くて数えられないことが無いように）
//   新しい表は1回だけ作る（scope() の頭で待つので、切り口・充足率・かけ先分析のどれから数え始めても表がそろっている）
let _cutTabs = null;
const ensureCutTables = () => _cutTabs || (_cutTabs = Promise.all([import("./mccompany.js").then((m) => m.ensureCompanyTables()), import("./mcsize.js").then((m) => m.ensureSize()),
  import("./mcmedia.js").then((m) => m.ensureMedia())].map((x) => x.catch(() => {}))).then(() => sibCheck()).catch(() => { _cutTabs = null; }));
//   同じ会社のほかの行を読めるかは毎回確かめ直す（軽い。夜の窓でリードの row_id ができたら、そこから読み始める）
const ensureFlowTable = () => Promise.all([ensureMcFlowRows().catch(() => {}), ensureCutTables()]).then(() => sibCheck().catch(() => {}));
// 切り口の条件に合う会社を、リスト管理の行（[list_key, row_key]）で返す（割り振りの「いまの絞り込みを配る」で使う：server/mcflow.js）。
//   MOCHICALL に CSV で直接入れたリードなど、リスト管理の行が無いものは配れないので含めない
// 条件に当たる MOCHICALL のリード（会社名・SF のリード ID・会社名の鍵）。読むだけ。
//   グループの会社が架けるリストのどの条件で落ちたかを調べるとき（server/mcflow.js flowWhyOf）に、流れの統合リードへ結びつけるために使う
export async function cutsLeads(filters) {
  const f = cleanFilters(filters), ids = await scope();
  await ensureXd().catch(() => {}); if (f.flow || f.fillCall) await ensureFlowTable(); await syncImportLink(f.imp);
  const p = [ids]; const w = [...BASE, ...where(f, p)];
  return (await P().query(`SELECT c.id, c.company, c.sf_lead_id AS lid, c.seg->>'ckey' AS ck FROM mc_call_leads c WHERE ${w.join(" AND ")} LIMIT 20000`, p)).rows;
}
export async function cutsBalesKeys(filters) {
  const f = cleanFilters(filters), ids = await scope(); await ensureFlowTable(); await syncImportLink(f.imp);
  const p = [ids]; const w = [...BASE, "c.src = 'bales'", ...where(f, p)];
  return (await P().query(`SELECT DISTINCT ${listKeyOfLead("c")} AS l, ${rowKeyOfLead("c")} AS k FROM mc_call_leads c WHERE ${w.join(" AND ")} LIMIT 20000`, p)).rows.map((r) => [r.l, r.k]);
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
      await syncImportLink(f.imp);   // リスト管理の行のグループは、先に MOCHICALL のリードへ結びつける（30分ためる）
      const p = [ids]; const w = [...BASE, ...where(f, p)];
      //   conn＝担当者と話せた（グループのカードにも接続率・接続からのアポ率を出す：2026-12-02 福井さん「すべての段で」）
      const t = (await qs(`SELECT count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn FROM mc_call_leads c ${A.join} WHERE ${w.join(" AND ")}`, p)).rows[0];
      //   配れるのはリスト管理の行がある会社（BALES・SF・CSV から入ったもの）だけ。その中の担当あり／なしと、だれに何件
      const who = (await qs(`SELECT ${WHO} AS who, count(*) AS n FROM mc_call_leads c WHERE ${[...w, "c.src = 'bales'"].join(" AND ")} GROUP BY 1 ORDER BY 2 DESC`, p)).rows;
      const free = +((who.find((x) => x.who == null) || {}).n || 0), bales = who.reduce((a, x) => a + +x.n, 0);
      out.push({ ...base, n: +t.n, apo: +t.apo, called: +t.called, conn: +t.conn, bales, free, owners: who.filter((x) => x.who != null).slice(0, 12).map((x) => ({ who: x.who, n: +x.n })) });
    } catch (e) { console.error(`[mccuts] グループ ${g.id} を数えられませんでした`, e.message); out.push({ ...base, err: "数えられませんでした" }); }
  }
  _grpMemo = { at: Date.now(), v: out };
  return out;
}
// 1つのグループを、担当ごとに分けた件数とアポ率（2026-12-01 福井さん「ナーチャリングのメンバーごとに見るの画面を、グループにも」）。
//   グループのカードの「担当あり／なし・だれに何件」と同じ式（WHO）で数える。表に出せるのはリスト管理の行がある会社だけなので、その分（bales）とグループ全体（n）を分けて返す
export async function groupMembers(id) {
  const g = await cutGroupOf(id); if (!g) return null;
  await ensureXd().catch(() => {}); if (g.filters.flow || g.filters.fillCall) await ensureFlowTable();
  await syncImportLink(g.filters.imp);
  const ids = await scope(); const A = apoRate();
  const p = [ids]; const w = [...BASE, ...where(g.filters, p)];
  const t = (await qs(`SELECT count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called FROM mc_call_leads c ${A.join} WHERE ${w.join(" AND ")}`, p)).rows[0];
  const who = (await qs(`SELECT ${WHO} AS who, count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn
    FROM mc_call_leads c ${A.join} WHERE ${[...w, "c.src = 'bales'"].join(" AND ")} GROUP BY 1 ORDER BY 2 DESC LIMIT 300`, p)).rows.map((x) => ({ v: x.who, n: +x.n, apo: +x.apo, called: +x.called, conn: +x.conn }));
  const blank = who.find((x) => x.v == null) || { n: 0, apo: 0, called: 0, conn: 0 };
  const sum = (k) => who.reduce((a, x) => a + x[k], 0);
  return { id: g.id, name: g.name, n: +t.n, apo: +t.apo, called: +t.called, bales: { n: sum("n"), apo: sum("apo"), called: sum("called"), conn: sum("conn") },
    items: who.filter((x) => x.v != null), blank: { v: "", n: blank.n, apo: blank.apo, called: blank.called, conn: blank.conn } };
}

const APO_CONTRIBUTION_PATH = "/api/mccall/cuts/apo-prediction-contributions";
const isReportDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const isShare = (value) => Number.isFinite(value) && value >= 0 && value <= 1;

function apoContributionReport(input) {
  const { cutSnapshotDate, windows } = input || {};
  if (!isReportDate(cutSnapshotDate) || !Array.isArray(windows) || windows.length < 1 || windows.length > 12) return null;
  const defs = live();
  const clean = [];
  for (const item of windows) {
    const { from, until, leads, appointments, auc, cuts: values } = item || {};
    if (!isReportDate(from) || !isReportDate(until) || from >= until ||
        !Number.isSafeInteger(leads) || leads < 1 || !Number.isSafeInteger(appointments) || appointments < 0 ||
        appointments > leads || !isShare(auc) || !values || typeof values !== "object" ||
        Object.keys(values).length !== defs.length) return null;
    const cuts = [];
    for (const { k, no, label } of defs) {
      if (!Object.hasOwn(values, k)) return null;
      const value = values[k];
      const { share, logLossGainPer1000, ci95 } = value || {};
      if (value !== null && (!isShare(share) || !Number.isFinite(logLossGainPer1000) ||
          !Array.isArray(ci95) || ci95.length !== 2 || !ci95.every(Number.isFinite) || ci95[0] > ci95[1])) return null;
      cuts.push({ key: k, number: no, label, share: share ?? null,
        logLossGainPer1000: logLossGainPer1000 ?? null, ci95: ci95 ?? null });
    }
    const sum = cuts.reduce((total, cut) => total + (cut.share ?? 0), 0);
    if (sum !== 0 && Math.abs(sum - 1) > 0.000001) return null;
    clean.push({ from, until, leads, appointments, auc, cuts });
  }
  return { version: 1, cutSnapshotDate, source: "BALES dated snapshots",
    method: "L2 logistic regression with out-of-time evaluation and company separation. Share is positive leave-one-cut-out log-loss gain normalized to sum to 1. Null means not estimated. Until is exclusive.",
    windows: clean };
}

// 配る前の ICP の見立て（2026-12-09 福井さん「割り振りに ICP 条件（採用目標6名以上・従業員100名以上）を入れる」）：
//   配る候補の会社ごとに ok（両方満たす）・ng（どちらかがはっきり外れる）・unk（外れはしないが分からない値がある）を返す。
//   分からない会社（unk）は外さない（福井さん決定。調べが終わって値が入れば、ここは値を読むだけなのでそのまま効く）。
//   読み方は配った会社の確かめ（auditRun）と同じ：採用人数は切り口「採用人数」と同じ式・聞いた数があればその数、従業員数は BALES・CSV の列→企業調査。
//   重いので1回 120秒で切り、読めなかったときは何も外さない（空の Map）
//   新卒採用（2026-12-09 福井さん「配る企業で新卒採用は必須に」）：採用区分は切り口「採用ニーズ（採用区分）」と同じ式で読む
//   （企業調査・マイナビ掲載・新卒媒体の掲載・架電で聞いた採用対象・人が選んだ値）。新卒があれば ok、採用区分が分かっていて新卒が無い
//   （中途・パートだけ・高卒だけ・採用していない）なら ng。高卒だけの会社は新卒に含めない（福井さん決定）。分からない会社は外さない（福井さん決定）
export const newgradOk = (segs) => {
  const a = (Array.isArray(segs) ? segs : []).filter((x) => x && x !== "不明");
  return !a.length ? "unk" : a.includes("新卒") ? "ok" : "ng";
};
//   needNew：新卒採用を条件にするか（2026-12-09 配る条件を管理者が直せるようにした。既定はいままでどおり見る）。minH・minE が 0 ならその条件は見ない
export async function icpVerdict(pairs, minH = 6, minE = 100, needNew = true) {
  const out = new Map(); if (!pairs || !pairs.length) return out;
  const hc = live().find((c) => c.k === "hires"); if (!hc) return out;
  const sg = live().find((c) => c.k === "segments");
  const HLO = { "1〜2名": 1, "3〜5名": 3, "6〜10名": 6, "11〜20名": 11, "21名以上": 21 };
  const hiresOk = (r) => { if (r.hires_n > 0) return r.hires_n >= minH ? "ok" : "ng"; if (r.hires === "採用予定なし") return "ng"; const lo = HLO[r.hires]; return lo == null ? "unk" : lo >= minH ? "ok" : "ng"; };
  const empOk = (r) => {
    const t = String(r.emp_b || r.emp_r || "").normalize("NFKC").replace(/[〜~]/g, "～").replace(/[,，]/g, "");
    if (!t || /不明|^-+$/.test(t)) return "unk";
    const lo = t.match(/^(\d+)/); if (lo) return Number(lo[1]) >= minE ? "ok" : "ng";
    const up = t.match(/～\s*(\d+)\s*人?未満/); if (up) return Number(up[1]) <= minE ? "ng" : "unk";
    return "unk";
  };
  const cx = await P().connect();
  try {
    await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '120s'");
    for (let i = 0; i < pairs.length; i += 4000) {
      const ch = pairs.slice(i, i + 4000);
      const rows = (await cx.query(`SELECT u.a AS l, u.b AS k, COALESCE(NULLIF(br.data->>'numberOfEmployees', ''), NULLIF(br.data->>'従業員数', '')) AS emp_b, c.research->>'employees' AS emp_r, (${hc.sql}) AS hires, ${sg ? `(${sg.sql})` : "NULL::text[]"} AS segs,
          NULLIF(left(regexp_replace(COALESCE(c.hearing->>'target',''), '[^0-9]', '', 'g'), 6), '')::int AS hires_n
        FROM unnest($1::text[], $2::text[]) AS u(a, b)
        JOIN mochica_bales_lists l ON l.list_key = u.a
        JOIN mochica_bales_rows br ON br.list_key = u.a AND br.row_key = u.b AND br.run_at = l.run_at
        LEFT JOIN mc_call_leads c0 ON ${leadOfKeys("c0", "u.a", "u.b")}
        LEFT JOIN mc_call_leads c ON c.id = COALESCE(c0.dup_of, c0.id)`, [ch.map((x) => x[0]), ch.map((x) => x[1])])).rows;
      for (const r of rows) { const h = minH > 0 ? hiresOk(r) : "ok", e = minE > 0 ? empOk(r) : "ok", g = needNew ? newgradOk(r.segs) : "ok"; out.set(`${r.l}\t${r.k}`, h === "ng" || e === "ng" || g === "ng" ? "ng" : h === "ok" && e === "ok" && g === "ok" ? "ok" : "unk"); }
    }
    await cx.query("COMMIT");
  } catch (e) { await cx.query("ROLLBACK").catch(() => {}); console.warn("[mccuts] ICP の見立てを読めませんでした（何も外さずに配ります）", e.message); return new Map(); }
  finally { cx.release(); }
  return out;
}

export function registerMcCuts(app, { adminOnly, guard, isAdmin }) {
  //   起動したら、同じ会社のほかの行を読めるかを1回確かめる（DB の用意を待って少しあとに。切り口の式はそのあと作り直される）
  setTimeout(() => { if (P()) sibCheck().catch(() => {}); }, 20e3);
  app.get(APO_CONTRIBUTION_PATH, adminOnly(async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (!P()) return res.status(503).json({ error: "アポ予測寄与率のDBに接続できません" });
    const { rows } = await P().query("SELECT data->'mcApoPredictionContributions' AS report FROM settings WHERE id = 1");
    if (!rows[0]?.report) return res.status(404).json({ error: "アポ予測寄与率はまだ登録されていません" });
    res.json(rows[0].report);
  }));
  app.put(APO_CONTRIBUTION_PATH, adminOnly(async (req, res) => {
    const report = apoContributionReport(req.body);
    if (!report) return res.status(400).json({ error: "アポ予測寄与率の形式が正しくありません" });
    const { persisted } = await saveSettings({ mcApoPredictionContributions: report });
    if (!persisted) return res.status(503).json({ error: "アポ予測寄与率をDBに保存できませんでした" });
    res.json({ ok: true });
  }));
  // 18の切り口の件数・アポ率と、条件に合うリードの先頭50件
  app.post("/api/mccall/cuts", guard(async (req, res) => {
    const f = cleanFilters((req.body || {}).filters);
    await ensureXd().catch(() => {});
    const ids = await scope(); if (f.flow || f.fillCall) await ensureFlowTable();
    await syncImportLink(f.imp);
    // 属性（seg）をまだ計算していないリードがあれば、4秒までで埋める（残りは次に開いたとき）
    const filled = await refreshSeg(ids, { budgetMs: 4000 }).catch(() => 0);
    const A = apoRate();
    const out = await Promise.all(cuts().map(async (c) => {
      const head = { k: c.k, no: c.no, label: c.label, st: c.st, st2: c.st2 || "", src: c.src };
      if (c.st === "none" || !c.sql) return { ...head, items: [] };
      // 「どれかを満たす」のときは、ほかの軸を足すほど増える向きなので、除く・キーワードだけをかけて数える
      const p = [ids]; const w = [...BASE, ...where(f.mode === "any" ? { exc: f.exc, q: f.q } : f, p, c.k)];
      const vx = c.multi ? "v" : c.sql;
      const from = c.multi ? `mc_call_leads c ${A.join}, LATERAL unnest(COALESCE(NULLIF(${c.sql}, '{}'), ARRAY[${lit(c.none || "不明")}])) AS v` : `mc_call_leads c ${A.join}`;
      let items = (await qs(`SELECT ${vx} AS v, count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn
        FROM ${from} WHERE ${w.join(" AND ")} GROUP BY 1 ORDER BY 2 DESC LIMIT 120`, p)).rows.map((r) => ({ v: r.v, n: +r.n, apo: +r.apo, called: +r.called, conn: +r.conn }));
      if (c.order) items.sort((a, b) => (c.order.indexOf(a.v) + 1 || 99) - (c.order.indexOf(b.v) + 1 || 99));
      //   値が分かる件数の割合で、本番で数えられる（半分以上）／一部だけ／まだ無い を決める（取り込みが進むと表示が変わる）
      if (c.st === "auto") { const all = items.reduce((a, x) => a + x.n, 0), known = items.filter((x) => x.v != null && !(c.unk || []).includes(x.v)).reduce((a, x) => a + x.n, 0);
        head.st = !known ? "none" : known * 2 >= all ? "ok" : "part"; head.st2 = !known ? "まだ無い" : ""; head.cov = { known, all }; }
      // 多い軸は上位だけ出し、残りは「そのほか」にまとめる（選んでいる値は残す）
      if (c.top && items.length > c.top) { const keep = new Set([...vals((f.inc || {})[c.k]), ...vals((f.exc || {})[c.k])]);
        const head2 = items.filter((x, i) => i < c.top || keep.has(x.v)); const rest = items.filter((x) => !head2.includes(x));
        items = [...head2, { v: "", label: `そのほか ${rest.length}種類`, n: rest.reduce((a, x) => a + x.n, 0), apo: rest.reduce((a, x) => a + x.apo, 0), called: rest.reduce((a, x) => a + x.called, 0), conn: rest.reduce((a, x) => a + x.conn, 0), rest: true }]; }
      return { ...head, multi: c.multi, items };
    }));
    const p = [ids]; const w = [...BASE, ...where(f, p)];
    const t = (await qs(`SELECT count(*) AS n, count(*) FILTER (WHERE ${A.apo}) AS apo, count(*) FILTER (WHERE ${A.called}) AS called, count(*) FILTER (WHERE ${A.conn}) AS conn FROM mc_call_leads c ${A.join} WHERE ${w.join(" AND ")}`, p)).rows[0];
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
    res.json({ ok: true, filled, total: +t.n, apo: +t.apo, called: +t.called, conn: +t.conn, all: +all.n, cuts: out, rows, rowsErr, limit: lim, filters: f, admin: !!isAdmin(req) });
  }));
  // リスト管理の5段（生リード・統合リード・温度・ステージ）の件数（2026-11-27 福井さん）。リスト管理のほかの読み取りと同じく、ログインしていれば読める
  //   DOC から MOCHICALL に入れたリード（2026-11-29 福井さん「DOC の取り込みを生リードの段に」）も、生リードの段に1リスト1枚で出す。
  //   DOC は BALES の表（mochica_bales_rows）を通らず MOCHICALL のリードに直接入るので、統合リードの合計（温度・ステージとそろえる数）には足さず、
  //   統合リードの会社（会社名の鍵・電話の末尾10けた）と同じものの数を添える
  //   全部の取り込みを数え直すので重い（統合リードの作り直し・MQL の数え直し）。答えは控えから返す（server/mcbalescache.js：2026-11-30 福井さん）
  app.get("/api/mochica/bales/tiers", guard(async (req, res) => {
    res.json(await balesMemo("tiers", async () => {
      const t = await mcBalesTiers();
      let doc = null; try { doc = await docTier(t && t.made_at); } catch (e) { console.error("[mccuts] DOC の生リードを数えられませんでした", e.message); }
      return { ok: true, ...t, doc };
    }));
  }));
  // 架けるリスト・温度を所有者ごとに分けた件数（段で見るの「メンバーごとに見る」：2026-12-01 福井さん）。col＝所有者の列。
  //   hot＝温度（空なら架けるリスト全体）。call=0 は流れをまだ数えていないとき（統合リードで数える。カードの数と同じ集まり）
  app.get("/api/mochica/bales/tiers/members", guard(async (req, res) => {
    const col = String(req.query.col || "").slice(0, 80); if (!col) return res.status(400).json({ error: "所有者の列が分かりません。ページを読み直してください" });
    const hot = ["hot", "warm", "cold"].includes(String(req.query.hot)) ? String(req.query.hot) : "", call = req.query.call !== "0";
    res.json({ ok: true, ...(await balesMemo(`tiermem|${col}|${hot}|${call ? 1 : 0}`, () => mcBalesTierMembers(col, { hot, call }))) });
  }));
  // 1つのグループを担当ごとに分けた件数（段で見るの「メンバーごとに見る」：2026-12-01 福井さん）。割り振ると控えが捨てられ、次は数え直す
  app.get("/api/mccall/cuts/groups/:id/members", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); if (!(id > 0)) return res.status(400).json({ error: "グループの番号が正しくありません" });
    const out = await balesMemo(`grpmem|${id}`, () => groupMembers(id));
    if (!out) return res.status(404).json({ error: "グループが見つかりません（消された可能性があります）。リスト管理に戻って読み直してください" });
    res.json({ ok: true, ...out });
  }));
  // 集計用の細い写し（mochica_bales_facts）の様子を見る・作り直す（管理者だけ）（2026-12-01 福井さん「リスト管理の表示を根本から軽く」）。
  //   GET：使っているか（on）・行の数・作った時刻・信用できない印（bad）。POST：元の表から作り直す（作り直す間は元の表で数えるので、数は変わらず遅くなるだけ）
  app.get("/api/mochica/bales/facts", adminOnly(async (req, res) => { res.json({ ok: true, ...(await mcBalesFactsState()) }); }));
  app.post("/api/mochica/bales/facts", adminOnly(async (req, res) => {
    console.log(`[mcBales] 集計用の写しの作り直しを頼まれました by ${req.user}`);
    const ok = await mcBalesFactsRebuild("管理者が作り直し");
    res.json({ ok: true, rebuilt: ok, ...(await mcBalesFactsState()) });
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
    if (!Object.keys(f.inc).length && !Object.keys(f.exc).length && !f.q && !f.flow && !f.imp) return res.status(400).json({ error: "条件がありません。切り口の項目を押して条件を足してから保存してください" });
    //   リスト管理の行の条件は、そのリストがあるか確かめ、保存する前に結びつけておく（グループの件数がすぐ出るように）
    if (f.imp) {
      const l = (await P().query(`SELECT name FROM mochica_bales_lists WHERE list_key = $1`, [f.imp.l])).rows[0];
      if (!l) return res.status(400).json({ error: "リスト管理のリストが見つかりません。画面を読み直してください" });
      if (!f.imp.name) f.imp.name = String(l.name || "").slice(0, 80);
      await syncImportLink(f.imp, { fresh: true });
    }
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
    if (req.query.fresh === "1") { cutGroupsReset(); impMemoReset(); }   // 数え直しのときは、リスト管理の行の結びつけも作り直す
    res.json({ ok: true, items: await groupStats(), admin: !!isAdmin(req) });
  }));
  // 配った会社のうち「採用人数6人以上・従業員数100人以上」に当てはまらないものを、人ごとに数える（2026-12-01 福井さん
  //   「採用人数6人以上、従業員数100人以上に該当しないリストがどのくらいメンバーに配られているか」）。
  //   流れの集計（/api/mccall/flow）は全件を読むので本番で5分を超えて返らなかった。ここは配った行（担当・引き継ぎのある行）だけを1回読む。
  //   採用人数は切り口の「採用人数」と同じ式（割り振りの絞り込みと数をそろえる）、従業員数は流れの ICP と同じ読み方（mcicp.js empBand）。
  //   読むだけ。何も書き換えない。
  //   初めの形（その場で数えて返す）は本番で5分を超えて切れた（配った行が多い・DB が混んでいる）。
  //   なので裏で1回だけ数えて30分覚えておき、呼んだ人には「数えています」をすぐ返す（同時に何回呼ばれても数えるのは1回）
  const _audit = new Map();   // "6|100" → { at, v, err, run }
  async function auditRun(minH, minE) {
    const hc = live().find((c) => c.k === "hires");
    await ensureFlowTable();
    const OWN = `WITH own AS (
        SELECT br.list_key, br.row_key, COALESCE(NULLIF(NULLIF(br.assign_name, ''), '__none__'), h.member) AS who,
          COALESCE(NULLIF(br.data->>'numberOfEmployees', ''), NULLIF(br.data->>'従業員数', '')) AS emp_b,
          COALESCE(NULLIF(br.data->>'companyName', ''), br.data->>'会社名') AS cn
        FROM mochica_bales_rows br JOIN mochica_bales_lists l ON l.list_key = br.list_key AND l.run_at = br.run_at AND l.status IS DISTINCT FROM 'running'
        LEFT JOIN mochica_bales_handoff h ON h.list_key = br.list_key AND h.row_key = br.row_key
        WHERE br.dup_of IS NULL AND (NULLIF(NULLIF(br.assign_name, ''), '__none__') IS NOT NULL OR h.member IS NOT NULL))`;
    //   重い式（採用人数）は、いまかける対象（MOCHICALL で終わっていない・流れの段3まで来た）に絞ってから計算する。
    //   DB を長く握らないよう、この1本だけ上限10分（ほかの集計と同じく、同時に流すのは全体で3本まで）
    await qsSlot();
    const cx = await P().connect();
    let all, rows;
    try {
      await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '600s'");
      all = (await cx.query(`${OWN} SELECT who, count(*) AS n FROM own GROUP BY who`)).rows;
      rows = (await cx.query(`${OWN}
        SELECT o.who, o.cn, o.emp_b, c.research->>'employees' AS emp_r, (${hc.sql}) AS hires,
          NULLIF(left(regexp_replace(COALESCE(c.hearing->>'target',''), '[^0-9]', '', 'g'), 6), '')::int AS hires_n
        FROM own o
        JOIN mc_flow_rows fr ON fr.list_key = o.list_key AND fr.row_key = o.row_key AND fr.st >= 3
        JOIN mc_call_leads c0 ON ${leadOfKeys("c0", "o.list_key", "o.row_key")}
        JOIN mc_call_leads c ON c.id = COALESCE(c0.dup_of, c0.id) AND NOT COALESCE(c.done, false)`)).rows;
      await cx.query("COMMIT");
    } catch (e) { await cx.query("ROLLBACK").catch(() => {}); throw e; } finally { cx.release(); qsDone(); }
    //   採用人数の帯 → 6人以上か（帯の下の数で見る。「3〜5名」は6未満、「6〜10名」から上は6以上）。聞いた数があればその数で見る
    const HLO = { "1〜2名": 1, "3〜5名": 3, "6〜10名": 6, "11〜20名": 11, "21名以上": 21 };
    const hiresOk = (r) => { if (r.hires_n > 0) return r.hires_n >= minH ? "ok" : "ng"; if (r.hires === "採用予定なし") return "ng"; const lo = HLO[r.hires]; return lo == null ? "unk" : lo >= minH ? "ok" : "ng"; };
    //   従業員数：BALES・CSV の列 → 企業調査。「50～100人未満」のような帯は下の数で見る（empBand と同じ）。上の数が min 以下の帯は外れ
    //   数の読み方は empParse（「2020年設立・従業員50名」の 2020 を使わない）
    const empOk = (r) => {
      const { n, up } = empParse(r.emp_b || r.emp_r || "");
      if (n != null) return n >= minE ? "ok" : "ng";
      if (up != null) return up <= minE ? "ng" : "unk";
      return "unk";
    };
    const per = new Map();
    const pOf = (w) => { const who = String(w || "").trim() || "（不明）"; let p = per.get(who); if (!p) per.set(who, (p = { who, n: 0, open: 0, ok: 0, hiresNg: 0, hiresUnk: 0, empNg: 0, empUnk: 0, ng: 0, unk: 0, samples: [] })); return p; };
    for (const a of all) pOf(a.who).n += Number(a.n) || 0;   // n＝配った行すべて（終わった会社も含む）
    //   rows はいまかける対象（MOCHICALL で終わっていない・流れの段3「かけられる」まで来た）だけ。終わった会社は配っていても電話しない
    for (const r of rows) {
      const p = pOf(r.who);
      p.open++;
      const h = hiresOk(r), e = empOk(r);
      if (h === "ng") p.hiresNg++; if (h === "unk") p.hiresUnk++; if (e === "ng") p.empNg++; if (e === "unk") p.empUnk++;
      if (h === "ok" && e === "ok") p.ok++; else if (h === "ng" || e === "ng") p.ng++; else p.unk++;
      if ((h === "ng" || e === "ng") && p.samples.length < 10) p.samples.push({ company: r.cn, hires: r.hires_n || r.hires || "分からない", emp: r.emp_b || r.emp_r || "分からない" });
    }
    const items = [...per.values()].sort((a, b) => b.open - a.open);
    const sum = items.reduce((t, p) => { for (const k of ["n", "open", "ok", "ng", "unk", "hiresNg", "hiresUnk", "empNg", "empUnk"]) t[k] += p[k]; return t; }, { n: 0, open: 0, ok: 0, ng: 0, unk: 0, hiresNg: 0, hiresUnk: 0, empNg: 0, empUnk: 0 });
    return { ok: true, rule: { hiresMin: minH, empMin: minE }, sum, items,
      note: "n＝配った会社すべて、open＝そのうち終わっていない・かけられる（段3）の会社。ok＝両方満たす、ng＝どちらかがはっきり外れる、unk＝外れはしないが分からない値がある" };
  }
  // 調査表（CSV）の「公式 LINE あり」を切り口に入れる（管理者）。apply:true のときだけ書く。dev/mc_line_csv.mjs が作る { rows } をそのまま渡す
  app.post("/api/mccall/cuts/line-import", adminOnly(async (req, res) => {
    const b = req.body || {};
    const r = await importLineCsv(b.rows, { apply: b.apply === true });
    console.log(`[mccuts] 公式LINEの調査表：${r.apply ? "書き込み" : "確かめだけ"}（表${r.rows}社・一致${r.matched}社・書いた${r.written}社）by ${req.user}`);
    res.json(r);
  }));
  app.get("/api/mccall/cuts/alloc-audit", adminOnly(async (req, res) => {
    const minH = Math.max(1, parseInt(req.query.hires, 10) || 6), minE = Math.max(1, parseInt(req.query.emp, 10) || 100);
    const key = `${minH}|${minE}`, m = _audit.get(key) || {};
    const fresh = m.v && Date.now() - m.at < 30 * 60e3 && req.query.fresh !== "1";
    if (!fresh && !m.run) {
      const t0 = Date.now();
      m.run = auditRun(minH, minE)
        .then((v) => { m.v = v; m.at = Date.now(); m.err = ""; console.log(`[mccuts] 配った会社の条件の確かめを数えました（${Date.now() - t0}ms）`); })
        .catch((e) => { m.err = e.message; console.error("[mccuts] 配った会社の条件の確かめを数えられませんでした", e.message); })
        .finally(() => { m.run = null; });
      m.since = t0; _audit.set(key, m);
    }
    if (m.v) return res.json({ ...m.v, at: new Date(m.at).toISOString(), running: !!m.run });
    res.status(202).json({ ok: false, running: !!m.run, since: m.since ? new Date(m.since).toISOString() : null, error: m.err || "",
      message: m.run ? "数えています。1〜2分たってからもう一度開いてください" : "数えられませんでした。もう一度開くとやり直します" });
  }));
}
