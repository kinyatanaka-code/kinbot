// リードの流れの判定（2026-11-29 福井さん「流れの段4〜6と、絞った集合の割り振りを本番に」）
//
// 流れ：全件統合（生データ）→ 架けるリスト → ICP スコア B 以上 → アポ獲得条件 → 割り振り済み
//   2026-11-30 福井さん「MQL・かけられる・ICP 適合を分ける意味を感じない。まとめて架けるリストに。条件は切り口で直せて、3つのミックス」：
//   前の段2（MQL）・段3（かけられる）・段4（ICP 該当）の外す条件を、1つの「架けるリスト」の条件にまとめた（KAKE_RULES）。
//   どれで落ちても st＝1（架けるリストの外）にする。通った会社は今までどおり st＝4 以上なので、段の番号を読むほかの場所
//   （今日の100件・割り振り・保存したグループ）は番号を変えずにそのまま動く
//   以下の「段4」「段5」「段6」は mc_flow_rows.st の番号（画面では 段2〜4 と見せる）
//   段4 ICP 該当   … 売れる相手の形に入っているか。外す条件だけ（公務／採用1〜2名／従業員30人未満／新卒・高卒の採用が無い）。
//                    分からない（不明）はまだ外さない（データが足りないだけの会社を落とさないため）
//   段5 ICP スコア … 「誰が良い客か」を静的な属性だけで点にする（時期とインテントは混ぜない＝ASUMO と同じ考え方。
//                    「今かけるべきか」はアポ獲得条件とアポ確率の役目）。A＝70点〜・B＝50〜69点・C＝30〜49点・D＝〜29点
//   段6 アポ獲得条件 … 管理者が SQL の形で書く「今かける理由」。DB には流さず、ここで1件ずつ判定する（安全な読み取り器）
// アポ確率（mcapo.js）とは別の軸。並び順はアポ確率のまま（ICP は「入れる枠」を決めるだけ）。
// 重みは SF のコンバート率の差から置いた仮の値（デモの報告 4章）。管理者が画面で直せる（mc_flow_cfg に保存）。
// DB も通信も使わない関数だけにして、node で直接試せるようにしている（dev/mcicp_check.mjs）。

import { normCode } from "./mcstage.js";
import { RECENT_DAYS, OUT_DAYS } from "./mccallable.js";   // 「最近かけた」の日数は1つだけ（2026-12-14 福井さん「かけるリストをすべて一つの定義で」。今日の分・配るも同じ数）   // リードの状況の番号（「アーカイブ」「LS:99」などをそろえる。DB・通信なし）

import { nk as txt } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const firstNum = (v) => { const m = txt(v).replace(/[,，]/g, "").match(/\d+/); return m ? Number(m[0]) : null; };

// ---- 属性の帯 ----
// 実装は server/mcmodel_band.js に移した（結果は前と同じ。従業員数・採用人数の帯の決まりを1か所にするため）
import { HIRE_BANDS, EMP_BANDS, hireBand, empBand, empSmall99 } from "./mcmodel_band.js";
export { HIRE_BANDS, EMP_BANDS, hireBand, empBand, empSmall99 };
// SF のリードの状況が「99：アーカイブ」（今後かけない）か。「アーカイブ」「99：アーカイブ」「LS:99」「99_trashlead」のどれでも true
export const sfArchived = (v) => normCode(v) === "99";
// 「かける」に出さない理由（出すときは ""）。DB を使わずに試せるよう、ここに置く（dev/mcqueue_gate_test.mjs）。
//   r＝「かける」の候補の1行（emp_t＝元の行の従業員数・emp_r＝企業調査の従業員数・st_sf＝SF のリードの状況・st_b＝BALES の行に控えた SF のリードの状況）
//   ・キャリミキ（別の商材）のリストと、顧客リスト（CS がかける今のお客さま）は外さない
//   ・"arch"（2026-12-02 困ったボタン「リード状況アーカイブが出てくる」）：今日かけるリストの人だけ、SF のリードの状況がアーカイブの会社を出さない。
//     今日かけるリストは作るときにアーカイブを外している（db.js bCanCall・2026-11-23 田中さん）が、BALES からの引き継ぎ・掛け直し・
//     作ったあとでアーカイブになった会社はそこを通らずに出ていた。SF の状況は夜に読み直した値（st_sf）を先に見て、無ければ BALES の行の値（st_b）。
//     今日かけるリストを使っていない人の「かける」は今までどおり（オーナー決定 11/23「アーカイブを理由に MQL で外さない」）
//   ・"emp"（2026-11-30）：従業員数99名以下。元の行の人数を先に見て、無ければ企業調査の人数。どちらも分からない会社は出す。
//     本人が時刻を決めた掛け直し（相手と約束したもの＝next_why が human）は外さない
export function queueOut(r, { careermixer = false, today = false, human = "" } = {}) {
  if (careermixer || r.src === "cust") return "";
  //   fpass＝流れが「売れる形がはっきりしているので、アーカイブでもかける」と判定した会社（2026-12-15 福井さん。strongOk）は出す
  if (today && !r.fpass && sfArchived(r.st_sf || r.st_b)) return "arch";
  if (r.next_at && human && r.next_why === human) return "";
  const b = empSmall99(r.emp_t);
  return (b != null ? b : empSmall99(r.emp_r) === true) ? "emp" : "";
}
// 採用区分（「条件で割り振る」の採用区分 SEG_DIMS.segments と同じ言葉で見る）。何も分からなければ null（＝不明）
export function needsOf(text, mynaviListed) {
  const t = txt(text), out = [];
  if (/新卒|大卒|大学|卒業予定|[0-9]{2}卒/.test(t) || mynaviListed) out.push("新卒");
  if (/高卒|高校/.test(t)) out.push("高卒");
  if (/中途|経験者|キャリア|転職/.test(t)) out.push("中途");
  if (/パート|アルバイト/.test(t)) out.push("パート・アルバイト");
  return out.length ? out : null;
}

