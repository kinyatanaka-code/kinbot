// 電話番号の入口。なぜ：数字を取り出す書き方が 9 通り（mccall・mcmql・mccuts・mcbanok・db.js・画面）に散らばり、
// +81 や桁数の扱いが場所ごとに違っていたため。ここで1つにする。DB・通信なし。
//   digits … 数字だけ（全角→半角、+81 は 0 に）。9 桁未満は無効
//   key    … 重複の鍵（保存済みの mc_lead_keys と同じ形＝今の phoneKey と完全に同じ。変えると既存の鍵とずれるため変えない）
//   tail10 … 下 10 桁（照合用）。同じ数字の繰り返し（0000000000 など）は無効
export class PhoneNumber {
  constructor(digits) { this.digits = digits; Object.freeze(this); }
  static parse(v) {
    let d = String(v ?? "").normalize("NFKC").replace(/[^0-9]/g, "");
    if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2);
    return d ? new PhoneNumber(d) : PhoneNumber.NONE;
  }
  get isValid() { return this.digits.length >= 9; }
  get key() { return this.isValid ? this.digits : ""; }
  get tail10() {
    if (!this.isValid) return "";
    const t = this.digits.slice(-10);
    return /^(\d)\1+$/.test(t) ? "" : t;
  }
  /** フリーダイヤル（0120・0800）。発信先としては使えるが「本人の番号」ではない */
  get isFree() { return /^0(120|800)/.test(this.digits); }
  equals(o) { return !!o && this.tail10 !== "" && this.tail10 === o.tail10; }
  toString() { return this.digits; }
}
PhoneNumber.NONE = Object.freeze(new PhoneNumber(""));
export const phoneKeyOf = (v) => PhoneNumber.parse(v).key;
export const phoneTail10 = (v) => PhoneNumber.parse(v).tail10;
