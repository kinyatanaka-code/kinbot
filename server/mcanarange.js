// リスト管理の「分析」の期間の受け方（2026-12-25 福井さん「期間とグループの欄を1つに」）。
//   施策・人・会社の属性が同じ欄の同じ日付で頼んでくるので、確かめ方も1つにして、同じ期間なら数がそろうようにする
//   （前は server/mclistana.js の中にあった。中身は変えていない）。
import { jstDay as ymdJst } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
export const LISTANA_DAYS = 90;
// 期間を区切る（2026-12-10 福井さん「リスト分析の画面で期間を区切って分析できるように」）。
//   長すぎると1回の集計が重くなるので、1年（366日）まで。日付は日本時間の「その日の0時〜最後の日の24時」で数える。
export const LISTANA_MAX_DAYS = 366;
export const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00+09:00`);
// 画面から来た from/to を確かめる。無いときは「今日までの直近90日」。おかしな値は理由を返す（画面にそのまま出す）
export function listanaRange(from, to, now = Date.now()) {
  const re = /^\d{4}-\d{2}-\d{2}$/, today = ymdJst(now);
  if (!from && !to) return { from: ymdJst(now - (LISTANA_DAYS - 1) * 864e5), to: today, days: LISTANA_DAYS };
  if (!re.test(from || "") || !re.test(to || "") || Number.isNaN(dayMs(from)) || Number.isNaN(dayMs(to)) || ymdJst(dayMs(from)) !== from || ymdJst(dayMs(to)) !== to)
    return { error: "期間の日付が読めません。開始日と終了日を選び直してください。" };
  if (to > today) to = today;
  if (from > to) return { error: "開始日が終了日より後になっています。日付を入れ替えてください。" };
  const days = Math.round((dayMs(to) - dayMs(from)) / 864e5) + 1;
  if (days > LISTANA_MAX_DAYS) return { error: `期間が長すぎます（${days}日）。重くなるので${LISTANA_MAX_DAYS}日までにしてください。` };
  return { from, to, days };
}
