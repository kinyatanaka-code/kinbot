// MOCHICALL：リードの項目を CSV でまとめて直す（2026-12-01 福井さん 第4段 Item 22）
//
// なぜ要るか：
//   切り口の項目（リードソース・担当・ステージ・採用区分・検討時期 など）は、これまで1社ずつしか直せなかった。
//   まとめて直したいときに、CSV を書き出して表計算ソフトで直し、戻すだけで済むようにする。
//
// 流れ（まちがえて大量に書き換えないための決まり）：
//   ① 書き出す（今の値が入った CSV）→ ② 直した CSV を読ませて「下見」（何件をどう変えるか。前→後。ここでは何も書かない）
//   → ③ 確定は1回だけ → ④ 取り消しも1回だけ（確定のあとに、ほかの人が直した値には触らない）
//   ・空のマスは「変えない」。消したいときはマスに「（消す）」と書く（うっかり消さないため）
//   ・人が入れた値（架電で聞いた値・埋める作業で入れた値・人が付けた担当）を書き換える・消すときは、下見に件数を出し、
//     画面で「人が入れた値も直す」にチェックを入れたときだけ直す（入れなければ、その分は飛ばす）
//   ・下見のあとに値が変わったリードは、確定のときに飛ばす（古い下見で上書きしない）
//
// 値の置き場所は今までと同じ（置き場所を増やさない）：
//   検討時期・採用目標人数・採用管理ツール・LINE・採用担当者名・採用区分 → ヒアリング（mc_call_leads.hearing）／足した値（fill）＝埋める作業（mcfill.js）と同じ
//   マイナビ掲載・都道府県・業界・業種 → 足した値（fill。by=human）
//   リードソース → seg.source（人が直した印を fill.source に残し、属性を計算し直しても消えないようにする）。SF には書かない
//   担当 → リードの移行（mctransfer.js）と同じ：リスト管理の担当（1人300件まで）＋ MOCHICALL の担当
//   ステージ → SF のリードの状況（架電画面で変えるときと同じ決まり：基本の7つだけ・コンバート用の値は書かない・SF に無いリードは変えられない）
// SF に書き戻すのは今の決まりどおり：ヒアリングの項目（mcsffill.js の決まり。MCCALL_FILL_SF=0 で止まる）とステージだけ。
//   まとめての直しは個人の評価（SF の項目を埋めた数＝mc_sf_fills）には数えない。
// AI・有料のサービスは使わない。SF の呼び出しは、SF に書く項目を直したリード1件につき2回（今の値を読む・書く）。1回の CSV は5,000行まで。
import { dbPool, mcBalesHandoff, mcHoldCapAll, mcOwnerIndexReset, normCompanyKey, HOLD_N, HOLD_ENFORCE, BALES_NONE } from "./db.js";
import { ASK, cleanAnswer, answerPatch, ensureFill } from "./mcfill.js";
import { cleanHearing, mergeHearing } from "./mchearing.js";
import { readInputs, planFills, pickedFields, FILL_SOQL_FIELDS } from "./mcsffill.js";
import { sfQuery, sfUpdateRecord } from "./salesforce.js";
import { computeMql } from "./mcsfsync.js";
import { stageCode } from "./mcstage.js";

const P = () => dbPool();
export const MAX_ROWS = 5000;
export const CLEAR = "（消す）";
const PREVIEW_LIFE_MIN = 60;
const nk = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isSfLead = (v) => /^00Q[0-9A-Za-z]{12,15}$/.test(String(v || ""));
const jstDay = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

// 直せる項目。kind：seg＝リードソース／owner＝担当／stage＝ステージ／ask＝埋める作業と同じ項目（mcfill.js の ASK）
export const FIELDS = [
  { k: "source", label: "リードソース", alias: ["リード元"], kind: "seg" },
  { k: "owner", label: "担当", alias: ["担当者（社内）", "自社担当"], kind: "owner" },
  { k: "stage", label: "ステージ", alias: ["リードステージ", "リードの状況"], kind: "stage" },
  { k: "segments", label: "採用区分", alias: ["採用対象"], kind: "ask" },
  { k: "when", label: "検討時期", alias: ["選考開始時期", "次卒の選考開始時期"], kind: "ask" },
  { k: "hires", label: "採用目標人数", alias: ["採用人数"], kind: "ask" },
  { k: "competitor", label: "採用管理ツール", alias: ["ATS", "採用管理ツール（ATS）"], kind: "ask" },
  { k: "line", label: "採用でのLINE", alias: ["LINE", "採用での LINE"], kind: "ask" },
  { k: "mynavi", label: "マイナビ掲載", alias: [], kind: "ask" },
  { k: "person", label: "採用担当者名", alias: [], kind: "ask" },
  { k: "pref", label: "都道府県", alias: [], kind: "ask" },
  { k: "gyokai", label: "業界", alias: [], kind: "ask" },
  { k: "gyoshu", label: "業種", alias: [], kind: "ask" },
];
const KEY_COLS = { id: ["ID", "リードID", "id"], sf: ["SFリードID", "SF リード ID", "SFのリードID", "sf_lead_id"], company: ["会社名", "企業名"] };
const hk = (s) => nk(s).replace(/\s/g, "").toLowerCase();