// ICP に使う属性を1つの形にそろえる。r：
//   { gyokai, source, hires(数), empText, needText, mynavi("listed"|"none"|…), ma(数) }
export function icpAttrs(r = {}) {
  const mn = r.mynavi === "listed" ? "掲載あり" : r.mynavi === "none" || r.mynavi === "notfound" ? "掲載なし" : null;
  const ma = Number(r.ma);
  return {
    industry: txt(r.gyokai) && r.gyokai !== "不明" ? txt(r.gyokai) : null,
    source: txt(r.source) || null,
    hires: hireBand(Number(r.hires)),
    hiresN: Number(r.hires) > 0 ? Number(r.hires) : null,   // 採用目標の人数そのもの（架けるリストの「採用目標が少ない」で、管理者が決めた人数と比べる。2026-12-09）
    emp: empBand(r.empText),
    needs: needsOf(r.needText, mn === "掲載あり"),
    mynavi: mn,
    ma: Number.isFinite(ma) && r.ma != null && r.ma !== "" ? ma : null,
  };
}

// 採用人数をどの数で見るか（かけるリストの「採用目標が少ない」）。
//   架電で聞いた採用目標（heard）があれば、それがいちばん確か（本人の言葉）なのでそれだけを見る。
//   無ければ、ほかの出どころ（SF の採用人数・企業調査・マイナビの採用予定人数・Web 調べ・夜の従業員数と採用人数の調べ・BALES の列）の
//   いちばん小さい数で見る。2026-12-15 福井さん「小賀坂さんのかけるリストに採用人数1〜2名が混じっていた」：
//   前は企業調査・マイナビ・BALES の列の「最初に見つかった1つ」しか見ておらず、夜の調べ（mc_size）や SF の採用人数で
//   1〜2名と分かっている会社が「分からない」として通っていた（画面の採用人数は全部の出どころを見るので、1〜2名と出ていた）。
//   どれか1つでも少ないと言っていれば外す（従業員数の 2026-12-14 の決めと同じ向き）
export function hiresRead(heard, ...others) {
  const h = Number(heard);
  if (Number.isFinite(h) && h > 0) return h;
  const ns = others.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return ns.length ? Math.min(...ns) : null;
}

import { MQL_WHY } from "./mcmql.js";

