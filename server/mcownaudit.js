// 「所有者」の食い違いの確かめ（読み取り専用・管理者だけ）（2026-12-09 福井さん「所有者という概念が複数ある可能性。データ構造を明確に」）
//
// なぜ要るか：
//   リスト管理のメンバー別の数字が、何を数えているか分かりにくい。担当を決める印が5つあり、食い違うと人の数字がずれるため、
//   人ごとに「どの印で担当になっているか」と「印どうしの食い違い」を数えて見せる。
//     bales  ＝BALES の所有者（主のリストの所有者列。取り込んだ値）
//     assign ＝kinbot の割り振り（mochica_bales_rows.assign_name。BALES の所有者より先に見る）
//     handoff＝「かけるリストに追加」した会社（mochica_bales_handoff.member。assign_name が空のときだけ効く）
//     hold   ＝補充で配った記録（mochica_bales_hold.member）
//   食い違い＝担当の名前が2つの印で別の人になっているもの（空白の違いは同じ人として扱う）。
//
// 数えるだけ。何も書き換えない。AI・有料の API は使わない。人が開いたときだけ動く（定期処理は足さない）
import { dbPool, mcBalesMainKey, mcBalesMainCol, BALES_NONE } from "./db.js";

const N = (x) => `regexp_replace(COALESCE(${x},''), '[\\s　]+', '', 'g')`;   // 空白を外して比べる（「岩浪大己」と「岩浪 大己」を同じ人に）

export async function mcOwnerAudit() {
  const pool = dbPool(); if (!pool) return { items: [], note: "DB に つながっていません" };
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : "";
  if (!listKey || !col) return { items: [], note: "主のリストが見つかりません" };
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0];
  if (!l) return { items: [], note: "主のリストが見つかりません" };
  const own = `btrim(COALESCE(r.data->>$3,''))`, asg = `COALESCE(r.assign_name,'')`, none = `'${BALES_NONE}'`;
  const hasAsg = `(${asg} <> '' AND ${asg} <> ${none})`;
  // 主のリスト：実際に担当として数えられる人（assign_name があればそれ、無ければ BALES の所有者）ごと
  const main = (await pool.query(`SELECT CASE WHEN ${asg} = ${none} THEN '' ELSE COALESCE(NULLIF(${asg},''), ${own}) END AS v,
      count(*)::int AS n,
      count(*) FILTER (WHERE ${hasAsg})::int AS by_assign,
      count(*) FILTER (WHERE NOT ${hasAsg} AND ${asg} <> ${none} AND ${own} <> '')::int AS by_bales,
      count(*) FILTER (WHERE ${hasAsg} AND ${own} <> '' AND ${N(own)} <> ${N(asg)})::int AS conflict,
      count(*) FILTER (WHERE ${asg} = ${none} AND ${own} <> '')::int AS none_over
    FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.run_at = $2 AND r.dup_of IS NULL GROUP BY 1`, [listKey, l.run_at, col])).rows;
  // 追加した会社：担当（assign_name）が入っていて、追加先の人と別のもの
  const ho = (await pool.query(`SELECT h.member AS v, count(*)::int AS n,
      count(*) FILTER (WHERE ${hasAsg} AND ${N("r.assign_name")} <> ${N("h.member")})::int AS conflict,
      count(*) FILTER (WHERE ${asg} = ${none})::int AS none_over
    FROM mochica_bales_handoff h JOIN mochica_bales_rows r ON r.list_key = h.list_key AND r.row_key = h.row_key
    WHERE COALESCE(h.member,'') <> '' GROUP BY 1`)).rows;
  // 配った記録：担当（assign_name）が入っていて、配った先の人と別のもの
  const hd = (await pool.query(`SELECT h.member AS v, count(*)::int AS n,
      count(*) FILTER (WHERE ${hasAsg} AND ${N("r.assign_name")} <> ${N("h.member")})::int AS conflict
    FROM mochica_bales_hold h JOIN mochica_bales_rows r ON r.list_key = h.list_key AND r.row_key = h.row_key
    WHERE COALESCE(h.member,'') <> '' GROUP BY 1`).catch(() => ({ rows: [] }))).rows;
  const by = new Map(); const get = (v) => { const k = String(v || ""); if (!by.has(k)) by.set(k, { v: k, main: 0, by_assign: 0, by_bales: 0, conflict: 0, none_over: 0, handoff: 0, handoff_conflict: 0, hold: 0, hold_conflict: 0 }); return by.get(k); };
  for (const x of main) { const o = get(x.v); o.main = x.n; o.by_assign = x.by_assign; o.by_bales = x.by_bales; o.conflict = x.conflict; o.none_over = x.none_over; }
  for (const x of ho) { const o = get(x.v); o.handoff = x.n; o.handoff_conflict = x.conflict; }
  for (const x of hd) { const o = get(x.v); o.hold = x.n; o.hold_conflict = x.conflict; }
  const items = [...by.values()].sort((a, b) => b.main - a.main);
  const sum = (f) => items.reduce((s, x) => s + f(x), 0);
  return { listKey, col, items, total: { main: sum((x) => x.main), conflict: sum((x) => x.conflict), handoff_conflict: sum((x) => x.handoff_conflict), hold_conflict: sum((x) => x.hold_conflict), none_over: sum((x) => x.none_over) } };
}

export function registerMcOwnAudit(app, { adminOnly }) {
  app.get("/api/mccall/owner-audit", adminOnly(async (req, res) => {
    try { res.json({ ok: true, ...(await mcOwnerAudit()) }); }
    catch (e) { res.status(500).json({ error: "所有者の確かめに失敗しました：" + e.message }); }
  }));
}
