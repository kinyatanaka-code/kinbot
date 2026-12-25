import { dbPool } from "./db.js";

// ---- 施策（グループを今日かけるリストに入れた記録）のうち、成果を数えるもの ----
//   福井さんの決め（2026-12-21）は「取り消し・止めた分は除く」。ところが、止めた印（stop_at）は人が止めたときのほかに、
//   かけ終わって自動で終わったとき（かけ終わり）と、同じグループを入れ直して新しい分に置きかわったとき（入れ直し）にも付く。
//   前はどちらも除いていたので、施策をやり切った・入れ直したとたんに、それまでの架電とアポが施策分析から消えていた。
//   かけ終わりは数える。入れ直しの前の分も、そのグループのいちばん新しい分を人が止めていなければ数える（続きの施策なので）。p＝mc_grp_push の別名
const COUNTED = (p) => `(${p}.stop_at IS NULL OR ${p}.stop_by = 'かけ終わり' OR (${p}.stop_by LIKE '入れ直し%' AND EXISTS (SELECT 1 FROM mc_grp_push nx
    WHERE nx.id = (SELECT max(mx.id) FROM mc_grp_push mx WHERE mx.group_id = ${p}.group_id) AND (nx.stop_at IS NULL OR nx.stop_by = 'かけ終わり'))))`;
//   先に push の番号だけを取り、番号で絞る条件（文字）を返す。上の条件をそのまま大きな集計に入れると、
//   データベースが件数を見誤って総当たりになり、3万社で終わらなくなった（試験で見つけた）。q は使う接続の query
export async function pushCounted(p, q = (s) => dbPool().query(s)) {
  const ids = (await q(`SELECT p.id FROM mc_grp_push p WHERE ${COUNTED("p")}`)).rows.map((r) => parseInt(r.id, 10)).filter(Number.isInteger);
  return `${p}.id = ANY('{${ids.join(",")}}'::int[])`;
}
//   グループから配った会社の一覧（WITH 句の文字。mem：g＝グループの番号・lead＝リード・since＝最初に配った日時）。配った記録がまだ無ければ空の文字。
//   割り振り（mc_flow_batches の items）と、今日の分に入れた記録（mc_grp_push_rows）から。取り消し・人が止めた分は除く。
//   リスト分析（mclistana.js・2026-12-24）が使う。施策分析（mcmeasana.js）のグループと同じ決まりなので、片方を変えたらもう片方もそろえる。表は使われたときに作られるので、無い表は読まない
export async function grpMemberWith(q = (s) => dbPool().query(s)) {
  const has = (await q(`SELECT to_regclass('mc_flow_batches') IS NOT NULL AS b, to_regclass('mc_grp_push_rows') IS NOT NULL AS p`)).rows[0];
  const parts = [];
  if (has.b) parts.push(`SELECT (b.src->>'group')::int AS g, x->>'l' AS l, x->>'k' AS k, b.at FROM mc_flow_batches b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.items) = 'array' THEN b.items ELSE '[]'::jsonb END) x
      WHERE b.undone_at IS NULL AND b.src->>'group' ~ '^[0-9]{1,9}$'`);
  if (has.p) parts.push(`SELECT p.group_id AS g, r.list_key AS l, r.row_key AS k, p.at FROM mc_grp_push p JOIN mc_grp_push_rows r ON r.push_id = p.id WHERE ${await pushCounted("p", q)} AND p.group_id IS NOT NULL`);   // かけ終わり・入れ直しの前の分も数える（2026-12-22）
  return parts.length ? `WITH u AS (${parts.join(" UNION ALL ")}),
        mem AS (SELECT u.g, COALESCE(c.dup_of, c.id) AS lead, min(u.at) AS since FROM u JOIN mc_call_leads c ON c.src = 'bales' AND c.src_key = u.l || '|' || u.k GROUP BY 1, 2)` : "";
}
