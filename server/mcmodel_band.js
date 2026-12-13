// 採用人数・従業員数の「帯」の入口。なぜ：同じ区切りが mcicp・mccuts・mctodayout・mcintent_media・db.js に別々に書かれていたため。
// 実装は mcicp.js にあったものをそのまま移した（結果は変えない）。mcicp.js はここを再エクスポートする。DB・通信なし。
import { nk as txt } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js

export const HIRE_BANDS = ["1〜2名", "3〜5名", "6〜10名", "11〜20名", "21〜50名", "51名以上"];
export const EMP_BANDS = ["1〜29人", "30〜99人", "100〜299人", "300〜999人", "1000人以上"];

export function hireBand(n) {
  if (!(n > 0)) return null;
  return n <= 2 ? "1〜2名" : n <= 5 ? "3〜5名" : n <= 10 ? "6〜10名" : n <= 20 ? "11〜20名" : n <= 50 ? "21〜50名" : "51名以上";
}
// 従業員数の書き方はいろいろ（「120名」「50～100人未満」「～50人未満」「1,200」「2020年設立・従業員50名」）。
//   2026-12-14 福井さん：前は文中の最初の数で帯を決めていたので、「2020年設立・従業員50名」を「1000人以上」にしていた。
//   使う数は、次のどれかに当たる数だけにする（年・資本金・電話番号・郵便番号など、「名」「人」の付かない数は使わない）：
//     ① 値が数だけ（「120」「約120名」「300人以上」）
//     ② 先頭の幅（「50～100人未満」「50-99名」→ 下の数）
//     ③ 「従業員」「社員数」などの語のあとの数（「名」「人」が付いたもの）
//     ④ 「名」「人」が付いた数（「～50人」「50人未満」のような上の数は除く）
//   どれにも当たらなければ数は無し（帯は「分からない」。調べ直しに回る）。
//   同じ決まりを SQL でも使う（empNumSql。切り口・充足率は DB で数えるため）。正規表現は JS と PostgreSQL の両方で同じに動く書き方だけを使う
export const EMP_MAX = 2000000;   // これより大きい数は人数ではない（数がつながってしまった値など）とみなす
const EMP_RE = {
  plain: "^(?:約|およそ)?([0-9]{1,8})(?:名|人)?(?:以上|程度|前後|超|強|位|くらい)?$",
  range1: "^(?:約|およそ)?([0-9]{1,8})(?:名|人)?[～-][0-9]{1,8}(?:名|人)",
  range2: "^(?:約|およそ)?([0-9]{1,8})(?:名|人)?～[0-9]{1,8}(?:未満|以下)?$",
  label: "(?:従業員|社員数|職員数|従業者数|正社員|スタッフ数)[^0-9]{0,12}([0-9]{1,8})(?:(?:名|人)?[～-][0-9]{1,8})?(?:名|人)(?!未満|以下)",
  //   ⑤ 「従業員数：50」のように「名」「人」が無くても、「従業員数」などの語のすぐ後の数は人数として読む（2026-12-14 福井さん。
  //      前の読み方では読めていた値が「分からない」に変わり、調べ直しに回っていたため）。語は「〜数」に限り、すぐ後の数だけを見る
  //      （「従業員の皆様へ3つの」のような文の数は拾わない）。年・円・％などが続く数は使わない
  //      SQL のそろえ方（empNormSql）は全角の「：」「（）」「％」「．」を半角にしないので、両方を書く（JS は NFKC で半角になる）
  label2: "(?:従業員数|社員数|職員数|従業者数|スタッフ数|正社員数)(?:[(（][^)）]{0,8}[)）])?[:：]?(?:約|単体|連結)?([0-9]{1,8})(?:[～-][0-9]{1,8})?(?![0-9]|年|円|万|億|月|日|%|％|歳|期|号|位|回|件|社|店|[.．]|[～-])",
  unit: "(?:^|[^0-9～.-])([0-9]{1,8})(?:名|人)(?!未満|以下)",
};
//   上の数だけの書き方（「～50人未満」「50人未満」）。下の数が無いので、上の数が30以下のときだけ「1〜29人」にできる
const EMP_UP = ["^～([0-9]{1,8})(?:名|人)?(?:未満|以下)?$", "^([0-9]{1,8})(?:名|人)?(?:未満|以下)$"];
//   label2 は unit より先に見る（「従業員数50（うちパート20名）」を 20 にしないため）
const EMP_ORDER = ["plain", "range1", "range2", "label", "label2", "unit"];
const EMP_JS = Object.fromEntries(EMP_ORDER.map((k) => [k, new RegExp(EMP_RE[k])]));
const EMP_UP_JS = EMP_UP.map((p) => new RegExp(p));
//   そろえ方：全角を半角に、波線は「～」、ダッシュは「-」、桁の「,」と空白は外す（SQL の empNormSql と同じ）
export const empNorm = (v) => String(v ?? "").normalize("NFKC").replace(/[〜~]/g, "～").replace(/[‐－]/g, "-").replace(/[,，\s]/g, "");
// { n: 人数（下の数）| null, up: 上の数だけの書き方の上の数 | null }
export function empParse(v) {
  const s = empNorm(v);
  if (!s) return { n: null, up: null };
  for (const k of EMP_ORDER) {
    const m = s.match(EMP_JS[k]);
    if (m) { const n = Number(m[1]); return { n: n >= 1 && n <= EMP_MAX ? n : null, up: null }; }
  }
  for (const re of EMP_UP_JS) { const m = s.match(re); if (m) { const u = Number(m[1]); return { n: null, up: u >= 1 ? u : null }; } }
  return { n: null, up: null };
}
export const empNum = (v) => empParse(v).n;
// SQL：x（文字の式）をそろえた文字。下の empNumSql・empUpSql には、これを1回だけ計算した列（例 x.t）を渡す
export const empNormSql = (x) => `regexp_replace(translate(COALESCE((${x})::text, ''), '０１２３４５６７８９，〜~－‐', '0123456789,～～--'), '[,\\s　]', '', 'g')`;
//   人数（下の数）。範囲外（0・200万より大きい）は NULL
export const empNumSql = (t) => `(SELECT CASE WHEN z.n BETWEEN 1 AND ${EMP_MAX} THEN z.n END FROM (SELECT (COALESCE(${EMP_ORDER.map((k) => `substring(${t} from '${EMP_RE[k]}')`).join(", ")}))::bigint AS n) z)`;
export const empUpSql = (t) => `(COALESCE(${EMP_UP.map((p) => `substring(${t} from '${p}')`).join(", ")}))::bigint`;
//   帯（EMP_BANDS か NULL）。empBand と同じ決まり
export const empBandSql = (t) => `(SELECT CASE WHEN e.n > 0 THEN (CASE WHEN e.n < 30 THEN '1〜29人' WHEN e.n < 100 THEN '30〜99人' WHEN e.n < 300 THEN '100〜299人' WHEN e.n < 1000 THEN '300〜999人' ELSE '1000人以上' END)
    WHEN e.up BETWEEN 1 AND 30 THEN '1〜29人' END FROM (SELECT ${empNumSql(t)} AS n, ${empUpSql(t)} AS up) e)`;
