// 日本時間（JST）の日付を作る入口。なぜ：+9時間の手計算が mcmql・mcflow・mctodayout に散らばっていて、
// 書き方が2通り（手計算と Intl）あったため。日付の決まりはここだけにする。DB・通信なし。
const JST_MS = 9 * 3600e3;

export class JstDate {
  /** @param {string} ymd "YYYY-MM-DD" */
  constructor(ymd) { this.ymd = ymd; Object.freeze(this); }
  /** 時刻（ミリ秒・Date・文字列）から JST の日付を作る。読めない値は null（0 にしない） */
  static fromMs(t) {
    const ms = t instanceof Date ? t.getTime() : typeof t === "number" ? t : Date.parse(String(t ?? ""));
    if (!Number.isFinite(ms)) return null;
    return new JstDate(new Date(ms + JST_MS).toISOString().slice(0, 10));
  }
  static today(now = Date.now()) { return JstDate.fromMs(now); }
  toString() { return this.ymd; }
}
/** 文字列だけ欲しいとき（既存コードの jstYmd と同じ形）。読めない値は "" */
export const jstYmd = (t) => JstDate.fromMs(t)?.ymd ?? "";
