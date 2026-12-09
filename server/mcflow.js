// リードの流れ7段と、絞った集合の割り振り（2026-11-29 福井さん「流れの段4〜6と割り振りを本番に作り込む」）
//
// 流れ：全件統合 → 架けるリスト → ICP スコア B 以上 → アポ獲得条件 → 割り振り済み（2026-11-30 福井さん：MQL・かけられる・ICP 該当を架けるリストにまとめた）
//   数える単位はリスト管理の行（mochica_bales_rows）。件数は統合リード（会社名・電話の末尾10けたで1件にまとめた代表の行）で出す。
//   今日の100件・手持ち300件・「かける」に入る行と同じ単位にしないと、流れの件数と配れる件数が合わないため。
//   架けるリストは、前の MQL 8つ・かけられる6つ・ICP 該当4つの外す条件から管理者が選んだもの（cfg.mql・cfg.call・cfg.out。アプローチ禁止は外せない）。判定は server/mcicp.js。
//   行ごとの段は mc_flow_rows に入れる（今日の100件の枠を決める db.js mcTodayHold と、切り口タブの「段で絞る」が読む）。
// 数え直すとき：流れの画面を開いたとき（10分ためる）・条件を保存したとき・今日の100件を作るときに6時間より古いとき。
//   新しい定期処理は足していない（費用のルール）。AI・有料のサービスは使わない（DB と Google Chat の知らせだけ）
//
// 割り振り：選んだ集合を、インサイド（ダッシュボードの名簿の8名）に配る。
//   配る前に、各人の今の持ち（300件まで）・足す件数・今日の100件の内訳・見込みアポ（アポ確率の合計）を見せ、確定は1回。
//   直前の1回だけ取り消せる。配った人に Google Chat で知らせる。
//   ほかの人の持ち（kinbot で割り振った担当・かけるリストに追加した会社）と、BALES の所有者がほかの人の会社は配らない（今の決まり）
import crypto from "node:crypto";
import { dbPool, FLOW_V, listUsers, listMembers, mcFlowBaseRows, mcBalesMqlOut, mcBalesUniEnsure, ensureMcFlowRows, setFlowRefresher, mcHoldPeek, mcBalesHandoff, BALES_PL,
  mcBalesOwnerIndex, mcOwnedByOther, mcOwnerIndexReset, HOLD_N, HOLD_ENFORCE, BALES_NONE, MC_CONN_YES, MC_CONN_NO,
  TODAY_N, normCompanyKey, mcGrpPushSave, mcGrpPushStop, mcGrpPushRebuild, mcGrpPushList, mcGrpPushReset } from "./db.js";
import { segOf } from "./mcseg.js";
import { hotLabel } from "./mcmodel_temperature.js";
import { assignedName } from "./mcmodel_owner.js";
import { prevBucket } from "./mcapo.js";
import { MQL_WHY } from "./mcmql.js";
import { WHY_HUMAN } from "./mccadence.js";
import { cleanCfg, ICP_DEFAULT, icpAttrs, stageOf, preApply, compileCond, funnelOf, FIELDS, KAKE_RULES, KAKE_GROUPS, ATTR_LABEL, ATTR_VALUES, FLOW_KAKERU, stepNo, stepOf } from "./mcicp.js";
import { teamOf, teamLabel } from "./mcteam.js";
import { MCDASH_ROSTER } from "./mcdash.js";
import { loadPeople, emailOf as rosterEmailOf } from "./mcpeople.js";
import { notifyPerson } from "./chat.js";
import { INTENT_ORDER } from "./mcxmark.js";   // インテントの帯（2026-11-30）

