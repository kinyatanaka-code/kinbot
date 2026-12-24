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
//   時期一致率（2026-12-14 福井さん「アポ率などの数字のほかに時期一致度を定量的な数字で」・定義は福井さんの選択）：
//     かけた月から見て、検討時期が当月か翌月だったコールの割合。検討時期は切り口・かけるリストと同じ（架電で聞いた④・㉖→ SF の検討開始時期）。
//     属性の行には混ぜず、別の数（tk＝時期が分かるコール・tm＝一致したコール・tma＝一致したコールのアポ）として足す。
//     検討時期は会社の今の値なので、その架電で初めて聞けた時期も入る（アポの電話は時期を聞くことが多く、一致側に寄りやすい）。
//   グループ（2026-12-24 福井さん「リスト分析の画面でグループごとに出せるように」）：グループを1つ選ぶと、画面の数字が全部そのグループの分になる。
//     数える決まりは施策分析のグループと同じ：そのグループから配った会社に、配った日以降にかけた記録だけ（server/mcpushcount.js grpMemberWith）。
//     1社が2つのグループに入ることがあるので、グループの数を足しても全体にはならない。
//
// 重さ（2026-12-01 福井さん「実運用でのバックグラウンド処理が重すぎる」）：
//   属性の式（特に採用人数）は重いので、画面を開くたびには数えない。裏で1回だけ数えて30分覚え、呼んだ人にはすぐ返す。
//   同時に何人が開いても数えるのは1回。集計は切り口と同じ「サーバー全体で3本まで」の順番待ちに入る。読むだけで何も書き換えない。
import { dbPool } from "./db.js";
import { cutDefsAll, cutsSlot } from "./mccuts.js";
import { EMP_SRC } from "./mcsize.js";
import { empBand, EMP_BANDS } from "./mcmodel_band.js";
import { whenMonthsAtSql } from "./mccall.js";
import { grpMemberWith } from "./mcpushcount.js";

