// リスト管理の「施策分析」タブ（2026-12-21 福井さん「今かけさせていないリスト・今かけさせているリストを整理して表示。
//   どのリスト・どのグループごとに、架電結果がこれまでと比べてどう数字が変わったかを見えるように」）
//
// 決めたこと（福井さんの答え）：
//   ・単位は「取り込んだリスト」（リスト管理のリスト名。切り口「取り込んだリスト」と同じ式＝mccuts.js の list）
//   ・「今かけさせている」＝だれかの今日の分（today_day＝今日・担当あり）に、そのリストの会社が1社でも入っている
//   ・比べる相手は「そのほかの施策」＝同じ期間の、そのリスト以外のリストを全部まとめた数字
//
// 何を数えるか：
//   隣の「リスト分析」（server/mclistana.js）と同じ決まりにして、同じ期間なら数がそろうようにする。
//   MOCHICALL の架電の記録（mc_call_logs・取り消しを除く・biz=MOCHICA・会社のある記録）。
//   コール＝記録の数、接続＝担当者と話せた（reach='person'）、アポ＝outcome='apo'、お断り＝outcome='reject'。
//   リストは記録の会社の「いまの」取り込んだリスト（会社を別のリストへ移すと、過去の記録も移した先のリストで数える。リスト分析と同じ）。
//   本数が少ないリストは率がぶれるので、30本未満は「参考」として差の色を付けない（リスト分析の担当接続率の差と同じ線）。
//
// 重さ（2026-12-01 福井さん「実運用でのバックグラウンド処理が重すぎる」）：
//   画面を開くたびには数えない。裏で1回だけ数えて10分覚え、呼んだ人にはすぐ返す（今日の分は1日の中で動くので、リスト分析の30分より短くする）。
//   同時に何人が開いても数えるのは1回。集計は切り口と同じ「サーバー全体で3本まで」の順番待ちに入る。読むだけで何も書き換えない。AI・有料 API は使わない。
import { dbPool } from "./db.js";
import { cutDefsAll, cutsSlot, cutsScope } from "./mccuts.js";
import { listanaRange } from "./mclistana.js";
import { jstDay as ymdJst } from "./mcnormalize.js";
import { pushCounted } from "./mcpushcount.js";

