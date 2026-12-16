// MOCHICALL：リードのデータ充足率を100%にする仕組み（2026-11-30 福井さん「リスト管理の切り口のすべての切り口で、
//   すべての対象となるかけるリストが情報のある状態になるように」Item 15）
//
// 考え方：
//   「情報がある」＝値が分かっている（k）か、確かめた結果「無い」と分かっている（n）。未確認（u）だけを0にしていく。
//   1社×1切り口の印の式は切り口と同じ場所（server/mccuts.js の fs・ap）にあり、ここはそれを数える・埋めるだけ。
//   未確認は「自動で調べ中（a）」と「自動では分からない（u）」に分け、u を架電のときに聞く・埋める作業の一覧で人が確かめる。
//
// 埋める順：
//   ① 既にあるデータをつなぐ（切り口の式が SF・BALES・MOCHICALL の記録・ヒアリング・企業調査・マイナビを読む）
//   ② 無料で自動に調べられるもの（ここの autoFill：マイナビの業種・企業調査の事業内容と所在地 → 業種・業界・都道府県。
//      夜に、手持ち300件の会社の企業調査・マイナビの調べを先に回す）。お金のかかるサービスは呼ばない
//   ③ 架電のときに人が聞く（未確認のうちアポに効く順に1〜2問だけ。/api/mccall/leads/:id/fill-ask）
//   ④ それでも残るものは「埋める作業」の一覧（/api/mccall/fill/tasks）で、管理者・インターンが1件ずつ確かめる
//
// 値の持ち方：
//   ヒアリングにある項目（④選考開始時期・②採用目標人数・⑥採用対象・⑩採用管理ツール・⑫LINE・担当者氏名）は mc_call_leads.hearing に入れる
//   （SF の項目の補完＝mcsffill.js と、ホットの条件がこれを読むので、人が聞いた値の置き場所を2つにしない）。
//   ヒアリングに無い項目（マイナビ掲載・都道府県・業界・業種・「採用していない」「採用予定なし」）は mc_call_leads.fill に
//   { 切り口: { v, by: human|auto, src, who, at } } で持つ。だれがいつ入れたかは mc_fill_log に1行ずつ残す（人別に数える）。
//   人が入れた値は自動の値で上書きしない（autoFill は by=human の項目にさわらない）。
//
// AI（通話の文字起こしからヒアリング項目の候補を拾う）は費用がかかるので、作ってあるが既定で止めている（MCCALL_FILL_AI=1 で動く）。
//   拾った値は候補（fill._ai）として埋める作業に出すだけで、人が押すまで値にはしない。
import { nightDeny, nightState } from "./mcnight.js";
import { dbPool } from "./db.js";
import { fillCuts, cutsScope, BASE, callableSql, RL, RK, WHO, cutsEnsureFlow } from "./mccuts.js";
import { ensureXd } from "./mcxdata.js";
import { cleanHearing, mergeHearing, realName } from "./mchearing.js";
import { PREFS, GYOKAI_NAMES, prefFromAddress } from "./mcseg.js";
import { Industry } from "./mcmodel_industry.js";
import { readInputs, planFills, pickedFields, FILL_SOQL_FIELDS } from "./mcsffill.js";
import { sfQuery, sfUpdateRecord } from "./salesforce.js";
import { transcriptLinesOf } from "./mcrec.js";

const P = () => dbPool();
const MONTHS = [...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "未定"];
const WHO_OPTS = ["新卒", "高卒", "中途", "パート・アルバイト"];
const clip = (v, n) => String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, n);
import { jstDay } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）

// ---- 人が聞く・確かめる項目（切り口の鍵ごと）----
//   q：架電で聞くときの言い方（短く）。type：month（1月〜12月・未定）／num（数字・none で「無い」）／multi（複数・none で「無い」）／choice／select／text。
//   call：架電の質問に出す（アポに効く順）。task：埋める作業の一覧に出す
export const ASK = {
  when: { label: "次卒の選考開始時期", q: "次の卒年の選考は何月から始めますか？", type: "month", opts: MONTHS, call: 1, task: 2 },
  hires: { label: "採用目標人数", q: "今年は何名ほど採用したいですか？", type: "num", none: "採用予定なし", call: 2, task: 3 },
  segments: { label: "採用区分", q: "どんな人を採用していますか？（いくつでも）", type: "multi", opts: WHO_OPTS, none: "採用していない", call: 3, task: 4 },
  competitor: { label: "採用管理ツール（ATS）", q: "採用管理ツールは使っていますか？", type: "choice", opts: ["利用している", "利用していない"], call: 4, task: 5 },
  line: { label: "採用での LINE", q: "採用活動で LINE は使っていますか？", type: "choice", opts: ["利用している", "利用していない"], call: 5, task: 6 },
  mynavi: { label: "マイナビ掲載", q: "マイナビに求人を載せていますか？", type: "choice", opts: ["掲載あり", "掲載なし"], call: 6, task: 7 },
  person: { label: "採用担当者名", q: "採用のご担当者のお名前", type: "text", task: 1 },
  pref: { label: "都道府県", type: "select", opts: PREFS, task: 8 },
  gyokai: { label: "業界", type: "select", opts: GYOKAI_NAMES, task: 9 },
  gyoshu: { label: "業種", type: "text", task: 10 },
};
const CALL_KEYS = Object.keys(ASK).filter((k) => ASK[k].call).sort((a, b) => ASK[a].call - ASK[b].call);
const TASK_KEYS = Object.keys(ASK).filter((k) => ASK[k].task).sort((a, b) => ASK[a].task - ASK[b].task);
export const CALL_MAX = 2;   // 架電の質問は1社あたり最大2問（「引き算」：入力を増やしすぎない）
const SKIP_DAYS = 14;        // 埋める作業で「分からなかった」を押した項目は、14日は一覧に出さない