const P = () => dbPool();
export const LISTANA_DAYS = 90;
// 期間を区切る（2026-12-10 福井さん「リスト分析の画面で期間を区切って分析できるように」）。
//   長すぎると1回の集計が重くなるので、1年（366日）まで。日付は日本時間の「その日の0時〜最後の日の24時」で数える。
export const LISTANA_MAX_DAYS = 366;
const KEEP_MS = 30 * 60 * 1000;
const MEMO_MAX = 8;   // 覚えておく期間の数（いろいろな期間を開いても、メモリを食いすぎないように古いものから捨てる）
import { jstDay as ymdJst } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00+09:00`);
// 画面から来た from/to を確かめる。無いときは「今日までの直近90日」。おかしな値は理由を返す（画面にそのまま出す）
export function listanaRange(from, to, now = Date.now()) {
  const re = /^\d{4}-\d{2}-\d{2}$/, today = ymdJst(now);
  if (!from && !to) return { from: ymdJst(now - (LISTANA_DAYS - 1) * 864e5), to: today, days: LISTANA_DAYS };
  if (!re.test(from || "") || !re.test(to || "") || Number.isNaN(dayMs(from)) || Number.isNaN(dayMs(to)) || ymdJst(dayMs(from)) !== from || ymdJst(dayMs(to)) !== to)
    return { error: "期間の日付が読めません。開始日と終了日を選び直してください。" };
  if (to > today) to = today;
  if (from > to) return { error: "開始日が終了日より後になっています。日付を入れ替えてください。" };
  const days = Math.round((dayMs(to) - dayMs(from)) / 864e5) + 1;
  if (days > LISTANA_MAX_DAYS) return { error: `期間が長すぎます（${days}日）。重くなるので${LISTANA_MAX_DAYS}日までにしてください。` };
  return { from, to, days };
}
// 見る属性（順に画面へ並べる）。k は切り口の k（emp だけはここで作る）
export const LISTANA_DIMS = [
  { k: "list", label: "リストの種類" },
  { k: "source", label: "リードソース" },
  { k: "person", label: "担当者名" },
  { k: "emp", label: "従業員数" },
  { k: "gyokai", label: "業界" },
  { k: "competitor", label: "採用 ATS の利用" },
  { k: "hires", label: "採用目標人数" },
  { k: "newgrad", label: "新卒媒体の掲載" },
];
const TOP = 10;   // 値が多い属性（リスト・業界など）は上位だけ出し、残りは「そのほか」にまとめる
const UNKNOWN = "不明";

// ───── 純関数（DB を使わない。dev/mclistana_test.mjs で直接試す） ─────
const NK = ["calls", "conn", "apo", "rej", "tk", "tm", "tma"];
const z = () => ({ calls: 0, conn: 0, apo: 0, rej: 0, tk: 0, tm: 0, tma: 0, leads: 0 });
//   1行ずつ何十回も呼ぶので、ループにせず並べて書く（重さの試験 dev/mclistana_test.mjs）
const add = (a, r) => { a.calls += r.calls; a.conn += r.conn; a.apo += r.apo; a.rej += r.rej; a.tk += r.tk || 0; a.tm += r.tm || 0; a.tma += r.tma || 0; a.leads += 1; };
//   多い順に並んだ値の上位だけを残し、残りを「そのほか」1つにまとめる
function cutTop(items) {
  if (items.length <= TOP + 1) return items;
  const keep = items.slice(0, TOP), rest = items.slice(TOP), o = { v: `そのほか ${rest.length}種類`, rest: true, ...z(), by: [] };
  const bm = new Map();
  for (const it of rest) { for (const k of [...NK, "leads"]) o[k] += it[k];
    for (const b of it.by) { let x = bm.get(b.who); if (!x) bm.set(b.who, (x = { who: b.who, ...z() })); for (const k of [...NK, "leads"]) x[k] += b[k]; } }
  o.by = [...bm.values()]; return [...keep, o];
}
//   配った会社（mem：{ g, lead, since }）と、その会社の記録（logs：1本ずつ）から、グループごとの数にする。配った日以降の記録だけ。
//     per：グループ → { n: 配った会社の数, rows: 会社×人ごとの数, days: 人 → かけた日数, reasons: お断りの理由 }。grows：全グループの rows をつないだもの（g 付き）
export async function tallyGroups(mem, logs) {
  const by = new Map(), per = new Map(), grows = [];
  for (const m of mem) {
    let p = per.get(m.g); if (!p) per.set(m.g, (p = { n: 0, cell: new Map(), ds: new Map(), rs: new Map() })); p.n++;
    let a = by.get(m.lead); if (!a) by.set(m.lead, (a = [])); a.push({ g: m.g, p, t: new Date(m.since).getTime() });
  }
  let i = 0;
  for (const l of logs) {
    if (++i % 2000 === 0) await new Promise((ok) => setImmediate(ok));
    const at = new Date(l.at).getTime(), day = Math.floor((at + 9 * 3600e3) / 864e5);   // 日本時間の日
    for (const { g, p, t } of by.get(l.lead) || []) {
      if (at < t) continue;
      const k = `${l.lead}|${l.who}`; let r = p.cell.get(k); if (!r) { p.cell.set(k, (r = { g, lead: l.lead, who: l.who, ...z() })); grows.push(r); }
      const apo = l.outcome === "apo", rej = l.outcome === "reject";
      r.calls++; if (l.conn) r.conn++; if (apo) r.apo++; if (rej) r.rej++; if (l.tk) r.tk++; if (l.tm) { r.tm++; if (apo) r.tma++; }
      let d = p.ds.get(l.who); if (!d) p.ds.set(l.who, (d = new Set())); d.add(day);
      if (rej) { const rk = JSON.stringify([l.who, l.k]); p.rs.set(rk, (p.rs.get(rk) || 0) + 1); }
    }
  }
  for (const [g, p] of per) per.set(g, { n: p.n, rows: [...p.cell.values()], days: new Map([...p.ds].map(([w, d]) => [w, d.size])),
    reasons: [...p.rs].map(([k, n]) => { const [who, r] = JSON.parse(k); return { who, k: r, n }; }) });
  return { per, grows };
}
//   グループを属性の1つとして並べる（値＝グループ）。会社の属性と違い1社が2つのグループに入るので、summarize とは別に足す。
//   rows：グループ×会社×人ごとの数 { g, lead, who, … }。gnames：番号 → 名前（同じ名前のグループは番号を付けて分ける）。全体の members の mix にも入れる
export function groupDim(rows, gnames, members = []) {
  const per = new Map(), used = new Map();
  for (const n of gnames.values()) used.set(n, (used.get(n) || 0) + 1);
  const nameOf = (g) => { const n = gnames.get(g); return !n ? `グループ ${g}（消したグループ）` : used.get(n) > 1 ? `${n}（${g}）` : n; };
  const mb = new Map(members.map((m) => [m.who, m]));
  for (const r of rows) {
    let it = per.get(r.g); if (!it) per.set(r.g, (it = { v: nameOf(r.g), id: r.g, ...z(), by: new Map() })); add(it, r);
    let b = it.by.get(r.who); if (!b) it.by.set(r.who, (b = { who: r.who, ...z() })); add(b, r);
    const m = mb.get(r.who); if (m) { const mx = (m.mix.group ||= {}); mx[it.v] = (mx[it.v] || 0) + r.calls; }
  }
  return { k: "group", label: "グループ", items: cutTop([...per.values()].map((it) => ({ ...it, by: [...it.by.values()] })).sort((a, b) => b.calls - a.calls)) };
}
//   rows：会社×人ごとの数 { lead, who, calls, conn, apo, rej }。attrs：会社 → { 属性: 値 }。days：人 → かけた日数。reasons：{ who, k, n }
//   3か月分は数万組になるので、2000組ごとに手放して、ほかの人の頼みを止めない
export async function summarize({ rows, attrs, days = new Map(), reasons = [], names = new Map(), orders = {} }) {
  const tot = z(), per = new Map(), dim = new Map(LISTANA_DIMS.map((d) => [d.k, new Map()]));
  const pOf = (w) => { let p = per.get(w); if (!p) per.set(w, (p = { who: w, ...z(), mix: {} })); return p; };
  let i = 0;
  for (const r of rows) {
    if (++i % 2000 === 0) await new Promise((ok) => setImmediate(ok));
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
    return { k: d.k, label: d.label, items: cutTop(items) };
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
async function compute(rg, nameMap = async () => new Map()) {
  const since = new Date(dayMs(rg.from)), until = new Date(dayMs(rg.to) + 864e5);
  const defs = new Map(cutDefsAll().map((c) => [c.k, c]));
  const cols = LISTANA_DIMS.filter((d) => d.k !== "emp" && defs.get(d.k) && !defs.get(d.k).multi).map((d) => `(${defs.get(d.k).sql}) AS "${d.k}"`);
  const WM = whenMonthsAtSql("c", "g.created_at"), TM = `(${WM}) BETWEEN 0 AND 1`;
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.created_at < $2 AND g.lead_id IS NOT NULL`;
  await cutsSlot.wait();
  const cx = await P().connect();
  let rows, at, dz, rz, gmem = [], glogs = [], gsv = [];
  try {
    await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '600s'");
    rows = (await cx.query(`SELECT g.lead_id AS lead, lower(g.caller) AS who, count(*)::int AS calls,
        count(*) FILTER (WHERE g.reach = 'person')::int AS conn, count(*) FILTER (WHERE g.outcome = 'apo')::int AS apo,
        count(*) FILTER (WHERE g.outcome = 'reject')::int AS rej,
        count(*) FILTER (WHERE (${WM}) IS NOT NULL)::int AS tk, count(*) FILTER (WHERE ${TM})::int AS tm,
        count(*) FILTER (WHERE ${TM} AND g.outcome = 'apo')::int AS tma
      FROM mc_call_logs g LEFT JOIN mc_call_leads c ON c.id = g.lead_id WHERE ${W} GROUP BY 1, 2`, [since, until])).rows;
    dz = (await cx.query(`SELECT lower(g.caller) AS who, count(DISTINCT (g.created_at AT TIME ZONE 'Asia/Tokyo')::date)::int AS d FROM mc_call_logs g WHERE ${W} GROUP BY 1`, [since, until])).rows;
    rz = (await cx.query(`SELECT lower(g.caller) AS who, NULLIF(g.reason, '') AS k, count(*)::int AS n FROM mc_call_logs g WHERE ${W} AND g.outcome = 'reject' GROUP BY 1, 2`, [since, until])).rows;
    const ids = [...new Set(rows.map((r) => r.lead))];
    at = ids.length ? (await cx.query(`SELECT c.id, (${EMP_SRC}) AS emp_t${cols.length ? ", " + cols.join(", ") : ""} FROM mc_call_leads c WHERE c.id = ANY($1::int[])`, [ids])).rows : [];
    //   グループごと：配った会社に、配った日以降にかけた記録（施策分析のグループと同じ）
    if ((await cx.query(`SELECT to_regclass('mc_cut_saved') IS NOT NULL AS s`)).rows[0].s) gsv = (await cx.query(`SELECT id, name FROM mc_cut_saved ORDER BY created_at DESC`)).rows;
    const MEM = await grpMemberWith((s) => cx.query(s));
    //   配った会社の一覧と、その会社の記録（1本ずつ）を1回ずつ読み、グループごとの足し算は DB の外でする（tallyGroups）。
    //   DB の中でつなぐと、件数を見誤って総当たりになり、30グループ・1.2万社で3分かかった（試験で見つけた）
    if (MEM) {
      gmem = (await cx.query(`${MEM} SELECT g, lead, since FROM mem`)).rows;
      const ids = [...new Set(gmem.map((r) => r.lead))];
      if (ids.length) glogs = (await cx.query(`SELECT g.lead_id AS lead, lower(g.caller) AS who, g.created_at AS at, (g.reach = 'person') AS conn, g.outcome, NULLIF(g.reason, '') AS k,
          (${WM}) IS NOT NULL AS tk, COALESCE(${TM}, false) AS tm
        FROM mc_call_logs g LEFT JOIN mc_call_leads c ON c.id = g.lead_id WHERE ${W} AND g.lead_id = ANY($3::int[])`, [since, until, ids])).rows;
    }
    await cx.query("COMMIT");
  } catch (e) { await cx.query("ROLLBACK").catch(() => {}); throw e; } finally { cx.release(); cutsSlot.done(); }
  const attrs = new Map(at.map((r) => [r.id, { ...r, emp: r.emp_t ? empBand(r.emp_t) || UNKNOWN : UNKNOWN }]));
  const orders = { emp: EMP_BANDS, newgrad: ["掲載あり", "長期インターンだけ掲載", "同名の別会社かもしれない", "掲載の確認なし", "未確認"] };   // 新卒媒体の掲載は「掲載あり」を先頭に（切り口側に並びの指定が無いため） for (const d of LISTANA_DIMS) { const c = defs.get(d.k); if (c && c.order) orders[d.k] = c.order; }
  const names = await nameMap().catch(() => new Map());
  const head = { days: rg.days, from: rg.from, to: rg.to, since: since.toISOString() };
  const all = await summarize({ rows, attrs, days: new Map(dz.map((r) => [r.who, r.d])), reasons: rz, names, orders });
  //   グループの一覧：保存してあるグループ（まだ配っていないものも。ここから架電画面に出せるように）と、消したが配った記録の残るグループ
  const gnames = new Map(gsv.map((r) => [r.id, r.name])), { per: gper, grows } = await tallyGroups(gmem, glogs), byGroup = new Map(), groups = [];
  for (const id of new Set([...gnames.keys(), ...gper.keys()])) {
    const x = gper.get(id) || { n: 0, rows: [], days: new Map(), reasons: [] };
    const s = await summarize({ rows: x.rows, attrs, days: x.days, reasons: x.reasons, names, orders });
    byGroup.set(id, s); groups.push({ id, name: gnames.get(id) || `グループ ${id}（消したグループ）`, n: x.n, calls: s.tot.calls, gone: !gnames.has(id) });
  }
  groups.sort((a, b) => b.calls - a.calls || b.n - a.n || b.id - a.id);
  if (grows.length) all.dims.splice(1, 0, groupDim(grows, gnames, all.members));
  return { all: { ...head, groups, ...all }, head: { ...head, groups }, byGroup };
}

