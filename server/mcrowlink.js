// リスト管理の行（mochica_bales_rows）と MOCHICALL のリード（mc_call_leads）を結ぶ式の入口（2026-12-13 福井さん「データの作り直し」段階1）
//
// なぜ作ったか：
//   リードと行は、リードの src_key＝「リストの鍵|行の鍵」という文字の連結でつながっていて、それを SQL の中で割る・つなぐ書き方が
//   約40か所に散らばっていた（split_part・regexp_replace・substr・|| の4通りで、行の鍵に | が入ったときの結果もまちまち）。
//   行に番号（mochica_bales_rows.id）を付け、リードに row_id を持たせたので、結び方を「ここ1か所」に寄せ、
//   フラグ（管理者が決める）で「文字の連結で結ぶ（旧）」と「番号で結ぶ（新）」を切り替えられるようにする。
//
// 決まり：
//   ・既定は旧（文字の連結）。新は、番号の埋めが終わり、新旧の結合が一致すると確かめたあとで、管理者がフラグを入れたときだけ。
//   ・新にしていても、番号をまだ持てない場面（行の鍵だけがある・細い写しの表・unnest の組）は、旧の結び方のまま（leadOfKeys）。
//   ・どちらでも結果の行は同じになるはず。違いが出たら管理者の道具（mochicall_rebuild_check の check=row_id）で見つけられる。
//   ・DB・通信なし（文字列を作るだけ）。

let _useId = false;   // true のとき、番号（row_id）で結ぶ
export const rowLinkMode = () => (_useId ? "id" : "src_key");
export function setRowLinkMode(m) { _useId = m === "id" || m === true; return rowLinkMode(); }

const mode = (m) => (m ? (m === "id" || m === true ? "id" : "src_key") : rowLinkMode());

/** リード c の src_key の、リストの鍵の部分（最初の | の前） */
export const listKeyOfLead = (c) => `split_part(${c}.src_key, '|', 1)`;
/** リード c の src_key の、行の鍵の部分（最初の | の後ろ全部。行の鍵に | が入っていても切らない） */
export const rowKeyOfLead = (c) => `substr(${c}.src_key, length(split_part(${c}.src_key, '|', 1)) + 2)`;

/**
 * リード c から、行 r を引く結合の条件（ON や WHERE にそのまま書ける。c.src = 'bales' を含む）。
 * r は mochica_bales_rows の別名（細い写し mochica_bales_facts には id が無いので、そちらは rowOfLeadKeys を使う）
 */
export function rowOfLead(c, r, { mode: m } = {}) {
  return mode(m) === "id" ? `${c}.src = 'bales' AND ${r}.id = ${c}.row_id`
    : `${c}.src = 'bales' AND ${r}.list_key = ${listKeyOfLead(c)} AND ${r}.row_key = ${rowKeyOfLead(c)}`;
}
/** リード c から、行 r を引く条件を、いつも文字の連結で書く版（r に id が無いとき：細い写し） */
export const rowOfLeadKeys = (c, r) => `${c}.src = 'bales' AND ${r}.list_key = ${listKeyOfLead(c)} AND ${r}.row_key = ${rowKeyOfLead(c)}`;

/**
 * 行 r から、リード c を引く結合の条件（c.src = 'bales' を含む）。r は mochica_bales_rows の別名
 */
export function leadOfRow(c, r, { mode: m } = {}) {
  return mode(m) === "id" ? `${c}.src = 'bales' AND ${c}.row_id = ${r}.id`
    : `${c}.src = 'bales' AND ${c}.src_key = ${r}.list_key || '|' || ${r}.row_key`;
}
/**
 * 行の鍵の組（リストの鍵の式 l・行の鍵の式 k）から、リード c を引く条件。番号を持たない組（unnest・保留・渡しの表・細い写し）用で、
 * フラグが新でも文字の連結のまま（行の番号が無いため）。式を1か所に置くのが目的
 */
export const leadOfKeys = (c, l, k) => `${c}.src = 'bales' AND ${c}.src_key = ${l} || '|' || ${k}`;

/**
 * 読み込み時に文字列にしてしまう定数（モジュールの先頭の const）用：文字にするとき（SQL の中に ${…} で入れるとき）に毎回つくり直す。
 * 読み先のフラグはあとから変わるので、読み込み時に固めると「新」にしても効かない所が残るため
 */
export const lazySql = (fn) => ({ toString: () => fn(), valueOf: () => fn(), [Symbol.toPrimitive]: () => fn() });