// ---- 管理者が直せる設定（既定値） ----
//   out：段4で外す条件のオン・オフ。w：段5の点（k＝属性、v＝値、pts＝点。source・industry は「値を含む」、ほかは同じ値）。
//   base：土台の点。band：A・B・C の下限。cond：段6のアポ獲得条件（SQL の形）
export const OUT_RULES = [
  { k: "kobu", label: "公務（官公庁）" },
  { k: "hires12", label: "採用1〜2名" },
  { k: "emp30", label: "従業員30人未満" },
  { k: "noNewgrad", label: "新卒・高卒の採用が無い（中途・パートだけ）" },
  //   2026-12-09 福井さん「配るリストの条件とかいらない。かけるリストの絞り込み条件と同じにして統合」：配るときだけ見ていた条件をここへ移した。
  //   人数は kp.hires（管理者が決める）。分からない会社は外さない
  { k: "hiresMin", label: "採用目標が少ない（人数は下の欄）" },
  { k: "noShinsotsu", label: "新卒採用が無い（高卒だけ・中途だけ）" },
];
// 段3「かけられる」で外す条件（2026-11-30 福井さん「かけるリストの定義を切り口タブで直せるように」）。上から順に見て、オンの条件で最初に当たったものを落ちた理由にする。
//   どれを外すかは管理者が選ぶ（既定は今までどおり全部オン）。当たるかどうかの印は流れを数えるときに DB から作る（server/mcflow.js preOf）
export const CALL_RULES = [
  //   2026-12-23 福井さん「アポ獲得かどうかは条件に含まない。重要なのは未来日で商談予定があるかどうか」「お断りも条件から外して」：
  //   前の「アポ獲得済み」「お断り」は、昔の架電結果に印が残っているだけで外していた（失注して掘り起こしたい会社が戻れなかった）。
  //   代わりに、今日以降の商談の予定がある会社だけを外す（server/mcflow.js meetSet・db.js BMEET）。
  //   断られた直後にかけ直さないための日数（rej30・「最近かけた」の中の断りの90日）は別の条件なので、そのまま
  { k: "meet", label: "商談の予定がある（今日以降の日付）" },
  { k: "done", label: "MOCHICALL で終わった（番号違い・窓口一本化など。お断り・アポは日数がたつと戻る）" },
  { k: "arch", label: "アーカイブ・リサイクル" },
  { k: "eout", label: "従業員99人以下（リスト管理の対象外）" },
  { k: "whold", label: "検討時期待ち（2か月より先）" },
  //   2026-12-09（上の hiresMin と同じ統合）：最後にかけてから kp.recentDays 日たっていない会社。検討時期が今月〜kp.whenM か月後の会社は外さない（取りこぼさない）。
  //   一度もかけていない会社は外さない。最終架電は MOCHICALL と BALES の新しいほう（アポ獲得条件の days_since_call と同じ）
  { k: "recent", label: "最近かけた（日数と検討時期の例外は下の欄）" },
  //   2026-12-11 福井さん「新卒媒体掲載・従業員数100名以上・直近1か月でコールで断られた企業を除くを、エビデンス込みで必須項目として配って」。
  //   証拠（媒体の URL・従業員数の出どころ・断った日）がそろわない会社は外す（福井さんが「証拠が無い会社は外す」を選んだ）。判定は server/mcmust.js
  { k: "rej30", label: "直近30日にコールで断られた（担当者・受付。検討時期の例外でも外す）" },
  { k: "evGrad", label: "新卒媒体の掲載の証拠が無い（必須）" },
  { k: "evEmp", label: "従業員100名以上の証拠が無い（必須）" },
];
// 前の段2「MQL」の条件（2026-11-30 から架けるリストの条件の一部。管理者が選べる）。
//   アプローチ禁止の2つだけは外せない（lock）：かけてはいけない相手にかけると、会社としての約束を破るため
export const MQL_RULES = [
  { k: "ng", label: "アプローチ禁止（kinbot の名簿）", lock: true },
  { k: "mcu", label: "MOCHICA ユーザー（受注済み）" },
  ...Object.entries(MQL_WHY).map(([k, label]) => ({ k, label, ...(k === "ban" ? { lock: true } : {}) })),
];
// 架けるリストの条件の全部（上から順に見て、オンの条件で最初に当たったものを落ちた理由にする）。g＝設定の入れ物・画面で並べるまとまり
export const KAKE_RULES = [
  ...MQL_RULES.map((r) => ({ ...r, g: "mql" })),
  ...CALL_RULES.map((r) => ({ ...r, g: "call" })),
  ...OUT_RULES.map((r) => ({ ...r, g: "out" })),
];
export const KAKE_GROUPS = { mql: "かけてはいけない・かけても無駄（前の MQL）", call: "今は外す（前のかけられる）・必須の証拠", out: "売れる形でない（前の ICP 該当。分からない会社は外さない）" };
export const ATTR_LABEL = { hires: "採用人数", needs: "採用区分", emp: "従業員数", industry: "業界", source: "リード元", mynavi: "マイナビ掲載", ma: "MA スコア" };
//   値の候補（画面の選ぶ欄）。source・industry は自由に書ける（含む）
export const ATTR_VALUES = { hires: HIRE_BANDS, needs: ["新卒", "高卒"], emp: EMP_BANDS, mynavi: ["掲載あり"], ma: ["50以上", "1〜49"] };
export const COND_DEFAULT = `icp_score >= 50
AND (days_since_call IS NULL OR days_since_call >= 7)
AND (
     hot IN ('ホット', 'ウォーム')
  OR budget_month_offset BETWEEN 0 AND 2
  OR intent_band = '窓が開いている'
  OR (lost_months <= 12
      AND lost_reason IN ('タイミング・検討時期', '予算・リソース制約', '情報収集・温度感低'))
  OR last_result IN ('営業フォロー', '掛け直しを指定された')
  OR ma_score >= 50
)`;
export const ICP_DEFAULT = Object.freeze({
  mql: Object.fromEntries(MQL_RULES.map((r) => [r.k, true])),
  call: { meet: true, done: true, arch: true, eout: true, whold: true, recent: true, rej30: true, evGrad: true, evEmp: true },
  out: { kobu: true, hires12: true, emp30: true, noNewgrad: true, hiresMin: true, noShinsotsu: true },
  //   架けるリストの数の条件（2026-12-09）：recentDays＝最近かけたとみなす日数・whenM＝検討時期が今月〜何か月後なら外さない（-1＝例外なし）・hires＝採用目標の下限
  //   recentDays は RECENT_DAYS（server/mccallable.js）に固定（2026-12-14。前は180日で、今日の分の14日と別だった）
  kp: { recentDays: RECENT_DAYS, whenM: 1, hires: 6 },
  base: 25,
  band: { A: 70, B: 50, C: 30 },
  w: [
    { k: "hires", v: "1〜2名", pts: -10 }, { k: "hires", v: "3〜5名", pts: 8 }, { k: "hires", v: "6〜10名", pts: 18 }, { k: "hires", v: "11〜20名", pts: 24 },
    { k: "hires", v: "21〜50名", pts: 22 }, { k: "hires", v: "51名以上", pts: 18 },
    { k: "needs", v: "新卒", pts: 12 }, { k: "needs", v: "高卒", pts: 6 },
    { k: "emp", v: "1〜29人", pts: -10 }, { k: "emp", v: "30〜99人", pts: 6 }, { k: "emp", v: "100〜299人", pts: 14 }, { k: "emp", v: "300〜999人", pts: 12 }, { k: "emp", v: "1000人以上", pts: 4 },
    { k: "industry", v: "製造業", pts: 8 }, { k: "industry", v: "建設業", pts: 8 }, { k: "industry", v: "医療，福祉", pts: 8 }, { k: "industry", v: "運輸業", pts: 8 }, { k: "industry", v: "卸売業，小売業", pts: 8 },
    { k: "source", v: "失注リサイクル", pts: 14 }, { k: "source", v: "自然検索", pts: 14 }, { k: "source", v: "過去ユーザー", pts: 14 },
    { k: "source", v: "アウトバウンド", pts: 6 }, { k: "source", v: "Mochicaサイト", pts: 6 },
    { k: "mynavi", v: "掲載あり", pts: 8 },
    { k: "ma", v: "50以上", pts: 10 }, { k: "ma", v: "1〜49", pts: 3 },
  ],
  cond: COND_DEFAULT,
});

