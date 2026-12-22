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
