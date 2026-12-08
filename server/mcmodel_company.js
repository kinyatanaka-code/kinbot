// 会社名の入口。なぜ：会社名を比べる形が 4 系統（companyKey・ckeyOf・normCompanyKey・インライン）あり、全角半角や法人格で結果がずれていたため。
// key は今の companyKey と完全に同じ（保存済みの重複の鍵 mc_lead_keys と同じ形を保つため。変えると既存の鍵とずれて同じ会社が入ってしまう）。
// kincall・kinbot と共通の db.js の normCompanyKey は使わない・変えない。DB・通信なし。
const LEGAL = /株式会社|有限会社|合同会社|合資会社|合名会社|\(株\)|\(有\)|\(同\)|㈱|㈲/g;
const SYMBOLS = /[\s・,.、。'"「」()（）\-ー‐]/g;

export class CompanyName {
  constructor(raw, key) { this.raw = raw; this.key = key; Object.freeze(this); }
  static of(v) {
    const raw = String(v ?? "");
    const key = raw.normalize("NFKC").toLowerCase().replace(LEGAL, "").replace(SYMBOLS, "");
    return new CompanyName(raw, key);
  }
  /** 重複の判定に使えるか（2 文字未満は鍵にしない＝別の会社を止めないため） */
  get isUsable() { return this.key.length >= 2; }
  same(o) { const b = o instanceof CompanyName ? o : CompanyName.of(o); return this.isUsable && this.key === b.key; }
  toString() { return this.raw; }
}
export const companyKeyOf = (v) => CompanyName.of(v).key;
