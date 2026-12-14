// MOCHICALL：過去の架電履歴を見せないリストの決まり（2026-12-01 福井さん・第6段「架電履歴を見せないリスト」）
//
// もとの作り（2026-11-25）：mc_call_lists.hide_history を付けたリストは、架電画面の「これまで」をかける本人の記録だけにする。
//   前の人の記録に引っぱられずにかけるため（kincall の「履歴を見せないリスト」と同じ考え方。kincall の設定とは別に持つ）。
//
// 確かめて足りなかった所（ここで決まりを1か所にまとめた。くわしくは dev/mchistory-rules.md）：
//   ① 管理者には見える       … 前は管理者にも伏せていて、管理者が記録の中身を確かめられなかった
//   ② 伏せる相手を選べる     … 全員に伏せる（all）／インターンだけに伏せる（intern。社員・FS には見える＝新人向け）
//   ③ アポの担当 FS は録音を聞ける … 伏せたリストでも、アポを渡された FS が商談の前に通話を聞けないと困る
//   ④ 録音のリンク（予定・SF に載せる /api/mccall/logs/:id/rec）にも同じ決まりを効かせる（前は確かめずに開けた）
//   ⑤ 担当者の印象（mcimp.js）も「前の人の記録」なので、伏せる相手には自分が付けた印象だけを出す
//   変えないもの：前回の結果・日時、受付で聞けた担当者名・直通・いる時間、ヒアリングで聞けた値は事実なのでそのまま出す（かけるのに要る）。
//                 切り替えは管理者だけ。伏せても記録は消えない（見せるに戻せば全部出る）。
export const BLIND_SCOPES = { all: "全員に伏せる", intern: "インターンだけに伏せる" };
export const blindScope = (v) => (v === "intern" ? "intern" : "all");

export async function ensureBlind(q) {
  // 伏せる相手（all＝全員・intern＝インターンだけ）。いまある伏せたリストは今までどおり全員に伏せる
  await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS hide_scope TEXT NOT NULL DEFAULT 'all'`);
}
// このリストの履歴を、この人に伏せるか。list：{ hide_history, hide_scope }／viewer：{ admin, intern, person }
//   person＝人ごとに「過去の履歴を伏せる」と決めた人（2026-12-09 福井さん「小賀坂さんの MOCHICALL には架電履歴を出さない。kincall 準拠で」）。
//   リストの設定に関係なく、どのリストでも伏せる（伏せ方・見えるものはリストで伏せたときと同じ）。決めるのは管理者（mcprefs.js）
export function blindOn(list, viewer = {}) {
  if (viewer.admin) return false;
  if (viewer.person) return true;
  if (!list || !list.hide_history) return false;
  if (blindScope(list.hide_scope) === "intern") return !!viewer.intern;
  return true;
}
// 録音・文字起こしを開いてよいか。伏せる相手でも、かけた本人と、そのアポの担当 FS は開ける
export function recAllowed({ blind = false, caller = "", fsEmail = "", u = "" } = {}) {
  if (!blind) return true;
  const me = String(u || "").toLowerCase();
  return !!me && (String(caller || "").toLowerCase() === me || String(fsEmail || "").toLowerCase() === me);
}
// 画面の言い方（リストの今の設定）
export function blindLabel(list) {
  if (!list || !list.hide_history) return "見せる";
  return blindScope(list.hide_scope) === "intern" ? "インターンだけに伏せる" : "全員に伏せる";
}