export function empBand(v) {
  const { n, up } = empParse(v);
  const lo = n != null ? n : up != null && up <= 30 ? 1 : null;
  if (!(lo > 0)) return null;
  return lo < 30 ? "1〜29人" : lo < 100 ? "30〜99人" : lo < 300 ? "100〜299人" : lo < 1000 ? "300〜999人" : "1000人以上";
}
// 99名以下か。true＝99名以下・false＝100名以上・null＝分からない（分からない会社は外さない）
//   幅の書き方（「10～50人」「～50人未満」）は上の数で見る。それ以外の数は empParse と同じ決まりで読む（「2020年設立・従業員50名」→ 50）
export function empSmall99(v) {
  const s = txt(v).replace(/[〜~]/g, "~").replace(/[,，\s]/g, "");
  if (!s || /不明|^-+$/.test(s)) return null;
  const u = s.match(/^(\d*)~(\d+)[人名]?未満$/);
  if (u) return Number(u[2]) <= 100;
  const r = s.match(/^(\d+)~(\d+)[人名]?$/);
  if (r && Number(r[2]) <= 99) return true;
  const { n, up } = empParse(v);
  if (n == null) return up != null && up <= 100 ? true : null;   // 「50人未満」
  if (n <= 99 && /以上|超|~/.test(s)) return null;
  return n <= 99;
}