// 画面から来た設定を、決まった形と範囲にそろえる（おかしな値で全件の判定が壊れないように）。条件の文は読めるかどうかを別に確かめる
const clampInt = (v, a, b, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d; };
export function cleanCfg(x = {}) {
  const d = ICP_DEFAULT, o = x && typeof x === "object" ? x : {};
  const out = {}; for (const r of OUT_RULES) out[r.k] = o.out && typeof o.out === "object" && r.k in o.out ? !!o.out[r.k] : d.out[r.k];
  //   段3の外す条件。前の設定（call が無い）は今までどおり全部オン
  const call = {}; for (const r of CALL_RULES) call[r.k] = o.call && typeof o.call === "object" && r.k in o.call ? !!o.call[r.k] : d.call[r.k];
  //   前の MQL の条件。前の設定（mql が無い）は今までどおり全部オン。アプローチ禁止（lock）はいつもオン
  const mql = {}; for (const r of MQL_RULES) mql[r.k] = r.lock ? true : o.mql && typeof o.mql === "object" && r.k in o.mql ? !!o.mql[r.k] : d.mql[r.k];
  const band = { A: clampInt(o.band && o.band.A, 1, 100, d.band.A), B: clampInt(o.band && o.band.B, 1, 100, d.band.B), C: clampInt(o.band && o.band.C, 0, 100, d.band.C) };
  if (!(band.A > band.B && band.B > band.C)) Object.assign(band, d.band);
  const w = (Array.isArray(o.w) ? o.w : d.w).slice(0, 80).map((r) => ({ k: String((r && r.k) || ""), v: txt(r && r.v).slice(0, 40), pts: clampInt(r && r.pts, -50, 50, 0) }))
    .filter((r) => ATTR_LABEL[r.k] && r.v);
  const cond = String(o.cond == null ? d.cond : o.cond).replace(/\r/g, "").slice(0, 4000);
  const ok = o.kp && typeof o.kp === "object" ? o.kp : {};
  //   recentDays は保存した値を読まない（2026-12-14 かけるリストの定義を1つに。前に保存した180日が残っていても RECENT_DAYS を使う）
  const kp = { recentDays: RECENT_DAYS, whenM: clampInt(ok.whenM, -1, 6, d.kp.whenM), hires: clampInt(ok.hires, 1, 100, d.kp.hires) };
  return { mql, call, out, kp, base: clampInt(o.base, 0, 100, d.base), band, w, cond };
}

// ---- 段4：外す理由（当たらなければ ""） ----
export function icpOut(a, cfg = ICP_DEFAULT) {
  const on = cfg.out || {};
  if (on.kobu && a.industry === "公務") return "公務（官公庁）";
  if (on.hires12 && a.hires === "1〜2名") return "採用1〜2名";
  if (on.emp30 && a.emp === "1〜29人") return "従業員30人未満";
  if (on.noNewgrad && Array.isArray(a.needs) && a.needs.length && !a.needs.some((x) => x === "新卒" || x === "高卒")) return "新卒・高卒の採用が無い（中途・パートだけ）";
  const kp = cfg.kp || ICP_DEFAULT.kp;
  if (on.hiresMin && a.hiresN != null && a.hiresN < kp.hires) return `採用目標${kp.hires}名未満`;
  if (on.noShinsotsu && Array.isArray(a.needs) && a.needs.length && !a.needs.includes("新卒")) return "新卒採用が無い（高卒だけ・中途だけ）";
  return "";
}
// ---- 段5：点と帯 ----
const hitW = (a, r) => {
  const v = a[r.k];
  if (v == null) return false;
  if (r.k === "ma") return r.v === "50以上" ? v >= 50 : r.v === "1〜49" ? v >= 1 && v < 50 : false;
  if (r.k === "source" || r.k === "industry") return String(v).includes(r.v);
  if (Array.isArray(v)) return v.includes(r.v);
  return v === r.v;
};
export const bandOf = (s, cfg = ICP_DEFAULT) => (s >= cfg.band.A ? "A" : s >= cfg.band.B ? "B" : s >= cfg.band.C ? "C" : "D");
export function icpScore(a, cfg = ICP_DEFAULT) {
  let s = cfg.base; const why = [];
  //   採用区分は「新卒」に当たれば「高卒」の点は足さない（デモと同じ：新卒あり +12、高卒だけ +6）。同じ項目で当たるのは1つだけ（source・industry も最初に当たったもの）
  const done = new Set();
  for (const r of cfg.w) {
    if (done.has(r.k) || !hitW(a, r)) continue;
    done.add(r.k); s += r.pts; why.push({ t: `${ATTR_LABEL[r.k]}：${r.v}`, v: r.pts });
  }
  s = Math.max(0, Math.min(100, s));
  why.sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  return { s, band: bandOf(s, cfg), why: why.slice(0, 4) };
}

