// リスト管理のデータの作り直し（2026-12-13 福井さん）：段階0「未決事項をデータで決める」の計算
//   管理者だけが読む。何も書かない（結果の控えを mc_rebuild_check に1行置くだけ）。AI・外のサービスは呼ばない。
//
// なぜ作ったか：
//   「会社に番号を付ける」（段階2）の前に、今の「統合」（会社名の鍵か電話のどちらかが同じなら同じ会社）と、
//   新しい決まり（どれか1つでも合えば同じ会社＋3社以上で共有の鍵は使わない＋1回でつながる社数に上限）で、
//   会社の数がどう変わるかを、本番のデータで確かめる。変えてよいかは、この数字を見てオーナーが決める。
//   あわせて「持ち越し（hold）と渡し（handoff）が別の人を指している会社」の数を出す（0なら「1社1人」で確定できる）。
//
// 新しい決まり：
//   鍵は4種類：c＝会社名の鍵／t＝電話の下10けた／d＝会社 URL のドメイン／l＝SF のリード ID。
//   ・t・d・l の鍵が3社以上（会社名の鍵が3種類以上）で共有されていたら、その鍵は使わない
//     （コールセンターの番号・グループ共通のドメインで、別々の会社が鎖のようにつながるのを防ぐため）。
//   ・t・d・l でつなぐときは、つないだあとの社数（会社名の鍵の種類）が上限を超えるなら、つながない。
//   ・会社名の鍵が同じなら、いつでも同じ会社（上限の対象外）。
//
// 重い計算（全行を読む）は夜の窓（21:00〜翌7:00）だけ始める。窓の外では前回の結果を返す（mochicall_sf_launch_trial と同じ作り）。
import { dbPool, mcBalesMainKey } from "./db.js";
import { inNight, nightKey, nightRefuse, onNightTick, regNightJob } from "./mcnight.js";
import { companyKeyOf } from "./mcmodel_company.js";
import { phoneTail10 } from "./mcmodel_phone.js";

const P = () => dbPool();
export const DEFAULTS = { shareMax: 3, cap: 5 };
const KIND_LABEL = { c: "会社名", t: "電話", d: "会社URLのドメイン", l: "SFのリードID" };