// ---- CSV を読む（引用符・引用符の中の改行とカンマ・先頭の BOM に対応）----
export function parseCsv(text) {
  const s = String(text || "").replace(/^﻿/, ""); const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cur); cur = ""; rows.push(row); row = []; }
    else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => nk(c) !== ""));
}
export const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// 見出しの行 → どの列がどの項目か。知らない見出しは unknown に入れて画面で知らせる（黙って読み飛ばさない）
export function mapHeader(head) {
  const cols = { fields: [] }; const unknown = [];
  head.forEach((h, i) => {
    const t = hk(h); if (!t) return;
    for (const [k, names] of Object.entries(KEY_COLS)) if (names.some((n) => hk(n) === t)) { if (cols[k] == null) cols[k] = i; return; }
    const f = FIELDS.find((x) => hk(x.label) === t || x.alias.some((a) => hk(a) === t));
    if (f) { if (!cols.fields.some((x) => x.k === f.k)) cols.fields.push({ k: f.k, i }); return; }
    if (!["リスト", "リスト名"].includes(nk(h))) unknown.push(nk(h).slice(0, 30));
  });
  return { cols, unknown };
}
// ヒアリングの文（「困りごと：〜／ほしい人：〜」）から採用対象を読む
const whoOfNeed = (need) => { const m = /ほしい人：([^／]*)/.exec(String(need || "")); return m ? ASK.segments.opts.filter((x) => m[1].includes(x)) : []; };
// いまの値（書き出し・前→後の比べ・人が入れた値かどうか）。DB は読まない
//   human＝人が入れた値（架電で聞いた・埋める作業・CSV で入れた）。自動の値・取り込んだ元の値は human=false
export function currentOf(lead, k) {
  const h = lead.hearing || {}, f = lead.fill || {}, seg = lead.seg || {};
  const fv = (x) => (f[x] && f[x].v != null && f[x].v !== "" ? f[x] : null);
  if (k === "when") return { v: h.when || "", human: !!h.when };
  if (k === "hires") return h.target != null && h.target !== "" ? { v: Number(h.target), human: true } : fv("hires") ? { v: fv("hires").v, human: fv("hires").by === "human" } : { v: "", human: false };
  if (k === "segments") { const a = fv("segments") && Array.isArray(f.segments.v) ? f.segments.v : null; if (a && a.length) return { v: a, human: f.segments.by === "human" }; const w = whoOfNeed(h.need); return { v: w, human: w.length > 0 }; }
  if (k === "competitor") return { v: h.ats || "", human: !!h.ats };
  if (k === "line") return { v: h.line || "", human: !!h.line };
  if (k === "person") return { v: h.name || "", human: !!h.name };
  if (k === "mynavi") return fv("mynavi") ? { v: f.mynavi.v, human: f.mynavi.by === "human" } : { v: "", human: false };
  if (k === "pref" || k === "gyokai" || k === "gyoshu") {
    if (fv(k) && f[k].by === "human") return { v: f[k].v, human: true };
    return { v: seg[k] || (fv(k) ? f[k].v : "") || "", human: false };
  }
  if (k === "source") return { v: seg.source || "", human: !!(f.source && f.source.by === "human") };
  if (k === "stage") return { v: (lead.sfx && !lead.sfx._missing && lead.sfx.Status) || seg.stage || "", human: false };
  if (k === "owner") return { v: lead.ownerName || "", human: !!lead.ownerName };
  return { v: "", human: false };
}
export const showVal = (v) => (Array.isArray(v) ? v.join("・") : v == null ? "" : String(v));
// マスの文字 → 項目ごとの値。{ skip }＝空（変えない）／{ clear }＝消す／{ v }＝値／{ err }＝入れられない値
export function cellValue(k, raw) {
  const s = nk(raw); if (!s) return { skip: true };
  if (s === CLEAR || s === "(消す)") return k === "stage" ? { err: "ステージは消せません（別のステージを入れてください）" } : { clear: true };
  if (k === "source") return s.length <= 60 ? { v: s } : { err: "リードソースは60文字までです" };
  if (k === "owner" || k === "stage") return { v: s.slice(0, 120) };
  const a = ASK[k]; if (!a) return { err: "直せない項目です" };
  const v = cleanAnswer(k, a.type === "multi" ? s.split(/[・、,，/／\s]+/).filter(Boolean) : s);
  if (v == null) return { err: `「${s.slice(0, 20)}」は入れられません（${a.opts ? `選べる値：${a.opts.slice(0, 13).join("・")}${a.opts.length > 13 ? " など" : ""}${a.none ? `・${a.none}` : ""}` : a.type === "num" ? `数字か「${a.none}」` : "名前や言葉を入れてください"}）` };
  return { v };
}
// 項目ごとの変更を、ヒアリングと足した値に入れる（mcfill.js の applyAnswer と同じ分け方。DB は読まない）
export function applyAsk(lead, k, val, { who = "", at = new Date().toISOString() } = {}) {
  let hearing = lead.hearing ? { ...lead.hearing } : null; const fill = { ...(lead.fill || {}) };
  if (val.clear) {
    const drop = (key) => { if (hearing) { delete hearing[key]; } };
    if (k === "when") drop("when"); else if (k === "competitor") drop("ats"); else if (k === "line") drop("line"); else if (k === "person") drop("name");
    else if (k === "hires") { drop("target"); delete fill.hires; }
    else if (k === "segments") { delete fill.segments; if (hearing && hearing.need) { const t = String(hearing.need).replace(/／?ほしい人：[^／]*/, "").replace(/^／/, ""); if (t) hearing.need = t; else delete hearing.need; } }
    else delete fill[k];
    if (hearing && !Object.keys(hearing).some((x) => !["at", "by"].includes(x) && hearing[x] != null && hearing[x] !== "")) hearing = null;
    return { hearing, fill: Object.keys(fill).length ? fill : null, sfHearing: {} };
  }
  const { h, f } = answerPatch(k, val.v, lead.hearing);
  if (Object.keys(h).length) {
    hearing = mergeHearing(lead.hearing, { ...cleanHearing(h), ...(h.need ? { need: String(h.need).slice(0, 400) } : {}) });
    if (hearing) { hearing.at = at; hearing.by = who; }
    if (k === "hires") delete fill.hires;   // 人数を入れたら「採用予定なし」の印は外す
  }
  for (const [kk, vv] of Object.entries(f)) {
    if (kk === "_gyokai") { if (!(lead.seg && lead.seg.gyokai) && !(fill.gyokai && fill.gyokai.by === "human")) fill.gyokai = { v: vv, by: "auto", src: "人が入れた業種から", at }; continue; }
    fill[kk] = { v: vv, by: "human", who, via: "csv", at };
  }
  return { hearing, fill: Object.keys(fill).length ? fill : null, sfHearing: h };
}