// ---- 段6：アポ獲得条件（SQL の形）を読み、1件ずつ判定する関数にする ----
//   書けるもの：= != <> >= <= > <・AND・OR・NOT・( )・IN (…)・BETWEEN … AND …・IS NULL・IS NOT NULL・LIKE '%…%'・TRUE／FALSE。
//   項目は下の FIELDS だけ（知らない名前はエラー）。値は文字（'…'）か数字だけ。関数・副問い合わせ・; は書けない＝DB に流す SQL ではない。
//   データがまだ無い項目（インテント・MA スコアなど）はいつも NULL（比べると当たらない）
export const FIELDS = {
  icp_score: { d: "ICP スコア（0〜100）", ex: "50" },
  icp_band: { d: "ICP の帯（A・B・C・D）", ex: "'A'" },
  hot: { d: "ホット度", ex: "'ホット'・'ウォーム'・'コールド'" },
  hot_conditions: { d: "ホットの条件がいくつそろうか（担当者名・ニーズ・検討時期）", ex: "2" },
  last_result: { d: "前回の結果（未架電・つながらない・受付：担当者不在・受付ブロック・お断り・営業フォロー・資料送付・掛け直しを指定された・アポ獲得・そのほか）", ex: "'営業フォロー'" },
  days_since_call: { d: "最後にかけてからの日数（未架電は NULL）", ex: "14" },
  budget_month_offset: { d: "検討時期まで何か月（今月=0・過ぎた=マイナス・不明は NULL）", ex: "0" },
  next_action: { d: "次回アクション（約束の掛け直し・自動の掛け直し・BALES の次回アクション・なし）", ex: "'約束の掛け直し'" },
  recruit_needs: { d: "採用区分（配列。= で「含む」）", ex: "'新卒'" },
  hires: { d: "採用人数の帯", ex: "'6〜10名'" },
  employees: { d: "従業員数の帯", ex: "'100〜299人'" },
  industry: { d: "業界（大分類）", ex: "'製造業'" },
  lead_source: { d: "リード元", ex: "'アウトバウンド'" },
  lead_stage: { d: "リードステージ（取り込んだときの値）", ex: "'03：コネクト情報獲得'" },
  has_person_name: { d: "採用担当者名が分かる", ex: "TRUE" },
  lost_reason: { d: "失注理由（失注していなければ NULL）", ex: "'タイミング・検討時期'" },
  lost_months: { d: "失注から何か月（失注していなければ NULL）", ex: "12" },
  ats: { d: "競合 ATS（分かっていれば）", ex: "'使っている'" },
  mynavi: { d: "マイナビ掲載（掲載あり・掲載なし・分からなければ NULL）", ex: "'掲載あり'" },
  prefecture: { d: "都道府県", ex: "'愛知県'" },
  apo_rate: { d: "アポ確率（%。まだ学んでいなければ NULL）", ex: "2.5" },
  owner: { d: "割り振り先（未割り振りは '未割り振り'）", ex: "'未割り振り'" },
  intent_band: { d: "インテント（窓が開いている・予兆あり・静か。採用ページを読めていない会社は NULL）", ex: "'窓が開いている'" },
  intent_score: { d: "インテントの点（0〜100。採用ページを読めていない会社は NULL）", ex: "70" },
  ma_score: { d: "MA スコア（Pardot）", ex: "50", none: true },
  line_status: { d: "公式 LINE の利用", ex: "'使っている'", none: true },
  event: { d: "採用イベントの参加", ex: "'参加'", none: true },
  reschedule: { d: "リスケの状態", ex: "'リスケ'", none: true },
  lost_next_days: { d: "失注の次回アクション日まで何日", ex: "30", none: true },
};
const KW = new Set(["AND", "OR", "NOT", "IN", "BETWEEN", "IS", "NULL", "LIKE", "TRUE", "FALSE"]);
export function compileCond(src) {
  src = String(src || "").slice(0, 4000);
  const toks = []; const re = /\s*(?:(--[^\n]*)|('(?:[^']|'')*')|(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(<>|!=|>=|<=|=|<|>|\(|\)|,|-))/y;
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i; const m = re.exec(src);
    if (!m) { if (/^\s*$/.test(src.slice(i))) break; throw new Error(`読めない文字があります：「${src.slice(i, i + 12).trim()}」。文字の値は半角の ' で囲んでください。`); }
    i = re.lastIndex;
    if (m[1]) continue;
    if (m[2]) toks.push({ t: "s", v: m[2].slice(1, -1).replace(/''/g, "'") });
    else if (m[3]) toks.push({ t: "n", v: +m[3] });
    else if (m[4]) { const u = m[4].toUpperCase(); toks.push(KW.has(u) ? { t: "k", v: u } : { t: "id", v: m[4].toLowerCase() }); }
    else toks.push({ t: "p", v: m[5] });
    if (toks.length > 600) throw new Error("条件が長すぎます。600語までにしてください。");
  }
  if (!toks.length) return { fn: () => true, used: [] };
  let p = 0, depth = 0; const used = new Set();
  const peek = () => toks[p], next = () => toks[p++];
  const isK = (v) => peek() && peek().t === "k" && peek().v === v;
  const isP = (v) => peek() && peek().t === "p" && peek().v === v;
  const E = (m) => new Error(m);
  function operand() {
    const t = next(); if (!t) throw E("式が途中で終わっています。最後の比べる値が抜けていないか見てください。");
    if (t.t === "id") { if (!Object.hasOwn(FIELDS, t.v)) throw E(`「${t.v}」という項目はありません。「使える項目」の名前を使ってください。`); used.add(t.v); const k = t.v; return { f: true, g: (l) => l[k] }; }
    if (t.t === "s" || t.t === "n") return { g: () => t.v };
    if (t.t === "p" && t.v === "-" && peek() && peek().t === "n") { const n = -next().v; return { g: () => n }; }
    if (t.t === "k" && (t.v === "TRUE" || t.v === "FALSE")) { const b = t.v === "TRUE"; return { g: () => b }; }
    if (t.t === "k" && t.v === "NULL") return { g: () => null };
    throw E(`「${t.v}」のところに、項目の名前か値が必要です。`);
  }
  const cmp = (a, op, b) => {
    if (a == null || b == null) return false;
    if (Array.isArray(a)) { const has = a.includes(b); return op === "=" ? has : op === "!=" || op === "<>" ? !has : false; }
    switch (op) { case "=": return a === b; case "!=": case "<>": return a !== b; case ">=": return a >= b; case "<=": return a <= b; case ">": return a > b; case "<": return a < b; }
    return false;
  };
  function pCmp() {
    if (isP("(")) { next(); if (++depth > 30) throw E("( ) の入れ子が深すぎます。"); const e = pOr(); if (!isP(")")) throw E("「(」に対応する「)」がありません。"); next(); depth--; return e; }
    const a = operand(); let neg = false;
    if (isK("IS")) { next(); if (isK("NOT")) { next(); neg = true; } if (!isK("NULL")) throw E("IS のあとは NULL か NOT NULL です。"); next();
      return (l) => { const v = a.g(l); const n = v == null || (Array.isArray(v) && !v.length); return neg ? !n : n; }; }
    if (isK("NOT")) { next(); neg = true; }
    if (isK("IN")) { next(); if (!isP("(")) throw E("IN のあとは ( 値, 値 ) の形です。"); next(); const vals = [];
      for (;;) { const o = operand(); if (o.f) throw E("IN の ( ) の中には値を書いてください（項目の名前は書けません）。"); vals.push(o.g(null)); if (isP(",")) { next(); continue; } if (isP(")")) { next(); break; } throw E("IN の ( ) の中は「,」で区切ってください。"); }
      return (l) => { const v = a.g(l); if (v == null) return false; const r = Array.isArray(v) ? v.some((x) => vals.includes(x)) : vals.includes(v); return neg ? !r : r; }; }
    if (isK("BETWEEN")) { next(); const lo = operand(); if (!isK("AND")) throw E("BETWEEN は「BETWEEN 下 AND 上」の形です。"); next(); const hi = operand();
      return (l) => { const v = a.g(l); if (v == null) return false; const r = v >= lo.g(l) && v <= hi.g(l); return neg ? !r : r; }; }
    if (isK("LIKE")) { next(); const o = operand(); if (o.f) throw E("LIKE のあとは '…' の文字にしてください。");
      //   % が続くと判定がとても遅くなる書き方があるので、続く % は1つにまとめ、長さも100文字までにする
      const pat = String(o.g(null)).replace(/%+/g, "%"); if (pat.length > 100 || (pat.match(/%/g) || []).length > 6) throw E("LIKE の文字は100文字・% は6つまでにしてください。");
      const rx = new RegExp("^" + pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".") + "$");
      return (l) => { const v = a.g(l); if (v == null) return false; const r = Array.isArray(v) ? v.some((x) => rx.test(x)) : rx.test(String(v)); return neg ? !r : r; }; }
    if (neg) throw E("NOT のあとは IN・BETWEEN・LIKE のどれかです。");
    const t = peek();
    if (t && t.t === "p" && ["=", "!=", "<>", ">=", "<=", "<", ">"].includes(t.v)) { next(); const b = operand(); return (l) => cmp(a.g(l), t.v, b.g(l)); }
    if (!a.f) throw E(`「${t ? t.v : "最後"}」のところに、比べる記号（= や >= など）が必要です。`);
    return (l) => a.g(l) === true;
  }
  function pNot() { if (isK("NOT")) { next(); const a = pNot(); return (l) => !a(l); } return pCmp(); }
  function pAnd() { let a = pNot(); while (isK("AND")) { next(); const b = pNot(); const x = a; a = (l) => x(l) && b(l); } return a; }
  function pOr() { let a = pAnd(); while (isK("OR")) { next(); const b = pAnd(); const x = a; a = (l) => x(l) || b(l); } return a; }
  const fn = pOr();
  if (p < toks.length) throw E(`「${toks[p].v}」から後ろが読めません。AND・OR が抜けていないか、( ) の数が合っているか見てください。`);
  return { fn, used: [...used] };
}

