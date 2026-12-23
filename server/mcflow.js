// リードの流れ7段と、絞った集合の割り振り（2026-11-29 福井さん「流れの段4〜6と割り振りを本番に作り込む」）
//
// 流れ：全件統合 → 架けるリスト → ICP スコア B 以上 → アポ獲得条件 → 割り振り済み（2026-11-30 福井さん：MQL・かけられる・ICP 該当を架けるリストにまとめた）
//   数える単位はリスト管理の行（mochica_bales_rows）。件数は統合リード（会社名・電話の末尾10けたで1件にまとめた代表の行）で出す。
//   今日の分・手持ち・「かける」に入る行と同じ単位にしないと、流れの件数と配れる件数が合わないため。
//   架けるリストは、前の MQL 8つ・かけられる6つ・ICP 該当4つの外す条件から管理者が選んだもの（cfg.mql・cfg.call・cfg.out。アプローチ禁止は外せない）。判定は server/mcicp.js。
//   行ごとの段は mc_flow_rows に入れる（今日の100件の枠を決める db.js mcTodayHold と、切り口タブの「段で絞る」が読む）。
// 数え直すとき：流れの画面を開いたとき（10分ためる）・条件を保存したとき・今日の100件を作るときに6時間より古いとき。
//   新しい定期処理は足していない（費用のルール）。AI・有料のサービスは使わない（DB と Google Chat の知らせだけ）
//
// 割り振り：選んだ集合を、インサイド（ダッシュボードの名簿の8名）に配る。
//   配る前に、各人の今の持ち・足す件数・今日の100件の内訳・見込みアポ（アポ確率の合計）を見せ、確定は1回。
//   直前の1回だけ取り消せる。配った人に Google Chat で知らせる。
//   ほかの人の持ち（kinbot で割り振った担当・かけるリストに追加した会社）と、BALES の所有者がほかの人の会社は配らない（今の決まり）
import crypto from "node:crypto";
import { RECENT_DAYS, OUT_DAYS, flowPassReady, setFlowJudged } from "./mccallable.js";   // 「最近かけた」の日数は1つ（2026-12-14）
import { dbPool, FLOW_V, listUsers, listMembers, mcFlowBaseRows, mcBalesMqlOut, mcBalesUniEnsure, ensureMcFlowRows, setFlowRefresher, mcHoldPeek, mcBalesHandoff, BALES_PL,
  mcBalesOwnerIndex, mcOwnedByOther, mcOwnerIndexReset, BALES_NONE, MC_CONN_YES, MC_CONN_NO,
  TODAY_N, normCompanyKey, mcGrpPushSave, mcGrpPushStop, mcGrpPushRebuild, mcGrpPushList, mcGrpPushReset, mcNurHeldSql } from "./db.js";
import { segOf, ckeyOf } from "./mcseg.js";
import { hotLabel } from "./mcmodel_temperature.js";
import { assignedName, resolveOwner } from "./mcmodel_owner.js";
import { prevBucket } from "./mcapo.js";
import { MQL_WHY } from "./mcmql.js";
import { WHY_HUMAN } from "./mccadence.js";
import { mustCheck, mustOn, mustOnReset } from "./mcmust.js";   // 必須の証拠（2026-12-11）
import { leadOfRow } from "./mcrowlink.js";   // リード⇄行の結び方（server/mcrowlink.js）
//   流れでは条件のオン・オフに関係なく全部の印を付ける（どれで外すかは preApply が設定で決める）
const MUST_ALL = { rej30: true, evGrad: true, evEmp: true };
import { icpOut, recentOut } from "./mcicp.js";
import { cleanCfg, ICP_DEFAULT, icpAttrs, stageOf, preApply, compileCond, funnelOf, FIELDS, KAKE_RULES, KAKE_GROUPS, strongOk, STRONG_SKIP, hiresRead, ATTR_LABEL, ATTR_VALUES, FLOW_KAKERU, stepNo, stepOf, companyCap } from "./mcicp.js";
import { phoneTail10 } from "./mcmodel_phone.js";
import { teamOf, teamLabel } from "./mcteam.js";
import { MCDASH_ROSTER } from "./mcdash.js";
import { loadPeople, emailOf as rosterEmailOf } from "./mcpeople.js";
import { notifyPerson } from "./mcchat.js";
import { INTENT_ORDER } from "./mcxmark.js";   // インテントの帯（2026-11-30）

const P = () => dbPool();
const DAY = 86400e3;
import { nk as txt } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const firstNum = (v) => { const m = txt(v).replace(/[,，]/g, "").match(/\d+/); return m ? Number(m[0]) : null; };
const fold = (s) => String(s || "").replace(/[\s　]+/g, "");
import { jstShift as jst } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
const ymNum = (s) => { const m = String(s || "").match(/(\d{4})[-/年](\d{1,2})/); return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null; };

