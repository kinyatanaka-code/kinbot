// mcats_sfpick.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/sf-picklist.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * 判定結果 → Salesforce の「利用中ATS」(ATS__c・選択リスト) に入れる値（または「書かない」）。
 *
 * ASUMO には無い。ASUMO observe.ts の出荷の規律（ats.vendor は新卒証拠ゲートが確定のときだけ、
 * ats.entryType は未導入と言い切れたときだけ）を、SF の選択リストの語彙に写したもの。
 *
 * ── なぜ「書かない」を多めに倒すか ────────────────────────────────
 * SF の値は営業がそのまま信じて架電の入口にする。間違った値は空欄より悪い:
 *   - 中途のHRMOSを「HRMOS」と書く → リプレイス提案で空振り（旧ロジックの適合率45.7%の原因）
 *   - ATSの疑いがある会社を「無し」と書く → 未導入向けトークで空振り
 * 空欄は「分からない」を表すので、確定と言い切れないものは1件も書かない。
 * 選択リストに無い値を送ると SF 側で弾かれる（または制限なし選択リストだと値が増殖する）ので、
 * 出す値は SF_ATS_PICKLIST の中だけに閉じる（テストで固定）。
 */



import { GRADE } from "./mcats_scope.js";
import { entryShippable } from "./mcats_observe.js";

/** vendor.ts の REGISTRY の id → ATS__c の選択肢。ここに無い kind=ats は「その他」。 */
export const SF_ATS_BY_VENDOR_ID = {
  kanrikun: "採用一括かんりくん",
  aol: "AOL",
  hrmos: "HRMOS",
  iweb: "i-web",
  sonar: "sonarATS",
  jobcan: "ジョブカン",
  herp: "HERP",
  mochica: "MOCHICA",
  e2r: "e2Rプロ",
  "caritas-contact": "キャリタスContact",
  "line-saiyo-connect": "LINE採用コネクト",
};
export const SF_ATS_OTHER = "その他";
export const SF_ATS_MEDIA = "母集団形成の媒体で管理";
export const SF_ATS_NONE = "無し";

/** このモジュールが出しうる値の全部（これ以外は出さない）。 */
export const SF_ATS_PICKLIST = [...Object.values(SF_ATS_BY_VENDOR_ID), SF_ATS_OTHER, SF_ATS_MEDIA, SF_ATS_NONE];

/** 未導入の動線の型 → 選択肢。ats_vendor / none は未導入と言い切れないので載せない。 */
const ENTRY_TO_SF = {
  media_only: SF_ATS_MEDIA,
  google_form: SF_ATS_NONE,
  mail_direct: SF_ATS_NONE,
  phone_only: SF_ATS_NONE,
  pdf_download: SF_ATS_NONE,
  // own_form（自社サイト内の応募フォーム）・generic_form（汎用フォーム）は「無し」と書かない。
  // 2026-11-19 の実測（SF に値のある60社）で、SF が「採用一括かんりくん」の会社を own_form＝「無し」と判定した。
  // 自社フォームの先や別ページで ATS に渡している会社を見落とすため。迷うものは空のまま（書かない）に倒す。
};


















const skip = (reason, evidenceUrl = null) => ({ value: null, reason, evidenceUrl });

/** ATSの候補（要確認・中途用など）を1つでも掴んでいるか。掴んでいる会社は「無し」「媒体で管理」にしない。 */
function atsCandidates(ats) {
  const names = new Set();
  for (const g of Array.isArray(ats.graded) ? ats.graded : []) if (g?.ref?.det?.name) names.add(g.ref.det.name);
  if (ats.chutoAts) names.add(ats.chutoAts);
  if (ats.reviewAts) names.add(ats.reviewAts);
  return [...names];
}

/**
 * 判定結果 → ATS__c の値。**入力が壊れていても例外は投げない**（書かない＋理由を返す）。
 *
 * 判定順:
 *   1) 新卒証拠ゲートが確定 → ベンダーの選択肢（対応が無い ATS は「その他」）
 *   2) ATSの候補が1つでもある（要確認・中途用・新卒採用なしでも参照あり）→ 書かない
 *   3) 動線が「未導入」と言い切れた → 媒体のみは「母集団形成の媒体で管理」、手作業の動線は「無し」
 *   4) それ以外（要確認・不明・取得失敗）→ 書かない
 */
export function toSfAtsValue(input) {
  const ats = input?.ats;
  if (!ats || typeof ats !== "object" || typeof ats.grade !== "string") return skip("ATSの判定結果が無い（入力が壊れている）＝書かない");

  // 1) 確定（ここが ATS 名を出す唯一の経路）
  if (ats.grade === GRADE.CONFIRMED && ats.confirmed) {
    const det = ats.confirmed;
    if (det.kind !== "ats") return skip(`確定した参照がATSではない（${det.name}・${det.kindLabel}）＝書かない`, ats.atsUrl || null);
    const value = SF_ATS_BY_VENDOR_ID[det.id] ?? SF_ATS_OTHER;
    const years = Array.isArray(ats.years) && ats.years.length ? `・${ats.years.map((y) => y + "卒").join("/")}` : "";
    const other = value === SF_ATS_OTHER ? `（選択肢に無いATS: ${det.name}）` : "";
    return { value, reason: `新卒で${det.name}を使っている証拠を確認${years}${other}：${ats.reason}`, evidenceUrl: ats.atsUrl || det.url || null };
  }

  // 2) ATSの候補を掴んでいる会社は、動線が手作業に見えても「無し」と言い切らない（ASUMO observe.ts の規律）
  const cands = atsCandidates(ats);
  if (cands.length) {
    return skip(`ATSの候補あり（${cands.join("・")}：${ats.grade}・${ats.reason}）＝新卒で使っているかが確定しないので書かない`, ats.atsUrl || null);
  }

  // 3) 動線が未導入と言い切れたときだけ
  const entry = input?.entry;
  if (!entry || typeof entry !== "object") {
    return skip(`新卒ATSが確定せず（${ats.grade}${ats.reason ? `：${ats.reason}` : ""}${ats.trail ? `／${ats.trail}` : ""}）、エントリー動線も未判定＝書かない`);
  }
  if (!entryShippable(ats, entry)) {
    const why = entry.ATS判定 === "導入済"
      ? `外部ベンダーへの導線あり（${entry.ベンダー || "名称未特定"}）だが新卒で使っているかは未確認`
      : `エントリー動線が${entry.ATS判定}`;
    return skip(`新卒ATSが確定せず（${ats.grade}）、${why}＝書かない${entry.根拠 ? `：${entry.根拠}` : ""}`.slice(0, 500));
  }
  const value = ENTRY_TO_SF[entry.entry_type];
  if (!value) return skip(`動線の型（${entry.entry_type}）が未導入の選択肢に当たらない＝書かない`);
  return {
    value,
    reason: `ATSの参照なし・エントリー動線が未導入（${entry.entry_type}・確度${entry.確度}）：${entry.根拠}`.slice(0, 500),
    evidenceUrl: input?.entryPageUrl || null,
  };
}