// 条件で使う値（1件ぶん）。base：DB から集めた値（mcflow.js が作る）、a：ICP の属性、sc：ICP の点
export function condVars(base = {}, a = {}, sc = { s: null, band: null }) {
  return { ...base, icp_score: sc.s, icp_band: sc.band, recruit_needs: a.needs || [], hires: a.hires, employees: a.emp, industry: a.industry, mynavi: a.mynavi, ma_score: a.ma };
}

// ---- 前の MQL・かけられるの当たり（mcflow.js preOf の形）に、いまの設定を当てる ----
//   pre：{ flags: [当たった条件の k], other }／null。other＝MQL の印はあるが今の定義に無い理由（いつも外す）。
//   当たる印は全部付けておき、どれで外すかはここで決める（管理者が条件を変えても DB を読み直さずに数え直せる）。
//   戻り値は stageOf に渡す形（{ st: 1, drop } か null）
const isOn = (r, cfg) => r.lock || !!((cfg[r.g] || ICP_DEFAULT[r.g] || {})[r.k]);
// 売れる形がはっきりした会社（2026-12-15 福井さん「新卒証拠あり、従業員100名以上、採用人数6名以上であるなら、お断りとアーカイブ・リサイクル条件は無視。
//   アプローチ禁止は全件はじく」）：新卒媒体の掲載の証拠と従業員100名以上の証拠がそろい（必須の証拠を読めた会社だけ＝pre.mu）、
//   採用目標が kp.hires 名以上と分かっている会社。昔のお断り・SF のアーカイブ／リサイクルは、もう一度かける理由があるので外さない。
//   禁止（lock）・商談中・アポ済み・MOCHICALL で終わった・30日以内の断り・最近かけた は今までどおり外す。
//   戻すときは環境変数 MC_STRONG_OFF=1（前と同じく、お断り・アーカイブはいつも外す）
export const STRONG_SKIP = ["arch"];   // お断りは 2026-12-23 に条件そのものをやめたので、ここには要らない
const HIRE_LO = { "1〜2名": 1, "3〜5名": 3, "6〜10名": 6, "11〜20名": 11, "21〜50名": 21, "51名以上": 51 };
export function strongOk(pre, a, cfg = ICP_DEFAULT) {
  if (!pre || !pre.mu || !a) return false;
  const f = Array.isArray(pre.flags) ? pre.flags : [];
  if (f.includes("evGrad") || f.includes("evEmp")) return false;
  const min = Number((cfg.kp || ICP_DEFAULT.kp).hires) || ICP_DEFAULT.kp.hires;
  const n = a.hiresN != null ? Number(a.hiresN) : HIRE_LO[a.hires] != null ? HIRE_LO[a.hires] : null;
  //   環境変数を読むのは遅いので、ほかの条件を満たした会社だけで読む（13万件を数え直すときに重くしないため）
  return n != null && n >= min && process.env.MC_STRONG_OFF !== "1";
}
//   a を渡すと、売れる形がはっきりした会社はお断り・アーカイブ／リサイクルで外さない（上の strongOk）
export function preApply(pre, cfg = ICP_DEFAULT, a = null) {
  if (!pre) return null;
  const f0 = Array.isArray(pre.flags) ? pre.flags : [];
  //   お断り・アーカイブの印がある会社だけ判定する（印の無い会社に strongOk を回さない）
  const f = a && f0.some((k) => STRONG_SKIP.includes(k)) && strongOk(pre, a, cfg) ? f0.filter((k) => !STRONG_SKIP.includes(k)) : f0;
  const r = KAKE_RULES.find((x) => x.g !== "out" && f.includes(x.k) && isOn(x, cfg));
  if (r) return { st: 1, drop: r.label };
  return pre.other ? { st: 1, drop: pre.other } : null;
}
// ---- 1件の段と落ちた理由。pre：前の MQL・かけられるで落ちた理由（preApply のあと。{ st: 1, drop } か null） ----
//   st は「通った最後の段」：1＝架けるリストの外・4＝架けるリスト・5＝ICP B 以上・6＝アポ獲得条件。
//   2・3 は使わない（前の段の番号。番号を詰めないのは、今日の100件・割り振り・保存したグループが番号で読んでいるため）。
//   段7（割り振り済み）は、段6まで来たもののうち担当があるもの（数えるときに見る）
export function stageOf(pre, a, cfg, condFn, base) {
  if (pre) return { st: 1, drop: pre.drop, icp: null };
  const rc = recentOut(base, cfg);
  if (rc) return { st: 1, drop: rc, icp: null };
  const o = icpOut(a, cfg);
  const sc = icpScore(a, cfg);
  if (o) return { st: 1, drop: o, icp: sc };
  if (sc.s < cfg.band.B) return { st: 4, drop: `ICP スコア${cfg.band.B}点未満`, icp: sc };
  let ok = false; try { ok = !!condFn(condVars(base, a, sc)); } catch { ok = false; }
  if (!ok) return { st: 5, drop: "アポ獲得条件に当てはまらない", icp: sc };
  return { st: 6, drop: "", icp: sc };
}
// 架けるリストの「最近かけた」（2026-12-09）：最終架電から kp.recentDays 日たっていない会社を外す。検討時期が今月〜kp.whenM か月後なら外さない。
//   base は baseOf（server/mcflow.js）の値（days_since_call・budget_month_offset）。一度もかけていない（days_since_call が無い）会社は外さない
export function recentOut(base, cfg = ICP_DEFAULT) {
  if (!base || !((cfg.call || ICP_DEFAULT.call).recent)) return "";
  const kp = cfg.kp || ICP_DEFAULT.kp, d = base.days_since_call, w = base.budget_month_offset;
  //   断られた会社（担当者のお断り・受付ブロック）は90日（2026-12-22 福井さん「断り以外は30日に」）。
  //   refused_days＝最後に断られてからの日数（そのあと前向きに話せていれば無い。mcflow.js baseOf）
  const rd = base.refused_days, hitR = rd != null && rd < OUT_DAYS, hitD = d != null && d < kp.recentDays;
  //   番号が使われていないと分かった会社も90日（かけてもつながらないため。2026-12-22 福井さん）
  const hitT = d != null && d < OUT_DAYS && base.last_result === "使われていない番号";
  if (!hitR && !hitD && !hitT) return "";
  if (kp.whenM >= 0 && w != null && w >= 0 && w <= kp.whenM) return "";
  if (!hitD && hitT) return `使われていない番号と分かってから${OUT_DAYS}日以内`;
  if (!hitD) return `断られてから${OUT_DAYS}日以内`;
  return `最終架電から${kp.recentDays}日以内`;
}
// 段の no は mc_flow_rows.st と同じ数（no の段まで来た＝st が no 以上。no 7 は st 6 以上で担当がある）。idx は画面で見せる段の番号（1〜5）
export const FLOW_KAKERU = 4;
export const STEPS = [
  { no: 1, idx: 1, name: "全件統合（生データ）", desc: "取り込んだリードを会社名と電話の末尾10けたで1件にまとめたもの" },
  { no: FLOW_KAKERU, idx: 2, name: "架けるリスト", desc: "管理者が選んだ外す条件（かけてはいけない・今は外す・売れる形でない）に当たる会社を外したもの。条件は「条件を直す」で選ぶ" },
  { no: 5, idx: 3, name: "ICP スコア B 以上", desc: "静的な属性の点。A＝70点〜・B＝50〜69点（時期とインテントは混ぜない）" },
  { no: 6, idx: 4, name: "アポ獲得条件", desc: "管理者が書いた条件に当てはまる＝今かける理由がある" },
  { no: 7, idx: 5, name: "割り振り済み", desc: "インサイドの持ちに入っている（件数の上限なし）" },
];
// 前の段の番号（2・3＝前の MQL・かけられる）で頼まれたときは架けるリストとして読む（保存したグループ・開いたままの前の画面のため）
export const stepNo = (n) => { n = parseInt(n, 10); return n >= 2 && n < FLOW_KAKERU ? FLOW_KAKERU : n >= 1 && n <= 7 ? n : 0; };
export const stepOf = (n) => STEPS.find((s) => s.no === stepNo(n)) || null;
const reached = (s, st, asg) => (s.no === 7 ? st >= 6 && !!asg : st >= s.no);
// 数え上げ：items＝[{ st, drop, asg }]（統合リードの代表の行だけ）→ 段ごとの件数・落ちた件数・理由の上位
//   落ちた理由は、届かなかった最初の段に数える（架けるリストで落ちた＝st が 4 より小さい）
export function funnelOf(items) {
  const reach = STEPS.map(() => 0), why = STEPS.map(() => new Map());
  for (const x of items) {
    const st = Number(x.st) || 0;
    let last = -1;
    STEPS.forEach((s, i) => { if (reached(s, st, x.asg)) { reach[i]++; last = i; } });
    const i = last + 1;
    if (i <= 0 || i >= STEPS.length) continue;
    const d = STEPS[i].no === 7 ? "まだ配っていない" : x.drop;
    if (d) why[i].set(d, (why[i].get(d) || 0) + 1);
  }
  return STEPS.map((s, i) => ({ ...s, n: reach[i], drop: i ? reach[i - 1] - reach[i] : 0,
    top: [...why[i].entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([w, n]) => ({ why: w, n })) }));
}