let _init = null;
function ensure() {
  if (!_init) _init = (async () => {
    await ensureMcFlowRows();
    // 管理者が直した設定（段4の外す条件・段5の重み・段6の条件）。1行だけ持ち、前の設定は prev に1つ残す（間違えたときに戻せるように）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_flow_cfg (id INT PRIMARY KEY, cfg JSONB NOT NULL, prev JSONB, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    // 割り振りの記録（取り消しに使う）。items＝[{ l, k, to: BALES での名前, email, pn: 前の担当, pe: 前の担当のメール }]
    await P().query(`CREATE TABLE IF NOT EXISTS mc_flow_batches (id SERIAL PRIMARY KEY, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), src JSONB, items JSONB, per JSONB,
      notified JSONB, undone_at TIMESTAMPTZ, undone_by TEXT, undo JSONB)`);
    // 管理者の例外（2026-12-18 福井さん「マイナビ 12/22東京会場の出展企業を、アプ禁以外全件 小賀坂に」）。会社名の鍵ごとに1行。
    //   ここにある会社は、禁止・アポ済みなど外せない条件に当たらなければ、流れの数え直しで架けるリストに入れる。消せば次の数え直しで元に戻る
    await P().query(`CREATE TABLE IF NOT EXISTS mc_flow_force (ckey TEXT PRIMARY KEY, company TEXT, list_key TEXT, why TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _init = null; throw e; });
  return _init;
}

// ---- 設定 ----
let _cfg = null;
export async function loadCfg(force = false) {
  if (_cfg && !force) return _cfg;
  await ensure();
  const r = (await P().query(`SELECT cfg, by_user, at FROM mc_flow_cfg WHERE id=1`)).rows[0];
  _cfg = { cfg: cleanCfg(r ? r.cfg : ICP_DEFAULT), by: r ? r.by_user : "", at: r ? r.at : null };
  return _cfg;
}
const condOf = (cfg) => { try { return { fn: compileCond(cfg.cond).fn, err: "" }; } catch (e) { return { fn: () => false, err: e.message }; } };

// ---- 1行ぶんの値をそろえる（架けるリストの条件の印、ICP の属性、条件の値） ----
// 架けるリストの条件（前の MQL 8つ・かけられる6つ）に当たるかの印は全部付けておき、どれで外すかは設定（cfg.mql・cfg.call）で決める
//   （mcicp.js preApply）。こうすると、管理者が条件を変えたときも DB を読み直さずにその場で数え直せる。
//   MQL の8つ（2026-11-30 福井さん）：kinbot の名簿のアプローチ禁止・MOCHICA ユーザー＋ mcmql.js の6つ（SF のアプローチ禁止・番号3つ・商談中の会社・ゼロ帯のリード元）
//   mu＝必須の証拠（server/mcmust.js mustCheck の1件。2026-12-11）。外れた条件の印（rej30・evGrad・evEmp）をほかの印と同じく付けておく
//   meet＝MOCHICALL で決まった商談の予定が今日以降にある会社か（r.meet は BALES の商談日）
function preOf(r, mq, mc, mu = null, meet = false) {
  const flags = [];
  let other = "";
  if (r.ng) flags.push("ng");
  if (r.mcu) flags.push("mcu");
  //   今の定義に無い MQL の理由（夜に付け直す前の古い印など）は、前と同じくいつも外す（選べる条件に無いので、黙って通さない）
  if (mq && Array.isArray(mq.why)) for (const w of mq.why) { if (Object.hasOwn(MQL_WHY, w)) flags.push(w); else if (!other) other = String(w || "MQL 外"); }
  if (r.meet || meet) flags.push("meet");
  if (mc && mc.done) flags.push("done");
  if (r.arch || r.sfarch) flags.push("arch");
  if (r.eout) flags.push("eout");
  if (mc && mc.whold) flags.push("whold");
  if (mu && Array.isArray(mu.flags)) flags.push(...mu.flags);
  //   mu＝必須の証拠を読めた（読めなかった会社は「証拠あり」とみなさない。mcicp.js strongOk）
  return flags.length || other ? { flags, other, mu: !!mu } : null;
}
// 段の定義の表（2026-11-30 福井さん：デモの「段の定義」を本番に）。落ちる理由は判定の順。段の中身はいまの設定から作る（管理者が直すと変わる）
//   no は mc_flow_rows.st の番号（画面では STEPS の idx を見せる）
function defsOf(cfg) {
  const on = (r) => r.lock || !!((cfg[r.g] || {})[r.k]);
  const off = KAKE_RULES.filter((r) => !on(r));
  return [
    { no: 1, rules: [], data: "リスト管理の全取り込み（SF・BALES・CSV）。会社名の正規化と電話の末尾10けたで1社1件にまとめる" },
    { no: FLOW_KAKERU, rules: KAKE_RULES.filter(on).map((r) => r.label),
      note: `${off.length ? `外していない条件：${off.map((r) => r.label).join("・")}。` : ""}売れる形かどうか（従業員・採用人数・採用区分・業界）が分からない会社はまだ外さない。ただし必須の証拠（新卒媒体の掲載・従業員100名以上）がオンなら、証拠が無い会社は外す`,
      data: "kinbot のアプローチ禁止の名簿・MOCHICA ユーザー／SF のアプローチ禁止・電話の除外と現アナ・電話番号・取引先の状況・リード元／リスト管理の行の印（商談の予定・アーカイブ・従業員数）・MOCHICALL の終わった印・ヒアリングの検討時期／業界・採用人数・従業員数・採用区分（企業調査・マイナビ・ヒアリング・SF）" },
    { no: 5, rules: [`ICP スコア${cfg.band.B}点未満`], note: `土台 ${cfg.base}点＋項目ごとの点（${cfg.w.length}行）。A＝${cfg.band.A}点〜・B＝${cfg.band.B}点〜・C＝${cfg.band.C}点〜`,
      data: Object.values(ATTR_LABEL).join("・") + "（静的な属性だけ。時期とインテントは混ぜない）" },
    { no: 6, rules: ["アポ獲得条件に当てはまらない"], cond: cfg.cond,
      data: "ホット度・最終架電の結果と日数・予算検討時期・次回アクション・リード元・失注の理由と時期・インテント・ICP スコア" },
    { no: 7, rules: ["まだ配っていない"], data: "リスト管理の割り振り（担当）・インサイドへの引き継ぎ。持ちの件数の上限は無い" },
  ];
}
//   mu＝必須の証拠の1件（mcmust.js）。rejAt・posAt＝MOCHICALL の記録で最後に断られた・前向きに話せた日時（どちらも90日分）
function baseOf(r, seg, mc, now, mu = null) {
  const lm = mc && mc.last_at ? new Date(mc.last_at).getTime() : NaN, le = seg.extLast ? new Date(seg.extLast).getTime() : NaN;
  let lr = null, lt = NaN;
  if (Number.isFinite(lm) && (!Number.isFinite(le) || lm >= le)) { lr = prevBucket(mc.last_outcome); lt = lm; }
  else if (Number.isFinite(le)) { lr = prevBucket(seg.extResult); lt = le; }
  //   最後に断られた日時（2026-12-22）：BALES の最終架電結果・MOCHICALL のリードの最後の結果・MOCHICALL の架電記録のいちばん新しいもの。
  //   断られたあとに不在などをはさんでも、断りの90日が消えないように、最後の結果だけでなく記録も見る。あとで前向きに話せていれば断りとしない
  const REF = ["お断り", "受付ブロック"], refT = [];
  if (Number.isFinite(le) && REF.includes(prevBucket(seg.extResult))) refT.push(le);
  if (Number.isFinite(lm) && mc && REF.includes(prevBucket(mc.last_outcome))) refT.push(lm);
  if (mu && mu.rejAt) refT.push(mu.rejAt);
  const refAt = refT.length ? Math.max(...refT) : NaN;
  const refused = Number.isFinite(refAt) && !(mu && mu.posAt && mu.posAt > refAt) ? Math.max(0, Math.floor((now - refAt) / DAY)) : null;
  const h = (mc && mc.hearing) || {};
  const nowM = jst(now).getUTCFullYear() * 12 + jst(now).getUTCMonth();
  let wm = ymNum(h.budgetWhen) ?? ymNum(h.when) ?? ymNum(seg.whenYm);
  if (wm == null) { const m = parseInt(String(h.when || "").replace(/[^0-9]/g, ""), 10); if (m >= 1 && m <= 12) wm = nowM + ((m - 1 - (nowM % 12) + 12) % 12); }
  const lost = seg.lost && typeof seg.lost === "object" ? seg.lost : null, ld = lost && lost.date ? new Date(lost.date).getTime() : NaN;
  const ap = mc && mc.apo_p != null ? Number(mc.apo_p) : r.apo_p != null ? Number(r.apo_p) : null;
  const hot = Number(r.hot) || 0;
  return {
    hot: hotLabel(hot), hot_conditions: hot,
    last_result: Number.isFinite(lt) ? (lr || "そのほか") : "未架電", days_since_call: Number.isFinite(lt) ? Math.max(0, Math.floor((now - lt) / DAY)) : null, refused_days: refused,
    budget_month_offset: wm != null ? wm - nowM : null,
    next_action: mc && mc.next_why === WHY_HUMAN ? "約束の掛け直し" : mc && mc.next_at ? "自動の掛け直し" : r.bna ? "BALES の次回アクション" : "なし",
    lead_source: seg.source || null, lead_stage: seg.stage || null, has_person_name: Array.isArray(seg.conds) && seg.conds.includes("name"),
    lost_reason: lost ? lost.reason || null : null, lost_months: Number.isFinite(ld) ? Math.max(0, Math.floor((now - ld) / (30.4 * DAY))) : null,
    ats: seg.ats ? "使っている" : null, prefecture: seg.pref || null,
    apo_rate: ap != null && Number.isFinite(ap) ? Math.round(ap * 1000) / 10 : null,
    owner: r.asg || r.hof || r.bo || "未割り振り",
    // インテント（2026-11-30。mcintent.js が作り、夜に xd に入る）。採用ページを読めていない会社は NULL（「静か」と混ぜない）
    intent_band: mc && INTENT_ORDER.slice(0, 3).includes(mc.xint) ? mc.xint : null,
    intent_score: mc && INTENT_ORDER.slice(0, 3).includes(mc.xint) && mc.xints != null && Number.isFinite(Number(mc.xints)) ? Number(mc.xints) : null,
    line_status: null, event: null, reschedule: null, lost_next_days: null,
  };
}

// 今日以降の商談の予定（2026-12-23 福井さん「重要なのは未来日で商談予定があるかどうか」）：MOCHICALL の記録のアポの日時。
//   予定を取ったリードと別の行（別のリスト・電話違い）でも外れるように、行の印（src_key）と会社名の鍵の両方で当てる。
//   読めないときは空（そのリードは MOCHICALL で終わった印が付いているので「かける」には出ない）
async function meetSet() {
  const out = { keys: new Set(), cos: new Set() };
  const rows = (await P().query(`SELECT DISTINCT l.src, l.src_key, l.company FROM mc_call_logs g JOIN mc_call_leads l ON l.id = g.lead_id
    WHERE NOT g.undone AND g.apo_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')`)
    .catch((e) => { console.warn("[mc-flow] 商談の予定を読めませんでした（BALES の商談日だけで見ます）", e.message); return { rows: [] }; })).rows;
  for (const r of rows) { if (r.src === "bales" && r.src_key) out.keys.add(r.src_key); const c = ckeyOf(r.company || ""); if (c && c.length >= 3) out.cos.add(c); }
  return out;
}
// ---- 数える（全部の行を読む。同時に頼まれても1回だけ） ----
//   _snap：統合リードの代表の行だけを覚えておく（条件を書き直したときに、DB を読み直さずにその場で数え直すため）
let _snap = null, _running = null;
export function flowRun(why = "", deps = {}) {
  if (_running) return _running;
  _running = (async () => {
    const t0 = Date.now(); await ensure();
    const { cfg } = await loadCfg();
    const cond = condOf(cfg);
    const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
    await mcBalesUniEnsure().catch((e) => console.warn("[mc-flow] 統合リードの控えを作り直せませんでした（前の控えで数えます）", e.message));
    const { whenHoldSql, reviveEnded } = await import("./mccall.js");
    //   お断り・アポで終わりにした会社のうち、日数がたって商談の予定も無いものを先に戻す（戻さないと条件に合っても「かける」に出ない）
    await reviveEnded().catch((e) => console.warn("[mc-flow] 終わりにした会社を戻せませんでした（次の数え直しでもう一度ためします）", e.message));
    const meets = await meetSet();
    const fk = await forceKeys();
    const now = Date.now(), keep = [], outL = [], outK = [], outS = [], outI = [], outB = [], outD = [], outU = [], outP = [], outC = [], outT = [], outF = [];   // outC・outT＝会社名の鍵・電話の下10けた（同じ会社の行をそろえる companyCap）
    let after = ["", ""], total = 0;
    for (let round = 0; round < 400; round++) {
      const rows = await mcFlowBaseRows(after, 2000, { mainKey: bm ? bm.listKey : "", col: bm ? bm.col : "" });
      if (!rows.length) break;
      after = [rows[rows.length - 1].list_key, rows[rows.length - 1].row_key];
      const keys = rows.map((r) => `${r.list_key}|${r.row_key}`);
      const mc = new Map((await P().query(`SELECT c.src_key, k.done, k.hearing, k.last_at, k.last_outcome, k.next_at, k.next_why, k.apo_p,
          k.research->>'employees' AS remp, k.xd->>'intent' AS xint, k.xd->>'intentScore' AS xints, k.research->>'headcount' AS rhc, k.xd->>'hiresSf' AS hsf, concat_ws(' ', k.research->>'hiring', k.research->>'roles', k.research->>'media') AS rtxt,
          (${whenHoldSql("k")}) AS whold
        FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) WHERE c.src = 'bales' AND c.src_key = ANY($1::text[])`, [keys])
        .catch((e) => { console.warn("[mc-flow] MOCHICALL のリードを読めませんでした（BALES の値だけで数えます）", e.message); return { rows: [] }; })).rows.map((x) => [x.src_key, x]));
      const mq = await mcBalesMqlOut(rows).catch((e) => { console.warn("[mc-flow] MQL を判定できませんでした（外さずに数えます）", e.message); return new Map(); });
      const segs = rows.map((r) => { const d = r.d || {}, src = r.lsrc === "sf" ? "sf" : r.lsrc === "csv" ? "csv" : "bales";
        return segOf({ src, data: d, company: d.companyName || d["会社名"], phone: d.companyTel1 || d["電話"], person: d.targetName || d["担当者"], sfLead: r.sl, hotD: r.hot_d }); });
      const ck = [...new Set(segs.map((s) => s.ckey).filter(Boolean))];
      //   必須の証拠（新卒媒体・従業員100名以上・30日のお断り）。条件のオン・オフに関係なく全部の印を付ける（条件を直したときに読み直さずに数え直すため）。
      //   読めなければ印を付けない（流れの数は目安。配るところ＝今日の分・選んで配るでは、読めなければ配らない）
      const mu = (await mustCheck(P(), rows.map((r, i) => ({ l: r.list_key, k: r.row_key, ck: segs[i].ckey || "", pref: segs[i].pref || "" })), { on: MUST_ALL, now, humanWhy: WHY_HUMAN })) || new Map();
      const mn = new Map(ck.length ? (await P().query(`SELECT ckey, data->>'status' AS st, data->>'plannedHires' AS ph FROM mc_mynavi WHERE ckey = ANY($1::text[])`, [ck]).catch(() => ({ rows: [] }))).rows.map((x) => [x.ckey, x]) : []);
      //   採用人数のほかの出どころ（会社ごと）：夜の従業員数と採用人数の調べ（mc_size）・足りない情報の Web 調べ（mc_cut_web。今の募集と確かめて60日以内だけ＝画面と同じ）。
      //   2026-12-15 前は読んでおらず、ここで1〜2名と分かっている会社が「分からない」でかけるリストに入っていた（mcicp.js hiresRead）
      const hx = new Map(ck.length ? (await P().query(`SELECT k.ckey, s.hires AS sz, w.data->>'headcount' AS wh FROM unnest($1::text[]) AS k(ckey)
          LEFT JOIN mc_size s ON s.ckey = k.ckey LEFT JOIN mc_cut_web w ON w.ckey = k.ckey AND (w.data->>'recruitAt')::timestamptz > now() - interval '60 days'
          WHERE COALESCE(s.hires, 0) > 0 OR w.data->>'headcount' IS NOT NULL`, [ck])
        .catch((e) => { console.warn("[mc-flow] 採用人数の調べを読めませんでした（ほかの出どころで数えます）", e.message); return { rows: [] }; })).rows.map((x) => [x.ckey, x]) : []);
      rows.forEach((r, i) => {
        const k = keys[i], m = mc.get(k), seg = segs[i], d = r.d || {}, y = seg.ckey ? mn.get(seg.ckey) : null, h = (m && m.hearing) || {}, hz = seg.ckey ? hx.get(seg.ckey) : null;
        const pre = preOf(r, mq.get(k), m, mu.get(k), meets.keys.has(k) || (!!seg.ckey && meets.cos.has(seg.ckey)));
        const tg = parseInt(String(h.target || "").replace(/[^0-9]/g, ""), 10);
        const a = icpAttrs({ gyokai: seg.gyokai, source: seg.source, hires: hiresRead(tg, firstNum(m && m.hsf), firstNum(m && m.rhc), firstNum(y && y.ph), firstNum(hz && hz.wh), hz && hz.sz, firstNum(d["採用人数"])),
          empText: d.numberOfEmployees || d["従業員数"] || (m && m.remp) || "", needText: [m && m.rtxt, h.need_who, h.need && h.need.who].filter(Boolean).join(" "), mynavi: y ? y.st : null });
        const base = baseOf(r, seg, m, now, mu.get(k));
        const fc = !!seg.ckey && fk.has(seg.ckey);
        const s = forceStage(stageOf(preApply(pre, cfg, a), a, cfg, cond.fn, base), pre, fc);
        //   pass＝お断り・アーカイブ／リサイクルの印があるが、売れる形がはっきりしているので架けるリストに入れた会社（今日の分・「かける」もこの印で通す）。
        //   管理者の例外で入れた会社も pass にする（お断り・アーカイブ／リサイクルのステージで今日の分・「かける」から落とさないため）
        //   例外に登録した会社は、もともと条件に合っていて forced にならなくても例外として扱う（2026-12-22。滋賀銀行などが「最近かけた」90日で今日の分から落ちていた）
        const fo = fc && s.st >= FLOW_KAKERU && !((pre && pre.flags) || []).some((x) => FORCE_NEVER.includes(x)); outF.push(fo);
        const pass = fo || !!s.forced || (s.st >= FLOW_KAKERU && !!pre && pre.flags.some((x) => STRONG_SKIP.includes(x)) && strongOk(pre, a, cfg));
        outL.push(r.list_key); outK.push(r.row_key); outS.push(s.st); outI.push(s.icp ? s.icp.s : null); outB.push(s.icp ? s.icp.band : null); outD.push(s.drop || null); outU.push(!!r.uni); outP.push(pass);
        outC.push(seg.ckey || ""); outT.push(phoneTail10(d.companyTel1 || d.company_tel1 || d.personalTel || d["電話"] || "") || "");
        if (r.uni) keep.push({ l: r.list_key, k: r.row_key, pre, a, base, fc, st: s.st, drop: s.drop, icp: s.icp, asg: r.asg || r.hof || "", bo: r.bo || "",
          cn: d.companyName || d["会社名"] || "", lid: r.sl && r.sl.id ? String(r.sl.id) : "", ck: seg.ckey || "", ap: base.apo_rate });
      });
      total += rows.length;
      if (rows.length < 2000) break;
    }
    //   同じ会社の別の行も、代表の行（統合リード）が条件外なら条件外にする（mcicp.js companyCap。2026-12-15 足立さんのかけるリスト）
    const capped = companyCap({ st: outS, drop: outD, uni: outU, ck: outC, tel: outT, pass: outP }, FLOW_KAKERU);
    if (capped) console.log(`[mc-flow] 代表の行が条件外の会社の、別のリストの行 ${capped}件も条件外にしました`);
    // 表は丸ごと入れ替える（数え直すたびに作る印で、手入力ではない）
    const c = await P().connect();
    try {
      await c.query("BEGIN");
      await c.query(`DELETE FROM mc_flow_rows`);
      for (let i = 0; i < outL.length; i += 5000) {
        const sl = (a) => a.slice(i, i + 5000);
        await c.query(`INSERT INTO mc_flow_rows (list_key, row_key, st, icp, band, drop, uni) SELECT * FROM unnest($1::text[], $2::text[], $3::smallint[], $4::smallint[], $5::text[], $6::text[], $7::boolean[])
          ON CONFLICT (list_key, row_key) DO NOTHING`, [sl(outL), sl(outK), sl(outS), sl(outI), sl(outB), sl(outD), sl(outU)]);
      }
      //   pass の印（売れる形がはっきりしているので、お断り・アーカイブでも架けるリストに入れた行）も同じときに入れ替える。
      //   入れられなくても流れの数は残す（印が無いだけ＝前と同じくお断り・アーカイブで外す）
      if (flowPassReady()) {
        await c.query("SAVEPOINT fpass");
        try {
          const pl = [], pk = []; outP.forEach((v, i) => { if (v) { pl.push(outL[i]); pk.push(outK[i]); } });
          await c.query(`DELETE FROM mc_flow_pass`);
          if (pl.length) await c.query(`INSERT INTO mc_flow_pass (list_key, row_key) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT DO NOTHING`, [pl, pk]);
          //   管理者の例外の会社の行（今日の分が「最近かけた」を14日で見る印）。代表の行に合わせて条件外にした行（companyCap）は入れない
          const fl = [], fr = []; outF.forEach((v, i) => { if (v && outS[i] >= FLOW_KAKERU) { fl.push(outL[i]); fr.push(outK[i]); } });
          await c.query(`DELETE FROM mc_flow_forced`);
          if (fl.length) await c.query(`INSERT INTO mc_flow_forced (list_key, row_key) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT DO NOTHING`, [fl, fr]);
          await c.query("RELEASE SAVEPOINT fpass");
        } catch (e) { await c.query("ROLLBACK TO SAVEPOINT fpass"); console.warn("[mc-flow] pass の印を入れられませんでした（流れの数は入れます）", e.message); }
      }
      await c.query(`INSERT INTO mc_flow_meta (id, made_at, n, ms, v) VALUES (1, now(), $1, $2, $3) ON CONFLICT (id) DO UPDATE SET made_at = EXCLUDED.made_at, n = EXCLUDED.n, ms = EXCLUDED.ms, v = EXCLUDED.v`, [total, Date.now() - t0, FLOW_V]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    setFlowJudged(true);   // 数え終わった＝関所を厳しくしてよい（判定の無い行は通さない。2026-12-15）
    _snap = { at: Date.now(), items: keep, total, cfgErr: cond.err };
    console.log(`[mc-flow] 流れを数えました：${total}件（統合リード ${keep.length}件・${Date.now() - t0}ms・${why || "画面から"}）`);
    return _snap;
  })().finally(() => { _running = null; });
  return _running;
}
async function snap(deps, fresh = false) {
  // 画面を開いたときに数え直すのは、前の数から60分たってから（2026-12-01 福井さん「重い処理を止めて」。前は10分で、
  //   全件の消して入れ直しが何度も走り DB のつなぎをふさいでいた）。すぐ見たいときは「数え直し」のボタンで
  if (!fresh && _snap && Date.now() - _snap.at < 60 * 60e3) return _snap;
  if (!fresh && _snap && _running) return _snap;   // 数え直している間は前の数を見せる
  return flowRun(fresh ? "数え直しのボタン" : "画面を開いたとき", deps);
}
// 段4〜6だけを、覚えている行で数え直す（条件を書き直している途中の「その場の件数」）
function restage(items, cfg, fn) {
  return items.map((x) => { const s = forceStage(stageOf(preApply(x.pre, cfg, x.a), x.a, cfg, fn, x.base), x.pre, x.fc); return { ...x, st: s.st, drop: s.drop, icp: s.icp }; });
}
// 管理者の例外（mc_flow_force）でも外す印：禁止（kinbot の名簿・SF）・MOCHICA ユーザー・商談の予定がある・商談中／利用中・かけられる番号が無い。
//   かけてはいけない会社・かけても意味のない会社は、管理者が選んでも入れない（2026-12-18 福井さん「アプ禁以外全件」「商談中・アポ済みの4社は外す」）
export const FORCE_NEVER = ["ng", "ban", "mcu", "meet", "account", "phone_none", "phone_free", "phone_sf"];
export const FORCE_DROP = "管理者の例外で架けるリストに入れた";
//   s＝stageOf の結果。fc＝例外の表にある会社。架けるリストの外（st < 4）なら、外せない印が無いときだけ架けるリストに上げる
export function forceStage(s, pre, fc) {
  if (!fc || s.st >= FLOW_KAKERU) return s;
  const f = pre && Array.isArray(pre.flags) ? pre.flags : [];
  if (f.some((k) => FORCE_NEVER.includes(k))) return s;
  return { ...s, st: FLOW_KAKERU, drop: FORCE_DROP, forced: true };
}
//   例外の表の会社名の鍵（数え直しの最初に1回読む）。読めなければ空（例外なし＝前と同じ）
async function forceKeys() {
  return new Set((await P().query(`SELECT ckey FROM mc_flow_force`).catch((e) => { console.warn("[mc-flow] 管理者の例外を読めませんでした（例外なしで数えます）", e.message); return { rows: [] }; })).rows.map((x) => x.ckey));
}
const stepsOf = (items) => funnelOf(items.map((x) => ({ st: x.st, drop: x.drop, asg: !!x.asg })));

// グループの会社が、架けるリストのどの条件で落ちているか（2026-12-15 福井さん「かけるリストで過去失注 A・B が弾かれる条件を精査」）。読むだけ。
//   グループは MOCHICALL のリードで数えるが、架けるリストの判定は流れの統合リード（1社1件）にある。SF から入ったリードは
//   リスト管理の行に直接つながらないので、SF のリード ID（15けた）→ 会社名の鍵（seg の ckey）の順で統合リードに結びつける。
//   lift＝その条件1つだけを外したら架けるリストに入る会社の数。combo＝まとめて外したとき。外せない禁止（lock）は数えない。
//   条件を外すかどうかを決めるための目安で、設定は変えない
const ruleOn = (cfg, r) => r.lock || !!((cfg[r.g] || {})[r.k]);
const cfgOff = (cfg, rules) => { const c = { ...cfg }; for (const r of rules) c[r.g] = { ...(c[r.g] || {}), [r.k]: false }; return c; };
//   MOCHICALL のリードを流れの統合リードに結びつける（SF のリード ID 15けた → 会社名の鍵）。hit＝統合リード（同じ会社は1件）
export async function flowMatch(leads, items) {
  //   13万件の統合リードを1回で回すとサーバーが止まるので、2千件ごとに手放す
  const byLid = new Map(), byCk = new Map();
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    if (x.lid) byLid.set(String(x.lid).slice(0, 15), x);
    if (x.ck && !byCk.has(x.ck)) byCk.set(x.ck, x);
    if (i % 2000 === 1999) await new Promise((r) => setImmediate(r));
  }
  const hit = new Map(), how = { lid: 0, ck: 0 }, miss = [];
  for (const c of leads) {
    const lid = c.lid ? String(c.lid).slice(0, 15) : "";
    let x = lid ? byLid.get(lid) : null, h = "lid";
    if (!x && c.ck) { x = byCk.get(c.ck); h = "ck"; }
    if (!x) { miss.push(c.company || ""); continue; }
    how[h]++; hit.set(`${x.l}\t${x.k}`, x);   // 同じ会社のリードが何件あっても1社で数える
  }
  return { hit, how, miss };
}
export async function flowWhyOf(leads, items, cfg, fn) {
  const { hit, how, miss } = await flowMatch(leads, items);
  //   数え直しも200社ごとに手放す（条件1つごとに落ちた会社を全部数え直すので、数千社だと1回でも長く止まる。2026-12-22）
  const restageSlow = async (arr, c) => { const o = []; for (let i = 0; i < arr.length; i += 200) { for (const x of restage(arr.slice(i, i + 200), c, fn)) o.push(x); await new Promise((r) => setImmediate(r)); } return o; };
  const now = await restageSlow([...hit.values()], cfg);
  const out = now.filter((x) => x.st < FLOW_KAKERU);
  const tally = (arr) => [...arr.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).map(([why, n]) => ({ why, n }));
  const liftOf = async (rules) => (await restageSlow(out, cfgOff(cfg, rules))).filter((x) => x.st >= FLOW_KAKERU).length;
  const can = KAKE_RULES.filter((r) => !r.lock && ruleOn(cfg, r));
  const lift = [];
  for (const r of can) { const n = await liftOf([r]); if (n) lift.push({ why: r.label, n }); }
  lift.sort((a, b) => b.n - a.n);
  const ev = can.filter((r) => r.k === "evGrad" || r.k === "evEmp");
  //   かけてはいけない・かけても意味がない会社（前の MQL の条件・商談の予定・終わった・30日の断り）は、まとめて外すときも残す
  const KEEP = new Set(["meet", "done", "rej30"]);
  const soft = can.filter((r) => r.g !== "mql" && !KEEP.has(r.k));
  const combo = [
    { why: "必須の証拠（新卒媒体・従業員100名以上）を2つとも外す", n: ev.length ? await liftOf(ev) : 0 },
    { why: "「売れる形でない」を全部外す", n: await liftOf(can.filter((r) => r.g === "out")) },
    { why: "かけてはいけない会社（禁止・MOCHICA ユーザー・番号なし・商談中など）と商談の予定・終わった・30日の断りだけ残し、ほかを全部外す", n: await liftOf(soft) },
  ];
  //   お断り・アーカイブ／リサイクルの印で外れている会社が、売れる形の3つの条件（mcicp.js strongOk）のどれを満たしていないか（2026-12-15）。
  //   1社で複数に当たれば、それぞれに数える。ほかの外す理由（禁止・商談中など）が先に当たる会社も含む
  const strongMiss = { n: 0, ok: 0, noRead: 0, noGrad: 0, noEmp: 0, hiresUnknown: 0, hiresLow: 0 };
  const hmin = Number((cfg.kp || {}).hires) || 6;
  let sn = 0;
  for (const x of out) {
    if (++sn % 500 === 0) await new Promise((r) => setImmediate(r));
    const f = (x.pre && Array.isArray(x.pre.flags)) ? x.pre.flags : [];
    if (!f.some((k) => STRONG_SKIP.includes(k))) continue;
    strongMiss.n++;
    if (strongOk(x.pre, x.a, cfg)) { strongMiss.ok++; continue; }
    if (!x.pre.mu) strongMiss.noRead++;
    if (f.includes("evGrad")) strongMiss.noGrad++;
    if (f.includes("evEmp")) strongMiss.noEmp++;
    const hn = x.a && x.a.hiresN != null ? x.a.hiresN : null, hb = x.a ? x.a.hires : null;
    if (hn == null && !hb) strongMiss.hiresUnknown++;
    else if ((hn != null ? hn : { "1〜2名": 1, "3〜5名": 3 }[hb] || 99) < hmin) strongMiss.hiresLow++;
  }
  return { leads: leads.length, companies: now.length, how, miss: miss.length, missSample: miss.slice(0, 10), strongMiss,
    ok: now.length - out.length, out: out.length, drop: tally(out.map((x) => x.drop || "（理由なし）")), lift, combo };
}

// 1社ごとに、架けるリストのどの条件に当たっているかを全部出す（2026-12-18 福井さん「それぞれどの条件でどれだけどの企業が落ちるのか CSV で出して」）。
//   落ちた理由（drop）は最初に当たった1つだけなので、1つ外しても別の条件で落ちる会社が分からない。オンの条件を全部見て、当たったものを並べる。
//   売れる形の会社（strongOk）はお断り・アーカイブで外さないので、ここでも数えない。読むだけで、設定は変えない
export function flowAllWhy(x, cfg) {
  const out = [], pre = x.pre, f0 = pre && Array.isArray(pre.flags) ? pre.flags : [];
  const strong = f0.some((k) => STRONG_SKIP.includes(k)) && strongOk(pre, x.a, cfg);
  for (const r of KAKE_RULES) {
    if (!ruleOn(cfg, r) || r.k === "recent") continue;   // 最近かけたは recentOut で見る（日数と検討時期の例外があるため）
    if (r.g !== "out") { if (f0.includes(r.k) && !(strong && STRONG_SKIP.includes(r.k))) out.push(r.label); continue; }
    if (x.a) { const w = icpOut(x.a, { ...cfg, out: { [r.k]: true } }); if (w) out.push(w); }
  }
  if (pre && pre.other) out.push(pre.other);
  const rc = recentOut(x.base, cfg); if (rc) out.push(rc);
  return out;
}
//   leads（{ company, lid, ck, src }）を1件ずつ流れの統合リードに結びつけ、段・最初の理由・当たった条件を全部返す
export async function flowRowsOf(leads, items, cfg, fn) {
  const byLid = new Map(), byCk = new Map();
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    if (x.lid) byLid.set(String(x.lid).slice(0, 15), x);
    if (x.ck && !byCk.has(x.ck)) byCk.set(x.ck, x);
    if (i % 2000 === 1999) await new Promise((r) => setImmediate(r));
  }
  const one = (c) => {
    const lid = c.lid ? String(c.lid).slice(0, 15) : "";
    const x = (lid && byLid.get(lid)) || (c.ck && byCk.get(c.ck)) || null;
    if (!x) return { ...c, found: false, callable: false, st: null, drop: "流れの統合リードに見つからない（会社名で結びつかない）", all: [] };
    const [s] = restage([x], cfg, fn);
    const fl = x.pre && Array.isArray(x.pre.flags) ? x.pre.flags : [];
    //   never＝管理者の例外でも外す印に当たったもの（FORCE_NEVER）。fc＝いま例外の表にある
    const never = KAKE_RULES.filter((r) => FORCE_NEVER.includes(r.k) && fl.includes(r.k)).map((r) => r.label);
    return { ...c, found: true, cn: x.cn, l: x.l, k: x.k, st: s.st, callable: s.st >= FLOW_KAKERU, drop: s.st >= FLOW_KAKERU ? "" : s.drop || "", all: flowAllWhy(x, cfg), never, fc: !!x.fc };
  };
  const rows = [];
  for (let i = 0; i < leads.length; i++) { rows.push(one(leads[i])); if (i % 200 === 199) await new Promise((r) => setImmediate(r)); }
  return rows;
}

// 渡されたリード（{ id か lid, company }）を、取り込まずに架けるリストの条件に当てる（2026-12-22 福井さん「読むだけの判定機能を足して、1社ごとの落ちた理由を出して」）。
//   SF のアーカイブのように、リスト管理のリストにもグループにもなっていない集まりは、理由を見るだけのために本番のリストを増やしたくないため。
//   件数は会社で数える（SF には同じ会社のリードが何件もあるので、リードの数で出すと多く見える）。理由の数え方は flowRowsOf・flowWhyOf と同じ
export const JUDGE_MAX = 5000;
export async function flowJudge(input, items, cfg, fn) {
  const leads = (Array.isArray(input) ? input : []).slice(0, JUDGE_MAX).map((x) => {
    const company = String((x && x.company) || "").trim().slice(0, 200);
    return { id: String((x && (x.id || x.lid)) || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 18), company, ck: ckeyOf(company) };
  }).map((x) => ({ ...x, lid: x.id })).filter((x) => x.lid || x.ck);
  await new Promise((r) => setImmediate(r));
  const rows = await flowRowsOf(leads, items, cfg, fn);
  const why = await flowWhyOf(leads, items, cfg, fn);
  await new Promise((r) => setImmediate(r));
  //   当たった条件の全部を会社ごとに1回ずつ数える（n）。only＝その条件だけで落ちている会社
  const seen = new Set(), tally = new Map();
  for (const r of rows) {
    if (!r.found || r.callable) continue;
    const k = `${r.l}\t${r.k}`; if (seen.has(k)) continue; seen.add(k);
    const all = r.all.length ? r.all : [r.drop || "（理由なし）"];
    for (const w of all) { const t = tally.get(w) || { why: w, n: 0, only: 0 }; t.n++; if (all.length === 1) t.only++; tally.set(w, t); }
  }
  return { leads: leads.length, companies: why.companies, callable: why.ok, out: why.out, miss: why.miss, how: why.how,
    first: why.drop, all: [...tally.values()].sort((a, b) => b.n - a.n), lift: why.lift, combo: why.combo, strongMiss: why.strongMiss, rows };
}

//   リスト管理に取り込んだリストの行（いまの取り込み分）を、flowRowsOf に渡す形で読む。無ければ null
async function listLeads(listKey) {
  const q = await P().query(`SELECT r.row_key, r.seq, COALESCE(NULLIF(r.data->>'companyName',''), r.data->>'会社情報：会社名', '') AS company,
      COALESCE(NULLIF(r.data->>'companyTel1',''), r.data->>'会社情報：電話', '') AS tel,
      COALESCE(NULLIF(r.sf->'lead'->>'id',''), NULLIF(r.data->>'sfLeadId',''), '') AS lid, l.name
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at WHERE r.list_key = $1 ORDER BY r.seq`, [listKey]);
  if (!q.rows.length) return null;
  return { name: q.rows[0].name, leads: q.rows.map((x) => ({ row: x.row_key, company: x.company, tel: x.tel, lid: x.lid, ck: ckeyOf(x.company) })) };
}

// ---- 割り振りの相手：ダッシュボードの名簿のインサイド（8名） ----
async function insidePeople(deps) {
  const reg = await loadPeople().catch(() => new Map());
  const users = await listUsers().catch(() => []);
  const uName = new Map(users.filter((x) => x && x.email).map((x) => [String(x.email).toLowerCase(), x.name]));
  const members = await listMembers().catch(() => []);
  const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
  const out = [];
  for (const p of MCDASH_ROSTER.is) {
    const email = String(rosterEmailOf(reg, "is", p.sf) || "").toLowerCase();
    const name = (email && uName.get(email)) || p.sf || p.name;
    const owner = email && bm && deps.todayOwnerOf ? await deps.todayOwnerOf(email, bm).catch(() => "") : "";
    const team = teamLabel(teamOf({ email, name }, members)) || "";
    out.push({ email, name, team, owner, ok: !!(email && owner),
      why: !email ? "メールが名簿に登録されていません（かけるの状態 → 名簿とメール）" : !owner ? "リスト管理の所有者の名前と結びつきません" : "" });
  }
  return { people: out, bm };
}

// 配る集合を作る：src＝{ stage: 1〜7 } か { items: [{ l, k }] } か { cuts: 切り口の条件 }（stage と一緒に使える）
async function candidatesOf(src, deps) {
  //   流れの段の数え（snap）は段で配るときだけ読む（2026-12-02：グループ・切り口・選んだ会社では使わないのに、デプロイ直後は控えが空で
  //   全件の数え直し（本番で数分）を待ち、グループの下見が 502 になっていた）
  let pairs = null, label = "";
  const st = stepNo(src && src.stage);   // 前の段2・3（MQL・かけられる）は架けるリストとして読む
  if (Array.isArray(src && src.items) && src.items.length) {
    pairs = src.items.slice(0, 5000).map((x) => [String((x && x.l) || ""), String((x && x.k) || "")]).filter(([l, k]) => l && k);
    label = `選んだ会社 ${pairs.length}件`;
  }
  //   グループ（2026-11-30 福井さん）：条件は画面から受け取らず、保存したグループの条件を DB から読む（配る中身とグループの中身を必ずそろえる）
  let grp = null;
  if (src && src.group != null && src.group !== "") {
    const { groupRepo } = await import("./mccuts.js");
    grp = await groupRepo.find(src.group);
    if (!grp) throw Object.assign(new Error("グループが見つかりません（消されたかもしれません）。画面を読み直してください"), { code: 404 });
  }
  const cutsF = grp ? grp.filters : src && src.cuts && typeof src.cuts === "object" ? src.cuts : null;
  if (cutsF) {
    const { groupRepo } = await import("./mccuts.js");
    const ck = await groupRepo.balesKeys(cutsF);
    const set = new Set(ck.map(([l, k]) => `${l}\t${k}`));
    pairs = pairs ? pairs.filter(([l, k]) => set.has(`${l}\t${k}`)) : ck;
    const what = grp ? `グループ「${grp.name}」` : "切り口の絞り込み";
    label = label ? `${label}・${what}` : `${what}（MOCHICALL に入っている会社 ${ck.length}件）`;
    //   uni（2026-12-15 福井さん「過去失注 A・B を足立に」）：SF・CSV から入ったリードは BALES の行に直接つながらないので、上の ck に出ない。
    //   頼まれたときだけ、グループのリードを SF のリード ID・会社名の鍵で流れの統合リードに結びつけ、その行も足す（既定は前と同じ）
    if (grp && src.uni === true && !(Array.isArray(src.items) && src.items.length)) {
      const { cutsLeads } = await import("./mccuts.js");
      const S = await snap(deps);
      const { hit } = await flowMatch(await cutsLeads(cutsF), S.items);
      const add = [...hit.values()].map((x) => [x.l, x.k]).filter(([l, k]) => !set.has(`${l}\t${k}`));
      pairs = pairs.concat(add);
      label += `・SF から入った会社を統合リードで ${add.length}件足した`;
    }
  }
  if (st >= 1 && st <= 7) {
    const S = await snap(deps);
    const ok = new Set(S.items.filter((x) => (st === 7 ? x.st >= 6 && x.asg : x.st >= st)).map((x) => `${x.l}\t${x.k}`));
    pairs = pairs ? pairs.filter(([l, k]) => ok.has(`${l}\t${k}`)) : [...ok].map((s) => s.split("\t"));
    const sp = stepOf(st);
    label = `${label ? `${label}・` : ""}${sp.no === FLOW_KAKERU ? "架けるリストの統合リード" : `流れの段${sp.idx}「${sp.name}」まで来た統合リード`}`;
  }
  if (!pairs) pairs = [];
  pairs = pairs.slice(0, 20000);
  return { pairs, label };
}
// 配る直前の行の様子（DB から読み直す：数えたあとに割り振りが変わっているかもしれないため）
//   when：検討時期が「今」（今月〜when か月先。true は PICK_WHEN_M）の印 wnow も読む（メンバーを選んで配るときだけ。検討時期の計算が重いので、ほかでは読まない）
export async function rowsNow(pairs, { when = null } = {}) {   // 試験で重さを測るため export
  if (!pairs.length) return [];
  //   mccall.js は mcflow.js を読み込んでいるので、ここでは使うときに読む（読み込みの輪を作らない）
  const wm = when === true ? PICK_WHEN_M : Number.isInteger(when) && when >= 0 ? when : null;
  const WM = wm != null ? (await import("./mccall.js")).whenMonthsSql("c") : null;
  const mcCol = WM ? `mc.mla, mc.wnow` : `(SELECT max(c.last_at) FROM mc_call_leads c WHERE ${leadOfRow("c", "r")}) AS mla`;
  const mcJoin = WM ? `LEFT JOIN LATERAL (SELECT max(c.last_at) AS mla, COALESCE(bool_or((${WM}) BETWEEN 0 AND ${wm}), false) AS wnow
        FROM mc_call_leads c WHERE ${leadOfRow("c", "r")}) mc ON true` : "";
  const out = [];
  for (let i = 0; i < pairs.length; i += 5000) {
    const ch = pairs.slice(i, i + 5000);
    out.push(...(await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.assign_name, r.assign_email, r.apo_p, r.data->>'companyName' AS cn, r.data->>'会社名' AS cn2, r.sf->'lead'->>'id' AS lid,
        (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key) AS hof, f.st, f.icp, f.band, f.drop AS fdrop,
        r.data->>'lastCalledAt' AS lca, COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS ls, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS hot, (${BALES_PL.replace(/sf->/g, "r.sf->")}) AS pl,
        ${mcCol}, ${mcNurHeldSql("r.")} AS nh
      FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
      LEFT JOIN mc_flow_rows f ON f.list_key = r.list_key AND f.row_key = r.row_key ${mcJoin}
      WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b)) AND r.dup_of IS NULL`, [ch.map((x) => x[0]), ch.map((x) => x[1])])).rows);
  }
  return out;
}
// 割り振りの案：見込みアポの高い順に、人の順番を折り返しながら1件ずつ配る（よいリードが1人に偏らない）。
//   how＝fill：上から交互に全部配る／even：同じ件数ずつ。持ちの件数の上限は無い（2026-12-10 福井さん「網羅的に上限撤廃」。前は1人300件までの空きに合わせていた）
//   noCap：前の呼び方の名残（上限が無いので見ない）
//   conn：アポ確率を 0.1% きざみにそろえ、同じきざみの中は接続率（リードソース×ホット度のかたまり）の高い順にする（メンバーを選んで配るとき。2026-12-08 福井さん「接続率とアポ率が最大化するように」）
// 枠に数える持ち（画面に出す数。2026-12-08 福井さん「なんで配れないのかな」）：今日の分を作るとき（db.js mcTodayHold）と同じく、
//   今日かけられない会社（断り・次回日が先・飛ばした など＝hold_free）とグループの会社は数えない。
//   前は手持ちの全部（hold）で空きを数えていたので、枠に空きがあるのに「持ちが300件でいっぱい」になり、1件も配れなかった
export const holdUseOf = (i) => (i ? Math.max(0, Number(i.hold_use != null ? i.hold_use : i.hold || 0) - Number((i.grp && i.grp.left) || 0)) : 0);
export function planOf(rows, people, { how = "fill", ownerOk = () => true, noCap = false, conn = false } = {}) {
  const cap = new Map(people.map((p) => [p.owner, Infinity]));   // 持ちの件数の上限は無い（2026-12-10）
  if (how === "even" && people.length) {
    const each = Math.ceil(rows.length / people.length);
    for (const p of people) cap.set(p.owner, Math.min(cap.get(p.owner), each));
  }
  const pk = (x) => (x.p == null ? -1 : conn ? Math.round(x.p * 1000) : x.p);
  const sorted = [...rows].sort((a, b) => pk(b) - pk(a) || (conn ? (b.cr ?? -1) - (a.cr ?? -1) : 0) || (b.icp ?? -1) - (a.icp ?? -1));
  const got = new Map(people.map((p) => [p.owner, []])), skip = { full: 0, owned: 0 };
  let i = 0, dir = 1;
  const cnt = new Map(people.map((p) => [p.owner, { k: new Map() }]));
  for (const r of sorted) {
    const cand = people.filter((p) => ownerOk(r, p));
    if (!cand.length) { skip.owned++; continue; }
    // メンバーを選んで配るとき（conn）：リードソース×過去失注の件数を、人の間でそろえる（2026-12-09 福井さん「リードソースと過去失注が1人に偏らないように」）。
    //   アポ確率の高い順に見ていき、その種類をいちばん少なく持っている人（同じなら全体の件数が少ない人 → 折り返しの順）に渡す
    let put = null;
    if (conn) {
      const key = `${r.ls || "-"}|${r.pl ? 1 : 0}`; let best = null, bi = -1;
      people.forEach((p, pi) => { if (!cand.includes(p) || !(cap.get(p.owner) > 0)) return;
        const c = cnt.get(p.owner), sc = [c.k.get(key) || 0, 0, got.get(p.owner).length, pi];
        if (!best || sc[0] < best[0] || (sc[0] === best[0] && (sc[2] < best[2] || (sc[2] === best[2] && sc[3] < best[3])))) { best = sc; bi = pi; } });
      if (bi >= 0) { put = people[bi]; const c = cnt.get(put.owner); c.k.set(key, (c.k.get(key) || 0) + 1); }
    } else
    // 折り返しの順で、空きのある最初の人
    for (let t = 0; t < people.length; t++) {
      const p = people[i]; i += dir; if (i >= people.length) { i = people.length - 1; dir = -1; } else if (i < 0) { i = 0; dir = 1; }
      if (cand.includes(p) && cap.get(p.owner) > 0) { put = p; break; }
    }
    if (!put) { const p = cand.find((x) => cap.get(x.owner) > 0); if (p) put = p; }
    if (!put) { skip.full++; continue; }
    got.get(put.owner).push(r); cap.set(put.owner, cap.get(put.owner) - 1);
  }
  return { got, skip };
}

// 会社の所有者（2026-12-01 福井さん「SF の担当あり情報は割り振るときには関係ない、重要なのはリードの所有者の情報」）。
//   kinbot の割り振り（未割り振りは除く）→ 渡した印 → 主のリストの行の所有者（索引＝手で割り振った担当、無ければ BALES の所有者）→
//   同じ SF リード・同じ会社名の主のリストの所有者（「かける」でほかの人の会社を見分けるのと同じ決まり）。1人に決まらなければ "?"（だれかのもの）
export function ownerOf(r, idx) {
  //   優先の順（割り振り → 追加した印 → BALES の所有者）は mcmodel_owner.js resolveOwner の1か所
  if (idx.name) { const o = idx.name.get(`${r.l}|${r.k}`); if (o) return o; }   // 所有者を1つにしたあとは正本（server/mcowner.js）
  const own = resolveOwner({ assign: r.assign_name, handoff: r.hof, bales: r.l === idx.listKey ? idx.row.get(r.k) : "" });
  if (own) return own;
  const s = (r.lid && idx.lid.get(String(r.lid).slice(0, 15))) || idx.co.get(normCompanyKey(r.cn || r.cn2 || ""));
  if (!s || !s.size) return "";
  return s.size === 1 ? [...s][0] : "?";
}

// ---- メンバーを選んで配る（2026-12-08 福井さん。はじめは「今日のシフトの人に配る」だったが、同じ日に「シフトの人じゃなくてメンバーを選択して割り振る形式に」）----
//   管理者が画面で選んだメンバーに、同じ件数ずつ配る（最初はだれも選ばない＝選ぶまで配らない）。
//   直近にかけた会社（BALES の最後の架電日・MOCHICALL の最後の架電が recentDays 日以内）は配らない（「直近架電したところは配らないように」）。
//   配ったあと、その人たちの今日の分を作り直す（今日かけるリストも均等にするため。もうかけた会社は残る＝mcGrpPushRebuild）
//   2026-12-09 福井さん（小賀坂さんから「直近1〜2か月で断られている会社が多い」）：7日 → 180日。
//   「最後にかけてから半年以上あいた会社をどんどん回したい」。一度もかけていない会社は配る（福井さん決定）。
//   ただし検討時期が今月・来月の会社は、取りこぼさないよう180日以内にかけていても配る（昨日かけていても配る＝福井さん決定）
//   2026-12-14 福井さん「かけるリストをすべて一つの定義で」：日数は RECENT_DAYS（server/mccallable.js・90日）1つにした。今日の分・流れと同じ数
export const PICK_RECENT_DAYS = RECENT_DAYS, PICK_RECENT_MAX = 365, PICK_WHEN_M = 1;
//   2026-12-09 同日 福井さん「配るリストの条件とかいらない。かけるリストの絞り込み条件と同じにして、配るリストの条件として統合」：
//   配るときだけの条件（最終架電の日数・検討時期の例外・採用人数・新卒）は、架けるリストの外す条件（server/mcicp.js の recent・hiresMin・noShinsotsu と kp）に移した。
//   配るのは「架けるリストに入っていて、だれの持ちでもない会社」。配る直前にも同じ条件を今のデータで見直す（流れの数え直しは最大で数時間前のため）
const WHEN_TXT = (m) => (m < 0 ? "" : m === 0 ? "今月" : m === 1 ? "今月・来月" : `今月〜${m}か月後`);
//   かけるリスト（＝配るリスト）の条件の文。cfg＝流れの設定（cleanCfg の形）。
//   key＝1行に出す主な条件（数の入った条件）／groups＝外す条件の全部（3つのまとまりごと）
export function allocRules(cfg) {
  const c = cfg || cleanCfg({}), kp = c.kp, on = (g, k) => !!((c[g] || {})[k]);
  const key = [];
  if (on("call", "recent")) { const wt = WHEN_TXT(kp.whenM);
    key.push({ k: "recent", t: `最終架電から${kp.recentDays}日以上・断られた会社は${OUT_DAYS}日以上${wt ? `（検討時期が${wt}なら直近でも）` : ""}`, d: `最後にかけてから${kp.recentDays}日たっていない会社と、担当者のお断り・受付ブロックから${OUT_DAYS}日たっていない会社は外します。一度もかけていない会社は入ります。${wt ? `検討時期が${wt}の会社は、直近にかけていても入れます` : ""}` }); }
  if (on("out", "hiresMin")) key.push({ k: "hires", t: `採用目標${kp.hires}名以上`, d: "はっきり少ない会社だけ外します。分からない会社は入ります" });
  if (on("call", "eout")) key.push({ k: "emp", t: "従業員100名以上", d: "リスト管理の従業員数で99人以下の会社を外します" });
  if (on("out", "noShinsotsu")) key.push({ k: "newgrad", t: "新卒採用あり", d: "高卒だけ・中途だけと分かっている会社を外します。分からない会社は入ります" });
  //   必須の証拠（2026-12-11 福井さん。server/mcmust.js）：分からない会社も外す
  if (process.env.MC_MUST_OFF !== "1") {
    if (on("call", "evGrad")) key.push({ k: "evGrad", t: "新卒媒体に掲載（証拠あり・必須）", d: "新卒媒体の掲載企業の一覧かマイナビの調べで、掲載が確かめられた会社だけ入ります（媒体の URL が証拠）" });
    if (on("call", "evEmp")) key.push({ k: "evEmp", t: "従業員100名以上（証拠あり・必須）", d: "リスト管理の従業員数・夜の調べ（gBizINFO・公式サイトなど）・企業調査のどれかで100名以上と確かめられた会社だけ入ります" });
    if (on("call", "rej30")) key.push({ k: "rej30", t: "直近30日に断られていない", d: "MOCHICALL の架電記録（担当者のお断り・受付での断り）と BALES の最終架電結果で、30日以内に断られた会社を外します" });
  }
  key.push({ k: "free", t: "だれの持ちでもない会社を配る", d: "ほかの人の担当・BALES の所有者がほかの人の会社は配りません" });
  const lab = (r) => (r.k === "recent" ? `最終架電から${kp.recentDays}日以内・断られてから${OUT_DAYS}日以内${WHEN_TXT(kp.whenM) ? `（検討時期が${WHEN_TXT(kp.whenM)}は除く）` : ""}` : r.k === "hiresMin" ? `採用目標${kp.hires}名未満` : r.label);
  const groups = Object.entries(KAKE_GROUPS).map(([g, label]) => ({ g, label,
    on: KAKE_RULES.filter((x) => x.g === g && (x.lock || on(g, x.k))).map(lab), off: KAKE_RULES.filter((x) => x.g === g && !(x.lock || on(g, x.k))).map(lab) }));
  return { key, groups };
}
//   接続率のかたまり（リードソース×ホット度）。主のリストの最後の架電結果で数え、件数の少ないかたまりは全体の率に寄せる。15分覚える
let _connMemo = null;
async function connRates(listKey) {
  if (_connMemo && _connMemo.k === listKey && Date.now() - _connMemo.at < 15 * 60e3) return _connMemo.fn;
  const CR = "COALESCE(r.data->>'callResult','')";
  const rows = (await P().query(`SELECT COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS ls, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS hot,
      count(*) FILTER (WHERE ${CR} <> '')::int AS called, count(*) FILTER (WHERE ${CR} ~ 'アポ' OR (${CR} !~ '${MC_CONN_NO}' AND ${CR} ~ '${MC_CONN_YES}'))::int AS conn
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at WHERE r.list_key = $1 GROUP BY 1, 2`, [listKey])).rows;
  const all = rows.reduce((t, x) => [t[0] + x.conn, t[1] + x.called], [0, 0]), base = all[1] ? all[0] / all[1] : 0.1, K = 30;
  const m = new Map(rows.map((x) => [`${x.ls}|${x.hot}`, (x.conn + K * base) / (x.called + K)]));
  const fn = (ls, hot) => m.get(`${ls}|${hot}`) ?? base;
  _connMemo = { k: listKey, at: Date.now(), fn };
  return fn;
}
// 下見の速さ（2026-12-08 福井さん「下見が時間かかりすぎている」）：
//   下見の時間のほとんどは、選んだ人ごとに今日の分の作り方を試しに回す mcHoldPeek（今の持ち＝before と、配った後＝after の2回）だった。
//   ・今の持ちは2分だけ覚える（チェックの付け外しで下見し直すたびに数え直さない）。確定・取り消しのあとは忘れる
//   ・配った後は数え直さず「今の持ち＋足す件数」で出す（配った後の今日の分の内訳は、確定のときに作り直すので下見では出さない）
//   ・今の持ちは3人ずつ同時に数える
const _peekMemo = new Map();
const PEEK_TTL = 2 * 60e3;
function peekForget() { _peekMemo.clear(); }
async function peekNow(bm, owner) {
  const k = `${bm.listKey}|${bm.col}|${owner}`, c = _peekMemo.get(k);
  if (c && Date.now() - c.at < PEEK_TTL) return c.v;
  const v = await mcHoldPeek(bm.listKey, bm.col, owner).catch(() => null);
  if (v) _peekMemo.set(k, { at: Date.now(), v });
  return v;
}
async function eachLimit(arr, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, arr.length) }, async () => { while (i < arr.length) { const x = arr[i++]; await fn(x); } }));
}
const _plans = new Map();   // 下見の印 → 案（15分。確定は下見を見た案だけ＝見ていない中身を配らない）
const _pushPlans = new Map();   // グループを今日かけるリストに入れる下見（同じく15分・確定は1回）
export function registerMcFlow(app, deps) {
  const { adminOnly, guard, isAdmin, me } = deps;
  setFlowRefresher((why) => flowRun(why, deps));

  // 流れ7段の件数（段ごとの件数・落ちた件数・理由の上位）
  app.get("/api/mccall/flow", guard(async (req, res) => {
    const S = await snap(deps, req.query.fresh === "1");
    const { cfg, by, at } = await loadCfg();
    const admin = !!isAdmin(req);
    res.json({ ok: true, at: S.at, total: S.total, uni: S.items.length, steps: stepsOf(S.items), defs: defsOf(cfg), admin, cfgErr: S.cfgErr || "",
      ...(admin ? { cfg, cfgBy: by, cfgAt: at, def: cleanCfg(ICP_DEFAULT), fields: FIELDS, kakeRules: KAKE_RULES, kakeGroups: KAKE_GROUPS, attrLabel: ATTR_LABEL, attrValues: ATTR_VALUES } : {}) });
  }));
  // 条件を書き直している途中の件数（保存しない）。条件が読めなければ 400 でどこが悪いかを返す
  app.post("/api/mccall/flow/test", adminOnly(async (req, res) => {
    const cfg = cleanCfg((req.body || {}).cfg || {});
    let fn; try { fn = compileCond(cfg.cond).fn; } catch (e) { return res.status(400).json({ error: e.message }); }
    const S = await snap(deps);
    const items = restage(S.items, cfg, fn);
    const hit = items.filter((x) => x.st >= 6).sort((a, b) => (b.ap ?? -1) - (a.ap ?? -1));
    res.json({ ok: true, n: hit.length, of: items.filter((x) => x.st >= 5).length, steps: stepsOf(items), sample: hit.slice(0, 8).map((x) => ({ company: x.cn, icp: x.icp ? x.icp.s : null, band: x.icp ? x.icp.band : "", apo: x.ap })) });
  }));
  // 設定を保存して数え直す（その場で覚えている行の段を直し、表は裏で入れ替える）
  app.put("/api/mccall/flow/cfg", adminOnly(async (req, res) => {
    await ensure();
    const cfg = cleanCfg((req.body || {}).cfg || {});
    try { compileCond(cfg.cond); } catch (e) { return res.status(400).json({ error: `アポ獲得条件が読めません：${e.message}` }); }
    const cur = await loadCfg(true);
    await P().query(`INSERT INTO mc_flow_cfg (id, cfg, prev, by_user, at) VALUES (1, $1, $2, $3, now()) ON CONFLICT (id) DO UPDATE SET prev = mc_flow_cfg.cfg, cfg = EXCLUDED.cfg, by_user = EXCLUDED.by_user, at = now()`,
      [JSON.stringify(cfg), JSON.stringify(cur.cfg), me(req)]);
    await loadCfg(true);
    mustOnReset();   // 必須の証拠のオン・オフを、今日の分の補充にもすぐ効かせる（server/mcmust.js は1分覚えている）
    console.log(`[mc-flow] 流れの設定を保存しました by ${me(req)}`);
    if (_snap) _snap = { ..._snap, items: restage(_snap.items, cfg, compileCond(cfg.cond).fn), cfgErr: "" };
    flowRun("設定を保存したとき", deps).catch((e) => console.warn("[mc-flow] 保存のあとの数え直しに失敗しました", e.message));
    res.json({ ok: true, cfg, steps: _snap ? stepsOf(_snap.items) : [] });
  }));

  // ---- 割り振り ----
  async function preview(req) {
    const b = req.body || {};
    const T0 = Date.now(), ms = {}; let t0 = T0; const lap = (k) => { const n = Date.now(); ms[k] = n - t0; t0 = n; };   // 段ごとの時間（下見が遅いときにどこが重いかを見る）
    const how = b.how === "even" ? "even" : "fill";
    const { people: all, bm } = await insidePeople(deps);
    if (!bm) throw Object.assign(new Error("リスト管理の主のリストがありません。BALES から取り込んでから配ってください"), { code: 400 });
    const choose = b.choose === true;
    //   配る条件＝架けるリストの条件（2026-12-09 統合）。配る直前にも、最近かけた・採用人数・従業員・新卒を今のデータで見直す
    const FC = choose ? (await loadCfg()).cfg : null;
    const A = choose ? { whenM: FC.kp.whenM, hires: FC.out.hiresMin ? FC.kp.hires : 0, emp: FC.call.eout ? 100 : 0, newgrad: !!FC.out.noShinsotsu } : null;
    //   画面から日数を送られても使わない（2026-12-14。かけるリストの条件と別の日数で配ると、配った会社がかけるリストの外になるため）
    const recentDays = choose ? Math.max(0, Math.min(PICK_RECENT_MAX, parseInt(FC.call.recent ? FC.kp.recentDays : 0, 10) || 0)) : 0;
    //   メンバーを選んで配るときは、選んだ人だけ（だれも選んでいなければだれにも配らない。全員に配ってしまわないように）
    const pick = Array.isArray(b.people) && b.people.length ? new Set(b.people.map((x) => String(x).toLowerCase())) : choose ? new Set() : null;
    const people = all.filter((p) => p.ok && (!pick || pick.has(p.email)));
    lap("people");
    const { pairs, label } = await candidatesOf(b.src || {}, deps); lap("cand");
    const rows = await rowsNow(pairs, { when: recentDays && A.whenM >= 0 ? A.whenM : null }); lap("rows");
    const idx = await mcBalesOwnerIndex(bm.listKey, bm.col).catch(() => null); lap("owner");
    if (!idx) throw Object.assign(new Error("BALES の所有者を読めませんでした。ほかの人の会社を配らないよう、いまは配れません。少し待ってからもう一度下見してください"), { code: 503 });
    const skip = { assigned: 0, notCallable: 0, recent: 0, missing: Math.max(0, pairs.length - rows.length) }, keep = { when: 0 };
    const recentFrom = recentDays ? Date.now() - recentDays * 86400e3 : 0;
    const cr = choose ? await connRates(bm.listKey).catch(() => null) : null;
    const free = [];
    for (const r of rows) {
      const asg = assignedName(r.assign_name);
      if (asg || r.hof) { skip.assigned++; continue; }
      //   ナーチャリング（追いかけを含む）で MOCHICALL のだれかが持っている会社は配らない（2026-12-10 福井さん「リストシャッフル時にナーチャリングのものははがさない」）
      if (r.nh) { skip.nurture = (skip.nurture || 0) + 1; continue; }
      if (!(Number(r.st) >= FLOW_KAKERU)) { skip.notCallable++; continue; }
      const lastAt = Math.max(Date.parse(r.lca || "") || 0, r.mla ? new Date(r.mla).getTime() : 0);
      if (recentFrom && lastAt >= recentFrom) {
        if (r.wnow) keep.when++;   // 検討時期が今月・来月なら、直近にかけていても配る（取りこぼさないため）
        else { skip.recent++; continue; }
      }
      free.push({ l: r.l, k: r.k, p: r.apo_p != null ? Number(r.apo_p) : null, icp: r.icp != null ? Number(r.icp) : null, cr: cr ? cr(r.ls, Number(r.hot)) : null, ls: r.ls || "-", pl: !!r.pl, cn: r.cn || r.cn2 || "", lid: r.lid || "", prevName: r.assign_name, prevEmail: r.assign_email });
    }
    //   ICP 条件（2026-12-09 福井さん）：架けるリストの「採用目標が少ない」「従業員99人以下」「新卒採用が無い」を、配る直前に企業調査・Web 調べ・人が選んだ値まで含めて見直す。はっきり外れる会社は配らない。分からない会社は外さない
    //   メンバーを選んで配るときだけ（b.icp が false なら使わない）。読めなかったときは何も外さない
    if (choose && b.icp !== false && free.length && (A.hires > 0 || A.emp > 0 || A.newgrad)) {
      const ic = await import("./mccuts.js").then((m) => m.icpVerdict(free.map((x) => [x.l, x.k]), A.hires, A.emp, A.newgrad)).catch(() => new Map());
      skip.icp = 0; skip.icpUnk = 0;
      for (let i = free.length - 1; i >= 0; i--) { const v = ic.get(`${free[i].l}\t${free[i].k}`); if (v === "ng") { free.splice(i, 1); skip.icp++; } else if (v === "unk" || v == null) skip.icpUnk++; }
    }
    //   必須の証拠（2026-12-11 福井さん。server/mcmust.js）：配る直前に今のデータで見直す（流れの数え直しは数時間前のことがあるため）。
    //   証拠がそろわない会社は配らない。読めなかったときは1件も配らない（必須の条件なので、確かめられないまま配らない）
    if (free.length && (await mustOn(P()))) {
      const mu = await mustCheck(P(), free.map((x) => ({ l: x.l, k: x.k })), { humanWhy: WHY_HUMAN });
      skip.must = 0;
      if (!mu) { skip.must = free.length; skip.mustErr = 1; free.length = 0; }
      else for (let i = free.length - 1; i >= 0; i--) { const v = mu.get(`${free[i].l}|${free[i].k}`); if (!v || !v.ok) { free.splice(i, 1); skip.must++; } }
    }
    //   BALES の所有者（会社・SF リードで見る）がほかの人なら、その人には配らない。所有者が本人なら本人だけに配る
    const ownerOk = (r, p) => !mcOwnedByOther(idx, p.owner, { src: "bales", src_key: `${r.l}|${r.k}`, company: r.cn, sf_lead_id: r.lid });
    lap("free");
    await eachLimit(people, 3, async (p) => { const i0 = await peekNow(bm, p.owner); p.hold0 = holdUseOf(i0); p.i0 = i0; });
    lap("before");
    const { got, skip: sk } = planOf(free, people, { how, ownerOk, conn: choose, noCap: true });   // 持ちの件数の上限は無い（2026-12-08 に強制をやめ、2026-12-10 に上限そのものをなくした）
    lap("plan");
    Object.assign(skip, sk);
    const per = [];
    for (const p of all) {
      const add = p.ok && got.has(p.owner) ? got.get(p.owner) : [];
      const sel = people.includes(p);
      const view = (i) => (i ? { hold: holdUseOf(i), all: Number(i.hold || 0), n: Number(i.n || 0), cats: i.cats || [0, 0, 0], ap_n: Number(i.ap_n || 0), ap_sum: Number(i.ap_sum || 0), flow: i.flow || null } : null);
      const v0 = view(p.i0), v1 = v0 && add.length ? { ...v0, hold: v0.hold + add.length, all: v0.all + add.length, est: true } : v0;
      per.push({ email: p.email, name: p.name, team: p.team, owner: p.owner, ok: p.ok, why: p.why, sel, add: add.length, before: v0, after: v1, addAp: add.reduce((t, x) => t + (x.p || 0), 0), addApN: add.filter((x) => x.p != null).length });
    }
    lap("after");
    const plan = [];
    for (const p of people) for (const x of got.get(p.owner) || []) plan.push({ l: x.l, k: x.k, to: p.owner, email: p.email, pn: x.prevName || null, pe: x.prevEmail || null });
    const token = crypto.randomBytes(12).toString("hex");
    for (const [t, v] of _plans) if (Date.now() - v.at > 15 * 60e3) _plans.delete(t);
    //   記録に残す src：グループのときはグループの番号（グループのカードに「前回の割り振り」を出すため）
    const g = b.src && b.src.group != null && b.src.group !== "" ? parseInt(b.src.group, 10) : null;
    _plans.set(token, { at: Date.now(), by: me(req), plan, per, src: { ...(b.src || {}), ...(g > 0 ? { group: String(g) } : {}), label, ...(choose ? { choose: true, recentDays, kp: FC.kp } : {}) }, how, choose });
    ms.total = Date.now() - T0;
    console.log(`[mc-flow] 割り振りの下見 ${ms.total}ms（${Object.entries(ms).filter(([k]) => k !== "total").map(([k, v]) => `${k} ${v}`).join("・")}）候補 ${pairs.length}件・選んだ ${people.length}人`);
    return { ok: true, ms, token, label, how, cap: 0, choose, recentDays, recentMax: PICK_RECENT_MAX, rules: choose ? allocRules(FC) : null, cand: pairs.length, free: free.length, placed: plan.length, skip, keep, per };
  }
  app.post("/api/mccall/flow/assign/preview", adminOnly(async (req, res) => {
    try { res.json(await preview(req)); } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
  }));
  // 確定（1回だけ）：下見を見た案だけを配る。配る直前に、ほかで割り振られていないかをもう一度見る
  app.post("/api/mccall/flow/assign/run", adminOnly(async (req, res) => {
    await ensure();
    const token = String((req.body || {}).token || ""), pl = _plans.get(token);
    if (!pl) return res.status(409).json({ error: "下見が古くなったか、もう確定しています。もう一度「下見」してから確定してください" });
    _plans.delete(token);
    const now = await rowsNow(pl.plan.map((x) => [x.l, x.k]));
    const freeNow = new Set(now.filter((r) => !assignedName(r.assign_name) && !r.hof && !r.nh).map((r) => `${r.l}\t${r.k}`));
    const items = pl.plan.filter((x) => freeNow.has(`${x.l}\t${x.k}`));
    const byTo = new Map(); for (const x of items) { const a = byTo.get(x.to) || { email: x.email, items: [] }; a.items.push(x); byTo.set(x.to, a); }
    const per = [], notified = {};
    for (const [to, a] of byTo) {
      const r = await mcBalesHandoff(a.items.map((x) => ({ l: x.l, k: x.k })), to, { email: a.email, by: me(req), cap: false, stage: "flow-assign" });   // 関所で弾いた会社は refused（2026-12-15）   // 配る前に1人300件で割っているので、ここでは数え直さない
      per.push({ to, email: a.email, n: r.n, today: r.today, refused: (r.refused || []).length });
    }
    mcOwnerIndexReset(); peekForget(); import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    //   メンバーを選んで配ったときは、その人たちの今日の分を作り直す（今日かけるリストも均等にする。もうかけた会社は残す。まだ作っていない人は開いたときに作られる）
    if (pl.choose) {
      const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
      if (bm) for (const x of per) {
        const t = await mcGrpPushRebuild(bm.listKey, bm.col, x.to).catch((e) => { console.warn(`[mc-flow] ${x.to} のかけるリストを作り直せませんでした`, e.message); return null; });
        if (t) x.todayN = t.n;
      }
    }
    const id = (await P().query(`INSERT INTO mc_flow_batches (by_user, src, items, per) VALUES ($1, $2, $3, $4) RETURNING id`, [me(req), JSON.stringify(pl.src), JSON.stringify(items), JSON.stringify(per)])).rows[0].id;
    // 配った人に知らせる（Chat）。届かなくても配ったことは取り消さない
    for (const x of per) {
      const pv = pl.per.find((p) => p.owner === x.to), after = pv && pv.after ? pv.after.hold : null;
      const text = [`📋 *リードを配りました（MOCHICALL）*`, `あなたの持ちに ${x.n}件を足しました${after != null ? `（持ち ${after}件）` : ""}。`,
        x.todayN != null ? `かけるリストを作り直しました（${x.todayN}件）。` : x.today ? `かけるリストにも ${x.today}件を足しています。` : "明日の朝から、毎日のかけるリストに入ります。", `配った人：${me(req)}`].join("\n");
      const r = await notifyPerson(x.email, text).catch((e) => ({ ok: false, reason: e.message }));
      notified[x.email] = r && r.ok ? "ok" : (r && (r.reason || (r.skipped && "送らない設定"))) || "送れませんでした";
    }
    await P().query(`UPDATE mc_flow_batches SET notified = $2 WHERE id = $1`, [id, JSON.stringify(notified)]);
    console.log(`[mc-flow] 割り振りを確定しました #${id}：${items.length}件（${per.map((x) => `${x.to} ${x.n}`).join("・")}）by ${me(req)}`);
    res.json({ ok: true, id, n: items.length, gone: pl.plan.length - items.length, per, notified });
  }));
  // 直前の割り振りを取り消す（1回だけ・いちばん新しい割り振りだけ）。配った会社の担当を前に戻し、今日の分からも外す（まだかけていない会社だけ）
  app.post("/api/mccall/flow/assign/undo", adminOnly(async (req, res) => {
    await ensure();
    const id = parseInt((req.body || {}).id, 10);
    const last = (await P().query(`SELECT id, items, per, undone_at, at FROM mc_flow_batches ORDER BY id DESC LIMIT 1`)).rows[0];
    if (!last || last.id !== id) return res.status(409).json({ error: "取り消せるのは、いちばん新しい割り振りだけです。画面を読み直してください" });
    if (last.undone_at) return res.status(409).json({ error: "この割り振りはもう取り消しています" });
    const items = Array.isArray(last.items) ? last.items : [];
    const L = items.map((x) => x.l), K = items.map((x) => x.k), T = items.map((x) => x.to), PN = items.map((x) => x.pn), PE = items.map((x) => x.pe);
    const c = await P().connect(); let back = 0;
    try {
      await c.query("BEGIN");
      // 担当が配ったときのまま（その人）のものだけ戻す。そのあと手で付け替えたものは触らない
      back = (await c.query(`UPDATE mochica_bales_rows r SET assign_name = u.pn, assign_email = u.pe FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS u(l, k, t, pn, pe)
        WHERE r.list_key = u.l AND r.row_key = u.k AND r.assign_name = u.t`, [L, K, T, PN, PE])).rowCount;
      //   配った会社は配る直前に「だれの持ちでもない」を確かめているので、その人あての追加の印はこの割り振りで付けたもの
      await c.query(`DELETE FROM mochica_bales_handoff h USING unnest($1::text[], $2::text[], $3::text[]) AS u(l, k, t) WHERE h.list_key = u.l AND h.row_key = u.k AND h.member = u.t`, [L, K, T]);
      // 今日の分（保存してある今日の100件）から外す
      const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
      const drop = new Set(items.map((x) => `${x.l}\t${x.k}`));
      for (const t of (await c.query(`SELECT list_key, owner_key, keys, ext FROM mochica_bales_today WHERE day = $1`, [day]).catch(() => ({ rows: [] }))).rows) {
        const keys = Array.isArray(t.keys) ? t.keys : [], ext = Array.isArray(t.ext) ? t.ext : [];
        const k2 = keys.filter((k) => !drop.has(`${t.list_key}\t${k}`)), e2 = ext.filter((x) => !drop.has(`${x[0]}\t${x[1]}`));
        if (k2.length !== keys.length || e2.length !== ext.length) await c.query(`UPDATE mochica_bales_today SET keys = $4, ext = $5 WHERE list_key = $1 AND owner_key = $2 AND day = $3`, [t.list_key, t.owner_key, day, JSON.stringify(k2), JSON.stringify(e2)]);
      }
      // MOCHICALL の「かける」に今日の分として入っていたら外す（もうかけた会社・掛け直しの予定は触らない）
      await c.query(`UPDATE mc_call_leads SET today_day = NULL WHERE src = 'bales' AND src_key = ANY($1::text[]) AND today_day IS NOT NULL AND last_at IS NULL AND next_at IS NULL`, [items.map((x) => `${x.l}|${x.k}`)]);
      await c.query(`UPDATE mc_flow_batches SET undone_at = now(), undone_by = $2, undo = $3 WHERE id = $1`, [id, me(req), JSON.stringify({ back })]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    mcOwnerIndexReset(); peekForget(); import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    for (const p of Array.isArray(last.per) ? last.per : []) if (p.email) notifyPerson(p.email, `↩️ *さきほどのリードの割り振りを取り消しました（MOCHICALL）*\n足した ${p.n}件は、あなたの持ちから外れます。`).catch(() => {});
    console.log(`[mc-flow] 割り振り #${id} を取り消しました：${back}件を前の担当に戻した by ${me(req)}`);
    res.json({ ok: true, id, back, n: items.length });
  }));
  // ---- グループを今日かけるリストに入れる（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る仕組み」）----
  //   所有者が選んだ人に入っている会社は、所有者を変えずにその人の今日の分へ。
  //   2026-12-02 福井さん「配られるリードが少なすぎる。すでに設定されている今日かけるリストを上書きする形ですべて配って」：
  //   それ以外の会社（所有者がいない・所有者が選んだ人の中にいない）は全部、選んだ人に同じ件数ずつ配る（アポ確率の高い順に折り返して。持ちの300件の空きは見ない）。
  //   所有者がほかの人の会社は kinbot の担当を付け替える（BALES の所有者は変えない）。前は所有者がほかの人の会社を入れず、300件の空きでも止めていたため、
  //   692件のグループで58件しか入らなかった。今日の分はグループの会社で上書きする（件数の上限なし。db.js mcTodayHold）。かけ終わるまで毎朝つづく。
  //   下見では各人の持ちを数えない（本番で1人ずつ数えると数分かかり、空きも見なくなったため）
  async function pushPreview(req) {
    const b = req.body || {};
    const gid = parseInt(b.group, 10);
    if (!(gid > 0)) throw Object.assign(new Error("グループを選んでください"), { code: 400 });
    const { people: all, bm } = await insidePeople(deps);
    if (!bm) throw Object.assign(new Error("リスト管理の主のリストがありません。BALES から取り込んでから入れてください"), { code: 400 });
    const pick = Array.isArray(b.people) && b.people.length ? new Set(b.people.map((x) => String(x).toLowerCase())) : null;
    const people = all.filter((p) => p.ok && (!pick || pick.has(p.email)));
    const { pairs, label } = await candidatesOf({ group: gid, uni: b.uni === true }, deps);
    const { groupRepo } = await import("./mccuts.js");
    const grp = await groupRepo.find(gid);
    const rows = await rowsNow(pairs);
    const idx = await mcBalesOwnerIndex(bm.listKey, bm.col).catch(() => null);
    if (!idx) throw Object.assign(new Error("リードの所有者を読めませんでした。ほかの人の会社を入れないよう、いまは入れられません。少し待ってからもう一度下見してください"), { code: 503 });
    const skip = { notCallable: 0, nurture: 0, missing: Math.max(0, pairs.length - rows.length) }, whyN = new Map();   // whyN＝かけるリストの条件で外れた理由ごとの件数（なぜ少ないかを下見で分かるように。2026-12-22）
    const byMail = new Map(people.map((p) => [String(p.email || "").toLowerCase(), p]));
    const byName = new Map(people.map((p) => [fold(p.owner), p]));
    const own = new Map(people.map((p) => [p.owner, []])), free = [], others = new Map();
    for (const r of rows) {
      if (!(Number(r.st) >= FLOW_KAKERU)) { skip.notCallable++; const w = r.fdrop || "まだ判定していない"; whyN.set(w, (whyN.get(w) || 0) + 1); continue; }
      //   ナーチャリング（追いかけを含む）で MOCHICALL のだれかが持っている会社は、その人のまま（2026-12-10 福井さん）。
      //   持っている人が選んだ人の中にいれば、その人の分として入れる。いなければ入れない（ほかの人へはがさない）
      const nh = r.nh ? byMail.get(String(r.nh)) : null;
      if (r.nh && !nh) { skip.nurture++; continue; }
      //   pa・ph＝下見のときの kinbot の担当・渡した印（確定の直前に、下見のあとで変わっていないかを見るため）
      const x = { l: r.l, k: r.k, p: r.apo_p != null ? Number(r.apo_p) : null, icp: r.icp != null ? Number(r.icp) : null,
        pa: assignedName(r.assign_name), ph: r.hof || "" };
      const o = ownerOf(r, idx);
      const p = nh || (o && o !== "?" ? byName.get(fold(o)) : null);
      if (p) { own.get(p.owner).push(x); continue; }
      if (o) { const w = o === "?" ? "（複数の人）" : o; x.from = o === "?" ? "" : o; others.set(w, (others.get(w) || 0) + 1); }
      free.push(x);
    }
    const { got } = planOf(free, people, { how: "even", noCap: true });
    const per = all.map((p) => {
      const sel = people.includes(p), o = sel ? own.get(p.owner).length : 0, a = sel && got.has(p.owner) ? got.get(p.owner).length : 0;
      return { email: p.email, name: p.name, team: p.team, owner: p.owner, ok: p.ok, why: p.why, sel, own: o, add: a, total: o + a };
    });
    const plan = [];
    for (const p of people) {
      for (const x of own.get(p.owner)) plan.push({ l: x.l, k: x.k, member: p.owner, email: p.email, owned: true });
      for (const x of got.get(p.owner) || []) plan.push({ l: x.l, k: x.k, member: p.owner, email: p.email, owned: false, pa: x.pa, ph: x.ph, from: x.from || "" });
    }
    const token = crypto.randomBytes(12).toString("hex");
    for (const [t, v] of _pushPlans) if (Date.now() - v.at > 15 * 60e3) _pushPlans.delete(t);
    _pushPlans.set(token, { at: Date.now(), by: me(req), plan, gid, name: grp ? grp.name : `グループ ${gid}` });
    const live = (await mcGrpPushList().catch(() => [])).find((x) => x.group_id === gid && !x.stop_at) || null;
    return { ok: true, token, label, name: grp ? grp.name : "", cand: pairs.length, free: free.length, placed: plan.length,
      own: plan.filter((x) => x.owned).length, give: plan.filter((x) => !x.owned).length,
      reown: [...others.values()].reduce((a, n) => a + n, 0), others: [...others].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([who, n]) => ({ who, n })),
      live: live ? { id: live.id, n: live.n, at: live.at } : null, skip, why: [...whyN].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([why, n]) => ({ why, n })), per };
  }
  app.post("/api/mccall/flow/push/preview", adminOnly(async (req, res) => {
    try { res.json(await pushPreview(req)); } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
  }));
  // 確定（1回だけ）：下見を見た案だけを入れる。配り直す会社は、下見のあとで担当が変わっていないかを確かめる（変わっていたら入れない）。
  //   同じグループで止めていない分があれば止めて、こちらに置きかえる（入れ直し＝上書き）
  app.post("/api/mccall/flow/push/run", adminOnly(async (req, res) => {
    const token = String((req.body || {}).token || ""), pl = _pushPlans.get(token);
    if (!pl) return res.status(409).json({ error: "下見が古くなったか、もう確定しています。もう一度「下見」してから確定してください" });
    _pushPlans.delete(token);
    const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
    if (!bm) return res.status(400).json({ error: "リスト管理の主のリストを読めませんでした。少し待ってから、もう一度下見してください" });
    const gv = pl.plan.filter((x) => !x.owned);
    const now = new Map((await rowsNow(gv.map((x) => [x.l, x.k]))).map((r) => [`${r.l}\t${r.k}`, r]));
    const same = (x) => { const r = now.get(`${x.l}\t${x.k}`); return !!r && !r.nh && assignedName(r.assign_name) === x.pa && (r.hof || "") === x.ph; };
    const items = [...pl.plan.filter((x) => x.owned), ...gv.filter(same)];
    const byTo = new Map();
    for (const x of items) { const a = byTo.get(x.member) || { email: x.email, own: 0, give: [] }; if (x.owned) a.own++; else a.give.push({ l: x.l, k: x.k }); byTo.set(x.member, a); }
    const refusedBy = {};   // 関所で弾いた会社の数（人ごと。2026-12-15）
    for (const [to, a] of byTo) if (a.give.length) { const h = await mcBalesHandoff(a.give, to, { email: a.email, by: me(req), cap: false, stage: "group-push" }); if ((h.refused || []).length) refusedBy[to] = h.refused.length; }   // すべて配る（300件の空きは見ない）
    const per = [...byTo].map(([to, a]) => ({ member: to, email: a.email, own: a.own, give: a.give.length, refused: refusedBy[to] || 0 }));
    //   同じグループで止めていない分は止める（入れ直し）。その人たちの今日の分も作り直す
    const prevMem = new Set();
    for (const p of (await mcGrpPushList().catch(() => [])).filter((x) => x.group_id === pl.gid && !x.stop_at)) {
      const m = await mcGrpPushStop(p.id, `入れ直し（${me(req)}）`).catch(() => null); for (const x of m || []) prevMem.add(x);
    }
    const id = await mcGrpPushSave({ groupId: pl.gid, name: pl.name, by: me(req), per, rows: items });
    mcOwnerIndexReset(); peekForget(); import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    const moved = new Map();
    for (const x of items) if (!x.owned) { const f = x.pa || x.ph || x.from || ""; if (f && fold(f) !== fold(x.member)) moved.set(f, (moved.get(f) || 0) + 1); }
    const by = me(req);
    console.log(`[mc-flow] グループ「${pl.name}」をかけるリストに入れました（上書き）#${id}：${items.length}件（${per.map((x) => `${x.member} ${x.own}+${x.give}`).join("・")}・付け替え ${[...moved].map(([f, n]) => `${f} ${n}`).join("・") || "なし"}）by ${by}`);
    //   ここで返す（2026-12-02：7人の作り直しを待つと2分近くかかり、2回押されたり、途中の再起動で3人の分が古いまま残ったりした）。
    //   作り直しと知らせは裏で1人ずつ。裏の作り直しが途中で切れても、本人が「かける」を開いたときに今日の分を作り直す（db.js mcBalesToday）
    res.json({ ok: true, id, n: items.length, gone: pl.plan.length - items.length, per, bg: true, moved: [...moved].map(([who, n]) => ({ who, n })) });
    (async () => {
      //   今日の分をもう作ってある人は作り直す。まだの人は「かける」を開いたときに新しい作り方で作られる。
      //   担当を付け替えた前の人も作り直す（前の人の今日の分に残っていると、その人が「かける」を開いたときにリードが前の人へ戻ってしまうため）
      const redo = new Set([...prevMem, ...moved.keys()].filter((m) => !per.some((x) => fold(x.member) === fold(m))));
      for (const m of redo) await mcGrpPushRebuild(bm.listKey, bm.col, m).catch((e) => { console.warn(`[mc-flow] ${m} のかけるリストを作り直せませんでした`, e.message); return null; });
      for (const x of per) {
        const t = await mcGrpPushRebuild(bm.listKey, bm.col, x.member).catch((e) => { console.warn(`[mc-flow] ${x.member} のかけるリストを作り直せませんでした`, e.message); return null; });
        if (!x.email) continue;
        const text = [`📋 *かけるリストをグループで上書きしました（MOCHICALL）*`,
          `グループ「${pl.name}」の会社 ${x.own + x.give}件${x.give ? `（うち ${x.give}件は新しくあなたの持ちにしました）` : ""}を、かけるリストに全部入れました。`,
          `かけるリストはグループの会社が先です（グループが100件に満たなければ、残りはいつもの会社で埋めます）。かけ終わるまで毎朝つづきます。`,
          t ? `かけるリスト：${(t.keys || []).length + (t.ext || []).length}件（うちグループ ${t.grp ? t.grp.n : 0}件）` : "「かける」を開くと、かけるリストに入ります。", `入れた人：${by}`].join("\n");
        await notifyPerson(x.email, text).catch((e) => console.warn(`[mc-flow] ${x.member} に知らせられませんでした`, e.message));
      }
      //   担当を付け替えた前の人（名簿でメールの分かるインサイド）にも知らせる。届かなくても配ったことは取り消さない
      if (moved.size) {
        const ins = (await insidePeople(deps).catch(() => ({ people: [] }))).people;
        for (const [f, n] of moved) {
          const p = ins.find((y) => y.email && fold(y.owner) === fold(f)); if (!p || per.some((x) => x.email === p.email)) continue;
          notifyPerson(p.email, `↪️ *グループ「${pl.name}」の会社 ${n}件を、かけるリストに入れるためにほかのインサイドへ付け替えました（MOCHICALL）*\n付け替えた人：${by}`).catch(() => {});
        }
      }
      console.log(`[mc-flow] グループ #${id} のかけるリストの作り直しと知らせが終わりました`);
    })().catch((e) => console.warn(`[mc-flow] グループ #${id} の裏の作り直しで失敗しました（本人が開いたときに作り直します）`, e.message));
  }));
  // 止める（管理者）：次の作り直しからグループを先に入れない。今日の分を作ってある人は、いつもの選び方で作り直す。配った会社の担当はそのまま
  app.post("/api/mccall/flow/push/stop", adminOnly(async (req, res) => {
    const id = parseInt((req.body || {}).id, 10);
    const name = ((await mcGrpPushList().catch(() => [])).find((p) => p.id === id) || {}).name || "";
    const mem = await mcGrpPushStop(id, me(req));
    if (!mem) return res.status(409).json({ error: "もう止めているか、かけ終わっています。画面を読み直してください" });
    const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
    let rebuilt = 0;
    if (bm) for (const m of mem) { const t = await mcGrpPushRebuild(bm.listKey, bm.col, m).catch((e) => { console.warn(`[mc-flow] ${m} のかけるリストを作り直せませんでした`, e.message); return null; }); if (t) rebuilt++; }
    import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    const em = (await insidePeople(deps).catch(() => ({ people: [] }))).people.filter((p) => p.email && mem.some((m) => fold(m) === fold(p.owner))).map((p) => p.email);
    for (const e of em) notifyPerson(e, `↩️ *グループ${name ? `「${name}」` : ""}をかけるリストの先頭に入れるのをやめました（MOCHICALL）*\nかけるリストは、いつもの選び方に戻しています。配った会社はあなたの持ちのままです。`).catch(() => {});
    console.log(`[mc-flow] グループをかけるリストに入れるのを止めました #${id}（${mem.join("・")}）by ${me(req)}`);
    res.json({ ok: true, id, rebuilt });
  }));
  // 様子（だれでも読める）：グループのカードに「今日かけるリストで優先中・残り何件」を出す
  app.get("/api/mccall/flow/push", guard(async (req, res) => {
    if (req.query.fresh === "1") mcGrpPushReset();
    res.json({ ok: true, items: await mcGrpPushList(), admin: !!isAdmin(req) });
  }));

  app.get("/api/mccall/flow/assign/last", adminOnly(async (req, res) => {
    await ensure();
    const r = (await P().query(`SELECT id, by_user, at, src, per, notified, undone_at, undone_by, jsonb_array_length(COALESCE(items, '[]'::jsonb)) AS n FROM mc_flow_batches ORDER BY id DESC LIMIT 1`)).rows[0];
    res.json({ ok: true, last: r || null });
  }));
  // グループの会社が架けるリストのどの条件で落ちているか（読むだけ。2026-12-15 福井さん）。?group=保存したグループの番号
  app.get("/api/mccall/flow/why", adminOnly(async (req, res) => {
    //   list＝リスト管理に取り込んだリストの鍵（2026-12-18）：MOCHICALL にまだ入っていない行も含めて、取り込んだ行1件ずつを見る。
    //   rows=1 で1件ずつの一覧（rows）も返す（CSV にして、どの会社がどの条件で落ちたかを見るため）
    const listKey = String(req.query.list || "").slice(0, 200), wantRows = req.query.rows === "1";
    let leads, head;
    if (listKey) {
      const L = await listLeads(listKey);
      if (!L) return res.status(404).json({ error: "リストが見つかりません。リスト管理の鍵を確かめてください" });
      leads = L.leads; head = { list: { key: listKey, name: L.name } };
    } else {
      const { groupRepo, cutsLeads } = await import("./mccuts.js");
      const g = await groupRepo.find(req.query.group);
      if (!g) return res.status(404).json({ error: "グループが見つかりません。グループの番号を確かめてください" });
      leads = await cutsLeads(g.filters);
      head = { group: { id: g.id, name: g.name } };
    }
    const S = await snap(deps);
    const { cfg } = await loadCfg();
    const fn = condOf(cfg).fn;
    const r = await flowWhyOf(leads, S.items, cfg, fn);
    const rows = wantRows ? await flowRowsOf(leads.slice(0, 5000), S.items, cfg, fn) : undefined;
    res.json({ ...r, callable: r.ok, ok: true, ...head, rows, at: S.at });   // r.ok は入る社数（返事の ok と名前がぶつかるので callable にも入れる）
  }));
  // 渡されたリードを、取り込まずに架けるリストの条件に当てる（読むだけ。2026-12-22 福井さん）。{ leads: [{ id: SF のリード ID, company }] }
  //   数え直しは本番で数分かかり、待たせると 502 で切れる。控えが無いときは裏で数え始めて、すぐ「準備中」と返す。
  //   控えが60分より古くても数え直さずに使う（いつの数かは at で返す）
  app.post("/api/mccall/flow/judge", adminOnly(async (req, res) => {
    const leads = (req.body || {}).leads;
    if (!Array.isArray(leads) || !leads.length) return res.status(400).json({ error: "調べるリードがありません。leads に会社名か SF のリード ID を入れてください" });
    if (leads.length > JUDGE_MAX) return res.status(400).json({ error: `1回に調べられるのは ${JUDGE_MAX}件までです。分けて送ってください` });
    if (!_snap) {
      flowRun("リードの判定", deps).catch((e) => console.warn("[mc-flow] リードの判定の前の数え直しに失敗しました", e.message));
      return res.json({ ok: false, waiting: true, note: "かけるリストの判定を数え直しています。数分たってから、もう一度お試しください" });
    }
    const S = _snap, { cfg } = await loadCfg();
    res.json({ ok: true, at: S.at, ...(await flowJudge(leads, S.items, cfg, condOf(cfg).fn)) });
  }));
  // ---- 管理者の例外（2026-12-18 福井さん「マイナビ 12/22東京会場の出展企業を、アプ禁以外全件 小賀坂に」）----
  //   取り込んだリストの会社を、架けるリストの条件に関係なく架けるリストに入れる（禁止・アポ済み・商談中など FORCE_NEVER は入れない）。
  //   表に入れたあと流れを数え直すと、関所・今日の分・「かける」・配る（push）がすべて同じ判定（mc_flow_rows・mc_flow_pass）で通す。
  //   GET：表の中身。POST { list, exclude: [外す理由の文字], run }：run が無ければ下見（入れる会社・外す会社）。DELETE { list } か { ckeys }：表から消す
  app.get("/api/mccall/flow/force", adminOnly(async (req, res) => {
    await ensure();
    const r = (await P().query(`SELECT ckey, company, list_key, why, by_user, at FROM mc_flow_force ORDER BY at DESC LIMIT 5000`)).rows;
    res.json({ ok: true, n: r.length, items: r });
  }));
  app.post("/api/mccall/flow/force", adminOnly(async (req, res) => {
    await ensure();
    const b = req.body || {}, listKey = String(b.list || "").slice(0, 200);
    const exclude = (Array.isArray(b.exclude) ? b.exclude : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
    const L = listKey ? await listLeads(listKey) : null;
    if (!L) return res.status(404).json({ error: "リストが見つかりません。リスト管理の鍵（list）を確かめてください" });
    const S = await snap(deps);
    const { cfg } = await loadCfg();
    const rows = await flowRowsOf(L.leads.slice(0, 5000), S.items, cfg, condOf(cfg).fn);
    const add = [], skip = [], seen = new Set();
    for (const r of rows) {
      const ck = r.ck || "";
      const hit = (r.all || []).filter((w) => exclude.includes(w));
      const why = !ck || ck.length < 2 ? "会社名が読めない" : (r.never || []).length ? r.never.join("／") : hit.length ? hit.join("／") : r.callable && !r.fc ? "もう架けるリストに入っている" : "";
      if (why) { skip.push({ company: r.company, why }); continue; }
      if (seen.has(ck)) continue; seen.add(ck);
      add.push({ ck, company: r.company, found: r.found });
    }
    const out = { ok: true, list: { key: listKey, name: L.name }, rows: rows.length, add: add.length, already: skip.filter((x) => x.why === "もう架けるリストに入っている").length,
      skip: skip.filter((x) => x.why !== "もう架けるリストに入っている"), companies: add.map((x) => x.company), notFound: add.filter((x) => !x.found).map((x) => x.company) };
    if (!b.run) return res.json({ ...out, preview: true });
    const why = `管理者の例外：${L.name}`.slice(0, 200);
    await P().query(`INSERT INTO mc_flow_force (ckey, company, list_key, why, by_user) SELECT u.c, u.n, $3, $4, $5 FROM unnest($1::text[], $2::text[]) AS u(c, n)
      ON CONFLICT (ckey) DO UPDATE SET company = EXCLUDED.company, list_key = EXCLUDED.list_key, why = EXCLUDED.why, by_user = EXCLUDED.by_user, at = now()`,
      [add.map((x) => x.ck), add.map((x) => String(x.company).slice(0, 200)), listKey, why, me(req)]);
    console.log(`[mc-flow] 管理者の例外を足しました：${L.name} の ${add.length}社（外した ${out.skip.length}社） by ${me(req)}`);
    //   数え直しは裏で（本番で数分）。終わると関所・今日の分がこの会社を通す
    flowRun("管理者の例外を足したとき", deps).catch((e) => console.warn("[mc-flow] 例外のあとの数え直しに失敗しました", e.message));
    res.json({ ...out, saved: add.length, recount: true });
  }));
  app.delete("/api/mccall/flow/force", adminOnly(async (req, res) => {
    await ensure();
    const b = req.body || {}, listKey = String(b.list || "").slice(0, 200), ckeys = (Array.isArray(b.ckeys) ? b.ckeys : []).map(String).slice(0, 5000);
    if (!listKey && !ckeys.length) return res.status(400).json({ error: "消す対象（list か ckeys）を指定してください" });
    const r = listKey ? await P().query(`DELETE FROM mc_flow_force WHERE list_key = $1`, [listKey]) : await P().query(`DELETE FROM mc_flow_force WHERE ckey = ANY($1::text[])`, [ckeys]);
    console.log(`[mc-flow] 管理者の例外を ${r.rowCount}社 消しました by ${me(req)}`);
    flowRun("管理者の例外を消したとき", deps).catch((e) => console.warn("[mc-flow] 例外のあとの数え直しに失敗しました", e.message));
    res.json({ ok: true, removed: r.rowCount, recount: true });
  }));
  // 配る条件（だれでも読める：インターン生も自分のリストの上で「どういう会社が配られているか」を見られるように。2026-12-09 福井さん）。
  //   次に「メンバーを選んで配る」ときの条件と、いちばん新しい「メンバーを選んで配る」（取り消していないもの）の日時・件数・そのとき外した日数
  app.get("/api/mccall/flow/assign/rules", guard(async (req, res) => {
    await ensure();
    const r = (await P().query(`SELECT at, by_user, src->>'recentDays' AS rd, jsonb_array_length(COALESCE(items, '[]'::jsonb)) AS n FROM mc_flow_batches
      WHERE undone_at IS NULL AND src->>'choose' = 'true' ORDER BY id DESC LIMIT 1`)).rows[0];
    const fc = await loadCfg();
    res.json({ ok: true, rules: allocRules(fc.cfg), recentDays: fc.cfg.call.recent ? fc.cfg.kp.recentDays : 0, admin: !!isAdmin(req),
      last: r ? { at: r.at, by: String(r.by_user || "").split("@")[0], n: Number(r.n || 0), recentDays: r.rd != null ? Number(r.rd) : null } : null });
  }));
}
