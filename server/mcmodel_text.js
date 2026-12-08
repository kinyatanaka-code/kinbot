// 文字をそろえる共通の入口。なぜ：「全角半角をそろえて空白をつめる」「数字だけにする」が 10 数か所に同じ本体で複製されていたため。DB・通信なし。
/** 全角半角をそろえ（NFKC）、空白の連なりを1つにして前後を切る。null は "" */
export const nk = (v) => String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
/** 数字だけを取り出す（全角→半角）。null・0・"" は "" */
export const digitsOnly = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");
