// MOCHICA（SHOBO・MOCHICALL）の Gemini で使うモデルを決める（2026-12-22 福井さん「モデルを最新の最安モデルにしてください」）
//
// なぜここで決めるか：
//   gemini_failover.js は MOCHICA の呼び出しを、環境変数 SHOBO_GEMINI_MODEL のモデルにそろえて送る。何も入れないと gemini-3.5-flash で、
//   これは Google が受け付けを終えて gemini-3.6-flash に回している（入力0.75・出力3.75 USD／100万トークン。2027-01 から2倍）。
//   gemini_failover.js はみんなで使う作りなので変えず、MOCHICA だけが使うこの設定の「はじめの値」を入れる。DOC（kinbot・kincall・kinXs）のモデルは変わらない。
//
// なぜ gemini-3.5-flash-lite か（2026-12-22 に Google の値段表で確かめた）：
//   入力0.30・出力2.50 USD。音声・画像・Google 検索・JSON の形の指定が使え、終わる予定も出ていない。はじめから考える量が最小なので、出力の量も減る。
//   もっと安い 3.1-flash-lite は 2027-05 に終わる予定、2.5-flash-lite は1年以上前のモデルなので選ばない。
//
// 変えたいとき：Railway の SHOBO_GEMINI_MODEL にモデルの名前を入れる（そちらが先）。前の値段の高いほうに戻すなら gemini-3.6-flash。
export const MC_MODEL = "gemini-3.5-flash-lite";
const RETIRED = "gemini-3.5-flash";   // 受け付けを終えた前の既定。これが入っているときも新しい既定に替える（入れっぱなしで高いモデルに回るのを防ぐ）
export function applyMcModel(env = process.env) {
  const now = String(env.SHOBO_GEMINI_MODEL || "").trim();
  if (!now || now === RETIRED) env.SHOBO_GEMINI_MODEL = MC_MODEL;
  return env.SHOBO_GEMINI_MODEL;
}
applyMcModel();
