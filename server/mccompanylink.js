// 会社の番号（2026-12-14 福井さん「データの作り直し」段階2）の読み先のフラグと、統合リードの控えを番号で作るまとめ方
//
// なぜ別のファイルか：
//   統合リードの控え（db.js の mcBalesUniEnsure）が「今の統合（会社名の鍵か電話）」と「会社の番号」のどちらで会社をまとめるかを、
//   このフラグで切り替える。db.js から読むので、何も読み込まない mcmodel_company.js のほかは読み込まない（読み込みが輪にならないように。mcrowlink.js と同じ作り）。
//
// 決まり：
//   ・既定は旧（uni＝今の統合）。新（company）は、夜の窓で番号を付け終わり、確かめ（mochicall_rebuild_check の check=company_id）が ok のあと、
//     管理者がフラグを入れたときだけ（server/mccompany.js の changeCompanyReadMode）。旧にはいつでも戻せる。
//   ・DB・通信なし。

import { isPlaceholderName } from "./mcmodel_company.js";

let _on = false;   // true のとき、会社の番号でまとめる
export const companyReadMode = () => (_on ? "company" : "uni");
export function setCompanyReadMode(m) { _on = m === "company" || m === true; return companyReadMode(); }

/**
 * 統合リードの控えを、会社の番号でまとめる（フラグが新のとき）。
 * rows＝[{ cid（会社の番号。まだ無ければ null）, ck（会社名の鍵）, tel（電話の下10けた） }]。残す行を先に並べておく（先の行が代表になる）。
 *   ・番号のある行は、番号ごとに1社（夜の窓で、支店・グループ会社を分けたまとめ）。
 *   ・番号のまだ無い行（夜の窓より後に取り込んだ行）は、今までどおり会社名の鍵か電話でつなぐ。
 *   ・ただし、番号の違う2社は決してつながない（夜に分けた支店・グループ会社を、昼の取り込みでまたまとめてしまわないため）。
 * 返り値：各行の代表の行の番号（配列の位置）。代表は、その会社でいちばん先に並んだ行。
 */
export function groupByCompany(rows) {
  const n = rows.length, par = new Int32Array(n), co = new Array(n).fill(null);
  for (let i = 0; i < n; i++) { par[i] = i; const c = rows[i].cid; co[i] = c == null || c === "" ? null : String(c); }
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const union = (x, y) => {
    let a = find(x), b = find(y); if (a === b) return;
    if (co[a] != null && co[b] != null && co[a] !== co[b]) return;   // 番号の違う会社はつながない
    if (b < a) [a, b] = [b, a];   // 先に並んだ行を代表に
    par[b] = a; if (co[a] == null) co[a] = co[b];
  };
  const byCid = new Map();
  for (let i = 0; i < n; i++) { const c = co[i]; if (c == null) continue; if (byCid.has(c)) union(byCid.get(c), i); else byCid.set(c, i); }
  const seen = new Map();
  for (let i = 0; i < n; i++) {
    const r = rows[i], ks = [];
    if (r.ck && r.ck.length >= 2 && !isPlaceholderName(r.ck)) ks.push("c" + r.ck);   // 「[[Unknown]]」などの仮置きの名前ではつながない（夜の番号付けと同じ）
    if (r.tel) ks.push("t" + r.tel);
    for (const k of ks) { if (!seen.has(k)) seen.set(k, i); else union(seen.get(k), i); }
  }
  return Array.from({ length: n }, (_, i) => find(i));
}
