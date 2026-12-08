// リスト管理の行の鍵（リスト鍵＋行鍵）。なぜ：`リスト|行` の文字列連結が mcflow・mctodaymix などに散らばり、
// 行鍵に "|" が入ると割れてしまうため。ここを通せば往復しても同じ値に戻る。DB・通信なし。
export class RowKey {
  constructor(listKey, rowKey) { this.listKey = listKey; this.rowKey = rowKey; Object.freeze(this); }
  static of(listKey, rowKey) {
    const l = String(listKey ?? ""), k = String(rowKey ?? "");
    if (!l || !k) return null;
    return new RowKey(l, k);
  }
  /** 行鍵に "|" や "%" が入っていても割れないように符号化して連結する */
  toString() { const e = (s) => s.replace(/%/g, "%25").replace(/\|/g, "%7C"); return `${e(this.listKey)}|${e(this.rowKey)}`; }
  static parse(s) {
    const i = String(s ?? "").indexOf("|");
    if (i < 0) return null;
    const d = (x) => x.replace(/%7C/g, "|").replace(/%25/g, "%");
    return RowKey.of(d(s.slice(0, i)), d(s.slice(i + 1)));
  }
  equals(o) { return !!o && o.listKey === this.listKey && o.rowKey === this.rowKey; }
}
