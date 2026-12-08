// リード元の入口。なぜ：リード元の決め方が mcleadsrc・mcmql・mcseg・index.js に分かれ、空の扱いも場所ごとに違ったため。
// 寄せの本体は mcleadsrc.js（MOCHICALL 専用）をそのまま使う。DB・通信なし。
import { DEFAULT_SOURCE, isBlankSource, srcKey, resolveSource, sourceIndex, launchSource } from "./mcleadsrc.js";
export { DEFAULT_SOURCE, isBlankSource, srcKey, resolveSource, sourceIndex, launchSource };

/** 空のリード元の表示名（集計・画面用）。※mcmql.js の「（なし）」は「SF のリードがあるのに元が空＝実績ゼロ帯」という判定の意味なので、表示名とは別物として残す */
export const BLANK_SOURCE_LABEL = "（未記録）";

export class LeadSource {
  constructor(value) { this.value = value; Object.freeze(this); }
  /** 言葉 1 つから作る。空・「なし」「無し」「未設定」などは LeadSource.BLANK */
  static of(v) { return isBlankSource(v) ? LeadSource.BLANK : new LeadSource(String(v).normalize("NFKC").replace(/\s+/g, " ").trim()); }
  get isBlank() { return this.value === ""; }
  get label() { return this.isBlank ? BLANK_SOURCE_LABEL : this.value; }
}
LeadSource.BLANK = Object.freeze(new LeadSource(""));

/** SF のリードと結びついているのに、リード元が空のときの名前。「実績ゼロ帯」の判定に使う意味（表示名の「（未記録）」＝元を記録していない、とは別物）。名前を変えると mcmql の ZERO_SOURCES の判定が変わる */
export const SF_EMPTY_SOURCE = "（なし）";