// 同じ会社の別の行も、代表の行（統合リード）と同じく条件外にする（2026-12-15 福井さん「足立のかけるリストがかける条件に満たさないものが多い」）。
//   なぜ：架けるリストの条件は1行ずつ判定していた。BALES の主の行が「お断り」「最近かけた」「アーカイブ」などで外れていても、
//   同じ会社の ASUMO や CSV の行にはその印が無いので通ってしまい、今日の分・メンバー別の「かけるリスト」に条件外の会社が入っていた
//   （会社ごとに数えた架けるリストは1,493社なのに、メンバーの今日の分は合計約2,600件あった）。
//   電話番号とリード元の理由は、行ごとに中身が違う（別の行には使える番号がある・リード元が違う）ので、代表の行の理由を当てはめない。
//   会社は会社名の鍵で結ぶ。電話だけで結ぶのは、どちらかの行に会社名が無いときだけ（電話が同じでも別の会社がある：2026-12-14 段階2）。
//   a＝{ st, drop, uni, ck, tel, pass } の配列（同じ並び）。条件外にした行は st・drop を書き換え、pass を外す。返すのは書き換えた行の数
const ROW_ONLY_DROPS = new Set([MQL_WHY.phone_sf, MQL_WHY.phone_free, MQL_WHY.phone_none, MQL_WHY.source]);
export function companyCap(a, kakeru = FLOW_KAKERU) {
  const ckOk = (v) => (v && String(v).length >= 2 ? String(v) : "");
  const byCk = new Map(), byTel = new Map();
  for (let i = 0; i < a.st.length; i++) {
    if (!a.uni[i] || a.st[i] >= kakeru || ROW_ONLY_DROPS.has(a.drop[i])) continue;
    const ck = ckOk(a.ck[i]);
    if (ck && !byCk.has(ck)) byCk.set(ck, i);
    if (a.tel[i] && !byTel.has(a.tel[i])) byTel.set(a.tel[i], i);
  }
  let n = 0;
  for (let i = 0; i < a.st.length; i++) {
    if (a.uni[i] || a.st[i] < kakeru) continue;
    const ck = ckOk(a.ck[i]);
    let j = ck ? byCk.get(ck) : undefined;
    if (j == null && a.tel[i]) { const t = byTel.get(a.tel[i]); if (t != null && (!ck || !ckOk(a.ck[t]))) j = t; }
    if (j == null) continue;
    a.st[i] = 1; a.drop[i] = a.drop[j]; if (a.pass) a.pass[i] = false; n++;
  }
  return n;
}
