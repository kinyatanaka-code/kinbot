// リスト管理の「リスト分析」タブ（2026-12-09 福井さん：リスト管理へのフィードバック）
//
// なぜ作ったか：
//   「担当接続に差が出すぎている。その中身が知りたい」「各メンバーはこういうところにかけた、その結果○○だった」
//   「接続・アポの原因としてリスト要因をダッシュボードでまとめる」「従業員数・業界・採用 ATS 利用・採用目標人数」
//   「コール→接続・接続→アポ・お断り理由の分布」「名前がわかっている・わかっていない」「リストの種類の分配を均一に」。
//   メンバーの差が、人の腕なのか、かけたリストの中身なのかを分けて見られるようにする。
//
// 何を数えるか（2026-12-09 福井さん「直近3か月のデータで、MOCHICALL だけでいい」）：
//   MOCHICALL の架電の記録（mc_call_logs・取り消しを除く・biz=MOCHICA）の直近90日。
//   コール＝記録の数、接続＝担当者と話せた（reach='person'）、アポ＝outcome='apo'、お断り＝outcome='reject'（理由は reason）。
//   レポートの画面（/api/mccall/report/calls）と同じ決まりにして、画面ごとに数が食い違わないようにする。
//   会社の属性は、切り口タブと同じ式（mccuts.js の cutDefs）。従業員数だけは切り口に無いので、調べの元（mcsize.js の EMP_SRC）を帯（empBand）にする。
//   ハードデータ（会社の事実）だけを使う：温度・前回の結果・時期のような「かけた結果で変わる値」は混ぜない。
//
// 重さ（2026-12-01 福井さん「実運用でのバックグラウンド処理が重すぎる」）：
//   属性の式（特に採用人数）は重いので、画面を開くたびには数えない。裏で1回だけ数えて30分覚え、呼んだ人にはすぐ返す。
//   同時に何人が開いても数えるのは1回。集計は切り口と同じ「サーバー全体で3本まで」の順番待ちに入る。読むだけで何も書き換えない。
import { dbPool } from "./db.js";
import { cutDefsAll, cutsSlot } from "./mccuts.js";
import { EMP_SRC } from "./mcsize.js";
import { empBand, EMP_BANDS } from "./mcmodel_band.js";

const P = () => dbPool();
export const LISTANA_DAYS = 90;
const KEEP_MS = 30 * 60 * 1000;
// 見る属性（順に画面へ並べる）。k は切り口の k（emp だけはここで作る）
export const LISTANA_DIMS = [
  { k: "list", label: "リストの種類" },
  { k: "source", label: "リードソース" },
  { k: "person", label: "担当者名" },
  { k: "emp", label: "従業員数" },
  { k: "gyokai", label: "業界" },
  { k: "competitor", label: "採用 ATS の利用" },
  { k: "hires", label: "採用目標人数" },
];
const TOP = 10;   // 値が多い属性（リスト・業界など）は上位だけ出し、残りは「そのほか」にまとめる
const UNKNOWN = "不明";

// ───── 純関数（DB を使わない。dev/mclistana_test.mjs で直接試す） ─────
const z = () => ({ calls: 0, conn: 0, apo: 0, rej: 0, leads: 0 });
const add = (a, r) => { a.calls += r.calls; a.conn += r.conn; a.apo += r.apo; a.rej += r.rej; a.leads += 1; };
//   rows：会社×人ごとの数 { lead, who, calls, conn, apo, rej }。attrs：会社 → { 属性: 値 }。days：人 → かけた日数。reasons：{ who, k, n }
//   3か月分は数万組になるので、4000組ごとに手放して、ほかの人の頼みを止めない
export async function summarize({ rows, attrs, days = new Map(), reasons = [], names = new Map(), orders = {} }) {
  const tot = z(), per = new Map(), dim = new Map(LISTANA_DIMS.map((d) => [d.k, new Map()]));
  const pOf = (w) => { let p = per.get(w); if (!p) per.set(w, (p = { who: w, ...z(), mix: {} })); return p; };
  let i = 0;
  for (const r of rows) {
    if (++i % 4000 === 0) await new Promise((ok) => setImmediate(ok));
    add(tot, r); const p = pOf(r.who); add(p, r);
    const a = attrs.get(r.lead) || {};
    for (const d of LISTANA_DIMS) {
      const v = a[d.k] == null || a[d.k] === "" ? UNKNOWN : String(a[d.k]);
      const m = dim.get(d.k); let it = m.get(v); if (!it) m.set(v, (it = { v, ...z(), by: new Map() })); add(it, r);
      let b = it.by.get(r.who); if (!b) it.by.set(r.who, (b = { who: r.who, ...z() })); add(b, r);
      const mx = (p.mix[d.k] ||= {}); mx[v] = (mx[v] || 0) + r.calls;
    }
  }
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const members = [...per.values()].map((p) => ({ ...p, name: nameOf(p.who), days: days.get(p.who) || 0,
    perDay: days.get(p.who) ? Math.round(p.calls / days.get(p.who) * 10) / 10 : 0 })).sort((a, b) => b.calls - a.calls);
  const dims = LISTANA_DIMS.map((d) => {
    const ord = orders[d.k] || [];
    let items = [...dim.get(d.k).values()].map((it) => ({ ...it, by: [...it.by.values()] }));
    items.sort((a, b) => { const ia = ord.indexOf(a.v), ib = ord.indexOf(b.v);
      if (a.v === UNKNOWN || b.v === UNKNOWN) return a.v === UNKNOWN ? 1 : -1;
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return b.calls - a.calls; });
    if (items.length > TOP + 1) {
      const keep = items.slice(0, TOP), rest = items.slice(TOP), o = { v: `そのほか ${rest.length}種類`, rest: true, ...z(), by: [] };
      const bm = new Map();
      for (const it of rest) { for (const k of ["calls", "conn", "apo", "rej", "leads"]) o[k] += it[k];
        for (const b of it.by) { let x = bm.get(b.who); if (!x) bm.set(b.who, (x = { who: b.who, ...z() })); for (const k of ["calls", "conn", "apo", "rej", "leads"]) x[k] += b[k]; } }
      o.by = [...bm.values()]; items = [...keep, o];
    }
    return { k: d.k, label: d.label, items };
  });
  // お断り理由：全体と人ごと
  const rAll = new Map(), rBy = {};
  for (const x of reasons) { const k = x.k || "（理由なし）"; rAll.set(k, (rAll.get(k) || 0) + x.n); (rBy[x.who] ||= []).push({ k, n: x.n }); }
  for (const w of Object.keys(rBy)) rBy[w].sort((a, b) => b.n - a.n);
  // 担当接続率の差（かけた本数が少ない人は率がぶれるので、30本以上の人だけで見る）
  const rated = members.filter((m) => m.calls >= 30).map((m) => m.conn / m.calls);
  const gap = rated.length ? { min: Math.min(...rated), max: Math.max(...rated), avg: tot.calls ? tot.conn / tot.calls : 0, n: rated.length } : null;
  return { tot, members, dims, reasons: [...rAll].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n), reasonsBy: rBy, gap };
}