/** 会社 URL からドメインだけを取り出す（www や http:// を落とす。読めなければ空） */
export function urlHost(v) {
  let s = String(v ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\d*\./, "");
  const h = s.split(/[/?#\s]/)[0].replace(/:\d+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : "";
}

/**
 * 行を会社にまとめる。rows＝[{ ck（会社名の鍵）, tel（下10けた）, dom（ドメイン）, lid（SF リード ID） }]。残す行を先に並べておく（先の行が代表になる）。
 * rule="old"：会社名の鍵か電話が同じなら同じ会社（今の統合と同じ。除外も上限も無い）。
 * rule="new"：上の新しい決まり。base に old の find を渡すと、old では別だったものが新しくつながった組を events に集める。
 */
export function groupCompanies(rows, { rule = "new", shareMax = DEFAULTS.shareMax, cap = DEFAULTS.cap, base = null } = {}) {
  const n = rows.length, par = new Int32Array(n);
  for (let i = 0; i < n; i++) par[i] = i;
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const isNew = rule === "new";
  // 会社名が読めない行は、その行1つで1社として数える（電話だけで共有された鍵を、除外・上限で慎重に扱うため）
  const tok = rows.map((r, i) => (r.ck && r.ck.length >= 2 ? r.ck : `#${i}`));
  const keysOf = (r) => {
    const ks = [];
    if (r.ck && r.ck.length >= 2) ks.push(["c", r.ck]);
    if (r.tel) ks.push(["t", r.tel]);
    if (isNew && r.dom) ks.push(["d", r.dom]);
    if (isNew && r.lid) ks.push(["l", r.lid]);
    return ks;
  };
  const allKeys = rows.map(keysOf);

  // 除外する鍵：c 以外で、3社以上が共有しているもの
  const excluded = new Set(), exInfo = [];
  if (isNew) {
    const share = new Map();
    allKeys.forEach((ks, i) => { for (const [k, v] of ks) { if (k === "c") continue; const id = k + v; let s = share.get(id); if (!s) share.set(id, s = { k, v, toks: new Set(), first: [] }); s.toks.add(tok[i]); if (s.first.length < 3 && !s.first.includes(i)) s.first.push(i); } });
    for (const [id, s] of share) if (s.toks.size >= shareMax) { excluded.add(id); exInfo.push({ kind: s.k, v: s.v, companies: s.toks.size, first: s.first }); }
  }

  const sets = rows.map((_, i) => new Set([tok[i]]));
  const join = (a, b) => { if (a > b) [a, b] = [b, a]; const A = sets[a], B = sets[b]; const big = A.size >= B.size ? A : B, small = big === A ? B : A; for (const t of small) big.add(t); sets[a] = big; sets[b] = null; par[b] = a; };
  const mergedSize = (a, b) => { const A = sets[a], B = sets[b]; const [big, small] = A.size >= B.size ? [A, B] : [B, A]; let n2 = big.size; for (const t of small) if (!big.has(t)) n2++; return n2; };

  const seen = new Map(), events = new Map(), capEx = []; let capped = 0;
  for (let i = 0; i < n; i++) {
    for (const [k, v] of allKeys[i]) {
      const id = k + v;
      if (!seen.has(id)) { seen.set(id, i); continue; }
      if (excluded.has(id)) continue;
      const j = seen.get(id), a = find(j), b = find(i);
      if (a === b) continue;
      if (isNew && k !== "c" && mergedSize(a, b) > cap) { capped++; if (capEx.length < 5) capEx.push({ a: j, b: i, kind: k }); continue; }
      if (base && k !== "c") {
        const x = base(j), y = base(i);
        if (x !== y) { const ek = x < y ? `${x}-${y}` : `${y}-${x}`; let e = events.get(ek); if (!e) events.set(ek, e = { a: Math.min(x, y), b: Math.max(x, y), kinds: new Set(), hint: "" }); e.kinds.add(k); if (k === "d" && !e.hint) e.hint = v; }
      }
      join(a, b);
    }
  }
  const root = Array.from({ length: n }, (_, i) => find(i));
  let groups = 0; for (let i = 0; i < n; i++) if (root[i] === i) groups++;
  return { n, groups, root, find, excluded: exInfo, capped, capExamples: capEx, events };
}

/** 新旧のまとめ方を比べる：件数・新しくつながった組の上位・分かれた古い会社・除外した鍵・上限で止めた数 */
export function compareRules(rows, opt = {}) {
  const shareMax = opt.shareMax ?? DEFAULTS.shareMax, cap = opt.cap ?? DEFAULTS.cap, top = opt.top ?? 20;
  const old = groupCompanies(rows, { rule: "old" });
  const nu = groupCompanies(rows, { rule: "new", shareMax, cap, base: old.find });
  const oldSize = new Map(); for (let i = 0; i < old.n; i++) oldSize.set(old.root[i], (oldSize.get(old.root[i]) || 0) + 1);
  const name = (i) => String((rows[i] && rows[i].co) || "").slice(0, 60);
  // 新しくつながった組：つないだ行の数が多い順
  const pairs = [...nu.events.values()].map((e) => ({ a: e.a, b: e.b, kinds: [...e.kinds], hint: e.hint, rows: (oldSize.get(e.a) || 0) + (oldSize.get(e.b) || 0) }))
    .sort((x, y) => y.rows - x.rows).slice(0, top)
    .map((e) => ({ companyA: name(e.a), companyB: name(e.b), via: e.kinds.map((k) => KIND_LABEL[k]), domain: e.hint || undefined, rows: e.rows }));
  // 古いまとめでは1社だったのに、新しい決まりでは分かれたもの（除外した鍵・上限でつながらなくなった）
  const split = new Map();
  for (let i = 0; i < old.n; i++) { const o = old.root[i]; let s = split.get(o); if (!s) split.set(o, s = new Set()); s.add(nu.root[i]); }
  let splitGroups = 0, splitExtra = 0; for (const s of split.values()) if (s.size > 1) { splitGroups++; splitExtra += s.size - 1; }
  const byKind = { t: 0, d: 0, l: 0 }; for (const e of nu.excluded) byKind[e.kind]++;
  const exTop = nu.excluded.sort((x, y) => y.companies - x.companies).slice(0, 10).map((e) => ({ kind: KIND_LABEL[e.kind], companies: e.companies, domain: e.kind === "d" ? e.v : undefined, examples: e.first.map(name) }));
  return {
    rows: rows.length, params: { shareMax, cap, keys: Object.values(KIND_LABEL) },
    old: { companies: old.groups }, new: { companies: nu.groups }, diff: nu.groups - old.groups,
    newlyJoinedPairs: nu.events.size, top: pairs,
    split: { oldCompanies: splitGroups, extraCompanies: splitExtra },
    excludedKeys: { total: nu.excluded.length, byKind: { 電話: byKind.t, 会社URLのドメイン: byKind.d, SFのリードID: byKind.l }, top: exTop },
    capped: { count: nu.capped, examples: nu.capExamples.map((e) => ({ companyA: name(e.a), companyB: name(e.b), via: KIND_LABEL[e.kind] })) },
    _old: old, _new: nu,
  };
}

/** 持ち越し（hold）と渡し（handoff）が別の人を指している会社を数える。groupRoot[i]＝i 行目の会社の代表。各記録は { i, member } */
export function memberConflicts(groupRoot, holds, handoffs, nameOf = () => "") {
  const by = new Map();
  const norm = (m) => String(m ?? "").normalize("NFKC").trim();
  const put = (arr, f) => { for (const x of arr) { const m = norm(x.member); if (!m || x.i == null) continue; const g = groupRoot[x.i]; let e = by.get(g); if (!e) by.set(g, e = { hold: new Set(), hand: new Set(), i: x.i }); e[f].add(m); } };
  put(holds, "hold"); put(handoffs, "hand");
  let withHold = 0, withHand = 0, conflict = 0, holdMulti = 0, handMulti = 0, anyMulti = 0; const samples = [];
  for (const [, e] of by) {
    if (e.hold.size) withHold++; if (e.hand.size) withHand++;
    if (e.hold.size > 1) holdMulti++; if (e.hand.size > 1) handMulti++;
    if (new Set([...e.hold, ...e.hand]).size > 1) anyMulti++;
    if (e.hold.size && e.hand.size && ([...e.hold].some((m) => !e.hand.has(m)) || [...e.hand].some((m) => !e.hold.has(m)))) { conflict++; if (samples.length < 10) samples.push({ company: nameOf(e.i), hold: [...e.hold], handoff: [...e.hand] }); }
  }
  return { companiesWithHold: withHold, companiesWithHandoff: withHand, holdVsHandoffDiffer: conflict, holdManyPeople: holdMulti, handoffManyPeople: handMulti, anyManyPeople: anyMulti, samples };
}

// ---- DB から読む ----
const TBL = "mc_rebuild_check";
async function ensureTable() {
  await P().query(`CREATE TABLE IF NOT EXISTS ${TBL} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
}
async function loadRows() {
  const main = await mcBalesMainKey().catch(() => "");
  // 元の表で読む：細い写し（mochica_bales_facts）は項目を絞っていて、会社URL・SF のリード ID を持たないため。夜の窓だけの重い読みなので、元の表でよい
  const T = "mochica_bales_rows";
  // 並べ方は統合の控え（mcBalesUniEnsure）と同じ：主のリスト → ほかの Bales → CSV・SF。同じ種類の中は新しい取り込みを先に
  const rs = (await P().query(`SELECT r.list_key, r.row_key, COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co,
      COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel,
      COALESCE(r.data->>'companyUrl', r.data->>'company_url', '') AS url,
      left(COALESCE(NULLIF(r.sf->'lead'->>'id',''), r.data->>'システム管理情報：Salesforce：リードID', ''), 15) AS lid
    FROM ${T} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE l.status IS DISTINCT FROM 'running'
    ORDER BY (l.list_key = $1) DESC, (COALESCE(l.src,'') NOT IN ('csv','sf')) DESC, l.run_at DESC NULLS LAST, (r.dup_of IS NULL) DESC, r.seq`, [main])).rows;
  return rs.map((r) => ({ lk: r.list_key, rk: r.row_key, co: r.co, ck: companyKeyOf(r.co), tel: phoneTail10(r.tel), dom: urlHost(r.url), lid: /^00Q/.test(r.lid) ? r.lid : "" }));
}
async function loadMembers(idx) {
  const out = { holds: [], handoffs: [], lost: 0 };
  for (const [tbl, f] of [["mochica_bales_hold", "holds"], ["mochica_bales_handoff", "handoffs"]]) {
    let rs = []; try { rs = (await P().query(`SELECT list_key, row_key, member FROM ${tbl}`)).rows; } catch { continue; }
    for (const r of rs) { const i = idx.get(`${r.list_key}\u0000${r.row_key}`); if (i == null) out.lost++; else out[f].push({ i, member: r.member }); }
  }
  return out;
}

export async function computeRebuildCheck(opt = {}) {
  const t0 = Date.now();
  const rows = await loadRows();
  const cmp = compareRules(rows, opt);
  const idx = new Map(rows.map((r, i) => [`${r.lk}\u0000${r.rk}`, i]));
  const mem = await loadMembers(idx);
  const nameOf = (i) => String((rows[i] && rows[i].co) || "").slice(0, 60);
  const hh = { new: memberConflicts(cmp._new.root, mem.holds, mem.handoffs, nameOf), old: memberConflicts(cmp._old.root, mem.holds, mem.handoffs, nameOf), unmatchedRecords: mem.lost };
  const { _old, _new, ...res } = cmp;
  hh.oneCompanyOnePerson = hh.new.holdVsHandoffDiffer === 0 && hh.new.holdManyPeople === 0 && hh.new.handoffManyPeople === 0;
  return { ...res, holdHandoff: hh, at: new Date().toISOString(), ms: Date.now() - t0 };
}

// ---- 裏で作る（夜の窓だけ）----
let _job = null, _last = null, _err = "", _autoKey = "";
export function jobState() { return { running: !!_job, startedAt: _job ? _job.startedAt : null, elapsedSec: _job ? Math.round((Date.now() - _job.t0) / 1000) : 0, error: _err }; }
async function readSaved() {
  try { await ensureTable(); const r = (await P().query(`SELECT result, made_at FROM ${TBL} WHERE id = 1`)).rows[0]; return r ? { result: r.result, at: r.made_at } : null; } catch { return null; }
}
export function startJob(opt = {}) {
  if (_job) return false;
  _job = { t0: Date.now(), startedAt: new Date().toISOString() }; _err = "";
  (async () => {
    try {
      const r = await computeRebuildCheck(opt);
      _last = r;
      if (opt.shareMax != null || opt.cap != null) return;   // 設定を変えた試しの結果は、毎晩の正式な控え（id=1）を上書きしない（再起動すると消える）
      await ensureTable();
      await P().query(`INSERT INTO ${TBL} (id, result, made_at) VALUES (1, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`, [JSON.stringify(r)]);
    } catch (e) { _err = String(e && e.message || e).slice(0, 200); console.warn("[mcrebuild] 作り直しの調べを作れませんでした:", _err); }
    finally { _job = null; }
  })();
  return true;
}

/** 読む（API・道具から）。fresh なら、夜の窓の中（か force）なら裏で作り直し、窓の外なら前回の結果を返す */
export async function rebuildCheck(args = {}, req = null) {
  const opt = {}; if (args.shareMax != null) opt.shareMax = Math.max(2, parseInt(args.shareMax, 10) || DEFAULTS.shareMax); if (args.cap != null) opt.cap = Math.max(2, parseInt(args.cap, 10) || DEFAULTS.cap);
  let note = "";
  const wantNew = args.fresh === true || args.fresh === "1" || args.fresh === 1;
  const saved = _last ? { result: _last, at: _last.at } : await readSaved();
  const need = !saved || wantNew || (opt.shareMax != null || opt.cap != null);
  if (need && !_job) {
    const why = nightRefuse(req, "会社のまとめ方の調べ");
    if (!why) { startJob(opt); note = "調べを裏で作っています。数分おいて、もう一度呼ぶと新しい結果が出ます"; }
    else note = saved ? `夜の窓の外なので、前回の結果を返します（新しく作るのは夜の窓の中。今すぐなら force=true）` : `まだ結果がありません。夜の窓（21:00〜翌7:00）に自動で作ります。今すぐ作るなら force=true を付けて呼んでください`;
  } else if (_job) note = "調べを作っている途中です。前回の結果があればそれを返します";
  const ageMin = saved ? Math.round((Date.now() - new Date(saved.at).getTime()) / 60e3) : null;
  return { ok: true, ready: !!saved, job: jobState(), resultAgeMin: ageMin, note, result: saved ? saved.result : null };
}

/** 管理者の API（GET /api/mccall/rebuild-check）。道具 mochicall_rebuild_check はこの API を呼ぶ */
export function registerMcRebuild(app, { adminOnly }) {
  app.get("/api/mccall/rebuild-check", adminOnly(async (req, res) => {
    const q = req.query || {};
    // force は夜の窓の外でも始める（nightRefuse が見る）。窓の外で force が無ければ前回の結果だけ
    res.json(await rebuildCheck({ fresh: q.fresh, shareMax: q.shareMax, cap: q.cap }, req));
  }));
  // 夜の窓の中で、前回から20時間以上たっていたら、その夜に1回だけ自動で作る（段階2を決める数字を毎晩新しくしておく）
  regNightJob("rebuild-check", "会社のまとめ方の調べ", () => ({ running: !!_job, note: _job ? "作っています" : _last ? `前回 ${_last.at}` : "まだありません" }));
  onNightTick(async () => {
    const k = nightKey(); if (_autoKey === k || _job || !inNight()) return;
    _autoKey = k;
    const s = await readSaved();
    if (!s || Date.now() - new Date(s.at).getTime() > 20 * 3600e3) startJob({});
  });
}
