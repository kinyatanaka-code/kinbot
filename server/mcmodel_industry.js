// 業種の入口。なぜ：業種を決める関数が mcindustry（寄せ）・mcseg（業界）・index.js や analyzer.js（AI）に分かれ、
// 戻り値の形も場面ごとに違ったため。ここでは「決まった／決まらない」を1つの形にそろえる。寄せの本体は mcindustry.js（AI は使わない）。DB・通信なし。
import { pickIndustry } from "./mcindustry.js";
import { gyokaiOf } from "./mcseg.js";

export class Industry {
  /**
   * @param {string} value SF の選択肢の値（決まらないときは ""）
   * @param {{how?: string, by?: string, word?: string, gyokai?: string, why?: string, cands?: string[]}} [meta]
   */
  constructor(value, meta = {}) { this.value = value; Object.assign(this, meta); Object.freeze(this); }
  get isDecided() { return this.value !== ""; }
  /** SF の選択肢 opts[{value,label}]、リードの言葉 cand、人が決めた分 fixes から寄せる（mcindustry.pickIndustry と同じ決まり） */
  static pick(opts, cand, fixes = {}, o = {}) {
    const r = pickIndustry(opts, cand, fixes, o);
    return new Industry(r.value || "", { how: r.how, by: r.by, word: r.word, gyokai: r.gyokai, why: r.why, cands: r.cands });
  }
  /** 言葉（や会社名）から業界の大分類を決める（決まらないときは ""） */
  static gyokai(word, company = "") { return gyokaiOf(word, company); }
  static of(value) { const v = String(value ?? "").trim(); return v ? new Industry(v, { how: "given" }) : Industry.UNKNOWN; }
}
Industry.UNKNOWN = Object.freeze(new Industry("", { how: "empty" }));