// ───── DB から読む ─────
async function compute(days = LISTANA_DAYS, nameMap = async () => new Map()) {
  const since = new Date(Date.now() - days * 864e5);
  const defs = new Map(cutDefsAll().map((c) => [c.k, c]));
  const cols = LISTANA_DIMS.filter((d) => d.k !== "emp" && defs.get(d.k) && !defs.get(d.k).multi).map((d) => `(${defs.get(d.k).sql}) AS "${d.k}"`);
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.lead_id IS NOT NULL`;
  await cutsSlot.wait();
  const cx = await P().connect();
  let rows, at, dz, rz;
  try {
    await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '600s'");
    rows = (await cx.query(`SELECT g.lead_id AS lead, lower(g.caller) AS who, count(*)::int AS calls,
        count(*) FILTER (WHERE g.reach = 'person')::int AS conn, count(*) FILTER (WHERE g.outcome = 'apo')::int AS apo,
        count(*) FILTER (WHERE g.outcome = 'reject')::int AS rej
      FROM mc_call_logs g WHERE ${W} GROUP BY 1, 2`, [since])).rows;
    dz = (await cx.query(`SELECT lower(g.caller) AS who, count(DISTINCT (g.created_at AT TIME ZONE 'Asia/Tokyo')::date)::int AS d FROM mc_call_logs g WHERE ${W} GROUP BY 1`, [since])).rows;
    rz = (await cx.query(`SELECT lower(g.caller) AS who, NULLIF(g.reason, '') AS k, count(*)::int AS n FROM mc_call_logs g WHERE ${W} AND g.outcome = 'reject' GROUP BY 1, 2`, [since])).rows;
    const ids = [...new Set(rows.map((r) => r.lead))];
    at = ids.length ? (await cx.query(`SELECT c.id, (${EMP_SRC}) AS emp_t${cols.length ? ", " + cols.join(", ") : ""} FROM mc_call_leads c WHERE c.id = ANY($1::int[])`, [ids])).rows : [];
    await cx.query("COMMIT");
  } catch (e) { await cx.query("ROLLBACK").catch(() => {}); throw e; } finally { cx.release(); cutsSlot.done(); }
  const attrs = new Map(at.map((r) => [r.id, { ...r, emp: r.emp_t ? empBand(r.emp_t) || UNKNOWN : UNKNOWN }]));
  const orders = { emp: EMP_BANDS }; for (const d of LISTANA_DIMS) { const c = defs.get(d.k); if (c && c.order) orders[d.k] = c.order; }
  const names = await nameMap().catch(() => new Map());
  return { days, since: since.toISOString(), ...(await summarize({ rows, attrs, days: new Map(dz.map((r) => [r.who, r.d])), reasons: rz, names, orders })) };
}

const _memo = { at: 0, v: null, err: "", run: null };
function kick(nameMap) {
  if (_memo.run) return _memo.run;
  const t0 = Date.now();
  _memo.run = compute(LISTANA_DAYS, nameMap)
    .then((v) => { _memo.v = v; _memo.at = Date.now(); _memo.err = ""; console.log(`[mclistana] リスト分析を数えました ${Date.now() - t0}ms（記録の組 ${v.tot.leads}件）`); })
    .catch((e) => { _memo.err = e.message; console.error("[mclistana] リスト分析を数えられませんでした", e.message); })
    .finally(() => { _memo.run = null; });
  return _memo.run;
}
export const listanaReset = () => { _memo.at = 0; _memo.v = null; _memo.err = ""; };

export function registerMcListAna(app, { adminOnly, nameMap }) {
  // 管理者だけ（ほかの人の数字が並ぶため。レポートの「全員」と同じ扱い）
  app.get("/api/mccall/listana", adminOnly(async (req, res) => {
    const fresh = req.query.fresh === "1";
    const old = !_memo.v || Date.now() - _memo.at > KEEP_MS;
    if (fresh || old) { const p = kick(nameMap); if (req.query.wait === "1") await p; }
    if (!_memo.v) return res.json({ ok: true, state: _memo.err && !_memo.run ? "error" : "counting", error: _memo.err || "" });
    res.json({ ok: true, state: _memo.run ? "refreshing" : "ready", at: new Date(_memo.at).toISOString(), ..._memo.v });
  }));
}