// 期間（from_to）ごとに覚える。同じ期間を何人が開いても数えるのは1回
const _memos = new Map();
function memoOf(rg) {
  const key = `${rg.from}_${rg.to}`;
  let m = _memos.get(key);
  if (!m) {
    _memos.set(key, (m = { at: 0, v: null, err: "", run: null }));
    for (const [k, x] of _memos) { if (_memos.size <= MEMO_MAX) break; if (!x.run && k !== key) _memos.delete(k); }
  }
  return m;
}
function kick(m, rg, nameMap) {
  if (m.run) return m.run;
  const t0 = Date.now();
  m.run = compute(rg, nameMap)
    .then((v) => { m.v = v; m.at = Date.now(); m.err = ""; console.log(`[mclistana] リスト分析を数えました ${rg.from}〜${rg.to} ${Date.now() - t0}ms（記録の組 ${v.all.tot.leads}件・グループ ${v.byGroup.size}個）`); })
    .catch((e) => { m.err = e.message; console.error("[mclistana] リスト分析を数えられませんでした", e.message); })
    .finally(() => { m.run = null; });
  return m.run;
}
export const listanaReset = () => { _memos.clear(); };

export function registerMcListAna(app, { adminOnly, nameMap }) {
  // 管理者だけ（ほかの人の数字が並ぶため。レポートの「全員」と同じ扱い）
  app.get("/api/mccall/listana", adminOnly(async (req, res) => {
    const rg = listanaRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const m = memoOf(rg);
    const fresh = req.query.fresh === "1";
    const old = !m.v || Date.now() - m.at > KEEP_MS;
    if (fresh || old) { const p = kick(m, rg, nameMap); if (req.query.wait === "1") await p; }
    if (!m.v) return res.json({ ok: true, state: m.err && !m.run ? "error" : "counting", error: m.err || "", from: rg.from, to: rg.to, days: rg.days });
    //   グループを選んだとき（group＝番号）は、同じ1回の集計で作っておいたそのグループの分を返す（選ぶたびに数え直さない）
    const gid = parseInt(req.query.group, 10) || 0;
    if (gid && !m.v.byGroup.has(gid)) return res.status(404).json({ ok: false, error: "そのグループは見つかりません（消したか、作ったばかりです）。「数え直す」を押すか、ほかのグループを選んでください。" });
    res.json({ ok: true, state: m.run ? "refreshing" : "ready", at: new Date(m.at).toISOString(), group: gid, ...(gid ? { ...m.v.head, ...m.v.byGroup.get(gid) } : m.v.all) });
  }));
}