const P = () => dbPool();
const KEEP_MS = 10 * 60 * 1000;
const MEMO_MAX = 8;
export const MEAS_MIN_CALLS = 30;   // これより少ない本数のリストは「参考」（差の色を付けない）
const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00+09:00`);
export { listanaRange as measRange };

// ───── 純関数（DB を使わない。dev/mcmeasana_test.mjs で直接試す） ─────
const z = () => ({ calls: 0, conn: 0, apo: 0, rej: 0, leads: 0 });
const rate = (a, b) => (b ? a / b : null);
//   4つの率。お断り率は「話せた相手に断られた割合」なので接続で割る
export const measRates = (x) => ({ conn: rate(x.conn, x.calls), apo: rate(x.apo, x.calls), ca: rate(x.apo, x.conn), rej: rate(x.rej, x.conn) });
//   差（ポイント）。どちらかの率が出ないときは null
const diffOf = (a, b) => { const o = {}; for (const k of Object.keys(a)) o[k] = a[k] == null || b[k] == null ? null : a[k] - b[k]; return o; };
// 前の期間（2026-12-21 福井さん「前の期間とも比べられるようにして」）：選んだ期間のすぐ前の、同じ日数の期間。
//   例：12/1〜12/21（21日）なら 11/10〜11/30。同じ1回の集計で両方を数え、p に前の期間の数を持つ
export function measPrevRange(rg) {
  const f = dayMs(rg.from);
  return { from: ymdJst(f - rg.days * 864e5), to: ymdJst(f - 864e5), days: rg.days };
}
//   r の数を a に足す。pre＝"p" なら前の期間の数（pcalls など）。leads はその期間に1本でもかけた会社の数
const addTo = (a, r, pre = "") => { const c = +r[pre + "calls"] || 0; if (!c) return;
  a.calls += c; a.conn += +r[pre + "conn"] || 0; a.apo += +r[pre + "apo"] || 0; a.rej += +r[pre + "rej"] || 0; a.leads += r[pre + "leads"] != null ? +r[pre + "leads"] || 0 : 1; };
//   rows：会社ごとの数 { lead, calls, conn, apo, rej, pcalls, pconn, papo, prej }（p…＝前の期間）。listOf：会社 → リスト名。
//   stats：リスト名 → { today, todayLeft, left, who:[] }
//   数万社になるので、2000社ごとに手放して、ほかの人の頼みを止めない
export async function measSummarize({ rows, listOf, stats = new Map(), names = new Map(), minCalls = MEAS_MIN_CALLS }) {
  const tot = { ...z(), p: z() }, per = new Map();
  const get = (v) => { let it = per.get(v); if (!it) per.set(v, (it = { v, ...z(), p: z() })); return it; };
  let i = 0;
  for (const r of rows) {
    if (++i % 2000 === 0) await new Promise((ok) => setImmediate(ok));
    const it = get(listOf.get(r.lead) || "不明");
    addTo(it, r); addTo(tot, r); addTo(it.p, r, "p"); addTo(tot.p, r, "p");
  }
  for (const v of stats.keys()) get(v);   // 期間中にかけていないリストも、今日の分・残りがあれば並べる
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const items = [...per.values()].map((it) => shape(it, stats.get(it.v), tot, nameOf, minCalls));
  return { tot: { ...tot, r: measRates(tot), rp: measRates(tot.p) }, ...split(items, minCalls) };
}
//   1つのまとまり（リスト・グループ）を画面の形にする。そのほか＝全体（tot）からこのまとまりを引いたもの。
//   prev＝前の期間のこのまとまり、dp＝いまの率 − 前の期間の率（前の期間が30本未満なら prev.few で「参考」）
function shape(it, s = {}, tot, nameOf, minCalls) {
  const o = { calls: tot.calls - it.calls, conn: tot.conn - it.conn, apo: tot.apo - it.apo, rej: tot.rej - it.rej, leads: tot.leads - it.leads };
  const pp = it.p || z();
  const r = measRates(it), ro = measRates(o), rp = measRates(pp);
  const { p: _p, ...rest } = it;
  return { ...rest, today: +s.today || 0, todayLeft: +s.todayLeft || 0, left: +s.left || 0, n: +s.n || 0,
    who: (s.who || []).filter(Boolean).map(nameOf), on: (+s.today || 0) > 0, few: it.calls < minCalls,
    r, other: { calls: o.calls, r: ro }, d: diffOf(r, ro),
    prev: { calls: pp.calls, conn: pp.conn, apo: pp.apo, rej: pp.rej, leads: pp.leads, r: rp, few: pp.calls < minCalls }, dp: diffOf(r, rp) };
}
//   今かけさせている／かけさせていない（期間中にかけた分）／期間中にかけていない、に分け、上のカード用に2つの組をまとめる。
//   期間中にかけていない組には、前の期間にかけていて今は止まっているもの（前の期間のコールの多い順）と、残りのあるものを入れる
function split(items, minCalls = MEAS_MIN_CALLS) {
  const on = items.filter((x) => x.on).sort((a, b) => b.today - a.today || b.calls - a.calls);
  const off = items.filter((x) => !x.on && x.calls > 0).sort((a, b) => b.calls - a.calls);
  const idle = items.filter((x) => !x.on && !x.calls && (x.left > 0 || x.prev.calls > 0)).sort((a, b) => b.prev.calls - a.prev.calls || b.left - a.left);
  const sum = (xs) => { const a = z(), p = z();
    for (const x of xs) { addTo(a, x); addTo(p, { pcalls: x.prev.calls, pconn: x.prev.conn, papo: x.prev.apo, prej: x.prev.rej, pleads: x.prev.leads }, "p"); }
    const r = measRates(a), rp = measRates(p);
    return { ...a, r, n: xs.length, prev: { ...p, r: rp, few: p.calls < minCalls }, dp: diffOf(r, rp) }; };
  return { onSum: sum(on), offSum: sum(off), on, off, idle };
}
// グループ単位（2026-12-21 福井さん「グループ単位でも比べられるように」）。
//   グループは保存した絞り込みで中身が日々入れ替わる（かけるリスト条件のグループは、かけた会社が条件から外れて抜けていく）ので、
//   「そのグループから配った会社」（割り振り・push の記録。取り消し・止めた分は除く）をグループの会社とみなす（福井さんの選択）。
//   配った日より前の架電はそのグループの施策の結果ではないので、配った日以降の記録だけを数える（agg は SQL で絞った数）。
//   前の期間も同じ決まり（配った日が前の期間の途中なら、配った日以降の分だけ）。
//   1社が2つのグループに入ることがあるので、グループの数を足しても全体にはならない。そのほか＝全体の架電 − このグループ
//   agg：{ g, calls, conn, apo, rej, leads, pcalls, pconn, papo, prej, pleads }。stats：g → { n, today, todayLeft, left, who }。gnames：g → グループ名
export function measGroups({ agg = [], stats = new Map(), gnames = new Map(), tot, names = new Map(), minCalls = MEAS_MIN_CALLS }) {
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const per = new Map();
  for (const a of agg) { const it = { ...z(), p: z() }; addTo(it, a); addTo(it.p, a, "p"); per.set(String(a.g), it); }
  for (const g of stats.keys()) if (!per.has(String(g))) per.set(String(g), { ...z(), p: z() });
  const items = [...per].map(([g, it]) => shape({ id: +g, v: gnames.get(String(g)) || `グループ ${g}（消したグループ）`, ...it }, stats.get(String(g)), tot, nameOf, minCalls));
  return split(items, minCalls);
}

// 追加・割り振りごと（2026-12-24 福井さん「追加 or 割り振ったリスト別のパフォーマンスを見たい」「グループごとに見れるように」）。
//   1回の「今日に入れる」（push）・1回の「割り振り」（flow/assign）を1行にして、グループの下に並べる。グループを使わない割り振りは「グループなし」にまとめる。
//   架電は、同じグループの中でその会社をいちばん最後に入れた回のものとして数える（入れ直すと同じ会社が何回も出るため。
//   こうすると、グループの中の回を足した数が、グループ単位の表の数と同じになる）。除く分（取り消し・止めた）もグループ単位と同じ。
//   rows：回×渡した人×元のリストごとの数 { kind, eid, who, v, n, calls…, leads, pcalls…, pleads, today, todayLeft, left }
//   meta：{ kind: "b"（割り振り）|"p"（今日に入れる）, id, g, at, by, label, live }。groups：measGroups の答え（見出しの行はここから取る）
const ADD_PARTS = 30;   // 内訳は多い順に30まで（それより下は「そのほか」にまとめて、送る量を抑える）
export function measAdds({ rows = [], meta = [], groups = {}, tot, names = new Map(), from = "", to = "", minCalls = MEAS_MIN_CALLS }) {
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const ST = ["n", "today", "todayLeft", "left"];
  const blank = () => ({ ...z(), p: z(), n: 0, today: 0, todayLeft: 0, left: 0 });
  const add = (a, r) => { addTo(a, r); addTo(a.p, r, "p"); for (const k of ST) a[k] += +r[k] || 0; };
  const evs = new Map();
  for (const r of rows) {
    const key = r.kind + r.eid;
    let e = evs.get(key); if (!e) evs.set(key, (e = { t: blank(), who: new Map(), list: new Map() }));
    add(e.t, r);
    for (const [m, k] of [[e.who, nameOf(r.who)], [e.list, r.v || "不明"]]) { let x = m.get(k); if (!x) m.set(k, (x = blank())); add(x, r); }
  }
  const parts = (m) => { const xs = [...m].map(([v, x]) => ({ v, ...x })).sort((a, b) => b.calls - a.calls || b.n - a.n);
    if (xs.length > ADD_PARTS) { const o = { v: `そのほか ${xs.length - ADD_PARTS}`, ...blank() };
      for (const x of xs.splice(ADD_PARTS)) for (const k of ["calls", "conn", "apo", "rej", "leads", ...ST]) o[k] += x[k];
      xs.push(o); }
    return xs.map(({ p, ...x }) => ({ ...x, few: x.calls < minCalls, r: measRates(x) })); };
  const gi = new Map([...(groups.on || []), ...(groups.off || []), ...(groups.idle || [])].map((x) => [String(x.id), x]));
  const per = new Map();
  for (const m of meta) {
    const e = evs.get(m.kind + m.id); if (!e) continue;   // 会社が1社も残っていない回（元の行が消えた）は出さない
    const g = m.g == null ? "" : String(m.g);
    let b = per.get(g); if (!b) per.set(g, (b = { id: g ? +g : null, sum: blank(), items: [], hidden: 0 }));
    for (const k of ST) b.sum[k] += e.t[k];
    for (const k of Object.keys(z())) { b.sum[k] += e.t[k]; b.sum.p[k] += e.t.p[k]; }
    //   この期間に入れてもいない・かけてもいない・今日の分にも無い回は、並べても読むものが無いので数だけ伝える
    const day = ymdJst(new Date(m.at).getTime());
    if (!(e.t.calls || e.t.p.calls || e.t.today || (day >= from && day <= to))) { b.hidden++; continue; }
    b.items.push({ kind: m.kind, eid: m.id, at: m.at, by: m.by ? nameOf(String(m.by).toLowerCase()) : "", label: m.label || "", live: !!m.live, ...shape(e.t, e.t, tot, nameOf, minCalls), byWho: parts(e.who), byList: parts(e.list) });
  }
  const out = [...per].filter(([, b]) => b.items.length).map(([g, b]) => ({ id: b.id, v: g ? (gi.get(g) || {}).v || `グループ ${g}` : "グループなし", hidden: b.hidden,
    sum: (g && gi.get(g)) || shape(b.sum, b.sum, tot, nameOf, minCalls), items: b.items.sort((x, y) => new Date(y.at) - new Date(x.at)) }));
  return out.sort((a, b) => (a.id == null) - (b.id == null) || b.sum.today - a.sum.today || b.sum.calls - a.sum.calls);
}

// ───── DB から読む ─────
async function compute(rg, nameMap = async () => new Map(), now = Date.now()) {
  const since = new Date(dayMs(rg.from)), until = new Date(dayMs(rg.to) + 864e5);
  const prg = measPrevRange(rg), psince = new Date(dayMs(prg.from));
  const today = ymdJst(now), today0 = new Date(dayMs(today));
  const def = cutDefsAll().find((c) => c.k === "list");
  if (!def) throw new Error("取り込んだリストの式が見つかりません");
  //   $1＝前の期間のはじめ・$2＝いまの期間の終わり・$3＝いまの期間のはじめ。C＝いまの期間・PV＝前の期間の記録だけを数える
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.created_at < $2 AND g.lead_id IS NOT NULL`;
  const C = `g.created_at >= $3`, PV = `g.created_at < $3`;
  const CNT = (x, pre) => `count(*) FILTER (WHERE ${x})::int AS ${pre}calls, count(*) FILTER (WHERE ${x} AND g.reach = 'person')::int AS ${pre}conn,
        count(*) FILTER (WHERE ${x} AND g.outcome = 'apo')::int AS ${pre}apo, count(*) FILTER (WHERE ${x} AND g.outcome = 'reject')::int AS ${pre}rej`;
  const scope = await cutsScope();
  await cutsSlot.wait();
  const cx = await P().connect();
  let rows, at, st, gagg = [], gst = [], gnm = [], pushes = [], adds = [], addMeta = [];
  try {
    await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '600s'");
    rows = (await cx.query(`SELECT g.lead_id AS lead, ${CNT(C, "")}, ${CNT(PV, "p")}
      FROM mc_call_logs g WHERE ${W} GROUP BY 1`, [psince, until, since])).rows;
    const ids = rows.map((r) => r.lead);
    at = ids.length ? (await cx.query(`SELECT c.id, (${def.sql}) AS v FROM mc_call_leads c WHERE c.id = ANY($1::int[])`, [ids])).rows : [];
    //   リストごとの「いま」：今日の分（担当あり）・そのうちまだ今日かけていない会社・残り（数える範囲の終わっていない会社）・今日の分を持っている人
    //   今日の分は終わった会社（done）も入れる（今日かけて終わった会社も「今日かけさせた」うちなので）
    st = (await cx.query(`SELECT (${def.sql}) AS v,
        count(*) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL)::int AS today,
        count(*) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL AND NOT c.done AND (c.last_at IS NULL OR c.last_at < $3))::int AS "todayLeft",
        count(*) FILTER (WHERE c.list_id = ANY($1::int[]) AND NOT c.done AND c.dup_of IS NULL)::int AS "left",
        (array_agg(DISTINCT lower(c.assigned_to)) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL))[1:12] AS who
      FROM mc_call_leads c
      WHERE (c.list_id = ANY($1::int[]) AND NOT c.done AND c.dup_of IS NULL) OR (c.today_day = $2 AND c.assigned_to IS NOT NULL)
      GROUP BY 1`, [scope, today, today0])).rows;
    //   グループ：配った記録（割り振り＝mc_flow_batches の items・push＝mc_grp_push_rows）から、グループ×会社と配った最初の日時。
    //   表は使われたときに作られるので、無い表は読まない
    const has = (await cx.query(`SELECT to_regclass('mc_flow_batches') IS NOT NULL AS b, to_regclass('mc_grp_push_rows') IS NOT NULL AS p, to_regclass('mc_cut_saved') IS NOT NULL AS s`)).rows[0];
    const parts = [];
    if (has.b) parts.push(`SELECT (b.src->>'group')::int AS g, x->>'l' AS l, x->>'k' AS k, b.at FROM mc_flow_batches b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.items) = 'array' THEN b.items ELSE '[]'::jsonb END) x
      WHERE b.undone_at IS NULL AND b.src->>'group' ~ '^[0-9]{1,9}$'`);
    if (has.p) parts.push(`SELECT p.group_id, r.list_key, r.row_key, p.at FROM mc_grp_push p JOIN mc_grp_push_rows r ON r.push_id = p.id WHERE ${await pushCounted("p", (s) => cx.query(s))} AND p.group_id IS NOT NULL`);   // かけ終わり・入れ直しの前の分も数える（2026-12-22）
    const cnt = has.p ? await pushCounted("p", (s) => cx.query(s)) : "";
    //   追加・割り振りごと：回×会社（同じ回で同じ会社にまとまるものは1社）と、同じグループで次に入れられた日時（til）。架電はその手前までを数える。
    //   架電は会社ごとに索引で引く（LATERAL）。まとめてから突き合わせると、件数の見誤りで総当たりになることがあるため
    const ups = [];
    if (has.b) ups.push(`SELECT 'b' AS kind, b.id AS eid, CASE WHEN b.src->>'group' ~ '^[0-9]{1,9}$' THEN (b.src->>'group')::int END AS g, x->>'l' AS l, x->>'k' AS k, COALESCE(NULLIF(lower(x->>'email'), ''), x->>'to') AS who, b.at
      FROM mc_flow_batches b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.items) = 'array' THEN b.items ELSE '[]'::jsonb END) x WHERE b.undone_at IS NULL`);
    if (has.p) ups.push(`SELECT 'p', p.id, p.group_id, r.list_key, r.row_key, COALESCE(NULLIF(lower(r.email), ''), r.member), p.at FROM mc_grp_push p JOIN mc_grp_push_rows r ON r.push_id = p.id WHERE ${cnt}`);
    if (ups.length) {
      adds = (await cx.query(`WITH u AS (${ups.join(" UNION ALL ")}),
          m0 AS (SELECT u.kind, u.eid, u.g, COALESCE(c.dup_of, c.id) AS lid, min(u.who) AS who, min(u.at) AS at FROM u JOIN mc_call_leads c ON c.src = 'bales' AND c.src_key = u.l || '|' || u.k GROUP BY 1, 2, 3, 4),
          m AS (SELECT m0.*, lead(m0.at) OVER (PARTITION BY COALESCE(m0.g, 0), m0.lid ORDER BY m0.at, m0.kind, m0.eid) AS til FROM m0),
          x AS (SELECT m.kind, m.eid, m.who, m.til, (${def.sql}) AS v, c.done, c.dup_of, c.last_at, (c.today_day = $4 AND c.assigned_to IS NOT NULL) AS td, a.*
            FROM m JOIN mc_call_leads c ON c.id = m.lid
            CROSS JOIN LATERAL (SELECT ${CNT(C, "")}, ${CNT(PV, "p")} FROM mc_call_logs g WHERE ${W} AND g.lead_id = m.lid AND g.created_at >= m.at AND (m.til IS NULL OR g.created_at < m.til)) a)
        SELECT x.kind, x.eid, x.who, x.v, count(*)::int AS n, ${["", "p"].map((p) => ["calls", "conn", "apo", "rej"].map((k) => `sum(x.${p}${k})::int AS ${p}${k}`).join(", ") + `, count(*) FILTER (WHERE x.${p}calls > 0)::int AS ${p}leads`).join(", ")},
          count(*) FILTER (WHERE x.til IS NULL AND x.td)::int AS today,
          count(*) FILTER (WHERE x.til IS NULL AND x.td AND NOT x.done AND (x.last_at IS NULL OR x.last_at < $5))::int AS "todayLeft",
          count(*) FILTER (WHERE x.til IS NULL AND NOT x.done AND x.dup_of IS NULL)::int AS "left"
        FROM x GROUP BY 1, 2, 3, 4`, [psince, until, since, today, today0])).rows;
      if (has.b) addMeta.push(...(await cx.query(`SELECT 'b' AS kind, b.id, CASE WHEN b.src->>'group' ~ '^[0-9]{1,9}$' THEN (b.src->>'group')::int END AS g, b.at, b.by_user AS by, b.src->>'label' AS label, false AS live FROM mc_flow_batches b WHERE b.undone_at IS NULL`)).rows);
      if (has.p) addMeta.push(...(await cx.query(`SELECT 'p' AS kind, p.id, p.group_id AS g, p.at, p.by_user AS by, p.name AS label, p.stop_at IS NULL AS live FROM mc_grp_push p WHERE ${cnt}`)).rows);
    }
    if (parts.length) {
      const MEM = `WITH u AS (${parts.join(" UNION ALL ")}),
        mem AS (SELECT u.g, COALESCE(c.dup_of, c.id) AS lead, min(u.at) AS since FROM u JOIN mc_call_leads c ON c.src = 'bales' AND c.src_key = u.l || '|' || u.k GROUP BY 1, 2)`;
      //   架電は会社ごとに索引で引く（まとめて突き合わせると、10万社・8万記録の試験で総当たりになり3分かかった。2026-12-24）
      gagg = (await cx.query(`${MEM} SELECT m.g, ${["", "p"].map((p) => ["calls", "conn", "apo", "rej"].map((k) => `sum(a.${p}${k})::int AS ${p}${k}`).join(", ") + `, count(*) FILTER (WHERE a.${p}calls > 0)::int AS ${p}leads`).join(", ")}
        FROM mem m CROSS JOIN LATERAL (SELECT ${CNT(C, "")}, ${CNT(PV, "p")} FROM mc_call_logs g WHERE ${W} AND g.lead_id = m.lead AND g.created_at >= m.since) a
        GROUP BY 1`, [psince, until, since])).rows;
      gst = (await cx.query(`${MEM} SELECT m.g, count(*)::int AS n,
          count(*) FILTER (WHERE c.today_day = $1 AND c.assigned_to IS NOT NULL)::int AS today,
          count(*) FILTER (WHERE c.today_day = $1 AND c.assigned_to IS NOT NULL AND NOT c.done AND (c.last_at IS NULL OR c.last_at < $2))::int AS "todayLeft",
          count(*) FILTER (WHERE NOT c.done AND c.dup_of IS NULL)::int AS "left",
          (array_agg(DISTINCT lower(c.assigned_to)) FILTER (WHERE c.today_day = $1 AND c.assigned_to IS NOT NULL))[1:12] AS who
        FROM mem m JOIN mc_call_leads c ON c.id = m.lead GROUP BY 1`, [today, today0])).rows;
    }
    //   施策を動かす（2026-12-21 福井さん「特定のグループを今日かける企業に入れる」）ための、グループの一覧（配ったことのないものも）と、
    //   いま今日の分に入れているグループ（push の止めていない分。止めるボタンに使う）
    if (has.s) gnm = (await cx.query(`SELECT id, name FROM mc_cut_saved ORDER BY created_at DESC`)).rows;
    if (has.p) pushes = (await cx.query(`SELECT id, group_id, n, at FROM mc_grp_push WHERE stop_at IS NULL AND group_id IS NOT NULL ORDER BY id DESC`)).rows;
    await cx.query("COMMIT");
  } catch (e) { await cx.query("ROLLBACK").catch(() => {}); throw e; } finally { cx.release(); cutsSlot.done(); }
  const names = await nameMap().catch(() => new Map());
  const v = await measSummarize({ rows, listOf: new Map(at.map((r) => [r.id, r.v])), stats: new Map(st.map((r) => [r.v || "不明", r])), names });
  const groups = measGroups({ agg: gagg, stats: new Map(gst.map((r) => [String(r.g), r])), gnames: new Map(gnm.map((r) => [String(r.id), r.name])), tot: v.tot, names });
  const added = measAdds({ rows: adds, meta: addMeta, groups, tot: v.tot, names, from: rg.from, to: rg.to });
  return { days: rg.days, from: rg.from, to: rg.to, prev: { from: prg.from, to: prg.to }, today, minCalls: MEAS_MIN_CALLS, ...v, groups, adds: added,
    allGroups: gnm.map((r) => ({ id: r.id, name: r.name })), pushes: pushes.map((r) => ({ id: r.id, group: r.group_id, n: +r.n || 0, at: r.at })) };
}