let _ready = null;
export function ensureBulkFix() {
  if (_ready) return _ready;
  _ready = (async () => {
    await ensureFill();
    await P().query(`CREATE TABLE IF NOT EXISTS mc_bulk_runs (id SERIAL PRIMARY KEY, by_user TEXT, file_name TEXT, state TEXT NOT NULL DEFAULT 'preview',
      summary JSONB, opts JSONB, result JSONB, created_at TIMESTAMPTZ DEFAULT now(), applied_at TIMESTAMPTZ, undone_at TIMESTAMPTZ, undone_by TEXT)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_bulk_rows (id SERIAL PRIMARY KEY, run_id INT NOT NULL, line INT, lead_id INT, company TEXT,
      changes JSONB, before JSONB, after JSONB, state TEXT NOT NULL DEFAULT 'plan', note TEXT)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_rows_run ON mc_bulk_rows(run_id)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

export function registerMcBulkFix(app, d) {
  const { adminOnly, me, sfActor, nameMap, balesMain, todayOwnerOf, mochicaSet, isMcIntern, statusPicklist, stageValues, recycle, sfForget } = d;
  const LEAD_COLS = `c.id, c.list_id, c.company, c.src, c.src_key, c.sf_lead_id, c.hearing, c.fill, c.seg, c.sfx, c.assigned_to, c.done`;
  // リスト管理（BALES）の行の今の担当：担当の名前（未割り振りの印は空）→ 無ければ追加した人
  async function balesOwners(pairs) {
    const m = new Map(); if (!pairs.length) return m;
    const rows = (await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.assign_name AS n, r.assign_email AS e, h.member AS hm, h.email AS he
      FROM mochica_bales_rows r LEFT JOIN mochica_bales_handoff h ON h.list_key=r.list_key AND h.row_key=r.row_key
      WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b))`, [pairs.map((x) => x.l), pairs.map((x) => x.k)])).rows;
    for (const r of rows) m.set(`${r.l}\t${r.k}`, { n: r.n || "", e: r.e || "", hm: r.hm || "", he: r.he || "" });
    return m;
  }
  const balesKeyOf = (lead) => (lead.src === "bales" && String(lead.src_key || "").includes("|") ? { l: String(lead.src_key).replace(/[|][^|]*$/, ""), k: String(lead.src_key).replace(/^.*[|]/, "") } : null);
  // リードに「今の担当の名前」を付ける（リスト管理の担当 → MOCHICALL の担当の順）
  async function withOwners(leads, names) {
    const pairs = leads.map(balesKeyOf).filter(Boolean); const bo = await balesOwners(pairs);
    for (const c of leads) {
      const bk = balesKeyOf(c); const o = bk ? bo.get(`${bk.l}\t${bk.k}`) : null;
      const bn = o ? (o.n && o.n !== BALES_NONE ? o.n : o.n === BALES_NONE ? "" : o.hm) : "";
      c.ownerName = bn || (c.assigned_to ? names.get(String(c.assigned_to).toLowerCase()) || c.assigned_to : "");
    }
    return leads;
  }
  // 担当の欄の文字 → kinbot の人（メール）。名前は空白を無視して照らす。同じ名前が2人いたら決めない
  async function ownerResolver() {
    const names = await nameMap(); const mc = await mochicaSet().catch(() => new Set());
    const byName = new Map(); for (const [e, n] of names) { const key = hk(n); if (!key) continue; byName.set(key, byName.has(key) ? "*" : e); }
    const memo = new Map();
    return async (s) => {
      const t = hk(s); if (memo.has(t)) return memo.get(t);
      let email = names.has(t) ? t : byName.get(t) || ""; let out;
      if (email === "*") out = { err: `「${nk(s)}」という名前の人が2人以上います。メールアドレスで書いてください` };
      else if (!email) out = { err: `「${nk(s).slice(0, 30)}」は kinbot の人に見つかりません（名前かメールアドレスで）` };
      else if (!mc.has(email) && !(await isMcIntern(email).catch(() => false))) out = { err: `${names.get(email) || email}さんは MOCHICA のメンバーではありません` };
      else out = { email, name: names.get(email) || email };
      memo.set(t, out); return out;
    };
  }

  // ---- 書き出す（今の値。これを直して読ませる）----
  app.get("/api/mccall/bulkfix/export", adminOnly(async (req, res) => {
    await ensureBulkFix();
    const listId = parseInt(req.query.list, 10) || 0; const p = []; let w = `l.biz='MOCHICA' AND NOT l.closed AND c.dup_of IS NULL`;
    if (listId) { p.push(listId); w += ` AND c.list_id=$${p.length}`; }
    if (req.query.open === "1") w += ` AND NOT c.done`;
    const total = +(await P().query(`SELECT count(*) AS n FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE ${w}`, p)).rows[0].n;
    const rows = (await P().query(`SELECT ${LEAD_COLS}, l.name AS list FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE ${w} ORDER BY c.list_id, c.id LIMIT ${MAX_ROWS}`, p)).rows;
    await withOwners(rows, await nameMap());
    const head = ["ID", "SFリードID", "会社名", "リスト", ...FIELDS.map((f) => f.label)];
    const lines = [head.map(csvCell).join(",")];
    for (const c of rows) lines.push([c.id, isSfLead(c.sf_lead_id) ? c.sf_lead_id : "", c.company || "", c.list || "", ...FIELDS.map((f) => showVal(currentOf(c, f.k).v))].map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="mochicall-leads-${jstDay()}.csv"`);
    res.setHeader("X-Total", String(total)); res.setHeader("X-Rows", String(rows.length));
    res.send("﻿" + lines.join("\r\n") + "\r\n");
  }));

  // ---- 下見：何も書かずに、何件をどう変えるかを返す。下見そのものは表に残す（確定はこの下見の番号で1回だけ）----
  app.post("/api/mccall/bulkfix/preview", adminOnly(async (req, res) => {
    await ensureBulkFix(); const u = me(req);
    const rows = parseCsv((req.body || {}).csv);
    if (rows.length < 2) return res.status(400).json({ error: "CSV に直す行がありません。1行目に見出し、2行目から値を入れてください" });
    if (rows.length - 1 > MAX_ROWS) return res.status(400).json({ error: `1回に読めるのは ${MAX_ROWS.toLocaleString()} 行までです（${(rows.length - 1).toLocaleString()} 行ありました）。分けて読ませてください` });
    const { cols, unknown } = mapHeader(rows[0]);
    if (cols.id == null && cols.sf == null) return res.status(400).json({ error: "見出しに「ID」か「SFリードID」の列が要ります（どのリードを直すかを決めるため）。「書き出す」で作った CSV を直して使ってください" });
    if (!cols.fields.length) return res.status(400).json({ error: `直せる項目の列がありません。見出しは次のどれかにしてください：${FIELDS.map((f) => f.label).join("・")}` });
    // リードを引く
    const ids = [], sfs = [];
    for (const r of rows.slice(1)) { const a = parseInt(nk(cols.id != null ? r[cols.id] : ""), 10); if (a > 0) ids.push(a); else { const s = nk(cols.sf != null ? r[cols.sf] : ""); if (isSfLead(s)) sfs.push(s.slice(0, 15)); } }
    const found = (await P().query(`SELECT ${LEAD_COLS}, l.closed, l.name AS list FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id
      WHERE l.biz='MOCHICA' AND (c.id = ANY($1::int[]) OR left(c.sf_lead_id, 15) = ANY($2::text[]))`, [ids, sfs])).rows;
    const names = await nameMap(); await withOwners(found, names);
    const byId = new Map(found.map((c) => [c.id, c])); const bySf = new Map();
    for (const c of found) if (isSfLead(c.sf_lead_id)) { const key = c.sf_lead_id.slice(0, 15); bySf.set(key, bySf.has(key) ? null : c); }
    const has = (k) => cols.fields.some((x) => x.k === k);
    const resolveOwner = has("owner") ? await ownerResolver() : null;
    // ステージ：SF の選択リストから（基本の7つ。コンバート用の値は書けない）。SF を読めなければステージの列は直せない
    let stg = null, stgErr = "";
    if (has("stage")) { try { const owner = await sfActor(req); const opts = await statusPicklist(owner); const sv = await stageValues(owner); stg = { opts, conv: sv.conv, byCode: sv.byCode }; } catch (e) { stgErr = `SF を読めないので、ステージは直せません（${String(e.message).slice(0, 60)}）`; } }
    const stageOfCell = (s) => { const t = nk(s); const o = stg.opts.find((x) => x.value === t || x.label === t); const v = o ? o.value : stg.byCode.get(stageCode(t) || t.replace(/[^0-9]/g, "").padStart(2, "0")); return v && !stg.conv.has(v) ? v : ""; };
    // 担当の300件の上限：今の総数に、この CSV で増える分を足して数える
    let hold = null;
    if (has("owner")) { const hc = await mcHoldCapAll({ dry: true }).catch(() => null); if (hc && Array.isArray(hc.people)) hold = new Map(hc.people.map((x) => [hk(x.name), x.total])); }
    const bm = has("owner") ? await balesMain().catch(() => null) : null;
    const balesName = new Map();
    const nameFor = async (email, fb) => { if (!balesName.has(email)) balesName.set(email, (bm ? await todayOwnerOf(email, bm).catch(() => "") : "") || fb); return balesName.get(email); };

    const plan = [], errors = [], seen = new Set(); const sum = { rows: rows.length - 1, leads: 0, cells: 0, human: 0, clear: 0, same: 0, by: {} };
    const addErr = (line, company, why) => { if (errors.length < 300) errors.push({ line, company: String(company || "").slice(0, 60), why }); sum.err = (sum.err || 0) + 1; };
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]; const line = i + 1;
      const idv = parseInt(nk(cols.id != null ? r[cols.id] : ""), 10), sfv = nk(cols.sf != null ? r[cols.sf] : "").slice(0, 15);
      const csvCo = nk(cols.company != null ? r[cols.company] : "");
      const lead = idv > 0 ? byId.get(idv) : bySf.get(sfv);
      if (!lead) { addErr(line, csvCo, idv > 0 ? `ID ${idv} のリードが見つかりません` : sfv ? (bySf.has(sfv) ? "同じ SF リードID のリードが2件あるので、ID の列で指定してください" : "この SF リードID のリードが見つかりません") : "ID が空です"); continue; }
      if (seen.has(lead.id)) { addErr(line, lead.company, "同じリードが CSV に2回出ています（最初の行だけ使います）"); continue; }
      if (lead.closed) { addErr(line, lead.company, `閉じたリスト「${lead.list}」のリードなので直しません`); continue; }
      // 会社名が違う行は直さない（行がずれた CSV で、別の会社を書き換えないため）
      if (csvCo && normCompanyKey(csvCo) !== normCompanyKey(lead.company || "")) { addErr(line, csvCo, `会社名が違います（ID ${lead.id} は「${String(lead.company || "").slice(0, 30)}」）。行がずれていないか確かめてください`); continue; }
      seen.add(lead.id);
      const changes = [];
      for (const { k, i: ci } of cols.fields) {
        const F = FIELDS.find((x) => x.k === k); const cv = cellValue(k, r[ci]);
        if (cv.skip) continue;
        if (cv.err) { addErr(line, lead.company, `${F.label}：${cv.err}`); continue; }
        const cur = currentOf(lead, k); let val = cv, show = cv.clear ? "（消す）" : showVal(cv.v);
        if (k === "stage") {
          if (stgErr) { addErr(line, lead.company, stgErr); continue; }
          if (!isSfLead(lead.sf_lead_id)) { addErr(line, lead.company, "ステージ：SF のリードと結びついていないので変えられません"); continue; }
          const v = stageOfCell(cv.v); if (!v) { addErr(line, lead.company, `ステージ：「${cv.v.slice(0, 20)}」は選べません（01〜05・89・99 の番号か、SF のリードの状況の値。コンバート用の値は SF で付けます）`); continue; }
          val = { v }; show = v;
        }
        if (k === "owner" && !cv.clear) {
          const o = await resolveOwner(cv.v); if (o.err) { addErr(line, lead.company, `担当：${o.err}`); continue; }
          const bn = await nameFor(o.email, o.name);
          if (hk(cur.v) === hk(bn) || hk(cur.v) === hk(o.name)) { sum.same++; continue; }
          if (HOLD_ENFORCE && hold && !lead.done) { const key = hk(bn); const n = (hold.get(key) || 0) + 1; if (n > HOLD_N) { addErr(line, lead.company, `担当：${o.name}さんの担当が ${HOLD_N} 件の上限を超えるので付けません`); continue; } hold.set(key, n); }
          val = { v: o.email, name: o.name, bales: bn }; show = o.name;
        }
        if (cv.clear ? (Array.isArray(cur.v) ? !cur.v.length : cur.v === "" || cur.v == null) : (k !== "owner" && same(cur.v, val.v))) { sum.same++; continue; }
        if (k === "source" && cv.clear && !cur.human) { addErr(line, lead.company, "リードソース：人が直した値ではないので消せません（別の値を入れてください）"); continue; }
        if ((k === "pref" || k === "gyokai" || k === "gyoshu" || k === "mynavi") && cv.clear && !cur.human) { addErr(line, lead.company, `${F.label}：人が入れた値ではないので消せません`); continue; }
        // 人が入れた値を書き換える・消す変更（下見に件数を出し、画面でチェックを入れたときだけ直す）
        const human = cur.human && (Array.isArray(cur.v) ? cur.v.length > 0 : cur.v !== "");
        changes.push({ k, label: F.label, old: showVal(cur.v), new: show, oldRaw: cur.v, val, human, clear: !!cv.clear });
      }
      if (!changes.length) continue;
      sum.leads++; sum.cells += changes.length;
      for (const c of changes) { sum.by[c.label] = (sum.by[c.label] || 0) + 1; if (c.human) sum.human++; if (c.clear) sum.clear++; }
      plan.push({ line, lead_id: lead.id, company: lead.company || "", changes });
    }
    sum.unknown = unknown; sum.errors = errors;
    sum.sf = plan.filter((x) => x.changes.some((c) => c.k === "stage" || ["when", "hires", "segments", "competitor", "line", "person"].includes(c.k))).length;
    const run = (await P().query(`INSERT INTO mc_bulk_runs (by_user, file_name, summary) VALUES ($1,$2,$3) RETURNING id`, [u, String((req.body || {}).name || "").slice(0, 120), JSON.stringify(sum)])).rows[0];
    for (let i = 0; i < plan.length; i += 500) {
      const part = plan.slice(i, i + 500);
      await P().query(`INSERT INTO mc_bulk_rows (run_id, line, lead_id, company, changes) SELECT $1, x.line, x.lead_id, x.company, x.changes FROM jsonb_to_recordset($2::jsonb) AS x(line int, lead_id int, company text, changes jsonb)`, [run.id, JSON.stringify(part)]);
    }
    console.log(`[mcbulkfix] 下見 ${run.id}：${sum.rows}行 → ${sum.leads}社・${sum.cells}か所（人が入れた値 ${sum.human}・消す ${sum.clear}・直せない ${sum.err || 0}）by ${u}`);
    res.json({ ok: true, run: run.id, summary: sum, sample: plan.slice(0, 200).map((x) => ({ line: x.line, id: x.lead_id, company: x.company, changes: x.changes.map((c) => ({ label: c.label, old: c.old, new: c.new, human: c.human, clear: c.clear })) })) });
  }));

  // 1社の SF への書き戻し（ヒアリングの項目）。決まりは埋める作業（mcfill.js sfWriteAnswer）と同じ。書いた項目の前の値を返す（取り消しに使う）
  async function sfHearingWrite(owner, lead, sfHearing) {
    if (process.env.MCCALL_FILL_SF === "0" || !owner || !isSfLead(lead.sf_lead_id) || !Object.keys(sfHearing).length) return [];
    const gate = sfHearing.name ? { name: sfHearing.name } : null; const h = { ...sfHearing }; delete h.name;
    const cands = readInputs({ hearing: h, gate }); if (!cands.length) return [];
    const cur = ((await sfQuery(owner, `SELECT ${FILL_SOQL_FIELDS.join(", ")} FROM Lead WHERE Id='${lead.sf_lead_id}'`)).records || [])[0];
    if (!cur || cur.IsConverted) return [];
    const { fields, used } = pickedFields(planFills(cands, cur, { day: jstDay() }), {});
    if (!used.length) return [];
    await sfUpdateRecord(owner, "Lead", lead.sf_lead_id, fields); if (sfForget) sfForget(lead.sf_lead_id);
    return used.map((x) => ({ api: x.api, label: x.label, old: cur[x.api] == null ? null : String(cur[x.api]), new: String(x.send) }));
  }
  // 担当を付ける：リスト管理の行（自分の行＋主のリストの同じ会社・同じ SF リードの行）と MOCHICALL の担当（リードの移行と同じ）
  let _mainRows = null;
  async function mainRows(bm) {
    if (_mainRows && Date.now() - _mainRows.at < 60e3 && _mainRows.key === bm.listKey) return _mainRows;
    const run = (await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [bm.listKey])).rows[0];
    const byCo = new Map(), byLid = new Map();
    if (run) for (const r of (await P().query(`SELECT row_key, data->>'companyName' AS cn, sf->'lead'->>'id' AS lid FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2`, [bm.listKey, run.run_at])).rows) {
      const k = normCompanyKey(r.cn || ""), lid = String(r.lid || "").slice(0, 15);
      if (k) (byCo.get(k) || byCo.set(k, []).get(k)).push(r.row_key);
      if (lid) (byLid.get(lid) || byLid.set(lid, []).get(lid)).push(r.row_key);
    }
    _mainRows = { at: Date.now(), key: bm.listKey, byCo, byLid }; return _mainRows;
  }
  async function balesItemsOf(lead, bm) {
    const items = []; const bk = balesKeyOf(lead); if (bk) items.push(bk);
    if (bm) { const mr = await mainRows(bm); const k = normCompanyKey(lead.company || ""), lid = isSfLead(lead.sf_lead_id) ? lead.sf_lead_id.slice(0, 15) : "";
      for (const rk of [...(k ? mr.byCo.get(k) || [] : []), ...(lid ? mr.byLid.get(lid) || [] : [])]) items.push({ l: bm.listKey, k: rk }); }
    return [...new Map(items.map((x) => [`${x.l}\t${x.k}`, x])).values()];
  }

  // ---- 確定（1回だけ）。裏で順に書き、進み具合は GET で見る ----
  const _jobs = new Set();
  async function applyRun(run, req, opts) {
    const u = run.by_apply; const result = { done: 0, cells: 0, stale: 0, human: 0, failed: 0, sfWritten: 0, sfErr: 0, total: 0, at: null, notes: [] };
    const save = (state) => P().query(`UPDATE mc_bulk_runs SET result=$2${state ? ", state=$3" : ""} WHERE id=$1`, state ? [run.id, JSON.stringify(result), state] : [run.id, JSON.stringify(result)]).catch(() => {});
    try {
      const rows = (await P().query(`SELECT * FROM mc_bulk_rows WHERE run_id=$1 AND state='plan' ORDER BY id`, [run.id])).rows;
      result.total = rows.length;
      const names = await nameMap(); let owner = null, ownerErr = "";
      try { owner = await sfActor(req); } catch (e) { ownerErr = String(e.message).slice(0, 80); }
      const bm = await balesMain().catch(() => null); const mqlIds = [];
      for (const row of rows) {
        try {
          const lead = (await P().query(`SELECT ${LEAD_COLS}, l.closed FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE c.id=$1`, [row.lead_id])).rows[0];
          if (!lead || lead.closed) { await P().query(`UPDATE mc_bulk_rows SET state='skipped', note=$2 WHERE id=$1`, [row.id, "リードが見つからないか、リストが閉じられました"]); result.stale++; continue; }
          await withOwners([lead], names);
          const before = {}, after = {}, did = [], skipped = []; let cur = { ...lead }; let sfHearing = {}; let hearTouched = false, fillTouched = false;
          // 下見のあとに値が変わっていたら、その項目は飛ばす（古い下見で上書きしない）。この行のほかの項目を書く前の値で、先にまとめて比べる
          const fresh = new Map((row.changes || []).map((c) => [c.k, same(currentOf(lead, c.k).v, c.oldRaw)]));
          for (const c of row.changes || []) {
            if (!fresh.get(c.k)) { skipped.push(`${c.label}：下見のあとに値が変わったので飛ばしました`); result.stale++; continue; }
            if (c.human && !opts.allowHuman) { skipped.push(`${c.label}：人が入れた値なので飛ばしました`); result.human++; continue; }
            if (c.k === "owner") {
              const items = await balesItemsOf(lead, bm); const bo = await balesOwners(items);
              before.owner = { assigned_to: lead.assigned_to || null, bales: items.map((x) => ({ ...x, ...(bo.get(`${x.l}\t${x.k}`) || {}) })) };
              if (c.val.clear) {
                if (items.length) {
                  await P().query(`DELETE FROM mochica_bales_handoff WHERE (list_key, row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b))`, [items.map((x) => x.l), items.map((x) => x.k)]);
                  await P().query(`UPDATE mochica_bales_rows r SET assign_email=NULL, assign_name=$3 FROM unnest($1::text[], $2::text[]) AS u(a, b) WHERE r.list_key=u.a AND r.row_key=u.b`, [items.map((x) => x.l), items.map((x) => x.k), BALES_NONE]);
                }
                await P().query(`UPDATE mc_call_leads SET assigned_to=NULL, locked_by=NULL, locked_at=NULL WHERE id=$1`, [lead.id]);
                after.owner = { assigned_to: null, name: BALES_NONE };
              } else {
                // 上限は下見で数えてあるので、ここでは数え直さない（リスト管理と MOCHICALL の担当がずれないように）
                if (items.length) await mcBalesHandoff(items, c.val.bales || c.val.name, { email: c.val.v, by: u, cap: false });
                await P().query(`UPDATE mc_call_leads SET assigned_to=$2, locked_by=NULL, locked_at=NULL WHERE id=$1`, [lead.id, c.val.v]);
                after.owner = { assigned_to: c.val.v, name: c.val.bales || c.val.name };
              }
              mcOwnerIndexReset(); did.push(c.label);
            } else if (c.k === "source") {
              const f = { ...(cur.fill || {}) }; const orig = f.source && f.source.by === "human" ? f.source.orig ?? "" : (cur.seg && cur.seg.source) || "";
              before.source = { seg: (cur.seg && cur.seg.source) || "", fill: (cur.fill && cur.fill.source) || null };
              const nv = c.val.clear ? orig : c.val.v;
              if (c.val.clear) delete f.source; else f.source = { v: nv, by: "human", who: u, via: "csv", at: new Date().toISOString(), orig };
              await P().query(`UPDATE mc_call_leads SET seg = jsonb_set(COALESCE(seg,'{}'::jsonb), '{source}', to_jsonb($2::text)), fill=$3 WHERE id=$1`, [lead.id, nv, Object.keys(f).length ? f : null]);
              cur.fill = Object.keys(f).length ? f : null; cur.seg = { ...(cur.seg || {}), source: nv };
              after.source = { seg: nv }; mqlIds.push(lead.id); did.push(c.label);
            } else if (c.k === "stage") {
              if (!owner) { skipped.push(`ステージ：SF につながらないので飛ばしました（${ownerErr}）`); result.failed++; continue; }
              if (!isSfLead(lead.sf_lead_id)) { skipped.push("ステージ：SF のリードと結びついていないので変えられません"); result.failed++; continue; }
              const sc = ((await sfQuery(owner, `SELECT Status, IsConverted FROM Lead WHERE Id='${lead.sf_lead_id}'`)).records || [])[0];
              if (!sc || sc.IsConverted) { skipped.push(`ステージ：${sc ? "SF でコンバート済みなので変えられません" : "SF にこのリードが見つかりません"}`); result.failed++; continue; }
              await sfUpdateRecord(owner, "Lead", lead.sf_lead_id, { Status: c.val.v }); if (sfForget) sfForget(lead.sf_lead_id);
              before.stage = { sf: sc.Status || "", seg: (cur.seg && cur.seg.stage) || "", sfx: cur.sfx && !cur.sfx._missing ? cur.sfx.Status || "" : null };
              await P().query(`UPDATE mc_call_leads SET seg = jsonb_set(COALESCE(seg,'{}'::jsonb), '{stage}', to_jsonb($2::text)),
                sfx = CASE WHEN sfx IS NOT NULL AND NOT (sfx ? '_missing') THEN jsonb_set(sfx, '{Status}', to_jsonb($2::text)) ELSE sfx END WHERE id=$1`, [lead.id, c.val.v]);
              await recycle.onStageSet(lead.id, c.val.v, u).catch((e) => console.error("[mcbulkfix] リサイクルの印", e.message));
              after.stage = { v: c.val.v }; result.sfWritten++; did.push(c.label);
            } else {
              if (before.hearing === undefined) { before.hearing = cur.hearing || null; before.fill = cur.fill || null; }
              const a = applyAsk(cur, c.k, c.val, { who: u });
              cur.hearing = a.hearing; cur.fill = a.fill; Object.assign(sfHearing, a.sfHearing);
              hearTouched = true; fillTouched = true; did.push(c.label);
              await P().query(`INSERT INTO mc_fill_log (lead_id, k, v, via, by_user) VALUES ($1,$2,$3,'csv',$4)`, [lead.id, c.k, c.val.clear ? "（消した）" : showVal(c.val.v), u]).catch(() => {});
            }
          }
          if (hearTouched || fillTouched) {
            await P().query(`UPDATE mc_call_leads SET hearing=$2, fill=$3 WHERE id=$1`, [lead.id, cur.hearing, cur.fill]);
            after.hearing = cur.hearing || null; after.fill = cur.fill || null;
            // SF への書き戻し（今の決まりどおり：空は埋める・人が選んだ値は書き換える・氏名は空のときだけ）
            if (Object.keys(sfHearing).length && isSfLead(lead.sf_lead_id)) {
              if (!owner) { skipped.push("SF につながらないので、SF には書いていません"); result.sfErr++; }
              else try { const used = await sfHearingWrite(owner, lead, sfHearing); if (used.length) { after.sf = used; result.sfWritten++; } }
                catch (e) { skipped.push(`SF に書けませんでした（${String(e.message).slice(0, 80)}）`); result.sfErr++; }
            }
          }
          await P().query(`UPDATE mc_bulk_rows SET state=$2, before=$3, after=$4, note=$5 WHERE id=$1`, [row.id, did.length ? "done" : "skipped", JSON.stringify(before), JSON.stringify({ ...after, did }), skipped.join("／") || null]);
          if (did.length) { result.done++; result.cells += did.length; }
        } catch (e) {
          console.error("[mcbulkfix] 1社を直せませんでした", row.lead_id, e.message); result.failed++;
          await P().query(`UPDATE mc_bulk_rows SET state='failed', note=$2 WHERE id=$1`, [row.id, String(e.message).slice(0, 200)]).catch(() => {});
        }
        if ((result.done + result.failed) % 50 === 0) await save();
      }
      // リードソースを直した会社は「かける」に出す条件（MQL）を付け直す（SF にリードがある会社は SF のリード元で決まるので変わらない）
      if (mqlIds.length) computeMql({ leadIds: mqlIds, force: true }).catch((e) => console.error("[mcbulkfix] MQL の付け直し", e.message));
      result.at = new Date().toISOString();
      await save("applied");
      console.log(`[mcbulkfix] 確定 ${run.id}：${result.done}社・${result.cells}か所（飛ばした 古い${result.stale}・人の値${result.human}・失敗${result.failed}・SF ${result.sfWritten}）by ${u}`);
    } catch (e) {
      console.error("[mcbulkfix] 確定が途中で止まりました", run.id, e.message);
      result.notes.push(`途中で止まりました（${String(e.message).slice(0, 120)}）。直せた分は残っています。取り消しはできます`); result.at = new Date().toISOString();
      await save("applied");
    } finally { _jobs.delete(run.id); }
  }
  app.post("/api/mccall/bulkfix/:id/apply", adminOnly(async (req, res) => {
    await ensureBulkFix(); const id = parseInt(req.params.id, 10); const u = me(req);
    const opts = { allowHuman: !!(req.body || {}).allowHuman };
    // 確かめたらすぐ札を取る（二度押し・2人の同時操作で2回書かないため）
    const run = (await P().query(`UPDATE mc_bulk_runs SET state='applying', opts=$2, applied_at=now() WHERE id=$1 AND state='preview' AND created_at > now() - interval '${PREVIEW_LIFE_MIN} minutes' RETURNING *`, [id, JSON.stringify({ ...opts, by: u })])).rows[0];
    if (!run) {
      const r0 = (await P().query(`SELECT state FROM mc_bulk_runs WHERE id=$1`, [id])).rows[0];
      return res.status(409).json({ error: !r0 ? "この下見は見つかりません" : r0.state === "preview" ? `下見から ${PREVIEW_LIFE_MIN} 分たったので確定できません。もう一度 CSV を読ませて下見してください` : "この下見はもう確定しています（確定は1回だけです）" });
    }
    run.by_apply = u; _jobs.add(id);
    applyRun(run, { user: req.user, isAdmin: req.isAdmin, mcCallAdmin: req.mcCallAdmin }, opts);
    res.json({ ok: true, run: id, state: "applying" });
  }));

  // ---- 取り消し（1回だけ）：確定で書いた値がそのまま残っている項目だけ、前の値に戻す ----
  async function undoRun(run, req, u) {
    const result = { ...(run.result || {}), undo: { back: 0, kept: 0, sfBack: 0, failed: 0, at: null } }; const U = result.undo;
    try {
      let owner = null; try { owner = await sfActor(req); } catch {}
      const mqlIds = [];
      const rows = (await P().query(`SELECT * FROM mc_bulk_rows WHERE run_id=$1 AND state='done' ORDER BY id DESC`, [run.id])).rows;
      for (const row of rows) {
        try {
          const lead = (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.id=$1`, [row.lead_id])).rows[0];
          if (!lead) { U.kept++; await P().query(`UPDATE mc_bulk_rows SET state='kept', note=$2 WHERE id=$1`, [row.id, "リードが見つかりません"]); continue; }
          const b = row.before || {}, a = row.after || {}; const notes = []; let any = false;
          if (a.hearing !== undefined || a.fill !== undefined) {
            // 項目ごとに：いまの値が確定で書いた値のままなら戻す（そのあとで聞き直した・入れ直した値は残す）
            const h = { ...(lead.hearing || {}) }, f = { ...(lead.fill || {}) }; const bh = b.hearing || {}, ah = a.hearing || {}, bf = b.fill || {}, af = a.fill || {};
            for (const k of new Set([...Object.keys(bh), ...Object.keys(ah)])) { if (["at", "by"].includes(k) || same(bh[k], ah[k])) continue; if (same(h[k], ah[k])) { if (bh[k] == null) delete h[k]; else h[k] = bh[k]; any = true; } else notes.push("そのあとで直された項目は残しました"); }
            for (const k of new Set([...Object.keys(bf), ...Object.keys(af)])) { if (same(bf[k], af[k])) continue; if (same(f[k], af[k])) { if (bf[k] == null) delete f[k]; else f[k] = bf[k]; any = true; } else notes.push("そのあとで直された項目は残しました"); }
            const hLeft = Object.keys(h).some((x) => !["at", "by"].includes(x) && h[x] != null && h[x] !== "");
            await P().query(`UPDATE mc_call_leads SET hearing=$2, fill=$3 WHERE id=$1`, [lead.id, hLeft ? h : null, Object.keys(f).length ? f : null]);
            if (Array.isArray(a.sf) && a.sf.length && owner && isSfLead(lead.sf_lead_id)) {
              try {
                const cur = ((await sfQuery(owner, `SELECT ${[...new Set(a.sf.map((x) => x.api))].join(", ")}, IsConverted FROM Lead WHERE Id='${lead.sf_lead_id}'`)).records || [])[0];
                const back = {}; if (cur && !cur.IsConverted) for (const x of a.sf) if (cur[x.api] != null && String(cur[x.api]) === x.new) back[x.api] = x.old == null || x.old === "" ? null : x.old;
                if (Object.keys(back).length) { await sfUpdateRecord(owner, "Lead", lead.sf_lead_id, back); if (sfForget) sfForget(lead.sf_lead_id); U.sfBack++; }
              } catch (e) { notes.push(`SF の項目は戻せませんでした（${String(e.message).slice(0, 60)}）`); }
            } else if (Array.isArray(a.sf) && a.sf.length) notes.push("SF につながらないので、SF の項目は戻していません");
          }
          if (a.source) {
            if (((lead.seg || {}).source || "") === a.source.seg) {
              const f = { ...(((await P().query(`SELECT fill FROM mc_call_leads WHERE id=$1`, [lead.id])).rows[0] || {}).fill || {}) };
              if (b.source.fill) f.source = b.source.fill; else delete f.source;
              await P().query(`UPDATE mc_call_leads SET seg = jsonb_set(COALESCE(seg,'{}'::jsonb), '{source}', to_jsonb($2::text)), fill=$3 WHERE id=$1`, [lead.id, b.source.seg || "", Object.keys(f).length ? f : null]);
              mqlIds.push(lead.id); any = true;
            } else notes.push("リードソースはそのあとで直されたので残しました");
          }
          if (a.stage) {
            const sc = owner && isSfLead(lead.sf_lead_id) ? ((await sfQuery(owner, `SELECT Status, IsConverted FROM Lead WHERE Id='${lead.sf_lead_id}'`)).records || [])[0] : null;
            if (sc && !sc.IsConverted && sc.Status === a.stage.v && b.stage.sf) {
              await sfUpdateRecord(owner, "Lead", lead.sf_lead_id, { Status: b.stage.sf }); if (sfForget) sfForget(lead.sf_lead_id);
              await P().query(`UPDATE mc_call_leads SET seg = jsonb_set(COALESCE(seg,'{}'::jsonb), '{stage}', to_jsonb($2::text)),
                sfx = CASE WHEN sfx IS NOT NULL AND NOT (sfx ? '_missing') THEN jsonb_set(sfx, '{Status}', to_jsonb($3::text)) ELSE sfx END WHERE id=$1`, [lead.id, b.stage.seg || "", b.stage.sf]);
              await recycle.onStageSet(lead.id, b.stage.sf, u).catch(() => {});
              U.sfBack++; any = true;
            } else notes.push(owner ? "ステージは SF でそのあと変わっていたので残しました" : "SF につながらないので、ステージは戻していません");
          }
          if (a.owner) {
            if ((lead.assigned_to || null) === (a.owner.assigned_to || null)) {
              for (const x of (b.owner.bales || [])) {
                const r = await P().query(`UPDATE mochica_bales_rows SET assign_name=$3, assign_email=$4 WHERE list_key=$1 AND row_key=$2 AND COALESCE(assign_name,'') = $5`, [x.l, x.k, x.n || null, x.e || null, a.owner.name || ""]);
                if (!r.rowCount) continue;
                if (x.hm) await P().query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email, added_by) VALUES ($1,$2,$3,$4,$5)
                  ON CONFLICT (list_key, row_key) DO UPDATE SET member=EXCLUDED.member, email=EXCLUDED.email, added_by=EXCLUDED.added_by, added_at=now()`, [x.l, x.k, x.hm, x.he || null, u]);
                else await P().query(`DELETE FROM mochica_bales_handoff WHERE list_key=$1 AND row_key=$2 AND member=$3`, [x.l, x.k, a.owner.name || ""]);
              }
              await P().query(`UPDATE mc_call_leads SET assigned_to=$2 WHERE id=$1`, [lead.id, b.owner.assigned_to || null]);
              mcOwnerIndexReset(); any = true;
            } else notes.push("担当はそのあとで変わっていたので残しました");
          }
          if (any) U.back++; else U.kept++;
          await P().query(`UPDATE mc_bulk_rows SET state=$2, note=$3 WHERE id=$1`, [row.id, any ? "undone" : "kept", [...new Set(notes)].join("／") || null]);
        } catch (e) {
          console.error("[mcbulkfix] 1社を戻せませんでした", row.lead_id, e.message); U.failed++;
          await P().query(`UPDATE mc_bulk_rows SET note=$2 WHERE id=$1`, [row.id, `戻せませんでした（${String(e.message).slice(0, 160)}）`]).catch(() => {});
        }
      }
      if (mqlIds.length) computeMql({ leadIds: mqlIds, force: true }).catch(() => {});
    } catch (e) { console.error("[mcbulkfix] 取り消しが途中で止まりました", run.id, e.message); U.note = `途中で止まりました（${String(e.message).slice(0, 120)}）`; }
    U.at = new Date().toISOString();
    await P().query(`UPDATE mc_bulk_runs SET state='undone', result=$2, undone_at=now(), undone_by=$3 WHERE id=$1`, [run.id, JSON.stringify(result), u]).catch(() => {});
    console.log(`[mcbulkfix] 取り消し ${run.id}：戻した ${U.back}社・残した ${U.kept}社・失敗 ${U.failed} by ${u}`);
    _jobs.delete(run.id);
  }
  app.post("/api/mccall/bulkfix/:id/undo", adminOnly(async (req, res) => {
    await ensureBulkFix(); const id = parseInt(req.params.id, 10); const u = me(req);
    const run = (await P().query(`UPDATE mc_bulk_runs SET state='undoing' WHERE id=$1 AND state='applied' RETURNING *`, [id])).rows[0];
    if (!run) {
      const r0 = (await P().query(`SELECT state FROM mc_bulk_runs WHERE id=$1`, [id])).rows[0];
      return res.status(409).json({ error: !r0 ? "この回は見つかりません" : r0.state === "undone" || r0.state === "undoing" ? "この回はもう取り消してあります（取り消しは1回だけです）" : r0.state === "applying" ? "いま確定している途中です。終わってから取り消してください" : "まだ確定していない下見です" });
    }
    _jobs.add(id);
    undoRun(run, { user: req.user, isAdmin: req.isAdmin, mcCallAdmin: req.mcCallAdmin }, u);
    res.json({ ok: true, run: id, state: "undoing" });
  }));

  // ---- 様子を見る ----
  const runView = (r, names) => ({ id: r.id, by: names.get(String(r.by_user || "").toLowerCase()) || r.by_user || "", file: r.file_name || "",
    // サーバーが入れ替わって止まった回は「確定済み」として扱う（直せた分は残っている。取り消しはできる）
    state: (r.state === "applying" || r.state === "undoing") && !_jobs.has(r.id) ? (r.state === "applying" ? "applied" : "undone") : r.state,
    at: r.created_at, appliedAt: r.applied_at, undoneAt: r.undone_at, summary: r.summary || {}, result: r.result || null, opts: r.opts || null });
  app.get("/api/mccall/bulkfix", adminOnly(async (req, res) => {
    await ensureBulkFix(); const names = await nameMap();
    // 止まったままの札を外す（サーバーの入れ替えで途中になった回。もう一度取り消せるように「確定済み」にする）
    await P().query(`UPDATE mc_bulk_runs SET state = CASE state WHEN 'applying' THEN 'applied' ELSE 'undone' END WHERE state IN ('applying','undoing') AND NOT (id = ANY($1::int[])) AND COALESCE(applied_at, created_at) < now() - interval '10 minutes'`, [[..._jobs]]).catch(() => {});
    const rows = (await P().query(`SELECT * FROM mc_bulk_runs WHERE state <> 'preview' ORDER BY id DESC LIMIT 20`)).rows;
    res.json({ ok: true, fields: FIELDS.map((f) => ({ k: f.k, label: f.label, opts: f.kind === "ask" ? ASK[f.k].opts || null : null, none: f.kind === "ask" ? ASK[f.k].none || null : null })), clear: CLEAR, max: MAX_ROWS, runs: rows.map((r) => runView(r, names)) });
  }));
  app.get("/api/mccall/bulkfix/:id", adminOnly(async (req, res) => {
    await ensureBulkFix(); const id = parseInt(req.params.id, 10);
    const r = (await P().query(`SELECT * FROM mc_bulk_runs WHERE id=$1`, [id])).rows[0];
    if (!r) return res.status(404).json({ error: "この回は見つかりません" });
    const cnt = (await P().query(`SELECT state, count(*) AS n FROM mc_bulk_rows WHERE run_id=$1 GROUP BY state`, [id])).rows;
    const notes = (await P().query(`SELECT line, company, state, note FROM mc_bulk_rows WHERE run_id=$1 AND note IS NOT NULL ORDER BY id LIMIT 200`, [id])).rows;
    res.json({ ok: true, run: runView(r, await nameMap()), rows: Object.fromEntries(cnt.map((x) => [x.state, +x.n])), notes });
  }));
}