// 画面から来た値を、項目ごとの形にそろえる。合わない値は null（入れない）
export function cleanAnswer(k, v) {
  const a = ASK[k]; if (!a) return null;
  if (a.type === "multi") {
    const xs = (Array.isArray(v) ? v : [v]).map((x) => clip(x, 20));
    if (xs.includes(a.none)) return [a.none];
    const ok = a.opts.filter((x) => xs.includes(x)); return ok.length ? ok : null;
  }
  const s = clip(Array.isArray(v) ? v[0] : v, 60); if (!s) return null;
  if (a.type === "num") { if (s === a.none) return a.none; const n = parseInt(s.replace(/[^0-9]/g, ""), 10); return n > 0 && n < 100000 ? n : n === 0 ? a.none : null; }
  if (a.type === "month" || a.type === "choice" || a.type === "select") return a.opts.includes(s) ? s : null;
  if (k === "person") { const nm = realName(s); return nm && nm.length <= 30 ? nm : null; }
  if (k === "gyoshu") return s.length >= 2 ? s.slice(0, 40) : null;
  return null;
}
// 採用対象を ⑥ の文（「困りごと：〜／ほしい人：〜」）に入れる。困りごとはそのまま残す
export function needWithWho(need, who) {
  const t = String(need || ""); const m = /困りごと：([^／]*)/.exec(t);
  const pains = m ? m[1] : (t && !/ほしい人：/.test(t) ? t : "");
  return [pains && `困りごと：${pains.replace(/^困りごと：/, "")}`, who.length && `ほしい人：${who.join("・")}`].filter(Boolean).join("／");
}
// 1つの答えを、ヒアリング（hearing）と足した値（fill）の変更に分ける（DB は読まない・試験用に純関数）
export function answerPatch(k, v, oldHearing = {}) {
  const h = {}, f = {};
  if (k === "when") h.when = v;
  else if (k === "hires") { if (v === ASK.hires.none) f.hires = v; else h.target = v; }
  else if (k === "segments") { if (v[0] === ASK.segments.none) f.segments = v; else { f.segments = v; h.need = needWithWho((oldHearing || {}).need, v); } }
  else if (k === "competitor") h.ats = v;
  else if (k === "line") h.line = v;
  else if (k === "person") h.name = v;
  else if (k === "gyoshu") { f.gyoshu = v; const g = Industry.gyokai(v, ""); if (g) f._gyokai = g; }
  else f[k] = v;
  return { h, f };
}

