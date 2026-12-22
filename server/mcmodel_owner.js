// 担当者名の入口。なぜ：「未割り振り」の印 "__none__" が 5 か所に手書きされ、1 か所漏れると担当名になってしまう。
// 全角半角・空白の違いは同じ人として比べる。DB・通信なし。
export const NONE_KEY = "__none__";
const fold = (v) => String(v ?? "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();

export class OwnerName {
  /** @param {string} name 表示用の名前（空・未割り振りは ""） */
  constructor(name) { this.name = name; this.key = fold(name); Object.freeze(this); }
  static of(v) {
    const s = String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    return !s || s === NONE_KEY || s === "null" || s === "undefined" ? OwnerName.NONE : new OwnerName(s);
  }
  get isNone() { return this.key === ""; }
  same(o) { const b = o instanceof OwnerName ? o : OwnerName.of(o); return !this.isNone && this.key === b.key; }
  toString() { return this.name; }
}
OwnerName.NONE = Object.freeze(new OwnerName(""));

/** 「未割り振り」の印（"__none__"）を空にして返す。mcflow の assign_name の手書き判定を1か所にしたもの（名前そのものは変えない） */
export const assignedName = (v) => (v && v !== NONE_KEY ? v : "");

/**
 * 会社の所有者を決める（1か所）（2026-12-09 福井さん。所有者の決め方が db.js の colX・mcOwnedAll・mcflow.js の ownerOf などに分かれていたため）。
 * 優先の順：kinbot の割り振り（assign_name。"__none__" は未割り振りの印なので無いもの）→ 追加した印（handoff の人）→ BALES の所有者。
 * 主のリストの行は handoff を持たない（handoff はほかのリストの会社を人に足したときだけ）ので、SQL の colX（割り振り → BALES の所有者）と同じ答えになる。
 * 先に当てはまったものを返す。どれも無ければ ""。
 * @param {{ assign?: string, handoff?: string, bales?: string }} v
 */
export const resolveOwner = ({ assign, handoff, bales } = {}) => assignedName(assign) || String(handoff || "").trim() || (_noBales ? "" : String(bales || "").trim());

// ---- BALES の所有者を持ち主に数えない（2026-12-22 福井さん「BALES 所有者の表記を一切しない。表示されるのは常に今の所有者情報のみ」）----
//   もう BALES ではかけていないのに、kinbot の割り振りが無い会社は BALES の所有者（古い値）を持ち主として出し・数えていた。
//   そのままスイッチを入れると、BALES の所有者だけで持っていた会社（コネクト情報だけで約800社）が「担当なし」になって配られてしまうので、
//   先に server/mcownnb.js で BALES の所有者を kinbot の割り振り（assign_name）へ書き写し、書き写しが済んだときだけ入る。
//   スイッチが入っている間は、主のリスト（listKey）の BALES の所有者の列を「空」として読む（ほかのリストの所有者の列はそのまま）。
let _noBales = false, _noBalesKey = "";
export const ownNoBales = () => _noBales;
export const ownNoBalesKey = () => _noBalesKey;
export function setOwnNoBales(on, listKey = "") { _noBales = !!on && !!listKey; _noBalesKey = _noBales ? String(listKey) : ""; return _noBales; }
/**
 * 行の「BALES の所有者」の列を読む SQL。スイッチが入っていれば主のリストの行では空（NULL）。
 * 番号の引数（$3 など）は、使わなくなっても型が決まるように NULLIF で残す（使わない引数があると PostgreSQL が止まるため）
 * @param {string} a 表の別名（"r." か ""） @param {string} ref 列の名前を渡す引数（"$3" など）
 */
export const balesOwnSql = (a, ref) => (_noBales
  ? `(CASE WHEN ${a}list_key = '${_noBalesKey.replace(/'/g, "''")}' THEN NULLIF(${ref}::text, ${ref}::text) ELSE ${a}data->>${ref} END)`
  : `${a}data->>${ref}`);

// ---- 1社に持ち越し（hold）と渡し（handoff）が別の人を指すとき、どちらを担当にするか（1か所の決め）----
// 2026-12-14 福井さん「データの作り直し」段階2：会社に番号を付けると、同じ会社の行が1つにまとまり、
//   毎朝の補充で配った人（mochica_bales_hold）と、人が「かけるリストに追加」した人（mochica_bales_handoff）が食い違う会社が出る（本番で約1,396社）。
//   オーナーの答えがまだ無いので、既定は handoff（人が選んで足した方を、あとからの意思とみなす）。hold の人は消さず、履歴（history）として返す。
//   変えるときは、ここの既定か、設定 mcHoldHandoffPrefer（管理者の道具 mochicall_rebuild_check の ownerPrefer）を "hold" にする。ほかの場所で決めない。
export const HOLD_HANDOFF_DEFAULT = "handoff";
let _prefer = HOLD_HANDOFF_DEFAULT;
export const holdHandoffPrefer = () => _prefer;
export function setHoldHandoffPrefer(v) { _prefer = v === "hold" ? "hold" : "handoff"; return _prefer; }

/**
 * 1社の担当を、持ち越し（hold）と渡し（handoff）の記録から決める。
 * @param {{ holds?: {member:string, at?:any}[], handoffs?: {member:string, at?:any}[], prefer?: "handoff"|"hold" }} v
 * @returns {{ owner: string, from: "handoff"|"hold"|"", differ: boolean, history: string[] }}
 *   differ＝hold と handoff が別の人を指していた。history＝担当にしなかった側の人（消さずに残す）
 */
export function resolveCompanyOwner({ holds = [], handoffs = [], prefer = _prefer } = {}) {
  const ok = (arr) => arr.map((x) => ({ m: OwnerName.of(x && x.member), at: x && x.at ? new Date(x.at).getTime() || 0 : 0 })).filter((x) => !x.m.isNone);
  const H = ok(holds), D = ok(handoffs);
  // 同じ側に何人もいるときは、いちばん新しい記録の人
  const latest = (arr) => arr.reduce((best, x) => (!best || x.at > best.at ? x : best), null);
  const keys = (arr) => new Set(arr.map((x) => x.m.key));
  const hk = keys(H), dk = keys(D);
  const differ = H.length > 0 && D.length > 0 && ([...hk].some((k) => !dk.has(k)) || [...dk].some((k) => !hk.has(k)));
  const first = prefer === "hold" ? ["hold", H] : ["handoff", D], second = prefer === "hold" ? ["handoff", D] : ["hold", H];
  const [from, arr] = first[1].length ? first : second[1].length ? second : ["", []];
  const pick = latest(arr);
  const owner = pick ? pick.m.name : "";
  const other = from === "handoff" ? H : from === "hold" ? D : [];
  const history = [...new Set(other.map((x) => x.m.name).filter((nm) => OwnerName.of(nm).key !== OwnerName.of(owner).key))];
  return { owner, from, differ, history };
}
