// MOCHICALL 用のステージ（SF のリード状況 01〜99）の入口。なぜ：段・状況・かける判定の「寄せ」が mcstage・mccall・db.js・mcicp に散らばっていたため。
// 実装は mcstage.js（MOCHICALL 専用）をそのまま使う。kincall・kinbot 共通の stageBucket・KAKERU_STAGE_SQL は呼ばない・変えない。DB・通信なし。
import { LEAD_STAGES, normCode } from "./mcstage.js";

export class McStage {
  constructor(code) { this.code = code; Object.freeze(this); }
  /** 「01：新規」「LS:89 リサイクル」「アーカイブ」などから作る。決められない値は McStage.UNKNOWN（null にしない） */
  static parse(v) { const c = normCode(v); return c ? new McStage(c) : McStage.UNKNOWN; }
  get isKnown() { return this.code !== ""; }
  get name() { return LEAD_STAGES.find((s) => s.code === this.code)?.name ?? ""; }
  get isArchive() { return this.code === "99"; }
  get isRecycle() { return this.code === "89"; }
  /** かける対象の段（01〜04。コンバート・リサイクル・アーカイブは外す） */
  get isKakeru() { return ["01", "02", "03", "04"].includes(this.code); }
}
McStage.UNKNOWN = Object.freeze(new McStage(""));