let _ready = null;
export function ensureFill() {
  if (_ready) return _ready;
  _ready = (async () => {
    await ensureXd();
    await P().query(`CREATE TABLE IF NOT EXISTS mc_fill_log (id SERIAL PRIMARY KEY, lead_id INT, k TEXT, v TEXT, via TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_fill_log_at ON mc_fill_log(at)`);
    //   夜に数えた充足率の控え（1日1行。今日の数字と前の日を比べるため）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_fill_daily (day TEXT, scope TEXT, data JSONB, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (day, scope))`);
    //   最後に数えた充足率の中身（見る形ごとに1行）。数え直しは裏で行い、画面・道具にはこの値をすぐ返す（2026-12-14 道具が本番で時間切れになったため）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_fill_snap (scope TEXT PRIMARY KEY, data JSONB, at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// ---- 1社に答えを入れる（架電画面・埋める作業で同じ）----
//   返すのは、新しいヒアリングと足した値・SF に書く候補（ヒアリングの一部）
export async function applyAnswer(id, k, raw, { who = "", via = "task" } = {}) {
  await ensureFill();
  const v = cleanAnswer(k, raw); if (v == null) throw new Error("選べる値ではありません。画面を読み直してください");
  const lead = (await P().query(`SELECT id, hearing, fill, sf_lead_id, seg FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
  if (!lead) throw new Error("このリードは見つかりません");
  const { h, f } = answerPatch(k, v, lead.hearing);
  let hearing = lead.hearing;
  if (Object.keys(h).length) {
    hearing = mergeHearing(lead.hearing, { ...cleanHearing(h), ...(h.need ? { need: clip(h.need, 400) } : {}) });
    if (hearing) { hearing.at = new Date().toISOString(); hearing.by = who; }
  }
  const at = new Date().toISOString(); const fill = { ...(lead.fill || {}) };
  for (const [kk, vv] of Object.entries(f)) {
    if (kk === "_gyokai") { if (!(lead.seg && lead.seg.gyokai) && !(fill.gyokai && fill.gyokai.by === "human")) fill.gyokai = { v: vv, by: "auto", src: "人が入れた業種から", at }; continue; }
    fill[kk] = { v: vv, by: "human", who, via, at };
  }
  //   聞けたので「分からなかった」の印は外す
  if (fill[k] && fill[k].skip && !f[k]) { const { skip, ...rest } = fill[k]; fill[k] = rest; if (!Object.keys(rest).length) delete fill[k]; }
  await P().query(`UPDATE mc_call_leads SET hearing=$2, fill=$3 WHERE id=$1`, [id, hearing, Object.keys(fill).length ? fill : null]);
  await P().query(`INSERT INTO mc_fill_log (lead_id, k, v, via, by_user) VALUES ($1,$2,$3,$4,$5)`, [id, k, Array.isArray(v) ? v.join("・") : String(v), via, who]);
  fillStale();
  return { hearing, fill, value: v, sfHearing: h };
}
// 埋める作業で「確かめたが分からなかった」：値は入れず、14日は一覧に出さない（だれが押したかは残す）
export async function skipAnswer(id, k, { who = "" } = {}) {
  await ensureFill(); if (!ASK[k]) throw new Error("その項目はありません");
  await P().query(`UPDATE mc_call_leads SET fill = jsonb_set(COALESCE(fill,'{}'::jsonb), ARRAY[$2::text], COALESCE(fill->$2,'{}'::jsonb) || jsonb_build_object('skip', jsonb_build_object('at', now(), 'who', $3::text)))
    WHERE id=$1`, [id, k, who]);
  await P().query(`INSERT INTO mc_fill_log (lead_id, k, v, via, by_user) VALUES ($1,$2,'（分からなかった）','skip',$3)`, [id, k, who]);
}

// ---- SF に書き戻す（埋める作業の分。架電の分は記録のときに今までの流れ＝mccall.js sfLeadFill で書く）----
//   決まりは mcsffill.js と同じ：空の項目は埋める・人が選んだ値は書き換える・人の項目（氏名など）は空のときだけ。MCCALL_FILL_SF=0 で止める
export async function sfWriteAnswer(owner, { leadId, sfLeadId, hearing = {}, who = "" }) {
  if (process.env.MCCALL_FILL_SF === "0" || !owner || !/^00Q[0-9A-Za-z]{12,15}$/.test(String(sfLeadId || ""))) return { skipped: true };
  const gate = hearing.name ? { name: hearing.name } : null; const h = { ...hearing }; delete h.name;
  const cands = readInputs({ hearing: h, gate }); if (!cands.length) return { n: 0 };
  const cur = ((await sfQuery(owner, `SELECT ${FILL_SOQL_FIELDS.join(", ")} FROM Lead WHERE Id='${sfLeadId}'`)).records || [])[0];
  if (!cur || cur.IsConverted) return { n: 0, why: cur ? "コンバート済み" : "SF に見つからない" };
  const plan = planFills(cands, cur, { day: jstDay() }); const { fields, used } = pickedFields(plan, {});
  if (!used.length) return { n: 0 };
  await sfUpdateRecord(owner, "Lead", sfLeadId, fields);
  for (const u of used) await P().query(`INSERT INTO mc_sf_fills (log_id, lead_id, sf_lead_id, caller, field, label, kind, src, old_val, new_val) VALUES (NULL,$1,$2,$3,$4,$5,$6,'fill',$7,$8)`,
    [leadId, sfLeadId, who, u.api, u.label, u.kind, cur[u.api] == null ? null : String(cur[u.api]), String(u.send)]).catch(() => {});
  return { n: used.length };
}

// ---- 1社の印（架電の質問を選ぶ・埋める作業で使う）----
async function leadMarks(id) {
  const C = fillCuts(); const cols = C.map((c, i) => `${c.st} AS s${i}`).join(", ");
  const r = (await P().query(`SELECT c.fill, ${cols} FROM mc_call_leads c WHERE c.id=$1`, [id])).rows[0];
  if (!r) return null;
  const st = {}; C.forEach((c, i) => { st[c.k] = r[`s${i}`]; });
  return { st, fill: r.fill || {} };
}
// 架電の質問：未確認（自動で調べ中も含む。架電で聞ければその場で埋まる）の項目を、アポに効く順に最大2つ
export function pickAsks(st, fill = {}, max = CALL_MAX) {
  return CALL_KEYS.filter((k) => st[k] === "u" || st[k] === "a").slice(0, max)
    .map((k) => ({ k, ...ASK[k], ai: (((fill || {})._ai || {}).sug || {})[k] ?? null }));
}

// ---- 充足率を数える ----
//   scope：call＝かけるリスト（既定）／all＝閉じていないリストの全件。見る形：全体・今日の100件・リストごと・メンバーごと
const _memo = new Map();
const TODAY_CTE = `td AS (SELECT t.list_key AS l, k.v AS k FROM mochica_bales_today t, jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.keys) = 'array' THEN t.keys ELSE '[]'::jsonb END) AS k(v)
    WHERE t.day = $2 AND right(t.owner_key, 1) <> '|'
  UNION SELECT e->>0, e->>1 FROM mochica_bales_today t, jsonb_array_elements(CASE WHEN jsonb_typeof(t.ext) = 'array' THEN t.ext ELSE '[]'::jsonb END) AS e WHERE t.day = $2 AND right(t.owner_key, 1) <> '|')`;
async function qs(sql, params) {
  //   本番の DB の共有メモリが小さいので並列のワーカーを使わない（mccuts.js と同じ理由）
  const c = await P().connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL max_parallel_workers_per_gather = 0"); const r = await c.query(sql, params); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
export function emptyBy(C) { return Object.fromEntries(C.map((c) => [c.k, [0, 0, 0, 0]])); }   // [k, n, a, u]
const IX = { k: 0, n: 1, a: 2, u: 3 };
// GROUP BY した行（list_id, who, today, st＝印の文字の並び, n）を、見る形ごとに足し上げる（DB なし・試験用）
export function aggregate(rows, C, listNames = new Map()) {
  const mk = () => ({ n: 0, by: emptyBy(C) });
  const total = mk(), today = mk(), lists = new Map(), members = new Map();
  const add = (o, st, n) => { o.n += n; for (let i = 0; i < C.length; i++) { const j = IX[st[i]]; if (j != null) o.by[C[i].k][j] += n; } };
  for (const r of rows) {
    const n = Number(r.n) || 0, st = String(r.st || "");
    add(total, st, n); if (r.today) add(today, st, n);
    if (!lists.has(r.list_id)) lists.set(r.list_id, { id: r.list_id, name: listNames.get(r.list_id) || String(r.list_id), ...mk() }); add(lists.get(r.list_id), st, n);
    const w = r.who || "（担当なし）"; if (!members.has(w)) members.set(w, { who: w, ...mk() }); add(members.get(w), st, n);
  }
  const sortN = (a, b) => b.n - a.n;
  return { total, today, lists: [...lists.values()].sort(sortN).slice(0, 200), members: [...members.values()].sort(sortN).slice(0, 100) };
}
// 充足率（情報がある＝k＋n の割合）。cells＝会社数×切り口の数
export function rateOf(o, C) { let ok = 0, all = 0; for (const c of C) { const b = o.by[c.k]; ok += b[0] + b[1]; all += b[0] + b[1] + b[2] + b[3]; } return all ? ok / all : null; }
// 数え直しは重い（本番の全件で約2分。昼は道具の待ち時間を超えて時間切れになっていた）ので、裏で数えて覚えておき、
//   画面・道具にはすぐ返す：覚えている値が10分より新しければそれを、古ければ古い値（stale）を返しながら裏で数え直す（building）。
//   起動の直後で覚えている値が無いときは、DB に残した前回の値（mc_fill_snap）を返す。それも無ければ building だけ返す。
//   wait＝数え終わるまで待つ（夜の処理が控えを残すとき）
const MEMO_MS = 10 * 60e3;
const _build = new Map();
export function fillStale() { for (const m of _memo.values()) m.at = 0; }
export async function fillStats({ scope = "call", fresh = false, wait = false } = {}) {
  const key = scope === "all" ? "all" : "call";
  const m = _memo.get(key); if (!fresh && m && Date.now() - m.at < MEMO_MS) return m.v;
  let p = _build.get(key);
  if (!p) { p = buildStats(key).finally(() => _build.delete(key)); _build.set(key, p); p.catch((e) => console.error("[mcfill] 充足率を数えられませんでした", key, String(e.message).slice(0, 200))); }
  if (wait) return p;
  let old = m ? m.v : null;
  if (!old) old = await ensureFill().then(() => P().query(`SELECT data FROM mc_fill_snap WHERE scope=$1`, [key])).then((r) => (r.rows[0] || {}).data || null).catch(() => null);
  return old ? { ...old, stale: true, building: true } : { ok: true, scope: key, building: true, cuts: [], total: null };
}
async function buildStats(key) {
  await ensureFill(); await cutsEnsureFlow();
  const t0 = Date.now(); const C = fillCuts(); const ids = await cutsScope();
  const w = [...BASE]; if (key === "call") w.push(callableSql());
  const stCol = C.map((c) => c.st).join(" || ");
  let rows, partial = "";
  try {
    rows = (await qs(`WITH ${TODAY_CTE} SELECT c.list_id, ${WHO} AS who, (c.src = 'bales' AND EXISTS (SELECT 1 FROM td WHERE td.l = ${RL} AND td.k = ${RK})) AS today,
        (${stCol}) AS st, count(*) AS n FROM mc_call_leads c WHERE ${w.join(" AND ")} GROUP BY 1, 2, 3, 4`, [ids, jstDay()])).rows;
  } catch (e) {
    //   リスト管理の表（BALES）がまだ無い環境などでは、メンバー・今日の100件なしで数える
    partial = String(e.message).slice(0, 160);
    rows = (await qs(`SELECT c.list_id, c.assigned_to AS who, false AS today, (${stCol}) AS st, count(*) AS n FROM mc_call_leads c WHERE ${w.join(" AND ")} GROUP BY 1, 2, 3, 4`, [ids])).rows;
  }
  const names = new Map((await P().query(`SELECT id, name FROM mc_call_lists WHERE id = ANY($1::int[])`, [ids])).rows.map((r) => [r.id, r.name]));
  const v = { ok: true, scope: key, at: new Date().toISOString(), ms: Date.now() - t0, cuts: C.map((c) => ({ k: c.k, no: c.no, label: c.label })), partial, ...aggregate(rows, C, names) };
  v.rate = rateOf(v.total, C); v.todayRate = v.today.n ? rateOf(v.today, C) : null;
  for (const x of [...v.lists, ...v.members]) x.rate = rateOf(x, C);
  //   残りの内訳（理由の式がある切り口だけ）：まだ埋まっていない会社を、理由ごとに数える
  try { v.why = await whyOf(key, C, ids); } catch (e) { v.whyError = String(e.message).slice(0, 160); }
  //   入っている従業員数の読み直しの結果（夜に1回。server/mcsize.js の empRepair）。報告用に一緒に返す
  v.empCheck = (await P().query(`SELECT data FROM mc_fill_snap WHERE scope = 'empcheck'`).catch(() => ({ rows: [] }))).rows.map((r) => r.data)[0] || null;
  //   AI で従業員数・採用人数を読む列の進み（使った額・入れた件数・入れなかった理由）。2026-12-14 田中さんの決定（合計 2,700円まで）
  v.sizeAi = await import("./mcsizeai.js").then((m) => m.sizeAiStats()).catch(() => null);
  //   従業員数・採用人数の夜ごとの伸び（server/mcsize.js の sizeNights）と、いまの伸びで残りが埋まるまでの日数の見込み（2026-12-14 福井さん）
  v.sizeNights = await import("./mcsize.js").then((m) => m.sizeNights(3)).catch(() => null);
  if (v.sizeNights && v.total.by.emp && v.total.by.hires) {
    const last = v.sizeNights.nights.find((x) => x.touched > 0) || v.sizeNights.nights[0];
    const left = { emp: v.total.n - v.total.by.emp[0] - v.total.by.emp[1], hires: v.total.n - v.total.by.hires[0] - v.total.by.hires[1] };
    v.sizeNights.est = { night: last && last.night, left, perNight: { emp: last ? last.emp : 0, hires: last ? last.hires : 0 },
      days: { emp: last && last.emp ? Math.ceil(left.emp / last.emp) : null, hires: last && last.hires ? Math.ceil(left.hires / last.hires) : null },
      note: "left＝この範囲で分かっていない（確認済みで無しも除く）件数・perNight＝最後に動いた夜の伸び（mc_size 全体。この範囲の外も入るので見込みは甘め）・days＝その伸びが続いたときの夜の数" };
  }
  //   ICP の内・外・不明と、採用人数の検索なしの道・読んだページの使い回しの進み（2026-12-16。管理者の GET /api/mccall/size/stats と同じ数え。
  //   コネクタからも読めるように。10分は前の数を使う）
  v.sizeIcp = await import("./mcsize.js").then((m) => m.sizeStats()).then((s) => ({ at: s.at, rule: s.rule, all: s.all, assigned: s.assigned, rate: s.rate, hiresFree: s.hiresFree, reuse: s.reuse })).catch(() => null);
  //   マイナビの一覧の社名の分からない会社の進み（毎晩いくつ分かり、いくつ残っているか）と、残りのせいで「無し」を誤るおそれの見込み（2026-12-14）
  v.mynaviNames = await import("./mcmedia.js").then((m) => m.mynaviNameStats()).catch(() => null);
  if (v.mynaviNames && v.mynaviNames.unknown != null && v.mynaviNames.n > 0 && v.total.by.mynavi) v.mynaviNames.estWrong = Math.round((v.mynaviNames.unknown * v.total.by.mynavi[0]) / v.mynaviNames.n);
  v.ms = Date.now() - t0;
  _memo.set(key, { at: Date.now(), v });
  await P().query(`INSERT INTO mc_fill_snap (scope, data, at) VALUES ($1, $2, now()) ON CONFLICT (scope) DO UPDATE SET data = EXCLUDED.data, at = now()`, [key, JSON.stringify(v)]).catch(() => {});
  return v;
}
// 理由ごとの件数 { 切り口: { 理由: { a: 自動で調べ中, u: 自動では分からない } } }（DB の結果をまとめるだけの部分は whyAgg。試験用）
export function whyAgg(rows, ks) {
  const out = {};
  for (const r of rows) for (const k of ks) {
    const st = r[`s_${k}`], w = r[`w_${k}`]; if (st !== "a" && st !== "u") continue;
    const o = (out[k] = out[k] || {}); const x = (o[w || "そのほか"] = o[w || "そのほか"] || { a: 0, u: 0 }); x[st] += Number(r.n) || 0;
  }
  return out;
}
async function whyOf(key, C, ids) {
  const W = C.filter((c) => c.why); if (!W.length) return {};
  const w = [...BASE]; if (key === "call") w.push(callableSql());
  const cols = W.map((c) => `${c.st} AS "s_${c.k}", CASE WHEN ${c.st} IN ('a','u') THEN ${c.why} END AS "w_${c.k}"`).join(", ");
  const rows = (await qs(`SELECT ${cols}, count(*) AS n FROM mc_call_leads c WHERE ${w.join(" AND ")} GROUP BY ${W.map((_, i) => `${2 * i + 1}, ${2 * i + 2}`).join(", ")}`, [ids])).rows;
  return whyAgg(rows, W.map((c) => c.k));
}

// ---- 埋める作業の一覧：自動では分からない（u）項目が残る会社を、今日の100件・ホットな順に ----
export async function fillTasks({ listIds = null, limit = 20, keys = null } = {}) {
  await ensureFill(); await cutsEnsureFlow();
  const C = fillCuts(); const by = new Map(C.map((c) => [c.k, c]));
  const ks = (keys && keys.length ? TASK_KEYS.filter((k) => keys.includes(k)) : TASK_KEYS).filter((k) => by.has(k));
  if (!ks.length) return [];
  const ids = listIds || (await cutsScope());
  const skipped = (k) => `COALESCE((c.fill->'${k}'->'skip'->>'at')::timestamptz > now() - interval '${SKIP_DAYS} days', false)`;
  const need = ks.map((k) => `(${by.get(k).st} = 'u' AND NOT ${skipped(k)})`).join(" OR ");
  const cols = ks.map((k, i) => `${by.get(k).st} AS s${i}, ${skipped(k)} AS x${i}`).join(", ");
  const lim = Math.min(50, Math.max(1, Number(limit) || 20));
  const sql = (withToday) => `${withToday ? `WITH ${TODAY_CTE} ` : ""}SELECT c.id, c.company, c.phone, c.person, c.hearing, c.fill, l.name AS list, c.research->>'site' AS site,
      (SELECT m.data->>'url' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey') AS mynavi_url, ${cols},
      ${withToday ? `(c.src = 'bales' AND EXISTS (SELECT 1 FROM td WHERE td.l = ${RL} AND td.k = ${RK}))` : "false"} AS today
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE ${[...BASE, callableSql(), `(${need})`].join(" AND ")}
    ORDER BY today DESC, COALESCE(c.hot,0) DESC, c.id LIMIT ${lim}`;
  let rows;
  try { rows = (await qs(sql(true), [ids, jstDay()])).rows; } catch { rows = (await qs(sql(false), [ids])).rows; }
  return rows.map((r) => ({ id: r.id, company: r.company, phone: r.phone, person: r.person, list: r.list, site: r.site || "", mynaviUrl: r.mynavi_url || "", today: !!r.today,
    ai: ((r.fill || {})._ai || {}).sug || null,
    missing: ks.filter((k, i) => r[`s${i}`] === "u" && !r[`x${i}`]).map((k) => ({ k, ...ASK[k] })) }));
}
export async function fillWho() {
  await ensureFill();
  return (await P().query(`SELECT by_user AS who, count(*) FILTER (WHERE via <> 'skip' AND at >= ((now() AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo')) AS today,
      count(*) FILTER (WHERE via <> 'skip') AS week, count(*) FILTER (WHERE via = 'call') AS call, count(*) FILTER (WHERE via = 'task') AS task, count(*) FILTER (WHERE via = 'skip') AS skip
    FROM mc_fill_log WHERE at > now() - interval '7 days' GROUP BY 1 ORDER BY 3 DESC LIMIT 60`)).rows.map((r) => ({ who: r.who, today: +r.today, week: +r.week, call: +r.call, task: +r.task, skip: +r.skip }));
}

// ---- ② 無料で自動に埋める（DB だけ。外には聞かない）----
//   業種：マイナビの業種 → 企業調査の事業内容（gBizINFO・公式サイト）／業界：その業種の言葉から／都道府県：企業調査の所在地（gBizINFO）。
//   元のデータ（seg）に値がある切り口と、人が入れた値にはさわらない
export function autoOf(c, now = new Date().toISOString()) {
  const seg = c.seg || {}, rs = c.research && c.research.status !== "error" ? c.research : {}, mn = c.mn || {}, f = { ...(c.fill || {}) };
  const human = (k) => f[k] && f[k].by === "human" && f[k].v;
  const put = (k, v, src) => { if (!v || human(k)) return false; if (f[k] && f[k].v === v && f[k].src === src) return false; f[k] = { ...(f[k] && f[k].skip ? { skip: f[k].skip } : {}), v, by: "auto", src, at: now }; return true; };
  let ch = false;
  if (!seg.gyoshu) {
    const mi = clip(mn.status === "listed" ? mn.industry : "", 40), bz = clip(rs.biz, 30);
    ch = put("gyoshu", mi || (bz.length >= 2 ? bz : ""), mi ? "マイナビの業種" : "企業調査の事業内容") || ch;
  }
  if (!seg.gyokai) { const g = Industry.gyokai((human("gyoshu") && f.gyoshu.v) || (f.gyoshu && f.gyoshu.v) || "", "") || Industry.gyokai(rs.biz || "", ""); ch = put("gyokai", g, "業種・事業内容の言葉") || ch; }
  if (!seg.pref) ch = put("pref", prefFromAddress(rs.location || ""), "企業調査の所在地（gBizINFO）") || ch;
  return ch ? f : null;
}
export async function autoFill({ leadIds = null } = {}) {
  await ensureFill(); const now = new Date().toISOString(); let n = 0, seen = 0;
  const ids = leadIds ? leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0) : null;
  if (ids && !ids.length) return { n: 0 };
  for (let after = 0, round = 0; round < 500; round++) {
    const p = [after]; let w = "c.id > $1";
    if (ids) { p.push(ids); w += " AND c.id = ANY($2::int[])"; } else w += " AND NOT c.done AND c.dup_of IS NULL AND NOT l.closed";
    //   夜に全件を読むので、足りない項目がある会社だけ・使う項目だけを読む（企業調査・マイナビの中身を丸ごと運ばない）
    w += ` AND (COALESCE(c.seg->>'gyoshu','') = '' OR COALESCE(c.seg->>'gyokai','') = '' OR COALESCE(c.seg->>'pref','') = '') AND (c.research IS NOT NULL OR m.data IS NOT NULL)`;
    const rs = (await P().query(`SELECT c.id, jsonb_build_object('gyoshu', c.seg->>'gyoshu', 'gyokai', c.seg->>'gyokai', 'pref', c.seg->>'pref') AS seg,
        jsonb_build_object('status', c.research->>'status', 'biz', c.research->>'biz', 'location', c.research->>'location') AS research, c.fill,
        jsonb_build_object('status', m.data->>'status', 'industry', m.data->>'industry') AS mn
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      LEFT JOIN mc_mynavi m ON m.ckey = c.seg->>'ckey' WHERE ${w} ORDER BY c.id LIMIT 2000`, p)).rows;
    if (!rs.length) break; seen += rs.length;
    const items = rs.map((c) => ({ id: c.id, fill: autoOf(c, now) })).filter((x) => x.fill);
    if (items.length) await P().query(`UPDATE mc_call_leads c SET fill = x.fill FROM jsonb_to_recordset($1::jsonb) AS x(id int, fill jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
    n += items.length; after = rs[rs.length - 1].id;
    if (rs.length < 2000) break;
  }
  if (n) fillStale();
  return { n, seen };
}

// ---- 夜の処理（SF の読み直しの続き。新しい定時処理は作らない）----
//   ① autoFill ② 手持ち300件・今日の100件の会社で、企業調査・マイナビの調べがまだの会社を先に回す（どちらも無料・1日の上限は今のまま）
//   ③ AI の候補（止めてあれば何もしない）④ 充足率を数えて控えに残す
const PRE_MAX = 300;
export async function fillNight() {
  const st = { at: new Date().toISOString() }; const t0 = Date.now();
  try { st.auto = await autoFill(); } catch (e) { st.autoError = String(e.message).slice(0, 160); }
  try { st.pre = await prefetch(); } catch (e) { st.preError = String(e.message).slice(0, 160); }
  try { st.ai = await aiSuggest(); } catch (e) { st.aiError = String(e.message).slice(0, 160); }
  try {
    const v = await fillStats({ scope: "call", fresh: true, wait: true });
    await P().query(`INSERT INTO mc_fill_daily (day, scope, data) VALUES ($1, 'call', $2) ON CONFLICT (day, scope) DO UPDATE SET data = EXCLUDED.data, at = now()`,
      [jstDay(), JSON.stringify({ n: v.total.n, rate: v.rate, todayN: v.today.n, todayRate: v.todayRate, by: v.total.by })]);
    st.rate = v.rate; st.n = v.total.n;
  } catch (e) { st.statsError = String(e.message).slice(0, 160); }
  st.ms = Date.now() - t0;
  console.log(`[mcfill] 夜の充足率の処理：自動で埋めた ${st.auto ? st.auto.n : "-"}件・先に調べる ${st.pre ? `${st.pre.research}社/${st.pre.mynavi}社` : "-"}・充足率 ${st.rate != null ? `${(st.rate * 100).toFixed(1)}%` : "-"}（${st.ms}ms）`);
  return st;
}
async function prefetch() {
  // 手持ち（mochica_bales_hold）と今日の100件の会社
  const rows = (await P().query(`SELECT c.id, c.company, c.research_at IS NULL AS nr, NOT EXISTS (SELECT 1 FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey') AS nm
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE NOT c.done AND c.dup_of IS NULL AND NOT l.closed AND c.src = 'bales' AND COALESCE(c.company,'') <> ''
      AND EXISTS (SELECT 1 FROM mochica_bales_hold h WHERE h.list_key = ${RL} AND h.row_key = ${RK})
      AND (c.research_at IS NULL OR NOT EXISTS (SELECT 1 FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey'))
    ORDER BY COALESCE(c.hot,0) DESC, c.id LIMIT ${PRE_MAX * 2}`).catch(() => ({ rows: [] }))).rows;
  const r = rows.filter((x) => x.nr).slice(0, PRE_MAX).map((x) => x.id), m = rows.filter((x) => x.nm).slice(0, PRE_MAX).map((x) => x.company);
  if (r.length) { const { researchSoon } = await import("./mcplay.js"); researchSoon(r); }
  let mq = 0; if (m.length) { const { mynaviEnqueue } = await import("./mccall.js"); mq = await mynaviEnqueue(m); }
  return { research: r.length, mynavi: mq };
}

// ---- AI の候補（既定で止める。MCCALL_FILL_AI=1 で動く）----
//   すでに読んだ通話の文字起こし（mc_call_logs.transcript。Zoom は呼び直さない）から、未確認の項目の答えを拾う。
//   Gemini 2.5 Flash・思考なし・1件あたり入力およそ3,000トークン＋出力200トークン（約0.2円）。1日の上限 MCCALL_FILL_AI_DAILY（既定30件）
//   この呼び出しは server/gemini_failover.js が MOCHICA 専用キー（SHOBO_GEMINI_API_KEY など）に差し替えて送る。
//   共通のキー（GEMINI_API_KEY・DOC 側）だけを見てオン・オフを決めると、DOC 側のキーを外した日に、専用キーがあっても止まるので、
//   どちらかのキーがあれば動かす（2026-12-15 福井さん「DOC 側の API は切る」）
const MC_KEY_NAMES = ["SHOBO_GEMINI_API_KEY", "MOCHICA_GEMINI_API_KEY", "MOCHCA_GEMINI_API_KEY", "GEMINI_API_KEY"];
export const aiOn = () => process.env.MCCALL_FILL_AI === "1" && MC_KEY_NAMES.some((k) => !!String(process.env[k] || "").trim());
const AI_DAILY = () => Math.max(0, Math.min(500, parseInt(process.env.MCCALL_FILL_AI_DAILY || "30", 10) || 0));
export function aiPrompt(text) {
  return `次は採用支援サービスの営業電話の文字起こしです。相手の会社について、話の中ではっきり分かることだけを JSON で返してください。分からない項目は null。
{"when": "次の卒年の選考開始の月（1月〜12月）か 未定", "target": 今年の採用目標人数（数字）, "segments": ["新卒","高卒","中途","パート・アルバイト" のうち採用しているもの], "competitor": "利用している" か "利用していない"（採用管理ツール）, "line": "利用している" か "利用していない"（採用活動での LINE）}
文字起こし：
${String(text || "").slice(0, 6000)}`;
}
// AI の答えを、項目ごとの決まった値にそろえる（合わない値は捨てる）
export function aiClean(j) {
  const o = {}; if (!j || typeof j !== "object") return o;
  for (const k of ["when", "competitor", "line"]) { const v = cleanAnswer(k, j[k]); if (v != null) o[k] = v; }
  { const v = j.target != null ? cleanAnswer("hires", String(j.target)) : null; if (typeof v === "number") o.hires = v; }
  { const v = Array.isArray(j.segments) ? cleanAnswer("segments", j.segments) : null; if (v && v[0] !== ASK.segments.none) o.segments = v; }
  return o;
}
async function aiSuggest() {
  if (!aiOn()) return { off: true };
  const C = fillCuts(); const by = new Map(C.map((c) => [c.k, c])); const ks = ["when", "hires", "segments", "competitor", "line"].filter((k) => by.has(k));
  const done = (await P().query(`SELECT count(*)::int AS n FROM mc_call_leads WHERE (fill->'_ai'->>'at')::timestamptz >= ((now() AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo')`)).rows[0].n;
  const left = AI_DAILY() - done; if (left <= 0) return { n: 0, cap: true };
  const ids = await cutsScope();
  const rows = (await qs(`SELECT c.id, (SELECT string_agg(x->>'text', ' ') FROM (SELECT g.transcript FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.transcript IS NOT NULL
        ORDER BY g.created_at DESC LIMIT 2) t, jsonb_array_elements(t.transcript->'lines') AS x) AS text
      FROM mc_call_leads c WHERE ${[...BASE, callableSql(), `(${ks.map((k) => `${by.get(k).st} IN ('u','a')`).join(" OR ")})`,
        `COALESCE((c.fill->'_ai'->>'at')::timestamptz < now() - interval '30 days', true)`,
        `EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.transcript IS NOT NULL AND g.created_at > now() - interval '90 days')`].join(" AND ")}
      ORDER BY COALESCE(c.hot,0) DESC, c.id LIMIT ${left}`, [ids])).rows;
  let n = 0;
  for (const r of rows) {
    if (!r.text || r.text.length < 80) continue;
    let sug = {};
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`, {   // 鍵は送る直前に MOCHICA 専用キーへ差し替わる（共通キーが無くても "undefined" を送らない）
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: aiPrompt(r.text) }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 1024, temperature: 0, thinkingConfig: { thinkingBudget: 0 } } }) });
      if (!res.ok) throw new Error(`Gemini ${res.status}`);
      const j = await res.json(); const t = (((j.candidates || [])[0] || {}).content || {}).parts?.map((p) => p.text || "").join("") || "";
      sug = aiClean(JSON.parse(t));
    } catch (e) { console.error("[mcfill] AI の候補を作れませんでした", r.id, e.message); continue; }
    await P().query(`UPDATE mc_call_leads SET fill = jsonb_set(COALESCE(fill,'{}'::jsonb), '{_ai}', $2::jsonb) WHERE id=$1`, [r.id, JSON.stringify({ at: new Date().toISOString(), sug, model: "gemini-2.5-flash" })]);
    n++;
  }
  return { n };
}

// ---- 通話の文字起こしから埋める（2026-12-15 福井さん「トークの文字起こしから SF を自動で埋める。夕方に自動で」）----
//   読むのは SHOBO のコネクタの Claude（mochicall_transcript_fill）。kinbot のサーバーは AI を呼ばない（Gemini の費用は増えない）。
//   流れ：list で「その日つながった通話の文字起こし＋まだ分かっていない項目」を渡す → Claude が読んで値を決める → apply で書く。
//   書くのは、まだ分かっていない項目（切り口の印が u・a）だけ。人が入れた値・SF にある値は書き換えない（SF の決まりは sfWriteAnswer＝mcsffill.js と同じ）。
//   前の作り（aiSuggest）は「人が押すまで値にしない」だったが、空いている項目だけなので確認なしで書く（2026-12-15 福井さん了承）。
//   読んだ通話は mc_tr_fill に印を付け、二度読まない（大きな mc_call_logs には列を足さない）。
export const TR_KEYS = ["when", "hires", "segments", "competitor", "line", "person"];
const TR_WHO = "SHOBO AI";   // だれが埋めたか。インサイドの「SF を埋めた件数」に混ざらないよう、人の名前にしない
const TR_MIN_SEC = 40;       // これより短い通話は話が無い（受付で切られた等）ので読まない
let _trReady = null;
function ensureTr() {
  if (_trReady) return _trReady;
  _trReady = (async () => {
    await ensureFill();
    await P().query(`CREATE TABLE IF NOT EXISTS mc_tr_fill (log_id INT PRIMARY KEY, lead_id INT, n INT NOT NULL DEFAULT 0, res JSONB, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _trReady = null; throw e; });
  return _trReady;
}
const trOpen = (st) => TR_KEYS.filter((k) => st && (st[k] === "u" || st[k] === "a"));
const trAsk = (k) => { const a = ASK[k]; return { k, label: a.label, type: a.type, ...(a.opts ? { opts: a.opts } : {}), ...(a.none ? { none: a.none } : {}) }; };
export function trText(lines, max = 6000) {
  return (lines || []).map((x) => `${x.who ? `${x.who}：` : ""}${x.text || ""}`).join("\n").slice(0, max);
}
// 読む通話の一覧。days 日前から今までの、録音のある通話で、まだ読んでいないもの（新しい順）
export async function trFillList({ days = 3, limit = 10, readLines } = {}) {
  await ensureTr();
  const d = Math.max(1, Math.min(14, parseInt(days, 10) || 3)); const lim = Math.max(1, Math.min(20, parseInt(limit, 10) || 10));
  const cand = (await P().query(`SELECT g.id, g.lead_id, g.caller, g.created_at, g.rec, g.transcript, g.reach, g.outcome, c.company
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id
      WHERE NOT g.undone AND g.created_at > now() - make_interval(days => $1::int) AND g.rec ? 'recId'
        AND COALESCE((g.rec->>'duration')::numeric, 0) >= $2
        AND NOT EXISTS (SELECT 1 FROM mc_tr_fill t WHERE t.log_id = g.id)
      ORDER BY g.created_at DESC LIMIT 200`, [d, TR_MIN_SEC])).rows;
  //   項目の印は、候補の会社の分をまとめて1回で数える（1社ずつだと 20件で5秒ほどかかったため）
  const marks = new Map();
  const ids = [...new Set(cand.map((g) => g.lead_id))];
  if (ids.length) {
    const C = fillCuts().filter((c) => TR_KEYS.includes(c.k));
    const rs = (await P().query(`SELECT c.id, ${C.map((c, i) => `${c.st} AS s${i}`).join(", ")} FROM mc_call_leads c WHERE c.id = ANY($1::int[])`, [ids])).rows;
    for (const r of rs) { const st = {}; C.forEach((c, i) => { st[c.k] = r[`s${i}`]; }); marks.set(r.id, st); }
  }
  const items = []; let noOpen = 0, noText = 0, rest = 0;
  for (const g of cand) {
    if (items.length >= lim) { rest++; continue; }
    const open = trOpen(marks.get(g.lead_id));
    //   もう埋める項目が無い会社は、読まずに印だけ付ける（次から候補に出さない）
    if (!open.length) { await P().query(`INSERT INTO mc_tr_fill (log_id, lead_id, n, res, by_user) VALUES ($1,$2,0,'{"why":"埋める項目なし"}',$3) ON CONFLICT DO NOTHING`, [g.id, g.lead_id, TR_WHO]); noOpen++; continue; }
    const { lines, missing } = await (readLines || transcriptLinesOf)(g).catch(() => ({ lines: [], missing: true }));
    const text = trText(lines);
    if (missing || text.length < 80) {
      //   Zoom の文字起こしは遅れて届くことがあるので、2日たっても無いときだけ印を付ける
      if (Date.now() - new Date(g.created_at).getTime() > 2 * 86400e3) await P().query(`INSERT INTO mc_tr_fill (log_id, lead_id, n, res, by_user) VALUES ($1,$2,0,'{"why":"文字起こしなし"}',$3) ON CONFLICT DO NOTHING`, [g.id, g.lead_id, TR_WHO]);
      noText++; continue;
    }
    items.push({ log: g.id, lead: g.lead_id, company: g.company || "", caller: g.caller || "", at: g.created_at, reach: g.reach || "", outcome: g.outcome || "",
      ask: open.map(trAsk), transcript: text });
  }
  return { items, skipped: { noOpen, noText }, more: rest > 0 };
}
// 1通話分を書く。values＝{項目: 値}。confirm でないときは下見（何も書かない）。値が無くても confirm で「読んだ」印を付ける
export async function trFillApply({ log, values = {}, evidence = {}, confirm = false, by = "", sfOwner = null } = {}) {
  await ensureTr();
  const id = parseInt(log, 10); if (!id) throw new Error("log（架電の記録の id）を渡してください");
  const g = (await P().query(`SELECT g.id, g.lead_id, c.sf_lead_id FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id WHERE g.id=$1 AND NOT g.undone`, [id])).rows[0];
  if (!g) throw new Error("この架電の記録は見つかりません（取り消された記録かもしれません）");
  if ((await P().query(`SELECT 1 FROM mc_tr_fill WHERE log_id=$1`, [id])).rows.length) return { log: id, already: true, n: 0 };
  const m = await leadMarks(g.lead_id); const open = new Set(trOpen(m && m.st));
  const plan = [], skipped = [];
  for (const [k, raw] of Object.entries(values && typeof values === "object" ? values : {})) {
    if (raw == null || raw === "") continue;
    if (!TR_KEYS.includes(k)) { skipped.push({ k, why: "この道具では入れられない項目です" }); continue; }
    if (!open.has(k)) { skipped.push({ k, why: "すでに分かっている項目なので書き換えません" }); continue; }
    const v = cleanAnswer(k, raw);
    if (v == null) { skipped.push({ k, why: "選べる値ではありません", got: raw }); continue; }
    plan.push({ k, label: ASK[k].label, v, ev: clip((evidence || {})[k], 200) });
  }
  if (!confirm) return { log: id, lead: g.lead_id, dry: true, plan, skipped };
  let sfH = {};
  for (const p of plan) { const r = await applyAnswer(g.lead_id, p.k, p.v, { who: TR_WHO, via: "transcript" }); sfH = { ...sfH, ...r.sfHearing }; }
  let sf = { n: 0 };
  if (Object.keys(sfH).length && sfOwner) {
    try { sf = await sfWriteAnswer(await sfOwner(), { leadId: g.lead_id, sfLeadId: g.sf_lead_id, hearing: sfH, who: TR_WHO }); }
    catch (e) { sf = { n: 0, error: String(e.message).slice(0, 160) }; console.error("[mcfill] 文字起こしの値を SF に書けませんでした", g.lead_id, sf.error); }
  }
  await P().query(`INSERT INTO mc_tr_fill (log_id, lead_id, n, res, by_user) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [id, g.lead_id, plan.length, JSON.stringify({ plan, skipped, sf }), clip(by, 80)]);
  return { log: id, lead: g.lead_id, n: plan.length, plan, skipped, sf };
}

export function registerMcFill(app, { adminOnly, guard, isAdmin, me, leadOk, myListIds, sfActor }) {
  ensureFill().catch((e) => console.error("[mcfill] 表を作れませんでした（あとで作り直します）", e.message));
  // 充足率（管理者：全員分。ほかの人も見られる＝切り口タブと同じくログインしていれば読める）
  app.get("/api/mccall/fill/stats", guard(async (req, res) => {
    //   wait=1（管理者だけ）：数え終わるまで待つ（試験・夜の確かめ用。道具は待たずに返す）
    const v = await fillStats({ scope: String(req.query.scope || "call"), fresh: req.query.fresh === "1" && isAdmin(req), wait: req.query.wait === "1" && isAdmin(req) });
    const hist = (await P().query(`SELECT day, data->>'rate' AS rate, data->>'n' AS n FROM mc_fill_daily WHERE scope='call' ORDER BY day DESC LIMIT 14`).catch(() => ({ rows: [] }))).rows;
    //   自動で埋める処理（夜の窓だけ動く）がいま止まっているか・次にいつ動くかを1行で添える（処理ごとの様子は管理者だけ）
    res.json({ ...v, hist: hist.map((h) => ({ day: h.day, rate: h.rate == null ? null : Number(h.rate), n: Number(h.n) || 0 })), ai: aiOn(), admin: !!isAdmin(req), night: nightState(null, { jobs: !!isAdmin(req) }) });
  }));
  // 架電画面の質問（開いた会社の未確認の項目を、アポに効く順に最大2つ）
  app.get("/api/mccall/leads/:id/fill-ask", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const lead = (await P().query(`SELECT list_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!isAdmin(req) && !(await leadOk(req, lead.list_id, id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    await ensureFill(); const m = await leadMarks(id);
    res.json({ ok: true, id, items: m ? pickAsks(m.st, m.fill) : [] });
  }));
  // 答えを入れる（架電画面：via=call。SF には記録のときに今までの流れで書く／埋める作業：via=task。SF にもすぐ書き戻す）
  app.post("/api/mccall/leads/:id/fill", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {}; const k = String(b.k || "");
    const lead = (await P().query(`SELECT list_id, sf_lead_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!isAdmin(req) && !(await leadOk(req, lead.list_id, id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    if (!ASK[k]) return res.status(400).json({ error: "その項目は入れられません" });
    const who = me(req); const via = b.via === "call" ? "call" : "task";
    if (b.skip) { await skipAnswer(id, k, { who }); return res.json({ ok: true, skipped: true }); }
    let r; try { r = await applyAnswer(id, k, b.v, { who, via }); } catch (e) { return res.status(400).json({ error: e.message }); }
    //   埋める作業の分は SF にもすぐ書く（待たない。書けなくても答えは残っている）
    if (via === "task" && Object.keys(r.sfHearing).length) {
      (async () => { const owner = await sfActor(req); await sfWriteAnswer(owner, { leadId: id, sfLeadId: lead.sf_lead_id, hearing: r.sfHearing, who }); })()
        .catch((e) => console.error("[mcfill] SF に書き戻せませんでした", id, k, String(e.message).slice(0, 160)));
    }
    res.json({ ok: true, hearing: r.hearing, value: r.value });
  }));
  // 埋める作業の一覧（管理者は全リスト、ほかの人は自分が入れるリストだけ）と、だれが何件埋めたか
  app.get("/api/mccall/fill/tasks", guard(async (req, res) => {
    const keys = String(req.query.keys || "").split(",").filter(Boolean);
    const listIds = isAdmin(req) ? null : await myListIds(req);
    const items = listIds && !listIds.length ? [] : await fillTasks({ listIds, limit: req.query.limit, keys });
    res.json({ ok: true, items, who: await fillWho(), keys: TASK_KEYS.map((k) => ({ k, label: ASK[k].label })), ai: aiOn() });
  }));
  // 夜の処理を今すぐ回す（管理者だけ。外の有料サービスは呼ばない）
  //   全リードを読むので、業務時間中は始めない（force=1 で今すぐ。2026-12-02 福井さん「重い処理は夜の9時から朝の7時まで」）
  app.post("/api/mccall/fill/run", adminOnly(async (req, res) => { if (nightDeny(req, res, "充足率の夜の処理")) return; res.json({ ok: true, ...(await fillNight()) }); }));
  // 通話の文字起こしから埋める（管理者だけ。SHOBO のコネクタの mochicall_transcript_fill が呼ぶ）
  app.get("/api/mccall/fill/transcript", adminOnly(async (req, res) => {
    res.json({ ok: true, ...(await trFillList({ days: req.query.days, limit: req.query.limit })) });
  }));
  app.post("/api/mccall/fill/transcript", adminOnly(async (req, res) => {
    const b = req.body || {};
    try { res.json({ ok: true, ...(await trFillApply({ log: b.log, values: b.values, evidence: b.evidence, confirm: b.confirm === true, by: me(req), sfOwner: () => sfActor(req) })) }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  }));
}
