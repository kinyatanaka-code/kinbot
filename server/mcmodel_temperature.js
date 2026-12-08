// 温度（ホット度）の入口。なぜ：「3 以上ホット／2 ウォーム／それ以外コールド」の変換が mcflow・mcapo・mccall・画面に 5 か所あり、
// NULL の意味（A 扱い・未設定）も場所ごとに違ったため。level は 3/2/1、判定していないものは null（A 扱いにしない）。DB・通信なし。
export const TEMP_LABELS = { 3: "ホット", 2: "ウォーム", 1: "コールド" };
export const TEMP_ORDER = ["ホット", "ウォーム", "コールド"];

export class Temperature {
  constructor(level) { this.level = level; Object.freeze(this); }
  /** 保存してある数（hot 列）から作る。0・1・読めない値は、判定済みなら「コールド」、null/空は「未判定」 */
  static of(n) {
    if (n === null || n === undefined || n === "") return Temperature.UNKNOWN;
    const v = Number(n);
    if (!Number.isFinite(v)) return Temperature.UNKNOWN;
    return new Temperature(v >= 3 ? 3 : v === 2 ? 2 : 1);
  }
  get isJudged() { return this.level !== null; }
  /** 表示名。未判定は今までどおり「コールド」と出す（SQL の COALESCE(hot,0) と同じ） */
  get label() { return TEMP_LABELS[this.level ?? 1]; }
  get cls() { return this.level === 3 ? "hot" : this.level === 2 ? "warm" : "cold"; }
  get isHot() { return this.level === 3; }
}
Temperature.UNKNOWN = Object.freeze(new Temperature(null));
/** 今の各所の変換（hot >= 3 ? ホット : hot === 2 ? ウォーム : コールド）と同じ結果を返す。null/NaN は 0 と同じ＝コールド */
export const hotLabel = (n) => Temperature.of(n).label;
