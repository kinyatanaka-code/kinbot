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
export const resolveOwner = ({ assign, handoff, bales } = {}) => assignedName(assign) || String(handoff || "").trim() || String(bales || "").trim();