const P = () => dbPool();
const DAY = 86400e3;
import { nk as txt } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const firstNum = (v) => { const m = txt(v).replace(/[,，]/g, "").match(/\d+/); return m ? Number(m[0]) : null; };
const fold = (s) => String(s || "").replace(/[\s　]+/g, "");
const jst = (t) => new Date(t + 9 * 3600e3);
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
function preOf(r, mq, mc) {
  const flags = [];
  let other = "";
  if (r.ng) flags.push("ng");
  if (r.mcu) flags.push("mcu");
  //   今の定義に無い MQL の理由（夜に付け直す前の古い印など）は、前と同じくいつも外す（選べる条件に無いので、黙って通さない）
  if (mq && Array.isArray(mq.why)) for (const w of mq.why) { if (Object.hasOwn(MQL_WHY, w)) flags.push(w); else if (!other) other = String(w || "MQL 外"); }
  if (r.apo) flags.push("apo");
  if (mc && mc.done) flags.push("done");
  if (r.rej) flags.push("rej");
  if (r.arch || r.sfarch) flags.push("arch");
  if (r.eout) flags.push("eout");
  if (mc && mc.whold) flags.push("whold");
  return flags.length || other ? { flags, other } : null;
}
// 段の定義の表（2026-11-30 福井さん：デモの「段の定義」を本番に）。落ちる理由は判定の順。段の中身はいまの設定から作る（管理者が直すと変わる）
//   no は mc_flow_rows.st の番号（画面では STEPS の idx を見せる）
function defsOf(cfg) {
  const on = (r) => r.lock || !!((cfg[r.g] || {})[r.k]);
  const off = KAKE_RULES.filter((r) => !on(r));
  return [
    { no: 1, rules: [], data: "リスト管理の全取り込み（SF・BALES・CSV）。会社名の正規化と電話の末尾10けたで1社1件にまとめる" },
    { no: FLOW_KAKERU, rules: KAKE_RULES.filter(on).map((r) => r.label),
      note: `${off.length ? `外していない条件：${off.map((r) => r.label).join("・")}。` : ""}売れる形かどうか（従業員・採用人数・採用区分・業界）が分からない会社はまだ外さない`,
      data: "kinbot のアプローチ禁止の名簿・MOCHICA ユーザー／SF のアプローチ禁止・電話の除外と現アナ・電話番号・取引先の状況・リード元／リスト管理の行の印（アポ・お断り・アーカイブ・従業員数）・MOCHICALL の終わった印・ヒアリングの検討時期／業界・採用人数・従業員数・採用区分（企業調査・マイナビ・ヒアリング・SF）" },
    { no: 5, rules: [`ICP スコア${cfg.band.B}点未満`], note: `土台 ${cfg.base}点＋項目ごとの点（${cfg.w.length}行）。A＝${cfg.band.A}点〜・B＝${cfg.band.B}点〜・C＝${cfg.band.C}点〜`,
      data: Object.values(ATTR_LABEL).join("・") + "（静的な属性だけ。時期とインテントは混ぜない）" },
    { no: 6, rules: ["アポ獲得条件に当てはまらない"], cond: cfg.cond,
      data: "ホット度・最終架電の結果と日数・予算検討時期・次回アクション・リード元・失注の理由と時期・インテント・ICP スコア" },
    { no: 7, rules: ["まだ配っていない"], data: "リスト管理の割り振り（担当）・インサイドへの引き継ぎ。持ちは1人300件まで" },
  ];
}
function baseOf(r, seg, mc, now) {
  const lm = mc && mc.last_at ? new Date(mc.last_at).getTime() : NaN, le = seg.extLast ? new Date(seg.extLast).getTime() : NaN;
  let lr = null, lt = NaN;
  if (Number.isFinite(lm) && (!Number.isFinite(le) || lm >= le)) { lr = prevBucket(mc.last_outcome); lt = lm; }
  else if (Number.isFinite(le)) { lr = prevBucket(seg.extResult); lt = le; }
  const h = (mc && mc.hearing) || {};
  const nowM = jst(now).getUTCFullYear() * 12 + jst(now).getUTCMonth();
  let wm = ymNum(h.budgetWhen) ?? ymNum(h.when) ?? ymNum(seg.whenYm);
  if (wm == null) { const m = parseInt(String(h.when || "").replace(/[^0-9]/g, ""), 10); if (m >= 1 && m <= 12) wm = nowM + ((m - 1 - (nowM % 12) + 12) % 12); }
  const lost = seg.lost && typeof seg.lost === "object" ? seg.lost : null, ld = lost && lost.date ? new Date(lost.date).getTime() : NaN;
  const ap = mc && mc.apo_p != null ? Number(mc.apo_p) : r.apo_p != null ? Number(r.apo_p) : null;
  const hot = Number(r.hot) || 0;
  return {
    hot: hotLabel(hot), hot_conditions: hot,
    last_result: Number.isFinite(lt) ? (lr || "そのほか") : "未架電", days_since_call: Number.isFinite(lt) ? Math.max(0, Math.floor((now - lt) / DAY)) : null,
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
    const { whenHoldSql } = await import("./mccall.js");
    const now = Date.now(), keep = [], outL = [], outK = [], outS = [], outI = [], outB = [], outD = [], outU = [];
    let after = ["", ""], total = 0;
    for (let round = 0; round < 400; round++) {
      const rows = await mcFlowBaseRows(after, 2000, { mainKey: bm ? bm.listKey : "", col: bm ? bm.col : "" });
      if (!rows.length) break;
      after = [rows[rows.length - 1].list_key, rows[rows.length - 1].row_key];
      const keys = rows.map((r) => `${r.list_key}|${r.row_key}`);
      const mc = new Map((await P().query(`SELECT c.src_key, k.done, k.hearing, k.last_at, k.last_outcome, k.next_at, k.next_why, k.apo_p,
          k.research->>'employees' AS remp, k.xd->>'intent' AS xint, k.xd->>'intentScore' AS xints, k.research->>'headcount' AS rhc, concat_ws(' ', k.research->>'hiring', k.research->>'roles', k.research->>'media') AS rtxt,
          (${whenHoldSql("k")}) AS whold
        FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) WHERE c.src = 'bales' AND c.src_key = ANY($1::text[])`, [keys])
        .catch((e) => { console.warn("[mc-flow] MOCHICALL のリードを読めませんでした（BALES の値だけで数えます）", e.message); return { rows: [] }; })).rows.map((x) => [x.src_key, x]));
      const mq = await mcBalesMqlOut(rows).catch((e) => { console.warn("[mc-flow] MQL を判定できませんでした（外さずに数えます）", e.message); return new Map(); });
      const segs = rows.map((r) => { const d = r.d || {}, src = r.lsrc === "sf" ? "sf" : r.lsrc === "csv" ? "csv" : "bales";
        return segOf({ src, data: d, company: d.companyName || d["会社名"], phone: d.companyTel1 || d["電話"], person: d.targetName || d["担当者"], sfLead: r.sl, hotD: r.hot_d }); });
      const ck = [...new Set(segs.map((s) => s.ckey).filter(Boolean))];
      const mn = new Map(ck.length ? (await P().query(`SELECT ckey, data->>'status' AS st, data->>'plannedHires' AS ph FROM mc_mynavi WHERE ckey = ANY($1::text[])`, [ck]).catch(() => ({ rows: [] }))).rows.map((x) => [x.ckey, x]) : []);
      rows.forEach((r, i) => {
        const k = keys[i], m = mc.get(k), seg = segs[i], d = r.d || {}, y = seg.ckey ? mn.get(seg.ckey) : null, h = (m && m.hearing) || {};
        const pre = preOf(r, mq.get(k), m);
        const tg = parseInt(String(h.target || "").replace(/[^0-9]/g, ""), 10);
        const a = icpAttrs({ gyokai: seg.gyokai, source: seg.source, hires: tg > 0 ? tg : firstNum(m && m.rhc) || firstNum(y && y.ph) || firstNum(d["採用人数"]),
          empText: d.numberOfEmployees || d["従業員数"] || (m && m.remp) || "", needText: [m && m.rtxt, h.need_who, h.need && h.need.who].filter(Boolean).join(" "), mynavi: y ? y.st : null });
        const base = baseOf(r, seg, m, now);
        const s = stageOf(preApply(pre, cfg), a, cfg, cond.fn, base);
        outL.push(r.list_key); outK.push(r.row_key); outS.push(s.st); outI.push(s.icp ? s.icp.s : null); outB.push(s.icp ? s.icp.band : null); outD.push(s.drop || null); outU.push(!!r.uni);
        if (r.uni) keep.push({ l: r.list_key, k: r.row_key, pre, a, base, st: s.st, drop: s.drop, icp: s.icp, asg: r.asg || r.hof || "", bo: r.bo || "",
          cn: d.companyName || d["会社名"] || "", lid: r.sl && r.sl.id ? String(r.sl.id) : "", ap: base.apo_rate });
      });
      total += rows.length;
      if (rows.length < 2000) break;
    }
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
      await c.query(`INSERT INTO mc_flow_meta (id, made_at, n, ms, v) VALUES (1, now(), $1, $2, $3) ON CONFLICT (id) DO UPDATE SET made_at = EXCLUDED.made_at, n = EXCLUDED.n, ms = EXCLUDED.ms, v = EXCLUDED.v`, [total, Date.now() - t0, FLOW_V]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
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
  return items.map((x) => { const s = stageOf(preApply(x.pre, cfg), x.a, cfg, fn, x.base); return { ...x, st: s.st, drop: s.drop, icp: s.icp }; });
}
const stepsOf = (items) => funnelOf(items.map((x) => ({ st: x.st, drop: x.drop, asg: !!x.asg })));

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
    const { cutGroupOf } = await import("./mccuts.js");
    grp = await cutGroupOf(src.group);
    if (!grp) throw Object.assign(new Error("グループが見つかりません（消されたかもしれません）。画面を読み直してください"), { code: 404 });
  }
  const cutsF = grp ? grp.filters : src && src.cuts && typeof src.cuts === "object" ? src.cuts : null;
  if (cutsF) {
    const { cutsBalesKeys } = await import("./mccuts.js");
    const ck = await cutsBalesKeys(cutsF);
    const set = new Set(ck.map(([l, k]) => `${l}\t${k}`));
    pairs = pairs ? pairs.filter(([l, k]) => set.has(`${l}\t${k}`)) : ck;
    const what = grp ? `グループ「${grp.name}」` : "切り口の絞り込み";
    label = label ? `${label}・${what}` : `${what}（MOCHICALL に入っている会社 ${ck.length}件）`;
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
  const mcCol = WM ? `mc.mla, mc.wnow` : `(SELECT max(c.last_at) FROM mc_call_leads c WHERE c.src_key = r.list_key || '|' || r.row_key AND c.src = 'bales') AS mla`;
  const mcJoin = WM ? `LEFT JOIN LATERAL (SELECT max(c.last_at) AS mla, COALESCE(bool_or((${WM}) BETWEEN 0 AND ${wm}), false) AS wnow
        FROM mc_call_leads c WHERE c.src_key = r.list_key || '|' || r.row_key AND c.src = 'bales') mc ON true` : "";
  const out = [];
  for (let i = 0; i < pairs.length; i += 5000) {
    const ch = pairs.slice(i, i + 5000);
    out.push(...(await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.assign_name, r.assign_email, r.apo_p, r.data->>'companyName' AS cn, r.data->>'会社名' AS cn2, r.sf->'lead'->>'id' AS lid,
        (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key) AS hof, f.st, f.icp, f.band,
        r.data->>'lastCalledAt' AS lca, COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS ls, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS hot, (${BALES_PL.replace(/sf->/g, "r.sf->")}) AS pl,
        ${mcCol}
      FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
      LEFT JOIN mc_flow_rows f ON f.list_key = r.list_key AND f.row_key = r.row_key ${mcJoin}
      WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b)) AND r.dup_of IS NULL`, [ch.map((x) => x[0]), ch.map((x) => x[1])])).rows);
  }
  return out;
}
// 割り振りの案：見込みアポの高い順に、人の順番を折り返しながら1件ずつ配る（よいリードが1人に偏らない）。
//   how＝fill：1人300件までの空きに合わせる／even：同じ件数ずつ（300件を超えない分）
//   noCap：持ちの300件の空きを見ない（グループを今日かけるリストに入れるときは全部配る。2026-12-02 福井さん「すべて配って」）
//   conn：アポ確率を 0.1% きざみにそろえ、同じきざみの中は接続率（リードソース×ホット度のかたまり）の高い順にする（メンバーを選んで配るとき。2026-12-08 福井さん「接続率とアポ率が最大化するように」）
// 300件の枠に数える持ち（2026-12-08 福井さん「なんで配れないのかな」）：今日の分を作るとき（db.js mcTodayHold）と同じく、
//   今日かけられない会社（断り・次回日が先・飛ばした など＝hold_free）とグループの会社は数えない。
//   前は手持ちの全部（hold）で空きを数えていたので、枠に空きがあるのに「持ちが300件でいっぱい」になり、1件も配れなかった
export const holdUseOf = (i) => (i ? Math.max(0, Number(i.hold_use != null ? i.hold_use : i.hold || 0) - Number((i.grp && i.grp.left) || 0)) : 0);
export function planOf(rows, people, { how = "fill", ownerOk = () => true, noCap = false, conn = false } = {}) {
  const cap = new Map(people.map((p) => [p.owner, noCap ? Infinity : Math.max(0, HOLD_N - (p.hold0 || 0))]));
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
  const asg = assignedName(r.assign_name);
  if (asg) return asg;
  if (r.hof) return r.hof;
  if (r.l === idx.listKey) { const o = idx.row.get(r.k); if (o) return o; }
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
export const PICK_RECENT_DAYS = 180, PICK_RECENT_MAX = 365, PICK_WHEN_M = 1;
// 配る条件（2026-12-09 福井さん「管理者が編集できるように」）。mc_flow_cfg の id=2 の行に1つだけ持つ（id=1 は流れの設定）。
//   recentDays：最後にかけてからこの日数以内の会社は配らない（0＝見ない）／never：一度もかけていない会社も配る／
//   whenM：検討時期が今月〜whenM か月後の会社は直近でも配る（-1＝使わない）／hires・emp：採用目標・従業員数の下限（0＝見ない）／newgrad：新卒採用ありを条件にする
export const ALLOC_DEFAULT = Object.freeze({ recentDays: PICK_RECENT_DAYS, never: true, whenM: PICK_WHEN_M, hires: 6, emp: 100, newgrad: true });
export function cleanAlloc(x = {}) {
  const d = ALLOC_DEFAULT, o = x && typeof x === "object" ? x : {};
  const int = (v, a, b, dv) => { const n = Math.round(Number(v)); return v == null || v === "" || !Number.isFinite(n) ? dv : Math.min(b, Math.max(a, n)); };
  return { recentDays: int(o.recentDays, 0, PICK_RECENT_MAX, d.recentDays), never: "never" in o ? !!o.never : d.never, whenM: int(o.whenM, -1, 6, d.whenM),
    hires: int(o.hires, 0, 100, d.hires), emp: int(o.emp, 0, 10000, d.emp), newgrad: "newgrad" in o ? !!o.newgrad : d.newgrad };
}
let _alloc = null;
async function loadAlloc(force = false) {
  if (_alloc && !force) return _alloc;
  await ensure();
  const r = (await P().query(`SELECT cfg, by_user, at FROM mc_flow_cfg WHERE id=2`)).rows[0];
  _alloc = { cfg: cleanAlloc(r ? r.cfg : ALLOC_DEFAULT), by: r ? r.by_user : "", at: r ? r.at : null };
  return _alloc;
}
const WHEN_TXT = (m) => (m < 0 ? "" : m === 0 ? "今月" : m === 1 ? "今月・来月" : `今月〜${m}か月後`);
//   配る条件の文（リスト管理・自分のリスト・配る窓の上に出す。2026-12-09 福井さん「割り振りリストの条件を常に明示的に」）。
//   a＝配る条件（cleanAlloc の形）、kake＝流れの設定（架けるリストで外している条件をそのまま並べる＝「かけるリストで絞っている条件の詳細も明確に」）。
//   t＝短い見出し（カードの1行）、d＝説明（押す前の吹き出し）、sub＝中身の一覧
export function allocRules(a = ALLOC_DEFAULT, kake = null) {
  const r = [{ k: "free", t: "だれの持ちでもない", d: "ほかの人の担当・BALES の所有者がほかの人の会社は配りません" }];
  const call = { k: "call", t: "架けるリストに入っている", d: "下の「架けるリストで外している条件」のどれかに当たる会社は配りません" };
  if (kake) call.sub = Object.entries(KAKE_GROUPS).map(([g, label]) => {
    const on = KAKE_RULES.filter((x) => x.g === g && kake[g] && kake[g][x.k]);
    return { g, label, on: on.map((x) => x.label), off: KAKE_RULES.filter((x) => x.g === g && !(kake[g] && kake[g][x.k])).map((x) => x.label) };
  });
  r.push(call);
  const rd = a.recentDays, wt = WHEN_TXT(a.whenM);
  r.push(rd > 0 ? { k: "recent", t: `最終架電から${rd}日以上${a.never ? "（未架電も）" : ""}`, d: `BALES と MOCHICALL の最後の架電日で見ます。${rd}日以内にかけた会社は配りません。${a.never ? "一度もかけていない会社も配ります" : "一度もかけていない会社は配りません"}` }
    : { k: "recent", t: a.never ? "最終架電日は見ない" : "一度でもかけた会社だけ", d: a.never ? "直近にかけた会社も配ります" : "一度もかけていない会社は配りません" });
  if (wt && rd > 0) r.push({ k: "when", t: `検討時期が${wt}なら直近でも配る`, d: `架電で聞いた④選考開始時期・㉖予算検討時期（無ければ SF の検討開始時期）が${wt}の会社は、${rd}日以内にかけていても配ります` });
  const icp = [a.hires > 0 && `採用${a.hires}名以上`, a.emp > 0 && `従業員${a.emp}名以上`, a.newgrad && "新卒採用あり"].filter(Boolean);
  if (icp.length) r.push({ k: "icp", t: icp.join("・"), d: "はっきり外れる会社だけ外します。分からない会社は配ります" });
  return r;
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
    //   配る条件は管理者が画面で決めたもの（loadAlloc）。日数だけは配る窓でその回だけ変えられる
    const A = choose ? (await loadAlloc()).cfg : null;
    const recentDays = choose ? Math.max(0, Math.min(PICK_RECENT_MAX, parseInt(b.recentDays ?? A.recentDays, 10) || 0)) : 0;
    //   メンバーを選んで配るときは、選んだ人だけ（だれも選んでいなければだれにも配らない。全員に配ってしまわないように）
    const pick = Array.isArray(b.people) && b.people.length ? new Set(b.people.map((x) => String(x).toLowerCase())) : choose ? new Set() : null;
    const people = all.filter((p) => p.ok && (!pick || pick.has(p.email)));
    lap("people");
    const { pairs, label } = await candidatesOf(b.src || {}, deps); lap("cand");
    const rows = await rowsNow(pairs, { when: recentDays && A.whenM >= 0 ? A.whenM : null }); lap("rows");
    const idx = await mcBalesOwnerIndex(bm.listKey, bm.col).catch(() => null); lap("owner");
    if (!idx) throw Object.assign(new Error("BALES の所有者を読めませんでした。ほかの人の会社を配らないよう、いまは配れません。少し待ってからもう一度下見してください"), { code: 503 });
    const skip = { assigned: 0, notCallable: 0, recent: 0, never: 0, missing: Math.max(0, pairs.length - rows.length) }, keep = { when: 0 };
    const recentFrom = recentDays ? Date.now() - recentDays * 86400e3 : 0;
    const cr = choose ? await connRates(bm.listKey).catch(() => null) : null;
    const free = [];
    for (const r of rows) {
      const asg = assignedName(r.assign_name);
      if (asg || r.hof) { skip.assigned++; continue; }
      if (!(Number(r.st) >= FLOW_KAKERU)) { skip.notCallable++; continue; }
      const lastAt = Math.max(Date.parse(r.lca || "") || 0, r.mla ? new Date(r.mla).getTime() : 0);
      if (A && !A.never && !lastAt) { skip.never++; continue; }   // 一度もかけていない会社を配らない設定のとき
      if (recentFrom && lastAt >= recentFrom) {
        if (r.wnow) keep.when++;   // 検討時期が今月・来月なら、直近にかけていても配る（取りこぼさないため）
        else { skip.recent++; continue; }
      }
      free.push({ l: r.l, k: r.k, p: r.apo_p != null ? Number(r.apo_p) : null, icp: r.icp != null ? Number(r.icp) : null, cr: cr ? cr(r.ls, Number(r.hot)) : null, ls: r.ls || "-", pl: !!r.pl, cn: r.cn || r.cn2 || "", lid: r.lid || "", prevName: r.assign_name, prevEmail: r.assign_email });
    }
    //   ICP 条件（2026-12-09 福井さん）：採用目標6名以上・従業員100名以上・新卒採用あり（同日追加）に、はっきり外れる会社は配らない。分からない会社は外さない（値が埋まれば自動で効く）。
    //   メンバーを選んで配るときだけ（b.icp が false なら使わない）。読めなかったときは何も外さない
    if (choose && b.icp !== false && free.length && (A.hires > 0 || A.emp > 0 || A.newgrad)) {
      const ic = await import("./mccuts.js").then((m) => m.icpVerdict(free.map((x) => [x.l, x.k]), A.hires, A.emp, A.newgrad)).catch(() => new Map());
      skip.icp = 0; skip.icpUnk = 0;
      for (let i = free.length - 1; i >= 0; i--) { const v = ic.get(`${free[i].l}\t${free[i].k}`); if (v === "ng") { free.splice(i, 1); skip.icp++; } else if (v === "unk" || v == null) skip.icpUnk++; }
    }
    //   BALES の所有者（会社・SF リードで見る）がほかの人なら、その人には配らない。所有者が本人なら本人だけに配る
    const ownerOk = (r, p) => !mcOwnedByOther(idx, p.owner, { src: "bales", src_key: `${r.l}|${r.k}`, company: r.cn, sf_lead_id: r.lid });
    lap("free");
    await eachLimit(people, 3, async (p) => { const i0 = await peekNow(bm, p.owner); p.hold0 = holdUseOf(i0); p.i0 = i0; });
    lap("before");
    const { got, skip: sk } = planOf(free, people, { how, ownerOk, conn: choose, noCap: !HOLD_ENFORCE });   // 手持ち300件の上限は 2026-12-08 に廃止（HOLD_ENFORCE=false）。ここだけ残っていて配れなかったため、強制している間だけ空きを見る
    lap("plan");
    Object.assign(skip, sk);
    const per = [];
    for (const p of all) {
      const add = p.ok && got.has(p.owner) ? got.get(p.owner) : [];
      const sel = people.includes(p);
      const view = (i) => (i ? { hold: holdUseOf(i), all: Number(i.hold || 0), n: Number(i.n || 0), cats: i.cats || [0, 0, 0], mode: i.mode_label || "", ratio: i.ratio || [], ap_n: Number(i.ap_n || 0), ap_sum: Number(i.ap_sum || 0), flow: i.flow || null } : null);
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
    _plans.set(token, { at: Date.now(), by: me(req), plan, per, src: { ...(b.src || {}), ...(g > 0 ? { group: String(g) } : {}), label, ...(choose ? { choose: true, recentDays, alloc: A } : {}) }, how, choose });
    ms.total = Date.now() - T0;
    console.log(`[mc-flow] 割り振りの下見 ${ms.total}ms（${Object.entries(ms).filter(([k]) => k !== "total").map(([k, v]) => `${k} ${v}`).join("・")}）候補 ${pairs.length}件・選んだ ${people.length}人`);
    return { ok: true, ms, token, label, how, cap: HOLD_ENFORCE ? HOLD_N : 0, choose, recentDays, recentMax: PICK_RECENT_MAX, rules: choose ? allocRules({ ...A, recentDays }, (await loadCfg()).cfg) : null, alloc: A, cand: pairs.length, free: free.length, placed: plan.length, skip, keep, per };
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
    const freeNow = new Set(now.filter((r) => !assignedName(r.assign_name) && !r.hof).map((r) => `${r.l}\t${r.k}`));
    const items = pl.plan.filter((x) => freeNow.has(`${x.l}\t${x.k}`));
    const byTo = new Map(); for (const x of items) { const a = byTo.get(x.to) || { email: x.email, items: [] }; a.items.push(x); byTo.set(x.to, a); }
    const per = [], notified = {};
    for (const [to, a] of byTo) {
      const r = await mcBalesHandoff(a.items.map((x) => ({ l: x.l, k: x.k })), to, { email: a.email, by: me(req), cap: false });   // 配る前に1人300件で割っているので、ここでは数え直さない
      per.push({ to, email: a.email, n: r.n, today: r.today });
    }
    mcOwnerIndexReset(); peekForget(); import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    //   メンバーを選んで配ったときは、その人たちの今日の分を作り直す（今日かけるリストも均等にする。もうかけた会社は残す。まだ作っていない人は開いたときに作られる）
    if (pl.choose) {
      const bm = deps.balesMain ? await deps.balesMain().catch(() => null) : null;
      if (bm) for (const x of per) {
        const t = await mcGrpPushRebuild(bm.listKey, bm.col, x.to).catch((e) => { console.warn(`[mc-flow] ${x.to} の今日の分を作り直せませんでした`, e.message); return null; });
        if (t) x.todayN = t.n;
      }
    }
    const id = (await P().query(`INSERT INTO mc_flow_batches (by_user, src, items, per) VALUES ($1, $2, $3, $4) RETURNING id`, [me(req), JSON.stringify(pl.src), JSON.stringify(items), JSON.stringify(per)])).rows[0].id;
    // 配った人に知らせる（Chat）。届かなくても配ったことは取り消さない
    for (const x of per) {
      const pv = pl.per.find((p) => p.owner === x.to), after = pv && pv.after ? pv.after.hold : null;
      const text = [`📋 *リードを配りました（MOCHICALL）*`, `あなたの持ちに ${x.n}件を足しました${after != null ? `（持ち ${after}件${HOLD_ENFORCE ? `／${HOLD_N}件` : ""}）` : ""}。`,
        x.todayN != null ? `今日かけるリストを作り直しました（${x.todayN}件）。` : x.today ? `今日かけるリストにも ${x.today}件を足しています。` : "明日の朝から、毎日の今日かけるリストに入ります。", `配った人：${me(req)}`].join("\n");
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
    const { pairs, label } = await candidatesOf({ group: gid }, deps);
    const { cutGroupOf } = await import("./mccuts.js");
    const grp = await cutGroupOf(gid);
    const rows = await rowsNow(pairs);
    const idx = await mcBalesOwnerIndex(bm.listKey, bm.col).catch(() => null);
    if (!idx) throw Object.assign(new Error("リードの所有者を読めませんでした。ほかの人の会社を入れないよう、いまは入れられません。少し待ってからもう一度下見してください"), { code: 503 });
    const skip = { notCallable: 0, missing: Math.max(0, pairs.length - rows.length) };
    const byName = new Map(people.map((p) => [fold(p.owner), p]));
    const own = new Map(people.map((p) => [p.owner, []])), free = [], others = new Map();
    for (const r of rows) {
      if (!(Number(r.st) >= FLOW_KAKERU)) { skip.notCallable++; continue; }
      //   pa・ph＝下見のときの kinbot の担当・渡した印（確定の直前に、下見のあとで変わっていないかを見るため）
      const x = { l: r.l, k: r.k, p: r.apo_p != null ? Number(r.apo_p) : null, icp: r.icp != null ? Number(r.icp) : null,
        pa: assignedName(r.assign_name), ph: r.hof || "" };
      const o = ownerOf(r, idx);
      const p = o && o !== "?" ? byName.get(fold(o)) : null;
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
      live: live ? { id: live.id, n: live.n, at: live.at } : null, skip, per };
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
    const same = (x) => { const r = now.get(`${x.l}\t${x.k}`); return !!r && assignedName(r.assign_name) === x.pa && (r.hof || "") === x.ph; };
    const items = [...pl.plan.filter((x) => x.owned), ...gv.filter(same)];
    const byTo = new Map();
    for (const x of items) { const a = byTo.get(x.member) || { email: x.email, own: 0, give: [] }; if (x.owned) a.own++; else a.give.push({ l: x.l, k: x.k }); byTo.set(x.member, a); }
    for (const [to, a] of byTo) if (a.give.length) await mcBalesHandoff(a.give, to, { email: a.email, by: me(req), cap: false });   // すべて配る（300件の空きは見ない）
    const per = [...byTo].map(([to, a]) => ({ member: to, email: a.email, own: a.own, give: a.give.length }));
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
    console.log(`[mc-flow] グループ「${pl.name}」を今日かけるリストに入れました（上書き）#${id}：${items.length}件（${per.map((x) => `${x.member} ${x.own}+${x.give}`).join("・")}・付け替え ${[...moved].map(([f, n]) => `${f} ${n}`).join("・") || "なし"}）by ${by}`);
    //   ここで返す（2026-12-02：7人の作り直しを待つと2分近くかかり、2回押されたり、途中の再起動で3人の分が古いまま残ったりした）。
    //   作り直しと知らせは裏で1人ずつ。裏の作り直しが途中で切れても、本人が「かける」を開いたときに今日の分を作り直す（db.js mcBalesToday）
    res.json({ ok: true, id, n: items.length, gone: pl.plan.length - items.length, per, bg: true, moved: [...moved].map(([who, n]) => ({ who, n })) });
    (async () => {
      //   今日の分をもう作ってある人は作り直す。まだの人は「かける」を開いたときに新しい作り方で作られる。
      //   担当を付け替えた前の人も作り直す（前の人の今日の分に残っていると、その人が「かける」を開いたときにリードが前の人へ戻ってしまうため）
      const redo = new Set([...prevMem, ...moved.keys()].filter((m) => !per.some((x) => fold(x.member) === fold(m))));
      for (const m of redo) await mcGrpPushRebuild(bm.listKey, bm.col, m).catch((e) => { console.warn(`[mc-flow] ${m} の今日の分を作り直せませんでした`, e.message); return null; });
      for (const x of per) {
        const t = await mcGrpPushRebuild(bm.listKey, bm.col, x.member).catch((e) => { console.warn(`[mc-flow] ${x.member} の今日の分を作り直せませんでした`, e.message); return null; });
        if (!x.email) continue;
        const text = [`📋 *今日かけるリストをグループで上書きしました（MOCHICALL）*`,
          `グループ「${pl.name}」の会社 ${x.own + x.give}件${x.give ? `（うち ${x.give}件は新しくあなたの持ちにしました）` : ""}を、今日かけるリストに全部入れました。`,
          `今日かけるリストはグループの会社が先です（グループが100件に満たなければ、残りはいつもの会社で埋めます）。かけ終わるまで毎朝つづきます。`,
          t ? `今日の分：${(t.keys || []).length + (t.ext || []).length}件（うちグループ ${t.grp ? t.grp.n : 0}件）` : "「かける」を開くと、今日の分に入ります。", `入れた人：${by}`].join("\n");
        await notifyPerson(x.email, text).catch((e) => console.warn(`[mc-flow] ${x.member} に知らせられませんでした`, e.message));
      }
      //   担当を付け替えた前の人（名簿でメールの分かるインサイド）にも知らせる。届かなくても配ったことは取り消さない
      if (moved.size) {
        const ins = (await insidePeople(deps).catch(() => ({ people: [] }))).people;
        for (const [f, n] of moved) {
          const p = ins.find((y) => y.email && fold(y.owner) === fold(f)); if (!p || per.some((x) => x.email === p.email)) continue;
          notifyPerson(p.email, `↪️ *グループ「${pl.name}」の会社 ${n}件を、今日かけるリストに入れるためにほかのインサイドへ付け替えました（MOCHICALL）*\n付け替えた人：${by}`).catch(() => {});
        }
      }
      console.log(`[mc-flow] グループ #${id} の今日の分の作り直しと知らせが終わりました`);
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
    if (bm) for (const m of mem) { const t = await mcGrpPushRebuild(bm.listKey, bm.col, m).catch((e) => { console.warn(`[mc-flow] ${m} の今日の分を作り直せませんでした`, e.message); return null; }); if (t) rebuilt++; }
    import("./mccuts.js").then((m) => m.cutGroupsReset()).catch(() => {});
    const em = (await insidePeople(deps).catch(() => ({ people: [] }))).people.filter((p) => p.email && mem.some((m) => fold(m) === fold(p.owner))).map((p) => p.email);
    for (const e of em) notifyPerson(e, `↩️ *グループ${name ? `「${name}」` : ""}を今日かけるリストの先頭に入れるのをやめました（MOCHICALL）*\n今日の分は、いつもの選び方に戻しています。配った会社はあなたの持ちのままです。`).catch(() => {});
    console.log(`[mc-flow] グループを今日かけるリストに入れるのを止めました #${id}（${mem.join("・")}）by ${me(req)}`);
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
  // 配る条件（だれでも読める：インターン生も自分のリストの上で「どういう会社が配られているか」を見られるように。2026-12-09 福井さん）。
  //   次に「メンバーを選んで配る」ときの条件と、いちばん新しい「メンバーを選んで配る」（取り消していないもの）の日時・件数・そのとき外した日数
  app.get("/api/mccall/flow/assign/rules", guard(async (req, res) => {
    await ensure();
    const r = (await P().query(`SELECT at, by_user, src->>'recentDays' AS rd, jsonb_array_length(COALESCE(items, '[]'::jsonb)) AS n FROM mc_flow_batches
      WHERE undone_at IS NULL AND src->>'choose' = 'true' ORDER BY id DESC LIMIT 1`)).rows[0];
    const al = await loadAlloc(), fc = await loadCfg(), admin = !!isAdmin(req);
    res.json({ ok: true, rules: allocRules(al.cfg, fc.cfg), recentDays: al.cfg.recentDays, admin,
      ...(admin ? { alloc: al.cfg, def: ALLOC_DEFAULT, max: PICK_RECENT_MAX, by: String(al.by || "").split("@")[0], at: al.at } : {}),
      last: r ? { at: r.at, by: String(r.by_user || "").split("@")[0], n: Number(r.n || 0), recentDays: r.rd != null ? Number(r.rd) : null } : null });
  }));
  // 配る条件を直す（管理者だけ）。次に「メンバーを選んで配る」ときから効く（もう配った会社は入れ替えない）
  app.put("/api/mccall/flow/alloc", adminOnly(async (req, res) => {
    await ensure();
    const cfg = cleanAlloc((req.body || {}).alloc || {});
    await P().query(`INSERT INTO mc_flow_cfg (id, cfg, prev, by_user, at) VALUES (2, $1, NULL, $2, now())
      ON CONFLICT (id) DO UPDATE SET prev = mc_flow_cfg.cfg, cfg = EXCLUDED.cfg, by_user = EXCLUDED.by_user, at = now()`, [JSON.stringify(cfg), me(req)]);
    const al = await loadAlloc(true);
    console.log(`[mc-flow] 配る条件を保存しました ${JSON.stringify(cfg)} by ${me(req)}`);
    res.json({ ok: true, alloc: al.cfg, rules: allocRules(al.cfg, (await loadCfg()).cfg) });
  }));
}