// 期間（from_to）ごとに覚える。同じ期間を何人が開いても数えるのは1回
const _memos = new Map();
function memoOf(rg) {
  const key = `${rg.from}_${rg.to}`;
  let m = _memos.get(key);
  if (!m) {
    _memos.set(key, (m = { at: 0, day: "", v: null, err: "", run: null }));
    for (const [k, x] of _memos) { if (_memos.size <= MEMO_MAX) break; if (!x.run && k !== key) _memos.delete(k); }
  }
  return m;
}
function kick(m, rg, nameMap) {
  if (m.run) return m.run;
  const t0 = Date.now();
  m.run = compute(rg, nameMap)
    .then((v) => { m.v = v; m.at = Date.now(); m.day = v.today; m.err = ""; console.log(`[mcmeasana] 施策分析を数えました ${rg.from}〜${rg.to} ${Date.now() - t0}ms（リスト ${v.on.length + v.off.length + v.idle.length}本・グループ ${v.groups.on.length + v.groups.off.length + v.groups.idle.length}個）`); })
    .catch((e) => { m.err = e.message; console.error("[mcmeasana] 施策分析を数えられませんでした", e.message); })
    .finally(() => { m.run = null; });
  return m.run;
}
export const measanaReset = () => { _memos.clear(); };

export function registerMcMeasAna(app, { adminOnly, nameMap }) {
  // 管理者だけ（メンバーの今日の分・リストごとの数字が並ぶため。リスト分析と同じ扱い）
  app.get("/api/mccall/measana", adminOnly(async (req, res) => {
    const rg = listanaRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const m = memoOf(rg);
    //   日をまたいだら、覚えた「今日の分」は前の日のものなので数え直す
    const old = !m.v || Date.now() - m.at > KEEP_MS || m.day !== ymdJst();
    if (req.query.fresh === "1" || old) { const p = kick(m, rg, nameMap); if (req.query.wait === "1") await p; }
    if (!m.v) return res.json({ ok: true, state: m.err && !m.run ? "error" : "counting", error: m.err || "", from: rg.from, to: rg.to, days: rg.days });
    res.json({ ok: true, state: m.run ? "refreshing" : "ready", at: new Date(m.at).toISOString(), ...m.v });
  }));
}
