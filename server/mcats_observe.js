// mcats_observe.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/observe.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * 既に読んだページから「新卒ATS」と「エントリー動線」を判定する（純関数・取得しない）。
 *
 * 移植元: ASUMO `lib/ats/observe.ts` の observeAtsAndLine / entryShippable。
 * 公式LINEの判定（line-official.ts）と company_attributes の行づくり（FactAttribute）は移していない。
 * kinbot for MOCHICA で要るのは Salesforce の「利用中ATS」だけで、書き込む値は sf-picklist.ts が決めるため。
 *
 * ── 出荷の規律（ASUMO から持ち込んだ本体。sf-picklist.ts もこれに従う） ──────────────
 *   - ATS名は新卒証拠ゲートが「確定」を出したときだけ使う（scope.ts gradeEvidence）。
 *     旧ロジック「ホスト検出＝導入済み」は適合率45.7%。本文マーカーだけ（確度0.6）は絶対に確定にしない。
 *   - 動線は「未導入」と言い切れたときだけ使う。新卒ATSが確定・要確認の会社には使わない
 *     ——ATSの証拠がある会社を「未導入」と出すと架電が空振りする。
 *   - 求人媒体のページ（マイナビ等）は読まない。媒体自身の導線を企業のものとして拾うため。
 */

const FINGERPRINTS_JSON = {"version":0,"generatedAt":"","importedAt":"2026-09-24","source":{"repo":"saiyo_tantousha_poc","commit":"eb2a6401f2ead6b89c594cfadf62cd4d5cfcc352","artifact":"data/ats-fingerprints.json","generator":"src/learn-ats-fingerprints.js (npm run ats:learn / ats:learn:ledger)"},"note":"poc eb2a6401 の時点で data/ats-fingerprints.json は未生成（ファイルが存在しない。data/** は git 管理外で、手元にも ats-status.json 台帳も無い）。持ち込める成果物が無いので空辞書で出荷する。空辞書は poc probe-ats.js の loadDict() が辞書不在時に返す既定と同じ挙動＝辞書に無い外部ホストはすべて『要確認』で止まり、未導入と誤って言い切らない。poc で ats:learn を回して辞書ができたら、hosts/scripts をこのファイルへ丸ごと差し替え、version を上げ、generatedAt と source.commit を更新する。","hosts":{},"scripts":{}};   // 元は fingerprints.json（poc の指紋辞書。現状は空）
import { detectEntryOnPage, isMediaHost, summarizeAts, TYPE_RANK } from "./mcats_detect.js";
import { scanFromPages } from "./mcats_scan.js";
import { GRADE } from "./mcats_scope.js";

/** 指紋辞書（poc の成果物。バージョン・生成日・出所コミットつき）。 */

export const FINGERPRINTS = FINGERPRINTS_JSON;

/** 読んだページ。role は top / recruit / outline / media。 */

const ROLE_OF = { top: "トップ", recruit: "採用", outline: "会社概要" };

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * 主動線を見つけたページ。summarizeAts は判定だけを返すので、同じ型の証跡のうち
 * 文脈つき・強いものを選び直す（判定には使わない。根拠URLとして見せるだけ）。
 */
function entryPageOf(signals, entry) {
  const same = signals.filter((s) => s.entry_type === entry.entry_type);
  same.sort((a, b) => Number(b.entry_ctx) - Number(a.entry_ctx) || b.level - a.level || (TYPE_RANK[b.entry_type] ?? 0) - (TYPE_RANK[a.entry_type] ?? 0));
  return same[0]?.pageUrl ?? "";
}

/**
 * ページ群から新卒ATSとエントリー動線を判定する。
 * `ats` を渡せばそれを使う（scanCompany が応募画面まで読んだ結果）。無ければ pages から判定する
 * （読み直しだけ＝応募画面の本文は確かめない。取りこぼしは増えるが誤って確定にはしない）。
 */
export function observeAts(input

) {
  const dict = input.dict === undefined ? FINGERPRINTS : input.dict;
  const pages = Array.isArray(input.pages) ? input.pages : [];
  // 媒体ページは読まない（媒体のUIを企業の動線として拾わない。poc probe-line も同じ）
  const own = pages.filter((p) => p && typeof p.html === "string" && p.html && p.role !== "media" && !isMediaHost(hostOf(p.url)));
  // ATS・動線は トップ→採用ページ の順（poc の巡回順）。会社概要は ATS の導線を持たない
  const recruitSide = own.filter((p) => p.role === "top" || p.role === "recruit")
    .sort((a, b) => (a.role === "top" ? 0 : 1) - (b.role === "top" ? 0 : 1));

  const ats = input.ats ?? scanFromPages(recruitSide.map((p) => ({ url: p.url, html: p.html })), { now: input.now });

  const signals = [];
  for (const p of recruitSide) {
    signals.push(...detectEntryOnPage(p.html, { pageUrl: p.url, pageRole: ROLE_OF[p.role] ?? "", dict }).signals);
  }
  const entry = summarizeAts(signals, {
    pagesOk: recruitSide.length,
    recruitFound: recruitSide.some((p) => p.role === "recruit"),
  });

  return {
    ats,
    entry,
    entryPageUrl: entry.entry_type === "none" ? "" : entryPageOf(signals, entry),
    pagesRead: own.length,
    basis: `読込済み${own.length}ページを再読（追加取得なし）: ${own.map((p) => p.url).join(" / ")}`.slice(0, 180),
  };
}

/**
 * 動線を使ってよいか。**「未導入」と言い切れたときだけ**（poc でもリストに使うのは未導入だけ）。
 * 「導入済」（自前辞書で確定したベンダー行き）は新卒か中途かを見ていないので使わない。
 * 新卒ATSが確定・要確認の会社には「未導入」も使わない（ATSの証拠がある会社を未導入と出さない）。
 * ASUMO observe.ts と同じ規則。Salesforce に書くときはさらに sf-picklist.ts が「ATSの候補が1つでもあれば書かない」を足す。
 */
export function entryShippable(ats, entry) {
  if (entry.ATS判定 !== "未導入") return false;
  return ats.grade !== GRADE.CONFIRMED && ats.grade !== GRADE.REVIEW;
}
